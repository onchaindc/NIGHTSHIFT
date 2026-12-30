/**
 * World place coordinates — REAL static geography (city centroids from public
 * gazetteer knowledge, keyless, no API). Used by the discovery engine to plan
 * location lanes anywhere on Earth (the founder brief: never Australia-only)
 * and by the map to state where an outside-Australia place actually is.
 * An unknown place stays unknown — nothing here is ever guessed for a
 * location that is not in this table.
 */

export interface WorldPlace {
  name: string;
  country: string;
  lat: number;
  lng: number;
}

export const WORLD_PLACES: WorldPlace[] = [
  // Australia + NZ
  { name: "Sydney", country: "Australia", lat: -33.8688, lng: 151.2093 },
  { name: "Melbourne", country: "Australia", lat: -37.8136, lng: 144.9631 },
  { name: "Brisbane", country: "Australia", lat: -27.4698, lng: 153.0251 },
  { name: "Perth", country: "Australia", lat: -31.9505, lng: 115.8605 },
  { name: "Adelaide", country: "Australia", lat: -34.9285, lng: 138.6007 },
  { name: "Hobart", country: "Australia", lat: -42.8821, lng: 147.3272 },
  { name: "Darwin", country: "Australia", lat: -12.4634, lng: 130.8456 },
  { name: "Canberra", country: "Australia", lat: -35.2809, lng: 149.13 },
  { name: "Auckland", country: "New Zealand", lat: -36.8485, lng: 174.7633 },
  { name: "Wellington", country: "New Zealand", lat: -41.2866, lng: 174.7756 },
  { name: "Christchurch", country: "New Zealand", lat: -43.5321, lng: 172.6362 },
  // Asia-Pacific
  { name: "Singapore", country: "Singapore", lat: 1.3521, lng: 103.8198 },
  { name: "Tokyo", country: "Japan", lat: 35.6762, lng: 139.6503 },
  { name: "Osaka", country: "Japan", lat: 34.6937, lng: 135.5023 },
  { name: "Seoul", country: "South Korea", lat: 37.5665, lng: 126.978 },
  { name: "Shanghai", country: "China", lat: 31.2304, lng: 121.4737 },
  { name: "Shenzhen", country: "China", lat: 22.5431, lng: 114.0579 },
  { name: "Hong Kong", country: "Hong Kong", lat: 22.3193, lng: 114.1694 },
  { name: "Taipei", country: "Taiwan", lat: 25.033, lng: 121.5654 },
  { name: "Manila", country: "Philippines", lat: 14.5995, lng: 120.9842 },
  { name: "Jakarta", country: "Indonesia", lat: -6.2088, lng: 106.8456 },
  { name: "Kuala Lumpur", country: "Malaysia", lat: 3.139, lng: 101.6869 },
  { name: "Bangkok", country: "Thailand", lat: 13.7563, lng: 100.5018 },
  { name: "Mumbai", country: "India", lat: 19.076, lng: 72.8777 },
  { name: "Delhi", country: "India", lat: 28.6139, lng: 77.209 },
  { name: "Bengaluru", country: "India", lat: 12.9716, lng: 77.5946 },
  // Middle East
  { name: "Dubai", country: "United Arab Emirates", lat: 25.2048, lng: 55.2708 },
  { name: "Doha", country: "Qatar", lat: 25.2854, lng: 51.531 },
  // Europe
  { name: "London", country: "United Kingdom", lat: 51.5074, lng: -0.1278 },
  { name: "Manchester", country: "United Kingdom", lat: 53.4808, lng: -2.2426 },
  { name: "Rotterdam", country: "Netherlands", lat: 51.9244, lng: 4.4777 },
  { name: "Amsterdam", country: "Netherlands", lat: 52.3676, lng: 4.9041 },
  { name: "Hamburg", country: "Germany", lat: 53.5511, lng: 9.9937 },
  { name: "Frankfurt", country: "Germany", lat: 50.1109, lng: 8.6821 },
  { name: "Paris", country: "France", lat: 48.8566, lng: 2.3522 },
  { name: "Le Havre", country: "France", lat: 49.4944, lng: 0.1071 },
  { name: "Madrid", country: "Spain", lat: 40.4168, lng: -3.7038 },
  { name: "Barcelona", country: "Spain", lat: 41.3851, lng: 2.1734 },
  { name: "Milan", country: "Italy", lat: 45.4642, lng: 9.19 },
  { name: "Genoa", country: "Italy", lat: 44.4056, lng: 8.9463 },
  { name: "Piraeus", country: "Greece", lat: 37.9421, lng: 23.6465 },
  { name: "Istanbul", country: "Turkey", lat: 41.0082, lng: 28.9784 },
  { name: "Warsaw", country: "Poland", lat: 52.2297, lng: 21.0122 },
  { name: "Stockholm", country: "Sweden", lat: 59.3293, lng: 18.0686 },
  { name: "Oslo", country: "Norway", lat: 59.9139, lng: 10.7522 },
  { name: "Copenhagen", country: "Denmark", lat: 55.6761, lng: 12.5683 },
  { name: "Helsinki", country: "Finland", lat: 60.1699, lng: 24.9384 },
  { name: "Zurich", country: "Switzerland", lat: 47.3769, lng: 8.5417 },
  { name: "Lisbon", country: "Portugal", lat: 38.7223, lng: -9.1393 },
  // Americas
  { name: "New York", country: "United States", lat: 40.7128, lng: -74.006 },
  { name: "Los Angeles", country: "United States", lat: 34.0522, lng: -118.2437 },
  { name: "San Francisco", country: "United States", lat: 37.7749, lng: -122.4194 },
  { name: "Seattle", country: "United States", lat: 47.6062, lng: -122.3321 },
  { name: "Chicago", country: "United States", lat: 41.8781, lng: -87.6298 },
  { name: "Houston", country: "United States", lat: 29.7604, lng: -95.3698 },
  { name: "Savannah", country: "United States", lat: 32.0809, lng: -81.0912 },
  { name: "Miami", country: "United States", lat: 25.7617, lng: -80.1918 },
  { name: "Toronto", country: "Canada", lat: 43.6532, lng: -79.3832 },
  { name: "Vancouver", country: "Canada", lat: 49.2827, lng: -123.1207 },
  { name: "Mexico City", country: "Mexico", lat: 19.4326, lng: -99.1332 },
  { name: "Sao Paulo", country: "Brazil", lat: -23.5505, lng: -46.6333 },
  { name: "Santos", country: "Brazil", lat: -23.9608, lng: -46.3336 },
  { name: "Buenos Aires", country: "Argentina", lat: -34.6037, lng: -58.3816 },
  { name: "Santiago", country: "Chile", lat: -33.4489, lng: -70.6693 },
  // Africa
  { name: "Johannesburg", country: "South Africa", lat: -26.2041, lng: 28.0473 },
  { name: "Cape Town", country: "South Africa", lat: -33.9249, lng: 18.4241 },
  { name: "Durban", country: "South Africa", lat: -29.8587, lng: 31.0218 },
  { name: "Lagos", country: "Nigeria", lat: 6.5244, lng: 3.3792 },
  { name: "Mombasa", country: "Kenya", lat: -4.0435, lng: 39.6682 },
];

