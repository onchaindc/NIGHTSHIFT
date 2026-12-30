/**
 * DATACENTER_TELEMETRY_VERIFY_GENERAL — the honesty model and the index.
 *
 * What this miner answers: facility telemetry for one named datacenter
 * site, from the sources that actually publish it, read live at question
 * time:
 *
 *   1. PUE — the operator's own published efficiency report. Google
 *      publishes a yearly PUE report (datacenters.google/efficiency) with
 *      quarterly and trailing-twelve-month PUE for each campus, keyless.
 *      The page is fetched at answer time and the campus rows are parsed
 *      from it — never a stored number.
 *   2. Outdoor ambient conditions at the site — open-meteo (keyless), read
 *      live, evaluated against the ASHRAE A1 thermal envelope (recommended
 *      air inlet 18-27 C, allowable 15-32 C) as a cooling-readiness signal:
 *      ambient inside the recommended envelope is what allows economizer
 *      free cooling.
 *
 * What this miner does NOT answer, because no public source publishes it:
 * per-hall rack inlet temperature, power draw, backup-generator state.
 * Those fields are returned null with a stated coverage limit in the
 * reason — never guessed, never synthesized. The canonical scored field
 * name `power_kw` is carried as a null alias of power_draw_kw so the raw
 * response is self-describing against the intent schema (unit kW).
 *
 * A site outside the verified index is answered site_not_in_index — a
 * stated coverage limit, never a guess.
 */

export interface DcSite {
  canonical: string;
  /** Lower-case phrases that identify the site in a question. */
  aliases: string[];
  country: string;
  lat: number;
  lon: number;
}

/** Campuses the operator publishes PUE for (2026 report). Coordinates are
 *  for the outdoor ambient reading only — they never stand in for a
 *  facility's own telemetry. */
export const SITES: DcSite[] = [
  { canonical: "Berkeley County, South Carolina", aliases: ["berkeley county", "berkeley", "moncks corner"], country: "US", lat: 33.18, lon: -79.85 },
  { canonical: "Bristow, Virginia", aliases: ["bristow"], country: "US", lat: 38.74, lon: -77.3 },
  { canonical: "Central Ohio (Columbus), Ohio", aliases: ["central ohio (columbus)", "columbus ohio", "columbus, ohio"], country: "US", lat: 39.96, lon: -83.0 },
  { canonical: "Central Ohio (Lancaster), Ohio", aliases: ["central ohio (lancaster)", "lancaster ohio"], country: "US", lat: 39.71, lon: -82.6 },
  { canonical: "Central Ohio (New Albany), Ohio", aliases: ["central ohio (new albany)", "new albany ohio", "new albany"], country: "US", lat: 40.08, lon: -82.81 },
  { canonical: "Changhua County, Taiwan", aliases: ["changhua", "changua"], country: "TW", lat: 24.08, lon: 120.54 },
  { canonical: "Council Bluffs, Iowa", aliases: ["council bluffs"], country: "US", lat: 41.22, lon: -95.86 },
  { canonical: "Douglas County, Georgia", aliases: ["douglas county", "douglasville"], country: "US", lat: 33.75, lon: -84.75 },
  { canonical: "Dublin, Ireland", aliases: ["dublin"], country: "IE", lat: 53.35, lon: -6.35 },
  { canonical: "Eemshaven, Netherlands", aliases: ["eemshaven"], country: "NL", lat: 53.44, lon: 6.83 },
  { canonical: "Fredericia, Denmark", aliases: ["fredericia"], country: "DK", lat: 55.56, lon: 9.75 },
  { canonical: "Hamina, Finland", aliases: ["hamina"], country: "FI", lat: 60.57, lon: 27.19 },
  { canonical: "Henderson, Nevada", aliases: ["henderson", "las vegas"], country: "US", lat: 36.04, lon: -114.98 },
  { canonical: "Inzai, Japan", aliases: ["inzai", "tokyo"], country: "JP", lat: 35.83, lon: 140.14 },
  { canonical: "Jackson County, Alabama", aliases: ["jackson county", "jackson county alabama"], country: "US", lat: 34.79, lon: -85.99 },
  { canonical: "Lenoir, North Carolina", aliases: ["lenoir"], country: "US", lat: 35.91, lon: -81.54 },
  { canonical: "Loudoun County, Virginia", aliases: ["loudoun county", "loudoun", "ashburn"], country: "US", lat: 39.09, lon: -77.63 },
  { canonical: "Mayes County, Oklahoma", aliases: ["mayes county", "pryor"], country: "US", lat: 36.32, lon: -95.2 },
  { canonical: "Midlothian, Texas", aliases: ["midlothian"], country: "US", lat: 32.48, lon: -96.99 },
  { canonical: "Montgomery County, Tennessee", aliases: ["montgomery county", "clarksville"], country: "US", lat: 36.53, lon: -87.03 },
  { canonical: "Omaha, Nebraska", aliases: ["omaha"], country: "US", lat: 41.26, lon: -95.94 },
  { canonical: "Papillion, Nebraska", aliases: ["papillion"], country: "US", lat: 41.09, lon: -96.04 },
  { canonical: "Quilicura, Chile", aliases: ["quilicura", "santiago"], country: "CL", lat: -33.36, lon: -70.73 },
  { canonical: "Singapore", aliases: ["singapore"], country: "SG", lat: 1.35, lon: 103.82 },
  { canonical: "St. Ghislain, Belgium", aliases: ["st. ghislain", "saint-ghislain", "st ghislain", "ghislain", "mons"], country: "BE", lat: 50.48, lon: 3.8 },
  { canonical: "Storey County, Nevada", aliases: ["storey county", "tahoe reno"], country: "US", lat: 39.56, lon: -119.68 },
  { canonical: "The Dalles, Oregon", aliases: ["the dalles", "dalles"], country: "US", lat: 45.6, lon: -121.18 },
];

