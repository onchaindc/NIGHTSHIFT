import { NextRequest, NextResponse } from "next/server";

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
    };
  }>;
}

export interface CveMinerAnswer {
  available: boolean;
  verdict: "known_cve" | "no_cvss_recorded" | "not_found_in_nvd" | "no_cve_identified" | "upstream_error";
  id: string | null;
  score: number | null;
  base_score: number | null;
  cvss_score: number | null;
  severity: string | null;
  vector_string: string | null;
  metric_source: string | null;
  score_v2: number | null;
  published: string | null;
  description: string | null;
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

function answer(partial: Partial<CveMinerAnswer> & Pick<CveMinerAnswer, "verdict" | "confidence" | "reason">): CveMinerAnswer {
  return {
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
    description: null,
    source: "NVD API 2.0 (services.nvd.nist.gov)",
    retrieved_at: new Date().toISOString(),
    ...partial,
  };
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = (url.searchParams.get("query") ?? url.searchParams.get("q") ?? "").trim();
  const stated = (url.searchParams.get("cve_id") ?? url.searchParams.get("cveId") ?? "").trim().toUpperCase();
  const id = /^CVE-\d{4}-\d{4,7}$/.test(stated) ? stated : extractCveId(query);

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

  let body: NvdResponse;
  try {
    const res = await fetch(`${NVD_URL}?cveId=${encodeURIComponent(id)}`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`NVD HTTP ${res.status}`);
    body = (await res.json()) as NvdResponse;
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        id,
        confidence: 0,
        reason: `The NVD lookup failed (${err instanceof Error ? err.message : "unknown"}); no answer is guessed from a failed read.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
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
      { headers: { "Cache-Control": "public, s-maxage=600, stale-while-revalidate=86400" } },
    );
  }

  const metrics = record.metrics ?? {};
  const v31 = (metrics.cvssMetricV31 ?? []).find((m) => m.type === "Primary") ?? metrics.cvssMetricV31?.[0] ?? null;
  const v30 = (metrics.cvssMetricV30 ?? []).find((m) => m.type === "Primary") ?? metrics.cvssMetricV30?.[0] ?? null;
  const v2 = (metrics.cvssMetricV2 ?? []).find((m) => m.type === "Primary") ?? metrics.cvssMetricV2?.[0] ?? null;
  const best = v31 ?? v30 ?? v2;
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

  const labelSource = v31 ? "CVSS v3.1 (NVD)" : v30 ? "CVSS v3.0 (NVD)" : "CVSS v2 (NVD)";
  const score = best.cvssData.baseScore as number;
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
      score_v2: v2?.cvssData?.baseScore ?? null,
      published: record.published ?? null,
      description: descriptionEn,
      confidence: 0.99,
      reason: `${id} base score ${score} (${best.cvssData.baseSeverity ?? "severity n/a"}) read live from NVD ${labelSource}.`,
    }),
    { headers: { "Cache-Control": "public, s-maxage=600, stale-while-revalidate=86400" } },
  );
}
