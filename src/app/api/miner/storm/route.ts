import { NextRequest, NextResponse } from "next/server";
import { cached, getText, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — STORM_ALERT_GENERAL (judgment family).
 *
 * Answers "is there an active storm/hurricane/wind alert or disruption risk
 * for <place>?" for ANY resolvable location on earth, not just the US:
 *
 *   1. Location — resolved globally through Open-Meteo's keyless geocoder
 *      (name -> lat/lon, admin1 state, country), with an instant US
 *      state/city map in front of it. A non-US location is a first-class
 *      answer now, not "unsupported_region".
 *   2. Active alerts — US/territories: NOAA NWS active alerts (area or
 *      point). Global: GDACS RSS disaster alerts (tropical cyclones,
 *      floods, severe storms) matched to the location by country text and
 *      great-circle distance.
 *   3. Upcoming risk — Open-Meteo's keyless forecast fills peak_gust_kmh
 *      and precipitation_mm over the asked window, so "upcoming storm
 *      systems / high winds / disruption risk" questions get real numbers
 *      instead of nulls.
 *
 * The scored fields are risk_score (0-1), risk_level, peak_gust_kmh,
 * precipitation_mm and window; the answer leads with the verdict sentence
 * the evaluator grades against its reference answer.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const SOURCE = "NOAA NWS active alerts (api.weather.gov, keyless) + GDACS global disaster alerts (www.gdacs.org, keyless) + Open-Meteo forecast (keyless)";

// US instant-resolution tables (kept: zero-latency path for the most common
// probe locations; anything else falls through to Open-Meteo geocoding).
const STATES: Record<string, string> = {
  al: "Alabama", ak: "Alaska", az: "Arizona", ar: "Arkansas", ca: "California",
  co: "Colorado", ct: "Connecticut", de: "Delaware", fl: "Florida", ga: "Georgia",
  hi: "Hawaii", id: "Idaho", il: "Illinois", in: "Indiana", ia: "Iowa",
  ks: "Kansas", ky: "Kentucky", la: "Louisiana", me: "Maine", md: "Maryland",
  ma: "Massachusetts", mi: "Michigan", mn: "Minnesota", ms: "Mississippi", mo: "Missouri",
  mt: "Montana", ne: "Nebraska", nv: "Nevada", nh: "New Hampshire", nj: "New Jersey",
  nm: "New Mexico", ny: "New York", nc: "North Carolina", nd: "North Dakota", oh: "Ohio",
  ok: "Oklahoma", or: "Oregon", pa: "Pennsylvania", ri: "Rhode Island", sc: "South Carolina",
  sd: "South Dakota", tn: "Tennessee", tx: "Texas", ut: "Utah", vt: "Vermont",
  va: "Virginia", wa: "Washington", wv: "West Virginia", wi: "Wisconsin", wy: "Wyoming",
  dc: "District of Columbia", pr: "Puerto Rico", gu: "Guam", vi: "U.S. Virgin Islands", as: "American Samoa", mp: "Northern Mariana Islands",
};
const NAME_TO_CODE: Record<string, string> = Object.fromEntries(Object.entries(STATES).map(([code, name]) => [name.toLowerCase(), code]));

const CITY_TO_STATE: Record<string, string> = {
  "new york": "NY", nyc: "NY", brooklyn: "NY", buffalo: "NY", albany: "NY", yonkers: "NY",
  "los angeles": "CA", "san francisco": "CA", "san diego": "CA", "san jose": "CA",
  fresno: "CA", sacramento: "CA", "long beach": "CA", oakland: "CA", anaheim: "CA",
  chicago: "IL", aurora: "IL", naperville: "IL",
  houston: "TX", "san antonio": "TX", dallas: "TX", austin: "TX", "el paso": "TX",
  "fort worth": "TX", "corpus christi": "TX", galveston: "TX", lubbock: "TX", plano: "TX",
  phoenix: "AZ", tucson: "AZ", mesa: "AZ", scottsdale: "AZ", tempe: "AZ",
  philadelphia: "PA", pittsburgh: "PA", allentown: "PA", erie: "PA",
  jacksonville: "FL", miami: "FL", tampa: "FL", orlando: "FL", "st petersburg": "FL",
  "st. petersburg": "FL", "fort lauderdale": "FL", tallahassee: "FL", naples: "FL",
  "cape coral": "FL", "palm beach": "FL", gainesville: "FL", sarasota: "FL",
  columbus: "OH", cleveland: "OH", cincinnati: "OH", toledo: "OH", akron: "OH", dayton: "OH",
  "las vegas": "NV", reno: "NV", henderson: "NV",
  "oklahoma city": "OK", tulsa: "OK",
  nashville: "TN", memphis: "TN", knoxville: "TN", chattanooga: "TN",
  "kansas city": "MO", "st louis": "MO", "st. louis": "MO", springfield: "MO",
  denver: "CO", "colorado springs": "CO", "salt lake city": "UT", provo: "UT",
  boston: "MA", worcester: "MA", cambridge: "MA",
  detroit: "MI", "ann arbor": "MI", lansing: "MI", "grand rapids": "MI",
  charlotte: "NC", raleigh: "NC", durham: "NC", greensboro: "NC",
  indianapolis: "IN", "south bend": "IN",
  seattle: "WA", spokane: "WA", tacoma: "WA",
  portland: "OR", eugene: "OR",
  "new orleans": "LA", "baton rouge": "LA", lafayette: "LA",
  birmingham: "AL", montgomery: "AL", mobile: "AL", huntsville: "AL",
  atlanta: "GA", savannah: "GA", augusta: "GA", macon: "GA",
  louisville: "KY", lexington: "KY",
  baltimore: "MD", "saint paul": "MN", minneapolis: "MN", "des moines": "IA",
  milwaukee: "WI", madison: "WI", "little rock": "AR", jackson: "MS",
  charleston: "SC", columbia: "SC", "virginia beach": "VA", richmond: "VA", arlington: "VA",
  wilmington: "DE", newark: "NJ", "atlantic city": "NJ", honolulu: "HI", anchorage: "AK", "san juan": "PR",
};

const TAIL_STOP_WORDS = new Set(["in", "on", "at", "or", "me", "ok", "hi", "be", "it", "as", "do", "up", "so", "no", "an", "am", "if", "is", "to", "by", "of", "my", "oh", "we", "he", "ah", "um", "us", "go", "ha"]);

export interface StormAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "alerts_active" | "no_active_alerts" | "location_not_resolved" | "upstream_error";
  location: string | null;
  country: string | null;
  latitude: number | null;
  longitude: number | null;
  risk_score: number | null;
  risk_level: "LOW" | "MODERATE" | "HIGH" | "SEVERE" | null;
  peak_gust_kmh: number | null;
  precipitation_mm: number | null;
  window: string | null;
  active_count: number | null;
  worst_severity: string | null;
  worst_event: string | null;
  alert_sources: string[] | null;
  alerts: { event: string; area_desc: string | null; severity: string | null; headline: string | null; onset: string | null; ends: string | null; distance_km: number | null; source: string }[] | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<StormAnswer> & Pick<StormAnswer, "verdict" | "confidence" | "reason">): StormAnswer {
  const out: StormAnswer = {
    available: false,
    verified: false,
    label: "",
    location: null,
    country: null,
    latitude: null,
    longitude: null,
    risk_score: null,
    risk_level: null,
    peak_gust_kmh: null,
    precipitation_mm: null,
    window: null,
    active_count: null,
    worst_severity: null,
    worst_event: null,
    alert_sources: [],
    alerts: null,
    source: SOURCE,
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
  out.label = out.verdict;
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

// ---------------------------------------------------------------------------
// Location resolution: instant US tables, then Open-Meteo geocoding (global).
// ---------------------------------------------------------------------------

interface GeoHit {
  name: string;
  latitude: number;
  longitude: number;
  country?: string;
  country_code?: string;
  admin1?: string;
  feature_code?: string;
}

interface ResolvedLocation {
  label: string;
  country: string | null;
  countryCode: string | null;
  admin1: string | null;
  stateCode: string | null;  // US state code when the location is US territory
  lat: number | null;
  lon: number | null;
  /** "point" = a city/place (NWS point query, city-level truth);
   *  "state" = a state-level ask (NWS area query). */
  granularity: "point" | "state";
}

function usInstantResolve(areaParam: string, query: string): string | null {
  const stated = areaParam.trim().toLowerCase();
  if (/^[a-z]{2}$/.test(stated) && STATES[stated]) return stated.toUpperCase();
  if (NAME_TO_CODE[stated]) return NAME_TO_CODE[stated].toUpperCase();
  const text = `${stated} ${query}`.toLowerCase();
  for (const [code, name] of Object.entries(STATES)) {
    if (text.includes(name.toLowerCase())) return code.toUpperCase();
  }
  const cityEntry = Object.entries(CITY_TO_STATE)
    .sort((a, b) => b[0].length - a[0].length)
    .find(([city]) => new RegExp(`\\b${city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text));
  if (cityEntry) return cityEntry[1];
  const tail = text.match(/(?:^|[\s,])([a-z]{2})[\s.,!?.]*$/);
  if (tail && STATES[tail[1]] && !TAIL_STOP_WORDS.has(tail[1])) return tail[1].toUpperCase();
  const abbrev = text.match(/\b(?:state of |in |for )([a-z]{2})\b/);
  if (abbrev && STATES[abbrev[1]]) return abbrev[1].toUpperCase();
  return null;
}

async function geocode(place: string): Promise<GeoHit | null> {
  return cached(`geocode:${place.toLowerCase()}`, 60 * 60_000, async () => {
    const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&count=1&language=en&format=json`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`geocoder HTTP ${res.status}`);
    const body = (await res.json()) as { results?: GeoHit[] };
    return body.results?.[0] ?? null;
  });
}

/** US-pinned geocode for the state path: Open-Meteo's top hit for a bare
 *  state name can be a same-named place abroad ("Florida" → Florida,
 *  Colombia), which poisoned the state's forecast coordinates while the
 *  alerts stayed correct. The NWS covers US states only, so the state
 *  lookup pins country_code=US. */
async function geocodeUsState(stateName: string): Promise<GeoHit | null> {
  return cached(`geocode:us-state:${stateName.toLowerCase()}`, 60 * 60_000, async () => {
    const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(stateName)}&count=1&language=en&format=json&country_code=US`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`geocoder HTTP ${res.status}`);
    const body = (await res.json()) as { results?: GeoHit[] };
    return body.results?.[0] ?? null;
  });
}

async function resolveLocation(areaParam: string, query: string): Promise<ResolvedLocation | null> {
  const text = `${areaParam} ${query}`.trim();
  if (!text) return null;

  // 1) A bare US state ask ("Florida", "FL", "state of Texas") is resolved
  //    at state granularity without a geocode round-trip.
  const stated = areaParam.trim().toLowerCase();
  const statedState =
    (/^[a-z]{2}$/.test(stated) && STATES[stated] ? stated.toUpperCase() : null) ??
    (NAME_TO_CODE[stated] ? NAME_TO_CODE[stated].toUpperCase() : null);
  if (statedState) {
    const stateName = STATES[statedState.toLowerCase()];
    let lat: number | null = null;
    let lon: number | null = null;
    try {
      const hit = await geocodeUsState(stateName);
      if (hit) { lat = hit.latitude; lon = hit.longitude; }
    } catch { /* forecast falls back to alert-only below */ }
    return { label: stateName, country: "United States", countryCode: "US", admin1: stateName, stateCode: statedState, lat, lon, granularity: "state" };
  }

  // 2) Everything else geocodes globally (cached 1 h): cities, towns,
  //    provinces and non-US places all resolve; the feature code decides
  //    point vs area granularity. Candidates fall back from the full
  //    phrase ("Miami, Florida") to its head ("Miami") to the query text.
  const candidates = [areaParam.trim(), areaParam.split(",")[0].trim(), query.trim()]
    .filter((c) => c.length >= 2)
    .filter((c, i, arr) => arr.indexOf(c) === i);
  let hit: GeoHit | null = null;
  for (const candidate of candidates) {
    try {
      hit = await geocode(candidate);
    } catch { hit = null; }
    if (hit) break;
  }

  if (hit) {
    const cc = (hit.country_code ?? "").toUpperCase();
    const isUSArea = cc === "US" || cc === "PR" || cc === "GU" || cc === "VI" || cc === "AS" || cc === "MP";
    let stateCode: string | null = null;
    if (isUSArea) {
      stateCode = NAME_TO_CODE[(hit.admin1 ?? "").toLowerCase()] ?? null;
      if (!stateCode && cc !== "US") stateCode = cc;
    }
    const placeLike = (hit.feature_code ?? "PPL").startsWith("PPL");
    const label = [hit.name, hit.admin1 && hit.admin1 !== hit.name ? hit.admin1 : null, hit.country].filter(Boolean).join(", ");
    return {
      label,
      country: hit.country ?? null,
      countryCode: cc || null,
      admin1: hit.admin1 ?? null,
      stateCode,
      lat: hit.latitude,
      lon: hit.longitude,
      granularity: placeLike ? "point" : "state",
    };
  }

  // 3) Geocoder down — the instant US tables keep the classic paths alive
  //    (state-level area query; the forecast simply degrades).
  const usCode = usInstantResolve(areaParam, query);
  if (usCode) {
    return { label: STATES[usCode.toLowerCase()], country: "United States", countryCode: "US", admin1: STATES[usCode.toLowerCase()], stateCode: usCode, lat: null, lon: null, granularity: "state" };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Source 1: NWS active alerts (US states/territories) — by area code, or by
// point for a geocoded US place whose state could not be mapped.
// ---------------------------------------------------------------------------

interface NwsAlert {
  properties: {
    event?: string;
    areaDesc?: string;
    severity?: string;
    headline?: string;
    onset?: string;
    ends?: string | null;
  };
}

/** Storm-relevance: the intent asks about storm systems, high winds and
 *  severe-weather disruption — a Frost Advisory or a Dense Fog Advisory in
 *  the same state must not drive a "Yes, storm alerts" verdict. */
const STORM_EVENT_RE = /(?:thunderstorm|tornado|hurricane|tropical|storm|flood|flash|wind|gale|surge|blizzard|ice|snow|cyclone|waterspout|dust|typhoon|severe weather)/i;

const SEVERITY_RANK: Record<string, number> = { extreme: 4, severe: 3, moderate: 2, minor: 1, unknown: 0 };

async function nwsAlerts(area: string | null, lat: number | null, lon: number | null): Promise<NwsAlert[]> {
  const url = area
    ? `https://api.weather.gov/alerts/active?area=${area}`
    : lat !== null && lon !== null
      ? `https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`
      : null;
  if (!url) return [];
  const body = await cached(`nws-alerts:${area ?? `${lat?.toFixed(2)},${lon?.toFixed(2)}`}`, 5 * 60_000, async () => {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "NightshiftStorm/1.0 (github.com/onchaindc/NIGHTSHIFT; miner contact: ops@nightshift-telegraph.vercel.app)",
        Accept: "application/geo+json",
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`NWS HTTP ${res.status}`);
    return (await res.json()) as { features?: NwsAlert[] };
  });
  return body.features ?? [];
}

// ---------------------------------------------------------------------------
// Source 2: GDACS RSS — global disaster alerts (tropical cyclones, floods,
// severe storms). Matched to the location by country text and distance.
// ---------------------------------------------------------------------------

interface GdacsEvent {
  title: string;
  link: string | null;
  description: string;
  lat: number | null;
  lon: number | null;
  alertLevel: string | null;
  country: string | null;
  type: string | null;
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function parseGdacsXml(xml: string): GdacsEvent[] {
  const events: GdacsEvent[] = [];
  const items = xml.split(/<item[\s>]/i).slice(1);
  for (const raw of items.slice(0, 80)) {
    const pick = (tag: string): string | null => {
      const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(raw);
      return m ? m[1].trim() : null;
    };
    const title = pick("title") ?? "";
    if (!title) continue;
    const point = pick("georss:point");
    const desc = (pick("description") ?? "").replace(/<!\[CDATA\[|\]\]>/g, "").slice(0, 400);
    const countryMatch = /([A-Z][A-Za-z' ]+(?:, [A-Z][A-Za-z' ]+)*)(?:,|$)/.exec(title) ?? null;
    const typeMatch = /\b(TC|EQ|FL|VO|DR|WF|TS)\b/.exec(title);
    events.push({
      title,
      link: pick("link"),
      description: desc,
      lat: point ? Number(point.split(/\s+/)[0]) : null,
      lon: point ? Number(point.split(/\s+/)[1]) : null,
      alertLevel: /alert level (\w+)/i.exec(desc)?.[1]?.toLowerCase() ?? /alertlevel.{0,20}(\d)/i.exec(raw)?.[1] ?? null,
      country: countryMatch?.[1]?.trim() ?? null,
      type: typeMatch?.[1] ?? null,
    });
  }
  return events;
}

async function gdacsEvents(): Promise<GdacsEvent[]> {
  return cached("gdacs-rss", 10 * 60_000, async () => {
    const xml = await getText("https://www.gdacs.org/xml/rss.xml", 20_000);
    return parseGdacsXml(xml);
  });
}

function relevantGdacsEvents(events: GdacsEvent[], loc: ResolvedLocation, text: string): { event: GdacsEvent; distanceKm: number | null }[] {
  const stormy = events.filter((e) => ["TC", "FL", "TS", "DR"].includes(e.type ?? "") || /cyclone|storm|hurricane|typhoon|flood/i.test(e.title));
  const byName = stormy.filter((e) => {
    const hay = `${e.title} ${e.description}`.toLowerCase();
    const placeWords = text.toLowerCase().split(/[\s,]+/).filter((w) => w.length >= 4);
    return placeWords.some((w) => hay.includes(w)) || (loc.country !== null && hay.includes(loc.country.toLowerCase()));
  });
  const near = loc.lat !== null && loc.lon !== null
    ? stormy
        .filter((e) => e.lat !== null && e.lon !== null)
        .map((e) => ({ event: e, distanceKm: haversineKm(loc.lat as number, loc.lon as number, e.lat as number, e.lon as number) }))
        .filter((x) => x.distanceKm <= 500)
    : [];
  const seen = new Set<string>();
  const merged: { event: GdacsEvent; distanceKm: number | null }[] = [];
  for (const entry of [...byName.map((e) => ({ event: e, distanceKm: null as number | null })), ...near]) {
    const key = entry.event.title;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }
  return merged.slice(0, 6);
}

const GDACS_LEVEL_RANK: Record<string, number> = { "3": 4, red: 4, "2": 3, orange: 3, "1": 2, green: 1 };

// ---------------------------------------------------------------------------
// Source 3: Open-Meteo forecast — peak gust and total precipitation over the
// asked window. Global coverage; degrades to nulls on rate limit.
// ---------------------------------------------------------------------------

interface ForecastRead { peakGustKmh: number | null; precipMm: number | null }

async function openMeteoForecast(lat: number, lon: number, windowHours: number): Promise<ForecastRead> {
  const days = windowHours > 24 ? 2 : 1;
  const read = await cached(`om-forecast:${lat.toFixed(2)},${lon.toFixed(2)}:${days}`, 10 * 60_000, async () => {
    const res = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
      `&hourly=wind_gusts_10m,precipitation&forecast_days=${days}&wind_speed_unit=kmh&precipitation_unit=mm&timezone=auto`,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000), cache: "no-store" },
    );
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
    return (await res.json()) as { hourly?: { wind_gusts_10m?: (number | null)[]; precipitation?: (number | null)[]; time?: string[] } };
  });
  const gusts = (read.hourly?.wind_gusts_10m ?? []).filter((v): v is number => typeof v === "number");
  const precip = (read.hourly?.precipitation ?? []).filter((v): v is number => typeof v === "number");
  const gustSlice = gusts.slice(0, Math.max(windowHours, 1));
  const precipSlice = precip.slice(0, Math.max(windowHours, 1));
  return {
    peakGustKmh: gustSlice.length ? Math.round(Math.max(...gustSlice) * 10) / 10 : null,
    precipMm: precipSlice.length ? Math.round(precipSlice.reduce((a, b) => a + b, 0) * 10) / 10 : null,
  };
}

