import { NextRequest, NextResponse } from "next/server";
import { extractHost, jsonHeaders, param } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";
import tls from "node:tls";
import dns from "node:dns";
import { isNotPublicIp, safeHttpGet } from "@/lib/watch/ssrf";

/**
 * Track 1 miner endpoint — SERVER_UPTIME_MONITOR_GENERAL.
 *
 * "Is api.example.com up right now?" → answered by running the checks
 * ourselves: DNS resolution (timed), a real HTTPS request (status + latency),
 * and a direct TLS handshake to read the live certificate. The scored fields
 * are the measured numbers (latency_ms, dns_ms, tls_ms, http_status,
 * cert_days_remaining), not a vendor's dashboard. When the target is down or
 * degraded, root_cause_hint names the layer that failed — DNS, certificate,
 * origin, or connectivity — the way an operator would triage it. A host that
 * does not resolve is "unresolvable": the honest negative.
 *
 * Attack surface (fixed): every resolved address is checked against the
 * shared SSRF blocklist and a host resolving ONLY to private/loopback/
 * link-local/metadata space is refused without any request (verdict
 * blocked_non_public); the HTTPS check runs through safeHttpGet (pinned IP,
 * every redirect hop revalidated); the TLS dial pins the validated address so
 * a re-resolve cannot slip to an internal target; connection failures are
 * reported as sanitized classes. An attacker-named host can no longer turn
 * this miner into a probe of the deployment's internal network.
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

/** Dial the validated address for the certificate only; rejectUnauthorized:false
 *  so invalid chains are still SEEN — the authorization error feeds the verdict.
 *  `ip` pins the dial (anti-rebinding); `host` carries SNI + cert matching. */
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
  const host = (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(stated) ? stated.toLowerCase() : null) ?? extractHost(query ?? stated);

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

  // Real request, timed end-to-end — through the shared SSRF guard: the
  // pinned-IP connect and per-hop redirect revalidation stop a resolved
  // host from being used to reach internal addresses.
  let httpStatus: number | null = null;
  let latencyMs: number | null = null;
  let requestError: string | null = null;
  const requestStarted = Date.now();
  try {
    const res = await safeHttpGet(target, {
      timeoutMs: 12_000,
      maxRedirects: 5,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; NightshiftNetMonitor/1.0)" },
    });
    httpStatus = res.status;
    latencyMs = Date.now() - requestStarted;
  } catch (err) {
    requestError = err instanceof Error ? err.message : String(err);
    latencyMs = Date.now() - requestStarted;
  }

  // Certificate, best-effort (HTTP-only hosts still get an uptime verdict).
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
      // One retry — a slow TLS handshake must not turn a cert incident into
      // an unexplained outage verdict.
      c = await readCert(host, dialIp as string, 12_000);
    }
    tlsMs = c.ms;
    certNotAfter = c.notAfter?.toISOString() ?? null;
    certDays = c.notAfter ? Math.round((c.notAfter.getTime() - Date.now()) / 86_400_000) : null;
    certValid = !c.authError && !!c.notAfter && c.notAfter.getTime() > Date.now();
    certAuthError = c.authError;
  } catch {
    certValid = null; // no TLS at all — not, by itself, an uptime incident
  }

  if (requestError && httpStatus === null) {
    const timedOut = /timeout|aborted/i.test(requestError);
    if (certValid === false) {
      // The TLS handshake itself failed the certificate — that is the incident,
      // and it explains why the request never completed.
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

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
export const GET = minerRoute({ slug: "nightshift-netmonitor", minerId: 6272, intents: ["SERVER_UPTIME_MONITOR_GENERAL"] }, handle);