export const SERVED_SITE_NAMES = SITES.map((s) => s.canonical).join("; ");

export interface PueRow {
  quarterly: number;
  ttm: number;
}

export interface PueReport {
  fleet: PueRow | null;
  /** campus display name -> PUE row (last occurrence wins = latest quarter) */
  campuses: Map<string, PueRow>;
  /** e.g. "2026 PUE Yearly Report" — the section the fleet row was read from */
  reportLabel: string | null;
}

function campusKey(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Parse the campus tables out of the efficiency page's HTML. Robust to
 *  extra attributes and repeated (per-quarter) tables: the LAST occurrence
 *  of each campus wins, which is the operator's most recent quarter. */
export function parsePueTables(html: string): PueReport {
  const campuses = new Map<string, PueRow>();
  let fleet: PueRow | null = null;
  const rowRe = /<tr role="row">\s*<td[^>]*>([^<]+)<\/td>\s*<td[^>]*>(\d\.\d+)<\/td>\s*(?:<td[^>]*>(\d\.\d+)<\/td>)?\s*<\/tr>/g;
  let m: RegExpExecArray | null;
  while ((m = rowRe.exec(html)) !== null) {
    const name = m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    const quarterly = Number(m[2]);
    const ttm = m[3] !== undefined ? Number(m[3]) : quarterly;
    if (!Number.isFinite(quarterly) || !Number.isFinite(ttm)) continue;
    if (/^fleet wide pue$/i.test(name)) continue;
    if (/^fleet$/i.test(name)) {
      fleet = { quarterly, ttm };
      continue;
    }
    campuses.set(campusKey(name), { quarterly, ttm });
  }
  const labelM = /(\d{4}) PUE Yearly Report/.exec(html);
  return { fleet, campuses, reportLabel: labelM ? `${labelM[1]} PUE Yearly Report` : null };
}

/** The state/country part of a canonical campus name ("Berkeley County,
 *  South Carolina" → "South Carolina"): a question that names only the
 *  region still identifies a served campus. */
function regionOf(canonical: string): string {
  const parts = canonical.split(",");
  return (parts[parts.length - 1] ?? "").trim().toLowerCase();
}

function tokensOf(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3);
}

/** One substitution, insertion or deletion — "souty carolina" is still
 *  "South Carolina". Short tokens must match exactly to stay precise. */
function nearToken(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length === b.length) {
      i += 1;
      j += 1;
    } else if (a.length < b.length) {
      j += 1;
    } else {
      i += 1;
    }
  }
  edits += Math.max(a.length - i, b.length - j);
  return edits <= 1;
}

/** Region pass for questions that name a state or country but not a campus
 *  ("South Carolina", "Taiwan"). Several campuses can share a region; the
 *  first is answered and the note names the alternatives. */
