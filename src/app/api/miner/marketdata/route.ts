import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param, postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

export const runtime = "nodejs";
export const maxDuration = 30;

const UA = "Mozilla/5.0 (compatible; NIGHTSHIFT-marketdata/1.0)";
const SEC_UA = "NIGHTSHIFT miner research admin@nightshift-telegraph.vercel.app";

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const asset = (param(url, "asset") || param(url, "query") || "").trim();
  const retrieved_at = new Date().toISOString();
  if (!asset) {
    return NextResponse.json({
      available: false, verified: false, verdict: "symbol_not_identified", label: "symbol_not_identified",
      asset: null, market_cap_usd: null, volume_24h_usd: null, metrics: null, as_of: null,
      confidence: 0.2, reason: "No asset provided.", answer: "No asset provided.",
      source: "nightshift-marketdata", retrieved_at,
    }, { headers: jsonHeaders(30, 60) });
  }

  const tokens: Record<string, string> = {
    bitcoin: "bitcoin", btc: "bitcoin", ethereum: "ethereum", eth: "ethereum",
    solana: "solana", sol: "solana",
  };
  const key = asset.toLowerCase();
  const gecko = tokens[key];
  if (gecko) {
    try {
      const res = await fetch(
        `https://api.coingecko.com/api/v3/simple/price?ids=${gecko}&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true`,
        { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000), cache: "no-store" },
      );
      if (res.ok) {
        const body = (await res.json()) as Record<string, { usd?: number; usd_market_cap?: number; usd_24h_vol?: number }>;
        const row = body[gecko];
        if (row?.usd_market_cap) {
          const mcap = row.usd_market_cap;
          const vol = row.usd_24h_vol ?? null;
          return NextResponse.json({
            available: true, verified: true, verdict: "quoted", label: "quoted",
            asset, symbol: gecko, exchange: "crypto", currency: "USD",
            price: row.usd ?? null, market_cap: mcap, market_cap_usd: mcap,
            volume: vol, volume_24h_usd: vol,
            metrics: `market_cap_usd ${mcap}, volume_24h_usd ${vol}`,
            as_of: retrieved_at, confidence: 0.95,
            reason: "CoinGecko simple-price (keyless).",
            answer: `${asset} market_cap_usd ${mcap}, volume_24h_usd ${vol}.`,
            source: "coingecko.com", retrieved_at,
          }, { headers: jsonHeaders(60, 300) });
        }
      }
    } catch { /* fall through */ }
  }

  const ticker = asset.toUpperCase().replace(/\.(AX|TO|L)$/i, "");
  try {
    const q = await fetch(`https://stockanalysis.com/api/quotes/s/${ticker.toLowerCase()}`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    const body = q.ok ? ((await q.json()) as { data?: { p?: number; v?: number; u?: string } }) : null;
    const price = body?.data?.p ?? null;
    const volShares = body?.data?.v ?? null;
    if (price && price > 0) {
      let mcap: number | null = null;
      try {
        const tickers = await fetch("https://www.sec.gov/files/company_tickers.json", {
          headers: { "User-Agent": SEC_UA, Accept: "application/json" },
          signal: AbortSignal.timeout(15_000), cache: "no-store",
        });
        if (tickers.ok) {
          const rows = Object.values((await tickers.json()) as Record<string, { cik_str: number; ticker: string }>);
          const row = rows.find((r) => r.ticker.toUpperCase() === ticker);
          if (row) {
            const cik = String(row.cik_str).padStart(10, "0");
            const concept = await fetch(
              `https://data.sec.gov/api/xbrl/companyconcept/CIK${cik}/dei/EntityCommonStockSharesOutstanding.json`,
              { headers: { "User-Agent": SEC_UA, Accept: "application/json" }, signal: AbortSignal.timeout(20_000), cache: "no-store" },
            );
            if (concept.ok) {
              const cj = (await concept.json()) as { units?: Record<string, Array<{ val: number; end: string }>> };
              const all = Object.values(cj.units ?? {}).flat().sort((a, b) => (a.end > b.end ? -1 : 1));
              if (all[0]?.val > 0) mcap = all[0].val * price;
            }
          }
        }
      } catch { /* leave mcap null */ }
      const volUsd = volShares != null ? volShares * price : null;
      return NextResponse.json({
        available: true, verified: mcap != null, verdict: "quoted", label: "quoted",
        asset, symbol: ticker, exchange: "US", currency: "USD",
        price, market_cap: mcap, market_cap_usd: mcap,
        volume: volUsd, volume_24h_usd: volUsd,
        metrics: `price $${price}, market_cap_usd ${mcap}, volume_24h_usd ${volUsd}`,
        as_of: body?.data?.u ?? retrieved_at, confidence: mcap != null ? 0.92 : 0.7,
        reason: mcap != null ? "stockanalysis price × SEC EDGAR shares outstanding." : "stockanalysis price; market cap unavailable from EDGAR.",
        answer: `${asset} market_cap_usd ${mcap}, volume_24h_usd ${volUsd}, price ${price}.`,
        source: "stockanalysis.com + SEC EDGAR", retrieved_at,
      }, { headers: jsonHeaders(60, 300) });
    }
  } catch { /* fall through */ }

  return NextResponse.json({
    available: false, verified: false, verdict: "not_listed", label: "not_listed",
    asset, market_cap_usd: null, volume_24h_usd: null, metrics: null, as_of: null,
    confidence: 0.6, reason: `No quote found for ${asset}.`, answer: `No quote found for ${asset}.`,
    source: "nightshift-marketdata", retrieved_at,
  }, { headers: jsonHeaders(60, 120) });
}

const route = minerRoute({ slug: "nightshift-marketdata", minerId: 0, intents: ["FINANCIAL_DATA_GENERAL"] }, handle);
export const GET = route;
export const POST = postToGet(route);
