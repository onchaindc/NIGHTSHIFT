/**
 * /api/doctor — run the six-check doctor on one miner (id or slug).
 * POST { miner: string, paid?: boolean } or GET ?miner=…&paid=1.
 * Free checks only by default; the paid ask ($0.01 budget, receipt recorded)
 * is opt-in, pinned to the miner under test (POST /engine/v1/ask/{miner} — a
 * receipt naming a different miner is a WARN, never a pass), per-miner
 * daily-capped, fleet-wide daily-capped and kill-switched
 * (DOCTOR_PAID_KILL_SWITCH). All outbound reads go through guardedFetchJson
 * (HTTPS-only, SSRF-refusing, Doctor User-Agent).
 *
 * Limiter scope: NOTHING here touches /api/miner/* — the node's evaluator
 * traffic and Rita's Cascade card reads are unaffected by this route's caps.
 */
import { NextRequest, NextResponse } from "next/server";

import { jsonHeaders } from "@/lib/minerx";
import { isValidDoctorMinerRef, MAX_DOCTOR_MINER_CHARS } from "@/lib/input-guard";
import {
  DoctorError,
  checkRunRate,
  guardedFetchJson,
  paidKillSwitchOn,
  runDoctor,
  runRateLimitPerHour,
  type DoctorIo,
} from "@/lib/doctor";
import { askMiner, paidCredentialsConfigured } from "@/lib/telegraph/client";

export const runtime = "nodejs";
export const maxDuration = 60;

const io: DoctorIo = {
  fetchJson: (url, timeoutMs = 20_000, headers) => guardedFetchJson(url, timeoutMs, headers),
  paidAsk: paidCredentialsConfigured() && !paidKillSwitchOn()
    ? async (query, budgetUsdCents, target) => {
        // Pinned to the miner under test: POST /engine/v1/ask/{miner} — never
        // the auto router, which may serve the query with any miner.
        const a = await askMiner({ query, remainingBudgetUsdCents: budgetUsdCents, minerId: target.minerId });
        return {
          costUsd: a.costUsd,
          receiptHash: a.receipt?.receipt_hash ?? null,
          rail: a.receipt?.rail ?? null,
          amountUusdc: a.receipt?.amount_uusdc ?? null,
          servingMiner: a.minerId ?? null,
          signalHash: a.signalHash,
        };
      }
    : undefined,
};

async function handle(miner: string | null, paid: boolean, ip: string): Promise<NextResponse> {
  if (!miner || !miner.trim()) {
    return NextResponse.json(
      { error: "Give one miner id or slug, e.g. 6227 or nightshift-cve.", eligible: ["6227", "nightshift-cve", "…see /miners"] },
      { status: 400, headers: jsonHeaders(0, 60) },
    );
  }
  if (miner.trim().length > MAX_DOCTOR_MINER_CHARS) {
    return NextResponse.json(
      { error: `That miner id or slug is too long (${miner.trim().length} characters). Keep it to ${MAX_DOCTOR_MINER_CHARS} characters or fewer.` },
      { status: 400, headers: jsonHeaders(0, 60) },
    );
  }
  if (!isValidDoctorMinerRef(miner)) {
    return NextResponse.json(
      { error: "Use a miner id (numbers) or slug (letters, numbers, hyphens), e.g. 6227 or nightshift-cve." },
      { status: 400, headers: jsonHeaders(0, 60) },
    );
  }
  if (!checkRunRate(ip)) {
    return NextResponse.json(
      { error: `Rate limit: ${runRateLimitPerHour()} doctor runs per hour per caller. Try again later.`, retry_after_hours: 1 },
      { status: 429, headers: jsonHeaders(0, 60) },
    );
  }
  try {
    const report = await runDoctor(miner, io, { paid });
    return NextResponse.json(report, { headers: jsonHeaders(0, 60) });
  } catch (err) {
    if (err instanceof DoctorError) {
      return NextResponse.json({ error: err.message, eligible: err.knownSlugs }, { status: 404, headers: jsonHeaders(0, 60) });
    }
    return NextResponse.json({ error: `Doctor run failed: ${err instanceof Error ? err.message : String(err)}` }, { status: 500, headers: jsonHeaders(0, 60) });
  }
}

function ipOf(req: NextRequest): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || "local";
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  let payload: { miner?: string; paid?: boolean } = {};
  try {
    payload = (await req.json()) as { miner?: string; paid?: boolean };
  } catch {
    payload = {};
  }
  return handle(payload.miner ?? null, payload.paid === true, ipOf(req));
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  return handle(url.searchParams.get("miner"), url.searchParams.get("paid") === "1", ipOf(req));
}
