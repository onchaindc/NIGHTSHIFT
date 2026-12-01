import { NextResponse } from "next/server";

import { jsonHeaders } from "@/lib/minerx";
import { listMinerRuns } from "@/lib/miner-activity";

/**
 * Read-only view of the miner execution log — the operational memory the
 * miner track otherwise lacks. One JSON document, newest first, capped:
 * every app-served /api/miner/* execution (question as received, intent,
 * verdict, confidence, latency). Rows carry no caller identity — miner
 * traffic is network traffic, and this is the same operational picture the
 * explorer's public pages already reason about.
 */

export const runtime = "nodejs";

export async function GET(): Promise<NextResponse> {
  const runs = await listMinerRuns(120);
  return NextResponse.json(
    {
      count: runs.length,
      runs,
    },
    { headers: jsonHeaders(30, 300) },
  );
}
