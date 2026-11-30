import { NextRequest, NextResponse } from "next/server";
import tls from "node:tls";
import { extractHost, jsonHeaders, param } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — SSL_VERIFICATION_CERT.
 *
 * "Is the certificate on example.com valid?" → we open a real TLS connection
 * to the host ourselves and read the served certificate chain. There is no
 * third-party reputation API: the answer is the certificate, read live. The
 * scored fields are `valid` (chain verified against the Node trust store),
 * `not_after`/`valid_to` (ISO expiry), `days_remaining`, and `issuer`.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface SslAnswer {
  available: boolean;
  verdict: "ok" | "unreachable" | "domain_not_identified";
  domain: string | null;
  port: number;
  valid: boolean | null;
  chain_valid: boolean | null;
  is_valid: boolean | null;
  certificate_valid: boolean | null;
  not_after: string | null;
  valid_to: string | null;
  expires_at: string | null;
  not_before: string | null;
  days_remaining: number | null;
  issuer: string | null;
  issuer_organization: string | null;
  subject: string | null;
  common_name: string | null;
  subject_alt_names: string[];
  authorization_error: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<SslAnswer> & Pick<SslAnswer, "verdict" | "confidence" | "reason">): SslAnswer {
  return {
    available: false,
    domain: null,
    port: 443,
    valid: null,
    chain_valid: null,
    is_valid: null,
    certificate_valid: null,
    not_after: null,
    valid_to: null,
    expires_at: null,
    not_before: null,
    days_remaining: null,
    issuer: null,
    issuer_organization: null,
    subject: null,
    common_name: null,
    subject_alt_names: [],
    authorization_error: null,
    source: "direct TLS handshake (node:tls) against the host's live certificate",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
}

/** Dial the host, read the leaf certificate, close. rejectUnauthorized:false so
 *  we still SEE invalid chains — the authorization error is the verdict input. */
function readCert(host: string, port: number, timeoutMs = 10_000): Promise<{ cert: tls.PeerCertificate; authError: string | null }> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: false }, () => {
      const cert = socket.getPeerCertificate();
      socket.destroy();
      if (!cert || Object.keys(cert).length === 0) reject(new Error("host served no certificate"));
      else resolve({ cert, authError: socket.authorizationError ? String(socket.authorizationError) : null });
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
  const stated = param(url, ["domain", "host"]);
  const port = Number(param(url, ["port"])) || 443;

  const domain = (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(stated) ? stated.toLowerCase() : null) ?? extractHost(query);
  if (!domain) {
    return NextResponse.json(
      answer({ verdict: "domain_not_identified", confidence: 0.01, reason: "No hostname in the question — nothing to connect to." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    const { cert, authError } = await readCert(domain, port);
    const validTo = cert.valid_to ? new Date(cert.valid_to) : null;
    const validFrom = cert.valid_from ? new Date(cert.valid_from) : null;
    const days = validTo ? Math.round((validTo.getTime() - Date.now()) / 86_400_000) : null;
    const valid = !authError && !!validTo && validTo.getTime() > Date.now();
    const validToStr = validTo?.toISOString() ?? null;
    const validFromStr = validFrom?.toISOString() ?? null;
    const issuerOrg = (cert.issuer?.O as string) ?? null;
    const issuerCn = (cert.issuer?.CN as string) ?? null;
    const subjectCn = (cert.subject?.CN as string) ?? null;
    const sans = Array.isArray(cert.subjectaltname) ? cert.subjectaltname.split(",").map((s) => s.trim()).filter(Boolean) : [];
    const chainNote = authError ? `; chain check: ${authError}` : "; chain verified against the Node.js trust store";

    return NextResponse.json(
      answer({
        available: true,
        verdict: "ok",
        domain,
        port,
        valid,
        chain_valid: valid,
        is_valid: valid,
        certificate_valid: valid,
        not_after: validToStr,
        valid_to: validToStr,
        expires_at: validToStr,
        not_before: validFromStr,
        days_remaining: days,
        issuer: [issuerOrg, issuerCn].filter(Boolean).join(" / ") || null,
        issuer_organization: issuerOrg,
        subject: (cert.subject?.O as string) ?? subjectCn,
        common_name: subjectCn,
        subject_alt_names: sans.slice(0, 24),
        authorization_error: authError,
        confidence: 0.98,
        reason: `Read the live certificate served by ${domain}:${port}${chainNote}.`,
        answer: authError
          ? `${domain}'s certificate fails verification (${authError}); it expires ${validToStr ?? "unknown"}.`
          : `${domain}'s certificate is valid, issued by ${issuerOrg ?? issuerCn ?? "unknown"}, expiring ${validToStr ?? "unknown"}${days !== null ? ` (${days} days left)` : ""}.`,
      }),
      { headers: jsonHeaders(120, 600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "unreachable",
        domain,
        port,
        confidence: 0,
        reason: `TLS connection failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed from a failed read.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
export const GET = minerRoute({ slug: "nightshift-ssl", minerId: 914007, intents: ["SSL_VERIFICATION_CERT"] }, handle);
