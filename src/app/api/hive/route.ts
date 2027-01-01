import { randomUUID } from "node:crypto";

import { NextRequest, NextResponse, after } from "next/server";

import { fetchIntents, fetchMiners } from "@/lib/explorer/network";
import { originFromHeaders } from "@/lib/fleet-status";
import { paidRunGate } from "@/lib/api/userSpend";
import { userAddressFromRequest } from "@/lib/api/auth";
import { visitorIdFromRequest } from "@/lib/payments/treasury";
import { defaultDeps, runTask } from "@/lib/engine/engine";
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
 * Paid agents are external Telegraph miners only for uncovered intents and only
 * when `paid: true` is asked for. The shared paid-run gate decides the mode:
 * under Treasury Mode the treasury sponsors the asks and they start right away
 * (sponsored, capped per run and per day); under user-funded payments the plan
 * stops at the human approval gate. Nothing is signed without either.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_QUESTION = 1000;

export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: { question?: unknown; paid?: unknown; clientId?: unknown };
  try {
    body = (await req.json()) as { question?: unknown; paid?: unknown };
  } catch {
    return NextResponse.json(
      { error: "Send application/json with { question }." },
      { status: 400 },
    );
  }
  const question = typeof body.question === "string" ? body.question.trim() : "";
  const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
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

  const intentsOutcome = await fetchIntents();
  const intents = intentsOutcome.status === "ok" ? intentsOutcome.payload : [];
  const origin = originFromHeaders(req.headers);
  const runId = randomUUID();
  const owner =
    userAddressFromRequest(req)?.toLowerCase() ??
    (visitorIdFromRequest(req) ? `visitor:${visitorIdFromRequest(req)}` : null) ??
    (clientId ? `client:${clientId}` : null);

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
          // The shared gate decides the mode: Treasury Mode sponsors the asks
          // (no wallet needed, no approval gate) under the daily allowance;
          // user-funded payments require a signed-in wallet with credit and
          // still park at the approval gate below.
          const gate = await paidRunGate(req, "paid Telegraph agents in the hive", ceiling);
          if (gate.kind === "deny") {
            return NextResponse.json({ error: gate.error }, { status: gate.status });
          }
          const treasury = gate.treasury;
          const owner = gate.userAddress;
          let task;
          try {
            task = await createHivePaidTask({
              runId,
              question,
              paidAgents: paid.agents,
              origin: { source: "web" },
              ...(owner ? { owner } : {}),
              ...(treasury ? { treasury } : {}),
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
            owner,
            plan: mergedPlan,
            approval: { taskId: task.id, ceilingUsdCents: task.spend.limitUsdCents },
            ...(treasury ? { sponsored: true } : {}),
            onProgress: (snapshot) => saveHiveRun(snapshot),
          });
          await saveHiveRun(run);
          if (treasury && task.state === "executing") {
            // Sponsored: the paid asks run now in the background. after() keeps
            // the run alive on serverless; outside a request scope it proceeds
            // on its own (tests, boot).
            const startPaid = () => {
              runTask(task.id, defaultDeps()).catch((err) =>
                console.error("hive sponsored run failed:", err instanceof Error ? err.message : err),
              );
            };
            try {
              after(startPaid);
            } catch {
              startPaid();
            }
          }
          return NextResponse.json(
            {
              run,
              task,
              paid: {
                planned: paid.agents.length,
                skipped: paid.skipped,
                ceilingUsdCents: task.spend.limitUsdCents,
                sponsored: treasury ? true : false,
              },
              note: treasury
                ? "sponsored: the treasury pays for these asks; they start right away and the run updates live"
                : "awaiting_approval: no paid ask starts until the operator or task owner approves the plan via POST /api/tasks/:id/action {action:'approve'}",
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
      owner,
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
    owner,
    onProgress: (snapshot) => saveHiveRun(snapshot),
  });
  // Final save is idempotent (same id, newest copy first).
  await saveHiveRun(run);

  return NextResponse.json({
    run,
    catalog: intentsOutcome.status === "ok" ? { status: "ok" } : { status: "unavailable", detail: intentsOutcome.detail },
  });
}

function viewerOwner(req: NextRequest): string | null {
  const ua = userAddressFromRequest(req);
  if (ua) return ua.toLowerCase();
  const v = visitorIdFromRequest(req);
  if (v) return `visitor:${v}`;
  const clientId = new URL(req.url).searchParams.get("clientId");
  if (clientId) return `client:${clientId}`;
  return null;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const viewer = viewerOwner(req);
  const id = new URL(req.url).searchParams.get("id");
  if (id) {
    const run = await getHiveRun(id);
    if (!run) return NextResponse.json({ error: "Run not found." }, { status: 404 });
    // Keep each user's runs private: only the owner (or an operator) may read.
    if (run.owner && viewer && run.owner !== viewer) {
      return NextResponse.json({ error: "Run not found." }, { status: 404 });
    }
    return NextResponse.json({ run });
  }
  const runs = await listHiveRuns(20);
  const filtered = viewer ? runs.filter((r) => r.owner === viewer) : runs.filter((r) => r.owner == null);
  return NextResponse.json({ runs: filtered.slice(0, 20) });
}
