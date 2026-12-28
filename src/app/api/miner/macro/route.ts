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

const SOURCE = "World Bank API v2 (api.worldbank.org, keyless annual series)";

export interface MacroAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "quoted" | "indicator_not_mapped" | "country_not_resolved" | "upstream_error";
  indicator: string | null;
  indicator_code: string | null;
  country_iso: string | null;
  country_name: string | null;
  latest_value: number | null;
  latest_year: string | null;
  previous_value: number | null;
  previous_year: string | null;
  unit: string | null;
  series_lastupdated: string | null;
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
    latest_value: null,
    latest_year: null,
    previous_value: null,
    previous_year: null,
    unit: null,
    series_lastupdated: null,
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
];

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
  const query = param(url, ["query", "q"]);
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

  type Row = { date: string; value: number | null };
  let rows: Row[] | null = null;
  let lastUpdated: string | null = null;
  try {
    const body = await cached(`wb-${indicator.code}-${country.iso}`, 30 * 60_000, async () => {
      // One bounded retry: the World Bank API occasionally hangs on a cold
      // lambda (observed live 2026-12-27 — a 12s timeout then a clean read),
      // and a failed first read must not print as a permanent upstream_error.
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch(
            `https://api.worldbank.org/v2/country/${country.iso}/indicator/${indicator.code}?format=json&per_page=8`,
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

  const latest = dated[0];
  const prev = dated[1] ?? null;
  const val = latest.value as number;
  const pretty = Math.abs(val) >= 1000 ? val.toLocaleString("en-US", { maximumFractionDigits: 0 }) : String(Math.round(val * 100) / 100);

  return NextResponse.json(
    answer({
      available: true,
      verified: true,
      verdict: "quoted",
      indicator: indicator.label,
      indicator_code: indicator.code,
      country_iso: country.iso,
      country_name: country.name,
      latest_value: val,
      latest_year: latest.date,
      previous_value: prev ? (prev.value as number) : null,
      previous_year: prev ? prev.date : null,
      unit: indicator.unit,
      series_lastupdated: lastUpdated,
      confidence: 0.92,
      reason: `World Bank annual series ${indicator.code} for ${country.name}, latest reported year ${latest.date} (series last updated ${lastUpdated ?? "unknown"}).`,
      answer: `${indicator.label} — ${country.name}: ${pretty} ${indicator.unit} for ${latest.date}${prev && prev.value !== null ? ` (previous reported year ${prev.date}: ${Math.round((prev.value as number) * 100) / 100} ${indicator.unit})` : ""}. These are published ANNUAL statistics — the latest print means the latest reported year, not a live monthly read; monthly prints are not served by this keyless source. Source: ${SOURCE}${lastUpdated ? ` (series last updated ${lastUpdated})` : ""}.`,
    }),
    { headers: jsonHeaders(900, 7200) },
  );
}

const route = minerRoute({ slug: "nightshift-macro", minerId: 0, intents: ["MACRO_ECONOMIC_INDICATOR_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);