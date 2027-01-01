import { NextRequest, NextResponse, after } from "next/server";
import { approveTask, rejectTask, defaultDeps } from "@/lib/engine/engine";
import { getTask } from "@/lib/engine/store";
import { callerIdentity } from "@/lib/api/auth";
import { userPaidSpendStandingForApproval } from "@/lib/api/userSpend";
import { listAcpJobs, getAcpJob } from "@/lib/acp/store";
import { listBuyerJobs } from "@/lib/acp/buyer";
import { getDeskInvestigation } from "@/lib/desk/store";
import { hiveRunIdOfTask, markHiveApproval } from "@/lib/hive/paid-execute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Approving an execution plan may include paid steps and chain reads; run it
// in the background like every execution path (see /api/tasks POST).
export const maxDuration = 300;

/** True when `address` is the buyer wallet of the ACP job that created this
 *  task. Ownership IS the human-in-the-loop: the buyer paid the escrow, so
 *  the buyer releases their own run.
 *
 *  Three join paths, because the provider record's clientAddress is only
 *  set when the intake entry carried one (the real-chain watcher's entries
 *  do not — the buyer's registration is what binds the wallet):
 *  1. the wallet's BUYER records (write-bound to the session that registered
 *     the job) → the provider job → taskIds;
 *  2. the same, resolved through the investigation's runs (records old
 *     enough to predate taskIds);
 *  3. provider records that carry the address directly. */
async function isAcpBuyerOfTask(taskId: string, address: string): Promise<boolean> {
  const wanted = address.toLowerCase();
  try {
    for (const buyer of await listBuyerJobs(wanted)) {
      const job = await getAcpJob(buyer.key);
      if (!job) continue;
      if (job.taskIds.includes(taskId)) return true;
      if (job.investigationId) {
        const inv = await getDeskInvestigation(job.investigationId);
        if (inv?.runs.some((r) => r.taskId === taskId)) return true;
      }
    }
    for (const job of await listAcpJobs()) {
      if ((job.clientAddress ?? "").toLowerCase() === wanted && job.taskIds.includes(taskId)) return true;
    }
  } catch {
    // a store read failing must not widen access — deny
  }
  return false;
}

/**
 * POST /api/tasks/:id/action - { action: "approve" | "reject" }
 * Approve resumes execution (the engine enforces that only a task in
 * awaiting_approval can proceed); reject terminates without any spend.
 *
 * Identity: the deployment operator (bearer token or session cookie), the
 * task's OWNER (the signed-in wallet user who created the task), or the BUYER
 * of the ACP job that created the task (ownerless agent-created runs: the
 * wallet that funded the escrow is the human-in-the-loop). Anonymous callers
 * and everyone else are refused.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const identity = callerIdentity(req);
  if (identity.kind === "anonymous") {
    return NextResponse.json(
      { error: "sign in with your wallet to approve or reject runs; the task's owner or the operator can act" },
      { status: 401 },
    );
  }

  const { id } = await ctx.params;
  let body: { action?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const existing = await getTask(id);
  if (!existing) return NextResponse.json({ error: `task ${id} not found` }, { status: 404 });

  // A signed-in user may only act on tasks they own. Tasks with NO owner were
  // created by the operator or an agent handoff — BUT an ACP buyer owns the
  // job that created its parked paid run: the buyer funded the escrow, so the
  // buyer IS the human-in-the-loop for that run. Ownerless tasks linked to an
  // ACP job accept the job's buyer wallet; every other ownerless task stays
  // operator-only.
  if (identity.kind === "user" && (existing.owner ?? "").toLowerCase() !== identity.address) {
    if (!existing.owner && (await isAcpBuyerOfTask(id, identity.address))) {
      // fall through — the buyer may act on their own job's run
    } else {
      const reason = existing.owner
        ? "this task belongs to a different wallet — only its owner or the operator can act on it"
        : "this run has no wallet owner (created by the operator or an agent handoff) — only the operator can act on it";
      return NextResponse.json({ error: reason }, { status: 403 });
    }
  }

  try {
    if (body.action === "approve") {
      // Approval-time cap re-check for wallet users: settled spend in the
      // window plus the ceilings of OTHER pending plans must leave room for
      // THIS task's ceiling. Creation-time checks alone were TOCTOU-bypassable
      // (create a burst against a zero-spent ledger, approve them all after).
      // Operators skip it — the payer wallet fronts its own runs.
      if (identity.kind === "user") {
        const ceiling = Math.round(existing.spend?.limitUsdCents ?? 0);
        const standing = await userPaidSpendStandingForApproval(identity.address, existing.id);
        if (!standing.allowsAdditional(ceiling)) {
          return NextResponse.json(
            {
              error: `daily spend cap reached: approving this run would put this wallet past the ${(standing.capCents / 100).toFixed(2)} USD per-day allowance for payer-funded runs (settled ${(standing.spentCents / 100).toFixed(2)} USD plus other pending plans). Reject or let plans settle to free room.`,
            },
            { status: 403 },
          );
        }
      }
      // A Beehive paid plan is linked to a stored hive run: mark the run as
      // approved so its dashboard shows the paid asks starting. It never turns
      // an unapproved run into a paid one by itself.
      const hiveRunId = hiveRunIdOfTask(existing);
      if (hiveRunId) await markHiveApproval(hiveRunId, existing.id, "approved");
      // The state transition happens inside approveTask as the plan starts;
      // respond as soon as it is accepted, then keep running in the
      // background. Clients poll the task record for live progress.
      after(async () => {
        try {
          await approveTask(id, defaultDeps());
        } catch (err) {
          console.error("background approval run failed:", err);
        }
      });
      return NextResponse.json({ task: existing, accepted: true }, { status: 202 });
    }
    const task = body.action === "reject" ? await rejectTask(id) : null;
    if (!task) return NextResponse.json({ error: 'action must be "approve" or "reject"' }, { status: 400 });
    if (body.action === "reject") {
      const hiveRunId = hiveRunIdOfTask(existing);
      if (hiveRunId) await markHiveApproval(hiveRunId, task.id, "rejected");
    }
    return NextResponse.json({ task });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
