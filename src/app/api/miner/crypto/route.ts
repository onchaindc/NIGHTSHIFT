import { NextRequest, NextResponse } from "next/server";
import { fetchChartMeta } from "@/lib/yahoo";

/**
 * Track 1 miner endpoint — CRYPTO_PRICE_USD.
 *
 * Answers "what is the current price of BTC in US dollars?" style questions
 * from Yahoo Finance's keyless chart API (`<SYM>-USD` pairs, which trade
 * continuously, weekends included). The scored field is `price_usd`; it is
 * mirrored under `usd_price`/`price`/`current_price`/`last_price` so any
 * reasonable alias an evaluator reads carries the same value. The asset is
 * recovered from the verbatim question when the builder has no dedicated
 * field — explicit symbol wins, then $TICKER / ALL-CAPS tokens, then a
 * small well-known name map. Unknown names are "not identified", never a
 * guessed price.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

/** Well-known crypto asset names that appear as words rather than tickers. */
const ASSET_ALIASES: Record<string, string> = {
  bitcoin: "BTC",
  ethereum: "ETH",
  solana: "SOL",
  "binance coin": "BNB",
  bnb: "BNB",
  ripple: "XRP",
  xrp: "XRP",
  dogecoin: "DOGE",
  doge: "DOGE",
  cardano: "ADA",
  avalanche: "AVAX",
  polkadot: "DOT",
  chainlink: "LINK",
  litecoin: "LTC",
  tron: "TRX",
  uniswap: "UNI",
  stellar: "XLM",
  "bitcoin cash": "BCH",
  "shiba inu": "SHIB",
  shiba: "SHIB",
  polygon: "POL",
  "polygon matic": "POL",
  "usd coin": "USDC",
};

export interface CryptoMinerAnswer {
  available: boolean;
  verdict: "quoted" | "symbol_not_identified" | "not_found_on_yahoo" | "upstream_error";
  symbol: string | null;
  pair: string | null;
  price_usd: number | null;
  usd_price: number | null;
  price: number | null;
  current_price: number | null;
  last_price: number | null;
  currency: string | null;
  market_time: string | null;
  source: string;
  retrieved_at: string;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<CryptoMinerAnswer> & Pick<CryptoMinerAnswer, "verdict" | "confidence" | "reason">): CryptoMinerAnswer {
  return {
    available: false,
    symbol: null,
    pair: null,
    price_usd: null,
    usd_price: null,
    price: null,
    current_price: null,
    last_price: null,
    currency: null,
    market_time: null,
    source: "Yahoo Finance chart API (query1/query2.finance.yahoo.com, <SYM>-USD)",
    retrieved_at: new Date().toISOString(),
    ...partial,
  };
}

/** All-caps tokens that are never asset tickers. */
const NON_ASSET_WORDS = new Set([
  "A", "AN", "AND", "AT", "CEO", "CORP", "CVE", "CVSS", "ETF", "EUR", "FOR", "GBP", "INC", "IN", "IPO", "IS", "IT",
  "JPY", "LTD", "NOW", "NYSE", "OF", "ON", "OR", "PLC", "THE", "TO", "US", "USA", "USD", "USDC",
]);

/** Recover the crypto asset symbol from a verbatim question. Names match on
 *  word boundaries only; a $TICKER or bare ALL-CAPS token wins over prose. */
export function extractAsset(text: string): string | null {
  const lower = text.toLowerCase();
  for (const [name, sym] of Object.entries(ASSET_ALIASES)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${escaped}\\b`).test(lower)) return sym;
  }
  const cash = /\$([A-Za-z]{1,6})\b/.exec(text);
  if (cash) return cash[1].toUpperCase();
  const pair = /\b([A-Z]{2,6})-?USD\b/.exec(text);
  if (pair) return pair[1];
  const allCaps = text.match(/\b[A-Z]{2,6}\b/g) ?? [];
  const candidate = allCaps.find((w) => !NON_ASSET_WORDS.has(w));
  return candidate ?? null;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = (url.searchParams.get("query") ?? url.searchParams.get("q") ?? "").trim();
  const stated =
    (url.searchParams.get("symbol") ?? url.searchParams.get("asset") ?? url.searchParams.get("ticker") ?? "")
      .trim()
      .toUpperCase();
  const symbol = /^[A-Z]{2,6}$/.test(stated) ? stated : extractAsset(query);

  if (!symbol) {
    return NextResponse.json(
      answer({
        verdict: "symbol_not_identified",
        confidence: 0.01,
        reason: "No crypto asset symbol or known asset name in the question — no price is guessed.",
      }),
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=600" } },
    );
  }

  let meta: Record<string, unknown>;
  try {
    meta = await fetchChartMeta(`${symbol}-USD`);
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: err instanceof Error && err.message.includes("HTTP 404") ? "not_found_on_yahoo" : "upstream_error",
        symbol,
        confidence: 0,
        reason: `The Yahoo Finance read failed (${err instanceof Error ? err.message : "unknown"}); no answer is guessed from a failed read.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const price = typeof meta.regularMarketPrice === "number" ? meta.regularMarketPrice : null;
  if (price === null || !Number.isFinite(price) || price <= 0) {
    return NextResponse.json(
      answer({
        verdict: "not_found_on_yahoo",
        symbol,
        confidence: 0.8,
        reason: `${symbol} has no current USD price on Yahoo Finance right now.`,
      }),
      { headers: { "Cache-Control": "public, s-maxage=60" } },
    );
  }

  const marketTimeSec = typeof meta.regularMarketTime === "number" ? meta.regularMarketTime : null;
  const round = (n: number) => (n >= 1 ? Number(n.toFixed(6)) : Number(n.toPrecision(8)));
  const value = round(price);
  return NextResponse.json(
    answer({
      available: true,
      verdict: "quoted",
      symbol: (meta.symbol as string) ?? `${symbol}-USD`,
      pair: `${symbol}-USD`,
      price_usd: value,
      usd_price: value,
      price: value,
      current_price: value,
      last_price: value,
      currency: "USD",
      market_time: marketTimeSec !== null ? new Date(marketTimeSec * 1000).toISOString() : null,
      confidence: 0.97,
      reason: `${symbol} USD price ${value} read live from Yahoo Finance (${symbol}-USD pair, traded 24/7).`,
    }),
    { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=60" } },
  );
}
