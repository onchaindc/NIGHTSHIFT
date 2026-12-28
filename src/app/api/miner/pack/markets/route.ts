import { NextRequest, NextResponse } from "next/server";
import { minerRoute } from "@/lib/miner-activity";
import { postToGet } from "@/lib/minerx";

export const runtime = "nodejs";
export const maxDuration = 30;

export const INTENT_PATH: Record<string, string> = {
  CRYPTO_PRICE_USD: "/api/miner/crypto",
  CRYPTO_YIELD_RATE_GENERAL: "/api/miner/yield",
  TVL_LOOKUP_GENERAL: "/api/miner/tvl",
  LIQUIDITY_DEPTH_VERIFY_GENERAL: "/api/miner/liquidity",
  LOAN_INTEREST_RATE_QUOTE_GENERAL: "/api/miner/lending",
  STOCK_PRICE_US_EQUITY: "/api/miner/stock",
  STOCK_PRICE_ASX_EQUITY: "/api/miner/asx",
  FX_NOW_EUR: "/api/miner/fx",
  FX_NOW_CAD: "/api/miner/fx",
  FX_NOW_SEK: "/api/miner/fx",
  CURRENCY_EXCHANGE_CONVERT: "/api/miner/fxconvert",
  MACRO_ECONOMIC_INDICATOR_GENERAL: "/api/miner/macro",
  GRID_POWER_PRICE_GENERAL: "/api/miner/gridpower",
  MINING_HASHPRICE_VERIFY_GENERAL: "/api/miner/hashprice",
  FINANCIAL_DATA_GENERAL: "/api/miner/marketdata",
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
        pack: "nightshift-markets",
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
    body.pack = "nightshift-markets";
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
        pack: "nightshift-markets",
        reason: `Failed to reach specialist ${path}: ${msg}`,
        answer: null,
        confidence: 0,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

const route = minerRoute(
  { slug: "nightshift-markets", minerId: 0, intents: PACK_INTENTS },
  dispatch,
);

export const GET = route;
export const POST = postToGet(route);
