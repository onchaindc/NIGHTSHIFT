import { NextRequest, NextResponse } from "next/server";
import { cached, jsonHeaders, param } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — GRID_POWER_PRICE_GENERAL.
 *
 * Answers "what is the latest day-ahead electricity price for <bidding
 * zone>?" with a receipted keyless read of Energinet's open Data Service
 * (api.energidataservice.dk, Elspotprices dataset) — the operator's own
 * wholesale price table for the Danish and bordering European bidding
 * zones, EUR/MWh and DKK/MWh per hour. The latest available hour, the
 * previous-hour price and the day average ride along; the day-ahead lag
 * (next-day prices publish at ~13:00 CET) is disclosed rather than papered
 * over.
 *
 * Coverage honesty: this source covers the Nordic/central-west European
 * bidding zones Energinet publishes — Australian grids (AEMO/NEM) are NOT
 * covered and an AU ask is answered coverage_gap, never with a proxy. A
 * zone the source does not publish is area_not_resolved with the served
 * list; a failed read is upstream_error with every scored field null.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const SOURCE = "Energinet Data Service, Elspotprices dataset (api.energidataservice.dk, keyless)";

const AREAS: Record<string, { code: string; label: string }> = {
  dk1: { code: "DK1", label: "DK1 — West Denmark (Jutland/Fyn)" },
  dk2: { code: "DK2", label: "DK2 — East Denmark (Zealand incl. Copenhagen)" },
  se3: { code: "SE3", label: "SE3 — Stockholm / Central Sweden" },
  se4: { code: "SE4", label: "SE4 — South Sweden (Malmö)" },
  fi: { code: "FI", label: "FI — Finland (Helsinki)" },
  de: { code: "DE", label: "DE — Germany/Luxembourg" },
  nl: { code: "NL", label: "NL — Netherlands" },
  be: { code: "BE", label: "BE — Belgium" },
  fr: { code: "FR", label: "FR — France" },
  at: { code: "AT", label: "AT — Austria" },
  no2: { code: "NO2", label: "NO2 — South Norway (Oslo)" },
};

const ALIASES: { key: string; words: string[] }[] = [
  { key: "dk1", words: ["dk1", "jutland", "west denmark", "western denmark", "aarhus", "fyn"] },
  { key: "dk2", words: ["dk2", "copenhagen", "east denmark", "eastern denmark", "zealand", "sjælland"] },
  { key: "se3", words: ["se3", "stockholm", "central sweden"] },
  { key: "se4", words: ["se4", "malmo", "malmö", "south sweden", "southern sweden"] },
  { key: "fi", words: ["fi", "finland", "helsinki"] },
  { key: "de", words: ["de-lu", "germany", "german", "deutschland"] },
  { key: "nl", words: ["netherlands", "dutch", "amsterdam"] },
  { key: "be", words: ["belgium", "belgian"] },
  { key: "fr", words: ["france", "french"] },
  { key: "at", words: ["austria", "austrian"] },
  { key: "no2", words: ["no2", "oslo", "south norway", "southern norway"] },
];

