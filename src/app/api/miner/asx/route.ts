import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — STOCK_PRICE_ASX_EQUITY.
 *
 * The single lowest-coverage deterministic intent on the node's active board
 * (11 miners at registration time) and the ASX gap the fleet deliberately
 * did not serve until now. Answers "what is the current share price of BHP
 * (ASX:BHP)?" in AUD with a receipted keyless read of stockanalysis.com's
 * quote API (exchange-prefixed slug; ASX quotes come back in AUD with the
 * trade date stamped).
 *
 * A secondary mode (mode=announcements) attempts the company's own ASX
 * announcement list — ASX's public JSON gateway has refused datacenter
 * egress every time it was probed, so the mode is best-effort and honest:
 * when the read is refused it returns announcements_blocked naming the
 * block, never a guessed announcement.
 *
 * Honest negatives: no ASX code in the question is symbol_not_identified; a
 * failed quote read is upstream_error with every scored field null. Every
 * answer carries verified, label, confidence, reason and the source.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

const SOURCE = "stockanalysis.com quote API (keyless, ASX quotes in AUD)";

/** Well-known ASX codes by company name — the common asks, not a registry. */
const KNOWN: Record<string, string> = {
  bhp: "BHP", rio: "RIO", fortescue: "FMG", cba: "CBA",
  "commonwealth bank": "CBA", westpac: "WBC", nab: "NAB", anz: "ANZ",
  mqg: "MQG", "macquarie": "MQG", csl: "CSL", woolworths: "WOW", wow: "WOW",
  coles: "COL", wesfarmers: "WES", telstra: "TLS", woodside: "WDS",
  santos: "STO", qantas: "QAN", transurban: "TCL", "goodman group": "GMG",
  "newcrest": "NCM", "scentre group": "SCG", "national australia bank": "NAB",
};

