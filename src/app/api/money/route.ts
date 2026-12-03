import { NextResponse } from "next/server";

import { loadMoneyView } from "@/lib/money-view";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The money numbers, machine-readable: jobs run (network-observed per miner),
 * what each job costs (upstream keyless; peer buys at network list price;
 * paid-run spend settled through Telegraph), what we charge (the same network
 * list price on the serving side), and the margin — with the settled vs
 * at-list distinction kept explicit, because that is the line between real
 * profit and volume × price.
 */
export async function GET() {
  const view = await loadMoneyView();
  return NextResponse.json(view, { headers: { "cache-control": "no-store" } });
}
