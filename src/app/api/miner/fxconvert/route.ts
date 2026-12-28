import { NextRequest, NextResponse } from "next/server";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — CURRENCY_EXCHANGE_CONVERT.
 *
 * Answers "How much is 100 US dollars in EUR right now?" style questions from
 * the ECB-referenced Frankfurter service: the amount of {to} currency that
 * {amount} of {from} converts to, returned at `converted_amount` (the intent's
 * scored field) and mirrored under result/value/converted_value. The pair and
 * amount are recovered from the verbatim question when the builder has no
 * dedicated fields — explicit params win, then "100 US dollars in EUR" prose
 * parsing. Unsupported currency codes are answered honestly, never guessed.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const FX_URL = "https://api.frankfurter.dev/v1/latest";

interface FxLatest {
  amount?: number;
  base?: string;
  date?: string;
  rates?: Record<string, number>;
}

export interface FxConvertAnswer {
  available: boolean;
  verdict: "converted" | "pair_not_identified" | "unsupported_currency_pair" | "upstream_error";
  from_currency: string | null;
  to_currency: string | null;
  amount: number | null;
  converted_amount: number | null;
  result: number | null;
  value: number | null;
  converted_value: number | null;
  rate: number | null;
  rate_date: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<FxConvertAnswer> & Pick<FxConvertAnswer, "verdict" | "confidence" | "reason">): FxConvertAnswer {
  const out: FxConvertAnswer = {
    available: false,
    from_currency: null,
    to_currency: null,
    amount: null,
    converted_amount: null,
    result: null,
    value: null,
    converted_value: null,
    rate: null,
    rate_date: null,
    source: "Frankfurter (ECB reference rates, api.frankfurter.dev)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

/** Currency words that appear as prose rather than ISO codes in questions. */
const CURRENCY_NAMES: Record<string, string> = {
  "us dollars": "USD",
  "us dollar": "USD",
  "u.s. dollars": "USD",
  dollar: "USD",
  dollars: "USD",
  euro: "EUR",
  euros: "EUR",
  "british pounds": "GBP",
  "british pound": "GBP",
  pounds: "GBP",
  sterling: "GBP",
  "japanese yen": "JPY",
  yen: "JPY",
  "canadian dollars": "CAD",
  "canadian dollar": "CAD",
  "swedish krona": "SEK",
  "swedish kronor": "SEK",
  krona: "SEK",
  "swiss francs": "CHF",
  "swiss franc": "CHF",
};

const NON_CURRENCY_WORDS = new Set(["A", "AN", "AND", "IN", "IS", "NOW", "OF", "THE", "TO", "RIGHT"]);

/** Longest names first, on word boundaries — "canadian dollars" must win over
 *  the bare word "dollar" it contains. */
const CURRENCY_NAME_ENTRIES = Object.entries(CURRENCY_NAMES).sort((a, b) => b[0].length - a[0].length);

/** Pull "how much is 100 US dollars in EUR" apart: amount, from, to. */
export function extractPair(text: string): { amount: number; from: string; to: string } | null {
  const lower = text.toLowerCase();
  const amountMatch = /\b(\d[\d,]*(?:\.\d+)?)\b/.exec(text.replace(/[,.](?=\d{3}\b)/g, "").replace(/,(\d)/, ".$1"));
  const amount = amountMatch ? Number(amountMatch[1]) : 1;
  let from: string | null = null;
  let to: string | null = null;
  for (const [name, code] of CURRENCY_NAME_ENTRIES) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!new RegExp(`\\b${escaped}\\b`).test(lower)) continue;
    if (from === null) from = code;
    else if (to === null && code !== from) to = code;
  }
  const caps = text.match(/\b[A-Z]{3}\b/g) ?? [];
  for (const w of caps) {
    if (NON_CURRENCY_WORDS.has(w)) continue;
    if (from === null) from = w;
    else if (to === null && w !== from) to = w;
  }
  if (from === null || to === null) return null;
  return { amount: Number.isFinite(amount) && amount > 0 ? amount : 1, from, to };
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = (url.searchParams.get("query") ?? url.searchParams.get("q") ?? "").trim();
  const fromParam = (url.searchParams.get("from_currency") ?? url.searchParams.get("from") ?? url.searchParams.get("base") ?? "")
    .trim()
    .toUpperCase();
  const toParam = (url.searchParams.get("to_currency") ?? url.searchParams.get("to") ?? url.searchParams.get("symbols") ?? "")
    .trim()
    .toUpperCase();
  const amountParam = Number(url.searchParams.get("amount") ?? "");

  const parsed = extractPair(query);
  const from = /^[A-Z]{3}$/.test(fromParam) ? fromParam : parsed?.from ?? null;
  const to = /^[A-Z]{3}$/.test(toParam) ? toParam : parsed?.to ?? null;
  const amount = Number.isFinite(amountParam) && amountParam > 0 ? amountParam : parsed?.amount ?? 1;

  if (!from || !to || from === to) {
    return NextResponse.json(
      answer({
        verdict: "pair_not_identified",
        confidence: 0.01,
        reason: "No from/to currency pair in the question — no conversion is guessed.",
      }),
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=600" } },
    );
  }

  let body: FxLatest;
  try {
    const res = await fetch(
      `${FX_URL}?${new URLSearchParams({ amount: String(amount), base: from, symbols: to })}`,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000), cache: "no-store" },
    );
    if (!res.ok) throw new Error(`Frankfurter HTTP ${res.status}`);
    body = (await res.json()) as FxLatest;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      answer({
        verdict: msg.includes("HTTP 404") ? "unsupported_currency_pair" : "upstream_error",
        from_currency: from,
        to_currency: to,
        amount,
        confidence: 0,
        reason: `The Frankfurter read failed (${msg}); no answer is guessed from a failed read.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const converted = body.rates?.[to];
  if (typeof converted !== "number" || !Number.isFinite(converted) || converted <= 0) {
    return NextResponse.json(
      answer({
        verdict: "unsupported_currency_pair",
        from_currency: from,
        to_currency: to,
        amount,
        confidence: 0.8,
        reason: `${from}/${to} is not carried by the ECB reference rates right now.`,
      }),
      { headers: { "Cache-Control": "public, s-maxage=300" } },
    );
  }

  const rate = amount > 0 ? Number((converted / amount).toFixed(8)) : null;
  const round = (n: number) => (n >= 1 ? Number(n.toFixed(6)) : Number(n.toPrecision(8)));
  const value = round(converted);
  return NextResponse.json(
    answer({
      available: true,
      verdict: "converted",
      from_currency: body.base ?? from,
      to_currency: to,
      amount: body.amount ?? amount,
      converted_amount: value,
      result: value,
      value,
      converted_value: value,
      rate,
      rate_date: body.date ?? null,
      confidence: 0.97,
      reason: `${body.amount ?? amount} ${from} = ${value} ${to} at the ECB reference rate (${body.date ?? "latest"}) via Frankfurter.`,
      answer: `${body.amount ?? amount} ${from} converts to ${value} ${to} at the ECB reference rate.`,
    }),
    { headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=3600" } },
  );
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-fx-convert", minerId: 6237, intents: ["CURRENCY_EXCHANGE_CONVERT"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);