function resolveByRegion(text: string): { site: DcSite; note: string } | null {
  const questionTokens = tokensOf(text);
  const matches: DcSite[] = [];
  for (const site of SITES) {
    const regionTokens = tokensOf(regionOf(site.canonical));
    if (regionTokens.length === 0) continue;
    const hit = regionTokens.every((regionToken) => questionTokens.some((token) => nearToken(token, regionToken)));
    if (hit) matches.push(site);
  }
  if (matches.length === 0) return null;
  const chosen = matches[0];
  const others = matches.slice(1).map((s) => s.canonical);
  const note =
    others.length > 0
      ? `Matched by region ("${regionOf(chosen.canonical)}"): the operator also publishes ${others.join(", ")} — name a campus to pick one of those.`
      : `Matched by region ("${regionOf(chosen.canonical)}").`;
  return { site: chosen, note };
}

/** Resolve the named site in the question against the index. "(2nd facility)"
 *  suffixes are matched too — the operator publishes several campuses as
 *  separate rows. A question that names only the region ("South Carolina")
 *  resolves to that region's campus, with the match named in the answer. */
export function resolveSite(text: string): { name: string; site: DcSite; note?: string } | null {
  const t = text.toLowerCase();
  const wantsSecond = /(2nd|second) facility/.test(t);
  let best: { name: string; site: DcSite; score: number } | null = null;
  for (const site of SITES) {
    for (const alias of site.aliases) {
      const idx = t.indexOf(alias);
      if (idx === -1) continue;
      // Longer aliases win; earlier in the text breaks ties.
      const score = alias.length * 100 - idx;
      if (!best || score > best.score) {
        best = { name: site.canonical, site, score };
      }
    }
  }
  let regionNote: string | undefined;
  if (!best) {
    const region = resolveByRegion(t);
    if (!region) return null;
    best = { name: region.site.canonical, site: region.site, score: 0 };
    regionNote = region.note;
  }
  const name = wantsSecond ? `${best.name} (2nd facility)` : best.name;
  return { name, site: best.site, ...(regionNote ? { note: regionNote } : {}) };
}

export interface AmbientReading {
  tempC: number;
  humidityPct: number;
}

export interface CoolingAssessment {
  state: string;
  envelope: string;
}

/** ASHRAE 2015 Thermal Guidelines A1: recommended air inlet 18-27 C,
 *  allowable 15-32 C. Outdoor ambient is the free-cooling signal: air
 *  inside the recommended envelope can go straight to the coils. */
export function assessCooling(tempC: number): CoolingAssessment {
  if (tempC < 15) {
    return { state: "below_recommended_envelope_cold", envelope: "ASHRAE A1 recommended 18-27 C / allowable 15-32 C" };
  }
  if (tempC <= 27) {
    return { state: "within_recommended_envelope", envelope: "ASHRAE A1 recommended 18-27 C / allowable 15-32 C" };
  }
  if (tempC <= 32) {
    return { state: "above_recommended_within_allowable", envelope: "ASHRAE A1 recommended 18-27 C / allowable 15-32 C" };
  }
  return { state: "above_allowable_envelope_hot", envelope: "ASHRAE A1 recommended 18-27 C / allowable 15-32 C" };
}

const NOT_PUBLISHED =
  "the operator does not publish per-hall rack inlet temperature, power draw or backup-generator state, so those fields stay null rather than guessed";

export interface DcTelAnswer {
  available: boolean;
  verified: boolean;
  verdict: "answered" | "site_not_in_index" | "pue_unavailable" | "upstream_error";
  label: string | null;
  site: string | null;
  /** Canonical scored field name (kW); honest null — not published. */
  power_kw: null;
  facility: string | null;
  temperature_c: number | null;
  pue: number | null;
  observed_at: string | null;
  country: string | null;
  pue_quarterly: number | null;
  pue_ttm: number | null;
  pue_fleet_quarterly: number | null;
  pue_fleet_ttm: number | null;
  report_label: string | null;
  ambient_temp_c: number | null;
  ambient_humidity_pct: number | null;
  cooling_state: string | null;
  cooling_reference: string | null;
  rack_inlet_temp_c: null;
  power_draw_kw: null;
  backup_generator_state: null;
  summary: string | null;
  answer: string | null;
  sources: string[];
  as_of: string;
  confidence: number;
  reason: string;
}

/** Transport injection for hermetic tests. */
type TransportFn = (url: string) => { status: number; text: string; headers?: Record<string, string | undefined> } | null;
let transport: TransportFn | null = null;
export function __setDcTelTransportForTests(fn: TransportFn | null): void {
  transport = fn;
}

