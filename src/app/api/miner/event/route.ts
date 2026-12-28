import { NextRequest, NextResponse } from "next/server";
import { cached, getJson, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { extractIsoDate, geocodePlace } from "@/lib/miner-geo";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — EVENT_HAZARD_VERIFY.
 *
 * "Did a hazard actually hit this place on this date?" — answered from the
 * agencies that measure the events, keyless: USGS for earthquakes, Open-Meteo's
 * historical archive for the day's measured precipitation/wind/temperature at
 * the resolved coordinates, and NASA EONET for wildfire/storm events near the
 * location. Every measured number is the scored field; a date with no hazard
 * evidence is no_hazard_found — stated as "the sources show nothing", never
 * "nothing happened" beyond the queried window and radius.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface HazardAnswer {
  available: boolean;
  verdict: "hazard_observed" | "no_hazard_found" | "cannot_verify" | "place_not_identified" | "date_not_identified" | "upstream_error";
  place: string | null;
  date: string | null;
  latitude: number | null;
  longitude: number | null;
  quake_count: number | null;
  max_quake_magnitude: number | null;
  precipitation_mm: number | null;
  max_wind_gust_kmh: number | null;
  max_temp_c: number | null;
  eonet_events_nearby: number | null;
  sources_read: string[] | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<HazardAnswer> & Pick<HazardAnswer, "verdict" | "confidence" | "reason">): HazardAnswer {
  const out: HazardAnswer = {
    available: false,
    place: null,
    date: null,
    latitude: null,
    longitude: null,
    quake_count: null,
    max_quake_magnitude: null,
    precipitation_mm: null,
    max_wind_gust_kmh: null,
    max_temp_c: null,
    eonet_events_nearby: null,
    sources_read: [],
    source: "USGS FDSN + Open-Meteo historical archive + NASA EONET (keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

interface UsgsResponse {
  features?: { properties?: { mag?: number | null; place?: string; time?: number } }[];
}

interface ArchiveResponse {
  daily?: { precipitation_sum?: (number | null)[]; wind_gusts_10m_max?: (number | null)[]; temperature_2m_max?: (number | null)[] };
}

interface EonetResponse {
  events?: {
    title?: string;
    geometry?: { date?: string; coordinates?: [number, number] }[];
  }[];
}

const RADIUS_KM = 150;

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const statedPlace = param(url, ["place", "location"]);
  const statedDate = param(url, ["date"]);

  const place = (statedPlace || query || "").trim().slice(0, 300);
  if (!place) {
    return NextResponse.json(
      answer({ verdict: "place_not_identified", confidence: 0.01, reason: "No place in the request — nothing is checked or guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }
  const relative = !statedDate && !extractIsoDate(query)
    ? /\btomorrow\b/i.test(query) ? 1 : /\btoday\b/i.test(query) ? 0 : null
    : null;
  const date = (statedDate || extractIsoDate(query) || (relative !== null
    ? new Date(Date.now() + relative * 86_400_000).toISOString().slice(0, 10)
    : "")).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json(
      answer({ verdict: "date_not_identified", place, confidence: 0.01, reason: "No date in YYYY-MM-DD form (and no today/tomorrow token) in the request — hazard checks are per-date; nothing is guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    const geoResults = await geocodePlace(place.split(/\s+on\s+|\s+in\s+|\s+\d{4}-/i)[0] || place);
    if (!geoResults.length) {
      return NextResponse.json(
        answer({ verdict: "place_not_identified", place, date, confidence: 0.6, reason: `"${place}" is not a known location in the geocoder.` }),
        { headers: jsonHeaders(300, 3600) },
      );
    }
    const geo = geoResults[0];
    const sources: string[] = [];

    // Earthquakes: USGS within the radius, on the UTC date.
    let quakeCount: number | null = null;
    let maxMag: number | null = null;
    try {
      const u = await getJson<UsgsResponse>(
        `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=${date}&endtime=${nextDay(date)}&latitude=${geo.latitude}&longitude=${geo.longitude}&maxradiuskm=${RADIUS_KM}&orderby=magnitude`,
        15_000,
      );
      const mags = (u.features ?? []).map((f) => f.properties?.mag).filter((m): m is number => typeof m === "number");
      quakeCount = mags.length;
      maxMag = mags.length ? roundNum(Math.max(...mags)) : 0;
      sources.push("USGS");
    } catch {
      sources.push("USGS (unavailable)");
    }

    // Weather archive: measured daily values at the location.
    let precip: number | null = null;
    let gust: number | null = null;
    let tempMax: number | null = null;
    try {
      const a = await getJson<ArchiveResponse>(
        `https://archive-api.open-meteo.com/v1/archive?latitude=${geo.latitude}&longitude=${geo.longitude}&start_date=${date}&end_date=${date}&daily=precipitation_sum,wind_gusts_10m_max,temperature_2m_max`,
        15_000,
      );
      precip = a.daily?.precipitation_sum?.[0] ?? null;
      gust = a.daily?.wind_gusts_10m_max?.[0] ?? null;
      tempMax = a.daily?.temperature_2m_max?.[0] ?? null;
      if (precip !== null) precip = roundNum(precip);
      if (gust !== null) gust = roundNum(gust);
      if (tempMax !== null) tempMax = roundNum(tempMax);
      sources.push("Open-Meteo archive");
    } catch {
      sources.push("Open-Meteo archive (unavailable)");
    }

    // EONET: wildfire/storm events near the point, within a +-2 day window.
    let eonetNearby: number | null = null;
    try {
      const target = new Date(`${date}T00:00:00Z`).getTime();
      const eonet = await cached("eonet-events", 15 * 60_000, () =>
        getJson<EonetResponse>("https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=200", 15_000),
      );
      eonetNearby = (eonet.events ?? []).filter((e) => {
        const g = e.geometry?.[0];
        if (!g?.coordinates || typeof g.date !== "string") return false;
        const when = new Date(g.date).getTime();
        if (Math.abs(when - target) > 2 * 86_400_000) return false;
        const [lon, lat] = g.coordinates;
        return haversineKm(geo.latitude, geo.longitude, lat, lon) <= 300;
      }).length;
      sources.push("NASA EONET");
    } catch {
      sources.push("NASA EONET (unavailable)");
    }

    const evidence: string[] = [];
    if (quakeCount && quakeCount > 0) evidence.push(`${quakeCount} earthquake${quakeCount === 1 ? "" : "s"} (max M${maxMag}) within ${RADIUS_KM} km`);
    if (precip !== null && precip >= 20) evidence.push(`${precip} mm precipitation`);
    if (gust !== null && gust >= 75) evidence.push(`wind gusts to ${gust} km/h`);
    if (eonetNearby && eonetNearby > 0) evidence.push(`${eonetNearby} NASA EONET event${eonetNearby === 1 ? "" : "s"} within 300 km`);

    const measured = quakeCount !== null || precip !== null;
    const verdict: HazardAnswer["verdict"] = evidence.length ? "hazard_observed" : measured ? "no_hazard_found" : "cannot_verify";
    return NextResponse.json(
      answer({
        available: measured,
        verdict,
        place: [geo.name, geo.admin1, geo.country].filter(Boolean).join(", "),
        date,
        latitude: geo.latitude,
        longitude: geo.longitude,
        quake_count: quakeCount,
        max_quake_magnitude: maxMag,
        precipitation_mm: precip,
        max_wind_gust_kmh: gust,
        max_temp_c: tempMax,
        eonet_events_nearby: eonetNearby,
        sources_read: sources,
        confidence: measured ? 0.9 : 0.3,
        reason:
          evidence.length
            ? `For ${date} near ${geo.name}: ${evidence.join("; ")} — measured by ${sources.filter((s) => !s.includes("unavailable")).join(", ")}.`
            : measured
              ? `For ${date} near ${geo.name}: no earthquake within ${RADIUS_KM} km, no heavy precipitation (measured ${precip ?? "—"} mm), no extreme gust (measured ${gust ?? "—"} km/h), no EONET event within 300 km.`
              : `All upstream sources failed; nothing is claimed about ${date} near ${geo.name}.`,
        answer: evidence.length
          ? `Hazard evidence for ${place} on ${date}: ${evidence.join("; ")}.`
          : measured
            ? `No hazard evidence in the queried sources for ${place} on ${date} (${RADIUS_KM} km radius / measured daily values).`
            : `The hazard sources could not be read for ${date}; nothing is claimed.`,
      }),
      { headers: jsonHeaders(300, 3600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        place,
        date,
        confidence: 0,
        reason: `Hazard source read failed (${err instanceof Error ? err.message : String(err)}); no verdict is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
const route = minerRoute({ slug: "nightshift-event", minerId: 0, intents: ["EVENT_HAZARD_VERIFY"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);