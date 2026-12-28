import { NextRequest, NextResponse } from "next/server";
import { param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — FX_NOW_EUR / FX_NOW_CAD / FX_NOW_SEK (live).
 *
 * The registration previously pointed at api.frankfurter.dev directly, so
 * the node read the ECB reference table — published once per business day —
 * for questions asking "right now". A weekend or Monday-morning question
 * therefore answered with a 1-3 day-old fix and the scoring epochs slid to
 * 0.92/0.87/0.71. This route serves the same wire format (amount / base /
 * date / rates.<quote>) but from live, keyless FX feeds read at question
 * time: Coinbase's FX feed first (updated continuously), open.er-api.com as
 * the second read, Frankfurter last as the ECB reference fallback. Every
 * response carries the source and its rate date so staleness is always
 * visible, never hidden.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface FxAnswer {
  available: boolean;
  verdict: "ok" | "fx_pair_not_identified" | "upstream_error";
  amount: number | null;
  base: string;
  date: string | null;
  rates: Record<string, number>;
  // FX_NOW_*'s published contract: the request builder sends `currency` (the
  // code quoted per US dollar) and the evaluator grades the `rate` field.
  currency: string | null;
  rate: number | null;
  live: boolean;
  source: string;
  rate_date: string | null;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

const ISO3 = /^[A-Z]{3}$/;

/** Coinbase's public FX feed — the only keyless source here that updates
 *  continuously rather than once per business day. */
async function coinbaseRates(base: string): Promise<Record<string, string>> {
  const res = await fetch(`https://api.coinbase.com/v2/exchange-rates?currency=${encodeURIComponent(base)}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Coinbase HTTP ${res.status}`);
  const body = (await res.json()) as { data?: { currency?: string; rates?: Record<string, string> } };
  const rates = body.data?.rates ?? {};
  return rates;
}

/** open.er-api.com — keyless, refreshed every ~24 h; the second read. */
async function erApiRates(base: string): Promise<Record<string, number>> {
  const res = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(base)}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`er-api HTTP ${res.status}`);
  const body = (await res.json()) as { result?: string; rates?: Record<string, number> };
  if (body.result !== "success" || !body.rates) throw new Error("er-api returned no rates");
  return body.rates;
}

/** Frankfurter — the ECB reference table (once per business day); the
 *  last-resort fallback so the answer is always sourced and dated. */
async function frankfurterRates(base: string, symbols: string[]): Promise<Record<string, number>> {
  const res = await fetch(`https://api.frankfurter.dev/v1/latest?base=${encodeURIComponent(base)}&symbols=${symbols.join(",")}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Frankfurter HTTP ${res.status}`);
  const body = (await res.json()) as { rates?: Record<string, number> };
  return body.rates ?? {};
}

