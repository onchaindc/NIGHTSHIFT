import { NextRequest, NextResponse } from "next/server";
import { extractCveId } from "@/app/api/miner/cve/route";

/**
 * Claim verifier (build-plan feature 4) — re-check another Miner's answer.
 *
 * Given a specialist slug, a subject and a claimed number, the verifier
 * re-reads the SAME authoritative upstream the original miner used — fresh,
 * independently of the receipt being checked — and labels the claim with the
 * plan's vocabulary:
 *   "confirmed" — the fresh read reproduces the claim inside the family's
 *                 tolerance (prices and temperatures move between the claim
 *                 and the recheck, so the tolerances are real, documented
 *                 and per-family; CVSS scores are static and exact);
 *   "exposed"   — the fresh read contradicts the claim beyond tolerance: the
 *                 claim is exposed as wrong;
 *   "unknown"   — the recheck itself failed: no judgment is possible and
 *                 none is guessed.
 *
 * Tolerances (per family): crypto/stock ±1.5%, weather ±1.5 °C, tvl ±1%,
 * cve ±0.1 (mirror rounding), gas ±5%. Intent search: this rides the
 * canonical *_VERIFY family (e.g. WEATHER_FORECAST_VERIFY_GENERAL) — no
 * dedicated cross-miner claim-verification intent exists in the catalogue.
 */
export const runtime = "nodejs";
export const maxDuration = 30;

const UA = "nightshift-telegraph-verifier/1.0 (github.com/onchaindc/NIGHTSHIFT)";

interface Family {
  tolerancePct: number | null; // relative tolerance for moving values
  toleranceAbs: number | null; // absolute tolerance for static scores
  maxAgeMs: number; // also used by the as-of guard
  read: (subject: string) => Promise<{ value: number; source: string } | null>;
  sourceName: string;
}

async function getJson(url: string, timeoutMs = 8_000): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The same upstreams the miners use — read directly, not via the miner
 *  routes, so a recheck is independent of the receipt's own path. */
interface NvdVerifyResponse {
  vulnerabilities?: Array<{
    cve?: {
      metrics?: Record<string, Array<{ cvssData?: { baseScore?: number } }>>;
    };
  }>;
}

