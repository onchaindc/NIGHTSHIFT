import { NextRequest, NextResponse } from "next/server";

import { lookupRoute } from "@/lib/overview/route-lookup";

export const dynamic = "force-dynamic";

/**
 * Live route check for the Overview ask console. Free and read-only: it
 * matches the question to a canonical intent and returns live price and
 * miner scores. Nothing is paid, signed or sent to a miner.
 */
export async function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 300);
  if (!q) {
    return NextResponse.json({ error: "Type a question or pick an example first." }, { status: 400 });
  }
  try {
    const result = await lookupRoute(q);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      {
        error: "The route check could not be read just now. Try again.",
        detail: err instanceof Error ? err.message.slice(0, 160) : "unknown error",
      },
      { status: 502 },
    );
  }
}
