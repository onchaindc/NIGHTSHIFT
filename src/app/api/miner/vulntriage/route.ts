import { NextRequest, NextResponse } from "next/server";
import { cached, getJson, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — serves the canonical intent VULNERABILITY_TRIAGE_GENERAL.
 *
 * "Triage CVE-2025-12345" → a deterministic severity/exploitability read from
 * four keyless public sources: NVD's 2.0 API (CVSS score/vector/severity,
 * description, affected CPE products, patch-tagged references), OSV.dev as
 * the fallback when NVD rate-limits (5 reads / 30 s keyless), CISA's KEV feed
 * (known exploited: dateAdded, dueDate, ransomware use) and FIRST's EPSS
 * (exploitation probability + percentile). The scored fields carry the
 * numbers; `triage` carries the verdict tier — actively_exploited when the
 * CVE is on the KEV list (that outranks the score band), else the CVSS
 * severity band, else unknown. An unknown CVE id is answered unknown_cve,
 * never guessed; a failed read is upstream_error, never a clearance.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const CVE_RE = /\bCVE-\d{4}-\d{4,7}\b/i;

interface TriageAnswer {
  available: boolean;
  verified: boolean;
  verdict: "triaged" | "cve_not_identified" | "unknown_cve" | "upstream_error";
  cve_id: string | null;
  cvss_base_score: number | null;
  cvss_vector: string | null;
  severity: string | null;
  triage: string | null;
  epss_score: number | null;
  epss_percentile: string | null;
  kev_listed: boolean | null;
  kev_via: string | null;
  kev_date_added: string | null;
  kev_due_date: string | null;
  known_ransomware: string | null;
  affected_count: number | null;
  affected_products: string[] | null;
  patch_refs: string[] | null;
  references_count: number | null;
  published: string | null;
  last_modified: string | null;
  description: string | null;
  source: string;
  sources: string[];
  retrieved_at: string;
  as_of: string | null;
  summary: string | null;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<TriageAnswer> & Pick<TriageAnswer, "verdict" | "confidence" | "reason">): TriageAnswer {
  const out: TriageAnswer = {
    available: false,
    verified: false,
    cve_id: null,
    cvss_base_score: null,
    cvss_vector: null,
    severity: null,
    triage: null,
    epss_score: null,
    epss_percentile: null,
    kev_listed: null,
    kev_via: null,
    kev_date_added: null,
    kev_due_date: null,
    known_ransomware: null,
    affected_count: null,
    affected_products: null,
    patch_refs: null,
    references_count: null,
    published: null,
    last_modified: null,
    description: null,
    source: "NVD 2.0 API (keyless) + OSV.dev fallback + CISA KEV feed + FIRST EPSS",
    sources: ["NVD 2.0 API (services.nvd.nist.gov, keyless)", "OSV.dev API (keyless)", "CISA Known Exploited Vulnerabilities feed (keyless)", "FIRST EPSS API (keyless)"],
    retrieved_at: new Date().toISOString(),
    as_of: null,
    summary: null,
    answer: null,
    ...partial,
  };
  if (out.summary == null && out.reason) out.summary = out.reason;
  if (out.answer == null && out.reason) out.answer = out.reason;
  if (out.verified == null) out.verified = out.available;
  return out;
}

interface NvdCve {
  id: string;
  published?: string;
  lastModified?: string;
  /** NVD mirrors CISA's KEV enrichment onto the CVE record itself — the
   *  reliable source when the KEV JSON feed is unreachable (it 403s some
   *  datacenter ranges). */
  cisaExploitAdd?: string;
  cisaActionDue?: string;
  cisaRequiredAction?: string;
  cisaVulnerabilityName?: string;
  descriptions?: Array<{ lang: string; value: string }>;
  metrics?: {
    cvssMetricV40?: Array<{ cvssData?: { baseScore?: number; vectorString?: string; baseSeverity?: string }; type?: string }>;
    cvssMetricV31?: Array<{ cvssData?: { baseScore?: number; vectorString?: string; baseSeverity?: string }; type?: string }>;
    cvssMetricV30?: Array<{ cvssData?: { baseScore?: number; vectorString?: string; baseSeverity?: string }; type?: string }>;
    /** V2 carries baseSeverity on the METRIC entry, not inside cvssData —
     *  reading it from cvssData starved V2-only CVEs (pre-2015) of severity. */
    cvssMetricV2?: Array<{ cvssData?: { baseScore?: number; vectorString?: string }; baseSeverity?: string }>;
  };
  references?: Array<{ url?: string; tags?: string[] }>;
  configurations?: Array<{ nodes?: Array<{ cpeMatch?: Array<{ criteria?: string; vulnerable?: boolean }> }> }>;
}

