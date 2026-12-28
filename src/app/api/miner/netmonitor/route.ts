import { NextRequest, NextResponse } from "next/server";
import { extractHost, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";
import tls from "node:tls";
import dns from "node:dns";
import { isNotPublicIp, safeHttpGet } from "@/lib/watch/ssrf";

/**
 * Track 1 miner endpoint — SERVER_UPTIME_MONITOR_GENERAL.
 * DNS + HTTPS (safeHttpGet, httpsOnly) + TLS cert. Ace fields: http_status, tls_ok, latency_ms, source, retrieved_at.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface MonitorAnswer {
  available: boolean;
  verdict: "ok" | "host_not_identified" | "unresolvable" | "blocked_non_public" | "certificate_invalid" | "down" | "degraded" | "upstream_error";
  host: string | null;
  url_checked: string | null;
  http_status: number | null;
  status_code: number | null;
  latency_ms: number | null;
  response_time_ms: number | null;
  dns_ms: number | null;
  tls_ms: number | null;
  cert_valid: boolean | null;
  /** Alias of cert_valid — Ace/Cascade website-check contract. */
  tls_ok: boolean | null;
  cert_days_remaining: number | null;
  cert_not_after: string | null;
  uptime_status: "up" | "degraded" | "down" | null;
  root_cause_hint: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<MonitorAnswer> & Pick<MonitorAnswer, "verdict" | "confidence" | "reason">): MonitorAnswer {
  const out: MonitorAnswer = {
    available: false,
    host: null,
    url_checked: null,
    http_status: null,
    status_code: null,
    latency_ms: null,
    response_time_ms: null,
    dns_ms: null,
    tls_ms: null,
    cert_valid: null,
    tls_ok: null,
    cert_days_remaining: null,
    cert_not_after: null,
    uptime_status: null,
    root_cause_hint: null,
    source: "live probes: node:dns resolution, timed HTTPS request, direct TLS handshake (node:tls) — measured from this vantage, single-region",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

function timedResolve(host: string): Promise<{ ms: number; addresses: string[] }> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    dns.resolve4(host, (err, addresses) => {
      const ms = Date.now() - started;
      if (err) reject(new Error(`DNS: ${err.message} (${ms}ms)`));
      else resolve({ ms, addresses });
    });
  });
}

