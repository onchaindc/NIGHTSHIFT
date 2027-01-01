import { NextRequest, NextResponse } from "next/server";
import { cached, extractPlace, getJson, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — WEATHER_CHECK_TEMPERATURE.
 *
 * "What is the current temperature in Tokyo?" → Open-Meteo (keyless, no API
 * key, no attribution wall): geocoding resolves the place, then the forecast
 * API returns the live station-observed temperature. The scored field is
 * `temperature_c`, mirrored under `current_temperature_c`/`temp_c`/
 * `temperature`; Fahrenheit is provided alongside. Unknown places are
 * "not found", never a guessed temperature.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface GeoResult {
  name: string;
  latitude: number;
  longitude: number;
  country?: string;
  country_code?: string;
  admin1?: string;
  population?: number;
}

interface WeatherAnswer {
  available: boolean;
  verdict: "ok" | "location_not_identified" | "location_not_found" | "upstream_error";
  location: string | null;
  country: string | null;
  temperature_c: number | null;
  current_temperature_c: number | null;
  temp_c: number | null;
  temperature: number | null;
  temperature_f: number | null;
  apparent_temperature_c: number | null;
  observed_at: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<WeatherAnswer> & Pick<WeatherAnswer, "verdict" | "confidence" | "reason">): WeatherAnswer {
  const out: WeatherAnswer = {
    available: false,
    location: null,
    country: null,
    temperature_c: null,
    current_temperature_c: null,
    temp_c: null,
    temperature: null,
    temperature_f: null,
    apparent_temperature_c: null,
    observed_at: null,
    source: "Open-Meteo (geocoding-api.open-meteo.com + api.open-meteo.com, keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

const COUNTRY_ALIASES: Record<string, string> = {
  USA: "United States",
  US: "United States",
  UK: "United Kingdom",
  UAE: "United Arab Emirates",
};

async function geocode(place: string): Promise<GeoResult[]> {
  const normalized = COUNTRY_ALIASES[place.trim().toUpperCase()] ?? place.trim();
  place = normalized;
  return cached(`geo:${place.toLowerCase()}`, 60 * 60_000, async () => {
    const attempt = () =>
      getJson<{ results?: GeoResult[] }>(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&count=5&language=en&format=json`,
      ).then((b) => b.results ?? []);
    let results: GeoResult[] = [];
    for (let i = 0; i < 2 && !results.length; i++) {
      try {
        results = await attempt();
      } catch {
        // flaky edge: fall through to the next geocoder
      }
    }
    if (results.length) return results;
    try {
      const nom = await getJson<Record<string, unknown>[]>(
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(place)}&format=json&limit=1&addressdetails=1`,
        14_000,
      );
      if (nom.length) {
        const r = nom[0] as { lat?: string; lon?: string; name?: string; display_name?: string; address?: { country?: string } };
        return [
          {
            name: r.name || (r.display_name ?? place).split(",")[0].trim(),
            latitude: Number(r.lat),
            longitude: Number(r.lon),
            country: r.address?.country,
          },
        ];
      }
    } catch {
      // fall through to photon
    }
    try {
      const ph = await getJson<{ features?: { geometry?: { coordinates?: [number, number] }; properties?: { city?: string; country?: string } }[] }>(
        `https://photon.komoot.io/api/?q=${encodeURIComponent(place)}&limit=1`,
        14_000,
      );
      const f = ph.features?.[0];
      if (f?.geometry?.coordinates) {
        const [lon, lat] = f.geometry.coordinates;
        return [{ name: f.properties?.city ?? place, latitude: lat, longitude: lon, country: f.properties?.country }];
      }
    } catch {
      // all geocoders failed
    }
    return [];
  });
}

/** One retry — the weather API's edge occasionally drops a connection cold. */
async function currentTemp(lat: number, lon: number): Promise<{ temperature_2m: number; apparent_temperature: number; time: string }> {
  let lastErr: unknown;
  for (let i = 0; i < 2; i++) {
    try {
      const body = await getJson<{ current?: { temperature_2m: number; apparent_temperature: number; time: string } }>(
        `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,apparent_temperature`,
      );
      if (!body.current || typeof body.current.temperature_2m !== "number") throw new Error("Open-Meteo returned no current block");
      return body.current;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Open-Meteo read failed");
}

function capitalizePlace(name: string): string {
  return name.replace(/(^|[\s'-])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase());
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["location", "city", "place"]);

  const place = stated || extractPlace(query);
  if (!place) {
    return NextResponse.json(
      answer({
        verdict: "location_not_identified",
        confidence: 0.01,
        reason: "No place name in the question — no temperature is guessed.",
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  let results: GeoResult[];
  try {
    results = await geocode(place);
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        confidence: 0,
        reason: `Geocoding failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed from a failed read.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!results.length) {
    return NextResponse.json(
      answer({ verdict: "location_not_found", location: place, confidence: 0.6, reason: `"${place}" is not a known location in the geocoder.` }),
      { headers: jsonHeaders(300, 3600) },
    );
  }
  // Prefer the most significant match (geocoder ranks by relevance/population).
  const geo = { ...results[0], name: capitalizePlace(results[0].name) };
  try {
    const cur = await currentTemp(geo.latitude, geo.longitude);
    const c = roundNum(cur.temperature_2m);
    const f = roundNum(c * 1.8 + 32);
    const where = [geo.name, geo.admin1, geo.country].filter(Boolean).join(", ");
    return NextResponse.json(
      answer({
        available: true,
        verdict: "ok",
        location: where,
        country: geo.country ?? null,
        temperature_c: c,
        current_temperature_c: c,
        temp_c: c,
        temperature: c,
        temperature_f: f,
        apparent_temperature_c: roundNum(cur.apparent_temperature),
        observed_at: cur.time ?? null,
        confidence: 0.97,
        reason: `Temperature ${c}°C read live from Open-Meteo for ${where} (observed ${cur.time} UTC-offset-local time).`,
        answer: `It is currently ${c}°C (${f}°F) in ${where}.`,
      }),
      { headers: jsonHeaders(300, 900) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        location: geo.name,
        confidence: 0,
        reason: `Weather read failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-weather", minerId: 6239, intents: ["WEATHER_CHECK_TEMPERATURE"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);