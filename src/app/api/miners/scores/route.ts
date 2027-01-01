import { NextResponse } from "next/server";

import { fetchMiners } from "@/lib/explorer/network";
import { summarizeMinerScores } from "@/lib/overview/answer-board";

export const dynamic = "force-dynamic";

export async function GET() {
  const miners = await fetchMiners();
  if (miners.status !== "ok") {
    return NextResponse.json(
      { status: "unavailable", detail: miners.detail },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
  const summary = summarizeMinerScores(miners.payload);
  return NextResponse.json(
    { status: "ok", ...summary, generated_at: new Date().toISOString() },
    { headers: { "Cache-Control": "no-store" } },
  );
}