export interface GridAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "quoted" | "area_not_resolved" | "coverage_gap" | "upstream_error";
  area: string | null;
  area_label: string | null;
  price_eur_mwh: number | null;
  price_dkk_mwh: number | null;
  hour_utc: string | null;
  hour_dk: string | null;
  previous_hour_eur: number | null;
  day_average_eur: number | null;
  currency_note: string;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<GridAnswer> & Pick<GridAnswer, "verdict" | "confidence" | "reason">): GridAnswer {
  const out: GridAnswer = {
    available: false,
    verified: false,
    label: "",
    area: null,
    area_label: null,
    price_eur_mwh: null,
    price_dkk_mwh: null,
    hour_utc: null,
    hour_dk: null,
    previous_hour_eur: null,
    day_average_eur: null,
    currency_note: "EUR/MWh wholesale day-ahead spot; DKK/MWh rides along",
    source: SOURCE,
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
  out.label = out.verdict;
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

function resolveArea(areaParam: string, query: string): string | null {
  const up = areaParam.trim().toUpperCase();
  if (AREAS[up.toLowerCase()]) return up.toLowerCase();
  const text = `${areaParam} ${query}`.toLowerCase();
  for (const a of ALIASES) {
    if (a.words.some((w) => text.includes(w))) return a.key;
  }
  return null;
}

interface Row { HourUTC: string; HourDK: string; PriceArea: string; SpotPriceEUR: number; SpotPriceDKK: number }

async function readRows(): Promise<Row[]> {
  return cached("energinet-elspot", 10 * 60_000, async () => {
    // Explicit 3-day window instead of a sort parameter: the API's default
    // ordering returned the OLDEST rows in the table (a year-old hour was
    // served as 'latest' — observed live 2026-12-27). A windowed read plus
    // client-side sort is order-independent and always current.
    const now = new Date();
    const start = new Date(now.getTime() - 3 * 86_400_000).toISOString().slice(0, 19);
    const end = now.toISOString().slice(0, 19);
    const res = await fetch(
      `https://api.energidataservice.dk/dataset/Elspotprices?limit=500&start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) },
    );
    if (!res.ok) throw new Error(`Energinet HTTP ${res.status}`);
    const json = (await res.json()) as { records?: Row[] };
    return (json.records ?? []).sort((a, b) => b.HourUTC.localeCompare(a.HourUTC));
  });
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const areaParam = param(url, ["area", "zone", "region", "hub"]);

  if (/australia|\bnem\b|aemo|\bsydney\b|melbourne|\bnsw\b|\bvictoria\b|\bqld\b/i.test(`${areaParam} ${query}`)) {
    return NextResponse.json(
      answer({
        verdict: "coverage_gap",
        area: null,
        confidence: 0.85,
        reason: "Australian grids (AEMO/NEM) are not covered by the Energinet Elspotprices dataset — no proxy price is offered for an uncovered grid.",
        answer: "Australian wholesale grid prices are not served by this miner: the keyless source is Energinet's own Elspotprices dataset, which covers the Danish and bordering European bidding zones only. AEMO/NEM coverage would need a different operator source; nothing is proxied or guessed.",
      }),
      { headers: jsonHeaders(300, 1800) },
    );
  }

  const areaKey = resolveArea(areaParam, query);
  if (!areaKey) {
    return NextResponse.json(
      answer({
        verdict: "area_not_resolved",
        area: null,
        confidence: 0.05,
        reason: `No bidding zone resolved from the question — served zones: ${Object.keys(AREAS).map((k) => k.toUpperCase()).join(", ")} (Energinet Elspotprices coverage).`,
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  let rows: Row[];
  try {
    rows = await readRows();
  } catch (err) {
    return NextResponse.json(
      answer({ verdict: "upstream_error", area: areaKey, area_label: AREAS[areaKey].label, confidence: 0.1, reason: `Energinet read failed (${err instanceof Error ? err.message : String(err)}); no price is guessed.` }),
      { headers: jsonHeaders(30, 300) },
    );
  }

  const zoneRows = rows.filter((r) => r.PriceArea === AREAS[areaKey].code && Number.isFinite(r.SpotPriceEUR));
  if (zoneRows.length === 0) {
    return NextResponse.json(
      answer({ verdict: "upstream_error", area: areaKey, area_label: AREAS[areaKey].label, confidence: 0.4, reason: `Energinet returned no priced rows for ${AREAS[areaKey].code} in the latest window; nothing is guessed.` }),
      { headers: jsonHeaders(120, 900) },
    );
  }

  const latest = zoneRows[0];
  const prev = zoneRows[1] ?? null;
  const dayKey = latest.HourDK.slice(0, 10);
  const dayRows = zoneRows.filter((r) => r.HourDK.slice(0, 10) === dayKey);
  const dayAvg = dayRows.length ? dayRows.reduce((s, r) => s + r.SpotPriceEUR, 0) / dayRows.length : null;

  return NextResponse.json(
    answer({
      available: true,
      verified: true,
      verdict: "quoted",
      area: AREAS[areaKey].code,
      area_label: AREAS[areaKey].label,
      price_eur_mwh: Math.round(latest.SpotPriceEUR * 100) / 100,
      price_dkk_mwh: Math.round(latest.SpotPriceDKK * 100) / 100,
      hour_utc: latest.HourUTC,
      hour_dk: latest.HourDK,
      previous_hour_eur: prev ? Math.round(prev.SpotPriceEUR * 100) / 100 : null,
      day_average_eur: dayAvg !== null ? Math.round(dayAvg * 100) / 100 : null,
      confidence: 0.93,
      reason: `Energinet Elspotprices (operator's own table, cached 10 min) returned the latest priced hour for ${AREAS[areaKey].code} (${latest.HourDK} DK time). Day-ahead values publish at ~13:00 CET for the following day — the lag is inherent to the dataset.`,
      answer: `${AREAS[areaKey].label}: latest wholesale price ${Math.round(latest.SpotPriceEUR * 100) / 100} EUR/MWh (${Math.round(latest.SpotPriceDKK * 100) / 100} DKK/MWh) for hour ${latest.HourDK} DK time${prev ? `; previous hour ${Math.round(prev.SpotPriceEUR * 100) / 100} EUR/MWh` : ""}${dayAvg !== null ? `; ${dayKey} day average ${Math.round(dayAvg * 100) / 100} EUR/MWh` : ""}. Day-ahead dataset — next-day prices publish ~13:00 CET. Source: ${SOURCE}.`,
    }),
    { headers: jsonHeaders(600, 3600) },
  );
}

export const GET = minerRoute({ slug: "nightshift-gridpower", minerId: 0, intents: ["GRID_POWER_PRICE_GENERAL"] }, handle);
