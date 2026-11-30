/**
 * The machine-operated intelligence business ledger (#15), read side.
 *
 * GET returns the money position: every earn (payments received by our
 * sell-side payable resource) and every spend (purchases through the paid
 * rails), each anchored to an on-chain settlement tx where one exists, plus
 * the net position. Entries recorded live carry source "settlement-header"
 * until they are re-verified on-chain; the opening history was re-verified
 * from this working copy and carries "onchain-verified".
 */

import { NextResponse } from "next/server";
import { readBusinessLedger, summarizeBusinessLedger } from "@/lib/monad/ledger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const entries = await readBusinessLedger();
  return NextResponse.json({
    summary: summarizeBusinessLedger(entries),
    entries: entries.map((e) => ({
      ...e,
      // The tx hash is a public on-chain pointer, never a secret.
    })),
    note: "spend = intelligence purchased through paid x402 rails; earn = payments received by NIGHTSHIFT's payable resource; net = position of the machine-operated intelligence business.",
  });
}
