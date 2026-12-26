import { NextRequest, NextResponse } from "next/server";
import { cached, jsonHeaders, param, getText } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — LOAN_INTEREST_RATE_QUOTE_GENERAL, keyless national
 * reference lending rates read from FRED's own CSV export endpoint
 * (fredgraph.csv — no API key, canonical Federal Reserve series):
 *
 * - prime_rate_pct        — Bank Prime Loan Rate (DPRIME, daily);
 * - mortgage_30y_apr_pct  — 30-Year Fixed Rate Mortgage Average (MORTGAGE30US,
 *                           weekly, Thursday);
 * - fed_funds_upper_pct   — Federal Funds Target Range Upper Limit (DFEDTARU);
 * - personal_loan_apr_pct — always null from this miner: no keyless
 *                           deterministic personal-loan quote source exists,
 *                           so it is answered as an honest negative and never
 *                           substituted with a spread guess.
 *
 * Each scored field carries its quote date. No region named serves the US
 * national reference rates (disclosed in the reason); a named non-US region
 * is region_not_supported, never substituted. A series that fails to parse
 * leaves its scored field null; if every series fails the answer is
 * upstream_error and verified is false.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const SOURCE = "FRED fredgraph CSV exports at fred.stlouisfed.org (keyless, no API key): DPRIME, MORTGAGE30US, DFEDTARU";

interface SeriesPoint { date: string; value: number }

interface SeriesResult { points: SeriesResultItem[] | null; error?: string }
interface SeriesResultItem { date: string; value: number }

interface LendingAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "ok" | "region_not_supported" | "upstream_error";
  slug: string;
  intent_served: string | null;
  region: string | null;
  rate_kind: string | null;
  prime_rate_pct: number | null;
  prime_rate_date: string | null;
  mortgage_30y_apr_pct: number | null;
  mortgage_30y_date: string | null;
  fed_funds_upper_pct: number | null;
  fed_funds_upper_date: string | null;
  personal_loan_apr_pct: number | null;
  confidence: number;
  reason: string;
  source: string;
  retrieved_at: string;
  answer: string | null;
}

const SERIES: Record<string, { id: string; field: "prime_rate_pct" | "mortgage_30y_apr_pct" | "fed_funds_upper_pct"; dateField: string; title: string }> = {
  prime: { id: "DPRIME", field: "prime_rate_pct", dateField: "prime_rate_date", title: "Bank Prime Loan Rate" },
  mortgage: { id: "MORTGAGE30US", field: "mortgage_30y_apr_pct", dateField: "mortgage_30y_date", title: "30-Year Fixed Rate Mortgage Average" },
  fed_funds: { id: "DFEDTARU", field: "fed_funds_upper_pct", dateField: "fed_funds_upper_date", title: "Federal Funds Target Range Upper Limit" },
};

function blank(): LendingAnswer {
  return {
    available: false,
    verified: false,
    label: "",
    verdict: "ok",
    slug: "nightshift-lending",
    intent_served: "LOAN_INTEREST_RATE_QUOTE_GENERAL",
    region: null,
    rate_kind: null,
    prime_rate_pct: null,
    prime_rate_date: null,
    mortgage_30y_apr_pct: null,
    mortgage_30y_date: null,
    fed_funds_upper_pct: null,
    fed_funds_upper_date: null,
    personal_loan_apr_pct: null,
    confidence: 0,
    reason: "",
    source: SOURCE,
    retrieved_at: new Date().toISOString(),
    answer: null,
  };
}

const LABELS: Record<LendingAnswer["verdict"], string> = {
  ok: "verified reference-rate read",
  region_not_supported: "region not supported",
  upstream_error: "upstream error",
};

function finish(partial: Partial<LendingAnswer>): LendingAnswer {
  const out = { ...blank(), ...partial };
  out.label = LABELS[out.verdict] ?? out.verdict;
  if (!out.answer && out.reason) out.answer = out.reason;
  return out;
}

/** fredgraph.csv body -> parsed points; "." rows and headers are skipped. */
function parseCsv(text: string): SeriesPoint[] {
  const points: SeriesPoint[] = [];
  for (const line of text.split("\n")) {
    const idx = line.indexOf(",");
    if (idx <= 0) continue;
    const date = line.slice(0, idx).trim();
    const rawValue = line.slice(idx + 1).trim();
    const value = Number(rawValue);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(value)) continue;
    points.push({ date, value });
  }
  return points;
}

