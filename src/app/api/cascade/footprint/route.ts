import { NextRequest, NextResponse } from "next/server";

import { jsonHeaders } from "@/lib/minerx";
import { FOOTPRINT_PRESETS, footprintExposure, calibrationSet, type FootprintProfile } from "@/lib/cascade/cascade-ui";
import { hasWords, MAX_PROFILE_NAME_CHARS } from "@/lib/input-guard";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * POST /api/cascade/footprint — enterprise exposure (req 4.10): given a
 * profile of sectors / dependencies / regions, return the incidents that
 * expose it directly or indirectly, the path of the exposure, what changed
 * and what still needs investigation. GET returns the preset profiles so
 * agents can discover the shape of a profile.
 */
export async function GET(): Promise<NextResponse> {
  return NextResponse.json(
    {
      presets: FOOTPRINT_PRESETS,
      profileShape: {
        name: "string (required)",
        sectors: "string[] (optional) — e.g. retail, health, logistics, telecommunications",
        dependencies: "string[] (optional) — e.g. container ports, loyalty marketing platforms",
        regions: "string[] (optional) — e.g. VIC, NSW, national",
        orgs: "string[] (optional) — organisation names for direct matches",
      },
      note: "POST the same shape (name required; the rest optional) to receive exposures with paths, why, whatChanged and needsInvestigation.",
    },
    { headers: jsonHeaders(300) },
  );
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: Partial<FootprintProfile>;
  try {
    body = (await req.json()) as Partial<FootprintProfile>;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400, headers: jsonHeaders(0) });
  }
  if (!body || typeof body.name !== "string" || !body.name.trim()) {
    return NextResponse.json({ error: "profile_name_required", presets: FOOTPRINT_PRESETS }, { status: 400, headers: jsonHeaders(0) });
  }
  const profileName = body.name.trim();
  if (profileName.length > MAX_PROFILE_NAME_CHARS || !hasWords(profileName)) {
    return NextResponse.json(
      {
        error: `Profile name needs real words (at least 2 letters) and must be ${MAX_PROFILE_NAME_CHARS} characters or fewer.`,
        presets: FOOTPRINT_PRESETS,
      },
      { status: 400, headers: jsonHeaders(0) },
    );
  }
  const result = footprintExposure({
    name: profileName,
    sectors: Array.isArray(body.sectors) ? body.sectors.map(String) : [],
    dependencies: Array.isArray(body.dependencies) ? body.dependencies.map(String) : [],
    regions: Array.isArray(body.regions) ? body.regions.map(String) : [],
    orgs: Array.isArray(body.orgs) ? body.orgs.map(String) : [],
  });
  return NextResponse.json(
    {
      ...result,
      calibration: calibrationSet(),
    },
    { headers: jsonHeaders(60) },
  );
}
