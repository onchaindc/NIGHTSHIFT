import { NextRequest, NextResponse } from "next/server";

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
  confidence: number;
  reason: string;
}

function answer(partial: Partial<StockMinerAnswer> & Pick<StockMinerAnswer, "verdict" | "confidence" | "reason">): StockMinerAnswer {
  return {
    available: false,
    symbol: null,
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
    ...partial,
  };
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

/** Yahoo fronts the same chart API on query1 and query2; bursting one host
 *  draws 429s, so requests alternate hosts and retry a bounded number of
 *  times before the answer degrades to an honest upstream_error. */
const YAHOO_HOSTS = ["https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"];

async function fetchChartMeta(symbol: string): Promise<Record<string, unknown>> {
  let lastErr = "unknown";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const host = YAHOO_HOSTS[attempt % YAHOO_HOSTS.length];
    try {
      const res = await fetch(`${host}/v8/finance/chart/${encodeURIComponent(symbol)}`, {
        headers: { "User-Agent": UA, Accept: "application/json" },
        signal: AbortSignal.timeout(12_000),
        cache: "no-store",
      });
      if (res.status === 429 || res.status >= 500) {
        lastErr = `Yahoo HTTP ${res.status}`;
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
      if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
      const body = (await res.json()) as { chart?: { result?: Array<{ meta?: Record<string, unknown> }> } };
      const m = body.chart?.result?.[0]?.meta;
      if (!m) throw new Error("empty chart result");
      return m;
    } catch (err) {
      if (err instanceof Error && err.message.includes("HTTP 404")) throw err; // definitive: no such symbol
      lastErr = err instanceof Error ? err.message : String(err);
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  throw new Error(lastErr);
}

export async function GET(req: NextRequest): Promise<NextResponse> {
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

  let meta: Record<string, unknown>;
  try {
    meta = await fetchChartMeta(symbol);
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
      reason: `${symbol} last price $${price} USD read live from Yahoo Finance (${(meta.fullExchangeName as string) ?? "US listing"}).`,
    }),
    { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=60" } },
  );
}
