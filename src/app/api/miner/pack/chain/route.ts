import { NextRequest, NextResponse } from "next/server";
import { minerRoute } from "@/lib/miner-activity";
import { postToGet } from "@/lib/minerx";

export const runtime = "nodejs";
export const maxDuration = 30;

export const INTENT_PATH: Record<string, string> = {
  ONCHAIN_METRIC_VERIFY_GENERAL: "/api/miner/onchain",
  ONCHAIN_TX_LOOKUP_GENERAL: "/api/miner/onchain",
  // Wallet balance is a chain-state read (native/ERC-20 balance via /api/miner/onchain).
  // /api/miner/wallet is the OFAC sanctions screener and answers a different intent.
  WALLET_BALANCE_CHECK_GENERAL: "/api/miner/onchain",
  TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL: "/api/miner/onchain",
  TOKEN_HOLDER_COUNT_GENERAL: "/api/miner/onchain",
  CRYPTO_TRANSFER_VERIFY_GENERAL: "/api/miner/transfer",
  GAS_PRICE_GENERAL: "/api/miner/gas",
  CROSS_CHAIN_STATE_VERIFY_GENERAL: "/api/miner/onchain",
  VALIDATOR_PERFORMANCE_VERIFY_GENERAL: "/api/miner/validator",
};

export const PACK_INTENTS = Object.keys(INTENT_PATH);

function originFrom(req: NextRequest): string {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") || "https";
  if (host) return `${proto}://${host}`;
  return "https://nightshift-telegraph.vercel.app";
}

async function dispatch(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const intent = (
    url.searchParams.get("intent") ||
    url.searchParams.get("supported_intent") ||
    url.searchParams.get("telegraph_intent") ||
    ""
  ).trim().toUpperCase();

  const path = intent ? INTENT_PATH[intent] : undefined;
  if (!path) {
    return NextResponse.json(
      {
        available: false,
        verified: false,
        verdict: "intent_not_mapped",
        intent_served: intent || null,
        supported_intents: PACK_INTENTS,
        pack: "nightshift-chain",
        reason: intent
          ? `Intent ${intent} is not on this pack. Use intent= from supported_intents.`
          : "Missing intent= query param.",
        answer: null,
        confidence: 0,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const target = new URL(path, originFrom(req));
  url.searchParams.forEach((v, k) => {
    if (k === "intent" || k === "supported_intent" || k === "telegraph_intent") return;
    target.searchParams.set(k, v);
  });
  target.searchParams.set("pack_intent", intent);

  try {
    const upstream = await fetch(target.toString(), {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": "nightshift-pack/1.0" },
      cache: "no-store",
    });
    const text = await upstream.text();
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = {
        available: false,
        verified: false,
        verdict: "upstream_non_json",
        reason: `Specialist at ${path} returned non-JSON (HTTP ${upstream.status})`,
        answer: null,
      };
    }
    body.intent_served = intent;
    body.pack = "nightshift-chain";
    body.pack_path = path;
    return NextResponse.json(body, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      {
        available: false,
        verified: false,
        verdict: "pack_dispatch_error",
        intent_served: intent,
        pack_path: path,
        pack: "nightshift-chain",
        reason: `Failed to reach specialist ${path}: ${msg}`,
        answer: null,
        confidence: 0,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

const route = minerRoute(
  { slug: "nightshift-chain", minerId: 0, intents: PACK_INTENTS },
  dispatch,
);

export const GET = route;
export const POST = postToGet(route);
