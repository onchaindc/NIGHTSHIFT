/**
 * Shared geocoding for the specialist miner routes (site, event).
 *
 * The same keyless ladder the weather miner uses — Open-Meteo's geocoder,
 * Nominatim, then Photon — extracted so every place-resolving specialist
 * answers from one vetted implementation instead of three divergent copies.
 * Unknown places come back as an empty list; callers render their own
 * "not identified" verdict, never a guessed coordinate.
 */

import { cached, getJson } from "@/lib/minerx";

/** Nominatim's usage policy requires an application-identifying User-Agent;
 *  generic browser UAs are rejected with their custom 629 block. */
const OSM_UA = "NIGHTSHIFT-MinerFleet/1.0 (https://github.com/onchaindc/NIGHTSHIFT)";

export interface GeoResult {
  name: string;
  latitude: number;
  longitude: number;
  country?: string;
  country_code?: string;
  admin1?: string;
  population?: number;
  /** Present only when the match came from Nominatim with the mapped-object
   *  facts attached — the site specialist scores on these. */
  osmType?: string;
  osmId?: number;
  osmClass?: string;
  osmTypeLabel?: string;
}

/** One shared geocoder ladder. Results are cached per place for an hour —
 *  places do not move, and every geocoder here rate-limits aggressively. */
const COUNTRY_ALIASES: Record<string, string> = {
  USA: "United States",
  US: "United States",
  UK: "United Kingdom",
  UAE: "United Arab Emirates",
};

export async function geocodePlace(place: string): Promise<GeoResult[]> {
  const normalized = COUNTRY_ALIASES[place.trim().toUpperCase()] ?? place.trim();
  return cached(`geo:${normalized.toLowerCase()}`, 60 * 60_000, async () => {
    // Use the normalized name for every geocoder call below.
    place = normalized;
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
        { "User-Agent": OSM_UA, "Accept-Encoding": "gzip" },
      );
      if (nom.length) {
        const r = nom[0] as {
          lat?: string;
          lon?: string;
          name?: string;
          display_name?: string;
          class?: string;
          type?: string;
          osm_type?: string;
          osm_id?: number;
          address?: { country?: string; state?: string };
        };
        if (typeof r.lat === "string" && typeof r.lon === "string") {
          return [
            {
              name: r.name || (r.display_name ?? place).split(",")[0].trim(),
              latitude: Number(r.lat),
              longitude: Number(r.lon),
              country: r.address?.country,
              admin1: r.address?.state,
              // Nominatim hands back the mapped-object facts the site
              // specialist scores on; the other geocoders do not.
              ...(r.osm_type && r.osm_id
                ? { osmType: r.osm_type, osmId: r.osm_id, osmClass: r.class, osmTypeLabel: r.type }
                : {}),
            },
          ];
        }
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

/** OSM-first geocoding for the site specialist: Nominatim answers with the
 *  mapped-object facts (osm_type/osm_id/class/type) that the verdict scores
 *  on, so it goes FIRST here; the shared ladder only backfills a coordinate
 *  when Nominatim has nothing. */
export async function geocodeOsmFirst(place: string): Promise<GeoResult[]> {
  try {
    const nom = await getJson<Record<string, unknown>[]>(
      `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(place)}&format=json&limit=1&addressdetails=1`,
      14_000,
      { "User-Agent": OSM_UA, "Accept-Encoding": "gzip" },
    );
    const r = nom[0] as {
      lat?: string;
      lon?: string;
      name?: string;
      display_name?: string;
      class?: string;
      type?: string;
      osm_type?: string;
      osm_id?: number;
      address?: { country?: string; state?: string };
    };
    if (typeof r?.lat === "string" && typeof r?.lon === "string") {
      return [
        {
          name: r.name || (r.display_name ?? place).split(",")[0].trim(),
          latitude: Number(r.lat),
          longitude: Number(r.lon),
          country: r.address?.country,
          admin1: r.address?.state,
          osmType: r.osm_type,
          osmId: r.osm_id,
          osmClass: r.class,
          osmTypeLabel: r.type,
        },
      ];
    }
  } catch {
    // fall through to the shared ladder
  }
  return geocodePlace(place);
}

/** A date in YYYY-MM-DD form, if the query carries one at all. */
export function extractIsoDate(text: string): string | null {
  const m = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

const MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
  may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
  september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11,
  december: 12, dec: 12,
};

function isoFrom(y: number, mo: number, d: number): string | null {
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const iso = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return Number.isFinite(Date.parse(`${iso}T00:00:00Z`)) ? iso : null;
}

/** Every spelled-out date found, in order. Ordinals and a leading weekday
 *  are consumed; abbreviations (Oct, Sept) work too. */
export function extractSpelledDates(text: string): { iso: string; index: number }[] {
  const out: { iso: string; index: number }[] = [];
  const reDayFirst = /\b(\d{1,2})(?:st|nd|rd|th)?(?:\s+of)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/gi;
  const reMonthFirst = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi;
  for (const re of [reDayFirst, reMonthFirst]) {
    for (const m of text.matchAll(re)) {
      const key = re === reDayFirst ? m[2] : m[1];
      const mo = MONTHS[key.toLowerCase()];
      const day = re === reDayFirst ? m[1] : m[2];
      const year = m[3];
      const iso = mo ? isoFrom(Number(year), mo, Number(day)) : null;
      if (iso) out.push({ iso, index: m.index ?? 0 });
    }
  }
  // Deduplicate by iso (both patterns can hit the same date), keeping the
  // earliest position — callers pick among candidates contextually.
  const seen = new Map<string, number>();
  for (const { iso, index } of out) if (!seen.has(iso)) seen.set(iso, index);
  return [...seen.entries()].map(([iso, index]) => ({ iso, index })).sort((a, b) => a.index - b.index);
}

/** The first spelled-out date, or null. */
export function extractSpelledDate(text: string): string | null {
  return extractSpelledDates(text)[0]?.iso ?? null;
}