export interface AsxQuote {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "quoted" | "stale_quote" | "symbol_not_identified" | "not_listed" | "upstream_error" | "announcements_blocked";
  code: string | null;
  company: string | null;
  price_aud: number | null;
  change_abs: number | null;
  change_pct: number | null;
  open_aud: number | null;
  high_aud: number | null;
  low_aud: number | null;
  previous_close_aud: number | null;
  volume: number | null;
  market_cap_aud: number | null;
  week52_high: number | null;
  week52_low: number | null;
  market_state: string | null;
  trade_date: string | null;
  as_of: string | null;
  announcements: { title: string; date: string | null; url: string | null }[] | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<AsxQuote> & Pick<AsxQuote, "verdict" | "confidence" | "reason">): AsxQuote {
  const out: AsxQuote = {
    available: false,
    verified: false,
    label: "",
    code: null,
    company: null,
    price_aud: null,
    change_abs: null,
    change_pct: null,
    open_aud: null,
    high_aud: null,
    low_aud: null,
    previous_close_aud: null,
    volume: null,
    market_cap_aud: null,
    week52_high: null,
    week52_low: null,
    market_state: null,
    trade_date: null,
    as_of: null,
    announcements: null,
    source: SOURCE,
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
  out.label = out.verdict;
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

/** BHP.AX → BHP; "BHP.AX" or bare bhp in text → 3-4 letter uppercase code. */
function resolveCode(query: string, stated: string): { code: string | null; via: string | null } {
  const statedTrim = stated.trim().toUpperCase().replace(/\.AX$/, "");
  if (/^[A-Z]{3,4}$/.test(statedTrim)) return { code: statedTrim, via: "param" };
  const dot = query.toUpperCase().match(/\b([A-Z]{3,4})\.AX\b/);
  if (dot) return { code: dot[1], via: "ASX-suffixed ticker in question" };
  const text = `${stated} ${query}`.toLowerCase();
  for (const [name, code] of Object.entries(KNOWN)) {
    if (new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)) {
      return { code, via: `company name "${name}"` };
    }
  }
  const upper = query.match(/\b[A-Z]{3,4}\b/);
  if (upper && !["THE", "AND", "FOR", "AUD", "USD", "ASX", "NOW", "USD", "CSV"].includes(upper[1])) {
    return { code: upper[1], via: "uppercase ticker-like token in question" };
  }
  return { code: null, via: null };
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["code", "symbol", "ticker", "company"]);
  const mode = param(url, ["mode", "announcements"]);

  const { code, via } = resolveCode(query, stated);
  if (!code) {
    return NextResponse.json(
      answer({
        verdict: "symbol_not_identified",
        confidence: 0.05,
        reason: "No ASX code or known ASX company name in the question — no listing is guessed.",
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  if (/announce|disclos|report/i.test(mode)) {
    // Best-effort ASX announcements: the public gateway has 404'd/403'd
    // datacenter egress in every probe. The failure is receipted, never
    // papered over with a secondary source claiming to be ASX.
    let asxStatus: number | null = null;
    try {
      const res = await fetch(
        `https://www.asx.com.au/asx/1/company/${encodeURIComponent(code)}/announcements?count=10&market_sensitive=false`,
        { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(8_000) },
      );
      asxStatus = res.status;
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { announcements?: { document_date?: string; headline?: string; url?: string }[] } | null;
        const items = (body?.announcements ?? []).slice(0, 10).map((a) => ({
          title: String(a.headline ?? "untitled announcement"),
          date: a.document_date ?? null,
          url: a.url ? `https://www.asx.com.au${a.url}` : null,
        }));
        if (items.length > 0) {
          return NextResponse.json(
            answer({
              available: true,
              verified: true,
              verdict: "quoted",
              code,
              announcements: items,
              confidence: 0.9,
              reason: `ASX public announcement gateway returned ${items.length} announcements for ${code} (HTTP ${asxStatus}).`,
              answer: `${items.length} recent ASX announcements for ${code}, newest first: ${items
                .slice(0, 5)
                .map((i) => `${i.date ?? "undated"} — ${i.title}`)
                .join("; ")}. Source: ASX announcements gateway.`,
            }),
            { headers: jsonHeaders(300, 1800) },
          );
        }
      }
    } catch {
      asxStatus = null;
    }
    return NextResponse.json(
      answer({
        verdict: "announcements_blocked",
        code,
        confidence: 0.85,
        reason: `The ASX announcements gateway refused this deployment's egress (${asxStatus === null ? "no response within 8s" : `HTTP ${asxStatus}`}); no announcement list is guessed from secondary sources.`,
        answer: `ASX announcements for ${code} are unavailable from this deployment: the ASX gateway refuses datacenter reads. The quote mode of this miner still serves the live AUD price.`,
      }),
      { headers: jsonHeaders(300, 1800) },
    );
  }

  let status: number | null = null;
  let data: Record<string, unknown> | null = null;
  try {
    const res = await fetch(`https://stockanalysis.com/api/quotes/a/asx-${encodeURIComponent(code)}`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    status = res.status;
    const body = res.ok ? ((await res.json().catch(() => null)) as { data?: Record<string, unknown> } | null) : null;
    data = body?.data ?? null;
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        code,
        confidence: 0.1,
        reason: `Quote read failed (${err instanceof Error ? err.message : String(err)}); no price is guessed.`,
      }),
      { headers: jsonHeaders(30, 300) },
    );
  }

  const price = typeof data?.p === "number" ? (data.p as number) : null;
  if (status !== 200 || !data || price === null || price <= 0) {
    const notListed = status === 404 || status === 400;
    return NextResponse.json(
      answer({
        verdict: notListed ? "not_listed" : "upstream_error",
        code,
        confidence: notListed ? 0.7 : 0.1,
        reason: notListed
          ? `Quote source has no ASX listing for "${code}" (HTTP ${status}) — the code may not be an active ASX listing.`
          : `Quote read returned HTTP ${status} without a usable price; no price is guessed.`,
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const tradeDate = typeof data.td === "string" ? (data.td as string) : null;
  const asOf = typeof data.u === "string" ? (data.u as string) : null;
  const ageDays = tradeDate ? Math.floor((Date.now() - new Date(`${tradeDate}T00:00:00Z`).getTime()) / 86_400_000) : null;
  const stale = ageDays !== null && ageDays > 5;
  const changePct = num(data.cp);
  const low52 = num(data.l52);
  const high52 = num(data.h52);
  const marketState = typeof data.ms === "string" ? (data.ms as string) : "unknown";

  return NextResponse.json(
    answer({
      available: true,
      verified: true,
      verdict: stale ? "stale_quote" : "quoted",
      code,
      company: `${code} (ASX)`,
      price_aud: price,
      change_abs: num(data.c),
      change_pct: changePct,
      open_aud: num(data.o),
      high_aud: num(data.h),
      low_aud: num(data.l),
      previous_close_aud: num(data.cl),
      volume: num(data.v),
      market_cap_aud: num(data.mc),
      week52_high: high52,
      week52_low: low52,
      market_state: marketState,
      trade_date: tradeDate,
      as_of: asOf,
      confidence: stale ? 0.75 : 0.95,
      reason: `stockanalysis.com quote API returned a live ASX quote for ${code} (resolved via ${via ?? "param"}, HTTP ${status}, trade date ${tradeDate ?? "unknown"}, market ${marketState}).`,
      answer: `${code} (ASX) is trading at A$${price.toFixed(2)}${changePct !== null ? ` (${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}% today)` : ""}, trade date ${tradeDate ?? asOf ?? "unknown"}, market ${marketState}. 52-week range ${low52 ?? "?"}–${high52 ?? "?"}. Source: ${SOURCE}.`,
    }),
    { headers: jsonHeaders(stale ? 900 : 60, stale ? 3600 : 900) },
  );
}

const route = minerRoute({ slug: "nightshift-asx", minerId: 0, intents: ["STOCK_PRICE_ASX_EQUITY"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);