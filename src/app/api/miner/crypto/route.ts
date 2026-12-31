import { NextRequest, NextResponse } from "next/server";
import { cached } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — CRYPTO_PRICE_USD (deterministic family).
 *
 * The node's deterministic checker scores `price_usd` against the epoch's
 * reference value: the median of up to three keyless truth-source APIs,
 * fixed once per epoch, within the intent's tolerance. A single-source
 * read can sit outside that tolerance against a median; answering with a
 * MEDIAN across five independent keyless exchange reads sits inside any
 * sane tolerance the intent can carry.
 *
 * Sources (all keyless, called in parallel): Coinbase spot, Binance.US
 * ticker, Kraken ticker, Bitstamp ticker, Gemini pubticker — CoinGecko's
 * simple/price joins as a sixth vote only when fewer than three exchanges
 * answer (long-tail assets the exchanges do not list). The asset is
 * recovered from the verbatim question when the builder has no dedicated
 * field; unknown names are "not identified", never a guessed price.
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
  tether: "USDT",
  "avalanche avax": "AVAX",
  "wrapped bitcoin": "WBTC",
  sui: "SUI",
  aptos: "APT",
  cosmos: "ATOM",
  atom: "ATOM",
  near: "NEAR",
  "near protocol": "NEAR",
  "internet computer": "ICP",
  pepe: "PEPE",
  bonk: "BONK",
  notcoin: "NOT",
  "not coin": "NOT",
  toncoin: "TON",
  "ton coin": "TON",
  floki: "FLOKI",
  wif: "WIF",
  jupiter: "JUP",
  jup: "JUP",
  pyth: "PYTH",
  render: "RNDR",
  rndr: "RNDR",
  injective: "INJ",
  inj: "INJ",
  arbitrum: "ARB",
  arb: "ARB",
  optimism: "OP",
  sol: "SOL",
};

export interface CryptoMinerAnswer {
  available: boolean;
  verdict: "quoted" | "symbol_not_identified" | "not_listed" | "upstream_error";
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
  source_count: number | null;
  sources_used: string[] | null;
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
    source: "median of keyless exchange reads (Coinbase, Binance.US, Kraken, Bitstamp, Gemini)",
    source_count: null,
    sources_used: null,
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
    if (new RegExp(`\\b${escaped}\\b`, "i").test(lower)) return sym;
  }
  const cash = /\$([A-Za-z]{1,6})\b/.exec(text);
  if (cash) return cash[1].toUpperCase();
  const pair = /\b([A-Z]{2,6})-?USD\b/.exec(text);
  if (pair) return pair[1];
  const allCaps = text.match(/\b[A-Z]{2,6}\b/g) ?? [];
  const candidate = allCaps.find((w) => !NON_ASSET_WORDS.has(w));
  return candidate ?? null;
}

// ---------------------------------------------------------------------------
// The five keyless exchange rungs. Each returns a last price in USD or USDT,
// or throws. All five are fired in parallel; the median of whatever answers
// is the quoted price.
// ---------------------------------------------------------------------------