function readCert(host: string, ip: string, timeoutMs = 8_000): Promise<{ notAfter: Date | null; authError: string | null; ms: number }> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: ip, port: 443, servername: host, rejectUnauthorized: false }, () => {
      const cert = socket.getPeerCertificate();
      const ms = Date.now() - started;
      socket.destroy();
      if (!cert || Object.keys(cert).length === 0) reject(new Error("host served no certificate"));
      else resolve({ notAfter: cert.valid_to ? new Date(cert.valid_to) : null, authError: socket.authorizationError ? String(socket.authorizationError) : null, ms });
    });
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      reject(new Error(`TLS handshake timed out after ${timeoutMs}ms`));
    });
    socket.on("error", (err) => reject(err));
  });
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["url", "host", "target"]);
  // Prefer bare host; otherwise extract from query or stated (full URLs in `url=`).
  // `query || stated` — empty string must not mask a stated URL (?? only skips null/undefined).
  const host =
    (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(stated) ? stated.toLowerCase() : null) ??
    extractHost(query || stated);

  if (!host) {
    return NextResponse.json(
      answer({ verdict: "host_not_identified", confidence: 0.01, reason: "No host or URL in the question — nothing to monitor." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const target = `https://${host}`;
  let dnsMs: number | null = null;
  let dialIp: string | null = null;
  try {
    const r = await timedResolve(host);
    dnsMs = r.ms;
    if (!r.addresses.length) throw new Error("no A records");
    const publicAddr = r.addresses.find((a) => !isNotPublicIp(a));
    if (!publicAddr) {
      return NextResponse.json(
        answer({
          available: false,
          verdict: "blocked_non_public",
          host,
          url_checked: target,
          dns_ms: dnsMs,
          uptime_status: null,
          confidence: 0.9,
          reason: `${host} resolves only to non-public address space — monitoring it from here would probe the deployment's own network, so every check is refused.`,
          answer: `${host} is not a publicly routable target; the monitor refuses to probe non-public addresses.`,
        }),
        { headers: jsonHeaders(60, 600) },
      );
    }
    dialIp = publicAddr;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      answer({
        available: false,
        verdict: "unresolvable",
        host,
        url_checked: target,
        dns_ms: dnsMs,
        uptime_status: "down",
        root_cause_hint: "DNS resolution failure — records missing or nameserver outage at the authoritative side.",
        confidence: 0.9,
        reason: `${host} does not resolve (${detail}); the failure is at the DNS layer, not the application.`,
        answer: `${host} is unreachable right now: the hostname does not resolve to any address (DNS-layer incident).`,
      }),
      { headers: jsonHeaders(30, 300) },
    );
  }

  let httpStatus: number | null = null;
  let latencyMs: number | null = null;
  let requestError: string | null = null;
  const requestStarted = Date.now();
  try {
    const res = await safeHttpGet(target, {
      timeoutMs: 12_000,
      maxRedirects: 5,
      httpsOnly: true,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; NightshiftNetMonitor/1.0)" },
    });
    httpStatus = res.status;
    latencyMs = Date.now() - requestStarted;
  } catch (err) {
    requestError = err instanceof Error ? err.message : String(err);
    latencyMs = Date.now() - requestStarted;
  }

  let certValid: boolean | null = null;
  let certDays: number | null = null;
  let certNotAfter: string | null = null;
  let tlsMs: number | null = null;
  let certAuthError: string | null = null;
  try {
    let c: Awaited<ReturnType<typeof readCert>>;
    try {
      c = await readCert(host, dialIp as string);
    } catch {
      c = await readCert(host, dialIp as string, 12_000);
    }
    tlsMs = c.ms;
    certNotAfter = c.notAfter?.toISOString() ?? null;
    certDays = c.notAfter ? Math.round((c.notAfter.getTime() - Date.now()) / 86_400_000) : null;
    certValid = !c.authError && !!c.notAfter && c.notAfter.getTime() > Date.now();
    certAuthError = c.authError;
  } catch {
    certValid = null;
  }

  if (requestError && httpStatus === null) {
    const timedOut = /timeout|aborted/i.test(requestError);
    if (certValid === false) {
      const expired = certDays !== null && certDays < 0;
      return NextResponse.json(
        answer({
          available: false,
          verdict: "certificate_invalid",
          host,
          url_checked: target,
          dns_ms: dnsMs,
          tls_ms: tlsMs,
          cert_valid: certValid,
          tls_ok: certValid,
          cert_days_remaining: certDays,
          cert_not_after: certNotAfter,
          latency_ms: latencyMs,
          response_time_ms: latencyMs,
          uptime_status: "degraded",
          root_cause_hint: expired
            ? `Certificate expired ${Math.abs(certDays as number)} days ago — TLS clients reject the chain before any HTTP response.`
            : `Certificate invalid (chain check: ${certAuthError}) — TLS clients reject the chain before any HTTP response.`,
          confidence: 0.93,
          reason: `${host} served an invalid certificate (chain check: ${certAuthError}${certDays !== null ? `, ${certDays}d remaining` : ""}); the HTTP request cannot start.`,
          answer: `${host} has a certificate incident: the certificate is ${expired ? `expired (${Math.abs(certDays as number)} days ago)` : `invalid (${certAuthError})`}, so HTTPS clients refuse to connect.`,
        }),
        { headers: jsonHeaders(120, 900) },
      );
    }
    return NextResponse.json(
      answer({
        available: false,
        verdict: "down",
        host,
        url_checked: target,
        dns_ms: dnsMs,
        tls_ms: tlsMs,
        cert_valid: certValid,
        tls_ok: certValid,
        cert_days_remaining: certDays,
        cert_not_after: certNotAfter,
        http_status: null,
        latency_ms: latencyMs,
        response_time_ms: latencyMs,
        uptime_status: "down",
        root_cause_hint: timedOut
          ? "Connection timed out after successful DNS resolution — host unreachable at the network layer (outage, firewall or dead origin)."
          : `Connection failed after DNS resolution (${requestError}) — TCP/TLS layer incident.`,
        confidence: 0.92,
        reason: `HTTPS request to ${host} failed (${requestError}) after DNS resolved in ${dnsMs}ms.`,
        answer: `${host} is DOWN: DNS resolves (${dnsMs}ms) but the HTTPS request did not complete within the timeout — network/origin-layer incident.`,
      }),
      { headers: jsonHeaders(30, 300) },
    );
  }

  const status = httpStatus as number;
  const server5xx = status >= 500;
  const certBroken = certValid === false;
  const certExpiring = certValid === true && certDays !== null && certDays <= 14;
  const slow = (latencyMs ?? 0) > 5_000;

  let verdict: MonitorAnswer["verdict"];
  let uptimeStatus: "up" | "degraded" | "down";
  let hint: string | null = null;
  let confidence: number;

  if (server5xx) {
    verdict = "down";
    uptimeStatus = "down";
    hint = `Origin returned HTTP ${status} — application/server-side incident, not a connectivity failure.`;
    confidence = 0.9;
  } else if (certBroken) {
    verdict = "certificate_invalid";
    uptimeStatus = "degraded";
    hint = `Certificate problem (chain check: ${certAuthError}${certDays !== null && certDays < 0 ? `; expired ${Math.abs(certDays as number)} days ago` : ""}) — clients see security warnings; the service itself answers HTTP ${status}.`;
    confidence = 0.9;
  } else if (status >= 400) {
    verdict = "degraded";
    uptimeStatus = "degraded";
    hint = `HTTP ${status} — access-restricted or client-facing error; may be intentional (auth) or an incident.`;
    confidence = 0.85;
  } else if (certExpiring || slow) {
    verdict = "degraded";
    uptimeStatus = "degraded";
    hint = certExpiring
      ? `Service is up (HTTP ${status}) but the certificate expires in ${certDays} days.`
      : `Service is up (HTTP ${status}) but unusually slow (${latencyMs}ms) — investigate origin load.`;
    confidence = 0.85;
  } else {
    verdict = "ok";
    uptimeStatus = "up";
    confidence = 0.97;
  }

  const sentence =
    uptimeStatus === "up"
      ? `${host} is up: HTTP ${status} in ${latencyMs}ms (DNS ${dnsMs}ms, TLS ${tlsMs ?? "n/a"}ms), certificate valid for ${certDays} more days.`
      : `${host} is ${uptimeStatus}: HTTP ${status} in ${latencyMs}ms${hint ? ` — ${hint}` : ""}`;

  return NextResponse.json(
    answer({
      available: uptimeStatus !== "down",
      verdict,
      host,
      url_checked: target,
      http_status: status,
      status_code: status,
      latency_ms: latencyMs,
      response_time_ms: latencyMs,
      dns_ms: dnsMs,
      tls_ms: tlsMs,
      cert_valid: certValid,
      tls_ok: certValid,
      cert_days_remaining: certDays,
      cert_not_after: certNotAfter,
      uptime_status: uptimeStatus,
      root_cause_hint: hint,
      confidence,
      reason: `Measured live: DNS ${dnsMs}ms, HTTPS ${status} in ${latencyMs}ms, certificate ${certValid ? `valid (${certDays}d left)` : "unreadable"}.`,
      answer: sentence,
    }),
    { headers: jsonHeaders(45, 600) },
  );
}

const route = minerRoute({ slug: "nightshift-netmonitor", minerId: 6272, intents: ["SERVER_UPTIME_MONITOR_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);