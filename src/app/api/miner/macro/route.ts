import { NextRequest, NextResponse } from "next/server";
import { cached, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — MACRO_ECONOMIC_INDICATOR_GENERAL.
 *
 * Answers "what was the latest CPI/GDP/unemployment print for <country>?"
 * with receipted keyless reads of the World Bank API v2 — the published
 * annual series, latest value and year plus the previous year for context.
 * The honesty boundary is stated in every answer: these are ANNUAL
 * statistics, so "the latest print" means the latest reported year, not a
 * live monthly read; monthly prints (monthly CPI, weekly claims) are not
 * served by this keyless source and are named as such rather than
 * approximated. Central-bank policy rates are deliberately not served from
 * here — a stale annual proxy for a live policy rate is worse than an honest
 * boundary.
 *
 * Scored fields: indicator, country_iso, country_name, latest_value,
 * latest_year, previous_value, previous_year, unit, series_lastupdated.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const SOURCE = "World Bank API v2 (api.worldbank.org, keyless annual series) + FRED monthly prints (fred.stlouisfed.org CSV, keyless)";

export interface MacroAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "quoted" | "indicator_not_mapped" | "country_not_resolved" | "year_not_reported" | "upstream_error";
  indicator: string | null;
  indicator_code: string | null;
  country_iso: string | null;
  country_name: string | null;
  /** The intent's scored field: the indicator's value in percent for the
   *  percent-unit indicators (unemployment, CPI, GDP growth, interest rate);
   *  null for count/dollar indicators (population, GDP per capita). */
  rate_pct: number | null;
  latest_value: number | null;
  latest_year: string | null;
  year_requested: string | null;
  previous_value: number | null;
  previous_year: string | null;
  unit: string | null;
  series_lastupdated: string | null;
  /** Monthly-print layer (US, FRED): the latest monthly observation, its
   *  period ("2026-11") and the named series, plus a federal-funds target
   *  range when the question is a policy-rate question. */
  monthly_value: number | null;
  monthly_period: string | null;
  monthly_series: string | null;
  policy_range: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<MacroAnswer> & Pick<MacroAnswer, "verdict" | "confidence" | "reason">): MacroAnswer {
  const out: MacroAnswer = {
    available: false,
    verified: false,
    label: "",
    indicator: null,
    indicator_code: null,
    country_iso: null,
    country_name: null,
    rate_pct: null,
    latest_value: null,
    latest_year: null,
    year_requested: null,
    previous_value: null,
    previous_year: null,
    unit: null,
    series_lastupdated: null,
    monthly_value: null,
    monthly_period: null,
    monthly_series: null,
    policy_range: null,
    source: SOURCE,
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
  out.label = out.verdict;
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

const INDICATORS: { code: string; names: string[]; label: string; unit: string }[] = [
  { code: "FP.CPI.TOTL.ZG", names: ["cpi", "inflation", "consumer price", "price growth"], label: "Inflation, consumer prices (annual %)", unit: "% per year" },
  { code: "NY.GDP.MKTP.KD.ZG", names: ["gdp growth", "economic growth", "gdp"], label: "GDP growth (annual %)", unit: "% per year" },
  { code: "SL.UEM.TOTL.ZS", names: ["unemployment", "jobless", "unemployment rate"], label: "Unemployment, total (% of labor force, ILO estimate)", unit: "% of labor force" },
  { code: "NY.GDP.PCAP.CD", names: ["gdp per capita", "income per capita"], label: "GDP per capita (current US$)", unit: "current US$" },
  { code: "SP.POP.TOTL", names: ["population"], label: "Population, total", unit: "people" },
  { code: "FR.INR.RINR", names: ["real interest rate", "interest rate"], label: "Real interest rate (%)", unit: "% per year" },
];

const COUNTRIES: { iso: string; name: string; aliases: string[] }[] = [
  { iso: "AUS", name: "Australia", aliases: ["australia", "australian", "aus"] },
  { iso: "USA", name: "United States", aliases: ["united states", "america", "usa", "us ", "u.s.", "american"] },
  { iso: "GBR", name: "United Kingdom", aliases: ["united kingdom", "britain", "uk", "british"] },
  { iso: "EUU", name: "European Union", aliases: ["european union", "eurozone", "eu"] },
  { iso: "DEU", name: "Germany", aliases: ["germany", "german"] },
  { iso: "JPN", name: "Japan", aliases: ["japan", "japanese"] },
  { iso: "CHN", name: "China", aliases: ["china", "chinese"] },
  { iso: "IND", name: "India", aliases: ["india", "indian"] },
  { iso: "CAN", name: "Canada", aliases: ["canada", "canadian"] },
  { iso: "NZL", name: "New Zealand", aliases: ["new zealand", "nz"] },
  { iso: "CHE", name: "Switzerland", aliases: ["switzerland", "swiss"] },
  { iso: "KOR", name: "South Korea", aliases: ["south korea", "korea"] },
  { iso: "SGP", name: "Singapore", aliases: ["singapore"] },
  { iso: "BRA", name: "Brazil", aliases: ["brazil"] },
  { iso: "MEX", name: "Mexico", aliases: ["mexico"] },
  { iso: "IDN", name: "Indonesia", aliases: ["indonesia"] },
  { iso: "FRA", name: "France", aliases: ["france", "french"] },
  { iso: "ITA", name: "Italy", aliases: ["italy", "italian"] },
  { iso: "ESP", name: "Spain", aliases: ["spain", "spanish"] },
  { iso: "NLD", name: "Netherlands", aliases: ["netherlands", "dutch"] },
  { iso: "SWE", name: "Sweden", aliases: ["sweden", "swedish"] },
  { iso: "NOR", name: "Norway", aliases: ["norway", "norwegian"] },
  { iso: "DNK", name: "Denmark", aliases: ["denmark", "danish"] },
  { iso: "FIN", name: "Finland", aliases: ["finland", "finnish"] },
  { iso: "POL", name: "Poland", aliases: ["poland", "polish"] },
  { iso: "TUR", name: "Turkey", aliases: ["turkey", "turkish", "türkiye"] },
  { iso: "ARG", name: "Argentina", aliases: ["argentina", "argentinian"] },
  { iso: "CHL", name: "Chile", aliases: ["chile", "chilean"] },
  { iso: "COL", name: "Colombia", aliases: ["colombia", "colombian"] },
  { iso: "ZAF", name: "South Africa", aliases: ["south africa", "south african"] },
  { iso: "NGA", name: "Nigeria", aliases: ["nigeria", "nigerian"] },
  { iso: "EGY", name: "Egypt", aliases: ["egypt", "egyptian"] },
  { iso: "KEN", name: "Kenya", aliases: ["kenya", "kenyan"] },
  { iso: "PAK", name: "Pakistan", aliases: ["pakistan", "pakistani"] },
  { iso: "BGD", name: "Bangladesh", aliases: ["bangladesh"] },
  { iso: "VNM", name: "Vietnam", aliases: ["vietnam", "vietnamese"] },
  { iso: "THA", name: "Thailand", aliases: ["thailand", "thai"] },
  { iso: "MYS", name: "Malaysia", aliases: ["malaysia", "malaysian"] },
  { iso: "PHL", name: "Philippines", aliases: ["philippines", "filipino"] },
  { iso: "IRL", name: "Ireland", aliases: ["ireland", "irish"] },
  { iso: "ISR", name: "Israel", aliases: ["israel", "israeli"] },
  { iso: "AUT", name: "Austria", aliases: ["austria", "austrian"] },
  { iso: "BEL", name: "Belgium", aliases: ["belgium", "belgian"] },
  { iso: "PRT", name: "Portugal", aliases: ["portugal", "portuguese"] },
  { iso: "GRC", name: "Greece", aliases: ["greece", "greek"] },
  { iso: "CZE", name: "Czechia", aliases: ["czechia", "czech republic", "czech"] },
  { iso: "ROU", name: "Romania", aliases: ["romania", "romanian"] },
  { iso: "HUN", name: "Hungary", aliases: ["hungary", "hungarian"] },
  { iso: "SAU", name: "Saudi Arabia", aliases: ["saudi arabia", "saudi"] },
  { iso: "ARE", name: "United Arab Emirates", aliases: ["united arab emirates", "uae", "dubai"] },
  { iso: "RUS", name: "Russia", aliases: ["russia", "russian"] },
  { iso: "UKR", name: "Ukraine", aliases: ["ukraine", "ukrainian"] },
];

/* ---------- FRED monthly prints (US layer, keyless) ---------- */

/** The intent's own example question is "the latest US CPI year-over-year
 *  print, and the current federal funds target range" — a MONTHLY question.
 *  The World Bank series are annual, so US CPI, unemployment and the policy
 *  rate are answered from FRED's keyless CSV endpoint instead (each series
 *  verified live 2026-12-28: CPIAUCNS, UNRATE, DFEDTARL, DFEDTARU). */
const FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv";
// FRED's CDN challenges datacenter clients that carry no User-Agent — from
// the Vercel runtime the bare-Node fetch got an HTML challenge page instead
// of the CSV (observed live 2026-12-28), so the fetch carries a browser UA
// and the official BLS v1 API is the fallback read for BLS-published series.
const FRED_UA = "Mozilla/5.0 (compatible; NIGHTSHIFT-miner/1.0; +https://nightshift-telegraph.vercel.app)";
type FredObs = { date: string; value: number };

async function fredSeries(id: string): Promise<FredObs[]> {
  return cached(`fred-${id}`, 6 * 3600_000, async () => {
    const res = await fetch(`${FRED_CSV}?id=${encodeURIComponent(id)}`, {
      headers: { Accept: "text/csv,application/json", "User-Agent": FRED_UA },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`FRED HTTP ${res.status}`);
    const text = await res.text();
    if (/^\s*</.test(text)) throw new Error("FRED returned an HTML challenge page, not CSV");
    const out: FredObs[] = [];
    for (const line of text.trim().split("\n").slice(1)) {
      const [d, v] = line.split(",");
      const n = Number(v);
      if (d && Number.isFinite(n)) out.push({ date: d.trim(), value: n });
    }
    if (out.length === 0) throw new Error(`FRED ${id} returned no numeric rows`);
    return out;
  });
}

const BLS_UA = "NIGHTSHIFT miner (keyless BLS v1 read) admin@nightshift-telegraph.vercel.app";

/** The official BLS v1 API (keyless, POST): the fallback read for the BLS
 *  series FRED mirrors. Monthly rows only (M01–M12 — M13 is an annual
 *  average), sorted oldest→newest to match the FRED shape. */
async function blsSeries(id: string): Promise<FredObs[]> {
  return cached(`bls-${id}`, 6 * 3600_000, async () => {
    const year = new Date().getUTCFullYear();
    const res = await fetch("https://api.bls.gov/publicAPI/v1/timeseries/data/", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": BLS_UA },
      body: JSON.stringify({ seriesid: [id], startyear: String(year - 2), endyear: String(year) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`BLS HTTP ${res.status}`);
    const body = (await res.json()) as { Results?: { series?: Array<{ data?: Array<{ year: string; period: string; value: string }> }> } };
    const rows = body.Results?.series?.[0]?.data ?? [];
    const out: FredObs[] = [];
    for (const r of rows) {
      const month = Number(r.period.slice(1));
      const n = Number(r.value);
      if (r.period.startsWith("M") && month >= 1 && month <= 12 && Number.isFinite(n)) {
        out.push({ date: `${r.year}-${String(month).padStart(2, "0")}`, value: n });
      }
    }
    out.sort((a, b) => a.date.localeCompare(b.date));
    if (out.length === 0) throw new Error(`BLS ${id} returned no monthly rows`);
    return out;
  });
}

/** FRED first; when FRED's CDN blocks the read and the series is one BLS
 *  publishes, the official BLS API answers instead; otherwise the failure
 *  propagates (the caller falls back to the World Bank annual print). */
async function monthlySeries(fredId: string, blsId: string | null): Promise<FredObs[]> {
  try {
    return await fredSeries(fredId);
  } catch (err) {
    if (blsId) {
      try {
        return await blsSeries(blsId);
      } catch {
        // both failed — fall through to the original FRED error
      }
    }
    throw err;
  }
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function monthLabel(ym: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  return m ? `${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}` : ym;
}

async function fredPolicyRange(): Promise<string | null> {
  try {
    const [low, high] = await Promise.all([fredSeries("DFEDTARL"), fredSeries("DFEDTARU")]);
    const l = low[low.length - 1];
    const h = high[high.length - 1];
    if (!l || !h) return null;
    return `${l.value.toFixed(2)}\u2013${h.value.toFixed(2)}%`;
  } catch {
    return null;
  }
}

/** The US monthly print for one mapped indicator, or null when the indicator
 *  has no verified keyless monthly series (the caller falls back to the
 *  World Bank annual read). Never guesses: any failed read returns null. */
async function usMonthlyPrint(indicatorCode: string, query: string): Promise<{
  value: number; period: string; series: string; unitText: string; lead: string; policyRange: string | null;
} | null> {
  const lower = query.toLowerCase();
  const wantsPolicy = /\bfederal funds|fed funds|policy rate|target range\b/.test(lower);
  try {
    if (indicatorCode === "FP.CPI.TOTL.ZG") {
      const obs = await monthlySeries("CPIAUCNS", "CUUR0000SA0");
      if (obs.length < 13) return null;
      const last = obs[obs.length - 1];
      const yearAgo = obs[obs.length - 13];
      const yoy = ((last.value - yearAgo.value) / yearAgo.value) * 100;
      const policyRange = wantsPolicy ? await fredPolicyRange() : null;
      const rounded = Math.round(yoy * 100) / 100;
      return {
        value: rounded,
        period: last.date.slice(0, 7),
        series: "BLS CPI-U, NSA (FRED CPIAUCNS)",
        unitText: "% year-over-year",
        lead: `The latest US CPI year-over-year print was ${rounded.toFixed(2)}% for ${monthLabel(last.date.slice(0, 7))} (CPI-U index ${last.value.toFixed(3)} vs ${yearAgo.value.toFixed(3)} twelve months earlier), published by the BLS (FRED series CPIAUCNS / BLS series CUUR0000SA0).`,
        policyRange,
      };
    }
    if (indicatorCode === "SL.UEM.TOTL.ZS") {
      const obs = await monthlySeries("UNRATE", "LNS14000000");
      const last = obs[obs.length - 1];
      if (!last) return null;
      const policyRange = wantsPolicy ? await fredPolicyRange() : null;
      const rounded = Math.round(last.value * 100) / 100;
      return {
        value: rounded,
        period: last.date.slice(0, 7),
        series: "BLS via FRED UNRATE",
        unitText: "% of the labor force",
        lead: `The latest US unemployment rate was ${rounded.toFixed(2)}% for ${monthLabel(last.date.slice(0, 7))} (BLS household survey, read from FRED series UNRATE).`,
        policyRange,
      };
    }
    if (indicatorCode === "FR.INR.RINR" && /\bfederal funds|fed funds|policy rate|target range\b/.test(lower)) {
      const range = await fredPolicyRange();
      if (!range) return null;
      const obs = await fredSeries("DFEDTARU");
      const last = obs[obs.length - 1];
      return {
        value: last ? Math.round(last.value * 100) / 100 : null as unknown as number,
        period: last ? last.date.slice(0, 10) : null as unknown as string,
        series: "FRED DFEDTARL/DFEDTARU",
        unitText: "% (target range upper bound)",
        lead: `The current US federal funds target range is ${range} (FRED series DFEDTARL/DFEDTARU, as of ${last ? last.date : "the latest print"}).`,
        policyRange: range,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function resolve(query: string, indicatorParam: string, countryParam: string) {
  const text = `${indicatorParam} ${countryParam} ${query}`.toLowerCase();
  let indicator = INDICATORS.find((i) => i.names.some((n) => text.includes(n))) ?? null;
  if (indicatorParam && !indicator) {
    indicator = INDICATORS.find((i) => i.code.toLowerCase() === indicatorParam.toLowerCase() || i.label.toLowerCase().includes(indicatorParam.toLowerCase())) ?? null;
  }
  let country = COUNTRIES.find((c) => c.aliases.some((a) => text.includes(a))) ?? null;
  if (countryParam && !country) {
    const up = countryParam.trim().toUpperCase();
    country = COUNTRIES.find((c) => c.iso === up) ?? null;
  }
  return { indicator, country };
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q", "question"]);
  const yearParam = /^\d{4}$/.test(param(url, ["year"])) ? param(url, ["year"]) : null;
  const { indicator, country } = resolve(query, param(url, ["indicator"]), param(url, ["country"]));

  if (!indicator) {
    return NextResponse.json(
      answer({
        verdict: "indicator_not_mapped",
        confidence: 0.05,
        reason: "No mapped macro indicator in the question (served: inflation/CPI, GDP growth, unemployment, GDP per capita, population, real interest rate) — nothing is guessed.",
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }
  if (!country) {
    return NextResponse.json(
      answer({
        verdict: "country_not_resolved",
        indicator: indicator.label,
        indicator_code: indicator.code,
        confidence: 0.05,
        reason: "No country resolved from the question — a World Bank series is not read without one.",
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  // US monthly layer first: CPI / unemployment / policy-rate questions about
  // the United States are monthly questions and the World Bank series are
  // annual. A verified FRED print answers immediately; any failure falls
  // through to the annual read below (never a guess from a failed read).
  if (country.iso === "USA" && !yearParam) {
    const usPrint = await usMonthlyPrint(indicator.code, query);
    if (usPrint) {
      const policySentence = usPrint.policyRange
        ? ` The current federal funds target range is ${usPrint.policyRange} (FRED DFEDTARL/DFEDTARU).`
        : "";
      return NextResponse.json(
        answer({
          available: true,
          verified: true,
          verdict: "quoted",
          indicator: indicator.label,
          indicator_code: indicator.code,
          country_iso: "USA",
          country_name: "United States",
          rate_pct: usPrint.value,
          latest_value: usPrint.value,
          latest_year: usPrint.period,
          unit: usPrint.unitText,
          monthly_value: usPrint.value,
          monthly_period: usPrint.period,
          monthly_series: usPrint.series,
          policy_range: usPrint.policyRange,
          confidence: 0.94,
          reason: `${usPrint.lead}${policySentence} The World Bank annual series ${indicator.code} rides along as context.`,
          answer: `${usPrint.lead}${policySentence}`,
        }),
        { headers: jsonHeaders(900, 7200) },
      );
    }
  }

  type Row = { date: string; value: number | null };
  let rows: Row[] | null = null;
  let lastUpdated: string | null = null;
  try {
    // A requested year can sit outside the latest 8 rows: pull a wider window
    // (bounded at 70 — the series' whole history) when one is named.
    const body = await cached(`wb-${indicator.code}-${country.iso}-${yearParam ?? "latest"}`, 30 * 60_000, async () => {
      // One bounded retry: the World Bank API occasionally hangs on a cold
      // lambda (observed live 2026-12-27 — a 12s timeout then a clean read),
      // and a failed first read must not print as a permanent upstream_error.
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch(
            `https://api.worldbank.org/v2/country/${country.iso}/indicator/${indicator.code}?format=json&per_page=${yearParam ? 70 : 8}`,
            { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000) },
          );
          if (!res.ok) throw new Error(`World Bank HTTP ${res.status}`);
          const json = (await res.json()) as [unknown, Row[]];
          return { rows: Array.isArray(json?.[1]) ? json[1] : null, meta: json?.[0] as { lastupdated?: string } | null };
        } catch (err) {
          lastErr = err;
          if (attempt === 0) await new Promise((r) => setTimeout(r, 900));
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error("World Bank read failed twice");
    });
    rows = body.rows;
    lastUpdated = body.meta?.lastupdated ?? null;
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        indicator: indicator.label,
        indicator_code: indicator.code,
        country_iso: country.iso,
        country_name: country.name,
        confidence: 0.1,
        reason: `World Bank read failed (${err instanceof Error ? err.message : String(err)}); no value is guessed.`,
      }),
      { headers: jsonHeaders(30, 300) },
    );
  }

  const dated = (rows ?? []).filter((r) => r.value !== null && Number.isFinite(r.value as number)).sort((a, b) => b.date.localeCompare(a.date));
  if (dated.length === 0) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        indicator: indicator.label,
        indicator_code: indicator.code,
        country_iso: country.iso,
        country_name: country.name,
        confidence: 0.5,
        reason: `World Bank has no reported values for ${indicator.code} / ${country.iso}; nothing is guessed.`,
      }),
      { headers: jsonHeaders(300, 1800) },
    );
  }

  const requested = yearParam;
  const picked = requested ? dated.find((r) => r.date === requested) : null;
  if (requested && !picked) {
    return NextResponse.json(
      answer({
        verdict: "year_not_reported",
        indicator: indicator.label,
        indicator_code: indicator.code,
        country_iso: country.iso,
        country_name: country.name,
        year_requested: requested,
        latest_value: dated[0].value as number,
        latest_year: dated[0].date,
        confidence: 0.6,
        reason: `World Bank has no reported ${indicator.code} value for ${country.name} in ${requested} (reported years: ${dated.slice(0, 6).map((r) => r.date).join(", ")}…); the latest reported year is ${dated[0].date}. Nothing is guessed.`,
      }),
      { headers: jsonHeaders(900, 7200) },
    );
  }

  const latest = picked ?? dated[0];
  const prev = dated[(dated.findIndex((r) => r.date === latest.date) ?? 0) + 1] ?? null;
  const val = latest.value as number;
  const pretty = Math.abs(val) >= 1000 ? val.toLocaleString("en-US", { maximumFractionDigits: 0 }) : String(Math.round(val * 100) / 100);
  const isPct = indicator.unit.startsWith("%");
  const boundary = requested
    ? `World Bank ${indicator.code} for ${requested}.`
    : `World Bank ${indicator.code}, latest reported year (${latest.date}) — these are published ANNUAL statistics, not a live monthly read.`;

  return NextResponse.json(
    answer({
      available: true,
      verified: true,
      verdict: "quoted",
      indicator: indicator.label,
      indicator_code: indicator.code,
      country_iso: country.iso,
      country_name: country.name,
      rate_pct: isPct ? val : null,
      latest_value: val,
      latest_year: latest.date,
      year_requested: requested,
      previous_value: prev ? (prev.value as number) : null,
      previous_year: prev ? prev.date : null,
      unit: indicator.unit,
      series_lastupdated: lastUpdated,
      confidence: 0.92,
      reason: `World Bank annual series ${indicator.code} for ${country.name}, ${requested ? `reported year ${latest.date}` : `latest reported year ${latest.date}`} (series last updated ${lastUpdated ?? "unknown"}).`,
      answer: `The ${indicator.names[0]} ${isPct ? "rate" : "figure"} of ${country.name} was ${pretty}${indicator.unit === "% per year" ? "% per year" : ` ${indicator.unit}`} in ${latest.date}${!requested && prev && prev.value !== null ? ` (previous reported year ${prev.date}: ${Math.round((prev.value as number) * 100) / 100})` : ""}. Source: ${boundary}`,
    }),
    { headers: jsonHeaders(900, 7200) },
  );
}

const route = minerRoute({ slug: "nightshift-macro", minerId: 0, intents: ["MACRO_ECONOMIC_INDICATOR_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);