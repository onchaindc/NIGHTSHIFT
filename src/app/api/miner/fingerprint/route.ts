import { NextRequest, NextResponse } from "next/server";
import { extractHost, jsonHeaders, param } from "@/lib/minerx";
import { readDnsRecords } from "@/app/api/miner/dns/route";
import { readCert, connectErrorClass } from "@/app/api/miner/ssl/route";
import { readGeoRecord } from "@/app/api/miner/ipgeo/route";
import { assertPublicTarget } from "@/lib/watch/ssrf";

/**
 * Composite miner — INFRASTRUCTURE_FINGERPRINT (not yet a canonical intent;
 * see the build-plan intent search). One question about a host, three live
 * reads that already exist as miners, run concurrently under one deadline:
 *
 *  - DNS  — readDnsRecords (node:dns, the dns miner's exact resolver work);
 *  - TLS  — readCert (node:tls, the ssl miner's handshake, SSRF-pinned via
 *           the shared assertPublicTarget discipline, port fixed at 443);
 *  - GEO  — readGeoRecord (ipwho.is → geojs.io → ip-api.com ladder, the
 *           ipgeo miner's order) for the first A record.
 *
 * Every component carries the plan's label vocabulary: "confirmed" — the
 * authoritative source answered for this host; "unknown" — the read failed
 * and nothing is inferred. ("exposed" is reserved for scan-shaped findings
 * like KEV listing; a fingerprint has no exploited/not-exploited axis.)
 * The overall label is confirmed when at least one component read, unknown
 * when none did — a fingerprint built entirely of failed reads is never
 * dressed up as an answer.
 *
 * Not yet registered on the node's miner roster (no minerId), so executions
 * do not flow into the miner-activity log; registration is the operator's
 * next step. Until then this is a plain handler — same response shape as the
 * miners, no activity record.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const DEADLINE_MS = 8_000;

export interface FingerprintOptions {
  /** Test injection point — production always uses the 8s default. */
  deadlineMs?: number;
}

interface ComponentView<T> {
  label: "confirmed" | "unknown";
  source: string | null;
  retrieved_at: string | null;
  error: string | null;
  data: T | null;
}

function component<T>(data: T | null, source: string | null, error: string | null): ComponentView<T> {
  const ok = data !== null && error === null;
  const view: ComponentView<T> = {
    label: ok ? "confirmed" : "unknown",
    source: ok ? source : null,
    retrieved_at: ok ? new Date().toISOString() : null,
    error,
    data: null,
  };
  if (ok) view.data = data;
  return view;
}

interface DnsData {
  a: string[];
  aaaa: string[];
  mx: { priority: number; exchange: string }[];
  ns: string[];
  txt: string[];
  record_types: string[];
  ttl_seconds: number | null;
}

interface TlsData {
  valid: boolean;
  chain_error: string | null;
  issuer: string | null;
  not_after: string | null;
  days_remaining: number | null;
  common_name: string | null;
  subject_alt_names: string[];
}

interface GeoData {
  ip: string;
  country: string | null;
  country_code: string | null;
  city: string | null;
  asn: number | null;
  org: string | null;
}

async function dnsComponent(host: string): Promise<ComponentView<DnsData>> {
  try {
    const recs = await readDnsRecords(host);
    const absenceIsFactual =
      recs.record_types.length > 0 || recs.resolve4_error === null || /ENOTFOUND|NXDOMAIN/i.test(recs.resolve4_error);
    if (recs.record_types.length === 0 && !absenceIsFactual) {
      // Resolver outage, not a factual absence — unknown, not "does not resolve".
      return component<DnsData>(null, null, `resolver failure: ${recs.resolve4_error}`);
    }
    return component(
      {
        a: recs.a,
        aaaa: recs.aaaa,
        mx: recs.mx.slice(0, 8),
        ns: recs.ns.slice(0, 8),
        txt: recs.txt.slice(0, 8),
        record_types: recs.record_types,
        ttl_seconds: recs.ttl_seconds,
      },
      "system recursive resolvers via node:dns (read live)",
      null,
    );
  } catch (err) {
    return component<DnsData>(null, null, err instanceof Error ? err.message : String(err));
  }
}

async function tlsComponent(host: string, timeoutMs: number): Promise<ComponentView<TlsData>> {
  try {
    const pinned = await assertPublicTarget(`https://${host}`);
    const { cert, authError } = await readCert(host, 443, Math.max(250, Math.min(timeoutMs, 10_000)), pinned.ip);
    const validTo = cert.valid_to ? new Date(cert.valid_to) : null;
    const days = validTo ? Math.round((validTo.getTime() - Date.now()) / 86_400_000) : null;
    const issuerOrg = (cert.issuer?.O as string) ?? null;
    const issuerCn = (cert.issuer?.CN as string) ?? null;
    const sans = Array.isArray(cert.subjectaltname)
      ? cert.subjectaltname.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 8)
      : [];
    return component(
      {
        valid: !authError && !!validTo && validTo.getTime() > Date.now(),
        chain_error: authError,
        issuer: [issuerOrg, issuerCn].filter(Boolean).join(" / ") || null,
        not_after: validTo?.toISOString() ?? null,
        days_remaining: days,
        common_name: (cert.subject?.CN as string) ?? null,
        subject_alt_names: sans,
      },
      "direct TLS handshake (node:tls) against the host's live certificate",
      null,
    );
  } catch (err) {
    return component<TlsData>(null, null, connectErrorClass(err));
  }
}