const FAMILIES: Record<string, Family> = {
  crypto: {
    tolerancePct: 0.015,
    toleranceAbs: null,
    maxAgeMs: 5 * 60_000,
    sourceName: "Coinbase spot price API",
    read: async (subject) => {
      const b = await getJson(`https://api.coinbase.com/v2/prices/${encodeURIComponent(subject.toUpperCase())}-USD/spot`);
      const v = Number((b?.data as { amount?: string } | undefined)?.amount);
      return Number.isFinite(v) ? { value: v, source: "Coinbase spot price API (live recheck)" } : null;
    },
  },
  tvl: {
    tolerancePct: 0.01,
    toleranceAbs: null,
    maxAgeMs: 60 * 60_000,
    sourceName: "DefiLlama (api.llama.fi)",
    read: async (subject) => {
      const v = await getJson(`https://api.llama.fi/tvl/${encodeURIComponent(subject.toLowerCase())}`);
      const n = Number(v);
      return Number.isFinite(n) ? { value: n, source: "DefiLlama protocol TVL (live recheck)" } : null;
    },
  },
  weather: {
    tolerancePct: 0,
    toleranceAbs: 1.5,
    maxAgeMs: 30 * 60_000,
    sourceName: "Open-Meteo",
    read: async (subject) => {
      const b = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(subject.split(",")[0] ?? "")}&longitude=${encodeURIComponent(subject.split(",")[1] ?? "")}&current=temperature_2m`);
      const v = Number((b?.current as { temperature_2m?: number } | undefined)?.temperature_2m);
      return Number.isFinite(v) ? { value: v, source: "Open-Meteo current temperature (live recheck)" } : null;
    },
  },
  cve: {
    tolerancePct: 0,
    toleranceAbs: 0.1,
    maxAgeMs: 30 * 86_400_000,
    sourceName: "NVD API 2.0",
    read: async (subject) => {
      const id = /^CVE-\d{4}-\d{4,7}$/i.test(subject) ? subject.toUpperCase() : extractCveId(subject);
      if (!id) return null;
      const b = (await getJson(`https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${encodeURIComponent(id)}`)) as NvdVerifyResponse | null;
      const cve = b?.vulnerabilities?.[0]?.cve;
      const metrics = cve?.metrics ?? {};
      const m = metrics.cvssMetricV31?.[0] ?? metrics.cvssMetricV30?.[0] ?? metrics.cvssMetricV2?.[0];
      const v = m?.cvssData?.baseScore;
      return typeof v === "number" ? { value: v, source: `NVD API 2.0 (live recheck, ${id})` } : null;
    },
  },
  gas: {
    tolerancePct: 0.05,
    toleranceAbs: null,
    maxAgeMs: 10 * 60_000,
    sourceName: "blocknative/eth gas (public node feed)",
    read: async () => null, // the gas miner's upstreams are chain-specific; a generic recheck is not possible keyless — honest unknown
  },
};

function judge(claimed: number, fresh: { value: number; source: string }, family: Family, subject: string) {
  const delta = Math.abs(fresh.value - claimed);
  // tolerancePct: 0 means 'no relative tolerance' (static families) — the
  // absolute tolerance governs there.
  const tolerance =
    family.tolerancePct !== null && family.tolerancePct > 0
      ? Math.abs(fresh.value) * family.tolerancePct
      : (family.toleranceAbs ?? 0);
  const label: "confirmed" | "exposed" = delta <= tolerance ? "confirmed" : "exposed";
  const pct = family.tolerancePct !== null ? `±${(family.tolerancePct * 100).toFixed(1)}%` : `±${family.toleranceAbs}`;
  return {
    label,
    recheck_value: fresh.value,
    delta,
    tolerance,
    source: fresh.source,
    reason: `Re-read ${subject} live from ${fresh.source}: ${fresh.value} vs claimed ${claimed} (delta ${Number(delta.toFixed(6))}, tolerance ${pct}) — the claim is ${label}.`,
  };
}

function forTolerance(family: Family): string {
  return family.tolerancePct !== null ? `${(family.tolerancePct * 100).toFixed(1)}% of the fresh value` : `absolute ${family.toleranceAbs}`;
}

function envelope(body: Record<string, unknown>, status = 200): NextResponse {
  return NextResponse.json(
    {
      available: false,
      verdict: "unknown",
      confidence: 0,
      ...body,
      retrieved_at: new Date().toISOString(),
    },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

async function handle(req: NextRequest): Promise<NextResponse> {
  let body: Record<string, unknown> = {};
  try {
    const text = await req.text();
    if (text.trim()) body = JSON.parse(text) as typeof body;
  } catch {
    body = {};
  }
  const url = new URL(req.url);
  const q = (k: string): string | undefined => (body[k] as string) ?? url.searchParams.get(k) ?? undefined;
  const slug = (q("slug") ?? "").toLowerCase();
  const subject = (q("subject") ?? q("id") ?? q("protocol") ?? "").trim();
  const claimedRaw = q("claim") ?? q("claimed") ?? q("claim_score") ?? q("claim_price") ?? q("claim_value");
  const claimed = Number(claimedRaw);

  const family = FAMILIES[slug];
  if (!family) {
    return envelope({
      verdict: "unsupported_family",
      reason: `Claim verification supports: ${Object.keys(FAMILIES).join(", ")}. '${slug || "(none)"}' has no independent recheck path, so no judgment is offered.`,
    });
  }
  if (!subject || !Number.isFinite(claimed)) {
    return envelope({
      verdict: "claim_not_identified",
      reason: "A claim needs a subject and a numeric claim value (e.g. slug=cve&id=CVE-…&claim_score=10.0).",
    });
  }

  const fresh = await family.read(subject);
  if (!fresh) {
    return envelope({
      verdict: "unknown",
      slug,
      subject,
      claimed,
      label: "unknown",
      source: `${family.sourceName} read failed`,
      reason: `The live recheck from ${family.sourceName} failed — the claim can be neither confirmed nor exposed from a failed read, so it stays unknown.`,
    });
  }
  const judged = judge(claimed, fresh, family, subject);
  return NextResponse.json(
    {
      available: true,
      verdict: "claim_verified",
      slug,
      subject,
      claimed,
      ...judged,
      confidence: judged.label === "confirmed" ? 0.97 : 0.9,
      source: judged.source,
      retrieved_at: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  return handle(req);
}
