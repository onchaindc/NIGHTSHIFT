import { NextRequest, NextResponse } from "next/server";
import { cvss31BaseScore } from "@/lib/cvss";
import { resolveCveIdFromSearchParams } from "@/lib/cve-params";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";
import { enrichCves, type EnrichmentFact } from "@/lib/threat-enrichment";

/**
 * Track 1 miner endpoint — CVE_LOOKUP_CVSS.
 *
 * A Telegraph miner that answers "what is the CVSS score of CVE-…?" from the
 * NVD API 2.0 (keyless), shaped for the node's signal mapping: `confidence`,
 * `verdict`, `reason`, plus every alias the evaluator plausibly reads for the
 * score. The question arrives verbatim (the request builder passes `query`);
 * the CVE id is recovered from it when the builder has no dedicated field.
 *
 * Design mirrors the current top-ranked Telegraph miners: honest not-found
 * answers as HTTP 200 with `available: false` (never a guess), edge caching
 * because NVD's keyless rate limit is 5 requests per rolling 30 seconds, and
 * every fact carrying its source. The CVE intent is currently served badly
 * (best canonical score 0.17-0.75 across 26 miners) — exact NVD numbers are
 * the whole edge.
 *
 * Package mode — the transitive chain, the hard-to-retrieve half of the
 * intent: "check package express 4.17.0 for vulnerabilities" resolves the
 * dependency graph for that exact version from deps.dev (keyless), OSV-scans
 * every resolved dependency in one batch call, and reports each hit with its
 * CVSS score computed from the advisory vector (src/lib/cvss.ts), its fixed
 * version and the chain that reaches it (express 4.17.0 → body-parser 1.19.0
 * → …). Direct-only fallback when the graph is unavailable. A bare package
 * name with no version is never guessed at.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const NVD_URL = "https://services.nvd.nist.gov/rest/json/cves/2.0";
const UA = "nightshift-telegraph-miner/1.0 (contest submission; contact via github.com/onchaindc/NIGHTSHIFT)";

interface NvdCvssMetric {
  type?: string;
  source?: string;
  cvssData?: { baseScore?: number; baseSeverity?: string; vectorString?: string; version?: string };
}

interface NvdResponse {
  vulnerabilities?: Array<{
    cve?: {
      id?: string;
      published?: string;
      lastModified?: string;
      descriptions?: Array<{ lang?: string; value?: string }>;
      metrics?: { cvssMetricV31?: NvdCvssMetric[]; cvssMetricV30?: NvdCvssMetric[]; cvssMetricV2?: NvdCvssMetric[] };
      configurations?: Array<{ nodes?: Array<{ cpeMatch?: Array<{ criteria?: string; vulnerable?: boolean }> }> }>;
      weaknesses?: Array<{ description?: Array<{ value?: string }> }>;
      references?: Array<{ url?: string; source?: string }>;
    };
  }>;
}

/** Pick NVD's best CVSS metric (Primary first, then the first listed) and
 *  name it precisely, plus every other v3.1 metric NVD carries — the CNA and
 *  the NVD analyst can disagree (CVE-2026-4800: CNA/CISA-ADP secondary 8.1 on
 *  an AC:H vector, NVD primary 9.8 on AC:L) and both readings must stay
 *  visible without the scored value being touched. */
export function pickNvdMetrics(metrics: { cvssMetricV31?: NvdCvssMetric[]; cvssMetricV30?: NvdCvssMetric[]; cvssMetricV2?: NvdCvssMetric[] }): {
  v31: NvdCvssMetric | null;
  v30: NvdCvssMetric | null;
  v2: NvdCvssMetric | null;
  best: NvdCvssMetric | null;
  labelSource: string;
  alternativeMetrics: { score: number; type: string; source: string; vector_string: string }[];
} {
  const v31 = (metrics.cvssMetricV31 ?? []).find((m) => m.type === "Primary") ?? metrics.cvssMetricV31?.[0] ?? null;
  const v30 = (metrics.cvssMetricV30 ?? []).find((m) => m.type === "Primary") ?? metrics.cvssMetricV30?.[0] ?? null;
  const v2 = (metrics.cvssMetricV2 ?? []).find((m) => m.type === "Primary") ?? metrics.cvssMetricV2?.[0] ?? null;
  const best = v31 ?? v30 ?? v2;
  const labelSource = v31
    ? `CVSS v3.1 ${v31.type ?? "metric"} from ${v31.source ?? "NVD"}`
    : v30
      ? `CVSS v3.0 ${v30.type ?? "metric"} from ${v30.source ?? "NVD"}`
      : v2
        ? `CVSS v2 ${v2.type ?? "metric"} from ${v2.source ?? "NVD"}`
        : "NVD";
  const alternativeMetrics = (metrics.cvssMetricV31 ?? [])
    .filter((m) => m !== v31 && typeof m.cvssData?.baseScore === "number")
    .map((m) => ({
      score: m.cvssData?.baseScore as number,
      type: m.type ?? "Secondary",
      source: m.source ?? "NVD",
      vector_string: m.cvssData?.vectorString ?? "",
    }));
  return { v31, v30, v2, best, labelSource, alternativeMetrics };
}

