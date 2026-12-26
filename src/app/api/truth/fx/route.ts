import { NextRequest, NextResponse } from "next/server";
import { getAllow404, jsonHeaders } from "@/lib/minerx";

/**
 * FX_NOW_SEK truth source — evaluation material, not a miner route.
 *
 * "How many SEK does one US dollar buy?" → the ECB's own euro foreign-exchange
 * reference rate, read keyless from Frankfurter (which serves the ECB feed
 * unchanged). One source and one rule, no fallback and no cross-check, so the
 * reference never depends on which feed answered: rate = rates[SEK] from
 * base=USD, i.e. how many of the currency one US dollar buys — exactly the
 * intent's scored field. Rates publish ~16:00 CET on TARGET business days;
 * rate_date names the day the reference was set. A currency the ECB does not
 * publish answers 404, a malformed code 400 (checked locally before the
 * upstream is touched), an unreachable upstream 503. The node drops all three.
 *
 * The identical contract also exists as a Python function for the
 * adversarialeval site (site/api/truth_fxsek.py in the PR kit,
 * download/fx-sek-truth-source/); this route hosts it on the deployment we
 * control so the upload can happen now. Shares no code with nightshift-fx.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const API = "https://api.frankfurter.dev/v1/latest?base=USD&symbols=";
const DOC =
  "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html";
const CODE = /^[A-Z]{3}$/;

interface FrankfurterBody {
  base?: string;
  date?: string;
  rates?: Record<string, number>;
}

interface TruthAnswer {
  currency: string;
  rate: number;
  rate_date: string | null;
  source: string;
  source_url: string;
  fetched_at: string;
}

export async function lookup(code: string): Promise<{ status: number; obj: TruthAnswer | { error: string } }> {
  const { status, body } = await getAllow404<FrankfurterBody>(`${API}${encodeURIComponent(code)}`, 8_000);
  if (status === 404) {
    return { status: 404, obj: { error: `${code} is not a currency the ECB publishes` } };
  }
  const rate = body?.rates?.[code];
  if (typeof rate !== "number" || rate <= 0) {
    return { status: 503, obj: { error: `Frankfurter answered HTTP ${status} or published no rate for ${code}` } };
  }
  return {
    status: 200,
    obj: {
      currency: code,
      rate: Math.round(rate * 1e6) / 1e6,
      rate_date: body?.date ?? null,
      source: "ECB euro foreign-exchange reference rate via Frankfurter (USD base)",
      source_url: DOC,
      fetched_at: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    },
  };
}

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const raw = (q.get("currency") || q.get("code") || "").trim().toUpperCase();
  if (!CODE.test(raw)) {
    return NextResponse.json({ error: "give ?currency=<3-letter code>, e.g. SEK" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const { status, obj } = await lookup(raw);
  return NextResponse.json(obj, { status, headers: status === 200 ? jsonHeaders(60, 300) : { "Cache-Control": "no-store" } });
}
