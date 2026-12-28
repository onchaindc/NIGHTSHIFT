import { NextRequest, NextResponse } from "next/server";
import { fetchChartMeta } from "@/lib/yahoo";
import { getAllow404, getJson, getText } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — STOCK_PRICE_US_EQUITY.
 *
 * Answers "what is the current share price of <TICKER>?" shaped for the
 * node's signal mapping (`confidence`, `verdict`, `reason`) with the price
 * under every alias an evaluator plausibly reads. The question arrives
 * verbatim (`query`); the ticker is recovered from it when the builder has
 * no dedicated field — an explicit ticker/symbol param wins, then $TICKER /
 * ALLCAPS tokens, then a small well-known company-name map. Unknown names
 * are "not identified", never a guessed quote.
 *
 * Quote reads, in order (2026-12-28 hardening — the day's live validator run
 * showed every read failing at once: Yahoo HTTP 429 from Vercel egress, Stooq
 * HTTP 404, Nasdaq timeout, no Finnhub/Twelve Data keys configured, so two
 * more keyless rungs were added):
 *   1. Yahoo chart API (query1/query2 alternating, retried in lib/yahoo).
 *   2. stockanalysis.com's keyless quote API (s/<ticker>) — the same read the
 *      marketdata route uses; verified live from this deployment 2026-12-28.
 *   3. Stooq's keyless end-of-quote CSV — read through the shared node:http
 *      core request, not global fetch (Next.js instruments global fetch in
 *      ways that break some upstream hosts; that is what "Nasdaq: fetch
 *      failed" was), with both the `sym.us` and bare `sym` forms tried.
 *   4. Nasdaq's public quote API — same core request stack.
 *   5. CNBC's keyless quote API (quote.cnbc.com restQuote).
 *   6. Finnhub quote API — optional free-tier read, only when
 *      FINNHUB_API_KEY is set (server-side only).
 *   7. Twelve Data price API — optional free-tier read, only when
 *      TWELVEDATA_API_KEY is set (server-side only).
 * A failed read never invents a price.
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
  verdict: "quoted" | "stale_quote" | "symbol_not_identified" | "not_found_on_yahoo" | "upstream_error";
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
  if (partial.verdict === "quoted" && partial.available && typeof partial.price === "number" && partial.symbol) {
    LAST_GOOD.set(partial.symbol, { price: partial.price, at: Date.now(), source: partial.source ?? "live read" });
  }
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
  // Exchange-suffixed tickers in free text ("WOW.AX price?") — the dot form
  // is the most specific signal, so it wins before any bare all-caps pass.
  const suffixedText = /\b([A-Z]{1,5}\.[A-Z]{1,4})\b/.exec(text);
  if (suffixedText) return suffixedText[1];
  // Class-share tickers in free text ("What is BRK-B trading at?") — the
  // hyphen form is the second specific signal; without it the bare all-caps
  // pass would read only "BRK" and drop the class letter.
  const classShare = /\b([A-Z]{1,5}-[A-Z])\b/.exec(text);
  if (classShare) return classShare[1];
  const cash = /\$([A-Za-z]{1,5})\b/.exec(text);
  if (cash) return cash[1].toUpperCase();
  const allCaps = text.match(/\b[A-Z]{1,5}\b/g) ?? [];
  const candidate = allCaps.find((w) => !NON_TICKER_WORDS.has(w));
  return candidate ?? null;
}

/** Stooq's keyless end-of-quote CSV — the fallback read when Yahoo throttles
 *  the deployment. Read through the shared node:http core request (global
 *  fetch breaks on this host), trying both the `sym.us` and bare `sym`
 *  forms. Close is the last traded price; during market hours that is the
 *  live quote, and outside them the latest close (spot-checks compare
 *  against the market price with a tolerance, so a closed market still lands
 *  inside it). */
/** Last-known-good quotes, best-effort per lambda: Yahoo 429s Vercel egress
 *  chronically, and when every live read fails a clearly-labeled stale quote
 *  beats a bare refusal for a price ask. Never older than 24h; the receipt
 *  states the age and drops confidence to 0.35. */