async function geoComponent(host: string): Promise<ComponentView<GeoData>> {
  let ip: string | null = null;
  try {
    const dns = (await import("node:dns")).promises;
    ip = (await dns.resolve4(host))[0] ?? null;
  } catch {
    return component<GeoData>(null, null, "no A record resolved — nothing to geolocate");
  }
  try {
    const rec = await readGeoRecord(ip);
    return component(
      { ip: rec.ip, country: rec.country, country_code: rec.country_code, city: rec.city, asn: rec.asn, org: rec.org },
      rec.source,
      null,
    );
  } catch (err) {
    return component<GeoData>(null, null, err instanceof Error ? err.message : String(err));
  }
}

export async function buildFingerprint(host: string, opts?: FingerprintOptions) {
  const started = Date.now();
  const deadline = started + (opts?.deadlineMs ?? DEADLINE_MS);
  const cutByDeadline = () => Date.now() >= deadline - 250;
  const notes: string[] = [];
  let partial = false;

  const [dns, tls, geo] = await Promise.all([
    dnsComponent(host),
    tlsComponent(host, deadline - Date.now()),
    geoComponent(host),
  ]);
  if (cutByDeadline() && [dns, tls, geo].some((c) => c.label === "unknown")) {
    partial = true;
    notes.push("component reads stopped at the 8s deadline");
  }

  const confirmed = [dns, tls, geo].filter((c) => c.label === "confirmed").length;
  const label: "confirmed" | "unknown" = confirmed > 0 ? "confirmed" : "unknown";
  const dnsUnresolvable = dns.label === "confirmed" && dns.data !== null && dns.data.record_types.length === 0;
  const verdict: "ok" | "unresolvable" | "upstream_error" = dnsUnresolvable
    ? "unresolvable"
    : confirmed > 0
      ? "ok"
      : "upstream_error";

  const parts: string[] = [];
  if (dns.data && dns.data.record_types.length) {
    parts.push(`resolves with ${dns.data.record_types.join("/")}${dns.data.a.length ? ` (A ${dns.data.a.join(", ")})` : ""}`);
  } else if (dnsUnresolvable) {
    parts.push("does not resolve");
  }
  if (tls.data) {
    parts.push(`TLS ${tls.data.valid ? "valid" : "INVALID"} via ${tls.data.issuer ?? "unknown issuer"}, ${tls.data.days_remaining ?? "?"} days left`);
  }
  if (geo.data) {
    parts.push(`hosted in ${geo.data.city ? `${geo.data.city}, ` : ""}${geo.data.country ?? "unknown"}${geo.data.asn ? ` (AS${geo.data.asn} ${geo.data.org ?? ""})` : ""}`);
  }
  const failures = [dns, tls, geo].filter((c) => c.label === "unknown").map((c) => c.error ?? "failed");
  const failurePart = failures.length && verdict !== "unresolvable" ? ` Unknown: ${failures.join("; ")}.` : "";
  const notePart = notes.length ? ` Partial: ${notes.join("; ")}.` : "";
  const answerText =
    verdict === "upstream_error"
      ? `No component read succeeded for ${host}; the fingerprint is unknown rather than guessed.`
      : `${host}: ${parts.join("; ") || "no component data"}.${failurePart}${notePart}`;

  return {
    available: verdict !== "upstream_error",
    verdict,
    host,
    label,
    dns,
    tls,
    geo,
    components_confirmed: confirmed,
    partial,
    deadline_ms: opts?.deadlineMs ?? DEADLINE_MS,
    elapsed_ms: Date.now() - started,
    source: "composite: node:dns (dns miner) + node:tls handshake (ssl miner) + ipwho.is→geojs.io→ip-api.com (ipgeo miner), keyless",
    retrieved_at: new Date().toISOString(),
    confidence: verdict === "ok" ? 0.95 : dnsUnresolvable ? 0.85 : 0,
    reason: `${host}: ${confirmed}/3 component reads confirmed (dns/tls/geo).${failurePart}${notePart}`,
    answer: answerText,
  };
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["domain", "host"]);
  const host = (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(stated ?? "") ? (stated ?? "").toLowerCase() : null) ?? extractHost(query);

  if (!host) {
    return NextResponse.json(
      {
        available: false,
        verdict: "domain_not_identified",
        host: null,
        label: "unknown",
        confidence: 0.01,
        reason: "No hostname in the question — nothing to fingerprint.",
        answer: "No hostname in the question — nothing to fingerprint.",
        source: "composite dns/tls/geo fingerprint",
        retrieved_at: new Date().toISOString(),
      },
      { headers: jsonHeaders(60, 600) },
    );
  }

  const out = await buildFingerprint(host);
  const headers = out.verdict === "ok" ? { headers: jsonHeaders(120, 900) } : { status: 200, headers: { "Cache-Control": "no-store" } };
  return NextResponse.json(out, headers);
}

/** Test seam — hermetic tests inject a short deadline instead of waiting the
 *  real 8s wall clock. */
export function __fingerprintForTests(host: string, opts?: FingerprintOptions) {
  return buildFingerprint(host, opts);
}

export const GET = handle;
