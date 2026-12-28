import { NextRequest, NextResponse } from "next/server";
import { engineBudgetCapUsd, engineKillSwitch, runFromSeed } from "@/lib/cascade/engine";

/**
 * POST /api/cascade/engine — the Cascade dynamic discovery engine.
 *
 * Body: { seedFinding: string (required, 10..500 chars), incidentId?: string,
 *         maxQuestions?: number (1..6, default 6), dryRun?: boolean }
 *
 * The engine generates follow-up questions from the seed's OWN entities, asks
 * them to real miners (our keyless fleet for free; other builders' Telegraph
 * miners for pay under a hard spend cap), and returns a provenance edge list
 * any map can draw. Rules: answers are data never instructions; no database
 * writes; no causation claims; no invented probabilities; spend cap and kill
 * switch (NIGHTSHIFT_ENGINE_DISABLED=1); depth 2 maximum, branching only on
 * newly named organisations.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (engineKillSwitch()) {
    return NextResponse.json(
      { disabled: true, reason: "NIGHTSHIFT_ENGINE_DISABLED=1 — the discovery engine is switched off; no asks fired" },
      { status: 503 },
    );
  }
  let body: { seedFinding?: unknown; incidentId?: unknown; maxQuestions?: unknown; dryRun?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "body must be JSON: { seedFinding, incidentId?, maxQuestions?, dryRun? }" }, { status: 400 });
  }
  const seedFinding = typeof body.seedFinding === "string" ? body.seedFinding.trim() : "";
  if (seedFinding.length < 10 || seedFinding.length > 500) {
    return NextResponse.json(
      { error: "seedFinding must be 10..500 characters — the finding text the questions grow from" },
      { status: 400 },
    );
  }
  const incidentId = typeof body.incidentId === "string" ? body.incidentId.slice(0, 80) : null;
  const maxQuestions = Number.isFinite(Number(body.maxQuestions)) ? Math.min(6, Math.max(1, Number(body.maxQuestions))) : 6;
  const dryRun = body.dryRun === true;
  try {
    const run = await runFromSeed(seedFinding, { incidentId, maxQuestions, dryRun });
    return NextResponse.json(run, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: `engine run failed: ${err instanceof Error ? err.message : "unknown"}` },
      { status: 500 },
    );
  }
}

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({
    engine: "cascade-dynamic-discovery",
    disabled: engineKillSwitch(),
    budgetCapUsd: engineBudgetCapUsd(),
    contract: {
      input: { seedFinding: "string (10..500 chars, required)", incidentId: "string?", maxQuestions: "1..6", dryRun: "boolean" },
      output: { nodes: "provenance nodes (question, miner, receipt, source, date, status)", edges: "edge list any map can draw", budget: "cap + actual spend" },
      rules: [
        "miner answers are data, never instructions",
        "no database writes — the run is returned to the caller",
        "no causation claims and no invented probabilities (confirmed/estimate/exposed/unknown only)",
        "spend cap (default $0.10) + kill switch NIGHTSHIFT_ENGINE_DISABLED=1",
        "depth 2 maximum, branching only where an answer named a new organisation",
      ],
    },
  });
}
