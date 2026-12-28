import { NextRequest, NextResponse } from "next/server";
import { incidentById, INCIDENTS } from "@/lib/cascade/incidents";
import { runDiscoveryPass } from "@/lib/cascade/discovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/cascade/discover — the dynamic half of Cascade, as a route.
 *
 * Fires the discovery plan's asks (receipted keyless reads by the fleet's
 * newsmonitor and wikiwatch specialists) at the open questions of one
 * incident (?incidentId=…) or all of them, appends new findings to the
 * append-only ledger, and returns the pass: every ask with its outcome,
 * new findings, previously known findings, and the persistence label.
 *
 * What this route is NOT: it never rewrites the seeded graph, never upgrades
 * a claim's evidence kind, and never closes an open question — a receipted
 * report is evidence that reporting exists, not that the claim is true.
 * The masthead "sourced evidence demo …" label was deliberately removed from
 * the UI on user instruction (commits 9a16c97 + the 2026-12-27 removal) —
 * keep it out of merges; this route's behavior is unchanged.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const incidentId = req.nextUrl.searchParams.get("incidentId");
  if (incidentId && !incidentById(incidentId)) {
    return NextResponse.json(
      { error: "incident_not_found", known: INCIDENTS.map((i) => i.id) },
      { status: 404 },
    );
  }
  const pass = await runDiscoveryPass(req.nextUrl.origin, { incidentId: incidentId ?? undefined });
  return NextResponse.json(
    {
      ...pass,
      surface: "/cascade renders the ledger alongside the seed; this route is the same evidence (req 4.11).",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
