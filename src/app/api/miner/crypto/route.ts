import { NextRequest, NextResponse } from "next/server";
import { fetchChartMeta } from "@/lib/yahoo";
import { minerRoute } from "@/lib/miner-activity";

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
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<CryptoMinerAnswer> & Pick<CryptoMinerAnswer, "verdict" | "confidence" | "reason">): CryptoMinerAnswer {
  const out: CryptoMinerAnswer = {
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
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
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

/** Coinbase's keyless spot-price API. Not every asset is listed (BNB is not),
 *  so this is the first fallback, not the only one. */
async function fetchCoinbaseSpot(symbol: string): Promise<number> {
  const res = await fetch(`https://api.coinbase.com/v2/prices/${encodeURIComponent(symbol)}-USD/spot`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Coinbase HTTP ${res.status}`);
  const body = (await res.json()) as { data?: { amount?: string } };
  const v = Number(body.data?.amount);
  if (!Number.isFinite(v) || v <= 0) throw new Error("Coinbase returned no price");
  return v;
}

/** Binance.US's keyless ticker — carries BNB where Coinbase does not. */
async function fetchBinanceUsPrice(symbol: string): Promise<number> {
  const res = await fetch(`https://api.binance.us/api/v3/ticker/price?symbol=${encodeURIComponent(symbol)}USDT`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Binance.US HTTP ${res.status}`);
  const body = (await res.json()) as { price?: string };
  const v = Number(body.price);
  if (!Number.isFinite(v) || v <= 0) throw new Error("Binance.US returned no price");
  return v;
}

async function handle(req: NextRequest): Promise<NextResponse> {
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

  let meta: Record<string, unknown> | null = null;
  let fallback: { price: number; source: string; confidence: number } | null = null;
  const errors: string[] = [];
  try {
    meta = await fetchChartMeta(`${symbol}-USD`);
  } catch (err) {
    errors.push(`Yahoo: ${err instanceof Error ? err.message : String(err)}`);
    for (const [name, fn] of [
      ["Coinbase spot price API", fetchCoinbaseSpot],
      ["Binance.US ticker API", fetchBinanceUsPrice],
    ] as const) {
      try {
        fallback = { price: await fn(symbol), source: name, confidence: 0.95 };
        break;
      } catch (err2) {
        errors.push(`${name}: ${err2 instanceof Error ? err2.message : String(err2)}`);
      }
    }
    if (!fallback) {
      const yahooNotFound = errors.some((e) => e.startsWith("Yahoo:") && e.includes("HTTP 404"));
      return NextResponse.json(
        answer({
          verdict: yahooNotFound ? "not_found_on_yahoo" : "upstream_error",
          symbol,
          confidence: 0,
          reason: `All price reads failed (${errors.join("; ")}); no answer is guessed from a failed read.`,
        }),
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    const settled = fallback;
    return NextResponse.json(
      answer({
        available: true,
        verdict: "quoted",
        symbol: `${symbol}-USD`,
        pair: `${symbol}-USD`,
        price_usd: settled.price,
        usd_price: settled.price,
        price: settled.price,
        current_price: settled.price,
        last_price: settled.price,
        currency: "USD",
        market_time: null,
        confidence: settled.confidence,
        source: settled.source,
        reason: `${symbol} USD price ${settled.price} read live from ${settled.source} (${symbol}-USD, traded 24/7).`,
        answer: `${symbol} is trading at $${settled.price} USD.`,
      }),
      { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=60" } },
    );
  }

  const price = typeof meta.regularMarketPrice === "number" ? meta.regularMarketPrice : null;
  if (price === null || !Number.isFinite(price) || price <= 0) {
    return NextResponse.json(
      answer({
        verdict: "not_found_on_yahoo",
        symbol,
        confidence: 0.8,
        reason: `${symbol} has no current USD price on any served market right now.`,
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
      symbol: typeof meta.symbol === "string" ? meta.symbol : `${symbol}-USD`,
      pair: `${symbol}-USD`,
      price_usd: value,
      usd_price: value,
      price: value,
      current_price: value,
      last_price: value,
      currency: "USD",
      market_time: marketTimeSec !== null ? new Date(marketTimeSec * 1000).toISOString() : null,
      confidence: 0.97,
      source: "Yahoo Finance chart API (query1/query2.finance.yahoo.com, <SYM>-USD)",
      reason: `${symbol} USD price ${value} read live from Yahoo Finance (${symbol}-USD, traded 24/7).`,
      answer: `${symbol} is trading at $${value} USD.`,
    }),
    { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=60" } },
  );
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
export const GET = minerRoute({ slug: "nightshift-crypto", minerId: 6236, intents: ["CRYPTO_PRICE_USD"] }, handle);
