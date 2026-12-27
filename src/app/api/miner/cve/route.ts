import { NextRequest, NextResponse } from "next/server";
import { minerRoute } from "@/lib/miner-activity";
import { resolveCveIdFromSearchParams } from "@/lib/cve-params";

export const runtime = "nodejs";
export const maxDuration = 30;

const NVD_URL = "https://services.nvd.nist.gov/rest/json/cves/2.0";
const UA =
  "nightshift-telegraph-miner/1.0 (contest submission; contact via github.com/onchaindc/NIGHTSHIFT)";

export function extractCveId(text: string): string | null {
  const match = /\bCVE[- ]\d{4}[- ]\d{4,7}\b/i.exec(text);
  if (!match) return null;
  return match[0].toUpperCase().replace(/\s|-/g, (ch) => (ch === " " ? "-" : ch));
}

function severityBand(score: number): string {
  if (score >= 9) return "CRITICAL";
  if (score >= 7) return "HIGH";
  if (score >= 4) return "MEDIUM";
  if (score > 0) return "LOW";
  return "NONE";
}

async function fetchNvd(id: string): Promise<{
  score: number | null;
  severity: string | null;
  vector: string | null;
  description: string | null;
  published: string | null;
} | null> {
  try {
    const res = await fetch(`${NVD_URL}?cveId=${encodeURIComponent(id)}`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      vulnerabilities?: Array<{
        cve?: {
          id?: string;
          published?: string;
          descriptions?: Array<{ lang?: string; value?: string }>;
          metrics?: {
            cvssMetricV31?: Array<{ type?: string; cvssData?: { baseScore?: number; baseSeverity?: string; vectorString?: string } }>;
            cvssMetricV30?: Array<{ type?: string; cvssData?: { baseScore?: number; baseSeverity?: string; vectorString?: string } }>;
            cvssMetricV2?: Array<{ type?: string; cvssData?: { baseScore?: number; baseSeverity?: string; vectorString?: string } }>;
          };
        };
      }>;
    };
    const cve = body.vulnerabilities?.[0]?.cve;
    if (!cve) return null;
    const m =
      cve.metrics?.cvssMetricV31?.find((x) => x.type === "Primary") ??
      cve.metrics?.cvssMetricV31?.[0] ??
      cve.metrics?.cvssMetricV30?.find((x) => x.type === "Primary") ??
      cve.metrics?.cvssMetricV30?.[0] ??
      cve.metrics?.cvssMetricV2?.[0];
    const score = m?.cvssData?.baseScore ?? null;
    const desc = cve.descriptions?.find((d) => d.lang === "en")?.value ?? cve.descriptions?.[0]?.value ?? null;
    return {
      score,
      severity: m?.cvssData?.baseSeverity ?? (score != null ? severityBand(score) : null),
      vector: m?.cvssData?.vectorString ?? null,
      description: desc,
      published: cve.published ?? null,
    };
  } catch {
    return null;
  }
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const { query, id } = resolveCveIdFromSearchParams(url.searchParams, extractCveId);

  if (!id) {
    return NextResponse.json(
      {
        available: false,
        verdict: "no_cve_identified",
        id: null,
        score: null,
        base_score: null,
        cvss_score: null,
        severity: null,
        confidence: 0.01,
        reason: "The question carries no CVE-YYYY-NNNN identifier, so there is nothing to look up.",
        answer: "The question carries no CVE-YYYY-NNNN identifier, so there is nothing to look up.",
        source: "NVD API 2.0 (services.nvd.nist.gov)",
        retrieved_at: new Date().toISOString(),
      },
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=600" } },
    );
  }

  const nvd = await fetchNvd(id);
  if (!nvd) {
    return NextResponse.json(
      {
        available: false,
        verdict: "not_found_in_nvd",
        id,
        score: null,
        base_score: null,
        cvss_score: null,
        severity: null,
        confidence: 0.2,
        reason: `No NVD record was returned for ${id}.`,
        answer: `No NVD record was returned for ${id}.`,
        source: "NVD API 2.0 (services.nvd.nist.gov)",
        retrieved_at: new Date().toISOString(),
      },
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=600" } },
    );
  }

  if (nvd.score == null) {
    return NextResponse.json(
      {
        available: false,
        verdict: "no_cvss_recorded",
        id,
        score: null,
        base_score: null,
        cvss_score: null,
        severity: null,
        description: nvd.description,
        confidence: 0.5,
        reason: `NVD has ${id} but no CVSS base score is recorded.`,
        answer: `NVD has ${id} but no CVSS base score is recorded.`,
        source: "NVD API 2.0 (services.nvd.nist.gov)",
        retrieved_at: new Date().toISOString(),
      },
      { headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=3600" } },
    );
  }

  const answer = `${id}: CVSS ${nvd.score} (${nvd.severity ?? "unknown"})${nvd.vector ? ` ${nvd.vector}` : ""}`;
  return NextResponse.json(
    {
      available: true,
      verified: true,
      verdict: "known_cve",
      id,
      score: nvd.score,
      base_score: nvd.score,
      cvss_score: nvd.score,
      severity: nvd.severity,
      vector_string: nvd.vector,
      description: nvd.description,
      published: nvd.published,
      confidence: 0.95,
      reason: answer,
      answer,
      source: "NVD API 2.0 (services.nvd.nist.gov)",
      retrieved_at: new Date().toISOString(),
      query_echo: query || null,
    },
    { headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=3600" } },
  );
}

export const GET = minerRoute(
  { slug: "nightshift-cve", minerId: 6227, intents: ["CVE_LOOKUP_CVSS"] },
  handle,
);