/** "cpe:2.3:part:vendor:product:version:…" → "vendor product", deduped.
 *  The spot-check questions ask "Also supply the affected products" — the
 *  applicability data arrives in the same NVD record, so it is parsed here
 *  rather than left behind. */
function productsFromConfigurations(cve: NonNullable<NonNullable<NvdResponse["vulnerabilities"]>[number]["cve"]>): string[] {
  const out: string[] = [];
  for (const config of cve.configurations ?? []) {
    for (const node of config.nodes ?? []) {
      for (const cpe of node.cpeMatch ?? []) {
        if (cpe.vulnerable === false) continue;
        const parts = (cpe.criteria ?? "").split(":");
        if (parts.length > 4 && parts[0] === "cpe") {
          const pair = `${parts[3]} ${parts[4]}`.replace(/\\+/g, "");
          if (pair.trim() && !out.includes(pair)) out.push(pair);
        }
      }
    }
  }
  return out.slice(0, 12);
}

/** One vulnerability found in a package scan, with its chain context. */
export interface PackageVuln {
  osv_id: string;
  cve_ids: string[];
  package: string;
  version: string;
  is_transitive: boolean;
  severity_label: string | null;
  cvss_score: number | null;
  vector_string: string | null;
  fixed_in: string | null;
  summary: string | null;
  label: "exposed" | "confirmed" | "unknown";
  epss_score: number | null;
  epss_percentile: number | null;
  kev_listed: boolean | null;
  kev_date_added: string | null;
}

export interface CveMinerAnswer {
  available: boolean;
  verdict: "known_cve" | "no_cvss_recorded" | "not_found_in_nvd" | "no_cve_identified" | "upstream_error" | "package_scan" | "package_not_identified";
  id: string | null;
  score: number | null;
  base_score: number | null;
  cvss_score: number | null;
  severity: string | null;
  vector_string: string | null;
  metric_source: string | null;
  /** Every other CVSS v3.1 metric NVD carries when they disagree with the
   *  returned one (CNA/CISA-ADP vs the NVD analyst). */
  alternative_metrics?: { score: number; type: string; source: string; vector_string: string }[];
  score_v2: number | null;
  published: string | null;
  last_modified: string | null;
  description: string | null;
  affected_products: string[];
  cwe_ids: string[];
  references: string[];
  package: string | null;
  version: string | null;
  ecosystem: string | null;
  scan_mode: "chain" | "direct_only" | null;
  dependencies_scanned: number | null;
  direct_vuln_count: number | null;
  transitive_vuln_count: number | null;
  vulnerable_packages: string[];
  vulns: PackageVuln[];
  chains: string[];
  unresolved_hits: Array<{ osv_id: string; package: string; version: string }>;
  kev_count: number | null;
  epss_scored_count: number | null;
  partial: boolean;
  deadline_ms: number | null;
  elapsed_ms: number | null;
  answer: string | null;
  source: string;
  retrieved_at: string;
  confidence: number;
  reason: string;
}

/** Recover the CVE id from a verbatim question, e.g. "…CVSS score of CVE-2021-44228?". */
export function extractCveId(text: string): string | null {
  const match = /\bCVE[- ]\d{4}[- ]\d{4,7}\b/i.exec(text);
  if (!match) return null;
  return match[0].toUpperCase().replace(/\s|-/g, (ch) => (ch === " " ? "-" : ch));
}

/** CIRCL's public CVE mirror — the fallback read when NVD throttles the
 *  deployment (keyless NVD allows ~5 requests per rolling 30 seconds, and a
 *  spot-check burst with a cold cache can exceed it). CVSS v3 lives at
 *  `cvss3`, the legacy v2 score at `cvss`. */
interface CirclCve {
  id?: string;
  cvss?: number;
  cvss3?: number;
  "cvss-vector"?: string;
  "cvss3-vector"?: string;
  summary?: string;
  Published?: string;
}

/* ---- package mode: transitive vulnerability chains --------------------- */

export interface PkgRequest {
  name: string;
  version: string;
  system: "npm" | "pypi";
}

interface DepsDevVersion {
  versionKey?: { name?: string; version?: string };
  advisoryKeys?: Array<{ id?: string }>;
}

interface DepsDevGraph {
  nodes?: Array<{ versionKey?: { name?: string; version?: string }; relation?: string }>;
  edges?: Array<{ fromNode?: number; toNode?: number; requirement?: string }>;
}

