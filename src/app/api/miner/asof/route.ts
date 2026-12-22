import { NextRequest, NextResponse } from "next/server";

/**
 * As-of guard (build-plan feature 5) — flag information after a replay date.
 *
 * A receipt is only as good as its as-of timestamp. Given a timestamp and the
 * family it claims to belong to, the guard labels it with the plan's
 * vocabulary:
 *   "confirmed" — the timestamp parses and the information is still inside
 *                 the family's freshness window;
 *   "stale"     — parses, but older than the window: the information may
 *                 have been true when taken and is no longer current (the
 *                 honest answer is the age, not a guessed refresh);
 *   "exposed"   — the timestamp is AFTER the replay guard point (a future
 *                 date, or after an explicit replay_date the caller pins):
 *                 no read could have produced it, so the receipt is exposed
 *                 as impossible — fabricated or clock-skewed;
 *   "unknown"   — the timestamp does not parse at all.
 *
 * Windows are per family, aligned with how fast each source moves: prices
 * (crypto/stock) 5 minutes, gas 10 minutes, weather 30 minutes, tvl and the
 * fingerprint 1 hour, KEV 24 hours, CVE/NVD records 30 days, everything else
 * defaults to 1 hour. Intent search: no canonical freshness/as-of intent
 * exists in the 137-intent catalogue — closest neighbours are the *_VERIFY
 * family; this is a guard, not a miner.
 */
export const runtime = "nodejs";

interface FamilyWindow {
  maxAgeMs: number;
  source: string;
}

const WINDOWS: Record<string, FamilyWindow> = {
  crypto: { maxAgeMs: 5 * 60_000, source: "Coinbase spot price API" },
  stock: { maxAgeMs: 5 * 60_000, source: "Yahoo/Stooq/Nasdaq quote ladder" },
  gas: { maxAgeMs: 10 * 60_000, source: "chain gas feeds" },
  weather: { maxAgeMs: 30 * 60_000, source: "Open-Meteo" },
  tvl: { maxAgeMs: 60 * 60_000, source: "DefiLlama" },
  fingerprint: { maxAgeMs: 15 * 60_000, source: "composite dns/tls/geo reads" },
  kev: { maxAgeMs: 24 * 60 * 60_000, source: "CISA KEV catalog" },
  epss: { maxAgeMs: 24 * 60 * 60_000, source: "FIRST EPSS" },
  cve: { maxAgeMs: 30 * 86_400_000, source: "NVD records (slow-moving)" },
};

const DEFAULT_WINDOW: FamilyWindow = { maxAgeMs: 60 * 60_000, source: "default window (family not recognized)" };

export interface AsOfJudgment {
  label: "confirmed" | "stale" | "exposed" | "unknown";
  age_ms: number | null;
  max_age_ms: number;
  family_source: string;
  reason: string;
}

/** Pure judgment core — exported for hermetic tests. */
export function judgeAsOf(retrievedAt: string, family: string, replayBefore: number, now: number): AsOfJudgment {
  const win = WINDOWS[family.toLowerCase()] ?? DEFAULT_WINDOW;
  const ts = Date.parse(retrievedAt);
  if (Number.isNaN(ts)) {
    return {
      label: "unknown",
      age_ms: null,
      max_age_ms: win.maxAgeMs,
      family_source: win.source,
      reason: `'${retrievedAt}' does not parse as a timestamp — the information cannot be dated, so it cannot be confirmed.`,
    };
  }
  if (ts > replayBefore) {
    // A read dated after the replay point is impossible: either the clock is
    // skewed or the receipt was fabricated. Future dates are always exposed.
    const what = replayBefore < now ? "the pinned replay date" : "the current time";
    return {
      label: "exposed",
      age_ms: now - ts,
      max_age_ms: win.maxAgeMs,
      family_source: win.source,
      reason: `The as-of timestamp (${retrievedAt}) is after ${what} — no real read could have produced it. The information is exposed as impossible, not trusted.`,
    };
  }
  const age = now - ts;
  if (age > win.maxAgeMs) {
    return {
      label: "stale",
      age_ms: age,
      max_age_ms: win.maxAgeMs,
      family_source: win.source,
      reason: `The information is ${humanAge(age)} old — past ${win.source}'s freshness window (${humanAge(win.maxAgeMs)}). It may have been true when taken; it is not current, and no refresh is guessed.`,
    };
  }
  return {
    label: "confirmed",
    age_ms: age,
    max_age_ms: win.maxAgeMs,
    family_source: win.source,
    reason: `The information is ${humanAge(age)} old — inside ${win.source}'s freshness window (${humanAge(win.maxAgeMs)}).`,
  };
}

function humanAge(ms: number): string {
  if (ms < 1_000) return `${ms}ms`;
  if (ms < 60_000) return `${Math.round(ms / 1_000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}min`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)}h`;
  return `${Math.round(ms / 86_400_000)}d`;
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
  const retrievedAt = (q("retrieved_at") ?? q("as_of") ?? q("timestamp") ?? "").trim();
  const family = (q("family") ?? q("slug") ?? "").trim();
  const replayDate = q("replay_date");
  const now = Number.isFinite(Number(q("now"))) ? Number(q("now")) : Date.now();
  // The replay guard point: a caller-pinned replay_date (as-of information
  // must predate it) or, without one, the current time — future timestamps
  // are always exposed.
  const replayBefore = Number.isFinite(Date.parse(replayDate ?? "")) ? Date.parse(replayDate as string) : now;

  if (!retrievedAt) {
    return NextResponse.json(
      {
        available: false,
        verdict: "not_guarded",
        confidence: 0.01,
        reason: "Nothing to guard: pass retrieved_at/as_of plus the family (e.g. family=crypto).",
        retrieved_at: new Date().toISOString(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const j = judgeAsOf(retrievedAt, family, replayBefore, now);
  return NextResponse.json(
    {
      available: true,
      verdict: "as_of_guard",
      family: family || "(default)",
      timestamp: retrievedAt,
      ...j,
      confidence: j.label === "confirmed" ? 0.95 : j.label === "unknown" ? 0.6 : 0.9,
      source: `as-of guard window for ${family || "default"} (${j.family_source})`,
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