async function readSeries(seriesId: string): Promise<SeriesResult> {
  return cached(`lending:series:${seriesId}`, 900_000, async (): Promise<SeriesResult> => {
    try {
      const text = await getText(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${seriesId}`, 9_000);
      const points = parseCsv(text);
      if (points.length === 0) return { points: null, error: `${seriesId} CSV parsed but contained no dated numeric rows` };
      return { points };
    } catch (err) {
      return { points: null, error: `${seriesId} fetch failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  });
}

/** last + previous parse of a series, for "unchanged since" context. */
function lastTwo(result: SeriesResult): SeriesResultItem[] | null {
  return result.points && result.points.length > 0 ? result.points.slice(-2) : null;
}

function fmtDate(date: string | null): string {
  if (!date) return "";
  const [y, m, d] = date.split("-");
  return `${y}-${m}-${d}`;
}

export async function serve(p: LendingParams): Promise<LendingAnswer> {
  const text = `${p.query} ${p.region}`.trim().toLowerCase();

  // Region: only the US national reference series are served. A named
  // non-US region is an honest negative — euro-area or UK rates are never
  // substituted with US numbers.
  const regionParam = (p.region || "").trim().toLowerCase();
  const REGION_WORDS: Record<string, "us" | "non-us"> = {
    us: "us", usa: "us", "u.s.": "us", "united states": "us", america: "us", american: "us", usd: "us", federal: "us", "us national": "us", national: "us",
    eu: "non-us", "euro area": "non-us", eurozone: "non-us", europe: "non-us", ecb: "non-us", eura: "non-us", eur: "non-us",
    uk: "non-us", britain: "non-us", "united kingdom": "non-us", gbp: "non-us", england: "non-us", boe: "non-us",
    japan: "non-us", jp: "non-us", jpy: "non-us", boj: "non-us", china: "non-us", cn: "non-us", cny: "non-us", canada: "non-us", cad: "non-us", australia: "non-us", aud: "non-us", india: "non-us", germany: "non-us", france: "non-us", brazil: "non-us", mexico: "non-us", nigeria: "non-us", kenya: "non-us", "south africa": "non-us", singapore: "non-us", switzerland: "non-us", sweden: "non-us", norway: "non-us",
  };
  let region: "us" | "non-us" | null = null;
  if (regionParam) {
    region = REGION_WORDS[regionParam] ?? "non-us";
  } else {
    for (const [word, mapped] of Object.entries(REGION_WORDS)) {
      if (text.includes(word)) { region = mapped; break; }
    }
  }
  if (region === "non-us") {
    return finish({ verdict: "region_not_supported", region: regionParam || null, confidence: 0.01,
      reason: `Only the US national reference rates are served (prime, 30-year fixed mortgage, federal funds target — FRED). "${regionParam || "the named region"}" has no keyless deterministic source here, and US numbers are never substituted for another region.` });
  }
  const regionNote = region === "us" ? "the US national reference rates" : "the US national reference rates (no region named — disclosed, not assumed to match the caller's market)";

  // Rate kind: prime / mortgage / fed_funds / personal, else aggregate all.
  let kinds = ["prime", "mortgage", "fed_funds"];
  let rateKind = "aggregate";
  const kindParam = (p.rate || p.rate_kind || "").trim().toLowerCase();
  if (kindParam) {
    if (kindParam.includes("prime")) { kinds = ["prime"]; rateKind = "prime"; }
    else if (kindParam.includes("mortgage") || kindParam.includes("home loan") || kindParam.includes("housing")) { kinds = ["mortgage"]; rateKind = "mortgage"; }
    else if (kindParam.includes("fed") || kindParam.includes("fomc") || kindParam.includes("policy")) { kinds = ["fed_funds"]; rateKind = "fed_funds"; }
    else if (kindParam.includes("personal") || kindParam.includes("consumer")) { kinds = []; rateKind = "personal"; }
  } else {
    const t = text;
    if (t.includes("personal loan") || t.includes("consumer loan")) { kinds = []; rateKind = "personal"; }
    else if (t.includes("mortgage") || t.includes("home loan")) { kinds = ["mortgage"]; rateKind = "mortgage"; }
    else if (t.includes("prime")) { kinds = ["prime"]; rateKind = "prime"; }
  }

  const out: LendingAnswer = blank();
  out.available = true;
  out.region = region === "us" || regionParam ? (regionParam || "us") : null;
  out.rate_kind = rateKind;

  if (rateKind === "personal") {
    const personal = finish({ ...out,
      reason: `No keyless deterministic personal-loan quote source exists (lender quote APIs are keyed and non-canonical), so personal_loan_apr_pct is null — an honest negative, never a spread guess. Context: ${regionNote} remain served under their own rate_kind.` });
    personal.label = "no keyless source";
    return personal;
  }

  // All series fetch in parallel — three sequential FRED reads can breach
  // the function's 30s wall; three parallel reads with a 9s timeout each
  // cannot.
  const wanted = ["prime", "mortgage", "fed_funds"] as const;
  const settled = await Promise.all(
    wanted.map((kind) => (kinds.includes(kind) ? readSeries(SERIES[kind].id) : Promise.resolve({ points: null } as SeriesResult))),
  );
  const results: Record<string, SeriesResult> = {};
  wanted.forEach((kind, i) => { results[kind] = settled[i]; });

  const errors: string[] = [];
  for (const kind of kinds) {
    const def = SERIES[kind];
    const tail = lastTwo(results[kind]);
    if (!tail) {
      if (results[kind].error) errors.push(results[kind].error!);
      continue;
    }
    const last = tail[tail.length - 1];
    out[def.field] = last.value as number;
    (out as unknown as Record<string, unknown>)[def.dateField] = last.date;
    if (tail.length === 2 && tail[0].value === last.value) {
      out.reason += `${def.title}: ${last.value}% (unchanged at ${fmtDate(last.date)}; previous reading ${tail[0].value}% on ${fmtDate(tail[0].date)}). `;
    } else if (tail.length === 2) {
      out.reason += `${def.title}: ${last.value}% at ${fmtDate(last.date)} (previous reading ${tail[0].value}% on ${fmtDate(tail[0].date)}). `;
    } else {
      out.reason += `${def.title}: ${last.value}% at ${fmtDate(last.date)}. `;
    }
  }

  const served = kinds.filter((k) => out[SERIES[k].field] !== null);
  if (served.length === 0) {
    return finish({ ...out, verdict: "upstream_error", confidence: 0,
      reason: errors.length > 0 ? `${errors.join("; ")}; no rate is guessed from a failed read.` : `No requested series could be read; no rate is guessed.` });
  }

  out.verified = true;
  out.confidence = served.length === kinds.length ? 0.95 : 0.8;
  const bits: string[] = [];
  if (out.prime_rate_pct !== null) bits.push(`prime ${out.prime_rate_pct}%`);
  if (out.mortgage_30y_apr_pct !== null) bits.push(`30-year fixed mortgage ${out.mortgage_30y_apr_pct}%`);
  if (out.fed_funds_upper_pct !== null) bits.push(`fed funds target upper ${out.fed_funds_upper_pct}%`);
  out.reason = `${regionNote.charAt(0).toUpperCase() + regionNote.slice(1)} read live from FRED: ${bits.join(", ")}. Personal-loan quotes carry no keyless deterministic source and stay null. ${errors.length > 0 ? `Unread series: ${errors.join("; ")}.` : ""}`.trim();
  out.answer = `${bits.join(", ")} — US national reference rates read live from FRED (keyless).`;
  return finish(out);
}

interface LendingParams { query: string; region: string; rate: string; rate_kind: string; intent: string }

export async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const p: LendingParams = {
    intent: param(url, ["intent"]),
    query: param(url, ["query", "q"]),
    region: param(url, ["region", "country"]),
    rate: param(url, ["rate", "rate_kind", "kind"]),
    rate_kind: param(url, ["rate_kind"]),
  };
  const out = await serve(p);
  return NextResponse.json(out, { headers: jsonHeaders(600, 900) });
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
export const GET = minerRoute(
  {
    slug: "nightshift-lending",
    minerId: 0, // assigned at registration
    intents: ["LOAN_INTEREST_RATE_QUOTE_GENERAL"],
  },
  handle,
);

/** Hermetic test seam. */
export const __lendingInternalsForTests = { serve, parseCsv, readSeries };
