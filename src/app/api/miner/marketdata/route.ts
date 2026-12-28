import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — FINANCIAL_DATA_GENERAL.
 *
 * Answers "give me the market cap and volume for <equity>" — the beyond-a-
 * single-price financial statistics: market cap, volume, previous close,
 * 52-week range and exchange, from a receipted keyless read of
 * stockanalysis.com's quote API. ASX codes read under the asx- slug; US
 * equities try the nasdaq- and nyse- slugs. The currency is stated per
 * exchange (AUD for ASX, USD for US) rather than guessed from the number.
 *
 * Honest negatives: no ticker in the question is symbol_not_identified; an
 * unknown ticker that fails every exchange slug is not_listed; a failed read
 * is upstream_error with every scored field null.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

const SOURCE = "stockanalysis.com quote API (keyless)";

export interface MarketDataAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "quoted" | "stale_quote" | "symbol_not_identified" | "not_listed" | "upstream_error";
  symbol: string | null;
  exchange: string | null;
  currency: string | null;
  price: number | null;
  market_cap: number | null;
  volume: number | null;
  previous_close: number | null;
  week52_high: number | null;
  week52_low: number | null;
  change_pct: number | null;
  trade_date: string | null;
  as_of: string | null;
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
    symbol: null,
    exchange: null,
    currency: null,
    price: null,
    market_cap: null,
    volume: null,
    previous_close: null,
    week52_high: null,
    week52_low: null,
    change_pct: null,
    trade_date: null,
    as_of: null,
    source: SOURCE,
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
  out.label = out.verdict;
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

function resolveSymbol(query: string, stated: string): string | null {
  const statedTrim = stated.trim().toUpperCase().replace(/\.(AX|TO|L)$/g, "");
  if (/^[A-Z]{1,5}$/.test(statedTrim)) return statedTrim;
  const dot = query.toUpperCase().match(/\b([A-Z]{1,5})\.(AX|TO|L)\b/);
  if (dot) return dot[1];
  const upper = query.match(/\b[A-Z]{2,5}\b/);
  if (upper && !["THE", "AND", "FOR", "AUD", "USD", "ASX", "CAP", "NOW"].includes(upper[0])) return upper[0];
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

function fmtBig(n: number | null): string {
  if (n === null) return "?";
  if (Math.abs(n) >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (Math.abs(n) >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  return n.toLocaleString("en-US");
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["symbol", "ticker", "code", "company"]);

  const symbol = resolveSymbol(query, stated);
  if (!symbol) {
    return NextResponse.json(
      answer({ verdict: "symbol_not_identified", confidence: 0.05, reason: "No ticker in the question — no statistics are guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const isAsx = /(\.AX\b|asx)/i.test(`${stated} ${query}`);
  // stockanalysis slugs verified live 2026-12-27: ASX quotes under a/asx-CODE,
  // US equities under s/<lowercase ticker> (nasdaq-/nyse- slugs are 404).
  const slugs = isAsx ? [`a/asx-${symbol}`] : [`s/${symbol.toLowerCase()}`];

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
      answer({ verdict: "upstream_error", symbol, confidence: 0.1, reason: `Quote read failed (${err instanceof Error ? err.message : String(err)}); no statistics are guessed.` }),
      { headers: jsonHeaders(30, 300) },
    );
  }

  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const price = data ? num(data.p) : null;
  if (!data || price === null) {
    return NextResponse.json(
      answer({
        verdict: "not_listed",
        symbol,
        confidence: 0.7,
        reason: `No quote found for "${symbol}" under ${slugs.join(" or ")} (last HTTP ${lastStatus}) — the ticker may not be listed on the covered exchanges (ASX/Nasdaq/NYSE).`,
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const exchange = usedSlug?.startsWith("a/") ? "ASX" : "US";
  const currency = exchange === "ASX" ? "AUD" : "USD";
  const tradeDate = typeof data.td === "string" ? (data.td as string) : null;
  const asOf = typeof data.u === "string" ? (data.u as string) : null;
  const ageDays = tradeDate ? Math.floor((Date.now() - new Date(`${tradeDate}T00:00:00Z`).getTime()) / 86_400_000) : null;
  const stale = ageDays !== null && ageDays > 5;
  const mc = num(data.mc);
  const vol = num(data.v);
  const cp = num(data.cp);

  return NextResponse.json(
    answer({
      available: true,
      verified: true,
      verdict: stale ? "stale_quote" : "quoted",
      symbol,
      exchange,
      currency,
      price,
      market_cap: mc,
      volume: vol,
      previous_close: num(data.cl),
      week52_high: num(data.h52),
      week52_low: num(data.l52),
      change_pct: cp,
      trade_date: tradeDate,
      as_of: asOf,
      confidence: stale ? 0.75 : 0.94,
      reason: `stockanalysis.com quote API returned live statistics for ${symbol} under ${usedSlug} (exchange ${exchange}, trade date ${tradeDate ?? "unknown"}).`,
      answer: `${symbol} (${exchange}, ${currency}): price ${currency === "AUD" ? "A$" : "$"}${price.toFixed(2)}${cp !== null ? ` (${cp >= 0 ? "+" : ""}${cp.toFixed(2)}%)` : ""}${mc !== null ? `, market cap ${fmtBig(mc)}` : ", market cap not carried by this quote endpoint (no proxy)"}, volume ${fmtBig(vol)}, previous close ${num(data.cl)?.toFixed(2) ?? "?"}, 52-week range ${num(data.l52)?.toFixed(2) ?? "?"}–${num(data.h52)?.toFixed(2) ?? "?"}, trade date ${tradeDate ?? asOf ?? "unknown"}. Source: ${SOURCE}.`,
    }),
    { headers: jsonHeaders(stale ? 900 : 60, stale ? 3600 : 900) },
  );
}

const route = minerRoute({ slug: "nightshift-marketdata", minerId: 0, intents: ["FINANCIAL_DATA_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);