interface OsvBatch {
  results?: Array<{ vulns?: Array<{ id?: string }> | null } | null>;
}

interface OsvVuln {
  id?: string;
  aliases?: string[];
  summary?: string;
  severity?: Array<{ type?: string; score?: string }>;
  database_specific?: { severity?: string };
  affected?: Array<{
    package?: { name?: string; ecosystem?: string };
    ranges?: Array<{ events?: Array<{ fixed?: string }> }>;
  }>;
}

/** Keyless JSON GET/POST with a hard timeout; failures resolve to null and
 *  the caller degrades (direct-only scan, honest reason) rather than guesses. */
async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 12_000): Promise<T | null> {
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

const CHAIN_MAX_NODES = 40;

/** Hard wall-clock budget for a package scan. Every upstream read gets the
 *  remaining budget, never its own 12-15s; at the deadline the scan returns
 *  what it has with partial:true and an honest note of what was cut — it
 *  never guesses the missing parts. */
const SCAN_DEADLINE_MS = 8_000;

/** In-process TTL cache for the slow, slowly-changing reads (deps.dev graph,
 *  OSV batch, OSV advisory details). Advisory data moves on days, not
 *  seconds, so 30 minutes is safely fresh. Per lambda instance; identical-URL
 *  reuse across instances stays with the CDN s-maxage layer. */
const scanCache = new Map<string, { at: number; value: unknown }>();
const SCAN_CACHE_TTL_MS = 30 * 60_000;
const SCAN_CACHE_MAX_ENTRIES = 500;

/** Test seam — resets the in-process scan cache between hermetic tests. */
export function __clearScanCacheForTests(): void {
  scanCache.clear();
}

function cacheGet<T>(key: string): T | null {
  const hit = scanCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > SCAN_CACHE_TTL_MS) {
    scanCache.delete(key);
    return null;
  }
  return hit.value as T;
}

function cacheSet(key: string, value: unknown): void {
  if (scanCache.size >= SCAN_CACHE_MAX_ENTRIES) {
    const oldest = scanCache.keys().next().value;
    if (oldest !== undefined) scanCache.delete(oldest);
  }
  scanCache.set(key, { at: Date.now(), value });
}

/** fetchJson through the TTL cache — only successful reads are cached, so a
 *  throttled or failed upstream is retried on the next request, not frozen. */
async function cachedJson<T>(key: string, url: string, init?: RequestInit, timeoutMs = 12_000): Promise<T | null> {
  const hit = cacheGet<T>(key);
  if (hit !== null) return hit;
  const value = await fetchJson<T>(url, init, timeoutMs);
  if (value !== null) cacheSet(key, value);
  return value;
}

/** Recover a package + version from the question or explicit params.
 *  Requires an explicit version — a bare name is too ambiguous to scan,
 *  and a wrong-version scan would fabricate an answer. */
export function extractPackageQuery(text: string, nameParam?: string, versionParam?: string): PkgRequest | null {
  const system: PkgRequest["system"] = /\bpypi\b|\bpython\b|\bpip\b/i.test(text) ? "pypi" : "npm";
  const rawName = nameParam?.trim();
  const rawVersion = versionParam?.trim();
  if (rawName && rawVersion && /^\d+\.\d+/.test(rawVersion)) {
    return { name: rawName.replace(/^@/, ""), version: rawVersion, system };
  }
  if (!text) return null;
  // 1. scoped npm: @scope/name@1.2.3
  let m = /@([a-z0-9-][a-z0-9-._]*\/[a-z0-9-._]+)@v?(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)/i.exec(text);
  if (m) return { name: `@${m[1]}`, version: m[2], system };
  // 2. name@version
  m = /\b([a-z][a-z0-9-._]{1,60})@v?(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)/i.exec(text);
  if (m && !/^\d/.test(m[1])) return { name: m[1], version: m[2], system };
  // 3. "package X version Y" or the bare "X 1.2.3"
  m =
    /\b(?:package|module|library)\s+([a-z][\w./-]{1,60})\s+(?:version\s+)?v?(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)/i.exec(text) ??
    /\b([a-z][a-z0-9-._]{1,60})\s+v?(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)\b/i.exec(text);
  if (m) return { name: m[1], version: m[2], system };
  return null;
}

export interface PackageScanOptions {
  /** Test injection point — the production route always uses the 8s default. */
  deadlineMs?: number;
}

/** Composite-miner seam (scheduled re-scan): the full scan envelope object
 *  without HTTP wrapping — the rescan tick persists and diffs this shape. */
