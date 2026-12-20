import { NextRequest, NextResponse } from "next/server";
import { getJson, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { extractIsoDate, geocodePlace } from "@/lib/miner-geo";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — WEATHER_FORECAST_VERIFY_GENERAL.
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
 *  to the archive. Null when the date has no observation yet. */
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
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code&past_days=7&forecast_days=1&timezone=auto`,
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
    `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${date}&end_date=${date}&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code&timezone=auto`,
    15_000,
  );
  const i = (a.daily?.time ?? []).indexOf(date);
  if (i < 0) return null;
  const d = pick(a, i);
  if (d) d.basis = "Open-Meteo historical archive (measured)";
  return d;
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

  const place = (statedPlace || extractPlaceFrom(query) || "").trim().slice(0, 300);
  if (!place) {
    return NextResponse.json(
      answer({ verdict: "place_not_identified", confidence: 0.01, reason: "No location in the request — nothing is checked or guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  let date = statedDate || extractIsoDate(query) || "";
  if (!date && /\byesterday\b/i.test(query)) date = utcDaysAgo(1);
  if (!date && /\btoday\b/i.test(query)) date = utcToday();
  if (!date && /\btomorrow\b/i.test(query)) date = utcDaysAgo(-1);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json(
      answer({
        verdict: "date_not_identified",
        location: place,
        confidence: 0.01,
        reason: "No date in YYYY-MM-DD form (and no yesterday/today/tomorrow token) in the request — forecast verification is per-date; nothing is guessed.",
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }
  if (date > utcToday()) {
    return NextResponse.json(
      answer({
        verdict: "no_observation_for_date",
        location: place,
        date,
        confidence: 0.8,
        reason: `${date} is in the future — there is no observation to verify against yet; nothing is guessed.`,
      }),
      { headers: jsonHeaders(300, 3600) },
    );
  }

  try {
    const geoResults = await geocodePlace(place.split(/\s+on\s+|\s+in\s+|\s+\d{4}-/i)[0] || place);
    if (!geoResults.length) {
      return NextResponse.json(
        answer({ verdict: "place_not_identified", location: place, date, confidence: 0.6, reason: `"${place}" is not a known location in the geocoder.` }),
        { headers: jsonHeaders(300, 3600) },
      );
    }
    const geo = geoResults[0];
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

    const claimedMax = numParam(url, "claimed_temp_max_c");
    const claimedMin = numParam(url, "claimed_temp_min_c");
    const claimedPrecip = numParam(url, "claimed_precipitation_mm");
    const tempMaxVerified = claimedMax !== null ? verifyTemp(claimedMax, daily.tempMax) : null;
    const tempMinVerified = claimedMin !== null ? verifyTemp(claimedMin, daily.tempMin) : null;
    const precipVerified = claimedPrecip !== null ? verifyPrecip(claimedPrecip, daily.precip) : null;
    const claims = claimedMax !== null || claimedMin !== null || claimedPrecip !== null;

    const loc = [geo.name, geo.admin1, geo.country].filter(Boolean).join(", ");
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
        reason: `${date} at ${loc}: ${verdictText} (${daily.basis}).`,
        answer: `What was actually measured at ${loc} on ${date}: ${parts.join(", ")} — the station-observed values to check the forecast claim against (${daily.basis}).`,
      }),
      { headers: jsonHeaders(600, 3600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        location: place,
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

/** A location token from a verification-style question ("… in Lisbon …"). */
function extractPlaceFrom(text: string): string | null {
  const m = /\b(?:in|at|for|over)\s+([A-Za-z][A-Za-z\s,.'-]{1,60}?)(?=\?|$|:|,|\.\s|\s+(?:on|yesterday|today|last|this)\b)/i.exec(text);
  if (m) return m[1].replace(/\b(temperature|forecast|rain|rainfall|precipitation|wind|weather)\b/gi, "").trim();
  return null;
}

// minerId 0 = the node assigns the registration id at registration.
export const GET = minerRoute({ slug: "nightshift-forecast", minerId: 0, intents: ["WEATHER_FORECAST_VERIFY_GENERAL"] }, handle);