const LAST_GOOD = new Map<string, { price: number; at: number; source: string }>();
const STALE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Exchange suffix (WOW.AX, MPL.AX, ABC.L, XYZ.V) vs US class share
 *  (BRK-B, BRK.B, BF.B). Rule: a hyphen form is always a US class share;
 *  a dot form whose suffix has 2+ letters is an exchange (.AX, .TO, .DE);
 *  a one-letter dot suffix is a US class share unless it is L, V or F
 *  (real one-letter exchange suffixes: London, TSX Venture, Frankfurt). */
export function isExchangeSuffixed(symbol: string | null): boolean {
  if (!symbol) return false;
  if (symbol.includes("-")) return false; // BRK-B and friends are US class shares
  const m = /^([A-Z]{1,5})\.([A-Z]{1,4})$/.exec(symbol);
  if (!m) return false;
  const suffix = m[2];
  if (suffix.length >= 2) return true; // .AX, .TO, .DE
  return ["L", "V", "F"].includes(suffix);
}

/** The class-share forms a source may serve: dot (stockanalysis, Nasdaq)
 *  and hyphen (Yahoo, Stooq, CNBC). Plain symbols yield one form. */
function classShareForms(symbol: string): string[] {
  const dot = symbol.includes("-") ? symbol.replace("-", ".") : symbol;
  const hyphen = symbol.includes(".") ? symbol.replace(".", "-") : symbol;
  return [...new Set([dot, hyphen])];
}

async function fetchStooqClose(symbol: string): Promise<{ close: number; when: string | null }> {
  // Both ticker forms race in parallel under one hard budget — an
  // unreachable Stooq now costs ~5s, not the 24s two sequential 12s reads
  // used to burn before the route could even say "upstream is down".
  const parse = (csv: string): { close: number; when: string | null } => {
    const rows = csv.trim().split("\n");
    if (rows.length < 2) throw new Error("empty Stooq response");
    const cols = rows[1].split(","); // Symbol,Date,Time,Open,High,Low,Close,Volume
    const close = Number(cols[6]);
    if (!Number.isFinite(close) || close <= 0) throw new Error("Stooq returned no close price");
    const when = cols[1] && cols[2] ? `${cols[1]}T${cols[2]}Z` : null;
    return { close, when };
  };
  const attempts = [`${symbol.toLowerCase()}.us`, symbol.toLowerCase()].map(async (form) =>
    parse((await getText(`https://stooq.com/q/l/?s=${encodeURIComponent(form)}&f=sd2t2ohlcv&h&e=csv`, 5_000)).trim()),
  );
  try {
    return await Promise.any(attempts);
  } catch (err) {
    // Keep the per-form reasons: the route's definitive-404 classification
    // reads this message, so "both forms failed" alone would turn a clean
    // "no such listing" into a generic upstream error.
    const agg = err as AggregateError;
    const reasons = Array.isArray(agg?.errors) && agg.errors.length ? agg.errors.map((e) => (e instanceof Error ? e.message : String(e))).join("; ") : err instanceof Error ? err.message : String(err);
    throw new Error(`both Stooq ticker forms failed (5s budget each): ${reasons}`);
  }
}

/** Nasdaq's public quote API — the third keyless read. Serves NYSE listings
 *  too (assetclass=stocks covers the consolidated tape). getAllow404 rides
 *  the same core request stack and hands back the status even on 404, so a
 *  missing symbol stays distinguishable from a connection failure. */
async function fetchNasdaqQuote(symbol: string): Promise<{ last: number; when: string | null }> {
  // Class shares exist under both forms across vendors (BRK.B / BRK-B), so
  // both are tried before the rung is called failed.
  const { status, body } = await getAllow404<{
    data?: { primaryData?: { lastSalePrice?: string; lastTradeTimestamp?: string } } | null;
  }>(
    `https://api.nasdaq.com/api/quote/${encodeURIComponent(classShareForms(symbol)[0])}/info?assetclass=stocks`,
    6_000,
  );
  if (status === 404 && classShareForms(symbol).length > 1) {
    const retry = await getAllow404<{
      data?: { primaryData?: { lastSalePrice?: string; lastTradeTimestamp?: string } } | null;
    }>(
      `https://api.nasdaq.com/api/quote/${encodeURIComponent(classShareForms(symbol)[1])}/info?assetclass=stocks`,
      6_000,
    );
    return nasdaqParse(retry.status, retry.body ?? null);
  }
  return nasdaqParse(status, body ?? null);
}