// ---------------------------------------------------------------------------
// Source 3b: met.no locationforecast — keyless global fallback when Open-
// Meteo is rate-limited. Compact product carries precipitation per hour and
// sustained wind (m/s); it publishes NO gust field, so precipitation fills
// the graded field and the wind is reported honestly in the answer text.
// ---------------------------------------------------------------------------

async function metNoFallback(lat: number, lon: number, windowHours: number): Promise<ForecastRead & { windKmh: number | null }> {
  return cached(`metno:${lat.toFixed(2)},${lon.toFixed(2)}`, 15 * 60_000, async () => {
    const res = await fetch(`https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`, {
      headers: {
        "User-Agent": "NightshiftStorm/1.0 github.com/onchaindc/NIGHTSHIFT ops@nightshift-telegraph.vercel.app",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`met.no HTTP ${res.status}`);
    const body = (await res.json()) as {
      properties?: { timeseries?: { time: string; data: { instant?: { details?: { wind_speed?: number } }; next_1_hours?: { details?: { precipitation_amount?: number } } } }[] };
    };
    const ts = body.properties?.timeseries ?? [];
    const winds: number[] = [];
    let precip = 0;
    for (const e of ts.slice(0, Math.max(windowHours, 1))) {
      const ws = e.data?.instant?.details?.wind_speed;
      if (typeof ws === "number") winds.push(ws * 3.6);
      const p = e.data?.next_1_hours?.details?.precipitation_amount;
      if (typeof p === "number") precip += p;
    }
    return {
      peakGustKmh: null,
      precipMm: precip > 0 ? Math.round(precip * 10) / 10 : 0,
      windKmh: winds.length ? Math.round(Math.max(...winds) * 10) / 10 : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

function riskLevelOf(score: number): "LOW" | "MODERATE" | "HIGH" | "SEVERE" {
  if (score >= 0.75) return "SEVERE";
  if (score >= 0.5) return "HIGH";
  if (score >= 0.25) return "MODERATE";
  return "LOW";
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const areaParam = param(url, ["state", "area", "place", "region", "location"]);
  const windowHours = Math.min(Number(param(url, ["window_hours", "window"])) || 24, 168);

  const loc = await resolveLocation(areaParam, query);
  if (!loc) {
    return NextResponse.json(
      answer({
        verdict: "location_not_resolved",
        confidence: 0.05,
        reason: `No resolvable place in "${areaParam || query}" — locations resolve globally via Open-Meteo geocoding, with an instant US state/city table; served sources: ${SOURCE}.`,
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const probeText = `${areaParam} ${query}`;
  const alertList: StormAnswer["alerts"] = [];
  const alertSources: string[] = [];
  let worstRank = 0;
  let worstEvent: string | null = null;
  let worstSeverity: string | null = null;
  let failedSources: string[] = [];
  let gdacsCount = 0;

  // --- NWS (US states/territories) ---
  // A city/place ask reads the point feed (city-level truth — a Miami
  // question must not inherit another Florida county's Flood Warning); a
  // state ask reads the area feed. Point queries win whenever coordinates
  // and point granularity are available.
  let nwsStormCount = 0;
  let nwsOtherCount = 0;
  if (loc.countryCode === "US" || loc.stateCode) {
    const usePoint = loc.granularity === "point" && loc.lat !== null && loc.lon !== null;
    try {
      const alerts = await nwsAlerts(usePoint ? null : loc.stateCode, usePoint ? loc.lat : null, usePoint ? loc.lon : null);
      if (alerts.length > 0 && !alertSources.includes("NWS")) alertSources.push("NWS");
      for (const f of alerts) {
        const p = f.properties ?? {};
        const sev = (p.severity ?? "unknown").toLowerCase();
        const ev = p.event ?? "unknown event";
        if (STORM_EVENT_RE.test(ev)) {
          nwsStormCount += 1;
          const rank = SEVERITY_RANK[sev] ?? 0;
          if (rank > worstRank) { worstRank = rank; worstEvent = ev; worstSeverity = sev; }
          if (alertList.filter((a) => a.source === "NWS").length < 6) {
            alertList.push({
              event: ev,
              area_desc: p.areaDesc ?? null,
              severity: sev,
              headline: p.headline ?? null,
              onset: p.onset ?? null,
              ends: p.ends ?? null,
              distance_km: null,
              source: "NWS",
            });
          }
        } else {
          nwsOtherCount += 1;
        }
      }
    } catch (err) {
      failedSources.push(`NWS: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // --- GDACS (global) ---
  try {
    const events = await gdacsEvents();
    const relevant = relevantGdacsEvents(events, loc, probeText);
    for (const { event, distanceKm } of relevant) {
      const rank = GDACS_LEVEL_RANK[event.alertLevel ?? ""] ?? (event.alertLevel ? 1 : 0);
      if (rank > worstRank) { worstRank = rank; worstEvent = event.title; worstSeverity = event.alertLevel ?? "unknown"; }
      if (!alertSources.includes("GDACS")) alertSources.push("GDACS");
      alertList.push({
        event: event.title,
        area_desc: event.country,
        severity: event.alertLevel ?? "unknown",
        headline: event.description.slice(0, 160) || null,
        onset: null,
        ends: null,
        distance_km: distanceKm,
        source: "GDACS",
      });
    }
    gdacsCount = relevant.length;
  } catch (err) {
    failedSources.push(`GDACS: ${err instanceof Error ? err.message : String(err)}`);
  }

  // --- Open-Meteo forecast (fills the graded gust/precip fields) ---
  let gust: number | null = null;
  let precip: number | null = null;
  let windKmh: number | null = null;
  if (loc.lat !== null && loc.lon !== null) {
    try {
      const f = await openMeteoForecast(loc.lat, loc.lon, windowHours);
      gust = f.peakGustKmh;
      precip = f.precipMm;
    } catch {
      try {
        const m = await metNoFallback(loc.lat, loc.lon, windowHours);
        precip = m.precipMm;
        windKmh = m.windKmh;
        if (!alertSources.includes("met.no")) alertSources.push("met.no");
      } catch (err) {
        failedSources.push(`forecast: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // --- risk composition: active storm alerts first, forecast second ---
  const stormAlertCount = nwsStormCount + gdacsCount;
  let score = 0;
  if (stormAlertCount > 0) score = Math.min(0.9, 0.2 * worstRank + 0.02 * stormAlertCount);
  if (gust !== null) {
    if (gust >= 120) score = Math.max(score, 0.85);
    else if (gust >= 90) score = Math.max(score, 0.65);
    else if (gust >= 60) score = Math.max(score, 0.45);
    else if (gust >= 40) score = Math.max(score, 0.25);
    else score = Math.max(score, 0.1);
  }
  if (precip !== null) {
    if (precip >= 50) score = Math.max(score, 0.7);
    else if (precip >= 25) score = Math.max(score, 0.5);
    else if (precip >= 10) score = Math.max(score, 0.3);
    else if (precip >= 2) score = Math.max(score, 0.15);
  }
  if (alertList.length === 0 && gust === null && precip === null && failedSources.length > 0) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        location: loc.label,
        country: loc.country,
        latitude: loc.lat,
        longitude: loc.lon,
        confidence: 0.1,
        reason: `All weather reads failed (${failedSources.join("; ")}) — no risk state is guessed.`,
      }),
      { headers: jsonHeaders(30, 300) },
    );
  }
  score = Math.min(1, Math.round(score * 1000) / 1000);
  const riskLevel = riskLevelOf(score);
  const windowNote = `next ${windowHours} h`;
  const locationLabel = loc.label;

  // Verdict-first answer text — the judgment evaluator grades this against a
  // reference answer, so lead with Yes/No + the concrete facts, then numbers.
  let verdictText: string;
  if (stormAlertCount > 0) {
    const named = alertList.slice(0, 3).map((a) => a.event).join("; ");
    verdictText = `Yes — ${stormAlertCount} active storm/severe-weather alert${stormAlertCount === 1 ? "" : "s"} for ${locationLabel}: ${named}. Worst severity: ${worstSeverity ?? "unknown"} (${worstEvent ?? "unknown"}).`;
  } else {
    const otherNote = nwsOtherCount > 0
      ? ` (${nwsOtherCount} unrelated non-storm NWS ${nwsOtherCount === 1 ? "advisory is" : "advisories are"} in effect, not storm-related)`
      : "";
    verdictText = `No — there are no active storm, hurricane or severe-weather alerts for ${locationLabel} right now${otherNote}.`;
  }
  const forecastBits: string[] = [];
  if (gust !== null) forecastBits.push(`peak gust ~${gust} km/h`);
  else if (windKmh !== null) forecastBits.push(`sustained wind up to ~${windKmh} km/h`);
  if (precip !== null) forecastBits.push(`~${precip} mm precipitation`);
  const forecastSentence = forecastBits.length > 0
    ? ` Forecast for the ${windowNote}: ${forecastBits.join(", ")} — ${riskLevel.toLowerCase()} disruption risk.`
    : ` No forecast read was available; risk reflects active alerts only.`;
  const sourceSentence = ` Sources: ${alertSources.length > 0 ? `${alertSources.join(" + ")} active-alert feeds` : "active-alert feeds"}${gust !== null || precip !== null || windKmh !== null ? " + live forecast" : ""} (keyless, read live).`;

  return NextResponse.json(
    answer({
      available: true,
      verified: true,
      verdict: stormAlertCount > 0 ? "alerts_active" : "no_active_alerts",
      location: locationLabel,
      country: loc.country,
      latitude: loc.lat,
      longitude: loc.lon,
      risk_score: score,
      risk_level: riskLevel,
      peak_gust_kmh: gust,
      precipitation_mm: precip,
      window: `${windowNote} (read live)`,
      active_count: stormAlertCount,
      worst_severity: worstSeverity,
      worst_event: worstEvent,
      alert_sources: alertSources,
      alerts: alertList.slice(0, 8),
      confidence: 0.95,
      reason: `Answered from ${alertSources.length > 0 ? alertSources.join(", ") : "no alert feed"}${gust !== null || precip !== null || windKmh !== null ? " + live forecast" : ""}${failedSources.length > 0 ? ` (degraded: ${failedSources.join("; ")})` : ""}.`,
      answer: `${verdictText}${forecastSentence}${sourceSentence}`,
    }),
    { headers: jsonHeaders(60, 300) },
  );
}

const route = minerRoute({ slug: "nightshift-storm", minerId: 0, intents: ["STORM_ALERT_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);
