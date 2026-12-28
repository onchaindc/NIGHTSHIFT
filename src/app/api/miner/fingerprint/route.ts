import { NextRequest, NextResponse } from "next/server";
import { extractHost, jsonHeaders, param, postToGet } from "@/lib/minerx";
import { readDnsRecords, readTxtOverDoh, resolveCnameChain, resolveFirstA } from "@/app/api/miner/dns/route";
import { readCert, connectErrorClass } from "@/app/api/miner/ssl/route";
import { readGeoRecord } from "@/app/api/miner/ipgeo/route";
import { assertPublicTarget } from "@/lib/watch/ssrf";
import { classifyEdge, type EdgeClassification } from "@/lib/cdn-classify";

/**
 * Composite miner — INFRASTRUCTURE_FINGERPRINT (not yet a canonical intent;
 * see the build-plan intent search). One question about a host, three live
 * reads that already exist as miners, run concurrently under one deadline:
 *
 *  - DNS  — readDnsRecords (node:dns, the dns miner's exact resolver work),
 *           with TXT read over Cloudflare 1.1.1.1 DoH when it returns the
 *           fuller set (system resolvers truncate long TXT sets), and the
 *           CNAME chain followed (≤3 hops) as edge evidence;
 *  - TLS  — readCert (node:tls, the ssl miner's handshake, SSRF-pinned via
 *           the shared assertPublicTarget discipline, port fixed at 443);
 *  - GEO  — readGeoRecord (ipwho.is → geojs.io → ip-api.com ladder, the
 *           ipgeo miner's order) for the first A record.
 *
 * Both the queried host and its www sibling are read (an apex query reads
 * apex + www.<apex>; a www query reads www + apex) — six component reads in
 * one parallel fan-out — and every result records the hostname it actually
 * read. The top-level dns/tls/geo are the "primary" read: the first variant
 * that resolved, so a dead apex with a live www still answers from the read
 * that worked; `results[]` always carries both reads verbatim.
 *
 * The geo read is classified with classifyEdge (src/lib/cdn-classify.ts):
 * geo_basis "cdn_edge" | "origin" with the provider labeled "from CNAME"
 * (authoritative) or "inferred from IP range" (ASN heuristic).
 *
 * Every component carries the plan's label vocabulary: "confirmed" — the
 * authoritative source answered for this host; "unknown" — the read failed
 * and nothing is inferred. ("exposed" is reserved for scan-shaped findings
 * like KEV listing; a fingerprint has no exploited/not-exploited axis.)
 * A fingerprint built entirely of failed reads is never dressed up as an
 * answer.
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
  /** Where the returned TXT set came from: Cloudflare DoH answers with the
   *  full set — system resolvers drop records from long TXT sets. */
  txt_source: "cloudflare-doh-1.1.1.1" | "system-resolvers";
  cname: string | null;
  cname_chain: string[];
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
  geo_basis: "cdn_edge" | "origin" | null;
  provider: string | null;
  provider_source: "from CNAME" | "inferred from IP range" | null;
}

/** The apex/www pair to read: an apex query reads www.<apex> as its second
 *  variant, a www query reads the bare apex — either way, both hosts. */
export function selectVariants(host: string): string[] {
  const stripped = host.replace(/^www\./i, "");
  return host === stripped ? [host, `www.${host}`] : [host, stripped];
}