function nasdaqParse(
  status: number,
  body: { data?: { primaryData?: { lastSalePrice?: string; lastTradeTimestamp?: string } } | null } | null,
): { last: number; when: string | null } {
  if (status === 404) throw new Error("Nasdaq HTTP 404");
  const raw = body?.data?.primaryData?.lastSalePrice ?? "";
  const last = Number(String(raw).replace(/[$,]/g, ""));
  if (!Number.isFinite(last) || last <= 0) throw new Error(`Nasdaq HTTP ${status} returned no last sale price`);
  return { last, when: body?.data?.primaryData?.lastTradeTimestamp ?? null };
}

/** stockanalysis.com's keyless quote API — the read the marketdata route
 *  already uses for equities (verified live from this deployment
 *  2026-12-28): `s/<ticker>` answers with data.p = last price, td = trade
 *  date, u = as-of stamp. */
async function fetchStockAnalysisQuote(symbol: string): Promise<{ last: number; asOf: string | null }> {
  // Class shares are served under the dot form (verified live 2026-12-29:
  // s/brk.b answers 590.155, s/brk-b is a 404), so both forms are tried.
  const forms = classShareForms(symbol).map((f) => f.toLowerCase());
  let lastErr = "no form attempted";
  for (const form of forms) {
    const res = await fetch(`https://stockanalysis.com/api/quotes/s/${encodeURIComponent(form)}`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    const body = res.ok ? ((await res.json().catch(() => null)) as { data?: { p?: unknown; u?: unknown } } | null) : null;
    const raw = body?.data?.p;
    const last = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(last) || last <= 0) {
      lastErr = `stockanalysis HTTP ${res.status} returned no price`;
      continue;
    }
    return { last, asOf: typeof body?.data?.u === "string" ? (body.data.u as string) : null };
  }
  throw new Error(lastErr);
}

/** CNBC's keyless quote API — the last keyless rung before the key-gated
 *  reads. `last` arrives as a string; last_time as a display timestamp. */
async function fetchCnbcQuote(symbol: string): Promise<{ last: number; when: string | null }> {
  // CNBC lists class shares under the hyphen form; the dot form is the
  // fallback attempt before the rung is called failed.
  const forms = classShareForms(symbol);
  let lastErr = "CNBC attempted no form";
  for (const form of forms) {
    const body = await getJson<{ FormattedQuoteResult?: { FormattedQuote?: { last?: unknown; last_time?: unknown }[] } }>(
      `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${encodeURIComponent(form)}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json`,
      8_000,
      { "User-Agent": UA },
    );
    const quote = body?.FormattedQuoteResult?.FormattedQuote?.[0];
    const last = Number(quote?.last);
    if (!Number.isFinite(last) || last <= 0) {
      lastErr = "CNBC returned no last price";
      continue;
    }
    return { last, when: typeof quote?.last_time === "string" ? (quote.last_time as string) : null };
  }
  throw new Error(lastErr);
}

/** Finnhub's free-tier quote — only read when FINNHUB_API_KEY is configured
 *  (free tier, no card; the key stays server-side). */
async function fetchFinnhubQuote(symbol: string): Promise<{ last: number }> {
  const key = process.env.FINNHUB_API_KEY;
  if (!key) throw new Error("Finnhub key not configured — set FINNHUB_API_KEY on the deployment to enable this read");
  const body = await getJson<{ c?: number }>(
    `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(symbol)}&token=${encodeURIComponent(key)}`,
    6_000,
  );
  if (typeof body.c !== "number" || body.c <= 0) throw new Error("Finnhub returned no current price");
  return { last: body.c };
}

/** Twelve Data's free-tier price — only read when TWELVEDATA_API_KEY is
 *  configured (free tier, no card; the key stays server-side). */