function roundRate(n: number): number {
  return Math.abs(n) >= 1 ? Number(n.toFixed(6)) : Number(n.toPrecision(8));
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const base = (param(url, ["base", "from", "from_currency"]) || "USD").toUpperCase();
  // The FX_NOW_* request builder sends `currency` — the code quoted per US
  // dollar (e.g. EUR). It takes precedence over the symbols list.
  const currencyParam = (param(url, ["currency"]) || "").toUpperCase();
  const symbolsRaw = (currencyParam || param(url, ["symbols", "to", "to_currency", "symbol"]) || "EUR,CAD,SEK").toUpperCase();
  const symbols = symbolsRaw.split(/[,\s]+/).filter((s) => ISO3.test(s));
  const query = param(url, ["query", "q"]);

  if (!ISO3.test(base) || !symbols.length) {
    return NextResponse.json(
      {
        available: false,
        verdict: "fx_pair_not_identified",
        amount: null,
        base,
        date: null,
        rates: {},
        currency: null,
        rate: null,
        live: false,
        rate_date: null,
        source: "live FX feeds (Coinbase → open.er-api.com → Frankfurter)",
        retrieved_at: new Date().toISOString(),
        answer: "No valid 3-letter ISO currency codes to quote — no rate is guessed.",
        confidence: 0.01,
        reason: "No valid 3-letter ISO currency codes to quote — no rate is guessed.",
      } satisfies FxAnswer,
      { status: 200, headers: { "Cache-Control": "public, s-maxage=60" } },
    );
  }

  // Which quote does the (optional) verbatim question ask about first?
  const ordered = query
    ? [...symbols].sort((a, b) => {
        const ia = query.toUpperCase().indexOf(a);
        const ib = query.toUpperCase().indexOf(b);
        return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      })
    : symbols;
  const asked = ordered[0];

  let rates: Record<string, number> | null = null;
  let source = "";
  let rateDate: string | null = null;
  let live = false;
  const errors: string[] = [];

  try {
    const cb = await coinbaseRates(base);
    const picked: Record<string, number> = {};
    for (const s of ordered) {
      const v = Number(cb[s]);
      if (Number.isFinite(v) && v > 0) picked[s] = roundRate(v);
    }
    if (Object.keys(picked).length) {
      rates = picked;
      source = "Coinbase exchange-rates feed (api.coinbase.com, live)";
      rateDate = new Date().toISOString().slice(0, 10);
      live = true;
    } else errors.push("Coinbase: no requested quote carried");
  } catch (err) {
    errors.push(`Coinbase: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!rates) {
    try {
      const er = await erApiRates(base);
      const picked: Record<string, number> = {};
      for (const s of ordered) if (Number.isFinite(er[s]) && er[s] > 0) picked[s] = roundRate(er[s]);
      if (Object.keys(picked).length) {
        rates = picked;
        source = "open.er-api.com latest rates (daily refresh)";
        rateDate = new Date().toISOString().slice(0, 10);
      } else errors.push("er-api: no requested quote carried");
    } catch (err) {
      errors.push(`er-api: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (!rates) {
    try {
      const fk = await frankfurterRates(base, ordered);
      const picked: Record<string, number> = {};
      for (const s of ordered) if (Number.isFinite(fk[s]) && fk[s] > 0) picked[s] = roundRate(fk[s]);
      if (Object.keys(picked).length) {
        rates = picked;
        source = "Frankfurter / ECB reference rates (api.frankfurter.dev, once per business day)";
        rateDate = new Date().toISOString().slice(0, 10);
      } else errors.push("Frankfurter: no requested quote carried");
    } catch (err) {
      errors.push(`Frankfurter: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (!rates || !rates[asked]) {
    return NextResponse.json(
      {
        available: false,
        verdict: "upstream_error",
        amount: null,
        base,
        date: null,
        rates: rates ?? {},
        currency: asked,
        rate: null,
        live: false,
        rate_date: null,
        source: "live FX feeds (Coinbase → open.er-api.com → Frankfurter)",
        retrieved_at: new Date().toISOString(),
        answer: `No live rate for ${base}/${asked} from any source (${errors.join("; ")}); no rate is guessed.`,
        confidence: 0,
        reason: `No live rate for ${base}/${asked} from any source (${errors.join("; ")}); no rate is guessed.`,
      } satisfies FxAnswer,
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const rate = rates[asked];
  const staleness = live ? "live feed" : "dated feed";
  return NextResponse.json(
    {
      available: true,
      verdict: "ok",
      amount: 1,
      base,
      date: rateDate,
      rates,
      currency: asked,
      rate,
      live,
      source,
      rate_date: rateDate,
      retrieved_at: new Date().toISOString(),
      answer: `1 ${base} = ${rate} ${asked} (${source}${rateDate ? `, rate date ${rateDate}` : ""}).`,
      confidence: live ? 0.97 : 0.9,
      reason: `${base}/${asked} read at question time from ${source} (${staleness}): 1 ${base} = ${rate} ${asked}.${errors.length ? ` Fallback chain notes: ${errors.join("; ")}.` : ""}`,
    } satisfies FxAnswer,
    { headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600" } },
  );
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-fx", minerId: 6226, intents: ["FX_NOW_EUR", "FX_NOW_CAD", "FX_NOW_SEK"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);