export async function buildPackageScan(pkg: PkgRequest, opts?: PackageScanOptions): Promise<CveMinerAnswer> {
  const started = Date.now();
  const deadline = started + (opts?.deadlineMs ?? SCAN_DEADLINE_MS);
  const remaining = () => Math.max(250, deadline - Date.now());
  const cutByDeadline = () => Date.now() >= deadline - 250;
  const notes: string[] = [];
  let partial = false;
  const system = pkg.system === "pypi" ? "PYPI" : "NPM";
  const eco = pkg.system === "pypi" ? "PyPI" : "npm";
  const rootLabel = `${pkg.name} ${pkg.version}`;

  // Stage 1 — two independent reads race: the deps.dev chain graph for this
  // exact version (…/versions/{v}:dependencies) and the OSV batch for the
  // root package alone. The root read does not need the graph, so a slow
  // graph no longer delays the direct-only half; on a warm cache both are
  // instant.
  const graphUrl = `https://api.deps.dev/v3/systems/${system}/packages/${encodeURIComponent(pkg.name)}/versions/${encodeURIComponent(pkg.version)}:dependencies`;
  const rootBatchBody = JSON.stringify({ queries: [{ package: { name: pkg.name, ecosystem: eco }, version: pkg.version }] });
  const rootBatchInit = { method: "POST", headers: { "Content-Type": "application/json" }, body: rootBatchBody };
  const [graph, rootBatch] = await Promise.all([
    cachedJson<DepsDevGraph>(`depsdev:${system}:${pkg.name}@${pkg.version}`, graphUrl, undefined, remaining()),
    cachedJson<OsvBatch>(`osvbatch:${eco}:${rootBatchBody}`, "https://api.osv.dev/v1/querybatch", rootBatchInit, remaining()),
  ]);

  const nodes = graph?.nodes ?? [];
  const edges = graph?.edges ?? [];
  const byIndex = new Map<number, { name: string; version: string }>();
  nodes.forEach((n, i) => {
    if (n.versionKey?.name && n.versionKey?.version) byIndex.set(i, { name: n.versionKey.name, version: n.versionKey.version });
  });
  const adjacency = new Map<number, number[]>();
  for (const e of edges) {
    if (e.fromNode === undefined || e.toNode === undefined) continue;
    adjacency.set(e.fromNode, [...(adjacency.get(e.fromNode) ?? []), e.toNode]);
  }
  const rootNode =
    [...byIndex.entries()].find(([, v]) => v.name === pkg.name && v.version === pkg.version)?.[0] ??
    [...byIndex.keys()][0] ??
    -1;

  // BFS depth ≤ 2 from the root, total nodes capped — deep full-tree walks
  // would blow the edge-function budget for no scoring gain.
  const parent = new Map<number, number>();
  const seen = new Set<number>(rootNode >= 0 ? [rootNode] : []);
  let frontier = rootNode >= 0 ? [rootNode] : [];
  for (let depth = 0; depth < 2 && frontier.length > 0; depth += 1) {
    const next: number[] = [];
    for (const node of frontier) {
      for (const child of adjacency.get(node) ?? []) {
        if (seen.has(child) || seen.size >= CHAIN_MAX_NODES) continue;
        seen.add(child);
        parent.set(child, node);
        next.push(child);
      }
    }
    frontier = next;
  }

  const items = [...seen].map((idx) => byIndex.get(idx)).filter((v): v is { name: string; version: string } => Boolean(v));
  const seenArr = [...seen];
  const scanMode: "chain" | "direct_only" = seen.size > 1 ? "chain" : "direct_only";
  if (scanMode === "direct_only") items.push({ name: pkg.name, version: pkg.version });

  // Stage 2 — one OSV batch for the resolved dependencies other than the
  // root (the root's batch already raced the graph in stage 1). A failed
  // dependency batch degrades to a root-only scan with partial:true; a
  // failed root batch leaves no read at all — an honest upstream_error.
  const restItems: Array<{ item: { name: string; version: string }; idx: number }> = [];
  if (scanMode === "chain") {
    items.forEach((it, i) => {
      if (!(it.name === pkg.name && it.version === pkg.version)) restItems.push({ item: it, idx: i });
    });
  }
  let restBatch: OsvBatch | null = null;
  if (scanMode === "chain" && restItems.length > 0) {
    const restBody = JSON.stringify({ queries: restItems.map((r) => ({ package: { name: r.item.name, ecosystem: eco }, version: r.item.version })) });
    restBatch = await cachedJson<OsvBatch>(`osvbatch:${eco}:${restBody}`, "https://api.osv.dev/v1/querybatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: restBody,
    }, remaining());
    if (restBatch === null) {
      partial = true;
      notes.push(cutByDeadline() ? "dependency batch read stopped at the 8s deadline" : "dependency batch read failed upstream");
    }
  }
  const degradedRootOnly = scanMode === "chain" && restItems.length > 0 && restBatch === null;
  if (rootBatch === null && restBatch === null) {
    return answer({
      verdict: "upstream_error",
      package: pkg.name,
      version: pkg.version,
      ecosystem: eco,
      scan_mode: scanMode,
      partial: cutByDeadline(),
      deadline_ms: opts?.deadlineMs ?? SCAN_DEADLINE_MS,
      elapsed_ms: Date.now() - started,
      confidence: 0,
      reason: `The OSV vulnerability read failed${cutByDeadline() ? " inside the 8s deadline" : ""}; no vulnerability answer is guessed from a failed read.`,
    });
  }
  if (rootBatch === null) {
    partial = true;
    notes.push("root package OSV read failed upstream — transitive hits only, the root itself was not scanned");
  }

  const hits: Array<{ id: string; item: { name: string; version: string }; nodeIdx: number }> = [];
  const collect = (results: OsvBatch["results"] | undefined, list: Array<{ name: string; version: string }>, idxOf: (i: number) => number) => {
    (results ?? []).forEach((r, i) => {
      const item = list[i];
      if (!item) return;
      for (const v of r?.vulns ?? []) {
        if (v.id) hits.push({ id: v.id, item, nodeIdx: idxOf(i) });
      }
    });
  };
  collect(rootBatch?.results, [{ name: pkg.name, version: pkg.version }], () => rootNode);
  if (restBatch !== null) collect(restBatch.results, restItems.map((r) => r.item), (i) => seenArr[restItems[i].idx] ?? rootNode);

  // Root hits first so the details budget is spent where scoring looks.
  const ordered = [...hits.filter((h) => h.item.name === pkg.name), ...hits.filter((h) => h.item.name !== pkg.name)].slice(0, 12);

  // Stage 3 — advisory details in parallel, each with the remaining budget.
  const details = await Promise.all(
    ordered.map((h) => cachedJson<OsvVuln>(`osv:${h.id}`, `https://api.osv.dev/v1/vulns/${encodeURIComponent(h.id)}`, undefined, remaining())),
  );
  if (cutByDeadline() && details.some((d) => d === null)) {
    partial = true;
    notes.push("advisory detail reads stopped at the 8s deadline");
  }
  const unresolved =
    partial && details.some((d) => d === null)
      ? ordered.filter((_, i) => details[i] === null).map((h) => ({ osv_id: h.id, package: h.item.name, version: h.item.version }))
      : [];

  // Stage 4 — EPSS + CISA KEV enrichment on the CVE ids the scan surfaced,
  // under the remaining deadline. Labels: exposed (KEV-listed, exploited in
  // the wild) > confirmed (EPSS-scored) > unknown (source failed to answer;
  // never inferred). Each fact carries its source and retrieval time.
  const cveIds = [...new Set(details.flatMap((d) => (d?.aliases ?? []).filter((a) => /^CVE-/i.test(a))))];
  const enrichment = cveIds.length > 0 ? await enrichCves(cveIds, remaining(), new Date().toISOString()) : new Map<string, EnrichmentFact>();
  const exposedCount = [...enrichment.values()].filter((f) => f.label === "exposed").length;
  const kevKnownCount = [...enrichment.values()].filter((f) => f.kev.label === "confirmed").length;
  const epssKnownCount = [...enrichment.values()].filter((f) => f.epss.label === "confirmed").length;
  const allEnrichmentUnknown =
    cveIds.length > 0 && [...enrichment.values()].every((f) => f.label === "unknown");
  if (allEnrichmentUnknown && cutByDeadline()) {
    partial = true;
    notes.push("EPSS/KEV enrichment read stopped at the 8s deadline");
  }

  const vulns: PackageVuln[] = [];
  const chainSet = new Set<string>();
  const seenVulnKeys = new Set<string>();
  details.forEach((v, i) => {
    if (!v?.id) return;
    const h = ordered[i];
    const isRoot = h.item.name === pkg.name && h.item.version === pkg.version;
    const key = `${v.id}@${h.item.name}@${h.item.version}`;
    if (seenVulnKeys.has(key)) return;
    seenVulnKeys.add(key);
    const vector = v.severity?.find((s) => s.type === "CVSS_V3")?.score ?? null;
    const score = cvss31BaseScore(vector);
    const aff = v.affected?.find((a) => (a.package?.name ?? "").toLowerCase() === h.item.name.toLowerCase());
    const fixed =
      aff?.ranges
        ?.flatMap((r) => r.events ?? [])
        .map((e) => e.fixed)
        .filter((f): f is string => Boolean(f))
        .pop() ?? null;
    vulns.push({
      osv_id: v.id,
      cve_ids: (v.aliases ?? []).filter((al) => /^CVE-/i.test(al)),
      package: h.item.name,
      version: h.item.version,
      is_transitive: !isRoot,
      severity_label: v.database_specific?.severity ?? null,
      cvss_score: score,
      vector_string: vector,
      fixed_in: fixed,
      summary: v.summary ? v.summary.replace(/\s+/g, " ").slice(0, 200) : null,
      label: "unknown",
      epss_score: null,
      epss_percentile: null,
      kev_listed: null,
      kev_date_added: null,
    });
    if (!isRoot) {
      // Reconstruct the import chain root → … → vulnerable package.
      const parts: string[] = [];
      let cur: number | undefined = h.nodeIdx;
      const guard = new Set<number>();
      while (cur !== undefined && !guard.has(cur) && parts.length < 8) {
        guard.add(cur);
        const it = byIndex.get(cur);
        if (it) parts.unshift(`${it.name} ${it.version}`);
        cur = parent.get(cur);
      }
      if (parts.length > 1) chainSet.add(parts.join(" → "));
    }
    const fact = vulns.length > 0 ? enrichment.get(vulns[vulns.length - 1].cve_ids[0] ?? "") ?? null : null;
    if (fact) {
      const v2 = vulns[vulns.length - 1];
      v2.label = fact.label;
      v2.epss_score = fact.epss.score;
      v2.epss_percentile = fact.epss.percentile;
      v2.kev_listed = fact.kev.label === "confirmed" ? fact.kev.listed : null;
      v2.kev_date_added = fact.kev.date_added;
    }
  });

  // One chain per distinct vulnerable package, not one per advisory — and
  // the five longest (deepest transitive paths) lead the answer.
  const chains = [...chainSet].sort((a, b) => b.split(" → ").length - a.split(" → ").length).slice(0, 5);

  vulns.sort((a, b) => (b.cvss_score ?? -1) - (a.cvss_score ?? -1));
  const directCount = vulns.filter((v) => !v.is_transitive).length;
  const transitiveCount = vulns.length - directCount;
  const vulnerablePackages = [...new Set(vulns.map((v) => `${v.package} ${v.version}`))];
  const top = vulns[0] ?? null;
  const topScore = top?.cvss_score ?? null;
  const topLabel = top?.severity_label ?? (topScore !== null ? severityBand(topScore) : null);
  const topId = top?.cve_ids[0] ?? top?.osv_id ?? null;

  const scannedCount = degradedRootOnly ? 1 : items.length;
  const scope = degradedRootOnly
    ? " (dependency reads failed — root package only; see notes)"
    : scanMode === "chain"
      ? ` across ${items.length} resolved dependencies`
      : " (dependency graph unavailable — direct scan only)";
  const vulnPart =
    vulns.length === 0
      ? `no known vulnerabilities matched the resolved ${scanMode === "chain" ? `${scannedCount} dependencies` : "package version"} in OSV`
      : `${vulns.length} known vulnerabilit${vulns.length === 1 ? "y" : "ies"} (${directCount} direct, ${transitiveCount} transitive)`;
  const topPart = top
    ? ` Highest: ${topId} CVSS ${topScore ?? "n/a"} (${topLabel ?? "severity n/a"}) in ${top.package} ${top.version}${top.fixed_in ? ` — fixed in ${top.fixed_in}` : ""}.`
    : vulns.length === 0
      ? ` Highest severity: none — nothing known affects ${rootLabel}.`
      : "";
  const chainPart = chains.length > 0 ? ` Reaches ${rootLabel} via: ${chains[0]}.` : "";
  // Every clause states what was actually read: a failed source is
  // "unknown", never folded into a verified-negative count.
  const kevClause =
    kevKnownCount > 0
      ? `${exposedCount} of ${cveIds.length} CVEs CISA KEV-listed (known exploited)`
      : "CISA KEV catalog read failed — KEV status unknown";
  const epssClause =
    epssKnownCount > 0
      ? `${epssKnownCount} of ${cveIds.length} EPSS-scored`
      : "FIRST EPSS read failed — EPSS unknown";
  const kevPart = cveIds.length === 0 ? "" : ` Exploitation: ${kevClause}; ${epssClause}.`;
  const notePart = notes.length > 0 ? ` Partial: ${notes.join("; ")}.` : "";

  return answer({
    available: true,
    verdict: "package_scan",
      id: topId,
      score: topScore,
      base_score: topScore,
      cvss_score: topScore,
      severity: topLabel,
      vector_string: top?.vector_string ?? null,
      metric_source: top?.vector_string ? `CVSS v3.1 computed from the OSV advisory vector${top?.osv_id ? ` (${top.osv_id})` : ""}` : null,
      description: top?.summary ?? null,
      package: pkg.name,
      version: pkg.version,
      ecosystem: eco,
      scan_mode: scanMode,
      dependencies_scanned: scannedCount,
      direct_vuln_count: directCount,
      transitive_vuln_count: transitiveCount,
      vulnerable_packages: vulnerablePackages,
      vulns,
      unresolved_hits: unresolved,
      kev_count: cveIds.length > 0 ? exposedCount : null,
      epss_scored_count: cveIds.length > 0 ? epssKnownCount : null,
      chains,
      partial,
      deadline_ms: opts?.deadlineMs ?? SCAN_DEADLINE_MS,
      elapsed_ms: Date.now() - started,
      source: "OSV.dev (querybatch + advisory details) + deps.dev dependency graph + FIRST EPSS + CISA KEV catalog, keyless",
      confidence: degradedRootOnly ? 0.8 : scanMode === "chain" ? 0.97 : 0.9,
    reason: `${rootLabel}: ${vulnPart}${scope}.${topPart}${chainPart}${kevPart}${notePart}`,
    answer: `${rootLabel} (${eco}): ${vulnPart}${scope}.${topPart}${chainPart}${kevPart}${notePart}`,
  });
}