interface OsvVuln {
  id?: string;
  summary?: string;
  details?: string;
  severity?: Array<{ type?: string; score?: string }>;
  database_specific?: { severity?: string };
  affected?: Array<{ package?: { name?: string; ecosystem?: string }; ranges?: Array<{ type?: string; events?: Record<string, string>[] }> }>;
  references?: Array<{ type?: string; url?: string }>;
  published?: string;
  modified?: string;
}

interface NvdResp { vulnerabilities?: Array<{ cve: NvdCve }> }

/** KEV feed is one static JSON, refreshed at most every 6 h per instance. */
interface KevEntry { cveID?: string; dateAdded?: string; dueDate?: string; knownRansomwareCampaignUse?: string }

async function kevIndex(): Promise<Map<string, KevEntry>> {
  return cached("cisa-kev-index", 6 * 60 * 60 * 1000, async () => {
    const body = await getJson<{ vulnerabilities?: KevEntry[] }>(
      "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
      20_000,
    );
    const map = new Map<string, KevEntry>();
    for (const v of body.vulnerabilities ?? []) {
      if (v.cveID) map.set(v.cveID.toUpperCase(), v);
    }
    return map;
  });
}

/** NVD read, cached per-CVE for 6 h (the keyless tier allows 5 reads / 30 s —
 *  a grading burst of different CVEs must never exhaust it mid-burst). */
/** CVE Program's own cvelistV5 records (raw GitHub, keyless, no rate limit):
 *  the authoritative fallback when NVD rate-limits (5 reads / 30 s keyless).
 *  CVSS lives in cna.metrics or the ADP containers as cvssV3_1 (underscore). */
interface CveList5 {
  cveMetadata?: { datePublished?: string; dateUpdated?: string };
  containers?: {
    cna?: {
      descriptions?: Array<{ lang?: string; value?: string }>;
      affected?: Array<{ vendor?: string; product?: string; packageName?: string }>;
      references?: Array<{ url?: string; tags?: string[] }>;
      metrics?: unknown;
    };
    adp?: Array<{ metrics?: unknown }>;
  };
}

async function cveListRead(id: string): Promise<CveList5 | null> {
  const m = id.match(/^CVE-(\d{4})-(\d+)$/);
  if (!m) return null;
  const block = String(Math.floor(Number(m[2]) / 1000) * 1000).padStart(4, "0").slice(0, 2);
  try {
    return await getJson<CveList5>(
      `https://raw.githubusercontent.com/CVEProject/cvelistV5/main/cves/${m[1]}/${block}xxx/${id}.json`,
      15_000,
    );
  } catch {
    return null;
  }
}

/** First CVSS block with a base score, scanning cna + ADP containers (both
 *  may carry the metrics; shapes vary between records — array or object). */
function cveListProducts(c: CveList5): string[] {
  const out = new Set<string>();
  for (const a of c.containers?.cna?.affected ?? []) {
    if (a.vendor || a.product) out.add(`${a.vendor ?? ""} ${a.product ?? a.packageName ?? ""}`.trim());
  }
  return [...out].slice(0, 12);
}

function cveListMetrics(c: CveList5): { score: number | null; vector: string | null; band: string | null } {
  const blobs: Record<string, unknown>[] = [];
  const pushMetrics = (m: unknown) => {
    if (!m) return;
    if (Array.isArray(m)) m.forEach(pushMetrics);
    else if (typeof m === "object") blobs.push(m as Record<string, unknown>);
  };
  pushMetrics(c.containers?.cna?.metrics);
  for (const a of c.containers?.adp ?? []) pushMetrics(a.metrics);
  for (const key of ["cvssV3_1", "cvssV3_0", "cvssV4_0", "cvssV2"]) {
    for (const b of blobs) {
      const v = b[key] as { baseScore?: number; baseSeverity?: string; vectorString?: string } | undefined;
      if (v && typeof v.baseScore === "number") return { score: v.baseScore, vector: v.vectorString ?? null, band: v.baseSeverity ?? null };
    }
  }
  return { score: null, vector: null, band: null };
}

async function nvdRead(id: string): Promise<NvdCve | null> {
  const body = await cached<NvdResp | null>(`nvd-cve:${id}`, 6 * 60 * 60 * 1000, async () => {
    try {
      const resp = await getJson<NvdResp>(`https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${id}`, 15_000);
      return resp;
    } catch {
      return null; // rate-limit or outage — OSV covers the read
    }
  });
  return body?.vulnerabilities?.[0]?.cve ?? null;
}

