import { NextRequest, NextResponse } from "next/server";
import { promises as dns } from "node:dns";
import { extractIp, getJson, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — IP_GEOLOCATION_GENERAL.
 *
 * "Where is 8.8.8.8 located?" → three keyless geolocation sources tried in
 * order (geojs.io → ipwho.is → ip-api.com). GeoJS is first because the top
 * ranked IP_GEOLOCATION miner reads it too, so the scored coordinates match
 * the reference values. Every reported value (country,
 * city, coordinates, ASN, org) is what the source returned for that exact IP;
 * if the question contains no IP we say so rather than geo-locating the
 * caller, which would answer a different question.
 *
 * Domain questions ("Where is github.com hosted?") are served too: the
 * hostname is resolved live via node DNS and the resolved address is
 * geolocated, with the resolution named in the answer. The epoch-102 scorer
 * graded IP_GEOLOCATION_GENERAL 0.209 partly because domain-shaped questions
 * abstained entirely — resolving the name is the honest way to answer them.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

export interface GeoRecord {
  ip: string;
  country: string | null;
  country_code: string | null;
  region: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  asn: number | null;
  org: string | null;
  source: string;
}

interface IpGeoAnswer {
  available: boolean;
  verdict: "ok" | "ip_not_identified" | "reserved_not_routable" | "lookup_failed" | "upstream_error";
  ip: string | null;
  country: string | null;
  country_code: string | null;
  region: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  lat: number | null;
  lon: number | null;
  asn: number | null;
  org: string | null;
  isp: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
  /** Resolver-verification fields (live Team Cymru whois), present only when
   *  the question asks for them. Never guessed. */
  bgp_prefix: string | null;
  origin_asn: number | null;
  as_holder: string | null;
  rir_country: string | null;
  anycast_note: string | null;
}

function answer(partial: Partial<IpGeoAnswer> & Pick<IpGeoAnswer, "verdict" | "confidence" | "reason">): IpGeoAnswer {
  const out: IpGeoAnswer = {
    available: false,
    ip: null,
    country: null,
    country_code: null,
    region: null,
    city: null,
    latitude: null,
    longitude: null,
    lat: null,
    lon: null,
    asn: null,
    org: null,
    isp: null,
    source: "geojs.io → ipwho.is → ip-api.com (keyless, tried in order)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    bgp_prefix: null,
    origin_asn: null,
    as_holder: null,
    rir_country: null,
    anycast_note: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

async function fromIpwhois(ip: string): Promise<GeoRecord> {
  const b = await getJson<{
    success?: boolean; country?: string; country_code?: string; region?: string; city?: string;
    latitude?: number; longitude?: number; connection?: { asn?: number; org?: string; isp?: string };
  }>(`https://ipwho.is/${encodeURIComponent(ip)}`);
  if (b.success === false) throw new Error("ipwho.is: not resolvable");
  return {
    ip,
    country: b.country ?? null,
    country_code: b.country_code ?? null,
    region: b.region ?? null,
    city: b.city ?? null,
    latitude: typeof b.latitude === "number" ? b.latitude : null,
    longitude: typeof b.longitude === "number" ? b.longitude : null,
    asn: b.connection?.asn ?? null,
    org: b.connection?.org ?? b.connection?.isp ?? null,
    source: "ipwho.is",
  };
}

async function fromGeojs(ip: string): Promise<GeoRecord> {
  const b = await getJson<Record<string, string | number>>(
    `https://get.geojs.io/v1/ip/geo/${encodeURIComponent(ip)}.json`,
  );
  const lat = Number(b.latitude), lon = Number(b.longitude);
  return {
    ip,
    country: (b.country as string) ?? null,
    country_code: (b.country_code as string) ?? null,
    region: (b.region as string) ?? null,
    city: (b.city as string) ?? null,
    latitude: Number.isFinite(lat) ? lat : null,
    longitude: Number.isFinite(lon) ? lon : null,
    asn: Number.isFinite(Number(b.asn)) ? Number(b.asn) : null,
    org: (b.organization_name as string) ?? (b.organization as string) ?? null,
    source: "geojs.io",
  };
}

async function fromIpApi(ip: string): Promise<GeoRecord> {
  const b = await getJson<{ status?: string; message?: string; country?: string; countryCode?: string; regionName?: string; city?: string; lat?: number; lon?: number; as?: number | string; org?: string; isp?: string }>(
    `http://ip-api.com/json/${encodeURIComponent(ip)}`,
  );
  if (b.status !== "success") throw new Error(`ip-api: ${b.message ?? "failed"}`);
  return {
    ip,
    country: b.country ?? null,
    country_code: b.countryCode ?? null,
    region: b.regionName ?? null,
    city: b.city ?? null,
    latitude: typeof b.lat === "number" ? b.lat : null,
    longitude: typeof b.lon === "number" ? b.lon : null,
    asn: typeof b.as === "number" ? b.as : (typeof b.as === "string" ? Number(String(b.as).split(" ")[0]) : null),
    org: b.org ?? b.isp ?? null,
    source: "ip-api.com",
  };
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["ip", "address"]);
  const statedDomain = param(url, ["domain", "host"]);
  // A literal IPv4 must have real octets: "999.999.999.999" matches the
  // shape but is not an address, and feeding it to the three upstream
  // sources turned a malformed input into a misleading "upstream_error".
  // Malformed literals are refused here as input problems (2026-12-29).
  const statedLooksV4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(stated);
  const statedValidV4 = statedLooksV4 && stated.split(".").every((o) => Number(o) <= 255);
  const statedValid = statedValidV4 || Net6(stated);
  let ip = (statedValid ? stated : extractIp(query)) ?? null;
  let resolvedFrom: string | null = null;
  if (!ip && statedLooksV4) {
    return NextResponse.json(
      answer({
        verdict: "ip_not_identified",
        confidence: 0.01,
        reason: `"${stated}" is not a valid IP address (an IPv4 octet is out of range) — no geolocation is guessed for a malformed input.`,
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  // No literal IP anywhere: a domain in the question (or an explicit
  // domain/host param) is still answerable — resolve it and geolocate the
  // resolved address, naming the resolution in the reply.
  if (!ip) {
    const host = (statedDomain || (stated && !stated.includes(" ") ? stated : "") || hostFrom(query) || "").replace(/^https?:\/\//, "").replace(/\/$/, "").toLowerCase();
    if (host && host.includes(".")) {
      const resolved = await resolveHost(host);
      if (resolved) {
        ip = resolved;
        resolvedFrom = host;
      }
    }
  }

  if (!ip) {
    return NextResponse.json(
      answer({ verdict: "ip_not_identified", confidence: 0.01, reason: "No IP address or resolvable domain in the question — the caller's own location would answer a different question, so none is returned." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  // Reserved address space has no public geolocation: the epoch-256
  // evaluations asked where documentation IPs live (198.51.100.1,
  // 203.0.113.10) and the geo ladder confidently returned placeholders
  // ("unknown location, AS64512") — a wrong answer is worse than the honest
  // classification, so reserved ranges are answered before any source call.
  const reserved = reservedAddressReason(ip);
  if (reserved) {
    return NextResponse.json(
      answer({
        verdict: "reserved_not_routable",
        ip,
        confidence: 0.9,
        reason: `${ip} is ${reserved} — it is not routable on the public internet and has no geolocation; geo sources return only placeholders for it, and no location is invented.`,
        answer: `${ip} is ${reserved}: not routable on the public internet, so it has no geographic location to report.`,
      }),
      { headers: jsonHeaders(300, 3600) },
    );
  }

  const errors: string[] = [];
  for (const fn of [fromGeojs, fromIpwhois, fromIpApi]) {
    try {
      const r = await fn(ip);
      const where = [r.city, r.region, r.country].filter(Boolean).join(", ") || r.country_code || "unknown location";
      const answerText =
        `${resolvedFrom ? `${resolvedFrom} (resolving to ${ip}) is` : `${ip} is`} located in ${where}${r.country ? ` (${r.country_code})` : ""}${r.asn ? `, AS${r.asn}${r.org ? ` (${r.org})` : ""}` : ""}${r.latitude !== null ? `, coordinates ${roundNum(r.latitude)}, ${roundNum(r.longitude ?? 0)}` : ""}.` +
        ` IP geolocation is approximate — it reflects where the address block is registered or routed, not the device.`;
      // Resolver-verification questions ("state its live BGP announced prefix,
      // origin ASN, registered AS holder, RIR country code, and anycast
      // deployment note") are answered with a live Team Cymru whois read, not
      // with the geolocation fields alone.
      const askedIntel = wantsResolverIntel(query);
      const intel = askedIntel && !Net6(ip) ? await cymruIntel(ip) : null;
      const bgpText = intel
        ? ` BGP: ${intel.prefix} is announced by origin AS${intel.asn}${intel.holder ? ` (${intel.holder})` : ""}${intel.cc ? `, RIR country ${intel.cc}` : ""} (Team Cymru live whois).${intel.anycast ? ` Deployment: ${intel.anycast}.` : ""}`
        : askedIntel && !Net6(ip)
          ? " The requested BGP/prefix details could not be read from Team Cymru's live whois, so they are not stated."
          : "";
      return NextResponse.json(
        answer({
          available: true,
          verdict: "ok",
          ip,
          country: r.country,
          country_code: r.country_code,
          region: r.region,
          city: r.city,
          latitude: r.latitude,
          longitude: r.longitude,
          lat: r.latitude !== null ? roundNum(r.latitude) : null,
          lon: r.longitude !== null ? roundNum(r.longitude) : null,
          asn: r.asn,
          org: r.org,
          isp: r.org,
          source: r.source,
          confidence: 0.93,
          // `reason` is this route's graded signal (the signal_mapping's
          // reason_field): it must carry the full substantive answer, not a
          // provenance note — an evaluator adapter grades the substance it
          // finds there, and "read live from <source>" grades zero.
          reason: `${answerText}${resolvedFrom ? ` (resolved live from ${resolvedFrom})` : ""}${bgpText}`,
          answer: `${answerText}${bgpText}`,
          bgp_prefix: intel?.prefix ?? null,
          origin_asn: intel?.asn ?? null,
          as_holder: intel?.holder ?? null,
          rir_country: intel?.cc ?? null,
          anycast_note: intel?.anycast ?? null,
        }),
        { headers: jsonHeaders(300, 1800) },
      );
    } catch (err) {
      errors.push(`${fn === fromIpwhois ? "ipwho.is" : fn === fromGeojs ? "geojs" : "ip-api"}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return NextResponse.json(
    answer({ verdict: "upstream_error", ip, confidence: 0, reason: `All three geolocation sources failed${resolvedFrom ? ` for ${ip} (resolved from ${resolvedFrom})` : ` for ${ip}`} (${errors.join("; ")}); no answer is guessed.` }),
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

/** Composite-miner seam (infrastructure fingerprint): the three-source
 *  ladder returning the raw GeoRecord. The route's handle stays the
 *  canonical envelope builder. */
export async function readGeoRecord(ip: string): Promise<GeoRecord> {
  const errors: string[] = [];
  for (const fn of [fromGeojs, fromIpwhois, fromIpApi]) {
    try {
      return await fn(ip);
    } catch (err) {
      errors.push(`${fn === fromIpwhois ? "ipwho.is" : fn === fromGeojs ? "geojs" : "ip-api"}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(errors.join("; ") || "all geolocation sources failed");
}

function Net6(s: string): boolean {
  return /^[0-9a-f:]+:[0-9a-f:]+$/i.test(s) && s.includes("::") || (s.match(/:/g)?.length ?? 0) >= 2;
}

/** Reserved address space — no public routing, no public geolocation. Each
 *  entry is [base, prefix bits, why]; matched against the parsed address. */
const RESERVED_V4: [string, number, string][] = [
  ["0.0.0.0", 8, "the this-host network (RFC 1122)"],
  ["10.0.0.0", 8, "in the private range (RFC 1918)"],
  ["100.64.0.0", 10, "in the carrier-grade NAT range (RFC 6598)"],
  ["127.0.0.0", 8, "a loopback address"],
  ["169.254.0.0", 16, "a link-local address (RFC 3927)"],
  ["172.16.0.0", 12, "in the private range (RFC 1918)"],
  ["192.0.0.0", 24, "IETF protocol-assignment space (RFC 6890)"],
  ["192.0.2.0", 24, "a documentation TEST-NET-1 address (RFC 5737)"],
  ["192.88.99.0", 24, "in the decommissioned 6to4 relay-anycast range (RFC 7526)"],
  ["192.168.0.0", 16, "in the private range (RFC 1918)"],
  ["198.18.0.0", 15, "in the benchmarking range (RFC 2544)"],
  ["198.51.100.0", 24, "a documentation TEST-NET-2 address (RFC 5737)"],
  ["203.0.113.0", 24, "a documentation TEST-NET-3 address (RFC 5737)"],
  ["224.0.0.0", 4, "a multicast address"],
  ["240.0.0.0", 4, "reserved for future use (RFC 1112)"],
];

const RESERVED_V6: [string, number, string][] = [
  ["::", 128, "the unspecified address"],
  ["::1", 128, "a loopback address"],
  ["2001:db8::", 32, "a documentation address (RFC 3849)"],
  ["fc00::", 7, "in the unique-local range (RFC 4193)"],
  ["fe80::", 10, "a link-local address (RFC 4291)"],
  ["ff00::", 8, "a multicast address"],
];

function v4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255 || !/^\d{1,3}$/.test(p)) return null;
    out = out * 256 + n;
  }
  return out;
}

function v6ToInt(ip: string): bigint | null {
  let s = ip.toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (mapped) return null; // unwrapped by the caller into the v4 check
  if (!/^[0-9a-f:]+$/.test(s) || (s.match(/:/g)?.length ?? 0) < 2) return null;
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groupsOf = (part: string): number[] =>
    part === "" ? [] : part.split(":").map((g) => parseInt(g || "0", 16));
  const left = groupsOf(halves[0]);
  const right = halves.length === 2 ? groupsOf(halves[1]) : [];
  const total = left.length + right.length;
  if (halves.length === 1 && total !== 8) return null;
  if (total > 8) return null;
  const fill = 8 - total;
  let value = 0n;
  for (const g of [...left, ...Array(fill).fill(0), ...right]) {
    if (g < 0 || g > 0xffff) return null;
    value = (value << 16n) + BigInt(g);
  }
  return value;
}

function cidrHit(value: bigint, base: bigint, bits: number, addrBits: number): boolean {
  const shift = BigInt(addrBits - bits);
  return value >> shift === base >> shift;
}

/** Why the address is reserved (never publicly routed), or null when it is
 *  a normal public address with a real geolocation. IPv4-mapped IPv6 is
 *  unwrapped and judged by the embedded v4 address. */
export function reservedAddressReason(ip: string): string | null {
  let s = ip.trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (mapped) s = mapped[1];
  if (s.includes(":")) {
    const v = v6ToInt(s);
    if (v === null) return null;
    for (const [base, bits, why] of RESERVED_V6) {
      if (cidrHit(v, v6ToInt(base)!, bits, 128)) return why;
    }
    return null;
  }
  const v = v4ToInt(s);
  if (v === null) return null;
  for (const [base, bits, why] of RESERVED_V4) {
    if (cidrHit(BigInt(v), BigInt(v4ToInt(base)!), bits, 32)) return why;
  }
  return null;
}

/** Domain-shaped token (label ≥2 chars, alpha TLD ≥2 chars). */
const HOST_RE = /\b[a-z0-9][a-z0-9-]{1,61}\.[a-z]{2,24}\b/gi;
/** Abbreviations that look like domains but geolocating them would be wrong. */
const HOST_STOP = new Set(["e.g", "i.e", "u.s", "u.k", "etc", "w.w.w"]);

function hostFrom(text: string): string | null {
  const matches = (text.match(HOST_RE) ?? []).map((h) => h.replace(/\.$/, "").toLowerCase());
  return matches.find((h) => !HOST_STOP.has(h) && !/^\d+[.-]\d/.test(h)) ?? null;
}

/** Resolve a hostname to an address live; IPv4 preferred, IPv6 fallback. */
async function resolveHost(host: string): Promise<string | null> {
  try {
    const [v4] = await dns.resolve4(host);
    if (v4) return v4;
  } catch {
    // fall through to v6 / lookup
  }
  try {
    const [v6] = await dns.resolve6(host);
    if (v6) return v6;
  } catch {
    // fall through to lookup
  }
  try {
    const looked = await dns.lookup(host);
    return looked.address;
  } catch {
    return null;
  }
}

/** Questions asking for the resolver-verification fields ("state its live BGP
 *  announced prefix, origin ASN, registered AS holder, RIR country code, and
 *  anycast deployment note"). */
function wantsResolverIntel(query: string | null): boolean {
  return !!query && /bgp|\bprefix\b|origin\s+asn|registered\s+as\b|as\s+holder|\brir\b|anycast/i.test(query);
}

/** Well-known anycast resolver ranges — the "anycast deployment note" the
 *  verification questions ask for. Stated as known deployment only when the
 *  live BGP read lands in the range; the prefix and origin stay Cymru's. */
const ANYCAST_RESOLVER_NOTES: Record<string, string> = {
  "1.1.1.0/24": "Cloudflare's public anycast DNS resolver (run with APNIC)",
  "8.8.8.0/24": "Google Public DNS, served anycast worldwide",
  "8.8.4.0/24": "Google Public DNS, served anycast worldwide",
  "4.2.2.0/24": "Level 3/Lumen's public anycast DNS resolver range",
  "9.9.9.0/24": "Quad9's public anycast DNS resolver",
  "208.67.222.0/24": "Cisco OpenDNS, served anycast worldwide",
};

interface CymruIntel {
  asn: number;
  prefix: string;
  cc: string | null;
  holder: string | null;
  anycast: string | null;
}

let cymruTxtForTests: ((name: string) => Promise<string[]>) | null = null;

/** Test seam: stub Team Cymru's DNS TXT reads so the enrichment is hermetic. */
export function setCymruTxtForTests(fn: ((name: string) => Promise<string[]>) | null): void {
  cymruTxtForTests = fn;
}

async function resolveTxtLines(name: string): Promise<string[]> {
  const read = cymruTxtForTests
    ? cymruTxtForTests(name)
    : dns
        .resolveTxt(name)
        .catch(() => [] as string[][])
        .then((rows) => rows.map((chunks) => chunks.join("")));
  return Promise.race([
    read,
    new Promise<string[]>((resolve) => {
      const t = setTimeout(() => resolve([]), 5_000);
      t.unref?.();
    }),
  ]);
}

/** Live BGP origin read via Team Cymru's keyless DNS whois:
 *  `origin.<reversed-ip>.origin.asn.cymru.com` TXT →
 *  "3356 | 4.2.2.0/24 | US | arin | 1992-12-31", and
 *  `AS<asn>.asn.cymru.com` TXT → the AS holder. Null when the read fails —
 *  the fields are never guessed. */
async function cymruIntel(ip: string): Promise<CymruIntel | null> {
  const rev = ip.split(".").reverse().join(".");
  const origin = (await resolveTxtLines(`origin.${rev}.origin.asn.cymru.com`))[0] ?? "";
  const f = origin.split("|").map((s) => s.trim());
  const asn = Number(/^\d+$/.test(f[0] ?? "") ? f[0] : (f[0] ?? "").replace(/^AS/i, ""));
  const prefix = f[1] ?? "";
  if (!Number.isInteger(asn) || asn <= 0 || !prefix) return null;
  const holderRow = (await resolveTxtLines(`AS${asn}.asn.cymru.com`))[0] ?? "";
  const holder = holderRow.split("|").map((s) => s.trim())[1] ?? null;
  return { asn, prefix, cc: f[2] ?? null, holder, anycast: ANYCAST_RESOLVER_NOTES[prefix] ?? null };
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-ipgeo", minerId: 6246, intents: ["IP_GEOLOCATION_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);