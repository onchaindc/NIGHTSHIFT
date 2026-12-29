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

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const raw = (param(url, ["asset"]) || param(url, ["query"]) || "").trim();
  const retrieved_at = new Date().toISOString();
  if (!raw) {
    return NextResponse.json({
      available: false, verified: false, verdict: "symbol_not_identified", label: "symbol_not_identified",
      asset: null, market_cap_usd: null, volume_24h_usd: null, metrics: null, as_of: null,
      confidence: 0.2, reason: "No asset provided.", answer: "No asset provided.",
      source: "nightshift-marketdata", retrieved_at,
    }, { headers: jsonHeaders(30, 60) });
  }

  const lower = raw.toLowerCase();
  const gecko = TOKENS[lower];
  if (gecko) {
    try {
      const res = await fetch(
        `https://api.coingecko.com/api/v3/simple/price?ids=${gecko}&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true`,
        { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000), cache: "no-store" },
      );
      if (res.ok) {
        const body = (await res.json()) as Record<string, { usd?: number; usd_market_cap?: number; usd_24h_vol?: number }>;
        const row = body[gecko];
        if (row?.usd_market_cap != null) {
          const mcap = row.usd_market_cap;
          const vol = row.usd_24h_vol ?? null;
          return NextResponse.json({
            available: true, verified: true, verdict: "quoted", label: "quoted",
            asset: raw, symbol: gecko, exchange: "crypto", currency: "USD",
            price: row.usd ?? null, market_cap: mcap, market_cap_usd: mcap,
            volume: vol, volume_24h_usd: vol,
            metrics: `market_cap_usd ${mcap}, volume_24h_usd ${vol}`,
            as_of: retrieved_at, confidence: 0.95,
            reason: "CoinGecko simple-price (keyless).",
            answer: `${raw} market_cap_usd ${mcap}, volume_24h_usd ${vol}.`,
            source: "coingecko.com", retrieved_at,
          }, { headers: jsonHeaders(60, 300) });
        }
      }
    } catch { /* fall through */ }
  }

  const ticker = (NAMES[lower] || raw.toUpperCase().replace(/\.(AX|TO|L)$/i, "")).replace(/[^A-Z.]/g, "") || raw.toUpperCase();
  try {
    const q = await fetch(`https://stockanalysis.com/api/quotes/s/${ticker.toLowerCase()}`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    const body = q.ok ? ((await q.json()) as { data?: { p?: number; v?: number; u?: string } }) : null;
    const price = typeof body?.data?.p === "number" ? body.data.p : null;
    const volShares = typeof body?.data?.v === "number" ? body.data.v : null;
    if (price && price > 0) {
      const mcap = await edgarMcap(ticker, price);
      const volUsd = volShares != null ? volShares * price : null;
      return NextResponse.json({
        available: true, verified: mcap != null, verdict: "quoted", label: "quoted",
        asset: raw, symbol: ticker, exchange: "US", currency: "USD",
        price, market_cap: mcap, market_cap_usd: mcap,
        volume: volUsd, volume_24h_usd: volUsd,
        metrics: `price $${price}, market_cap_usd ${mcap}, volume_24h_usd ${volUsd}`,
        as_of: body?.data?.u ?? retrieved_at, confidence: mcap != null ? 0.92 : 0.7,
        reason: mcap != null
          ? "stockanalysis live price × SEC EDGAR shares outstanding (not page-suffix mcap)."
          : "stockanalysis live price; market_cap_usd null — EDGAR shares unavailable.",
        answer: `${raw} market_cap_usd ${mcap}, volume_24h_usd ${volUsd}, price ${price}.`,
        source: "stockanalysis.com + SEC EDGAR", retrieved_at,
      }, { headers: jsonHeaders(60, 300) });
    }
  } catch { /* fall through */ }

  return NextResponse.json({
    available: false, verified: false, verdict: "not_listed", label: "not_listed",
    asset: raw, market_cap_usd: null, volume_24h_usd: null, metrics: null, as_of: null,
    confidence: 0.6, reason: `No quote found for ${raw}.`, answer: `No quote found for ${raw}.`,
    source: "nightshift-marketdata", retrieved_at,
  }, { headers: jsonHeaders(60, 120) });
}

const route = minerRoute({ slug: "nightshift-marketdata", minerId: 0, intents: ["FINANCIAL_DATA_GENERAL"] }, handle);
export const GET = route;
export const POST = postToGet(route);
