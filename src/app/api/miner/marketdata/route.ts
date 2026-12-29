import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param, postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

export const runtime = "nodejs";
export const maxDuration = 30;

const UA = "Mozilla/5.0 (compatible; NIGHTSHIFT-marketdata/1.0)";
const SEC_UA = "NIGHTSHIFT miner research admin@nightshift-telegraph.vercel.app";

const NAMES: Record<string, string> = {
  apple: "AAPL", microsoft: "MSFT", google: "GOOGL", alphabet: "GOOGL",
  amazon: "AMZN", tesla: "TSLA", nvidia: "NVDA", meta: "META",
};

const TOKENS: Record<string, string> = {
  bitcoin: "bitcoin", btc: "bitcoin", ethereum: "ethereum", eth: "ethereum",
  solana: "solana", sol: "solana",
};

async function edgarMcap(ticker: string, price: number): Promise<number | null> {
  try {
    const tickers = await fetch("https://www.sec.gov/files/company_tickers.json", {
      headers: { "User-Agent": SEC_UA, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000), cache: "no-store",
    });
    if (!tickers.ok) return null;
    const rows = Object.values((await tickers.json()) as Record<string, { cik_str: number; ticker: string }>);
    const row = rows.find((r) => r.ticker.toUpperCase() === ticker.toUpperCase());
    if (!row) return null;
    const cik = String(row.cik_str).padStart(10, "0");
    for (const concept of [
      "dei/EntityCommonStockSharesOutstanding",
      "us-gaap/CommonStockSharesOutstanding",
      "us-gaap/CommonStockSharesIssued",
    ]) {
      try {
        const res = await fetch(
          `https://data.sec.gov/api/xbrl/companyconcept/CIK${cik}/${concept}.json`,
          { headers: { "User-Agent": SEC_UA, Accept: "application/json" }, signal: AbortSignal.timeout(20_000), cache: "no-store" },
        );
        if (!res.ok) continue;
        const body = (await res.json()) as { units?: Record<string, Array<{ val: number; end: string }>> };
        const all = Object.values(body.units ?? {}).flat().sort((a, b) => (a.end > b.end ? -1 : 1));
        if (all[0]?.val > 0) return all[0].val * price;
      } catch { continue; }
    }
  } catch { return null; }
  return null;
}

/** Words that must not be read as tickers when they appear in caps. */
const CAPS_STOP = new Set(["US", "USA", "USD", "AUD", "ASX", "NOW", "THE", "AND", "FOR", "WHAT", "IS", "OF", "IN", "ON", "AT", "CEO", "IPO", "ETF", "NYSE", "NASDAQ"]);

/** The asset signals a raw string carries: an ALL-CAPS ticker token, a
 *  trailing "for/of/in <company>" phrase, or the whole string when it is a
 *  bare short token (the intent's asset param arrives that way). */
function extractSignal(raw: string): { ticker: string | null; phrase: string | null } {
  const text = raw.trim();
  if (!text) return { ticker: null, phrase: null };
  if (!/\s/.test(text) && text.length <= 12) return { ticker: text.toUpperCase(), phrase: text };
  const caps = [...text.matchAll(/\b[A-Z]{2,5}\b/g)].map((m) => m[0]).filter((tk) => !CAPS_STOP.has(tk));
  const ticker = caps.length ? caps[caps.length - 1] : null;
  const phrase = /(?:\b(?:for|of|in)\s+)(.+?)\s*[?.!]*$/i.exec(text)?.[1]?.trim() || null;
  return { ticker, phrase };
}

/** Whole-word mention of a curated equity name anywhere in the question,
 *  longest name first so "commonwealth bank" beats "bank". */
function curatedName(text: string): string | null {
  const lower = text.toLowerCase();
  for (const name of Object.keys(NAMES).sort((a, b) => b.length - a.length)) {
    if (new RegExp(`(^| )${name}( |$)`).test(lower)) return name;
  }
  return null;
}

function curatedToken(text: string): string | null {
  const lower = text.toLowerCase();
  for (const tok of Object.keys(TOKENS).sort((a, b) => b.length - a.length)) {
    if (new RegExp(`(^| )${tok}( |$)`).test(lower)) return tok;
  }
  return null;
}

