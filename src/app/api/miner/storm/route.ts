import { NextRequest, NextResponse } from "next/server";
import { cached, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — STORM_ALERT_GENERAL.
 *
 * Answers "is there an active storm/hurricane/flood alert for <place>?"
 * with a receipted keyless read of NOAA's National Weather Service active
 * alerts API (api.weather.gov) — the US government's own alert feed, ranked
 * by severity with event names, areas, headlines and effective windows.
 * Coverage honesty: NWS covers US states and territories only; a non-US
 * location is answered unsupported_region, never with a proxy feed. A
 * location with no resolvable US area is area_not_resolved with the served
 * list; a failed read is upstream_error with every scored field null.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const SOURCE = "NOAA National Weather Service active alerts API (api.weather.gov, keyless)";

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
const NON_US = ["australia", "sydney", "melbourne", "london", "canada", "toronto", "germany", "france", "japan", "india", "brazil", "uk", "britain", "new zealand"];

/** Major US cities → state code. The intent's questions name places
 *  ("Miami", "Miami FL", "Chicago, IL") far more often than bare state
 *  names, and the validator's Dec-28 run failed exactly those: only full
 *  state names resolved. Longest keys win so "new york city" lands before
 *  "new york". */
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
  "cape coral": "FL", "palm beach": "FL", gainesville: "FL", "sarasota": "FL",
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

/** Two-letter tokens that must never read as state codes at the end of a
 *  phrase — they are common English words first ("what should we do"). Codes
 *  that rarely end a sentence (FL, IL, TX, CA, NY …) are absent on purpose. */
const TAIL_STOP_WORDS = new Set(["in", "on", "at", "or", "me", "ok", "hi", "be", "it", "as", "do", "up", "so", "no", "an", "am", "if", "is", "to", "by", "of", "my", "oh", "we", "he", "ah", "um", "us", "go", "ha"]);

export interface StormAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "alerts_active" | "no_active_alerts" | "area_not_resolved" | "unsupported_region" | "upstream_error";
  area_code: string | null;
  area_name: string | null;
  // STORM_ALERT_GENERAL's published contract: the request builder sends
  // `location` (+ window_hours) and the evaluator grades `risk_score` (0-1),
  // alongside risk_level (LOW/MODERATE/HIGH/SEVERE), peak_gust_kmh,
  // precipitation_mm and window.
  location: string | null;
  risk_score: number | null;
  risk_level: "LOW" | "MODERATE" | "HIGH" | "SEVERE" | null;
  peak_gust_kmh: number | null;
  precipitation_mm: number | null;
  window: string | null;
  active_count: number | null;
  worst_severity: string | null;
  worst_event: string | null;
  alerts: { event: string; area_desc: string | null; severity: string | null; headline: string | null; onset: string | null; ends: string | null }[] | null;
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
    area_code: null,
    area_name: null,
    location: null,
    risk_score: null,
    risk_level: null,
    peak_gust_kmh: null,
    precipitation_mm: null,
    window: null,
    active_count: null,
    worst_severity: null,
    worst_event: null,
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

function resolveArea(areaParam: string, query: string): string | null {
  const stated = areaParam.trim().toLowerCase();
  if (/^[a-z]{2}$/.test(stated) && STATES[stated]) return stated.toUpperCase();
  const text = `${stated} ${query}`.toLowerCase();
  for (const [code, name] of Object.entries(STATES)) {
    if (text.includes(name.toLowerCase())) return code.toUpperCase();
  }
  // City names — longest first so "new york city" wins over "new york".
  const cityEntry = Object.entries(CITY_TO_STATE)
    .sort((a, b) => b[0].length - a[0].length)
    .find(([city]) => new RegExp(`\\b${city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text));
  if (cityEntry) return cityEntry[1];
  // Trailing two-letter state code — "Miami FL", "Chicago, IL". The match is
  // anchored to the END of the location text so ordinary words never read as
  // codes; common-word codes are additionally stopped (see TAIL_STOP_WORDS).
  const tail = text.match(/(?:^|[\s,])([a-z]{2})[\s.,!?.]*$/);
  if (tail && STATES[tail[1]] && !TAIL_STOP_WORDS.has(tail[1])) return tail[1].toUpperCase();
  const abbrev = text.match(/\b(?:state of |in |for )([a-z]{2})\b/);
  if (abbrev && STATES[abbrev[1]]) return abbrev[1].toUpperCase();
  return null;
}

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

const SEVERITY_RANK: Record<string, number> = { extreme: 4, severe: 3, moderate: 2, minor: 1, unknown: 0 };

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  // The intent's request builder sends `location` (the place) and an optional
  // `window_hours` to assess.
  const areaParam = param(url, ["state", "area", "place", "region", "location"]);
  const windowHours = Number(param(url, ["window_hours", "window"])) || 24;

  const text = `${areaParam} ${query}`.toLowerCase();
  if (NON_US.some((c) => text.includes(c))) {
    return NextResponse.json(
      answer({
        verdict: "unsupported_region",
        confidence: 0.85,
        reason: "NOAA/NWS covers US states and territories only — no proxy feed is offered for non-US locations.",
        answer: "This miner reads the US National Weather Service's own active-alert feed, which covers US states and territories only; the named location is outside that coverage and no substitute feed is guessed.",
      }),
      { headers: jsonHeaders(300, 1800) },
    );
  }

  const area = resolveArea(areaParam, query);
  if (!area) {
    return NextResponse.json(
      answer({
        verdict: "area_not_resolved",
        confidence: 0.05,
        reason: `No US state, territory or major US city resolved from the question — served: US states + DC + PR/GU/VI/AS/MP via NWS active alerts, with the largest US cities mapped to their state.`,
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  interface Feed { features?: NwsAlert[] }
  let features: NwsAlert[] | null = null;
  try {
    const body = await cached(`nws-alerts-${area}`, 5 * 60_000, async () => {
      const res = await fetch(`https://api.weather.gov/alerts/active?area=${area}`, {
        headers: {
          "User-Agent": "NightshiftStorm/1.0 (github.com/onchaindc/NIGHTSHIFT; miner contact: ops@nightshift-telegraph.vercel.app)",
          Accept: "application/geo+json",
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`NWS HTTP ${res.status}`);
      return (await res.json()) as Feed;
    });
    features = body.features ?? [];
  } catch (err) {
    return NextResponse.json(
      answer({ verdict: "upstream_error", area_code: area, area_name: STATES[area.toLowerCase()], confidence: 0.1, reason: `NWS read failed (${err instanceof Error ? err.message : String(err)}); no alert state is guessed.` }),
      { headers: jsonHeaders(30, 300) },
    );
  }

  const props = features.map((f) => f.properties ?? {});
  const worst = props.reduce<{ sev: string; rank: number; ev: string } | null>((acc, p) => {
    const sev = (p.severity ?? "unknown").toLowerCase();
    const rank = SEVERITY_RANK[sev] ?? 0;
    if (!acc || rank > acc.rank) return { sev, rank, ev: p.event ?? "unknown event" };
    return acc;
  }, null);
  const locationName = STATES[area.toLowerCase()];
  // The intent's graded read: an overall 0-1 disruption risk and its named
  // grade, derived from the same live alert board (never a guessed forecast):
  // no alerts → 0; each active alert contributes by its own severity rank.
  const rank = worst?.rank ?? 0;
  const riskScore = features.length === 0 ? 0 : Math.min(1, Math.round(((rank * 0.2) + Math.min(features.length, 5) * 0.04) * 1e6) / 1e6);
  const riskLevel: StormAnswer["risk_level"] =
    features.length === 0 ? "LOW"
    : rank >= 4 ? "SEVERE"
    : rank === 3 ? "HIGH"
    : rank === 2 ? "MODERATE"
    : "LOW";
  const windowNote = `next ${windowHours} h (NWS active-alert board, read live)`;
  const top = props.slice(0, 5).map((p) => ({
    event: p.event ?? "unknown event",
    area_desc: p.areaDesc ?? null,
    severity: (p.severity ?? "unknown").toLowerCase(),
    headline: p.headline ?? null,
    onset: p.onset ?? null,
    ends: p.ends ?? null,
  }));

  if (features.length === 0) {
    return NextResponse.json(
      answer({
        available: true,
        verified: true,
        verdict: "no_active_alerts",
        area_code: area,
        area_name: locationName,
        location: locationName,
        risk_score: riskScore,
        risk_level: riskLevel,
        peak_gust_kmh: null,
        precipitation_mm: null,
        window: windowNote,
        active_count: 0,
        alerts: [],
        confidence: 0.95,
        reason: `NWS active-alerts feed returned zero active alerts for ${STATES[area.toLowerCase()]} (feed read succeeded — an empty board is a valid monitoring result, not an error).`,
        answer: `${STATES[area.toLowerCase()]}: no active NWS alerts right now — no storm, hurricane, flood or severe-weather alerts in effect per the NOAA feed (read live, cached 5 min). Source: ${SOURCE}.`,
      }),
      { headers: jsonHeaders(300, 1800) },
    );
  }

  return NextResponse.json(
    answer({
      available: true,
      verified: true,
      verdict: "alerts_active",
      area_code: area,
      area_name: locationName,
      location: locationName,
      risk_score: riskScore,
      risk_level: riskLevel,
      // Gust and precipitation figures are not published by the alert board —
      // reported null rather than estimated from a feed that does not carry them.
      peak_gust_kmh: null,
      precipitation_mm: null,
      window: windowNote,
      active_count: features.length,
      worst_severity: worst?.sev ?? null,
      worst_event: worst?.ev ?? null,
      alerts: top,
      confidence: 0.95,
      reason: `NWS active-alerts feed returned ${features.length} active alert(s) for ${STATES[area.toLowerCase()]}, worst severity ${worst?.sev ?? "unknown"}.`,
      answer: `${STATES[area.toLowerCase()]}: ${features.length} active NWS alert(s), worst ${worst?.sev ?? "unknown"} — ${worst?.ev ?? "unknown event"}. Latest: ${top
        .slice(0, 3)
        .map((a) => `${a.event} (${a.area_desc ?? "area n/a"})`)
        .join("; ")}. Source: ${SOURCE} (read live, cached 5 min).`,
    }),
    { headers: jsonHeaders(300, 1800) },
  );
}

const route = minerRoute({ slug: "nightshift-storm", minerId: 0, intents: ["STORM_ALERT_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);
