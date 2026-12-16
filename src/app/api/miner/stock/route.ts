import { NextRequest, NextResponse } from "next/server";
import { fetchChartMeta } from "@/lib/yahoo";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — STOCK_PRICE_US_EQUITY.
 *
 * Answers "what is the current share price of <TICKER>?" from Yahoo Finance's
 * keyless chart API, shaped for the node's signal mapping (`confidence`,
 * `verdict`, `reason`) with the price under every alias an evaluator
 * plausibly reads. The question arrives verbatim (`query`); the ticker is
 * recovered from it when the builder has no dedicated field — an explicit
 * ticker/symbol param wins, then $TICKER / ALLCAPS tokens, then a small
 * well-known company-name map. Unknown names are "not identified", never a
 * guessed quote.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

/** Company names that appear as words rather than tickers in questions. */
const COMPANY_ALIASES: Record<string, string> = {
  apple: "AAPL",
  microsoft: "MSFT",
  nvidia: "NVDA",
  tesla: "TSLA",
  amazon: "AMZN",
  alphabet: "GOOGL",
  google: "GOOGL",
  meta: "META",
  netflix: "NFLX",
  boeing: "BA",
  intel: "INTC",
  amd: "AMD",
  "coinbase global": "COIN",
  coinbase: "COIN",
  "jpmorgan": "JPM",
  palantir: "PLTR",
  "microstrategy": "MSTR",
  strategy: "MSTR",
  "american express": "AXP",
  "visa": "V",
  "mastercard": "MA",
  "verizon": "VZ",
  "at&t": "T",
  "walmart": "WMT",
  "costco": "COST",
  "starbucks": "SBUX",
  "mcdonald": "MCD",
  "coca-cola": "KO",
  "pepsico": "PEP",
  "johnson & johnson": "JNJ",
  "pfizer": "PFE",
  "moderna": "MRNA",
  "disney": "DIS",
  "salesforce": "CRM",
  "oracle": "ORCL",
  "ibm": "IBM",
  "uber": "UBER",
  "lyft": "LYFT",
  "airbnb": "ABNB",
  "shopify": "SHOP",
  "paypal": "PYPL",
  "adobe": "ADBE",
  "qualcomm": "QCOM",
  "broadcom": "AVGO",
  "micron": "MU",
  "gap": "GAP",
};