async function dnsComponent(host: string): Promise<ComponentView<DnsData>> {
  try {
    // TXT rides Cloudflare DoH when it returns the fuller set: system
    // recursive resolvers drop records from long TXT sets (the UDP answer
    // budget ends without a TC flag) — woolworths.com.au read 7-8 records
    // via node:dns where the zone carries 91. Live 2026-12-23.
    const [recs, cname_chain, doh] = await Promise.all([
      readDnsRecords(host),
      resolveCnameChain(host),
      readTxtOverDoh(host)
        .then((txt) => ({ ok: true as const, txt }))
        .catch(() => ({ ok: false as const, txt: [] as string[] })),
    ]);
    const absenceIsFactual =
      recs.record_types.length > 0 || recs.resolve4_error === null || /ENOTFOUND|NXDOMAIN/i.test(recs.resolve4_error);
    if (recs.record_types.length === 0 && !absenceIsFactual) {
      // Resolver outage, not a factual absence — unknown, not "does not resolve".
      return component<DnsData>(null, null, `resolver failure: ${recs.resolve4_error}`);
    }
    // Fuller set wins; on a tie DoH's is preferred (cross-checked against a
    // second resolver class). A failed DoH read falls back to the system set.
    const txt = doh.ok && doh.txt.length >= recs.txt.length ? doh.txt : recs.txt;
    const txtSource: DnsData["txt_source"] = txt === doh.txt && doh.ok ? "cloudflare-doh-1.1.1.1" : "system-resolvers";
    // DoH can confirm TXT the system resolvers dropped — the type list must
    // name what the returned set actually carries.
    const record_types =
      txt.length && !recs.record_types.includes("TXT") ? [...recs.record_types, "TXT"] : recs.record_types;
    return component(
      {
        a: recs.a,
        aaaa: recs.aaaa,
        mx: recs.mx.slice(0, 8),
        ns: recs.ns.slice(0, 8),
        txt,
        txt_source: txtSource,
        cname: recs.cname,
        cname_chain,
        record_types,
        ttl_seconds: recs.ttl_seconds,
      },
      txtSource === "cloudflare-doh-1.1.1.1"
        ? "system recursive resolvers via node:dns; TXT over Cloudflare 1.1.1.1 DoH (system resolvers truncate long TXT sets) (read live)"
        : "system recursive resolvers via node:dns (read live)",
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
  const ip = await resolveFirstA(host).catch(() => null);
  if (!ip) {
    return component<GeoData>(null, null, "no A record resolved — nothing to geolocate");
  }
  try {
    const rec = await readGeoRecord(ip);
    return component(
      { ip: rec.ip, country: rec.country, country_code: rec.country_code, city: rec.city, asn: rec.asn, org: rec.org, geo_basis: null, provider: null, provider_source: null },
      rec.source,
      null,
    );
  } catch (err) {
    return component<GeoData>(null, null, err instanceof Error ? err.message : String(err));
  }
}

/** Attach geo_basis/provider/provider_source to the geo read from this
 *  variant's own DNS and IP evidence (pure — no extra lookups). */
function withEdgeClassification(dns: ComponentView<DnsData>, geo: ComponentView<GeoData>): ComponentView<GeoData> {
  if (!geo.data) return geo;
  const cls: EdgeClassification = classifyEdge(dns.data?.cname_chain ?? [], geo.data.asn, geo.data.org);
  return { ...geo, data: { ...geo.data, geo_basis: cls.geo_basis, provider: cls.provider, provider_source: cls.provider_source } };
}

export interface VariantResult {
  hostname: string;
  dns: ComponentView<DnsData>;
  tls: ComponentView<TlsData>;
  geo: ComponentView<GeoData>;
  available: boolean;
  verdict: "ok" | "unresolvable" | "upstream_error";
  label: "confirmed" | "unknown";
  components_confirmed: number;
  partial: boolean;
  elapsed_ms: number;
  answer: string;
}

async function readVariant(host: string, deadline: number): Promise<VariantResult> {
  const started = Date.now();
  const [dns, tls, geoRaw] = await Promise.all([
    dnsComponent(host),
    tlsComponent(host, deadline - Date.now()),
    geoComponent(host),
  ]);
  const geo = withEdgeClassification(dns, geoRaw);

  const notes: string[] = [];
  let partial = false;
  if (Date.now() >= deadline - 250 && [dns, tls, geo].some((c) => c.label === "unknown")) {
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
    const cnamePart = dns.data.cname ? `, CNAME ${dns.data.cname}` : "";
    parts.push(`resolves with ${dns.data.record_types.join("/")}${dns.data.a.length ? ` (A ${dns.data.a.join(", ")}${cnamePart})` : ""}`);
  } else if (dnsUnresolvable) {
    parts.push("does not resolve");
  }
  if (tls.data) {
    parts.push(`TLS ${tls.data.valid ? "valid" : "INVALID"} via ${tls.data.issuer ?? "unknown issuer"}, ${tls.data.days_remaining ?? "?"} days left`);
  }
  if (geo.data) {
    const place = `${geo.data.city ? `${geo.data.city}, ` : ""}${geo.data.country ?? "unknown"}`;
    const asnPart = geo.data.asn ? ` (AS${geo.data.asn} ${geo.data.org ?? ""})` : "";
    if (geo.data.geo_basis === "cdn_edge" && geo.data.provider) {
      parts.push(`served from ${place}${asnPart} — ${geo.data.provider} CDN edge, ${geo.data.provider_source}`);
    } else if (geo.data.geo_basis === "origin") {
      parts.push(`served from ${place}${asnPart} — origin server, not a CDN edge`);
    } else {
      parts.push(`hosted in ${place}${asnPart}`);
    }
  }
  const failures = [dns, tls, geo].filter((c) => c.label === "unknown").map((c) => c.error ?? "failed");
  const failurePart = failures.length && verdict !== "unresolvable" ? ` Unknown: ${failures.join("; ")}.` : "";
  const notePart = notes.length ? ` Partial: ${notes.join("; ")}.` : "";
  const answerText =
    verdict === "upstream_error"
      ? `No component read succeeded for ${host}; the fingerprint is unknown rather than guessed.`
      : `${host}: ${parts.join("; ") || "no component data"}.${failurePart}${notePart}`;

  return {
    hostname: host,
    dns,
    tls,
    geo,
    available: verdict !== "upstream_error",
    verdict,
    label,
    components_confirmed: confirmed,
    partial,
    elapsed_ms: Date.now() - started,
    answer: answerText,
  };
}

export async function buildFingerprint(host: string, opts?: FingerprintOptions) {
  const started = Date.now();
  const deadline = started + (opts?.deadlineMs ?? DEADLINE_MS);
  const variants = selectVariants(host);
  const results = await Promise.all(variants.map((v) => readVariant(v, deadline)));

  // Primary = the first variant that actually resolved, so a dead apex with
  // a live www still answers from the read that worked; otherwise the
  // queried host (keeping the factual "does not resolve" verdict).
  const primary =
    results.find((r) => r.dns.label === "confirmed" && r.dns.data !== null && r.dns.data.record_types.length > 0) ??
    results[0];

  const reason = results
    .map((r) => `${r.hostname}: ${r.components_confirmed}/3 confirmed (dns/tls/geo).${r.partial ? " Partial: component reads stopped at the 8s deadline." : ""}`)
    .join(" | ");

  return {
    available: primary.verdict !== "upstream_error",
    verdict: primary.verdict,
    host,
    read_host: primary.hostname,
    variants,
    results,
    label: primary.label,
    dns: primary.dns,
    tls: primary.tls,
    geo: primary.geo,
    components_confirmed: primary.components_confirmed,
    partial: results.some((r) => r.partial),
    deadline_ms: opts?.deadlineMs ?? DEADLINE_MS,
    elapsed_ms: Date.now() - started,
    source: "composite: node:dns (dns miner) + node:tls handshake (ssl miner) + ipwho.is→geojs.io→ip-api.com (ipgeo miner), keyless; apex and www.<domain> read live in parallel",
    retrieved_at: new Date().toISOString(),
    confidence: primary.verdict === "ok" ? 0.95 : primary.verdict === "unresolvable" ? 0.85 : 0,
    reason,
    answer: primary.answer,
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
        read_host: null,
        variants: [],
        results: [],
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

/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const POST = postToGet(handle);

export const GET = handle;
