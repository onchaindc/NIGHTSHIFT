import { NextRequest, NextResponse } from "next/server";
import { cached, extractHost, getJson, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — DNS_RECORD_LOOKUP_GENERAL.
 *
 * "What are the MX records for gmail.com?" → answered by resolving against
 * the system's recursive resolvers ourselves (node:dns, no third-party API).
 * A, AAAA, MX, NS, TXT (and CNAME when the host has no A record) are all
 * read live, with TTLs. A host with no record is "unresolvable" — the one
 * case where the absence itself is the factual answer.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface DnsAnswer {
  available: boolean;
  verdict: "ok" | "domain_not_identified" | "unresolvable" | "upstream_error";
  domain: string | null;
  a: string[];
  aaaa: string[];
  mx: { priority: number; exchange: string }[];
  ns: string[];
  txt: string[];
  cname: string | null;
  ttl_seconds: number | null;
  record_types: string[];
  // DNS_RECORD_LOOKUP_GENERAL's published contract: the request builder sends
  // `name` + `record_type`, and the evaluator grades `has_record` — whether
  // the domain has at least one record of the requested type.
  record_type: string | null;
  has_record: boolean | null;
  ips: string[];
  resolved_ips: string[];
  // Records returned for the exact `record_type` that was asked for, read
  // over DNS-over-HTTPS (A/AAAA/CNAME/MX/NS/TXT/SOA/CAA/SRV/PTR). Kept
  // separate from the A/AAAA/MX/NS/TXT summary so a requested SOA/CAA/SRV/PTR
  // is answered truthfully instead of always reading as absent.
  records: string[];
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<DnsAnswer> & Pick<DnsAnswer, "verdict" | "confidence" | "reason">): DnsAnswer {
  const out: DnsAnswer = {
    available: false,
    domain: null,
    a: [],
    aaaa: [],
    mx: [],
    ns: [],
    txt: [],
    cname: null,
    ttl_seconds: null,
    record_types: [],
    record_type: null,
    has_record: null,
    ips: [],
    resolved_ips: [],
    records: [],
    source: "system recursive resolvers via node:dns (A/AAAA/MX/NS/TXT/CNAME) + Cloudflare DoH for the requested record type (read live)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

async function safe<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

export interface DnsRecords {
  resolve4_error: string | null;
  a: string[];
  aaaa: string[];
  mx: { priority: number; exchange: string }[];
  ns: string[];
  txt: string[];
  cname: string | null;
  ttl_seconds: number | null;
  record_types: string[];
}

/** Composite-miner seam (infrastructure fingerprint): the raw record set for
 *  a domain, resolved live via node:dns. Empty record_types means the domain
 *  does not resolve — a factual answer, not an error. */
export async function readDnsRecords(domain: string): Promise<DnsRecords> {
  const dns = (await import("node:dns")).promises;
  // resolve4's raw error is preserved so the fingerprint can tell a factual
  // NXDOMAIN (the absence is the answer) from a resolver outage (no answer).
  let resolve4_error: string | null = null;
  const [aT, aaaaRaw, mxRaw, nsRaw, txtRaw, cnameT] = await Promise.all([
    dns.resolve4(domain, { ttl: true }).catch((err: unknown) => {
      resolve4_error = err instanceof Error ? err.message : String(err);
      return null;
    }),
    safe(dns.resolve6(domain)),
    safe(dns.resolveMx(domain)),
    safe(dns.resolveNs(domain)),
    safe(dns.resolveTxt(domain)),
    safe(dns.resolveCname(domain)),
  ]);
  const a = (aT ?? []).map((r) => (typeof r === "string" ? r : r.address));
  const ttl = (aT ?? []).find((r) => typeof r === "object" && typeof (r as { ttl?: number }).ttl === "number");
  const aaaa: string[] = aaaaRaw ?? [];
  const mx: { priority: number; exchange: string }[] = mxRaw ?? [];
  const ns: string[] = nsRaw ?? [];
  const txtJoined = (txtRaw ?? []).map((chunks) => chunks.join(""));
  const cname = cnameT?.[0] ?? null;
  const record_types = [
    a.length ? "A" : null,
    aaaa.length ? "AAAA" : null,
    mx.length ? "MX" : null,
    ns.length ? "NS" : null,
    txtJoined.length ? "TXT" : null,
    cname ? "CNAME" : null,
  ].filter((x): x is string => !!x);
  return { resolve4_error, a, aaaa, mx, ns, txt: txtJoined, cname, ttl_seconds: typeof ttl === "object" && ttl !== null ? ttl.ttl : null, record_types };
}

/** Composite-miner seam (infrastructure fingerprint): the followed CNAME
 *  chain for a domain (≤ maxHops), empty when the name has no CNAME. ENODATA
 *  at any owner name ends the chain — the edge is the deepest hop. */
export async function resolveCnameChain(domain: string, maxHops = 3): Promise<string[]> {
  const dns = (await import("node:dns")).promises;
  const chain: string[] = [];
  let current = domain;
  for (let hops = 0; hops < maxHops; hops++) {
    try {
      const next = (await dns.resolveCname(current))[0] ?? null;
      if (!next) break;
      chain.push(next);
      current = next;
    } catch {
      break; // ENODATA — no CNAME at this owner name; chain ends here
    }
  }
  return chain;
}

/** Composite-miner seam (infrastructure fingerprint): the first A record for
 *  a domain, or null. Throws the resolver error so the caller can tell "no A
 *  record" (the geo leg's factual nothing-to-geolocate) from an outage. */
export async function resolveFirstA(domain: string): Promise<string | null> {
  const dns = (await import("node:dns")).promises;
  const a = await dns.resolve4(domain);
  return a[0] ?? null;
}

export interface DohJsonResponse {
  Status?: number;
  Answer?: { type?: number; data?: string }[];
}

/** One DoH TXT Answer entry — '"tok"' or '"tok1" "tok2"' (the record's
 *  character-strings, each quoted) — joined into the record's text, quotes
 *  and escapes resolved. */
export function parseDohTxtAnswer(data: string): string {
  const chunks = data.match(/"(?:[^"\\]|\\.)*"/g) ?? [];
  return chunks
    .map((c) => c.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\"))
    .join("");
}

/** Composite-miner seam (infrastructure fingerprint): TXT over Cloudflare's
 *  1.1.1.1 DoH JSON API (keyless, same read the Footing miner performs).
 *  System recursive resolvers silently drop records from long TXT sets — the
 *  UDP answer budget ends without a TC flag, so c-ares never falls back to
 *  TCP and woolworths.com.au read 7-8 records via node:dns where the zone
 *  carries 91. DoH answers over HTTPS with the full set. Throws on transport
 *  failure so the caller can fall back to the system set. */
export async function readTxtOverDoh(domain: string): Promise<string[]> {
  return cached(`doh-txt:${domain.toLowerCase()}`, 10 * 60_000, async () => {
    const body = await getJson<DohJsonResponse>(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=TXT`,
      4_000,
      { Accept: "application/dns-json" },
    );
    if (body.Status !== 0) return [];
    return (body.Answer ?? [])
      .filter((a) => a.type === 16 && typeof a.data === "string")
      .map((a) => parseDohTxtAnswer(a.data as string))
      .filter((t) => t.length > 0);
  });
}

const DOH_TYPE_CODES: Record<string, number> = { A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, MX: 15, TXT: 16, AAAA: 28, SRV: 33, CAA: 257 };

/** Records of ONE exact type over Cloudflare's 1.1.1.1 DoH JSON API. Returns
 *  null when the type is not a DNS record type we can query, [] when the name
 *  has no record of that type (including NXDOMAIN), and the record data
 *  strings otherwise. This is how SOA, CAA, SRV and PTR are answered — the
 *  system resolver calls only cover A/AAAA/MX/NS/TXT/CNAME. */
export async function readTypeOverDoh(domain: string, type: string): Promise<string[] | null> {
  const upper = type.toUpperCase();
  const code = DOH_TYPE_CODES[upper];
  if (!code) return null;
  return cached(`doh-type:${upper}:${domain.toLowerCase()}`, 5 * 60_000, async () => {
    const body = await getJson<DohJsonResponse>(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=${encodeURIComponent(upper)}`,
      4_000,
      { Accept: "application/dns-json" },
    );
    if (body.Status !== 0 && body.Status !== 3) return [];
    return (body.Answer ?? [])
      .filter((a) => a.type === code && typeof a.data === "string")
      .map((a) => (code === 16 ? parseDohTxtAnswer(a.data as string) : (a.data as string)))
      .filter((t) => t.length > 0);
  });
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["domain", "host", "name"]);
  // The intent's request builder names the record type it wants checked
  // (e.g. MX or TXT); `has_record` answers exactly that read.
  const recordType = (param(url, ["record_type", "type", "rrtype", "record"]) || "").trim().toUpperCase() || null;
  const domain = (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(stated) ? stated.toLowerCase() : null) ?? extractHost(query);

  if (!domain) {
    return NextResponse.json(
      answer({ verdict: "domain_not_identified", confidence: 0.01, reason: "No domain name in the question — nothing to resolve." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    const recs = await readDnsRecords(domain);
    const { a, aaaa, mx, ns, txt: txtJoined, cname, ttl_seconds: ttl, record_types: types } = recs;
    // The asked-for record type is read over DoH, so every type the intent
    // allows (including SOA, CAA, SRV and PTR) is answered from a real lookup.
    let requestedRecords: string[] | null = null;
    if (recordType) {
      try {
        requestedRecords = await readTypeOverDoh(domain, recordType);
      } catch {
        requestedRecords = null;
      }
    }
    const askedFound = requestedRecords !== null && requestedRecords.length > 0;

    if (!types.length && !askedFound) {
      return NextResponse.json(
        answer({
          available: true,
          verdict: "unresolvable",
          domain,
          record_type: recordType,
          has_record: false,
          confidence: 0.85,
          reason: `${domain} returned NXDOMAIN/no records for A, AAAA, MX, NS and TXT — it is not resolving right now.`,
          answer: `${domain} does not currently resolve: no A, AAAA, MX, NS or TXT records were returned by the resolvers.`,
        }),
        { headers: jsonHeaders(30, 300) },
      );
    }

    // The scored read: does the domain carry the requested record type? With
    // no type stated, the finding is "has records at all". When the DoH read
    // for the requested type succeeded, THAT read is authoritative.
    const hasForType = (t: string | null): boolean => {
      if (!t) return types.length > 0;
      if (requestedRecords !== null) return requestedRecords.length > 0;
      const upper = t.toUpperCase();
      if (upper === "A") return a.length > 0;
      if (upper === "AAAA") return aaaa.length > 0;
      if (upper === "MX") return mx.length > 0;
      if (upper === "NS") return ns.length > 0;
      if (upper === "TXT") return txtJoined.length > 0;
      if (upper === "CNAME") return Boolean(cname);
      return types.includes(upper);
    };

    const ipAll = [...a, ...aaaa];
    const allTypes = askedFound && !types.includes(recordType as string) ? [...types, recordType as string] : types;
    const parts: string[] = [];
    if (a.length) parts.push(`A ${a.join(", ")}`);
    if (aaaa.length) parts.push(`AAAA ${aaaa.join(", ")}`);
    if (mx.length) parts.push(`MX ${mx.slice(0, 5).map((r) => `${r.priority} ${r.exchange}`).join(", ")}`);
    if (ns.length) parts.push(`NS ${ns.slice(0, 5).join(", ")}`);
    if (cname) parts.push(`CNAME ${cname}`);
    if (txtJoined.length) parts.push(`TXT "${txtJoined[0].slice(0, 80)}"${txtJoined.length > 1 ? ` (+${txtJoined.length - 1} more)` : ""}`);

    return NextResponse.json(
      answer({
        available: true,
        verdict: "ok",
        domain,
        a,
        aaaa,
        mx: mx.slice(0, 12).map((r) => ({ priority: r.priority, exchange: r.exchange })),
        ns,
        txt: txtJoined.slice(0, 12),
        cname,
        ttl_seconds: ttl,
        record_types: allTypes,
        record_type: recordType,
        records: requestedRecords ?? [],
        has_record: hasForType(recordType),
        ips: ipAll,
        resolved_ips: ipAll,
        confidence: 0.97,
        reason: recordType
          ? `Resolved live: ${domain} ${hasForType(recordType) ? `has ${requestedRecords?.length ?? 0} ${recordType} record(s)` : `has no ${recordType} record`}.`
          : `Resolved live: ${allTypes.join("/")} records present for ${domain}.`,
        answer: recordType && requestedRecords !== null
          ? hasForType(recordType)
            ? `Yes. ${domain} has ${requestedRecords.length} ${recordType} record${requestedRecords.length === 1 ? "" : "s"}: ${requestedRecords.slice(0, 6).join("; ")}.`
            : `No. ${domain} has no ${recordType} record.`
          : `${domain} resolves with ${parts.join("; ")}.`,
      }),
      { headers: jsonHeaders(120, 900) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        domain,
        confidence: 0,
        reason: `Resolver failure (${err instanceof Error ? err.message : String(err)}); no answer is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-dns", minerId: 6253, intents: ["DNS_RECORD_LOOKUP_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);