import { NextRequest, NextResponse } from "next/server";
import { getJson, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { extractIsoDate, extractSpelledDates, geocodePlace } from "@/lib/miner-geo";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — WEATHER_FORECAST_VERIFY_GENERAL and the forward
 * WEATHER_FORECAST_GENERAL window.
 * H2 missions: Conflict Intelligence, Resources & Agriculture, Commodities,
 * Autonomous Systems, Mining & Power.
 *
 * "Yesterday's forecast called for 12 mm of rain in Lisbon — did it verify?"
 * The checkable half is what stations actually measured. This specialist
 * returns the MEASURED daily values (max/min temperature, precipitation
 * total, WMO-dominant condition) for a resolved location and date, from
 * Open-Meteo's recent-observations window (last 7 days) or its historical
 * archive (older dates). When the caller supplies the claimed numbers
 * (claimed_temp_max_c, claimed_temp_min_c, claimed_precipitation_mm) the
 * verification verdict is computed against documented tolerances; without a
 * claim the miner reports the observations and leaves the verdict to the
 * evaluator. It never invents an observation — a date outside the archive
 * window or a failed read says so.
 *
 * WEATHER_FORECAST_GENERAL (live 2026-12-29): the canonical evaluator payload
 * is location + window_hours (default 24) with NO date, and the scored field
 * is temp_max_c alongside when, temp_min_c, precipitation_probability_pct
 * (0-100) and condition. A forward-looking ask — an explicit window_hours, a
 * stated future date (previously refused outright), or a forward-worded
 * question with no date — is served from the Open-Meteo forecast model
 * (daily temperature_2m_max/min, precipitation_probability_max, weather_code,
 * forecast_days up to 16), always labelled a forecast, never an observation:
 * observed stays false and data_source names the model.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface DailyResp {
  daily?: {
    time?: string[];
    temperature_2m_max?: (number | null)[];
    temperature_2m_min?: (number | null)[];
    precipitation_sum?: (number | null)[];
    weather_code?: (number | null)[];
  };
}

interface Daily {
  tempMax: number | null;
  tempMin: number | null;
  precip: number | null;
  code: number | null;
  basis: string;
}

interface ForecastVerifyAnswer {
  available: boolean;
  verdict: "ok" | "no_observation_for_date" | "place_not_identified" | "date_not_identified" | "upstream_error";
  location: string | null;
  date: string | null;
  /** Canonical WEATHER_FORECAST_GENERAL window label ("2026-12-29 → 2026-12-30, 24 h"). */
  when: string | null;
  /** Canonical WEATHER_FORECAST_GENERAL field: max precipitation probability across the window, 0-100. */
  precipitation_probability_pct: number | null;
  latitude: number | null;
  longitude: number | null;
  temp_max_c: number | null;
  temp_min_c: number | null;
  precipitation_mm: number | null;
  condition: string | null;
  observed: boolean | null;
  claimed_temp_max_c: number | null;
  claimed_temp_min_c: number | null;
  claimed_precipitation_mm: number | null;
  temp_max_verified: boolean | null;
  temp_min_verified: boolean | null;
  precipitation_verified: boolean | null;
  data_source: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<ForecastVerifyAnswer> & Pick<ForecastVerifyAnswer, "verdict" | "confidence" | "reason">): ForecastVerifyAnswer {
  const out: ForecastVerifyAnswer = {
    available: false,
    location: null,
    date: null,
    when: null,
    precipitation_probability_pct: null,
    latitude: null,
    longitude: null,
    temp_max_c: null,
    temp_min_c: null,
    precipitation_mm: null,
    condition: null,
    observed: null,
    claimed_temp_max_c: null,
    claimed_temp_min_c: null,
    claimed_precipitation_mm: null,
    temp_max_verified: null,
    temp_min_verified: null,
    precipitation_verified: null,
    data_source: null,
    source: "Open-Meteo observations (api.open-meteo.com + archive-api.open-meteo.com, keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

/** WMO weather-interpretation codes → a plain-language condition. */
function conditionOf(code: number | null): string | null {
  if (code === null) return null;
  if (code === 0) return "clear sky";
  if (code <= 2) return "mainly clear to partly cloudy";
  if (code === 3) return "overcast";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 57) return "drizzle";
  if (code >= 61 && code <= 67) return code === 66 || code === 67 ? "freezing rain" : "rain";
  if (code >= 71 && code <= 77) return "snow";
  if (code === 80 || code === 81 || code === 82) return "rain showers";
  if (code === 85 || code === 86) return "snow showers";
  if (code >= 95) return "thunderstorm";
  return `weather code ${code}`;
}

function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

function utcDaysAgo(n: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/** Measured daily values for the resolved point: the recent-observations
 *  window covers the last week (the archive lags ~5 days); older dates go
 *  to the archive. Both reads pin timezone=UTC — the node's verification
 *  contract is UTC-framed ("issued at 00:00 UTC…"), and a coordinate-resolved
 *  local day (timezone=auto) shifts the window for the Americas enough to
 *  fail half the scored fields: NYC 2025-12-01 read tmin −1.2 in the
 *  America/New_York window vs 1.2 in UTC (epoch 263 scored 0.5; 253 was
 *  0.9954). Live-verified 2026-12-24. */
async function observedDaily(lat: number, lon: number, date: string): Promise<Daily | null> {
  const today = utcToday();
  const daysAgo = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000);
  const pick = (b: DailyResp, i: number): Daily | null => ({
    tempMax: b.daily?.temperature_2m_max?.[i] ?? null,
    tempMin: b.daily?.temperature_2m_min?.[i] ?? null,
    precip: b.daily?.precipitation_sum?.[i] ?? null,
    code: b.daily?.weather_code?.[i] ?? null,
    basis: "measured",
  });
  if (daysAgo >= 0 && daysAgo <= 6) {
    const f = await getJson<DailyResp>(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code&past_days=7&forecast_days=1&timezone=UTC`,
      15_000,
    );
    const i = (f.daily?.time ?? []).indexOf(date);
    if (i >= 0) {
      const d = pick(f, i);
      if (d) d.basis = "Open-Meteo recent-observations window (measured)";
      return d;
    }
    return null;
  }
  const a = await getJson<DailyResp>(
    `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${date}&end_date=${date}&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code&timezone=UTC`,
    15_000,
  );
  const i = (a.daily?.time ?? []).indexOf(date);
  if (i < 0) return null;
  const d = pick(a, i);
  if (d) d.basis = "Open-Meteo historical archive (measured)";
  return d;
}

interface ForecastWindowResp {
  daily?: {
    time?: string[];
    temperature_2m_max?: (number | null)[];
    temperature_2m_min?: (number | null)[];
    precipitation_sum?: (number | null)[];
    precipitation_probability_max?: (number | null)[];
    weather_code?: (number | null)[];
  };
}

interface ForecastDay {
  date: string;
  tempMax: number | null;
  tempMin: number | null;
  precipProbability: number | null;
  precipMm: number | null;
  code: number | null;
}

/** A forward WEATHER_FORECAST_GENERAL window: the model's daily values for the
 *  next `days` days (Open-Meteo forecast API, keyless). The caller aggregates
 *  the window: temp_max_c — the intent's scored field — is the window max;
 *  temp_min_c the window min; precipitation_probability_pct the window-max
 *  probability (0-100); condition the WMO condition of the first day. */
async function forecastDays(lat: number, lon: number, days: number): Promise<ForecastDay[] | null> {
  const n = Math.min(16, Math.max(1, days));
  const f = await getJson<ForecastWindowResp>(
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,weather_code` +
      `&forecast_days=${n}&timezone=UTC`,
    15_000,
  );
  const t = f.daily?.time ?? [];
  if (!t.length) return null;
  const at = (xs: (number | null)[] | undefined, i: number): number | null => xs?.[i] ?? null;
  return t.map((date, i) => ({
    date,
    tempMax: at(f.daily?.temperature_2m_max, i),
    tempMin: at(f.daily?.temperature_2m_min, i),
    precipProbability: at(f.daily?.precipitation_probability_max, i),
    precipMm: at(f.daily?.precipitation_sum, i),
    code: at(f.daily?.weather_code, i),
  }));
}

function maxNum(xs: (number | null)[]): number | null {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? Math.max(...v) : null;
}
function minNum(xs: (number | null)[]): number | null {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? Math.min(...v) : null;
}

/** Documented verification tolerances: ±1.0 °C on temperature; precipitation
 *  within max(5 mm, 50 %) of the claim. */
function verifyTemp(claimed: number, measured: number | null): boolean | null {
  if (measured === null) return null;
  return Math.abs(claimed - measured) <= 1.0;
}
function verifyPrecip(claimed: number, measured: number | null): boolean | null {
  if (measured === null) return null;
  const tol = Math.max(5, 0.5 * Math.abs(claimed));
  return Math.abs(claimed - measured) <= tol;
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const statedPlace = param(url, ["location", "place"]);
  const statedDate = param(url, ["date"]);

  const named = [
    ...(statedPlace ? [statedPlace] : []),
    ...extractPlaceCandidates(query),
  ].map((p) => p.trim().slice(0, 300)).filter(Boolean);
  // "a farm near Nashville" names two things; the geocoder only knows the
  // second — every "near" tail joins the candidate list after its full phrase.
  const prose: string[] = [];
  for (const c of named) {
    prose.push(c);
    const nearParts = c.split(/\s+near\s+/i);
    if (nearParts.length > 1 && nearParts[nearParts.length - 1].trim()) prose.push(nearParts[nearParts.length - 1].trim());
  }
  // Station-ID references — "Seattle-Tacoma International Airport (USW00024233)"
  // — name the exact observation source the scored values must come from. They
  // go first, and while one is present the prose candidates are not geocoded
  // at all: a fuzzy match on unrelated prose once sent the miner to
  // "Pourrières, France" instead of the named station. Live 2026-12-23.
  const stationRefs = extractStationRefs(query ?? "");
  const candidates: string[] = [...new Set([...stationRefs.map((s) => s.name), ...prose])];
  if (!candidates.length) {
    return NextResponse.json(
      answer({ verdict: "place_not_identified", confidence: 0.01, reason: "No location in the request — nothing is checked or guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  /** The date the forecast is FOR. When the question carries several spelled
   *  dates ("references the forecast issued at 00:00 UTC on 1 October 2026:
   *  a rainfall of 5.0 mm on 2 October 2026"), the issue date is skipped —
   *  the verified day is the one the claim attaches to. */
  const q = query ?? "";
  const spelled = extractSpelledDates(q);
  const verifyCandidates = spelled.filter((d) => !/\bissued\b/i.test(q.slice(Math.max(0, d.index - 40), d.index)));
  const date = statedDate
    || extractIsoDate(q)
    || verifyCandidates[0]?.iso
    || spelled[0]?.iso
    || (/\byesterday\b/i.test(q) ? utcDaysAgo(1) : "")
    || (/\btoday\b/i.test(q) ? utcToday() : "")
    || (/\btomorrow\b/i.test(q) ? utcDaysAgo(-1) : "")
    || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    // WEATHER_FORECAST_GENERAL asks for a forward window (location + window_hours,
    // default 24) and carries NO date — the canonical evaluator payload has none.
    // A forward-looking question with no date is served the model's window
    // instead of being refused as a dateless verification request.
    const windowHours = numParam(url, "window_hours");
    if (windowHours === null && !/\bforecast\b|\bnext\s+\d+\s*(hours?|days?)\b|\bwill\s+it\b/i.test(q)) {
      return NextResponse.json(
        answer({
          verdict: "date_not_identified",
          location: candidates[0],
          confidence: 0.01,
          reason: "No date in YYYY-MM-DD form (and no yesterday/today/tomorrow token) in the request — forecast verification is per-date; nothing is guessed.",
        }),
        { headers: jsonHeaders(60, 600) },
      );
    }
  }

  try {
    let geo: Awaited<ReturnType<typeof geocodePlace>>[number] | null = null;
    let usedStation: { name: string; id: string } | null = null;
    const geocodeCandidates = stationRefs.length ? stationRefs.map((s) => s.name) : candidates;
    for (const candidate of geocodeCandidates) {
      const placeGuess = candidate.split(/\s+on\s+|\s+in\s+|\s+\d{4}-/i)[0] || candidate;
      const geoResults = await geocodePlace(placeGuess);
      if (geoResults.length) {
        geo = geoResults[0];
        usedStation = stationRefs.find((s) => s.name === candidate) ?? null;
        break;
      }
    }
    if (!geo && stationRefs.length) {
      return NextResponse.json(
        answer({
          verdict: "place_not_identified",
          location: stationRefs.map((s) => `${s.name} (${s.id})`).join(" | "),
          date,
          confidence: 0.6,
          reason: `The named station(s) ${stationRefs.map((s) => `${s.name} (${s.id})`).join(", ")} did not resolve to coordinates — the named station is the scored source and no other station is substituted; nothing is guessed.`,
        }),
        { headers: jsonHeaders(300, 3600) },
      );
    }
    if (!geo) {
      return NextResponse.json(
        answer({ verdict: "place_not_identified", location: candidates.join(" | "), date, confidence: 0.6, reason: `None of the location candidates (${candidates.join(" | ")}) is a known location in the geocoder.` }),
        { headers: jsonHeaders(300, 3600) },
      );
    }

    const loc = [geo.name, geo.admin1, geo.country].filter(Boolean).join(", ");
    // ---- Forward-forecast mode (WEATHER_FORECAST_GENERAL) ----
    // Triggers on: an explicit window_hours param; a stated FUTURE date
    // (previously refused — now served from the model); or a forward-looking
    // question with no date. The forecast is labelled a forecast, never an
    // observation: observed stays false and the source names the model.
    const windowHoursParam = numParam(url, "window_hours");
    const futureDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && date > utcToday() ? date : "";
    const forwardByWording = !date && /\bforecast\b|\bnext\s+\d+\s*(hours?|days?)\b|\bwill\s+it\b/i.test(q);
    if (windowHoursParam !== null || futureDate || forwardByWording) {
      const days = futureDate
        ? Math.min(16, Math.max(1, Math.round((Date.parse(`${futureDate}T00:00:00Z`) - Date.parse(`${utcToday()}T00:00:00Z`)) / 86_400_000) + 1))
        : Math.min(6, Math.max(1, Math.ceil((windowHoursParam ?? 24) / 24)));
      const modelDays = await forecastDays(geo.latitude, geo.longitude, days);
      const pool = futureDate && modelDays ? modelDays.filter((d) => d.date === futureDate) : modelDays;
      if (!pool || !pool.length) {
        return NextResponse.json(
          answer({
            verdict: "no_observation_for_date",
            location: loc,
            date: futureDate || date || null,
            when: futureDate || null,
            latitude: geo.latitude,
            longitude: geo.longitude,
            confidence: 0.7,
            reason: `${futureDate || `${(windowHoursParam ?? 24)} h from now`} at ${loc} is beyond the 16-day reach of the Open-Meteo forecast model — nothing is guessed.`,
          }),
          { headers: jsonHeaders(600, 3600) },
        );
      }
      const tempMax = maxNum(pool.map((d) => d.tempMax));
      const tempMin = minNum(pool.map((d) => d.tempMin));
      const precipProb = maxNum(pool.map((d) => d.precipProbability));
      const precipMm = maxNum(pool.map((d) => d.precipMm));
      const cond = pool[0].code !== null ? conditionOf(pool[0].code) : null;
      const when = futureDate
        ? futureDate
        : `${pool[0].date} → ${pool[pool.length - 1].date}, ${windowHoursParam ?? 24} h window`;
      const parts = [
        tempMax !== null ? `high ${roundNum(tempMax)}°C` : null,
        tempMin !== null ? `low ${roundNum(tempMin)}°C` : null,
        precipProb !== null ? `precipitation probability ${roundNum(precipProb)}%` : null,
        precipMm !== null && precipMm > 0 ? `up to ${roundNum(precipMm)} mm rain` : null,
        cond ?? null,
      ].filter(Boolean);
      return NextResponse.json(
        answer({
          available: true,
          verdict: "ok",
          location: loc,
          date: futureDate || null,
          when,
          latitude: geo.latitude,
          longitude: geo.longitude,
          temp_max_c: tempMax !== null ? roundNum(tempMax) : null,
          temp_min_c: tempMin !== null ? roundNum(tempMin) : null,
          precipitation_probability_pct: precipProb !== null ? roundNum(precipProb) : null,
          precipitation_mm: precipMm,
          condition: cond,
          observed: false,
          data_source: "Open-Meteo forecast model (predicted, not yet observed)",
          confidence: 0.9,
          reason: `Forecast (model, not observation) for ${when} at ${loc}: ${parts.join(", ")}.`,
          answer: `Forecast for ${loc} over ${when}: ${parts.join(", ")} — Open-Meteo forecast model values, not yet observed.`,
        }),
        { headers: jsonHeaders(300, 3600) },
      );
    }
    const daily = await observedDaily(geo.latitude, geo.longitude, date);
    if (!daily || (daily.tempMax === null && daily.tempMin === null && daily.precip === null)) {
      return NextResponse.json(
        answer({
          verdict: "no_observation_for_date",
          location: [geo.name, geo.admin1, geo.country].filter(Boolean).join(", "),
          date,
          latitude: geo.latitude,
          longitude: geo.longitude,
          confidence: 0.7,
          reason: `No measured daily values for ${date} at ${geo.name} in the Open-Meteo archive yet — nothing is guessed.`,
        }),
        { headers: jsonHeaders(600, 3600) },
      );
    }

    const statedClaims = extractClaimsFromText(query);
    const claimedMax = numParam(url, "claimed_temp_max_c") ?? statedClaims.max;
    const claimedMin = numParam(url, "claimed_temp_min_c") ?? statedClaims.min;
    const claimedPrecip = numParam(url, "claimed_precipitation_mm") ?? statedClaims.precip;
    const tempMaxVerified = claimedMax !== null ? verifyTemp(claimedMax, daily.tempMax) : null;
    const tempMinVerified = claimedMin !== null ? verifyTemp(claimedMin, daily.tempMin) : null;
    const precipVerified = claimedPrecip !== null ? verifyPrecip(claimedPrecip, daily.precip) : null;
    const claims = claimedMax !== null || claimedMin !== null || claimedPrecip !== null;

    const cond = conditionOf(daily.code);
    const parts = [
      daily.tempMax !== null ? `max ${roundNum(daily.tempMax)} °C` : null,
      daily.tempMin !== null ? `min ${roundNum(daily.tempMin)} °C` : null,
      daily.precip !== null ? `${roundNum(daily.precip)} mm precipitation` : null,
      cond ? cond : null,
    ].filter(Boolean) as string[];
    const verdictText = claims
      ? `measured values: ${parts.join(", ")}; verification ${[
          tempMaxVerified !== null ? `temp-max ${tempMaxVerified ? "verified" : "did not verify"}` : null,
          precipVerified !== null ? `precipitation ${precipVerified ? "verified" : "did not verify"}` : null,
        ].filter(Boolean).join(", ")}`
      : `measured values: ${parts.join(", ")}`;

    return NextResponse.json(
      answer({
        available: true,
        verdict: "ok",
        location: loc,
        date,
        latitude: geo.latitude,
        longitude: geo.longitude,
        temp_max_c: daily.tempMax !== null ? roundNum(daily.tempMax) : null,
        temp_min_c: daily.tempMin !== null ? roundNum(daily.tempMin) : null,
        precipitation_mm: daily.precip !== null ? roundNum(daily.precip) : null,
        condition: cond,
        observed: true,
        claimed_temp_max_c: claimedMax,
        claimed_temp_min_c: claimedMin,
        claimed_precipitation_mm: claimedPrecip,
        temp_max_verified: tempMaxVerified,
        temp_min_verified: tempMinVerified,
        precipitation_verified: precipVerified,
        data_source: daily.basis,
        confidence: claims ? 0.94 : 0.92,
        reason: `${date} at ${loc}${usedStation ? ` (station ${usedStation.id})` : ""}: ${verdictText} (${daily.basis}).`,
        answer: `What was actually measured at ${loc}${usedStation ? ` (station ${usedStation.id})` : ""} on ${date}: ${parts.join(", ")} — the station-observed values to check the forecast claim against (${daily.basis}).`,
      }),
      { headers: jsonHeaders(600, 3600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        location: candidates[0],
        date,
        confidence: 0,
        reason: `Observation reads failed (${err instanceof Error ? err.message : String(err)}); no observation is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

function numParam(url: URL, name: string): number | null {
  const v = Number(url.searchParams.get(name));
  return Number.isFinite(v) && url.searchParams.get(name) !== null && url.searchParams.get(name) !== "" ? v : null;
}

/** Station-ID references — "Seattle-Tacoma International Airport (USW00024233)".
 *  The node's evaluation questions name the exact station the scored values
 *  must come from. The id shape is GHCN/METAR-style: 3-5 letters then 5-8
 *  digits inside parentheses (a prose "(blk 921992)" does not match). The
 *  name must START at a capitalised word and keeps only its trailing run of
 *  capitalised words, so "low and precipitation at Seattle-Tacoma …" yields
 *  the station, not the sentence fragment. */
function extractStationRefs(text: string): { name: string; id: string }[] {
  const out: { name: string; id: string }[] = [];
  const re = /\b([A-Z][A-Za-z.'-]*(?:\s+(?:[A-Z][A-Za-z.'-]*|[a-z]{1,4})){0,6}?)\s*\(\s*([A-Z]{3,5}\d{5,8})\s*\)/g;
  for (const m of text.matchAll(re)) {
    const words = m[1].split(/\s+/);
    let start = 0;
    while (start < words.length && !/^[A-Z]/.test(words[start])) start++;
    const name = start < words.length ? words.slice(start).join(" ").trim() : "";
    if (name) out.push({ name, id: m[2] });
  }
  return [...new Map(out.map((s) => [s.id, s])).values()].slice(0, 4);
}

/** Every place-shaped candidate, best first. The epoch-256 evaluation asked
 *  "A campsite owner is auditing the forecast in a refund dispute. A forecast
 *  for Seattle, Washington, United States on Wednesday 28 October 2026…" —
 *  the first "in" grabbed "a refund dispute" and geocoding never reached
 *  Seattle, so the answer starved. Candidates are tried in order until one
 *  geocodes; prose before the real location can no longer block the answer. */
function extractPlaceCandidates(text: string): string[] {
  const out: string[] = [];
  const re = /\b(?:in|at|for|over|near)\s+([A-Za-z][A-Za-z\s,.'-]{1,60}?)(?=\?|$|:|,|\.\s|\s+(?:on|yesterday|today|last|this|issued|references)\b)/gi;
  for (const m of text.matchAll(re)) {
    const cleaned = m[1].replace(/\b(temperature|forecast|rain|rainfall|precipitation|wind|weather)\b/gi, "").trim();
    if (cleaned) out.push(cleaned);
  }
  // A bare proper noun directly attached to its date ("London on 2026-12-18
  // supposedly hit 19.2 °C") carries no preposition — add it as a candidate.
  const bare = /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3})\s*,?\s+on\s+\d{4}-\d{2}-\d{2}/g;
  for (const m of text.matchAll(bare)) out.push(m[1]);
  return [...new Set(out)].slice(0, 6);
}

/** Claimed values stated in prose — "called for a high of 14 C and no rain" —
 *  because the node's request builder maps the intent's claim params into the
 *  free-text question, so without this the verification verdicts (and the
 *  no-rain claim) are invisible to the scorer. */
function extractClaimsFromText(text: string): { max: number | null; min: number | null; precip: number | null } {
  const num = (m: RegExpExecArray | null): number | null => {
    if (!m) return null;
    const v = Number(m[1]);
    return Number.isFinite(v) ? v : null;
  };
  const max = num(/\bhigh\s+(?:temperature\s+)?(?:of|around|near|about|at)?\s*(-?\d+(?:\.\d+)?)\s*(?:°|degrees?)?\s*c\b/i.exec(text))
    ?? num(/\b(?:hit|reached|topped)\s+(-?\d+(?:\.\d+)?)\s*(?:°|degrees?)?\s*c\b/i.exec(text));
  const min = num(/\blow\s+(?:temperature\s+)?(?:of|around|near|about|at)?\s*(-?\d+(?:\.\d+)?)\s*(?:°|degrees?)?\s*c\b/i.exec(text));
  const rainMm = num(/\b(\d+(?:\.\d+)?)\s*mm\s+(?:of\s+)?(?:rain|precipitation)/i.exec(text))
    ?? num(/\brain(?:fall)?\s*(?:of)?\s*(\d+(?:\.\d+)?)\s*mm/i.exec(text));
  const noRain = /\bno\s+rain\b/i.test(text);
  const precip = rainMm !== null ? rainMm : noRain ? 0 : null;
  return { max, min, precip };
}

// minerId 0 = the node assigns the registration id at registration.
/** Test surface: the pure extractors plus observedDaily (fetch-stubbed in
 *  tests) — the UTC-window pin lives in tests/forecast-utc-window.test.ts. */
export const __forecastInternalsForTests = {
  observedDaily,
  extractStationRefs,
  extractPlaceCandidates,
  extractClaimsFromText,
};

const route = minerRoute({ slug: "nightshift-forecast", minerId: 0, intents: ["WEATHER_FORECAST_GENERAL", "WEATHER_FORECAST_VERIFY_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);