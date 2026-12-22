import { NextResponse } from "next/server";
import { runDueRescans } from "@/lib/rescan";

/**
 * Cron target for scheduled re-scans (vercel.json cron, daily). Lease-guarded
 * so overlapping invocations cannot double-scan; a job whose scan fails is
 * recorded with the error and retried next tick — never reported as clean.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(): Promise<NextResponse> {
  const summary = await runDueRescans();
  return NextResponse.json(
    {
      available: true,
      verdict: summary.skipped_lease ? "tick_skipped_lease" : "tick_complete",
      ...summary,
      retrieved_at: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