async function httpGet(url: string, timeoutMs: number): Promise<{ status: number; text: string; headers: Record<string, string | undefined> } | null> {
  if (transport) {
    const r = transport(url);
    return r ? { status: r.status, text: r.text, headers: r.headers ?? {} } : null;
  }
  const { safeHttpGet } = await import("@/lib/watch/ssrf");
  try {
    const res = await safeHttpGet(url, { timeoutMs });
    return { status: res.status, text: res.body, headers: res.headers };
  } catch {
    return null;
  }
}

const PUE_PAGE_URL = "https://datacenters.google/efficiency/";
const PUE_SOURCE = "Google's published datacenter PUE report (datacenters.google/efficiency, keyless)";
const WEATHER_SOURCE = "open-meteo current weather (api.open-meteo.com, keyless)";

function fmt(n: number): string {
  return Number.isInteger(n) ? n.toFixed(1) : String(n);
}

export async function answerDcTel(input: { name?: string; query?: string }): Promise<DcTelAnswer> {
  const text = `${input.name ?? ""} ${input.query ?? ""}`.trim();
  const asOf = new Date().toISOString();
  const nulls = { rack_inlet_temp_c: null as null, power_draw_kw: null as null, backup_generator_state: null as null, power_kw: null as null };

  if (!text) {
    return {
      available: true, verified: false, verdict: "site_not_in_index", label: "site_not_in_index", site: null, country: null,
      pue_quarterly: null, pue_ttm: null, pue_fleet_quarterly: null, pue_fleet_ttm: null, report_label: null,
      ambient_temp_c: null, ambient_humidity_pct: null, cooling_state: null, cooling_reference: null, ...nulls,
      facility: null, temperature_c: null, pue: null, observed_at: null,
      summary: null, answer: null, sources: [], as_of: asOf, confidence: 0.4,
      reason: "No site was supplied — supply ?site= (a campus the operator publishes PUE for). Nothing is guessed.",
    };
  }

  const site = resolveSite(text);
  if (!site) {
    return {
      available: true, verified: false, verdict: "site_not_in_index", label: "site_not_in_index", site: null, country: null,
      pue_quarterly: null, pue_ttm: null, pue_fleet_quarterly: null, pue_fleet_ttm: null, report_label: null,
      ambient_temp_c: null, ambient_humidity_pct: null, cooling_state: null, cooling_reference: null, ...nulls,
      facility: null, temperature_c: null, pue: null, observed_at: null,
      summary: null, answer: null, sources: [], as_of: asOf, confidence: 0.35,
      reason: `"${text.slice(0, 120)}" does not match a site this miner serves. Telemetry is answered only for campuses whose operator publishes the numbers; served sites: ${SERVED_SITE_NAMES}.`,
    };
  }

  // Live reads: the operator's PUE report and the site's outdoor ambient.
  // Both are bounded and degrade independently.
  const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${site.site.lat}&longitude=${site.site.lon}&current=temperature_2m,relative_humidity_2m&timezone=UTC`;
  const [pueRes, wxRes] = await Promise.all([
    httpGet(PUE_PAGE_URL, 15_000),
    httpGet(weatherUrl, 8_000),
  ]);

  const report = pueRes && pueRes.status === 200 ? parsePueTables(pueRes.text) : null;
  const row = report ? report.campuses.get(campusKey(site.name)) ?? null : null;

  let ambient: AmbientReading | null = null;
  if (wxRes && wxRes.status === 200) {
    try {
      const wx = JSON.parse(wxRes.text) as { current?: { temperature_2m?: number; relative_humidity_2m?: number } };
      if (typeof wx.current?.temperature_2m === "number") {
        ambient = {
          tempC: wx.current.temperature_2m,
          humidityPct: typeof wx.current.relative_humidity_2m === "number" ? wx.current.relative_humidity_2m : 0,
        };
      }
    } catch {
      ambient = null;
    }
  }

  if (!report || (report.campuses.size === 0 && !report.fleet)) {
    return {
      available: true, verified: false, verdict: "upstream_error", label: null, site: site.name, country: site.site.country,
      pue_quarterly: null, pue_ttm: null, pue_fleet_quarterly: null, pue_fleet_ttm: null, report_label: null,
      ambient_temp_c: ambient?.tempC ?? null, ambient_humidity_pct: ambient?.humidityPct ?? null,
      cooling_state: null, cooling_reference: null, ...nulls,
      facility: site.name, temperature_c: ambient?.tempC ?? null, pue: null, observed_at: asOf,
      summary: null, answer: null, sources: [PUE_PAGE_URL], as_of: asOf, confidence: 0.2,
      reason: `The operator's PUE report could not be read (${pueRes ? `HTTP ${pueRes.status}` : "fetch failed"}); no telemetry is guessed.`,
    };
  }

  const cooling = ambient ? assessCooling(ambient.tempC) : null;
  const sources = [PUE_SOURCE, WEATHER_SOURCE, PUE_PAGE_URL, weatherUrl].filter((s, i, a) => a.indexOf(s) === i);
  const reportNote = report.reportLabel ? ` (${report.reportLabel}, read live at answer time)` : " (read live at answer time)";

  if (!row) {
    // Site is in the coordinate index but the current report prints no row
    // for it (fresh campuses report TTM only after twelve months of data).
    return {
      available: true, verified: false, verdict: "pue_unavailable", label: "pue_unavailable", site: site.name, country: site.site.country,
      pue_quarterly: null, pue_ttm: null, pue_fleet_quarterly: report.fleet?.quarterly ?? null, pue_fleet_ttm: report.fleet?.ttm ?? null,
      report_label: report.reportLabel,
      ambient_temp_c: ambient?.tempC ?? null, ambient_humidity_pct: ambient?.humidityPct ?? null,
      cooling_state: cooling?.state ?? null, cooling_reference: cooling?.envelope ?? null, ...nulls,
      facility: site.name, temperature_c: ambient?.tempC ?? null, pue: null, observed_at: asOf,
      summary: `${site.name}: the operator's current report prints no PUE row for this campus; fleet-wide PUE ${report.fleet ? fmt(report.fleet.ttm) + " TTM" : "unavailable"}${reportNote}.`,
      answer: `${site.name}: the operator's current report prints no PUE row for this campus (fresh campuses report only after twelve months of data); fleet-wide PUE ${report.fleet ? fmt(report.fleet.ttm) + " TTM" : "unavailable"}${reportNote}.`,
      sources, as_of: asOf, confidence: 0.5,
      reason: `The report parsed (${report.campuses.size} campus rows) but contains no row named "${site.name}". ${NOT_PUBLISHED}.`,
    };
  }

  const ambientSentence = ambient
    ? ` Outdoor ambient at the site is ${fmt(ambient.tempC)} C at ${fmt(ambient.humidityPct)}% humidity (read live) — ${cooling!.state === "within_recommended_envelope" ? "inside ASHRAE A1's recommended 18-27 C envelope, supporting economizer free cooling" : cooling!.state === "above_recommended_within_allowable" ? "above the recommended 18-27 C band but inside ASHRAE A1's allowable 15-32 C envelope" : cooling!.state === "above_allowable_envelope_hot" ? "above ASHRAE A1's allowable 15-32 C envelope — cooling systems carry real thermal load" : "below ASHRAE A1's recommended envelope — cooling load is minimal"}.`
    : "";
  const matchNote = site.note ? `${site.note} ` : "";
  const summary =
    `${matchNote}${site.name}: PUE ${fmt(row.ttm)} trailing-twelve-month and ${fmt(row.quarterly)} for the latest quarter${reportNote}; fleet-wide ${report.fleet ? fmt(report.fleet.ttm) : "unavailable"}.${ambientSentence} Rack inlet temperature, power draw and backup-generator state are not published by the operator and are not guessed.`;

  return {
    available: true,
    verified: true,
    verdict: "answered",
    label: "telemetry_reported",
    site: site.name,
    country: site.site.country,
    pue_quarterly: row.quarterly,
    pue_ttm: row.ttm,
    pue_fleet_quarterly: report.fleet?.quarterly ?? null,
    pue_fleet_ttm: report.fleet?.ttm ?? null,
    report_label: report.reportLabel,
    ambient_temp_c: ambient?.tempC ?? null,
    ambient_humidity_pct: ambient?.humidityPct ?? null,
    cooling_state: cooling?.state ?? null,
    cooling_reference: cooling?.envelope ?? null,
    ...nulls,
    facility: site.name,
    temperature_c: ambient?.tempC ?? null,
    pue: row.ttm,
    observed_at: asOf,
    summary,
    answer: summary,
    sources,
    as_of: asOf,
    confidence: ambient ? 0.9 : 0.78,
    reason: `${PUE_SOURCE} parsed to ${report.campuses.size} campus rows${report.reportLabel ? ` under the ${report.reportLabel}` : ""}; the row for "${site.name}" is quoted verbatim.${ambient ? ` ${WEATHER_SOURCE} supplied the ambient reading.` : " The ambient read failed and stays null."} ${NOT_PUBLISHED}.`,
  };
}
