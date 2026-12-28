import { NextRequest, NextResponse } from "next/server";
import { cached, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";
import { answerDcTel, SERVED_SITE_NAMES } from "@/lib/dctel/miner";

/**
 * Track 1 miner endpoint — DATACENTER_TELEMETRY_VERIFY_GENERAL.
 *
 * Answers "what is the PUE / thermal situation at <named site>?" with the
 * operator's own published numbers, read live at question time:
 * quarterly + TTM PUE parsed from the operator's efficiency report, and the
 * site's outdoor ambient (open-meteo, keyless) assessed against the ASHRAE
 * A1 envelope as a cooling-readiness signal. Fields no public source
 * publishes — per-hall rack inlet temperature, power draw, generator state
 * — stay null with the limit stated in the reason. An unmatched site is
 * site_not_in_index with the served list. A failed report read is
 * upstream_error with every scored field null.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const siteParam = param(url, ["site", "site_name", "location", "facility", "dc", "campus"]);

  const input = { name: siteParam, query };
  const key = `dctel:${(siteParam || query || "").toLowerCase().trim()}`;
  const answer = await cached(key, 10 * 60_000, () => answerDcTel(input));

  return NextResponse.json(answer, { headers: jsonHeaders(600, 3600) });
}

void SERVED_SITE_NAMES;

const route = minerRoute({ slug: "nightshift-dctel", minerId: 0, intents: ["DATACENTER_TELEMETRY_VERIFY_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);
