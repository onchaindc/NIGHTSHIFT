import { randomUUID } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import { fetchIntents, fetchMiners } from "@/lib/explorer/network";
import { originFromHeaders } from "@/lib/fleet-status";
import { requestAuthorized, userAddressFromRequest } from "@/lib/api/auth";
import { getHiveRun, listHiveRuns, runHive, saveHiveRun } from "@/lib/hive/run";
import { planHive } from "@/lib/hive/plan";
import {
  createHivePaidTask,
  mergePaidPlan,
  paidCeilingCents,
  planPaidAgents,
} from "@/lib/hive/paid";

/**
 * Beehive orchestration endpoint.
 *
 *   POST { question }              → free run: plan, run in parallel, verify, store
 *   POST { question, paid: true }  → also price paid Telegraph agents for intents
 *                                    no NIGHTSHIFT miner covers, then park the
 *                                    paid plan at the approval gate. Nothing is
 *                                    signed until a human approves the linked task
 *                                    (POST /api/tasks/:id/action {action:"approve"}).
 *   GET                            → recent runs, newest first (including in-flight runs)
 *   GET ?id=<runId>                → one run
 *
 * The run is persisted at every state change, so the Hive dashboard can poll
 * GET and show each agent and the verifier result live while a run is in flight
 * or waiting at the approval gate.
 *
 * Free agents are this deployment's own keyless /api/miner/* specialists ($0).
 * Paid agents are external Telegraph miners only for uncovered intents, only
 * when `paid: true` is asked for by an operator or signed-in wallet, and only
 * after the approved engine task starts them.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_QUESTION = 1000;

export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: { question?: unknown; paid?: unknown };
  try {
    body = (await req.json()) as { question?: unknown; paid?: unknown };
  } catch {
    return NextResponse.json(
      { error: "Send application/json with { question }." },
      { status: 400 },
    );
  }
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) {
    return NextResponse.json({ error: "Provide a question." }, { status: 400 });
  }
  if (question.length > MAX_QUESTION) {
    return NextResponse.json(
      { error: `Keep the question under ${MAX_QUESTION} characters.` },
      { status: 400 },
    );
  }
  const paidRequested = body.paid === true;

  // Paid planning can create a task that spends, so it needs an identity that
  // can later approve it: the operator or a signed-in wallet user. Free runs
  // stay open to everyone.
  const operator = requestAuthorized(req);
  const userAddress = userAddressFromRequest(req);
  if (paidRequested && !operator && !userAddress) {
    return NextResponse.json(
      {
        error:
          'sign in with your wallet to plan paid Telegraph agents; the paid plan stops at the approval gate and can only be approved by its owner or the operator. Free runs stay open to everyone.',
      },
      { status: 401 },
    );
  }

  const intentsOutcome = await fetchIntents();
  const intents = intentsOutcome.status === "ok" ? intentsOutcome.payload : [];
  const origin = originFromHeaders(req.headers);
  const runId = randomUUID();

  if (paidRequested) {
    const freePlan = planHive(question, intents);
    let paidNote: string | null = null;

    if (freePlan.uncovered.length > 0) {
      const minersOutcome = await fetchMiners();
      if (minersOutcome.status !== "ok") {
        paidNote = `Paid agents were requested, but the live miner catalog could not be read (${minersOutcome.detail}); no paid agent was planned and nothing was spent.`;
      } else {
        const paid = await planPaidAgents({ uncovered: freePlan.uncovered, miners: minersOutcome.payload });
        if (paid.agents.length > 0) {
          const ceiling = paidCeilingCents(paid.agents);
          let task;
          try {
            task = await createHivePaidTask({
              runId,
              question,
              paidAgents: paid.agents,
              origin: { source: "web" },
              ...(operator ? {} : { owner: userAddress as string }),
            });
          } catch (err) {
            return NextResponse.json(
              { error: err instanceof Error ? err.message : String(err) },
              { status: 500 },
            );
          }
          const mergedPlan = mergePaidPlan(freePlan, paid.agents);
          const run = await runHive(question, intents, {
            origin,
            runId,
            plan: mergedPlan,
            approval: { taskId: task.id, ceilingUsdCents: ceiling },
            onProgress: (snapshot) => saveHiveRun(snapshot),
          });
          await saveHiveRun(run);
          return NextResponse.json(
            {
              run,
              task,
              paid: { planned: paid.agents.length, skipped: paid.skipped, ceilingUsdCents: ceiling },
              note: "awaiting_approval: no paid ask starts until the operator or task owner approves the plan via POST /api/tasks/:id/action {action:'approve'}",
            },
            { status: 201 },
          );
        }
        paidNote =
          paid.skipped.length > 0
            ? `Paid agents were requested, but none could be priced: ${paid.skipped
                .map((s) => `${s.intent}${s.miner ? ` (${s.miner})` : ""} — ${s.reason}`)
                .join("; ")}. No paid agent was planned and nothing was spent.`
            : "Paid agents were requested, but no uncovered intent could be priced. No paid agent was planned and nothing was spent.";
      }
    } else {
      paidNote = freePlan.unavailable
        ? "Paid agents were requested, but no live intent matched the question, so none was planned. Nothing was spent."
        : "Paid agents were requested, but every matched intent is served by a free NIGHTSHIFT miner, so no paid agent was planned. Nothing was spent.";
    }

    const run = await runHive(question, intents, {
      origin,
      runId,
      onProgress: (snapshot) => saveHiveRun(snapshot),
    });
    if (paidNote) {
      run.note = `${run.note} ${paidNote}`;
      await saveHiveRun(run);
    }
    return NextResponse.json({
      run,
      paid: { planned: 0, note: paidNote },
      catalog: intentsOutcome.status === "ok" ? { status: "ok" } : { status: "unavailable", detail: intentsOutcome.detail },
    });
  }

  const run = await runHive(question, intents, {
    origin,
    runId,
    onProgress: (snapshot) => saveHiveRun(snapshot),
  });
  // Final save is idempotent (same id, newest copy first).
  await saveHiveRun(run);

  return NextResponse.json({
    run,
    catalog: intentsOutcome.status === "ok" ? { status: "ok" } : { status: "unavailable", detail: intentsOutcome.detail },
  });
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const id = new URL(req.url).searchParams.get("id");
  if (id) {
    const run = await getHiveRun(id);
    if (!run) return NextResponse.json({ error: "Run not found." }, { status: 404 });
    return NextResponse.json({ run });
  }
  const runs = await listHiveRuns(20);
  return NextResponse.json({ runs });
}
