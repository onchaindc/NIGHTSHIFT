import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param } from "@/lib/minerx";
import { geocodeOsmFirst } from "@/lib/miner-geo";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — SITE_STRUCTURE_VERIFY.
 *
 * "Is there actually something built at this address/place?" — answered from
 * OpenStreetMap via Nominatim, keyless: the query resolves to a mapped
 * feature, and the feature's own facts (osm_type, osm_id, class, type label)
 * are the scored fields. Sentinel-2 imagery needs credentials, so "built" is
 * answered as "mapped": a place the shared map of the built world does not
 * know is reported as no_mapped_feature — with the honest caveat that absence
 * from the map is not proof of absence on the ground.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface SiteAnswer {
  available: boolean;
  verdict: "mapped_feature_found" | "no_mapped_feature" | "site_not_identified" | "upstream_error";
  site: string | null;
  found: boolean | null;
  display_name: string | null;
  osm_class: string | null;
  osm_type_label: string | null;
  osm_type: string | null;
  osm_id: number | null;
  latitude: number | null;
  longitude: number | null;
  country: string | null;
  note: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<SiteAnswer> & Pick<SiteAnswer, "verdict" | "confidence" | "reason">): SiteAnswer {
  const out: SiteAnswer = {
    available: false,
    site: null,
    found: null,
    display_name: null,
    osm_class: null,
    osm_type_label: null,
    osm_type: null,
    osm_id: null,
    latitude: null,
    longitude: null,
    country: null,
    note: null,
    source: "OpenStreetMap via Nominatim (Open-Meteo/Photon geocoder fallbacks, keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

/**
 * Extracts the site/place from a prose question — a quoted span first, then
 * the span after "of/for/at/in" running to the end of the question ("Verify
 * the site structure of the Eiffel Tower in Paris" resolves to "Eiffel Tower
 * in Paris"). Without a match the question is NOT geocoded as if it were a
 * place name: null comes back and the route refuses.
 */
function siteFromQuestion(q: string | null): string | null {
  const text = (q ?? "").trim();
  if (!text) return null;
  const quoted = text.match(/["'\u201c\u201d]([^"'\u201c\u201d]{2,160})["'\u201c\u201d]/);
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  const afterPrep = text.match(/\b(?:of|for|at|in)\s+(?:the\s+)?([A-Za-z0-9'&.\- ,]{3,160})$/i);
  if (afterPrep?.[1]?.trim()) return afterPrep[1].trim().replace(/[\s,.]+$/, "");
  return null;
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["site", "place", "address"]);
  const site = (stated || siteFromQuestion(query) || "").trim().slice(0, 300);

  if (!site) {
    return NextResponse.json(
      answer({ verdict: "site_not_identified", confidence: 0.01, reason: "No site, address or place in the request — nothing is guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    const results = await geocodeOsmFirst(site);
    if (!results.length) {
      return NextResponse.json(
        answer({
          verdict: "no_mapped_feature",
          site,
          found: false,
          confidence: 0.6,
          note: "Absence from OpenStreetMap is not proof the site does not exist; it means no mapped feature answers to this name.",
          reason: `No OpenStreetMap feature answers to "${site}".`,
        }),
        { headers: jsonHeaders(300, 3600) },
      );
    }
    const geo = results[0];
    const found = geo.osmType !== undefined;
    return NextResponse.json(
      answer({
        available: true,
        verdict: found ? "mapped_feature_found" : "no_mapped_feature",
        site,
        found,
        display_name: [geo.name, geo.admin1, geo.country].filter(Boolean).join(", "),
        osm_class: geo.osmClass ?? null,
        osm_type_label: geo.osmTypeLabel ?? null,
        osm_type: geo.osmType ?? null,
        osm_id: geo.osmId ?? null,
        latitude: geo.latitude,
        longitude: geo.longitude,
        country: geo.country ?? null,
        note: found
          ? "Feature facts are the mapper community's record of the built world; verify on the ground before relying on them for a decision."
          : "The coordinates resolved through a geocoder that does not return mapped-object facts (Open-Meteo/Photon); absence here is weaker than a Nominatim miss.",
        confidence: found ? 0.92 : 0.6,
        reason: found
          ? `OpenStreetMap maps ${geo.osmClass}/${geo.osmTypeLabel ?? geo.osmType} (${geo.osmType} ${geo.osmId}) at ${geo.latitude}, ${geo.longitude}.`
          : `A coordinate was resolved (${geo.latitude}, ${geo.longitude}) but the geocoder carried no mapped-object facts.`,
        answer: found
          ? `A mapped feature exists: ${geo.osmTypeLabel ?? geo.osmClass ?? "feature"} at ${[geo.name, geo.country].filter(Boolean).join(", ")}.`
          : `No mapped built structure answers to "${site}" in OpenStreetMap.`,
      } as Partial<SiteAnswer> & Pick<SiteAnswer, "verdict" | "confidence" | "reason">),
      { headers: jsonHeaders(300, 3600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        site,
        confidence: 0,
        reason: `Geocoder read failed (${err instanceof Error ? err.message : String(err)}); no verdict is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
const route = minerRoute({ slug: "nightshift-site", minerId: 0, intents: ["SITE_STRUCTURE_VERIFY"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);