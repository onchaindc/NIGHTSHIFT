import { NextRequest, NextResponse, after } from "next/server";

import { paidRunGate, type PaidRunGate, requestedSpendCeilingCents } from "@/lib/api/userSpend";
import { releaseTreasuryUse } from "@/lib/payments/treasury";
import { tasksForCaller } from "@/lib/api/public";
import { listTasks } from "@/lib/engine/store";
import { createTask, runTask, EngineError, defaultDeps } from "@/lib/engine/engine";
import { planMindInvestigation } from "@/lib/mind/plan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * The Mind's investigation tool — the externally reachable HTTP capability a
 * Minds agent (or any operator) calls with an investigation objective.
 *
 * POST /api/mind/investigations  { objective, mode?, spendLimitUsdCents? }
 *   mode "intel" (default): plan = free baseline → PAID specialist ask
 *   (Telegraph/Counterparty, one attempt, drift-checked) → reasoned report
 *   with the with/without-Telegraph comparison. Human approval is REQUIRED
 *   before anything is signed; the caller polls /api/tasks/:id for the report.
 *   mode "free": no purchase path is planned at all.
 *
 * Free investigations spend nothing and stay public. Intel investigations can
 * spend, so they are gated by the operator token (NIGHTSHIFT_API_TOKEN) and
 * always wait at the human approval gate. Reads return the catalog (tool,
 * modes) to everyone; the investigation records are full for the operator
 * (bearer token or /api/session cookie) and discovery-level public
 * projections for anonymous callers — objectives, reports, evidence and
 * spend-ledger entries never cross this gate anonymously.
 */
export async function POST(req: NextRequest) {
  let body: { objective?: unknown; mode?: unknown; spendLimitUsdCents?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const objective = typeof body.objective === "string" ? body.objective.trim() : "";
  if (!objective) return NextResponse.json({ error: "objective is required" }, { status: 400 });
  const mode = body.mode === "free" ? "free" : body.mode === "intel" ? "intel" : "intel";
  if (body.mode !== undefined && body.mode !== "free" && body.mode !== "intel") {
    return NextResponse.json({ error: 'mode must be "free" or "intel"' }, { status: 400 });
  }
  // Only the paid mode is privileged: free investigations never plan a
  // purchase, so they stay usable without the operator token.
  // Wallet authority for the paid path, hoisted so the create call can stamp
  // ownership; free mode never spends and gets a synthetic allow.
  const gate =
    mode !== "free"
      ? await paidRunGate(
          req,
          "intel investigations",
          typeof body.spendLimitUsdCents === "number" && body.spendLimitUsdCents > 0 ? Math.round(body.spendLimitUsdCents) : undefined,
        )
      : ({ kind: "allow", operator: true, userAddress: null } as PaidRunGate);
  if (gate.kind === "deny") return NextResponse.json({ error: gate.error }, { status: gate.status });

  const spendLimitUsdCents =
    typeof body.spendLimitUsdCents === "number" && body.spendLimitUsdCents > 0
      ? Math.round(body.spendLimitUsdCents)
      : undefined;

  const planned = planMindInvestigation(objective, mode);
  if (planned.blocker || planned.steps.length === 0) {
    // Nothing was created, so the sponsored use goes back.
    if (gate.treasury) void releaseTreasuryUse(gate.treasury.reservationId);
    return NextResponse.json(
      { error: planned.blocker ?? "the objective produced no investigation plan", assumptions: planned.assumptions },
      { status: 422 },
    );
  }

  try {
    const task = await createTask({
      goal: objective,
      spendLimitUsdCents,
      // Human approval for paid actions is the product invariant: an intel
      // investigation always waits at the approval gate and cannot waive it
      // (free mode never spends, so it does not need the gate).
      requiresApproval: mode === "intel",
      origin: { source: "web" },
      ...(gate.operator ? {} : gate.userAddress ? { owner: gate.userAddress } : {}),
      ...(gate.treasury ? { treasury: gate.treasury } : {}),
      jobType: "mind_investigation",
      plan: planned.steps,
      criteria: planned.criteria,
      assumptions: planned.assumptions,
    });
    if (task.state === "executing") {
      after(async () => {
        try {
          await runTask(task.id, defaultDeps());
        } catch (err) {
          console.error("background mind investigation failed:", err);
        }
      });
      return NextResponse.json({ task, accepted: true, poll: `/api/tasks/${task.id}` }, { status: 202 });
    }
    return NextResponse.json(
      { task, poll: `/api/tasks/${task.id}`, note: "awaiting_approval: the paid specialist step starts only after POST /api/tasks/:id/action {action:'approve'}" },
      { status: 201 },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof EngineError) {
      // No task was created, so the sponsored use goes back.
      if (gate.treasury) void releaseTreasuryUse(gate.treasury.reservationId);
      return NextResponse.json({ error: message }, { status: 400 });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function GET(req: Request) {
  let tasks;
  try {
    tasks = await listTasks();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: "storage unavailable", detail: detail.slice(0, 200) }, { status: 503 });
  }
  const investigations = tasks.filter((t) => t.jobType === "mind_investigation");
  const view = tasksForCaller(req, investigations);
  return NextResponse.json({ investigations: view.tasks, redacted: view.redacted, tool: "nightshift.investigation", modes: ["free", "intel"] });
}
