import { NextRequest, NextResponse } from "next/server";

import { jsonHeaders } from "@/lib/minerx";
import { incidentById, INCIDENTS, SIM_TARGETS, type Detonatable } from "@/lib/cascade/incidents";
import { detonate, HORIZONS, type HorizonHours, type Scenario } from "@/lib/cascade/cascade-ui";
import { engineBudgetCapUsd, engineKillSwitch, runFromSeed, type EngineRun } from "@/lib/cascade/engine";
import { hasWords } from "@/lib/input-guard";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * POST /api/cascade/detonate — the what-if surface, driven by the REAL
 * discovery engine (founder brief: nothing mocked, nothing faked).
 *
 * NEW (engine-backed): body { target: "<organisation or thing to disrupt>",
 * scenario: "best"|"baseline"|"worst" }. The engine investigates the
 * hypothetical disruption for real — receipted asks at the miner fleet,
 * forward-propagation rounds while meaningful findings remain — and returns
 * the run plus the VISIBLE assumptions that shaped it. Scenarios change how
 * deep and how wide the investigation digs (assumptions shown to the user),
 * never a probability: best = direct layer only, baseline = +2 propagation
 * rounds, worst = +4 rounds and wider breadth. Nothing else about the run is
 * invented; unsupported claims stay unknown.
 *
 * LEGACY (kept for compatibility): { targetId } for the prototype's
 * hypothetical infrastructure targets (aws-sydney | port-melbourne), or
 * { incidentId, nodeId } for an incident's own detonatable origin, plus
 * horizonHours (24|168|720) and scenario. The UI's live engine mode no
 * longer sends this shape.
 */
const TARGET_ALIASES: Record<string, string> = {
  "aws-sydney": "sim-target-aws-sydney",
  "port-melbourne": "sim-target-port-melbourne",
};

const SCENARIOS: Scenario[] = ["best", "baseline", "worst"];
const HORIZON_SET: HorizonHours[] = [24, 168, 720];

/** Scenario → visible, honest investigation assumptions (NOT probabilities). */
const SCENARIO_ASSUMPTIONS: Record<Scenario, { maxRounds: number; roundBreadth: number; label: string }> = {
  best: { maxRounds: 2, roundBreadth: 2, label: "Direct consequences only — one propagation round, narrow breadth" },
  baseline: { maxRounds: 3, roundBreadth: 3, label: "Direct + two propagation rounds, standard breadth" },
  worst: { maxRounds: 5, roundBreadth: 3, label: "Up to four propagation rounds — digs as far as meaningful findings remain" },
};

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

  /* Engine-backed what-if: { target, scenario } — a REAL investigation of the
   * hypothetical disruption. The target must be a genuine subject (2+ chars);
   * the engine's own guardrails (budget cap, kill switch, receipt-only
   * claims) bound everything else. */
  const target = typeof body.target === "string" ? body.target.trim() : "";
  if (target) {
    if (engineKillSwitch()) {
      return NextResponse.json(
        {
          error: "engine_disabled",
          note: "The what-if engine is disabled by its kill switch. Nothing is simulated in its place.",
        },
        { status: 503, headers: jsonHeaders(0) },
      );
    }
    if (target.length < 2 || target.length > 160 || !hasWords(target)) {
      return NextResponse.json(
        {
          error: "Enter a real organisation or thing to disrupt: 2 to 160 characters, with at least 2 letters.",
          code: "invalid_target",
        },
        { status: 400, headers: jsonHeaders(0) },
      );
    }
    const scenario = SCENARIOS.includes(body.scenario as Scenario) ? (body.scenario as Scenario) : "baseline";
    const assumptions = SCENARIO_ASSUMPTIONS[scenario];
    const seed = `What-if investigation: ${target} is disrupted. What actually happens next — who depends on ${target}, which industries, regions and people feel it, and what does the receipted reporting say follows?`;
    const run: EngineRun = await runFromSeed(seed, {
      mode: "incident",
      maxRounds: assumptions.maxRounds,
      roundBreadth: assumptions.roundBreadth,
    });
    return NextResponse.json(
      {
        engine: true,
        scenario,
        target,
        run,
        assumptions: [
          `Scenario "${scenario}": ${assumptions.label}`,
          `Investigation budget hard cap: $${engineBudgetCapUsd().toFixed(2)} per run (never signed past)`,
          "Every finding carries a receipt: the question, the miner, the source, the date. Unsupported claims stay unknown.",
          "Consequence order 1 = direct asks; 2+ = propagation rounds seeded only by organisations receipted answers actually named.",
        ],
        note: "No probabilities anywhere: the difference between scenarios is how deep and wide the REAL investigation digs, and that assumption is shown here.",
      },
      { headers: jsonHeaders(0) },
    );
  }

  const simTarget = resolveTarget(body);
  if (!simTarget) {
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

  const result = detonate(undefined, simTarget, horizonHours, scenario);
  return NextResponse.json(
    {
      ...result,
      horizons: HORIZONS,
      note: "The same simulation is rendered on /cascade with simulated nodes visually distinct from confirmed facts.",
    },
    { headers: jsonHeaders(0) },
  );
}
