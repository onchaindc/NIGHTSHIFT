import { NextResponse } from "next/server";

import { collectFleet } from "@/lib/reliability/telemetry";

/**
 * GET /api/reliability/status — the Monitor board.
 *
 * Collects the LIVE public status feed of every registered provider in
 * parallel. Each provider answers honestly: reached feeds carry their
 * published indicator, components and open incidents plus the measured
 * round-trip latency of the feed fetch itself; unreachable or bot-blocked
 * feeds carry `reached: false` with the reason. Nothing is inferred,
 * retried into a guess, or fabricated.
 */
export const maxDuration = 30;

export async function GET() {
  try {
    const fleet = await collectFleet();
    return NextResponse.json(fleet);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `status collection failed: ${msg.slice(0, 200)}` }, { status: 502 });
  }
}
