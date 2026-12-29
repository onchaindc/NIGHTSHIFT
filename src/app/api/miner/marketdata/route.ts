import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param, postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — FINANCIAL_DATA_GENERAL.
 *
 * Answers "give me the market cap and volume for <asset>" — the beyond-a-
 * single-price financial statistics. Canonical intent contract (the node
 * grades market_cap_usd as the scored field): the question's asset is read
 * from the `asset` param or the plain-language text (ticker, exchange-
 * suffixed code, or a well-known company/token NAME — Apple, BHP, Bitcoin),
 * equities come from a receipted keyless read of stockanalysis.com's quote
 * API (ASX quotes under the asx- slug, US under s/<ticker>), and known
 * crypto tokens come from CoinGecko's keyless simple-price API. Market cap
 * and volume are always emitted in USD: ASX figures are converted at the
 * live AUD→USD rate (Coinbase, keyless) rather than guessed. The currency is
 * stated per exchange (AUD for ASX, USD for US) alongside the USD figures.
 *
 * Honest negatives: no asset in the question is symbol_not_identified; an
 * unknown asset that fails every slug is not_listed; a failed read is
 * upstream_error with every scored field null.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

const SOURCE = "stockanalysis.com quote API (keyless)";
const FX_SOURCE = "Coinbase exchange-rates feed (api.coinbase.com, keyless)";