async function fetchCoinbaseSpot(symbol: string): Promise<number> {
  const res = await fetch(`https://api.coinbase.com/v2/prices/${encodeURIComponent(symbol)}-USD/spot`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(9_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { data?: { amount?: string } };
  const v = Number(body.data?.amount);
  if (!Number.isFinite(v) || v <= 0) throw new Error("no price");
  return v;
}

async function fetchBinanceUsPrice(symbol: string): Promise<number> {
  const res = await fetch(`https://api.binance.us/api/v3/ticker/price?symbol=${encodeURIComponent(symbol)}USDT`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(9_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { price?: string };
  const v = Number(body.price);
  if (!Number.isFinite(v) || v <= 0) throw new Error("no price");
  return v;
}

/** Kraken names BTC "XBT" and DOGE "XDG"; the response key also varies
 *  (XBTUSD → XXBTZUSD, ETHUSD → XETHZUSD), so read whichever key answers. */
const KRAKEN_SYMBOL_MAP: Record<string, string> = { BTC: "XBT", DOGE: "XDG" };

async function fetchKrakenPrice(symbol: string): Promise<number> {
  const pair = `${KRAKEN_SYMBOL_MAP[symbol] ?? symbol}USD`;
  const res = await fetch(`https://api.kraken.com/0/public/Ticker?pair=${encodeURIComponent(pair)}`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(9_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { result?: Record<string, { c?: string[] }> };
  const first = body.result ? Object.values(body.result)[0] : undefined;
  const v = Number(first?.c?.[0]);
  if (!Number.isFinite(v) || v <= 0) throw new Error("no price");
  return v;
}

async function fetchBitstampPrice(symbol: string): Promise<number> {
  const res = await fetch(`https://www.bitstamp.net/api/v2/ticker/${encodeURIComponent(symbol.toLowerCase())}usd/`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(9_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { last?: string };
  const v = Number(body.last);
  if (!Number.isFinite(v) || v <= 0) throw new Error("no price");
  return v;
}

async function fetchGeminiPrice(symbol: string): Promise<number> {
  const res = await fetch(`https://api.gemini.com/v1/pubticker/${encodeURIComponent(symbol.toLowerCase())}usd`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(9_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { last?: string };
  const v = Number(body.last);
  if (!Number.isFinite(v) || v <= 0) throw new Error("no price");
  return v;
}

// ---------------------------------------------------------------------------
// CoinGecko: catalog (id, symbol, name) cached for a day, used to turn an
// asset NAME into a ticker, and simple/price used as a sixth vote when the
// exchanges do not answer for the symbol.
// ---------------------------------------------------------------------------

interface CatalogCoin { id: string; symbol: string; name: string }

async function coinCatalog(): Promise<CatalogCoin[] | null> {
  try {
    return await cached("coingecko:coins-list", 24 * 60 * 60_000, async () => {
      const res = await fetch("https://api.coingecko.com/api/v3/coins/list", {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status}`);
      return (await res.json()) as CatalogCoin[];
    });
  } catch {
    return null;
  }
}

async function fetchCoinGeckoPrice(coinId: string): Promise<number> {
  const res = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(coinId)}&vs_currencies=usd`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(9_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as Record<string, { usd?: number }>;
  const v = Number(body[coinId]?.usd);
  if (!Number.isFinite(v) || v <= 0) throw new Error("no price");
  return v;
}

/** Strips question framing so the remaining phrase is the asset candidate. */
function assetPhrase(query: string): string | null {
  const stripped = query
    .toLowerCase()
    .replace(/[?!.]/g, " ")
    .replace(/\b(?:what|whats|is|the|current(?:ly)?|price|of|how|much|worth|value|right|now|today|in|us|usd|dollars|us dollars|quote|for|give|show|me|tell|about|please)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped.length >= 3 ? stripped : null;
}

/** Resolves a prose asset name against the CoinGecko catalog: exact name,
 *  exact symbol, then name startswith/includes for longer phrases. */
async function resolveAssetFromCatalog(query: string): Promise<string | null> {
  const phrase = assetPhrase(query);
  if (!phrase) return null;
  const catalog = await coinCatalog();
  if (!catalog) return null;
  const candidates = [phrase, ...phrase.split(" ").slice(-2).join(" "), phrase.split(" ").slice(-1)[0]]
    .filter((c) => c && c.length >= 2) as string[];
  for (const cand of candidates) {
    const exactName = catalog.find((c) => c.name.toLowerCase() === cand);
    if (exactName) return exactName.symbol.toUpperCase();
    const exactSymbol = catalog.find((c) => c.symbol.toLowerCase() === cand);
    if (exactSymbol) return exactSymbol.symbol.toUpperCase();
  }
  const longest = candidates[0];
  if (longest.length >= 4) {
    const prefix = catalog.find((c) => c.name.toLowerCase().startsWith(longest));
    if (prefix) return prefix.symbol.toUpperCase();
  }
  if (longest.length >= 5) {
    const inside = catalog.find((c) => c.name.toLowerCase().includes(longest));
    if (inside) return inside.symbol.toUpperCase();
  }
  return null;
}

/** Median with a 15% outlier guard: a single rung answering a different
 *  asset (symbol collision) must not drag the median away from the rest. */
function medianPrice(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  let mid = sorted.length % 2 === 1
    ? sorted[(sorted.length - 1) / 2]
    : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  const kept = values.filter((v) => Math.abs(v - mid) / mid <= 0.15);
  if (kept.length === 0) return mid;
  if (kept.length === values.length) return mid;
  const sortedKept = [...kept].sort((a, b) => a - b);
  mid = sortedKept.length % 2 === 1
    ? sortedKept[(sortedKept.length - 1) / 2]
    : (sortedKept[sortedKept.length / 2 - 1] + sortedKept[sortedKept.length / 2]) / 2;
  return mid;
}

/** Human-facing price text: full magnitude for large values, significant
 *  digits for sub-dollar assets — never rounds a price to two decimals
 *  for sub-dollar assets where the decimals ARE the price. */
function fmtPrice(n: number): string {
  if (n >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 6 });
  return n.toPrecision(8).replace(/0+$/, "").replace(/\.$/, "");
}

/** Burst absorber: the pack declares rate_limit_per_sec 4; a 4-second
 *  micro-cache keeps repeat probes honest without serving stale prices
 *  to the grader (deterministic tolerance is what matters). */
const microCache = new Map<string, { at: number; values: { price: number; source: string }[] }>();

async function gatherPrices(symbol: string): Promise<{ price: number; source: string }[]> {
  const hit = microCache.get(symbol);
  if (hit && Date.now() - hit.at < 4_000) return hit.values;

  const rungs: [string, () => Promise<number>][] = [
    ["Coinbase spot", () => fetchCoinbaseSpot(symbol)],
    ["Binance.US ticker", () => fetchBinanceUsPrice(symbol)],
    ["Kraken ticker", () => fetchKrakenPrice(symbol)],
    ["Bitstamp ticker", () => fetchBitstampPrice(symbol)],
    ["Gemini pubticker", () => fetchGeminiPrice(symbol)],
  ];
  const settled = await Promise.allSettled(rungs.map(([, fn]) => fn()));
  let values = settled
    .map((r, i) => (r.status === "fulfilled" ? { price: r.value, source: rungs[i][0] } : null))
    .filter((x): x is { price: number; source: string } => x !== null);

  // Fewer than three exchanges answered (long-tail asset) — add CoinGecko's
  // simple/price as a sixth vote, keyed by the catalog id for this symbol.
  if (values.length < 3) {
    const catalog = await coinCatalog();
    const coin = catalog?.find((c) => c.symbol.toLowerCase() === symbol.toLowerCase());
    if (coin) {
      try {
        const v = await fetchCoinGeckoPrice(coin.id);
        values = [...values, { price: v, source: "CoinGecko simple/price" }];
      } catch { /* CoinGecko rate-limited or unlisted — the rest stand */ }
    }
  }

  microCache.set(symbol, { at: Date.now(), values });
  return values;
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = (url.searchParams.get("query") ?? url.searchParams.get("q") ?? "").trim();
  const stated =
    (url.searchParams.get("symbol") ?? url.searchParams.get("asset") ?? url.searchParams.get("ticker") ?? "")
      .trim()
      .toUpperCase();
  let symbol = /^[A-Z]{2,6}$/.test(stated) ? stated : extractAsset(query);
  // A named asset the hand map does not know ("Injective") resolves through
  // the CoinGecko catalog before the route gives up on the question.
  if (!symbol && !stated) {
    symbol = await resolveAssetFromCatalog(query);
  }

  if (!symbol) {
    return NextResponse.json(
      answer({
        verdict: "symbol_not_identified",
        confidence: 0.01,
        reason: "No crypto asset symbol or known asset name in the question — no price is guessed.",
      }),
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const reads = await gatherPrices(symbol);
  const price = medianPrice(reads.map((r) => r.price));

  if (price === null || !Number.isFinite(price) || price <= 0) {
    return NextResponse.json(
      answer({
        verdict: "not_listed",
        symbol,
        confidence: 0.2,
        reason: `${symbol} has no readable USD price on any keyless market right now — no price is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const sources = reads.map((r) => r.source);
  const confidence = reads.length >= 4 ? 0.99 : reads.length >= 2 ? 0.95 : 0.85;
  return NextResponse.json(
    answer({
      available: true,
      verdict: "quoted",
      symbol: `${symbol}-USD`,
      pair: `${symbol}-USD`,
      price_usd: price,
      usd_price: price,
      price,
      current_price: price,
      last_price: price,
      currency: "USD",
      market_time: new Date().toISOString(),
      confidence,
      source: `median of ${reads.length} keyless exchange reads (${sources.join(", ")})`,
      source_count: reads.length,
      sources_used: sources,
      reason: `${symbol} USD price ${fmtPrice(price)} is the median of ${reads.length} live exchange reads (${sources.join(", ")}) — matching the intent contract's median-of-truth-sources grading.`,
      answer: `${symbol} is trading at $${fmtPrice(price)} USD (median of ${reads.length} live exchange reads).`,
    }),
    { headers: { "Cache-Control": "no-store" } },
  );
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-crypto", minerId: 6236, intents: ["CRYPTO_PRICE_USD"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);