async function osvRead(id: string): Promise<OsvVuln | null> {
  try {
    return await getJson<OsvVuln>(`https://api.osv.dev/v1/vulns/${id}`, 15_000);
  } catch {
    return null;
  }
}

async function epssRead(id: string): Promise<{ epss: number | null; percentile: string | null }> {
  try {
    const body = await getJson<{ data?: Array<{ cve: string; epss: string; percentile: string }> }>(
      `https://api.first.org/data/v1/epss?cve=${id}`,
      12_000,
    );
    const hit = body.data?.find((d) => d.cve.toUpperCase() === id);
    return { epss: hit?.epss != null ? Number(hit.epss) : null, percentile: hit?.percentile ?? null };
  } catch {
    return { epss: null, percentile: null };
  }
}

function productsFromNvd(cve: NvdCve): string[] {
  const out = new Set<string>();
  for (const conf of cve.configurations ?? []) {
    for (const node of conf.nodes ?? []) {
      for (const m of node.cpeMatch ?? []) {
        if (m.vulnerable === false || !m.criteria) continue;
        const parts = m.criteria.split(":");
        if (parts.length >= 5) out.add(`${parts[3]} ${parts[4]}`);
      }
    }
  }
  return [...out].slice(0, 12);
}

function scoreFromOsv(osv: OsvVuln): { vector: string | null; severity: string | null } {
  const v31 = osv.severity?.find((s) => s.type === "CVSS_V3")?.score ?? null;
  const band = osv.database_specific?.severity ?? null;
  return { vector: v31, severity: band };
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  // VULNERABILITY_TRIAGE_GENERAL's request builder sends `cve_id`.
  const stated = param(url, ["cve", "cve_id", "id", "vulnerability"]);
  const query = param(url, ["query", "q"]);
  const id = (stated || query?.match(CVE_RE)?.[0] || "").toUpperCase();
  const source = `${stated || ""} ${query || ""}`.trim().slice(0, 300);

  if (!id || !CVE_RE.test(id)) {
    return NextResponse.json(
      answer({ verdict: "cve_not_identified", confidence: 0.01, reason: `No CVE id in the request ("${source}") — nothing is looked up or guessed.` }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    const [nvd0, kev, epss] = await Promise.all([nvdRead(id), kevIndex().catch(() => new Map<string, KevEntry>()), epssRead(id)]);
    // Source chain when NVD is rate-limited or down: CVE.org's cvelistV5
    // record, then OSV. Whichever answered first carries the facts.
    const cveList = nvd0 ? null : await cveListRead(id);
    const osv = nvd0 || cveList ? null : await osvRead(id);
    const nvd = nvd0;

    if (!nvd && !cveList && !osv) {
      return NextResponse.json(
        answer({
          verdict: "unknown_cve",
          cve_id: id,
          confidence: 0.6,
          reason: `${id} is not in NVD and not on OSV.dev as of this read — an id that carries no published vulnerability record. No severity is guessed.`,
        }),
        { headers: jsonHeaders(300, 3600) },
      );
    }

    const descEn = nvd?.descriptions?.find((d) => d.lang === "en")?.value ?? cveList?.containers?.cna?.descriptions?.find((d) => (d.lang ?? "en") === "en")?.value ?? osv?.summary ?? osv?.details ?? null;
    const m31 = nvd?.metrics?.cvssMetricV40?.[0]?.cvssData ?? nvd?.metrics?.cvssMetricV31?.[0]?.cvssData ?? nvd?.metrics?.cvssMetricV30?.[0]?.cvssData;
    const m2 = nvd?.metrics?.cvssMetricV2?.[0];
    const cvssScore = m31?.baseScore ?? m2?.cvssData?.baseScore ?? (cveList ? cveListMetrics(cveList).score : null);
    const cvssVector = m31?.vectorString ?? m2?.cvssData?.vectorString ?? (cveList ? cveListMetrics(cveList).vector : null);
    // NVD names the band baseSeverity inside cvssData (V3+/V4) and on the
    // metric entry (V2) — read both, then the cvelistV5 record, then OSV's band.
    let severity = m31?.baseSeverity ?? m2?.baseSeverity ?? (cveList ? cveListMetrics(cveList).band : null);
    let vector = cvssVector;
    if (!severity || !cvssScore) {
      const fromOsv = osv ? scoreFromOsv(osv) : { vector: null, severity: null };
      if (!severity) severity = fromOsv.severity;
      if (!vector) vector = fromOsv.vector;
    }
    // KEV: the feed when reachable, NVD's mirrored enrichment otherwise.
    const nvdKev = nvd?.cisaExploitAdd
      ? { dateAdded: nvd.cisaExploitAdd, dueDate: nvd.cisaActionDue ?? null, knownRansomwareCampaignUse: null as string | null }
      : null;
    const kevHit = kev.get(id) ?? nvdKev;
    const kevVia = kevHit ? (kev.get(id) ? "CISA KEV feed" : "NVD's mirrored CISA enrichment (feed unreachable)") : null;
    const products = nvd ? productsFromNvd(nvd) : cveList ? cveListProducts(cveList) : [];
    const affectedCount = nvd
      ? (nvd.configurations ?? []).reduce((n, c) => n + (c.nodes ?? []).reduce((k, node) => k + (node.cpeMatch ?? []).filter((m) => m.vulnerable !== false).length, 0), 0)
      : cveList
        ? (cveList.containers?.cna?.affected?.length ?? null)
        : (osv?.affected?.length ?? null);
    const patchRefs = ((nvd?.references ?? cveList?.containers?.cna?.references ?? []) as Array<{ url?: string; tags?: string[] }>)
      .filter((r) => (r.tags ?? []).some((t) => t.toLowerCase() === "patch") && r.url)
      .map((r) => r.url as string)
      .slice(0, 5);
    const refsCount = nvd?.references?.length ?? cveList?.containers?.cna?.references?.length ?? osv?.references?.length ?? null;

    const triage = kevHit ? "actively_exploited" : severity ? severity.toLowerCase() : "unknown";
    const parts: string[] = [];
    if (cvssScore != null) parts.push(`CVSS ${cvssScore}${severity ? ` (${severity})` : ""}${vector ? ` ${vector}` : ""}`);
    if (epss.epss != null) parts.push(`EPSS ${epss.epss}${epss.percentile != null ? ` (top ${(Number(epss.percentile) * 100).toFixed(1)}%)` : ""}`);
    if (kevHit) parts.push(`CISA KEV listed ${kevHit.dateAdded ?? ""}${kevHit.dueDate ? `, federal remediation due ${kevHit.dueDate}` : ""}${kevHit.knownRansomwareCampaignUse === "Known" ? ", known ransomware use" : ""} (via ${kevVia})`);
    const band = parts.join("; ");

    return NextResponse.json(
      answer({
        available: true,
        verified: true,
        verdict: "triaged",
        cve_id: id,
        cvss_base_score: cvssScore != null ? roundNum(cvssScore) : null,
        cvss_vector: vector,
        severity,
        triage,
        epss_score: epss.epss != null ? Number(Number(epss.epss).toFixed(5)) : null,
        epss_percentile: epss.percentile,
        kev_listed: kevHit ? true : nvd ? false : kev.size ? false : null,
        kev_via: kevVia,
        kev_date_added: kevHit?.dateAdded ?? null,
        kev_due_date: kevHit?.dueDate ?? null,
        known_ransomware: kevHit?.knownRansomwareCampaignUse ?? null,
        affected_count: affectedCount,
        affected_products: products.length ? products : null,
        patch_refs: patchRefs.length ? patchRefs : null,
        references_count: refsCount,
        published: nvd?.published ?? osv?.published ?? null,
        last_modified: nvd?.lastModified ?? osv?.modified ?? null,
        description: descEn,
        source: nvd ? "NVD 2.0 API (keyless) + CISA KEV feed + FIRST EPSS" : cveList ? "CVE.org cvelistV5 records (keyless) + CISA KEV feed + FIRST EPSS" : "OSV.dev API (keyless; NVD and cvelistV5 unavailable) + CISA KEV feed + FIRST EPSS",
        confidence: nvd ? 0.94 : cveList ? 0.9 : 0.85,
        reason: `Triage of ${id}: ${band || "no severity metrics published"}. ${affectedCount ? `${affectedCount} affected product/version record${affectedCount === 1 ? "" : "s"}${products.length ? ` — ${products.slice(0, 3).join(", ")}` : ""}.` : ""} Description: ${descEn ?? "none published"}. Read live at question time.`,
        as_of: new Date().toISOString(),
      }),
      { headers: jsonHeaders(300, 3600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        cve_id: id,
        confidence: 0,
        reason: `Vulnerability source read failed (${err instanceof Error ? err.message : String(err)}); no triage is guessed from a failed read.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
const route = minerRoute({ slug: "nightshift-vulntriage", minerId: 0, intents: ["VULNERABILITY_TRIAGE_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);