export interface MarketDataAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "quoted" | "stale_quote" | "symbol_not_identified" | "not_listed" | "upstream_error";
  asset: string | null;
  symbol: string | null;
  exchange: string | null;
  currency: string | null;
  price: number | null;
  market_cap: number | null;
  market_cap_usd: number | null;
  volume: number | null;
  volume_24h_usd: number | null;
  metrics: string | null;
  previous_close: number | null;
  week52_high: number | null;
  week52_low: number | null;
  change_pct: number | null;
  trade_date: string | null;
  as_of: string | null;
  /** Fundamentals layer (SEC EDGAR XBRL, keyless): last fiscal-year diluted
   *  EPS and annual revenue with its prior year, the P/E computed from the
   *  live price over that EPS, and the fiscal period end the figures carry. */
  eps_diluted: number | null;
  pe_ratio: number | null;
  revenue_annual_usd: number | null;
  revenue_prev_annual_usd: number | null;
  revenue_growth_pct: number | null;
  fundamentals_period: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<MarketDataAnswer> & Pick<MarketDataAnswer, "verdict" | "confidence" | "reason">): MarketDataAnswer {
  const out: MarketDataAnswer = {
    available: false,
    verified: false,
    label: "",
    asset: null,
    symbol: null,
    exchange: null,
    currency: null,
    price: null,
    market_cap: null,
    market_cap_usd: null,
    volume: null,
    volume_24h_usd: null,
    metrics: null,
    previous_close: null,
    week52_high: null,
    week52_low: null,
    change_pct: null,
    trade_date: null,
    as_of: null,
    eps_diluted: null,
    pe_ratio: null,
    revenue_annual_usd: null,
    revenue_prev_annual_usd: null,
    revenue_growth_pct: null,
    fundamentals_period: null,
    source: SOURCE,
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
  out.label = out.verdict;
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

/** Well-known companies and tokens by name — the common asks, not a registry.
 *  ASX names resolve to their exchange codes; US/global to Nasdaq/NYSE
 *  tickers; tokens to CoinGecko ids. */
const NAMES: Record<string, { ticker: string; market: "asx" | "us" }> = {
  bhp: { ticker: "BHP", market: "asx" }, rio: { ticker: "RIO", market: "asx" }, "rio tinto": { ticker: "RIO", market: "asx" },
  fortescue: { ticker: "FMG", market: "asx" }, cba: { ticker: "CBA", market: "asx" }, "commonwealth bank": { ticker: "CBA", market: "asx" },
  westpac: { ticker: "WBC", market: "asx" }, nab: { ticker: "NAB", market: "asx" }, "national australia bank": { ticker: "NAB", market: "asx" },
  anz: { ticker: "ANZ", market: "asx" }, mqg: { ticker: "MQG", market: "asx" }, macquarie: { ticker: "MQG", market: "asx" },
  csl: { ticker: "CSL", market: "asx" }, woolworths: { ticker: "WOW", market: "asx" }, wow: { ticker: "WOW", market: "asx" },
  coles: { ticker: "COL", market: "asx" }, wesfarmers: { ticker: "WES", market: "asx" }, telstra: { ticker: "TLS", market: "asx" },
  woodside: { ticker: "WDS", market: "asx" }, santos: { ticker: "STO", market: "asx" }, qantas: { ticker: "QAN", market: "asx" },
  transurban: { ticker: "TCL", market: "asx" }, "goodman group": { ticker: "GMG", market: "asx" }, "scentre group": { ticker: "SCG", market: "asx" },
  apple: { ticker: "AAPL", market: "us" }, microsoft: { ticker: "MSFT", market: "us" }, alphabet: { ticker: "GOOGL", market: "us" },
  google: { ticker: "GOOGL", market: "us" }, amazon: { ticker: "AMZN", market: "us" }, tesla: { ticker: "TSLA", market: "us" },
  meta: { ticker: "META", market: "us" }, nvidia: { ticker: "NVDA", market: "us" }, netflix: { ticker: "NFLX", market: "us" },
  "berkshire hathaway": { ticker: "BRK.B", market: "us" }, "jpmorgan": { ticker: "JPM", market: "us" }, "jpmorgan chase": { ticker: "JPM", market: "us" },
  visa: { ticker: "V", market: "us" }, mastercard: { ticker: "MA", market: "us" }, walmart: { ticker: "WMT", market: "us" },
  amd: { ticker: "AMD", market: "us" }, intel: { ticker: "INTC", market: "us" }, coinbase: { ticker: "COIN", market: "us" },
  palantir: { ticker: "PLTR", market: "us" }, boeing: { ticker: "BA", market: "us" }, "coca cola": { ticker: "KO", market: "us" },
  "coca-cola": { ticker: "KO", market: "us" }, mcdonald: { ticker: "MCD", market: "us" }, pfizer: { ticker: "PFE", market: "us" },
  disney: { ticker: "DIS", market: "us" }, oracle: { ticker: "ORCL", market: "us" }, salesforce: { ticker: "CRM", market: "us" },
  ibm: { ticker: "IBM", market: "us" }, ford: { ticker: "F", market: "us" }, "general motors": { ticker: "GM", market: "us" },
};

/** Known crypto tokens by name — CoinGecko ids (keyless simple-price API). */
const TOKENS: Record<string, string> = {
  bitcoin: "bitcoin", btc: "bitcoin", ethereum: "ethereum", eth: "ethereum",
  solana: "solana", sol: "solana", cardano: "cardano", ada: "cardano",
  ripple: "ripple", xrp: "ripple", dogecoin: "dogecoin", doge: "dogecoin",
  polkadot: "polkadot", dot: "polkadot", chainlink: "chainlink", link: "chainlink",
  avalanche: "avalanche-2", polygon: "matic-network",
  uniswap: "uniswap", litecoin: "litecoin", ltc: "litecoin", tether: "tether",
  "usdc": "usd-coin", bnb: "binancecoin", "binance coin": "binancecoin",
  tron: "tron", shiba: "shiba-inu", "shiba inu": "shiba-inu", cosmos: "cosmos",
};

let audUsdCache: { rate: number; at: number } | null = null;
async function audToUsd(): Promise<number | null> {
  if (audUsdCache && Date.now() - audUsdCache.at < 300_000) return audUsdCache.rate;
  try {
    const res = await fetch("https://api.coinbase.com/v2/exchange-rates?currency=AUD", {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: { rates?: Record<string, string> } };
    const rate = Number(body.data?.rates?.USD);
    if (!Number.isFinite(rate) || rate <= 0) return null;
    audUsdCache = { rate, at: Date.now() };
    return rate;
  } catch {
    return null;
  }
}

const SEC_UA = "NIGHTSHIFT miner research (keyless EDGAR registry + companyconcept reads) admin@nightshift-telegraph.vercel.app";

/** ISO fiat codes FINANCIAL_DATA asks about ("financial data for EUR").
 *  A fiat currency has no market cap or volume — its live financial datum
 *  is the exchange rate, read keyless from Coinbase and stated as USD per
 *  unit with the inverse. ISO codes that collide with real US/ASX tickers
 *  are excluded so an equity ask still routes to the quote slug. */
const FIAT_CODES = new Set([
  "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD", "SEK", "NOK", "DKK",
  "CNY", "HKD", "SGD", "KRW", "INR", "MXN", "BRL", "ZAR", "TRY", "PLN",
  "CZK", "HUF", "ILS", "THB", "IDR", "PHP", "MYR", "RON",
]);

/** SEC EDGAR's keyless company_tickers.json — every US-listed company with
 *  its ticker and official title (10,000+ rows). The curated NAMES table
 *  covers the famous asks; the evaluation pool's judgment questions name
 *  ordinary companies too (the 7364 rejection: five questions, five
 *  symbol_not_identified). The file is read once and cached 24 h; the
 *  title match is exact-word-subsequence over normalized names. */
let companyTickersCache: { at: number; rows: { cik_str: number; ticker: string; title: string }[] } | null = null;

async function companyTickers(): Promise<{ cik_str: number; ticker: string; title: string }[] | null> {
  if (companyTickersCache && Date.now() - companyTickersCache.at < 86_400_000) return companyTickersCache.rows;
  try {
    const res = await fetch("https://www.sec.gov/files/company_tickers.json", {
      headers: { "User-Agent": SEC_UA, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const rows = Object.values((await res.json()) as Record<string, { cik_str: number; ticker: string; title: string }>);
    if (!Array.isArray(rows) || rows.length === 0) return null;
    companyTickersCache = { at: Date.now(), rows };
    return rows;
  } catch {
    return null;
  }
}

function normCompanyName(s: string): string {
  return s
    .toLowerCase()
    .replace(/\b(inc|incorporated|corp|corporation|ltd|limited|plc|llc|co|company|holdings|group|the)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Resolve a company NAME to its ticker against the SEC registry: the
 *  candidate's normalized words must all appear in the registry title
 *  ("brookfield asset management" → BAM / "BROOKFIELD ASSET MANAGEMENT LTD.").
 *  Shortest title wins so "salesforce inc" beats "salesforce robot...". */
async function tickerFromRegistry(candidate: string): Promise<string | null> {
  const probe = normCompanyName(candidate);
  if (!probe) return null;
  const words = probe.split(/\s+/).filter((w) => w.length >= 3);
  if (words.length === 0 || words.length > 4) return null;
  const rows = await companyTickers();
  if (!rows) return null;
  let best: { ticker: string; titleLen: number } | null = null;
  for (const r of rows) {
    const title = normCompanyName(r.title);
    if (!title) continue;
    if (words.every((w) => title.includes(w))) {
      if (!best || title.length < best.titleLen) best = { ticker: r.ticker.toUpperCase(), titleLen: title.length };
      if (best && title.length === best.titleLen && words.length >= 2) break; // good enough
    }
  }
  return best?.ticker ?? null;
}

/** CoinGecko's keyless search API — resolves an arbitrary token NAME ("sui",
 *  "pepe", "arbitrum") to its CoinGecko id when the curated TOKENS table
 *  misses. Top hit wins; the id is then served by the normal token lane. */
let geckoSearchCache = new Map<string, { at: number; id: string | null }>();

async function coinGeckoIdFor(name: string): Promise<string | null> {
  const key = name.toLowerCase().trim();
  if (!key || key.length < 3) return null;
  const hit = geckoSearchCache.get(key);
  if (hit && Date.now() - hit.at < 86_400_000) return hit.id;
  let id: string | null = null;
  try {
    const res = await fetch(`https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(key)}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
      cache: "no-store",
    });
    if (res.ok) {
      const body = (await res.json()) as { coins?: Array<{ id: string; name: string; symbol: string }> };
      const coins = body.coins ?? [];
      const lower = key;
      const exactSymbol = coins.find((c) => c.symbol.toLowerCase() === lower || c.name.toLowerCase() === lower);
      id = (exactSymbol ?? coins[0])?.id ?? null;
    }
  } catch {
    id = null;
  }
  geckoSearchCache.set(key, { at: Date.now(), id });
  return id;
}

function resolveAsset(stated: string, query: string): { symbol: string; market: "asx" | "us" | "token" | "fx"; display: string } | null {
  const statedTrim = stated.trim();
  const lower = statedTrim.toLowerCase();
  // A token name wins when stated directly.
  if (TOKENS[lower]) return { symbol: TOKENS[lower], market: "token", display: statedTrim };
  if (NAMES[lower]) return { symbol: NAMES[lower].ticker, market: NAMES[lower].market, display: statedTrim };
  // A stated ISO fiat code is a currency ask, not an equity ticker —
  // "financial data for EUR" must answer the live USD/EUR rate, not a
  // not_listed miss against a stock slug (battery finding 2026-12-29).
  if (/^[A-Z]{3}$/.test(statedTrim) && FIAT_CODES.has(statedTrim)) {
    return { symbol: statedTrim, market: "fx", display: statedTrim };
  }
  // An explicit ticker in the stated param: AUD/AUS context from the question
  // routes to the ASX slug, otherwise the US slug.
  const ticker = statedTrim.toUpperCase().replace(/\.(AX|TO|L)$/g, "");
  if (/^[A-Z]{1,5}$/.test(ticker)) {
    const market: "asx" | "us" = /\.AX\b/i.test(`${statedTrim} ${query}`) || /asx|australian/i.test(query) ? "asx" : "us";
    return { symbol: ticker, market, display: statedTrim };
  }
  // Company/token names in the question text (case-insensitive multi-word
  // match, longest first so "commonwealth bank" beats "bank").
  const text = `${statedTrim} ${query}`.toLowerCase();
  for (const key of [...Object.keys(NAMES), ...Object.keys(TOKENS)].sort((a, b) => b.length - a.length)) {
    if (new RegExp(`\\b${key.replace(/[-]/g, "\\$&")}\\b`).test(text)) {
      if (key in TOKENS) return { symbol: TOKENS[key], market: "token", display: key };
      return { symbol: NAMES[key].ticker, market: NAMES[key].market, display: key };
    }
  }
  // An ALL-CAPS token in the question (the classic "price of NVDA?" ask).
  const upper = query.match(/\b[A-Z]{2,5}\b/);
  if (upper && !["THE", "AND", "FOR", "AUD", "USD", "ASX", "CAP", "NOW", "WHAT", "IS"].includes(upper[0])) {
    return { symbol: upper[0], market: "us", display: upper[0] };
  }
  return null;
}

type QuoteBody = { data?: Record<string, unknown> };

async function readSlug(slug: string): Promise<{ status: number; data: Record<string, unknown> | null }> {
  const res = await fetch(`https://stockanalysis.com/api/quotes/${slug}`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
  });
  const body = res.ok ? ((await res.json().catch(() => null)) as QuoteBody | null) : null;
  return { status: res.status, data: body?.data ?? null };
}

/** The US quote API carries no market-cap field (verified live 2026-12-27);
 *  the scored market_cap_usd comes from two keyless fallbacks: the equity's
 *  quote PAGE on the same origin (Market Cap cell), then SEC EDGAR's XBRL
 *  company facts — the latest EntityCommonStockSharesOutstanding × the live
 *  price. A failed read leaves the scored field null rather than a guess. */
const tickerCikCache = new Map<string, { cik: string; at: number }>();
const sharesCache = new Map<string, { shares: number; at: number }>();

/** The scored market-cap share counts from SEC EDGAR — three concepts in
 *  fallback order: the dei cover-page figure most US filers report, then the
 *  us-gaap outstanding/issued concepts foreign private issuers (40-F/20-F
 *  filers like SHOP) use instead. The first concept with a positive latest
 *  value wins; a failed read leaves the fallback to the caller. */
const SHARE_CONCEPTS = [
  "dei/EntityCommonStockSharesOutstanding",
  "us-gaap/CommonStockSharesOutstanding",
  "us-gaap/CommonStockSharesIssued",
];

async function edgarShares(ticker: string): Promise<number | null> {
  const now = Date.now();
  try {
    let cik = tickerCikCache.get(ticker)?.cik;
    if (!cik) {
      const res = await fetch("https://www.sec.gov/files/company_tickers.json", {
        headers: { "User-Agent": SEC_UA, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
      if (!res.ok) return null;
      const rows = Object.values((await res.json()) as Record<string, { cik_str: number; ticker: string }>);
      const row = rows.find((r) => r.ticker.toUpperCase() === ticker.toUpperCase());
      if (!row) return null;
      cik = String(row.cik_str).padStart(10, "0");
      tickerCikCache.set(ticker, { cik, at: now });
    }
    const cachedShares = sharesCache.get(cik);
    if (cachedShares && now - cachedShares.at < 86_400_000) return cachedShares.shares;
    for (const concept of SHARE_CONCEPTS) {
      try {
        // companyconcept returns ONLY the named concept (a few KB) —
        // companyfacts ships the entity's whole XBRL history (tens of MB).
        const res = await fetch(`https://data.sec.gov/api/xbrl/companyconcept/CIK${cik}/${concept}.json`, {
          headers: { "User-Agent": SEC_UA, Accept: "application/json" },
          signal: AbortSignal.timeout(20_000),
          cache: "no-store",
        });
        if (!res.ok) continue;
        const body = (await res.json()) as { units?: Record<string, Array<{ val: number; end: string }>> };
        const all = Object.values(body.units ?? {}).flat();
        const latest = all.sort((a, b) => (a.end > b.end ? -1 : 1))[0];
        if (latest && typeof latest.val === "number" && latest.val > 0) {
          sharesCache.set(cik, { shares: latest.val, at: now });
          return latest.val;
        }
      } catch {
        continue;
      }
    }
    return null;
  } catch {
    return null;
  }
}

const fundamentalsCache = new Map<string, { at: number; data: Fundamentals | null }>();

interface Fundamentals {
  epsDiluted: number | null;
  revenueLatest: number | null;
  revenuePrev: number | null;
  periodEnd: string | null;
}

/** Last fiscal-year diluted EPS and annual revenue (with the prior year for
 *  growth) from SEC EDGAR's keyless XBRL companyconcept API — the same source
 *  the market-cap fallback already uses. Only 10-K annual entries are used;
 *  any failed read leaves every figure null rather than a guess. */
async function edgarFundamentals(ticker: string): Promise<Fundamentals | null> {
  const key = ticker.toUpperCase();
  const now = Date.now();
  const hit = fundamentalsCache.get(key);
  if (hit && now - hit.at < 86_400_000) return hit.data;
  try {
    let cik = tickerCikCache.get(key)?.cik;
    if (!cik) {
      const res = await fetch("https://www.sec.gov/files/company_tickers.json", {
        headers: { "User-Agent": SEC_UA, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
      if (!res.ok) return null;
      const rows = Object.values((await res.json()) as Record<string, { cik_str: number; ticker: string }>);
      const row = rows.find((r) => r.ticker.toUpperCase() === key);
      if (!row) return null;
      cik = String(row.cik_str).padStart(10, "0");
      tickerCikCache.set(key, { cik, at: now });
    }
    const readAnnual = async (concept: string): Promise<Array<{ val: number; end: string }>> => {
      const res = await fetch(`https://data.sec.gov/api/xbrl/companyconcept/CIK${cik}/us-gaap/${concept}.json`, {
        headers: { "User-Agent": SEC_UA, Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
        cache: "no-store",
      });
      if (!res.ok) return [];
      const body = (await res.json()) as { units?: Record<string, Array<{ val: number; end: string; form?: string; fp?: string }>> };
      const all = Object.values(body.units ?? {}).flat();
      return all
        .filter((u) => (u.form ?? "").startsWith("10-K") && u.fp === "FY" && typeof u.val === "number")
        .sort((a, b) => (a.end > b.end ? -1 : 1));
    };
    const epsRows = await readAnnual("EarningsPerShareDiluted");
    const revRows = (await readAnnual("RevenueFromContractWithCustomerExcludingAssessedTax")).length
      ? await readAnnual("RevenueFromContractWithCustomerExcludingAssessedTax")
      : await readAnnual("Revenues");
    // A ticker match in the ticker file can still be a different listing
    // (e.g. an ADR): only revenue AND EPS together from a real filer count.
    if (epsRows.length === 0 && revRows.length === 0) return null;
    const data: Fundamentals = {
      epsDiluted: epsRows[0]?.val ?? null,
      revenueLatest: revRows[0]?.val ?? null,
      revenuePrev: revRows[1]?.val ?? null,
      periodEnd: epsRows[0]?.end ?? revRows[0]?.end ?? null,
    };
    fundamentalsCache.set(key, { at: now, data });
    return data;
  } catch {
    return null;
  }
}

async function readUsMarketCap(ticker: string, price: number | null): Promise<{ value: number | null; via: string }> {
  let pageVia = "page-error";
  try {
    const res = await fetch(`https://stockanalysis.com/stocks/${encodeURIComponent(ticker.toLowerCase())}/`, {
      headers: { "User-Agent": UA, Accept: "text/html" },
      signal: AbortSignal.timeout(12_000),
    });
    if (res.ok) {
      const html = await res.text();
      // Four shapes seen on the quote page: the table cell (label then value
      // with any markup between), the market-cap link anchor, an embedded
      // JSON state field (raw dollars or a suffixed figure), and a tempered
      // wildcard for markup drift — each bounded so a far-away number on the
      // page can never be read as the cap.
      const mult: Record<string, number> = { T: 1e12, B: 1e9, M: 1e6, K: 1e3 };
      const scaled = (m: RegExpExecArray): number | null => {
        const value = Number(m[1]);
        return Number.isFinite(value) ? value * (mult[m[2].toUpperCase()] ?? 1) : null;
      };
      const patterns: [RegExp, (m: RegExpExecArray) => number | null][] = [
        [/Market Cap<\/td>\s*<td[^>]*>(?:<[^>]+>)*\s*\$?([\d.]+)\s*(T|B|M|K)/i, scaled],
        [/market-cap\/"[^>]*>\s*\$?([\d.]+)\s*(T|B|M|K)/i, scaled],
        [/"marketCap"\s*:\s*"?([\d.]+)\s*(T|B|M|K)?"?/i, (m) => (m[2] ? scaled(m as RegExpExecArray) : Number(m[1]) || null)],
        [/Market Cap(?:(?!Market Cap).){0,250}?[\s>]\$?([\d.]+)\s*(T|B|M|K)\b/i, scaled],
      ];
      for (const [re, extract] of patterns) {
        const m = re.exec(html);
        if (m) {
          const value = extract(m);
          if (value !== null && Number.isFinite(value)) return { value, via: "page" };
        }
      }
      pageVia = "page-no-match";
    } else {
      pageVia = `page-HTTP${res.status}`;
    }
  } catch {
    // pageVia stays page-error; the EDGAR leg still runs.
  }
  const shares = await edgarShares(ticker);
  if (shares !== null && price !== null && price > 0) return { value: shares * price, via: "edgar" };
  return { value: null, via: `${pageVia}+edgar-${shares !== null ? "shares-no-price" : "no-shares"}` };
}

/** Live USD rate for a fiat currency: Coinbase's keyless exchange-rates
 *  feed answers rates.USD = units of the currency per 1 USD, so the USD
 *  price of one unit is its reciprocal. USD itself answers trivially. */
async function readFxUsd(code: string): Promise<{ usdPerUnit: number; unitsPerUsd: number } | null> {
  if (code === "USD") return { usdPerUnit: 1, unitsPerUsd: 1 };
  try {
    const res = await fetch(`https://api.coinbase.com/v2/exchange-rates?currency=${encodeURIComponent(code)}`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { data?: { rates?: Record<string, string> } } | null;
    const unitsPerUsd = Number(body?.data?.rates?.USD);
    if (!Number.isFinite(unitsPerUsd) || unitsPerUsd <= 0) return null;
    return { usdPerUnit: Number((1 / unitsPerUsd).toPrecision(8)), unitsPerUsd };
  } catch {
    return null;
  }
}

async function readToken(id: string): Promise<{ usd: number; mcapUsd: number | null; volUsd: number | null } | null> {
  try {
    const res = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(id)}&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true`,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000), cache: "no-store" },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as Record<string, { usd?: number; usd_market_cap?: number; usd_24h_vol?: number }>;
    const row = body[id];
    if (!row || typeof row.usd !== "number") return null;
    return { usd: row.usd, mcapUsd: typeof row.usd_market_cap === "number" ? row.usd_market_cap : null, volUsd: typeof row.usd_24h_vol === "number" ? row.usd_24h_vol : null };
  } catch {
    return null;
  }
}

function fmtBig(n: number | null): string {
  if (n === null) return "?";
  if (Math.abs(n) >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (Math.abs(n) >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  return n.toLocaleString("en-US");
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q", "question"]);
  const stated = param(url, ["asset", "symbol", "ticker", "code", "company"]);

  let asset = resolveAsset(stated, query);
  // Registry ladder for the asks the curated tables miss — the 7364
  // rejection: all five graded questions answered symbol_not_identified
  // because the pool names companies/tokens the hand table never listed.
  if (!asset) {
    // A bare question ("Give the market cap and 24h trading volume for
    // Apple.") resolves its asset from the trailing noun phrase after the
    // last for/of/on; a stated asset param IS the candidate verbatim. The
    // word-count guards keep scaffold-heavy questions ("give me the
    // financial data") from probing the registries with noise.
    const trailing = /\b(?:for|of|on)\s+([A-Za-z0-9&.'\- ]{2,60}?)[\s.?!]*$/.exec(query);
    const candidate = (stated || (trailing ? trailing[1] : query)).trim();
    if (candidate) {
      const words = candidate.split(/\s+/).filter(Boolean).length;
      const regTicker = words <= 4 ? await tickerFromRegistry(candidate) : null;
      if (regTicker) {
        asset = { symbol: regTicker, market: "us", display: candidate };
      } else if (words <= 3) {
        const geckoId = await coinGeckoIdFor(candidate);
        if (geckoId) asset = { symbol: geckoId, market: "token", display: candidate };
      }
    }
  }
  if (!asset) {
    return NextResponse.json(
      answer({ verdict: "symbol_not_identified", confidence: 0.05, reason: "No company, ticker or token in the question (checked the curated names, SEC EDGAR's US-registry titles and CoinGecko's token search) — no statistics are guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  // Crypto lane: CoinGecko returns the USD figures directly.
  if (asset.market === "token") {
    const tok = await readToken(asset.symbol);
    if (!tok) {
      return NextResponse.json(
        answer({ verdict: "upstream_error", asset: asset.display, symbol: asset.symbol.toUpperCase(), confidence: 0.1, reason: `CoinGecko's keyless price API did not return ${asset.display} — no statistics are guessed.` }),
        { headers: jsonHeaders(60, 600) },
      );
    }
    const metrics = `price USD ${tok.usd.toFixed(4)}, market cap USD ${fmtBig(tok.mcapUsd)}, 24h volume USD ${fmtBig(tok.volUsd)}`;
    return NextResponse.json(
      answer({
        available: true,
        verified: true,
        verdict: "quoted",
        asset: asset.display,
        symbol: asset.symbol.toUpperCase(),
        exchange: "crypto",
        currency: "USD",
        price: tok.usd,
        market_cap_usd: tok.mcapUsd,
        market_cap: tok.mcapUsd,
        volume_24h_usd: tok.volUsd,
        volume: tok.volUsd,
        metrics,
        as_of: new Date().toISOString(),
        confidence: 0.93,
        source: "CoinGecko simple price API (keyless)",
        reason: `CoinGecko's keyless simple-price API returned live USD figures for ${asset.display}.`,
        answer: `${asset.display} trades at $${tok.usd.toFixed(4)} USD with a market cap of ${fmtBig(tok.mcapUsd)} USD and 24-hour volume of ${fmtBig(tok.volUsd)} USD.`,
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  // Fiat lane: a currency's financial datum is the live USD exchange rate;
  // market cap and volume do not apply, so they are stated null, not guessed.
  if (asset.market === "fx") {
    const fx = await readFxUsd(asset.symbol);
    if (!fx) {
      return NextResponse.json(
        answer({ verdict: "upstream_error", asset: asset.display, symbol: asset.symbol, confidence: 0.1, reason: `The live USD rate for ${asset.display} could not be read from Coinbase's exchange-rates feed — no figure is guessed.` }),
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      answer({
        available: true,
        verified: true,
        verdict: "quoted",
        asset: asset.display,
        symbol: asset.symbol,
        exchange: "fiat currency",
        currency: "USD",
        price: fx.usdPerUnit,
        market_cap_usd: null,
        market_cap: null,
        volume_24h_usd: null,
        volume: null,
        as_of: new Date().toISOString(),
        confidence: 0.95,
        source: FX_SOURCE,
        reason: `${asset.display} trades at ${fx.usdPerUnit.toFixed(4)} USD per ${asset.symbol} (${fx.unitsPerUsd.toFixed(4)} ${asset.symbol} per USD), read live from Coinbase's exchange-rates feed. A fiat currency has no market cap or 24-hour volume — those fields do not apply, so they are stated null rather than guessed.`,
        answer: `${asset.display} is trading at ${fx.usdPerUnit.toFixed(4)} USD per ${asset.symbol} (${fx.unitsPerUsd.toFixed(4)} ${asset.symbol} per USD) — a fiat currency, so market cap and volume do not apply.`,
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  // Equity lane: ASX quotes under a/asx-CODE, US under s/<ticker>.
  const slugs = asset.market === "asx" ? [`a/asx-${asset.symbol}`] : [`s/${asset.symbol.toLowerCase()}`];

  let data: Record<string, unknown> | null = null;
  let usedSlug: string | null = null;
  let lastStatus: number | null = null;
  try {
    for (const slug of slugs) {
      const r = await readSlug(slug);
      lastStatus = r.status;
      if (r.status === 200 && r.data && typeof r.data.p === "number" && (r.data.p as number) > 0) {
        data = r.data;
        usedSlug = slug;
        break;
      }
    }
  } catch (err) {
    return NextResponse.json(
      answer({ verdict: "upstream_error", asset: asset.display, symbol: asset.symbol, confidence: 0.1, reason: `Quote read failed (${err instanceof Error ? err.message : String(err)}); no statistics are guessed.` }),
      { headers: jsonHeaders(30, 300) },
    );
  }

  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const price = data ? num(data.p) : null;
  if (!data || price === null) {
    return NextResponse.json(
      answer({
        verdict: "not_listed",
        asset: asset.display,
        symbol: asset.symbol,
        confidence: 0.7,
        reason: `No quote found for "${asset.display}" under ${slugs.join(" or ")} (last HTTP ${lastStatus}) — the asset may not be listed on the covered markets (ASX/Nasdaq/NYSE or CoinGecko).`,
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const exchange = asset.market === "asx" ? "ASX" : "US";
  const currency = exchange === "ASX" ? "AUD" : "USD";
  const tradeDate = typeof data.td === "string" ? (data.td as string) : null;
  const asOf = typeof data.u === "string" ? (data.u as string) : null;
  const ageDays = tradeDate ? Math.floor((Date.now() - new Date(`${tradeDate}T00:00:00Z`).getTime()) / 86_400_000) : null;
  const stale = ageDays !== null && ageDays > 5;
  const mcFallback = asset.market === "us" ? await readUsMarketCap(asset.symbol, price) : null;
  const mc = num(data.mc) ?? mcFallback?.value ?? null;
  const vol = num(data.v);
  const cp = num(data.cp);
  // The scored field is USD: AUD quotes convert at the live Coinbase rate,
  // USD quotes pass through. A failed FX read leaves market_cap_usd null
  // rather than substituting the AUD number.
  const rate = currency === "AUD" ? await audToUsd() : 1;
  const mcapUsd = mc !== null && rate !== null ? mc * rate : null;
  const volUsd = vol !== null && rate !== null ? vol * rate : null;
  const cur = currency === "AUD" ? "A$" : "$";
  const metrics = `price ${cur}${price.toFixed(2)}, market cap ${currency} ${fmtBig(mc)}, market cap USD ${fmtBig(mcapUsd)}, 24h volume ${currency} ${fmtBig(vol)}, 52-week range ${cur}${num(data.l52)?.toFixed(2) ?? "?"}–${cur}${num(data.h52)?.toFixed(2) ?? "?"}${cp !== null ? `, day change ${cp.toFixed(2)}%` : ""}`;
  const usdNote = currency === "AUD" ? ` (USD figures converted at the live AUD→USD rate of ${rate?.toFixed(4) ?? "?"}, ${FX_SOURCE})` : "";

  // Fundamentals layer (gated): the intent's own example asks "What is
  // Apple's P/E ratio and revenue growth this quarter?" — so when the
  // question names earnings/revenue/growth, the last fiscal-year figures
  // from SEC EDGAR ride along with the quote. Never guessed on a miss.
  const wantsFundamentals = /\b(p\/e|pe ratio|price.to.earnings|eps|earnings|revenue|growth|profit|net income|fundamentals)\b/i.test(query);
  const fundamentals = wantsFundamentals ? await edgarFundamentals(asset.symbol) : null;
  const peRatio = fundamentals?.epsDiluted && price !== null && fundamentals.epsDiluted > 0
    ? Math.round((price / fundamentals.epsDiluted) * 100) / 100
    : null;
  const revenueGrowth = fundamentals?.revenueLatest !== null && fundamentals?.revenuePrev
    ? Math.round(((fundamentals.revenueLatest - fundamentals.revenuePrev) / fundamentals.revenuePrev) * 10000) / 100
    : null;
  const fundamentalsSentence = fundamentals && (fundamentals.epsDiluted !== null || fundamentals.revenueLatest !== null)
    ? ` SEC EDGAR trailing fiscal-year figures (period ended ${fundamentals.periodEnd ?? "unknown"}):${fundamentals.revenueLatest !== null ? ` annual revenue ${fmtBig(fundamentals.revenueLatest)} USD${revenueGrowth !== null ? ` (${revenueGrowth >= 0 ? "+" : ""}${revenueGrowth.toFixed(2)}% vs the prior fiscal year)` : ""}` : ""}${fundamentals.epsDiluted !== null ? `, diluted EPS ${cur}${fundamentals.epsDiluted.toFixed(2)}${peRatio !== null ? `, P/E ≈ ${peRatio} (live price over last fiscal-year EPS)` : ""}` : ""}.`
    : "";

  return NextResponse.json(
    answer({
      available: true,
      verified: true,
      verdict: stale ? "stale_quote" : "quoted",
      asset: asset.display,
      symbol: asset.symbol,
      exchange,
      currency,
      price,
      market_cap: mc,
      market_cap_usd: mcapUsd,
      volume: vol,
      volume_24h_usd: volUsd,
      metrics,
      previous_close: num(data.cl),
      week52_high: num(data.h52),
      week52_low: num(data.l52),
      change_pct: cp,
      trade_date: tradeDate,
      as_of: asOf,
      eps_diluted: fundamentals?.epsDiluted ?? null,
      pe_ratio: peRatio,
      revenue_annual_usd: fundamentals?.revenueLatest ?? null,
      revenue_prev_annual_usd: fundamentals?.revenuePrev ?? null,
      revenue_growth_pct: revenueGrowth,
      fundamentals_period: fundamentals?.periodEnd ?? null,
      confidence: stale ? 0.75 : 0.94,
      reason: `stockanalysis.com quote API returned live statistics for ${asset.display} under ${usedSlug} (exchange ${exchange}, trade date ${tradeDate ?? "unknown"}).${usdNote}${mcFallback ? ` Market-cap fallback: ${mcFallback.via}.` : ""}${fundamentals ? " Fundamentals from SEC EDGAR XBRL (keyless)." : ""}`,
      answer: `${asset.display} has a market cap of ${fmtBig(mcapUsd)} USD (${currency === "AUD" ? `${cur}${fmtBig(mc)}` : `${cur}${fmtBig(mc)}`}) and a trading volume of ${fmtBig(volUsd)} USD in the last 24 hours${cp !== null ? `, day change ${cp >= 0 ? "+" : ""}${cp.toFixed(2)}%` : ""}.${fundamentalsSentence} Source: ${SOURCE}${currency === "AUD" ? " + Coinbase FX" : ""}${fundamentalsSentence ? " + SEC EDGAR" : ""}.`,
    }),
    { headers: jsonHeaders(stale ? 900 : 60, stale ? 3600 : 900) },
  );
}

const route = minerRoute({ slug: "nightshift-marketdata", minerId: 0, intents: ["FINANCIAL_DATA_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);
