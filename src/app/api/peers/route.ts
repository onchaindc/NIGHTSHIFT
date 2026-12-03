import { NextRequest, NextResponse } from "next/server";

import { buyPeerCall, listPeerPurchases, PEER_CATALOG } from "@/lib/peer-ledger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Peer purchases — this deployment as a CUSTOMER of the network.
 *
 * GET  — the peer catalog (each entry was probed live before listing) plus the
 *        recent purchase ledger: who we bought from, what we asked, what it
 *        cost at the network list price.
 * POST — { peer, input } buys one call: the peer's endpoint is fetched for
 *        real, the receipt lands in the ledger, and the record comes back.
 *        A failing peer records an "error" row; it never masks the answer.
 */
export async function GET(req: NextRequest) {
  const limit = Number(new URL(req.url).searchParams.get("limit") ?? 50);
  const purchases = await listPeerPurchases(Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 200) : 50);
  return NextResponse.json({ catalog: PEER_CATALOG, purchases, total: purchases.length });
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "body must be JSON: { peer, input }" }, { status: 400 });
  }
  const peer = typeof body["peer"] === "string" ? body["peer"] : "";
  const input = typeof body["input"] === "string" ? body["input"] : "";
  if (!peer || !input) {
    return NextResponse.json({ error: "both peer (catalog slug) and input (the request text) are required" }, { status: 400 });
  }
  const result = await buyPeerCall(peer, input);
  if (result.error) return NextResponse.json({ error: result.error }, { status: 400 });
  return NextResponse.json({ record: result.record });
}