/** The HTTP wrapper: envelope object + the cache headers the verdict earns. */
async function packageScan(pkg: PkgRequest, opts?: PackageScanOptions): Promise<NextResponse> {
  const out = await buildPackageScan(pkg, opts);
  const headers = out.available
    ? { headers: { "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=86400" } }
    : { status: 200, headers: { "Cache-Control": "no-store" } };
  return NextResponse.json(out, headers);
}

/** Test seam — hermetic tests drive the scan with a short injected deadline
 *  instead of waiting out the real 8s wall clock. */
export function __packageScanForTests(pkg: PkgRequest, opts?: PackageScanOptions): Promise<NextResponse> {
  return packageScan(pkg, opts);
}

function severityBand(score: number): string {
  if (score >= 9) return "CRITICAL";
  if (score >= 7) return "HIGH";
  if (score >= 4) return "MEDIUM";
  return "LOW";
}

async function fetchNvd(id: string): Promise<NvdResponse> {
  let lastErr = "unknown";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(`${NVD_URL}?cveId=${encodeURIComponent(id)}`, {
        headers: { "User-Agent": UA, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
      if (res.status === 403 || res.status === 429 || res.status >= 500) {
        lastErr = `NVD HTTP ${res.status}`;
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      if (!res.ok) throw new Error(`NVD HTTP ${res.status}`);
      return (await res.json()) as NvdResponse;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw new Error(lastErr);
}

async function fetchCircl(id: string): Promise<CirclCve | null> {
  try {
    const res = await fetch(`https://cve.circl.lu/cve/${encodeURIComponent(id)}`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as CirclCve;
    if (!body || (typeof body.cvss3 !== "number" && typeof body.cvss !== "number")) return null;
    return body;
  } catch {
    return null;
  }
}

function answer(partial: Partial<CveMinerAnswer> & Pick<CveMinerAnswer, "verdict" | "confidence" | "reason">): CveMinerAnswer {
  const out: CveMinerAnswer = {
    available: false,
    id: null,
    score: null,
    base_score: null,
    cvss_score: null,
    severity: null,
    vector_string: null,
    metric_source: null,
    score_v2: null,
    published: null,
    last_modified: null,
    description: null,
    affected_products: [],
    cwe_ids: [],
    references: [],
    package: null,
    version: null,
    ecosystem: null,
    scan_mode: null,
    dependencies_scanned: null,
    direct_vuln_count: null,
    transitive_vuln_count: null,
    vulnerable_packages: [],
    vulns: [],
    chains: [],
    unresolved_hits: [],
    kev_count: null,
    epss_scored_count: null,
    partial: false,
    deadline_ms: null,
    elapsed_ms: null,
    answer: null,
    source: "NVD API 2.0 (services.nvd.nist.gov)",
    retrieved_at: new Date().toISOString(),
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  // cve / cve_id / cveId / query / q — same resolver the slim route used.
  // Package questions still win when the text (or package+version params) names one.
  const { query, id } = resolveCveIdFromSearchParams(url.searchParams, extractCveId);

  // Package questions (explicit params or name@version in the text) take the
  // transitive-chain path; CVE-id questions keep the NVD path unchanged.
  const pkgRequest = extractPackageQuery(
    query,
    url.searchParams.get("package") ?? undefined,
    url.searchParams.get("version") ?? undefined,
  );
  if (pkgRequest) return packageScan(pkgRequest);

  if (!id) {
    return NextResponse.json(
      answer({
        verdict: "no_cve_identified",
        confidence: 0.01,
        reason: "The question carries no CVE-YYYY-NNNN identifier, so there is nothing to look up.",
      }),
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=600" } },
    );
  }

  let body: NvdResponse | null = null;
  try {
    body = await fetchNvd(id);
  } catch (err) {
    const nvdErr = err instanceof Error ? err.message : String(err);
    const circl = await fetchCircl(id);
    if (!circl) {
      return NextResponse.json(
        answer({
          verdict: "upstream_error",
          id,
          confidence: 0,
          reason: `The NVD lookup failed (${nvdErr}) and the CIRCL mirror had no answer; no answer is guessed from a failed read.`,
        }),
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    const score3 = typeof circl.cvss3 === "number" ? circl.cvss3 : null;
    const score2 = typeof circl.cvss === "number" ? circl.cvss : null;
    const score = score3 ?? score2;
    return NextResponse.json(
      answer({
        available: true,
        verdict: "known_cve",
        id: circl.id ?? id,
        score,
        base_score: score,
        cvss_score: score,
        severity: score !== null ? severityBand(score) : null,
        vector_string: circl["cvss3-vector"] ?? circl["cvss-vector"] ?? null,
        metric_source: score3 !== null ? "CVSS v3 (CIRCL mirror of NVD)" : "CVSS v2 (CIRCL mirror of NVD)",
        score_v2: score2,
        published: circl.Published ?? null,
        description: circl.summary ?? null,
        source: "NVD data via the CIRCL CVE mirror (cve.circl.lu)",
        confidence: 0.95,
        reason: `${id} base score ${score} read live from the CIRCL CVE mirror (NVD unavailable: ${nvdErr}).`,
        answer: `The CVSS v3 base score of ${id} is ${score}.`,
      }),
      { headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" } },
    );
  }
  if (!body) {
    // Unreachable: fetchNvd either resolves or throws — kept for type narrowing.
    throw new Error("NVD response missing");
  }

  const record = body.vulnerabilities?.[0]?.cve;
  if (!record) {
    return NextResponse.json(
      answer({
        verdict: "not_found_in_nvd",
        id,
        confidence: 0.9,
        reason: `${id} has no record in the NVD database (reserved, rejected or unknown id) — not found, not zero.`,
      }),
      { headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" } },
    );
  }

  const { v31, v30, v2, best, labelSource, alternativeMetrics } = pickNvdMetrics(record.metrics ?? {});
  const descriptionEn = record.descriptions?.find((d) => d.lang === "en")?.value ?? null;

  if (!best?.cvssData || typeof best.cvssData.baseScore !== "number") {
    return NextResponse.json(
      answer({
        verdict: "no_cvss_recorded",
        id,
        published: record.published ?? null,
        description: descriptionEn,
        confidence: 0.9,
        reason: `${id} exists in NVD but carries no CVSS base score yet (Awaiting Analysis) — the honest answer is that none is recorded.`,
      }),
      { headers: { "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=86400" } },
    );
  }

  const score = best.cvssData.baseScore as number;
  const affectedProducts = productsFromConfigurations(record);
  const cweIds = [...new Set((record.weaknesses ?? []).flatMap((w) => (w.description ?? []).map((d) => d.value)).filter((v): v is string => Boolean(v)))].slice(0, 5);
  const referenceUrls = (record.references ?? []).map((r) => r.url).filter((u): u is string => Boolean(u)).slice(0, 5);
  const cleanDescription = (descriptionEn ?? "").replace(/\s+/g, " ").trim();
  const productPart = affectedProducts.length ? ` It affects ${affectedProducts.slice(0, 6).join(", ")}.` : "";
  const altNote = alternativeMetrics.length
    ? ` NVD also carries: ${alternativeMetrics.map((m) => `${m.score} (${m.type}, ${m.source})`).join("; ")}.`
    : "";
  const answerText = `The CVSS v3 base score of ${id} is ${score} (${best.cvssData.baseSeverity ?? "severity n/a"}).${altNote}${productPart} ${cleanDescription ? `Summary: ${cleanDescription.slice(0, 220)}` : ""}`.trim();
  return NextResponse.json(
    answer({
      available: true,
      verdict: "known_cve",
      id: record.id ?? id,
      score,
      base_score: score,
      cvss_score: score,
      severity: best.cvssData.baseSeverity ?? null,
      vector_string: best.cvssData.vectorString ?? null,
      metric_source: labelSource,
      alternative_metrics: alternativeMetrics,
      score_v2: v2?.cvssData?.baseScore ?? null,
      published: record.published ?? null,
      last_modified: record.lastModified ?? null,
      description: descriptionEn,
      affected_products: affectedProducts,
      cwe_ids: cweIds,
      references: referenceUrls,
      confidence: 0.99,
      reason: `${id} base score ${score} (${best.cvssData.baseSeverity ?? "severity n/a"}) read live from NVD ${labelSource}${affectedProducts.length ? `, ${affectedProducts.length} affected product(s) from NVD configurations` : ""}.`,
      answer: answerText,
    }),
    { headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" } },
  );
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-cve", minerId: 6227, intents: ["CVE_LOOKUP_CVSS"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);