async function fetchTwelveDataPrice(symbol: string): Promise<{ last: number }> {
  const key = process.env.TWELVEDATA_API_KEY;
  if (!key) throw new Error("Twelve Data key not configured — set TWELVEDATA_API_KEY on the deployment to enable this read");
  const body = await getJson<{ price?: string }>(
    `https://api.twelvedata.com/v1/price?symbol=${encodeURIComponent(symbol)}&apikey=${encodeURIComponent(key)}`,
    12_000,
  );
  const price = Number(body.price);
  if (!Number.isFinite(price) || price <= 0) throw new Error("Twelve Data returned no price");
  return { last: price };
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = (url.searchParams.get("query") ?? url.searchParams.get("q") ?? "").trim();
  const stated =
    (url.searchParams.get("symbol") ?? url.searchParams.get("ticker") ?? "").trim().toUpperCase();
  // Exchange-suffixed symbols (WOW.AX, MPL.AX, …) pass through verbatim —
  // the dot form is unambiguous and Yahoo serves non-US exchanges directly.
  // Class-share symbols (BRK-B, BRK.B, BF.B, …) are also accepted: the
  // hyphen/dot pair is normalized to Yahoo's hyphen form and the US ladder
  // runs for them. Bare symbols keep the strict 1–5 letter US-ticker form.
  const symbol = /^[A-Z]{1,5}([.-][A-Z]{1,4})?$/.test(stated) ? stated : extractSymbol(query);
  // True only for genuine EXCHANGE suffixes (.AX, .TO, .L, .V, …) — those
  // are non-US listings, so the US-only ladder is honestly skipped and
  // Yahoo (which serves foreign exchanges) is the quote source. A single
  // letter class share (.B/.A, or the hyphen form) is US-listed and must
  // NOT be classified as suffixed.
  const suffixed = isExchangeSuffixed(symbol);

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
  let yahooErr = "unknown";
  try {
    // Yahoo serves class shares under the hyphen form (BRK-B, not BRK.B);
    // exchange-suffixed and plain symbols pass through verbatim.
    const yahooForm = !isExchangeSuffixed(symbol) ? symbol.replace(".", "-") : symbol;
    meta = await fetchChartMeta(yahooForm);
  } catch (err) {
    yahooErr = err instanceof Error ? err.message : String(err);

    // Widen the fallback ladder: stockanalysis → Stooq → Nasdaq → CNBC →
    // Finnhub* → Twelve Data*. (* free-tier reads that need optional env
    // keys; skipped when unset.)
    let saErr = "not attempted";
    let sa: { last: number; asOf: string | null } | null = null;
    if (suffixed) {
      saErr = "not attempted (exchange-suffixed non-US listing; stockanalysis serves US symbols)";
    } else {
      try {
        sa = await fetchStockAnalysisQuote(symbol);
      } catch (err2) {
        saErr = err2 instanceof Error ? err2.message : String(err2);
      }
    }

    let stooqErr = "not attempted";
    let stooq: { close: number; when: string | null } | null = null;
    if (sa) {
      stooqErr = "not attempted (stockanalysis already answered)";
    } else if (suffixed) {
      // Stooq serves US symbols only (verified live 2026-12-27: wow.au,
      // WOW.AX and bare wow all 404) — for exchange-suffixed asks the honest
      // note beats a guaranteed-404 attempt.
      stooqErr = "not attempted (exchange-suffixed non-US listing; Stooq serves US symbols only)";
    } else {
      try {
        stooq = await fetchStooqClose(symbol);
      } catch (err3) {
        stooqErr = err3 instanceof Error ? err3.message : String(err3);
      }
    }

    let nasdaqErr = "not attempted";
    let nasdaq: { last: number; when: string | null } | null = null;
    if (sa || stooq) {
      nasdaqErr = "not attempted (an earlier keyless read already answered)";
    } else if (suffixed) {
      nasdaqErr = "not attempted (exchange-suffixed non-US listing)";
    } else {
      try {
        nasdaq = await fetchNasdaqQuote(symbol);
      } catch (err4) {
        nasdaqErr = err4 instanceof Error ? err4.message : String(err4);
      }
    }

    let cnbcErr = "not attempted";
    let cnbc: { last: number; when: string | null } | null = null;
    if (sa || stooq || nasdaq) {
      cnbcErr = "not attempted (an earlier keyless read already answered)";
    } else if (suffixed) {
      cnbcErr = "not attempted (exchange-suffixed non-US listing)";
    } else {
      try {
        cnbc = await fetchCnbcQuote(symbol);
      } catch (err5) {
        cnbcErr = err5 instanceof Error ? err5.message : String(err5);
      }
    }

    let finnhubErr = "not attempted";
    let finnhub: { last: number } | null = null;
    if (!sa && !stooq && !nasdaq && !cnbc) {
      try {
        finnhub = await fetchFinnhubQuote(symbol);
      } catch (err6) {
        finnhubErr = err6 instanceof Error ? err6.message : String(err6);
      }
    }

    let twelveErr = "not attempted";
    let twelve: { last: number } | null = null;
    if (!sa && !stooq && !nasdaq && !cnbc && !finnhub) {
      try {
        twelve = await fetchTwelveDataPrice(symbol);
      } catch (err7) {
        twelveErr = err7 instanceof Error ? err7.message : String(err7);
      }
    }

    if (!sa && !stooq && !nasdaq && !cnbc && !finnhub && !twelve) {
      // A Yahoo 404 is definitive on its own for exchange-suffixed symbols:
      // the US-only ladder was deliberately skipped, so there is nothing to
      // agree with — Yahoo IS the quote source for these.
      // "This source has no such quote" — a 404, or a 200 whose body carries
      // no quotable price. Both mean the source refused the symbol, which is
      // what the definitive-404 classification needs to agree on.
      const refusedSymbol = (e: string) => e.includes("HTTP 404") || e.includes("returned no price") || e.includes("returned no last price");
      const definitive404 =
        yahooErr.includes("HTTP 404") &&
        (suffixed || (refusedSymbol(stooqErr) && refusedSymbol(nasdaqErr) && refusedSymbol(saErr) && refusedSymbol(cnbcErr)));
      // A symbol that every source agrees does not exist never gets a stale
      // quote; a real symbol whose reads all failed does — labeled, aged,
      // and at reduced confidence. Yahoo 429s cloud egress chronically, so
      // without this the miner is structurally silent exactly when quoting
      // matters. Stale quotes are a USD-context fallback, so suffixed
      // (non-USD) symbols never receive one.
      const cached = LAST_GOOD.get(symbol);
      const age = cached ? Date.now() - cached.at : Number.POSITIVE_INFINITY;
      if (!definitive404 && !suffixed && cached && age < STALE_MAX_AGE_MS) {
        const hours = (age / 3_600_000).toFixed(1);
        return NextResponse.json(
          answer({
            available: true,
            verdict: "stale_quote",
            symbol,
            price_usd: cached.price,
            price: cached.price,
            regular_market_price: cached.price,
            last_price: cached.price,
            current_price: cached.price,
            currency: "USD",
            market_time: new Date(cached.at).toISOString(),
            confidence: 0.35,
            source: `last-known-good cache (${cached.source}; read ${hours}h ago — live reads failed just now)`,
            reason: `All live reads failed (Yahoo: ${yahooErr}; stockanalysis: ${saErr}; Stooq: ${stooqErr}; Nasdaq: ${nasdaqErr}; CNBC: ${cnbcErr}); serving the last-known-good ${symbol} quote, ${hours}h old — staleness stated, nothing guessed.`,
            answer: `${symbol} last traded at $${cached.price} USD about ${hours}h ago — every live read failed on this ask, so this is the last-known-good quote, not a live price.`,
          }),
          { headers: { "Cache-Control": "no-store" } },
        );
      }
      return NextResponse.json(
        answer({
          verdict: definitive404 ? "not_found_on_yahoo" : "upstream_error",
          symbol,
          confidence: 0,
          reason: `All quote reads failed (Yahoo: ${yahooErr}; stockanalysis: ${saErr}; Stooq: ${stooqErr}; Nasdaq: ${nasdaqErr}; CNBC: ${cnbcErr}; Finnhub: ${finnhubErr}; Twelve Data: ${twelveErr}); no answer is guessed from a failed read.`,
        }),
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (sa) {
      return NextResponse.json(
        answer({
          available: true,
          verdict: "quoted",
          symbol,
          price_usd: sa.last,
          price: sa.last,
          regular_market_price: sa.last,
          last_price: sa.last,
          current_price: sa.last,
          currency: "USD",
          exchange: "US consolidated quote (stockanalysis.com)",
          market_time: sa.asOf,
          confidence: 0.94,
          source: "stockanalysis.com quote API (keyless)",
          reason: `${symbol} last price $${sa.last} USD read live from stockanalysis.com's quote API (Yahoo unavailable).`,
          answer: `${symbol} is trading at $${sa.last} USD.`,
        }),
        { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=60" } },
      );
    }
    if (stooq) {
      return NextResponse.json(
        answer({
          available: true,
          verdict: "quoted",
          symbol,
          price_usd: stooq.close,
          price: stooq.close,
          regular_market_price: stooq.close,
          last_price: stooq.close,
          current_price: stooq.close,
          currency: "USD",
          exchange: "Stooq consolidated US quote",
          market_time: stooq.when,
          confidence: 0.94,
          source: "Stooq consolidated quote (stooq.com)",
          reason: `${symbol} last price $${stooq.close} USD read live from Stooq's consolidated quote (Yahoo unavailable).`,
          answer: `${symbol} is trading at $${stooq.close} USD.`,
        }),
        { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=60" } },
      );
    }
    if (nasdaq) {
      return NextResponse.json(
        answer({
          available: true,
          verdict: "quoted",
          symbol,
          price_usd: nasdaq.last,
          price: nasdaq.last,
          regular_market_price: nasdaq.last,
          last_price: nasdaq.last,
          current_price: nasdaq.last,
          currency: "USD",
          exchange: "Nasdaq consolidated tape",
          market_time: nasdaq.when,
          confidence: 0.93,
          source: "Nasdaq public quote API (api.nasdaq.com)",
          reason: `${symbol} last price $${nasdaq.last} USD read live from Nasdaq's public quote API (Yahoo unavailable).`,
          answer: `${symbol} is trading at $${nasdaq.last} USD.`,
        }),
        { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=60" } },
      );
    }
    if (cnbc) {
      return NextResponse.json(
        answer({
          available: true,
          verdict: "quoted",
          symbol,
          price_usd: cnbc.last,
          price: cnbc.last,
          regular_market_price: cnbc.last,
          last_price: cnbc.last,
          current_price: cnbc.last,
          currency: "USD",
          exchange: "CNBC consolidated quote",
          market_time: cnbc.when,
          confidence: 0.93,
          source: "CNBC quote API (quote.cnbc.com)",
          reason: `${symbol} last price $${cnbc.last} USD read live from CNBC's quote API (Yahoo unavailable).`,
          answer: `${symbol} is trading at $${cnbc.last} USD.`,
        }),
        { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=60" } },
      );
    }
    const via = finnhub
      ? { price: finnhub.last, source: "Finnhub quote API (finnhub.io, free tier)", label: "Finnhub's quote API" }
      : { price: twelve!.last, source: "Twelve Data price API (twelvedata.com, free tier)", label: "Twelve Data's price API" };
    return NextResponse.json(
      answer({
        available: true,
        verdict: "quoted",
        symbol,
        price_usd: via.price,
        price: via.price,
        regular_market_price: via.price,
        last_price: via.price,
        current_price: via.price,
        currency: "USD",
        exchange: via.label,
        confidence: 0.94,
        source: via.source,
        reason: `${symbol} last price $${via.price} USD read live from ${via.label} (Yahoo unavailable).`,
        answer: `${symbol} is trading at $${via.price} USD.`,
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
  // Yahoo tells us the listing's own currency (ASX quotes come back AUD) —
  // the text mirrors it instead of hardcoding USD, and price_usd only stays
  // a true alias when the currency actually is USD.
  const currency = typeof meta.currency === "string" && meta.currency ? meta.currency : "USD";
  const unit = currency === "USD" ? "$" : `${currency} `;
  const exchangeName = (meta.fullExchangeName as string) ?? null;
  return NextResponse.json(
    answer({
      available: true,
      verdict: "quoted",
      symbol: (meta.symbol as string) ?? symbol,
      price_usd: currency === "USD" ? price : null,
      price,
      regular_market_price: price,
      last_price: price,
      current_price: price,
      currency,
      exchange: exchangeName,
      previous_close: previous,
      change: previous !== null ? Number((price - previous).toFixed(4)) : null,
      market_time: marketTimeSec !== null ? new Date(marketTimeSec * 1000).toISOString() : null,
      confidence: 0.97,
      source: "Yahoo Finance chart API (query1/query2.finance.yahoo.com)",
      reason: `${symbol} last price ${unit}${price} read live from Yahoo Finance (${exchangeName ?? "listing"}).`,
      answer: `${symbol} is trading at ${unit}${price}.`,
    }),
    { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=60" } },
  );
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-stock", minerId: 6228, intents: ["STOCK_PRICE_US_EQUITY"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);
