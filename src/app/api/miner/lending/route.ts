import { NextRequest, NextResponse } from "next/server";
import { cached, jsonHeaders, param, getText, getJson } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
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

const SOURCE = "Federal Reserve H.15 release, Freddie Mac PMMS survey CSV, NY Fed EFFR API (all keyless); FRED fredgraph CSV as fallback";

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
  // LOAN_INTEREST_RATE_QUOTE_GENERAL's published contract: the request
  // builder names the published rate (`rate`) and the evaluator grades
  // `rate_pct` — that rate's current value in percent.
  rate_pct: number | null;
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
    rate_pct: null,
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
      return { points: points.slice(-5) };
    } catch (err) {
      return { points: null, error: `${seriesId} fetch failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  });
}

const MONTHS: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };

/**
 * Primary readers — US-official, keyless, and datacenter-friendly. FRED
 * (the fallback below) blackholes requests from some cloud egress ranges
 * even with a browser UA, so the primaries are never FRED.
 */

/** Federal Reserve H.15 release — Bank prime loan row, daily Mon-Fri cells. */
async function readPrimeH15(): Promise<SeriesResult> {
  try {
    const html = await getText("https://www.federalreserve.gov/releases/h15/", 9_000);
    const dates = new Map<string, string>();
    for (const m of html.matchAll(/id="(col[0-9])" class="colhead">\s*(\d{4})<br>([A-Za-z]{3})<br>(\d{1,2})\s*</g)) {
      const mon = MONTHS[m[3]];
      if (mon) dates.set(m[1], `${m[2]}-${mon}-${m[4].padStart(2, "0")}`);
    }
    const rowM = /Bank prime loan[\s\S]{0,400}?<\/th>([\s\S]*?)<\/tr>/.exec(html);
    if (!rowM || dates.size === 0) return { points: null, error: "H.15 parsed but the Bank prime loan row or its date headers were not found" };
    const points: SeriesPoint[] = [];
    for (const cell of rowM[1].matchAll(/headers="[^"]*col([0-9])"[^>]*>&nbsp;([\d.]+)&nbsp;</g)) {
      const date = dates.get(`col${cell[1]}`);
      if (date) points.push({ date, value: Number(cell[2]) });
    }
    if (points.length === 0) return { points: null, error: "H.15 Bank prime loan row carried no numeric cells" };
    return { points: points.slice(-5) };
  } catch (err) {
    return { points: null, error: `H.15 fetch failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Freddie Mac PMMS weekly survey CSV — pmms30 column, M/D/YYYY dates. */
async function readMortgagePmms(): Promise<SeriesResult> {
  try {
    const text = await getText("https://www.freddiemac.com/pmms/docs/PMMS_history.csv", 9_000);
    const points: SeriesPoint[] = [];
    for (const line of text.split("\n")) {
      const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}),([\d.]+)/.exec(line.trim());
      if (!m) continue;
      const value = Number(m[4]);
      if (!Number.isFinite(value)) continue;
      points.push({ date: `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`, value });
    }
    if (points.length === 0) return { points: null, error: "PMMS CSV parsed but carried no pmms30 rows" };
    return { points: points.slice(-5) };
  } catch (err) {
    return { points: null, error: `PMMS fetch failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** NY Fed EFFR API — targetRateTo is the federal funds target range upper limit. */
async function readFedFundsNy(): Promise<SeriesResult> {
  try {
    const data = await getJson<{ refRates?: Array<{ effectiveDate?: string; targetRateTo?: number | null }> }>(
      "https://markets.newyorkfed.org/api/rates/unsecured/effr/last/10.json", 9_000);
    const rows = (data.refRates ?? [])
      .filter((r) => typeof r.targetRateTo === "number" && typeof r.effectiveDate === "string")
      .map((r) => ({ date: r.effectiveDate as string, value: r.targetRateTo as number }))
      // The API returns rows newest-first; every reader hands back ascending
      // points so lastTwo() always compares against the true previous day.
      .sort((a, b) => a.date.localeCompare(b.date));
    if (rows.length === 0) return { points: null, error: "NY Fed EFFR API returned no target-range rows" };
    return { points: rows.slice(-5) };
  } catch (err) {
    return { points: null, error: `NY Fed fetch failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Primary → FRED fallback, each step cached. */
async function readPrime(): Promise<SeriesResult> {
  const h15 = await cached("lending:prime:h15", 900_000, readPrimeH15);
  if (h15.points) return h15;
  const fred = await readSeries("DPRIME");
  return fred.points ? fred : { points: null, error: `${h15.error}; ${fred.error}` };
}

async function readMortgage(): Promise<SeriesResult> {
  const pmms = await cached("lending:mortgage:pmms", 900_000, readMortgagePmms);
  if (pmms.points) return pmms;
  const fred = await readSeries("MORTGAGE30US");
  return fred.points ? fred : { points: null, error: `${pmms.error}; ${fred.error}` };
}

async function readFedFunds(): Promise<SeriesResult> {
  const ny = await cached("lending:fedfunds:ny", 900_000, readFedFundsNy);
  if (ny.points) return ny;
  const fred = await readSeries("DFEDTARU");
  return fred.points ? fred : { points: null, error: `${ny.error}; ${fred.error}` };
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

  // All three rates fetch in parallel — each through its official primary
  // source with a FRED fallback, never three sequential reads.
  const wanted = ["prime", "mortgage", "fed_funds"] as const;
  const readers: Record<(typeof wanted)[number], () => Promise<SeriesResult>> = { prime: readPrime, mortgage: readMortgage, fed_funds: readFedFunds };
  const settled = await Promise.all(
    wanted.map((kind) => (kinds.includes(kind) ? readers[kind]() : Promise.resolve({ points: null } as SeriesResult))),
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
  // The intent's scored read: the value of the rate the request named. When
  // the request named none, a single served series is the answer.
  const requestedField =
    rateKind === "prime" ? "prime_rate_pct"
    : rateKind === "mortgage" ? "mortgage_30y_apr_pct"
    : rateKind === "fed_funds" ? "fed_funds_upper_pct"
    : rateKind === "personal" ? "personal_loan_apr_pct"
    : served.length === 1 ? SERIES[served[0]].field
    : null;
  if (requestedField) {
    const v = (out as unknown as Record<string, number | null>)[requestedField];
    out.rate_pct = typeof v === "number" ? v : null;
  }
  const bits: string[] = [];
  if (out.prime_rate_pct !== null) bits.push(`prime ${out.prime_rate_pct}%`);
  if (out.mortgage_30y_apr_pct !== null) bits.push(`30-year fixed mortgage ${out.mortgage_30y_apr_pct}%`);
  if (out.fed_funds_upper_pct !== null) bits.push(`fed funds target upper ${out.fed_funds_upper_pct}%`);
  out.reason = `${regionNote.charAt(0).toUpperCase() + regionNote.slice(1)} read live from their official sources (Fed H.15, Freddie Mac PMMS, NY Fed; FRED fallback): ${bits.join(", ")}. Personal-loan quotes carry no keyless deterministic source and stay null. ${errors.length > 0 ? `Unread series: ${errors.join("; ")}.` : ""}`.trim();
  out.answer = `${bits.join(", ")} — US national reference rates read live from official keyless sources.`;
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
const route = minerRoute(
  {
    slug: "nightshift-lending",
    minerId: 0, // assigned at registration
    intents: ["LOAN_INTEREST_RATE_QUOTE_GENERAL"],
  },
  handle,
);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);
/** Hermetic test seam. */
export const __lendingInternalsForTests = { serve, parseCsv, readSeries };
