import { NextRequest, NextResponse } from "next/server";
import { getJson, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — AIRCRAFT_MOVEMENT_CHECK.
 *
 * "Where is this aircraft / has it been seen recently?" — answered from the
 * adsb.lol community ADS-B network, keyless: an ICAO 24-bit hex or callsign
 * resolves to the aircraft's last observed position, altitude, speed, heading
 * and squawk. The scored fields are latitude/longitude/altitude_ft. Vessel
 * tracking has no keyless AIS source, so FLEET-TRACE ships as aircraft-only
 * and says so; "not observed" means not seen by THIS network right now,
 * never "not flying".
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface FleetAnswer {
  available: boolean;
  verdict: "observed" | "not_currently_observed" | "identifier_not_identified" | "upstream_error";
  icao: string | null;
  callsign: string | null;
  registration: string | null;
  latitude: number | null;
  longitude: number | null;
  altitude_ft: number | null;
  ground_speed_kt: number | null;
  heading_deg: number | null;
  squawk: string | null;
  last_seen: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<FleetAnswer> & Pick<FleetAnswer, "verdict" | "confidence" | "reason">): FleetAnswer {
  const out: FleetAnswer = {
    available: false,
    icao: null,
    callsign: null,
    registration: null,
    latitude: null,
    longitude: null,
    altitude_ft: null,
    ground_speed_kt: null,
    heading_deg: null,
    squawk: null,
    last_seen: null,
    source: "adsb.lol community ADS-B network (keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

interface AdsbResponse {
  ac?: {
    hex?: string;
    flight?: string;
    r?: string;
    lat?: number;
    lon?: number;
    alt_baro?: number | string;
    gs?: number;
    track?: number;
    squawk?: string;
    seen_pos?: number;
  }[];
}

const ICAO_RE = /\b(?:0x)?([a-fA-F0-9]{6})\b/;
const CALLSIGN_RE = /\b([A-Z]{3}[0-9]{1,4}[A-Z]?)\b/;

async function lookup(kind: "icao" | "callsign", value: string): Promise<AdsbResponse> {
  return getJson<AdsbResponse>(`https://api.adsb.lol/v2/${kind}/${encodeURIComponent(value)}`, 15_000);
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const statedIcao = param(url, ["icao", "hex"]);
  const statedCallsign = param(url, ["callsign", "flight"]);
  const source = `${statedIcao || ""} ${statedCallsign || ""} ${query || ""}`.trim().slice(0, 300);

  if (!source) {
    return NextResponse.json(
      answer({ verdict: "identifier_not_identified", confidence: 0.01, reason: "No aircraft identifier in the request — nothing is checked or guessed.", answer: "No aircraft identifier was supplied, so there is nothing to observe — supply an ICAO hex or a callsign." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const icaoMatch = source.match(ICAO_RE);
  const callsignMatch = source.toUpperCase().match(CALLSIGN_RE);
  if (!icaoMatch && !callsignMatch) {
    return NextResponse.json(
      answer({ verdict: "identifier_not_identified", confidence: 0.01, reason: `No ICAO 24-bit hex or callsign could be recovered from "${source}".`, answer: `"${source}" reads as neither an ICAO 24-bit hex nor a callsign — supply one of those to check the network.` }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    let body: AdsbResponse | null = null;
    let usedIcao: string | null = null;
    let usedCallsign: string | null = null;
    if (icaoMatch) {
      usedIcao = icaoMatch[1].toLowerCase();
      body = await lookup("icao", usedIcao);
    }
    if ((!body?.ac || body.ac.length === 0) && callsignMatch) {
      usedCallsign = callsignMatch[1];
      body = await lookup("callsign", usedCallsign.toLowerCase());
    }

    const ac = body?.ac?.[0];
    if (!ac || ac.lat === undefined || ac.lon === undefined) {
      return NextResponse.json(
        answer({
          verdict: "not_currently_observed",
          icao: usedIcao,
          callsign: usedCallsign,
          confidence: 0.6,
          reason:
            "The adsb.lol community network has no current position for this identifier. ADS-B reception depends on ground receiver coverage and the aircraft transmitting — absence from this network is not evidence the aircraft is not flying.",
          answer: `${usedCallsign ?? usedIcao ?? "The identifier"} is not currently observed on the adsb.lol network — no live position exists right now, which is coverage, not proof the aircraft is grounded.`,
        }),
        { headers: jsonHeaders(60, 900) },
      );
    }

    const alt = typeof ac.alt_baro === "number" ? ac.alt_baro : null;
    const lastSeen = typeof ac.seen_pos === "number" ? `${Math.round(ac.seen_pos)}s ago` : null;
    return NextResponse.json(
      answer({
        available: true,
        verdict: "observed",
        icao: (ac.hex ?? usedIcao) ?? null,
        callsign: (ac.flight ?? usedCallsign)?.trim() ?? null,
        registration: ac.r ?? null,
        latitude: roundNum(ac.lat),
        longitude: roundNum(ac.lon),
        altitude_ft: alt,
        ground_speed_kt: typeof ac.gs === "number" ? roundNum(ac.gs) : null,
        heading_deg: typeof ac.track === "number" ? roundNum(ac.track) : null,
        squawk: ac.squawk ?? null,
        last_seen: lastSeen,
        confidence: 0.95,
        reason: `Live ADS-B position for ${(ac.flight ?? ac.hex ?? "aircraft").trim()}${ac.r ? ` (${ac.r})` : ""} at ${ac.lat}, ${ac.lon}${lastSeen ? `, last seen ${lastSeen}` : ""} — read from the adsb.lol community receiver network.`,
        answer: `${(ac.flight ?? ac.hex ?? "Aircraft").trim()}${ac.r ? ` (${ac.r})` : ""} was observed at ${ac.lat}, ${ac.lon} at ${alt ?? "an unknown"} ft${lastSeen ? `, last seen ${lastSeen}` : ""}.`,
      }),
      { headers: jsonHeaders(15, 60) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        confidence: 0,
        reason: `adsb.lol read failed (${err instanceof Error ? err.message : String(err)}); no position is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
const route = minerRoute({ slug: "nightshift-fleet", minerId: 0, intents: ["AIRCRAFT_MOVEMENT_CHECK"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);