/** Countries the engine recognises in text, with a representative anchor
 *  (used only when no city is named). Real geography, coarse by design. */
export const COUNTRY_ANCHORS: Record<string, { lat: number; lng: number }> = {
  "australia": { lat: -25.2744, lng: 133.7751 },
  "new zealand": { lat: -40.9006, lng: 174.886 },
  "united states": { lat: 37.0902, lng: -95.7129 },
  "united kingdom": { lat: 55.3781, lng: -3.436 },
  "japan": { lat: 36.2048, lng: 138.2529 },
  "china": { lat: 35.8617, lng: 104.1954 },
  "singapore": { lat: 1.3521, lng: 103.8198 },
  "india": { lat: 20.5937, lng: 78.9629 },
  "germany": { lat: 51.1657, lng: 10.4515 },
  "south korea": { lat: 35.9078, lng: 127.7669 },
  "canada": { lat: 56.1304, lng: -106.3468 },
  "united arab emirates": { lat: 23.4241, lng: 53.8478 },
  "brazil": { lat: -14.235, lng: -51.9253 },
  "south africa": { lat: -30.5595, lng: 22.9375 },
};

const PLACE_INDEX = new Map<string, WorldPlace>();
for (const p of WORLD_PLACES) PLACE_INDEX.set(p.name.toLowerCase(), p);

/** Find a world place named in free text. Longest name wins ("New York"
 *  before "York" — the table has no York, but the principle holds). */
export function findWorldPlace(text: string): WorldPlace | null {
  const lower = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  let best: WorldPlace | null = null;
  for (const [name, p] of PLACE_INDEX) {
    if (lower.includes(` ${name} `) && (!best || name.length > best.name.toLowerCase().length)) best = p;
  }
  return best;
}

/** Every world place named in free text, in the order the text names them.
 *  A circumstance may span several ("a data centre in Singapore serving
 *  banking customers in Tokyo and Helsinki") — all of them parse, not just
 *  one, so nothing the user stated is lost to a single-match lookup. */
export function findWorldPlaces(text: string): WorldPlace[] {
  const lower = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const hits: Array<{ at: number; place: WorldPlace }> = [];
  for (const [name, p] of PLACE_INDEX) {
    const at = lower.indexOf(` ${name} `);
    if (at >= 0) hits.push({ at, place: p });
  }
  return hits.sort((a, b) => a.at - b.at || b.place.name.length - a.place.name.length).map((h) => h.place);
}

/** Country anchor named in free text (e.g. "Japan", "United States"). */
export function findCountryAnchor(text: string): { country: string; lat: number; lng: number } | null {
  const lower = text.toLowerCase();
  for (const [country, c] of Object.entries(COUNTRY_ANCHORS)) {
    if (new RegExp(`\\b${country}\\b`).test(lower)) return { country, ...c };
  }
  return null;
}
