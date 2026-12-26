import { NextRequest, NextResponse } from "next/server";

import { jsonHeaders } from "@/lib/minerx";
import { incidentById, INCIDENTS, SIM_TARGETS, type Detonatable } from "@/lib/cascade/incidents";
import { detonate, HORIZONS, type HorizonHours, type Scenario } from "@/lib/cascade/cascade-ui";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * POST /api/cascade/detonate — hypothetical disruption simulation (req 4.8).
 *
 * Body: { targetId } for the prototype's hypothetical infrastructure
 * targets (aws-sydney | port-melbourne), or { incidentId, nodeId } for an
 * incident's own detonatable origin, plus horizonHours (24|168|720) and
 * scenario (best|baseline|worst).
 *
 * Every simulated node carries an explicit probability with its analogue
 * basis and assumptions; confirmed historical facts are never altered.
 */
const TARGET_ALIASES: Record<string, string> = {
  "aws-sydney": "sim-target-aws-sydney",
  "port-melbourne": "sim-target-port-melbourne",
};

const SCENARIOS: Scenario[] = ["best", "baseline", "worst"];
const HORIZON_SET: HorizonHours[] = [24, 168, 720];

function resolveTarget(body: Record<string, unknown>): Detonatable | null {
  const targetIdRaw = typeof body.targetId === "string" ? body.targetId : "";
  const targetId = TARGET_ALIASES[targetIdRaw] ?? targetIdRaw;
  if (targetId) {
    const sim = SIM_TARGETS.find((t) => t.origin === targetId);
    if (sim) return sim;
    // An incident's own detonatable origin, referenced by targetId.
    for (const incident of INCIDENTS) {
      if (incident.detonatable?.origin === targetId) return incident.detonatable;
    }
    return null;
  }
  const incidentId = typeof body.incidentId === "string" ? body.incidentId : "";
  const nodeId = typeof body.nodeId === "string" ? body.nodeId : "";
  const incident = incidentById(incidentId);
  if (!incident?.detonatable) return null;
  if (nodeId && incident.detonatable.origin !== nodeId) return null;
  return incident.detonatable;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400, headers: jsonHeaders(0) });
  }

  const target = resolveTarget(body);
  if (!target) {
    return NextResponse.json(
      {
        error: "target_not_found",
        knownTargets: [...SIM_TARGETS.map((t) => t.origin), ...INCIDENTS.filter((i) => i.detonatable).map((i) => i.detonatable!.origin)],
      },
      { status: 404, headers: jsonHeaders(0) },
    );
  }

  const scenario = SCENARIOS.includes(body.scenario as Scenario) ? (body.scenario as Scenario) : "baseline";
  const horizonRaw = typeof body.horizonHours === "number" ? body.horizonHours : 24;
  const horizonHours = (HORIZON_SET.includes(horizonRaw as HorizonHours) ? horizonRaw : 24) as HorizonHours;

  const result = detonate(undefined, target, horizonHours, scenario);
  return NextResponse.json(
    {
      ...result,
      horizons: HORIZONS,
      note: "The same simulation is rendered on /cascade with simulated nodes visually distinct from confirmed facts.",
    },
    { headers: jsonHeaders(0) },
  );
}
