import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders } from "@/lib/minerx";
import { originFromHeaders, runFleetStatus } from "@/lib/fleet-status";

/**
 * Machine-readable fleet status: the same cross-check the /status page
 * renders, as JSON. Agents and monitors consume this instead of scraping —
 * one fetch says how many specialists are alive, which answered with a real
 * read and which honestly refused, with latencies and the verdict strings.
 * The snapshot is cached 15 minutes; the daily scheduler tick warms it so a
 * fresh cross-check exists even on zero-visitor days.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(req: NextRequest): Promise<NextResponse> {
  const origin = originFromHeaders(req.headers);
  const status = await runFleetStatus(origin);
  return NextResponse.json(status, { headers: jsonHeaders(300, 900) });
}