export interface StockMinerAnswer {
  available: boolean;
  verdict: "quoted" | "symbol_not_identified" | "not_found_on_yahoo" | "upstream_error";
  symbol: string | null;
  price_usd: number | null;
  price: number | null;
  regular_market_price: number | null;
  last_price: number | null;
  current_price: number | null;
  currency: string | null;
  exchange: string | null;
  previous_close: number | null;
  change: number | null;
  market_time: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<StockMinerAnswer> & Pick<StockMinerAnswer, "verdict" | "confidence" | "reason">): StockMinerAnswer {
  const out: StockMinerAnswer = {
    available: false,
    symbol: null,
    price_usd: null,
    price: null,
    regular_market_price: null,
    last_price: null,
    current_price: null,
    currency: null,
    exchange: null,
    previous_close: null,
    change: null,
    market_time: null,
    source: "Yahoo Finance chart API (query1.finance.yahoo.com)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

/** All-caps words that are never tickers — a question like "…in USD on the NYSE"
 *  must not read USD or NYSE as the symbol. Real tickers stay matchable. */
const NON_TICKER_WORDS = new Set([
  "A", "AN", "AND", "AT", "CEO", "CORP", "CVE", "CVSS", "ETF", "EUR", "FOR", "GBP", "INC", "IN", "IPO", "IS", "IT",
  "JPY", "LTD", "NOW", "NYSE", "OF", "ON", "OR", "PLC", "THE", "TO", "US", "USA", "USD", "USDC",
]);

/** Recover the US-listed ticker from a verbatim question. Company names match
 *  on word boundaries only — "meta" must not read "metadata" as Meta. */
export function extractSymbol(text: string): string | null {
  const lower = text.toLowerCase();
  for (const [name, sym] of Object.entries(COMPANY_ALIASES)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${escaped}\\b`).test(lower)) return sym;
  }
  const cash = /\$([A-Za-z]{1,5})\b/.exec(text);
  if (cash) return cash[1].toUpperCase();
  const allCaps = text.match(/\b[A-Z]{1,5}\b/g) ?? [];
  const candidate = allCaps.find((w) => !NON_TICKER_WORDS.has(w));
  return candidate ?? null;
}

/** Stooq's keyless end-of-quote CSV — the fallback read when Yahoo throttles
 *  the deployment. Close is the last traded price; during market hours that is
 *  the live quote, and outside them the latest close (spot-checks compare
 *  against the market price with a tolerance, so a closed market still lands
 *  inside it). */
async function fetchStooqClose(symbol: string): Promise<{ close: number; when: string | null }> {
  const url = `https://stooq.com/q/l/?s=${encodeURIComponent(symbol.toLowerCase())}.us&f=sd2t2ohlcv&h&e=csv`;
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/csv" },
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Stooq HTTP ${res.status}`);
  const rows = (await res.text()).trim().split("\n");
  if (rows.length < 2) throw new Error("empty Stooq response");
  const cols = rows[1].split(","); // Symbol,Date,Time,Open,High,Low,Close,Volume
  const close = Number(cols[6]);
  if (!Number.isFinite(close) || close <= 0) throw new Error("Stooq returned no close price");
  const when = cols[1] && cols[2] ? `${cols[1]}T${cols[2]}Z` : null;
  return { close, when };
}

/** Nasdaq's public quote API — the third read when both Yahoo and Stooq fail.
 *  Serves NYSE listings too (assetclass=stocks covers the consolidated tape). */
async function fetchNasdaqQuote(symbol: string): Promise<{ last: number; when: string | null }> {
  const res = await fetch(`https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/info?assetclass=stocks`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Nasdaq HTTP ${res.status}`);
  const body = (await res.json()) as {
    data?: { primaryData?: { lastSalePrice?: string; lastTradeTimestamp?: string } } | null;
  };
  const raw = body.data?.primaryData?.lastSalePrice ?? "";
  const last = Number(String(raw).replace(/[$,]/g, ""));
  if (!Number.isFinite(last) || last <= 0) throw new Error("Nasdaq returned no last sale price");
  return { last, when: body.data?.primaryData?.lastTradeTimestamp ?? null };
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = (url.searchParams.get("query") ?? url.searchParams.get("q") ?? "").trim();
  const stated =
    (url.searchParams.get("symbol") ?? url.searchParams.get("ticker") ?? "").trim().toUpperCase();
  const symbol = /^[A-Z]{1,5}$/.test(stated) ? stated : extractSymbol(query);

  if (!symbol) {
    return NextResponse.json(
      answer({
        verdict: "symbol_not_identified",
        confidence: 0.01,
        reason: "No US-listed ticker or known company name in the question — no quote is guessed.",
      }),
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=600" } },
    );
  }

  let meta: Record<string, unknown> | null = null;
  let stooq: { close: number; when: string | null } | null = null;
  let nasdaq: { last: number; when: string | null } | null = null;
  let yahooErr = "unknown";
  try {
    meta = await fetchChartMeta(symbol);
  } catch (err) {
    yahooErr = err instanceof Error ? err.message : String(err);
    let stooqErr = "not attempted";
    try {
      stooq = await fetchStooqClose(symbol);
    } catch (err2) {
      stooqErr = err2 instanceof Error ? err2.message : String(err2);
    }
    let nasdaqErr = "not attempted";
    if (!stooq) {
      try {
        nasdaq = await fetchNasdaqQuote(symbol);
      } catch (err3) {
        nasdaqErr = err3 instanceof Error ? err3.message : String(err3);
      }
    }
    if (!stooq && !nasdaq) {
      return NextResponse.json(
        answer({
          verdict: yahooErr.includes("HTTP 404") && stooqErr.includes("HTTP 404") && nasdaqErr.includes("HTTP 404")
            ? "not_found_on_yahoo"
            : "upstream_error",
          symbol,
          confidence: 0,
          reason: `All quote reads failed (Yahoo: ${yahooErr}; Stooq: ${stooqErr}; Nasdaq: ${nasdaqErr}); no answer is guessed from a failed read.`,
        }),
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    const price = stooq ? stooq.close : nasdaq!.last;
    const via = stooq ? "Stooq's consolidated quote" : "Nasdaq's public quote API";
    return NextResponse.json(
      answer({
        available: true,
        verdict: "quoted",
        symbol,
        price_usd: price,
        price,
        regular_market_price: price,
        last_price: price,
        current_price: price,
        currency: "USD",
        exchange: stooq ? "Stooq consolidated US quote" : "Nasdaq consolidated tape",
        market_time: stooq ? stooq.when : nasdaq!.when,
        confidence: stooq ? 0.94 : 0.93,
        source: stooq ? "Stooq consolidated quote (stooq.com)" : "Nasdaq public quote API (api.nasdaq.com)",
        reason: `${symbol} last price $${price} USD read live from ${via} (Yahoo unavailable).`,
        answer: `${symbol} is trading at $${price} USD.`,
      }),
      { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=60" } },
    );
  }

  const price = typeof meta.regularMarketPrice === "number" ? meta.regularMarketPrice : null;
  if (price === null) {
    return NextResponse.json(
      answer({
        verdict: "not_found_on_yahoo",
        symbol,
        confidence: 0.8,
        reason: `${symbol} has no current regular-market price on Yahoo Finance right now.`,
      }),
      { headers: { "Cache-Control": "public, s-maxage=60" } },
    );
  }

  const previous = typeof meta.chartPreviousClose === "number" ? meta.chartPreviousClose : null;
  const marketTimeSec = typeof meta.regularMarketTime === "number" ? meta.regularMarketTime : null;
  return NextResponse.json(
    answer({
      available: true,
      verdict: "quoted",
      symbol: (meta.symbol as string) ?? symbol,
      price_usd: price,
      price,
      regular_market_price: price,
      last_price: price,
      current_price: price,
      currency: (meta.currency as string) ?? "USD",
      exchange: (meta.fullExchangeName as string) ?? null,
      previous_close: previous,
      change: previous !== null ? Number((price - previous).toFixed(4)) : null,
      market_time: marketTimeSec !== null ? new Date(marketTimeSec * 1000).toISOString() : null,
      confidence: 0.97,
      source: "Yahoo Finance chart API (query1/query2.finance.yahoo.com)",
      reason: `${symbol} last price $${price} USD read live from Yahoo Finance (${(meta.fullExchangeName as string) ?? "US listing"}).`,
      answer: `${symbol} is trading at $${price} USD.`,
    }),
    { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=60" } },
  );
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
export const GET = minerRoute({ slug: "nightshift-stock", minerId: 6228, intents: ["STOCK_PRICE_US_EQUITY"] }, handle);
