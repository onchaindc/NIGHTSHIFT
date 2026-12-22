/**
 * Threat enrichment for the CVE package scan — FIRST EPSS + CISA KEV.
 *
 * Two authoritative, keyless sources, read under the scan's remaining
 * deadline and labeled per fact:
 *  - EPSS (api.first.org/data/v1/epss): exploit-probability score and
 *    percentile for the CVE ids the scan surfaced. One bulk call for the
 *    whole list; a missing id is simply absent, a failed read is unknown.
 *  - CISA KEV (known_exploited_vulnerabilities.json): the US federal
 *    catalog of actively exploited CVEs. The feed is large (~MBs) so it is
 *    fetched at most once per 12h per lambda instance and indexed by cveID.
 *
 * The per-vuln label vocabulary is the one the build plan asks for:
 *  - "exposed"  — the CVE is CISA-KEV-listed: exploitation observed in the
 *                 wild, the strongest statement available;
 *  - "confirmed" — EPSS scored it (probabilistic confirmation) and KEV did
 *                 not list it;
 *  - "unknown"  — neither source answered; nothing is inferred from a
 *                 failed read.
 */

import { UA } from "@/lib/minerx";

interface EpssItem {
  cve?: string;
  epss?: string;
  percentile?: string;
}

interface EpssResponse {
  data?: EpssItem[];
  total_results?: number;
}

interface KevFeed {
  count?: number;
  title?: string;
  dateReleased?: string;
  vulnerabilities?: Array<{ cveID?: string; dateAdded?: string; knownRansomwareCampaignUse?: string }>;
}

export interface EpssFact {
  score: number | null;
  percentile: number | null;
  label: "confirmed" | "unknown";
  source: string | null;
  retrieved_at: string | null;
}

export interface KevFact {
  listed: boolean;
  date_added: string | null;
  ransomware_use: string | null;
  label: "confirmed" | "unknown";
  source: string | null;
  retrieved_at: string | null;
}

export interface EnrichmentFact {
  label: "exposed" | "confirmed" | "unknown";
  epss: EpssFact;
  kev: KevFact;
}

/* ---- caches: successes only, failures retry next request --------------- */

interface CacheEntry {
  at: number;
  value: unknown;
}
const epssCache = new Map<string, CacheEntry>(); // key: "CVE-A,CVE-B" (single canonical sorted list)
const kevIndex = { at: 0, map: null as Map<string, { dateAdded: string | null; ransomware: string | null }> | null };
const EPSS_TTL_MS = 24 * 60 * 60 * 1000; // scores update daily
const KEV_TTL_MS = 12 * 60 * 60 * 1000; // catalog updates ~daily
const KEV_TIMEOUT_MS = 4_000; // big feed; a cold slow read must not eat the scan budget

export function __clearEnrichmentCacheForTests(): void {
  epssCache.clear();
  kevIndex.at = 0;
  kevIndex.map = null;
}

async function fetchJson<T>(url: string, init: RequestInit | undefined, timeoutMs: number): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json", ...(init?.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
      ...init,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** EPSS for one batch of CVE ids — one bulk call, cached 24h. */
async function fetchEpss(cves: string[], timeoutMs: number): Promise<Map<string, { score: number; percentile: number }>> {
  const out = new Map<string, { score: number; percentile: number }>();
  if (cves.length === 0) return out;
  const list = [...cves].sort().join(",");
  const hit = epssCache.get(list);
  if (hit && Date.now() - hit.at <= EPSS_TTL_MS) {
    return hit.value as Map<string, { score: number; percentile: number }>;
  }
  const body = await fetchJson<EpssResponse>(
    `https://api.first.org/data/v1/epss?cve=${encodeURIComponent(list)}`,
    undefined,
    timeoutMs,
  );
  for (const item of body?.data ?? []) {
    if (item.cve && item.epss !== undefined) {
      const score = Number(item.epss);
      const percentile = item.percentile !== undefined ? Number(item.percentile) : NaN;
      if (Number.isFinite(score)) out.set(item.cve.toUpperCase(), { score, percentile: Number.isFinite(percentile) ? percentile : 0 });
    }
  }
  if (body?.data?.length) epssCache.set(list, { at: Date.now(), value: out });
  return out;
}

/** The KEV index — cveID → {dateAdded, ransomware}, cached 12h per instance. */
async function fetchKevIndex(timeoutMs: number): Promise<Map<string, { dateAdded: string | null; ransomware: string | null }> | null> {
  if (kevIndex.map && Date.now() - kevIndex.at <= KEV_TTL_MS) return kevIndex.map;
  const body = await fetchJson<KevFeed>(
    "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
    undefined,
    timeoutMs,
  );
  if (!body?.vulnerabilities?.length) return kevIndex.map; // failed read: keep a stale warm index if one exists
  const map = new Map<string, { dateAdded: string | null; ransomware: string | null }>();
  for (const v of body.vulnerabilities) {
    if (v.cveID) map.set(v.cveID.toUpperCase(), { dateAdded: v.dateAdded ?? null, ransomware: v.knownRansomwareCampaignUse ?? null });
  }
  kevIndex.map = map;
  kevIndex.at = Date.now();
  return map;
}

/** Enrich a set of CVE ids under the scan's remaining budget. Every fact
 *  carries its own label; the composite label is exposed > confirmed >
 *  unknown. A failed source is unknown, never assumed negative. */
export async function enrichCves(cves: string[], timeoutMs: number, retrievedAt: string): Promise<Map<string, EnrichmentFact>> {
  const facts = new Map<string, EnrichmentFact>();
  const unique = [...new Set(cves)].filter(Boolean).slice(0, 20);
  if (unique.length === 0) return facts;
  const [epss, kev] = await Promise.all([
    fetchEpss(unique, Math.max(250, Math.min(timeoutMs, 4_000))),
    fetchKevIndex(Math.max(250, Math.min(timeoutMs, KEV_TIMEOUT_MS))),
  ]);
  for (const cve of unique) {
    const e = epss.get(cve.toUpperCase());
    const k = kev?.get(cve.toUpperCase());
    const epssFact: EpssFact = e
      ? { score: e.score, percentile: e.percentile, label: "confirmed", source: "FIRST EPSS (api.first.org/data/v1/epss)", retrieved_at: retrievedAt }
      : { score: null, percentile: null, label: "unknown", source: null, retrieved_at: null };
    const kevFact: KevFact = kev
      ? {
          listed: Boolean(k),
          date_added: k?.dateAdded ?? null,
          ransomware_use: k?.ransomware ?? null,
          label: "confirmed",
          source: "CISA Known Exploited Vulnerabilities catalog",
          retrieved_at: retrievedAt,
        }
      : { listed: false, date_added: null, ransomware_use: null, label: "unknown", source: null, retrieved_at: null };
    const label: EnrichmentFact["label"] = k ? "exposed" : e ? "confirmed" : "unknown";
    facts.set(cve, { label, epss: epssFact, kev: kevFact });
  }
  return facts;
}
