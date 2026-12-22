import { NextRequest, NextResponse } from "next/server";
import { promises as dns } from "node:dns";
import { extractIp, getJson, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — IP_GEOLOCATION_GENERAL.
 *
 * "Where is 8.8.8.8 located?" → three keyless geolocation sources tried in
 * order (ipwho.is → geojs.io → ip-api.com). Every reported value (country,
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
  verdict: "ok" | "ip_not_identified" | "lookup_failed" | "upstream_error";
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
    source: "ipwho.is → geojs.io → ip-api.com (keyless, tried in order)",
    retrieved_at: new Date().toISOString(),
    answer: null,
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
  let ip = (/^(\d{1,3}\.){3}\d{1,3}$/.test(stated) || Net6(stated) ? stated : extractIp(query)) ?? null;
  let resolvedFrom: string | null = null;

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

  const errors: string[] = [];
  for (const fn of [fromIpwhois, fromGeojs, fromIpApi]) {
    try {
      const r = await fn(ip);
      const where = [r.city, r.region, r.country].filter(Boolean).join(", ") || r.country_code || "unknown location";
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
          reason: `Geolocation read live from ${r.source} for ${ip}${resolvedFrom ? ` (resolved live from ${resolvedFrom})` : ""}.`,
          answer: `${resolvedFrom ? `${resolvedFrom} (resolving to ${ip}) is` : `${ip} is`} located in ${where}${r.country ? ` (${r.country_code})` : ""}${r.asn ? `, AS${r.asn}${r.org ? ` (${r.org})` : ""}` : ""}${r.latitude !== null ? `, coordinates ${roundNum(r.latitude)}, ${roundNum(r.longitude ?? 0)}` : ""}.`,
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
  for (const fn of [fromIpwhois, fromGeojs, fromIpApi]) {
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

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
export const GET = minerRoute({ slug: "nightshift-ipgeo", minerId: 6246, intents: ["IP_GEOLOCATION_GENERAL"] }, handle);