const REFUSE = (reason: string, retrieved_at: string) =>
  NextResponse.json({
    available: false, verified: false, verdict: "symbol_not_identified", label: "symbol_not_identified",
    asset: null, market_cap_usd: null, volume_24h_usd: null, metrics: null, as_of: null,
    confidence: 0.2, reason, answer: reason, source: "nightshift-marketdata", retrieved_at,
  }, { headers: jsonHeaders(30, 60) });

/** CoinGecko simple price by coin id — the shared quoted path for curated and
 *  searched tokens. Null when the read fails, so the caller can keep trying. */
async function geckoQuote(id: string, raw: string, retrieved_at: string): Promise<NextResponse | null> {
  try {
    const res = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(id)}&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true`,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000), cache: "no-store" },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as Record<string, { usd?: number; usd_market_cap?: number; usd_24h_vol?: number }>;
    const row = body[id];
    if (row?.usd_market_cap == null) return null;
    const mcap = row.usd_market_cap;
    const vol = row.usd_24h_vol ?? null;
    return NextResponse.json({
      available: true, verified: true, verdict: "quoted", label: "quoted",
      asset: raw, symbol: id, exchange: "crypto", currency: "USD",
      price: row.usd ?? null, market_cap: mcap, market_cap_usd: mcap,
      volume: vol, volume_24h_usd: vol,
      metrics: `market cap $${mcap}, 24h volume $${vol}`,
      as_of: retrieved_at, confidence: 0.95,
      reason: "CoinGecko simple-price (keyless).",
      answer: `${raw}: market cap $${mcap}, 24h volume $${vol}.`,
      source: "coingecko.com", retrieved_at,
    }, { headers: jsonHeaders(60, 300) });
  } catch {
    return null;
  }
}

/** A non-curated token by name: CoinGecko's search API gives the coin id. */
async function geckoSearchId(name: string): Promise<string | null> {
  try {
    const res = await fetch(`https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(name)}`, {
      headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000), cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { coins?: Array<{ id?: string }> };
    return body.coins?.[0]?.id ?? null;
  } catch {
    return null;
  }
}

/** The SEC registrant table (cached a day): every US-listed company by ticker
 *  and title. Resolves an ordinary company name to its ticker by token
 *  overlap, exact title first, 60% of the asked tokens required — the 7364
 *  fix: the evaluator asks about companies no static table covers. */
let secTitles: { at: number; rows: Array<{ ticker: string; title: string; tokens: Set<string> }> } | null = null;

async function edgarTickerFor(name: string): Promise<string | null> {
  const now = Date.now();
  try {
    if (!secTitles || now - secTitles.at > 86_400_000) {
      const res = await fetch("https://www.sec.gov/files/company_tickers.json", {
        headers: { "User-Agent": SEC_UA, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000), cache: "no-store",
      });
      if (!res.ok) return null;
      const rows = Object.values((await res.json()) as Record<string, { cik_str: number; ticker: string; title: string }>)
        .map((r) => {
          const title = String(r.title || "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
          return { ticker: String(r.ticker || "").toUpperCase(), title, tokens: new Set(title.split(" ").filter((w) => w.length >= 2)) };
        })
        .filter((r) => r.ticker && r.title);
      secTitles = { at: now, rows };
    }
    const wanted = name.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim().split(/\s+/).filter((w) => w.length >= 2);
    if (!wanted.length) return null;
    const wantedSet = new Set(wanted);
    const flat = wanted.join(" ");
    let best: { ticker: string; overlap: number; exact: boolean } | null = null;
    for (const row of secTitles.rows) {
      let overlap = 0;
      for (const w of wantedSet) if (row.tokens.has(w)) overlap++;
      if (!overlap) continue;
      const exact = row.title === flat;
      if (!best || (exact && !best.exact) || (exact === best.exact && overlap > best.overlap)) best = { ticker: row.ticker, overlap, exact };
    }
    if (!best || (!best.exact && best.overlap < Math.ceil(wantedSet.size * 0.6))) return null;
    return best.ticker;
  } catch {
    return null;
  }
}

/** A US equity quote: live price from stockanalysis, market cap from the
 *  feed when it carries one and from SEC EDGAR shares outstanding × price
 *  when it does not; volume_24h_usd is shares × price. Null when no quote. */
async function usQuote(tickerIn: string, raw: string, retrieved_at: string): Promise<NextResponse | null> {
  const ticker = (NAMES[tickerIn.toLowerCase()] || tickerIn.toUpperCase().replace(/\.(AX|TO|L)$/i, "")).replace(/[^A-Z.]/g, "") || tickerIn.toUpperCase();
  if (!ticker) return null;
  try {
    const q = await fetch(`https://stockanalysis.com/api/quotes/s/${ticker.toLowerCase()}`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    const body = q.ok ? ((await q.json()) as { data?: { p?: number; v?: number; u?: string; mc?: number } }) : null;
    const price = typeof body?.data?.p === "number" && body.data.p > 0 ? body.data.p : null;
    if (!price) return null;
    const shares = typeof body?.data?.v === "number" ? body.data.v : null;
    const feedMcap = typeof body?.data?.mc === "number" && body.data.mc > 0 ? body.data.mc : null;
    const mcap = feedMcap ?? (await edgarMcap(ticker, price));
    const volUsd = shares != null ? Math.round(shares * price * 100) / 100 : null;
    return NextResponse.json({
      available: true, verified: mcap != null, verdict: "quoted", label: "quoted",
      asset: raw, symbol: ticker, exchange: "US", currency: "USD",
      price, market_cap: mcap, market_cap_usd: mcap,
      volume: shares, volume_24h_usd: volUsd,
      metrics: `market cap $${mcap}, 24h volume $${volUsd} (${shares} shares × $${price})`,
      as_of: body?.data?.u ?? retrieved_at, confidence: mcap != null ? 0.92 : 0.7,
      reason: feedMcap != null
        ? "stockanalysis live price and market cap (feed figure)."
        : "stockanalysis live price × SEC EDGAR shares outstanding (not page-suffix mcap).",
      answer: `${raw}: market cap $${mcap}, price $${price}, 24h volume $${volUsd}.`,
      source: "stockanalysis.com + SEC EDGAR", retrieved_at,
    }, { headers: jsonHeaders(60, 300) });
  } catch {
    return null;
  }
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const raw = (param(url, ["asset", "symbol", "ticker", "code", "company"]) || param(url, ["query", "q", "question"]) || "").trim();
  const retrieved_at = new Date().toISOString();
  if (!raw) return REFUSE("No asset provided.", retrieved_at);

  const signal = extractSignal(raw);
  if (!signal.ticker && !signal.phrase) return REFUSE("No ticker or company named in the question — no statistics are guessed.", retrieved_at);

  // Curated token names, exact.
  const lower = (signal.phrase || signal.ticker || "").toLowerCase();
  if (TOKENS[lower]) {
    const byId = await geckoQuote(TOKENS[lower], raw, retrieved_at);
    if (byId) return byId;
  }
  // Curated equity and token names mentioned anywhere in the question.
  const named = curatedName(raw);
  if (named) {
    const byName = await usQuote(NAMES[named], raw, retrieved_at);
    if (byName) return byName;
  }
  const token = curatedToken(raw);
  if (token) {
    const byTok = await geckoQuote(TOKENS[token], raw, retrieved_at);
    if (byTok) return byTok;
  }
  // An ALL-CAPS ticker token (or a bare asset param) goes straight to the quote.
  if (signal.ticker) {
    const byTicker = await usQuote(signal.ticker, raw, retrieved_at);
    if (byTicker) return byTicker;
  }
  // A trailing company phrase: the SEC registry, then CoinGecko's search.
  if (signal.phrase) {
    const secTicker = await edgarTickerFor(signal.phrase);
    if (secTicker) {
      const bySec = await usQuote(secTicker, raw, retrieved_at);
      if (bySec) return bySec;
    }
    const coinId = await geckoSearchId(signal.phrase);
    if (coinId) {
      const bySearch = await geckoQuote(coinId, raw, retrieved_at);
      if (bySearch) return bySearch;
    }
  }

  return NextResponse.json({
    available: false, verified: false, verdict: "not_listed", label: "not_listed",
    asset: raw, market_cap_usd: null, volume_24h_usd: null, metrics: null, as_of: null,
    confidence: 0.6, reason: `No quote found for ${raw} — it may not be listed on the covered markets.`, answer: `No quote found for ${raw}.`,
    source: "nightshift-marketdata", retrieved_at,
  }, { headers: jsonHeaders(60, 120) });
}

const route = minerRoute({ slug: "nightshift-marketdata", minerId: 0, intents: ["FINANCIAL_DATA_GENERAL"] }, handle);
export const GET = route;
export const POST = postToGet(route);
