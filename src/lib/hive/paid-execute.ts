/**
 * Beehive paid execution — the engine steps behind the approval gate.
 *
 * These executors run only inside the engine's plan loop after a human has
 * approved the exact plan (`POST /api/tasks/:id/action {action:"approve"}`).
 * Each paid ask:
 *   - is pinned to the external Telegraph miner the plan named,
 *   - re-checks the live challenge against the approved offer before signing
 *     (executeAsk refuses on drift),
 *   - books its real receipt cost in the task's spend ledger,
 *   - is verified against the node signal (keccak re-derivation) before it
 *     counts as a fact. A delivered answer whose signal does not re-derive is
 *     recorded as "unverified" and kept out of verification.
 *
 * The final `hive_report` step reconciles the ledger and runs deep verification
 * (opt-in) over the counted answers, then completes (or fails, honestly) the task.
 */

import { canTransition, type ExecutionEventType, type TaskRecord } from "@/lib/engine/types";
import { saveTask } from "@/lib/engine/store";
import {
  executeAsk,
  verifySignal,
  probeAsk,
  type ExecuteInput,
  type ExecuteOutcome,
  type VerifyOutcome,
  type ProbeOutcome,
  type AskRequestSpec,
} from "@/lib/terminal/ask";
import {
  buildHiveBrief,
  defaultHiveDeps,
  getHiveRun,
  isDeepVerifyEnabled,
  saveHiveRun,
  verifyAnswers as verifyAnswersWith,
} from "./run";
import type { HiveAgentPlan, HiveAgentResult, HiveRun, HiveVerification } from "./types";

export interface HivePaidDeps {
  execute: (input: ExecuteInput) => Promise<ExecuteOutcome>;
  probe: (spec: AskRequestSpec) => Promise<ProbeOutcome>;
  verifySignal: (signalHash: string) => Promise<VerifyOutcome>;
  verifyAnswers: (question: string, agents: HiveAgentResult[]) => Promise<HiveVerification>;
  now: () => number;
  /** Run the independent verifier over the combined answers. Default false. */
  deepVerify?: boolean;
}

function realDeps(): HivePaidDeps {
  return {
    execute: executeAsk,
    probe: probeAsk,
    verifySignal,
    verifyAnswers: (question, agents) => verifyAnswersWith(question, agents, defaultHiveDeps()),
    now: () => Date.now(),
    deepVerify: isDeepVerifyEnabled(),
  };
}

export const hivePaidDeps: HivePaidDeps = realDeps();

/** Test hook: override paid execution rails (never used by production paths). */
export function setHivePaidDeps(overrides: Partial<HivePaidDeps>): void {
  Object.assign(hivePaidDeps, overrides);
}

export function resetHivePaidDeps(): void {
  Object.assign(hivePaidDeps, realDeps());
}

async function event(
  task: TaskRecord,
  type: ExecutionEventType,
  message: string,
  data?: Record<string, unknown>,
): Promise<void> {
  task.events.push({
    id: `${hivePaidDeps.now()}-${Math.random().toString(36).slice(2)}`,
    ts: hivePaidDeps.now(),
    type,
    message,
    ...(data ? { data } : {}),
  });
  task.updatedAt = hivePaidDeps.now();
  await saveTask(task);
}

/** Persist a run with its answer brief rebuilt from the current state. */
async function saveRun(run: HiveRun): Promise<void> {
  run.brief = buildHiveBrief(run);
  await saveHiveRun(run);
}

function parseTarget(stepTarget: string | undefined): { runId?: string; agentId?: string } {
  if (!stepTarget) return {};
  try {
    const parsed = JSON.parse(stepTarget) as { runId?: unknown; agentId?: unknown };
    return {
      runId: typeof parsed.runId === "string" ? parsed.runId : undefined,
      agentId: typeof parsed.agentId === "string" ? parsed.agentId : undefined,
    };
  } catch {
    return {};
  }
}

/** The hive run a task belongs to, read from its plan steps. */
export function hiveRunIdOfTask(task: Pick<TaskRecord, "plan">): string | null {
  for (const step of task.plan ?? []) {
    if (step.kind !== "hive_paid_ask" && step.kind !== "hive_report") continue;
    const { runId } = parseTarget(step.target);
    if (runId) return runId;
  }
  return null;
}

/** Plain-text rendering of a paid Telegraph answer (raw JSON is kept too). */
function answerTextOf(result: unknown): string | null {
  if (typeof result === "string" && result.trim()) return result.trim();
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const rec = result as Record<string, unknown>;
    for (const key of ["answer", "summary", "text", "result"]) {
      if (typeof rec[key] === "string" && (rec[key] as string).trim()) {
        return (rec[key] as string).trim();
      }
    }
    try {
      return JSON.stringify(result).slice(0, 4000);
    } catch {
      return null;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Step: hive_paid_ask — one approved paid ask                         */
/* ------------------------------------------------------------------ */

export async function executeHivePaidAsk(task: TaskRecord, stepTarget: string | undefined): Promise<void> {
  const target = parseTarget(stepTarget);
  if (!target.runId || !target.agentId) {
    throw new Error("hive paid step ran without a run/agent target");
  }
  const run = await getHiveRun(target.runId);
  if (!run) throw new Error(`hive run ${target.runId} not found`);
  if (run.approval?.taskId !== task.id) {
    throw new Error("hive run is not linked to this approval task");
  }
  const index = run.agents.findIndex((a) => a.agentId === target.agentId);
  if (index < 0) throw new Error(`hive agent ${target.agentId} is not in run ${run.id}`);
  const current = run.agents[index];
  if (current.status !== "pending") {
    await event(task, "step_started", `Hive agent ${current.role} already has outcome "${current.status}"; no paid ask was repeated.`);
    return;
  }
  const planAgent = run.plan.agents.find((a) => a.id === target.agentId);
  if (!planAgent?.paid || !planAgent.approvedOffer || !planAgent.minerId) {
    throw new Error(`hive agent ${target.agentId} is not a priced paid agent`);
  }
  if (!task.permissions.allowedActions.includes("telegraph.ask")) {
    await event(task, "permission_denied", 'Action "telegraph.ask" is not in this task\'s allowed actions, so no purchase was attempted');
    throw new Error("permission denied: telegraph.ask");
  }

  const startedAt = hivePaidDeps.now();
  const priceCents = Math.round(planAgent.priceUsdCents ?? 0);
  const remaining = task.spend.limitUsdCents - task.spend.spentUsdCents;
  const minerLabel = planAgent.minerSlug || planAgent.minerId;

  // Authorized by the human approval: move the run to running and this agent to running.
  if (run.status === "awaiting_approval") run.status = "running";
  if (run.approval) run.approval = { ...run.approval, status: "approved" };
  run.agents[index] = {
    ...current,
    paid: true,
    minerId: planAgent.minerId,
    status: "running",
    available: false,
    error: null,
    checkedAt: new Date(startedAt).toISOString(),
  };
  run.note = `Paying Telegraph miner ${minerLabel} for ${planAgent.intent}…`;
  await saveRun(run);
  await event(
    task,
    "step_started",
    `Paying Telegraph miner ${minerLabel} for ${planAgent.intent} (approved price at most $${(priceCents / 100).toFixed(2)}); remaining approved ceiling $${(remaining / 100).toFixed(2)}`,
  );

  if (!Number.isFinite(priceCents) || priceCents <= 0) {
    run.agents[index] = {
      ...run.agents[index],
      status: "unavailable",
      error: "The approved offer carries no usable price, so nothing was signed.",
      latencyMs: hivePaidDeps.now() - startedAt,
      checkedAt: new Date(hivePaidDeps.now()).toISOString(),
    };
    run.note = `Paid agent ${planAgent.role} was skipped: the approved offer carries no usable price. Nothing was spent.`;
    await saveRun(run);
    await event(task, "spend_denied", `Paid ask for ${planAgent.intent} skipped: no usable approved price. No payment was signed.`);
    return;
  }
  if (priceCents > remaining) {
    run.agents[index] = {
      ...run.agents[index],
      status: "unavailable",
      error: `The approved offer is $${(priceCents / 100).toFixed(2)} but only $${(remaining / 100).toFixed(2)} of the approved ceiling remains, so nothing was signed.`,
      latencyMs: hivePaidDeps.now() - startedAt,
      checkedAt: new Date(hivePaidDeps.now()).toISOString(),
    };
    run.note = `Paid agent ${planAgent.role} was skipped: the remaining approved ceiling cannot cover it. Nothing was spent.`;
    await saveRun(run);
    await event(
      task,
      "spend_denied",
      `Paid ask for ${planAgent.intent} skipped: $${(priceCents / 100).toFixed(2)} exceeds the remaining approved ceiling $${(remaining / 100).toFixed(2)}. No payment was signed.`,
    );
    return;
  }

  // Candidate list for this paid ask: the pinned miner first, then any
  // fallback miners (in rank order) if the pinned one fails at execution time.
  // Integrity / payment-rejected failures are never retried (money may have
  // settled); transient refusals reroute to the next candidate in this same run.
  interface Candidate {
    minerId: string;
    priceCents: number | null;
    approvedOffer: NonNullable<HiveAgentPlan["approvedOffer"]> | null;
    approvedRails: NonNullable<HiveAgentPlan["approvedRails"]> | null;
    label: string;
  }
  const candidates: Candidate[] = [
    {
      minerId: planAgent.minerId,
      priceCents,
      approvedOffer: planAgent.approvedOffer,
      approvedRails: planAgent.approvedRails ?? null,
      label: minerLabel,
    },
    ...(planAgent.fallbackMinerIds ?? []).map((id) => ({
      minerId: id,
      priceCents: null,
      approvedOffer: null,
      approvedRails: null,
      label: id,
    })),
  ];

  let outcome: ExecuteOutcome | null = null;
  let winning: Candidate | null = null;
  let winningPriceCents = priceCents;
  let lastDetail = "";
  let integrityFailure = false;
  for (const cand of candidates) {
    // Resolve price + offer for candidates that were not priced at plan time.
    if (cand.priceCents === null || !cand.approvedOffer) {
      let probed: ProbeOutcome;
      try {
        probed = await hivePaidDeps.probe({ query: planAgent.query, minerId: cand.minerId });
      } catch (err) {
        lastDetail = `${cand.label}: probe failed (${err instanceof Error ? err.message : String(err)})`;
        continue;
      }
      if (probed.kind !== "challenge") {
        lastDetail = `${cand.label}: ${probed.kind === "rejected" ? `node refused (HTTP ${probed.status})` : probed.detail}`;
        continue;
      }
      const pc = Math.round(probed.pricedOffer.amountCents);
      if (!Number.isFinite(pc) || pc <= 0) {
        lastDetail = `${cand.label}: no usable price`;
        continue;
      }
      if (pc > remaining) {
        lastDetail = `${cand.label}: the approved offer is $${(pc / 100).toFixed(2)} but only $${(remaining / 100).toFixed(2)} of the approved ceiling remains, so nothing was signed.`;
        continue;
      }
      cand.priceCents = pc;
      cand.approvedOffer = probed.approvedOffer;
      cand.approvedRails =
        probed.rails && probed.rails.length > 0
          ? probed.rails
          : [
              {
                network: probed.approvedOffer.network,
                asset: probed.approvedOffer.asset,
                payTo: probed.approvedOffer.payTo,
                amount: probed.approvedOffer.amount,
                amountCents: probed.pricedOffer.amountCents,
              },
            ];
    }
    const candPrice = cand.priceCents as number;
    if (candPrice > remaining) {
      lastDetail = `${cand.label}: the approved offer is $${(candPrice / 100).toFixed(2)} but only $${(remaining / 100).toFixed(2)} of the approved ceiling remains, so nothing was signed.`;
      continue;
    }
    // Execute this candidate.
    let thisOutcome: ExecuteOutcome;
    try {
      thisOutcome = await hivePaidDeps.execute({
        spec: { query: planAgent.query, minerId: cand.minerId },
        approved: true,
        approvedOffer: cand.approvedOffer as NonNullable<HiveAgentPlan["approvedOffer"]>,
        ...(cand.approvedRails && cand.approvedRails.length > 0 ? { approvedRails: cand.approvedRails } : {}),
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      lastDetail = `${cand.label}: the paid ask failed before a delivery: ${detail}`;
      continue;
    }
    if (thisOutcome.kind === "answered") {
      outcome = thisOutcome;
      winning = cand;
      winningPriceCents = candPrice;
      break;
    }
    const detail =
      thisOutcome.kind === "refused"
        ? `Refused before anything was signed: ${thisOutcome.reason}`
        : thisOutcome.kind === "unpaid_rejected"
          ? `The node rejected the request before payment (HTTP ${thisOutcome.status}). Nothing was signed.`
          : thisOutcome.kind === "payment_rejected"
            ? `The signed payment was rejected: ${thisOutcome.detail}`
            : thisOutcome.kind === "integrity"
              ? `The paid delivery could not be reconciled: ${thisOutcome.detail} A payment may have settled, so this is never retried.`
              : `The paid request failed${thisOutcome.paymentSettled ? " after settlement may have begun" : ""}: ${thisOutcome.detail}`;
    lastDetail = `${cand.label}: ${detail}`;
    if (thisOutcome.kind === "integrity" || thisOutcome.kind === "payment_rejected") {
      integrityFailure = true;
      break;
    }
    // otherwise try next candidate
  }

  if (integrityFailure) {
    const detail = lastDetail;
    run.agents[index] = {
      ...run.agents[index],
      status: "unavailable",
      error: detail.slice(0, 400),
      latencyMs: hivePaidDeps.now() - startedAt,
      checkedAt: new Date(hivePaidDeps.now()).toISOString(),
      raw: { outcome: "integrity" },
    };
    run.note = `Paid agent ${planAgent.role} failed: ${detail}`;
    await saveRun(run);
    await event(task, "step_failed", `${planAgent.label} via ${minerLabel}: ${detail}`);
    return;
  }

  if (!outcome || !winning) {
    const detail = lastDetail || `Paid agent ${planAgent.role} failed: no miner could answer.`;
    run.agents[index] = {
      ...run.agents[index],
      status: "unavailable",
      error: detail.slice(0, 400),
      latencyMs: hivePaidDeps.now() - startedAt,
      checkedAt: new Date(hivePaidDeps.now()).toISOString(),
      raw: { outcome: "failed" },
    };
    run.note = `Paid agent ${planAgent.role} failed: ${detail}`;
    await saveRun(run);
    await event(task, "step_failed", `${planAgent.label} via ${minerLabel}: ${detail}`);
    return;
  }

  // If a fallback miner won, update the plan agent so the run record reflects it.
  if (winning.minerId !== planAgent.minerId) {
    const planIndex = run.plan.agents.findIndex((a) => a.id === target.agentId);
    if (planIndex >= 0) {
      run.plan.agents[planIndex] = {
        ...run.plan.agents[planIndex],
        minerId: winning.minerId,
        minerSlug: winning.minerId,
        approvedOffer: winning.approvedOffer as NonNullable<HiveAgentPlan["approvedOffer"]>,
        approvedRails: (winning.approvedRails ?? []) as NonNullable<HiveAgentPlan["approvedRails"]>,
        priceUsdCents: winningPriceCents,
      };
    }
  }

  const checkedAt = new Date(hivePaidDeps.now()).toISOString();
  const latencyMs = hivePaidDeps.now() - startedAt;
  const planAgentActive = run.plan.agents.find((a) => a.id === target.agentId) ?? planAgent;

  // Account the spend from the receipt's authoritative amount (6-decimal
  // USDC units: 10000 uUSDC = 1 cent) — same discipline as the engine.
  const cents = outcome.receipt.amount_uusdc
    ? Math.round(Number(outcome.receipt.amount_uusdc) / 10000)
    : winningPriceCents;
  task.spend.spentUsdCents += cents;
  task.spend.entries.push({
    ts: hivePaidDeps.now(),
    description: `Hive paid agent: ${planAgentActive.label} (${planAgentActive.intent}) via Telegraph`,
    amountUsdCents: cents,
    source: "telegraph",
    receiptHash: outcome.receipt.receipt_hash,
    ...(outcome.receipt.tx_hash ? { txHash: outcome.receipt.tx_hash } : {}),
    signalHash: outcome.signalHash,
  });
  await event(
    task,
    "spend_recorded",
    `Spent $${(cents / 100).toFixed(2)} on ${planAgentActive.label} via Telegraph miner ${outcome.minerId ?? planAgentActive.minerId} (task total $${(
      task.spend.spentUsdCents / 100
    ).toFixed(2)} / $${(task.spend.limitUsdCents / 100).toFixed(2)})`,
    {
      amountUsdCents: cents,
      receiptHash: outcome.receipt.receipt_hash,
      signalHash: outcome.signalHash,
      ...(outcome.receipt.tx_hash ? { txHash: outcome.receipt.tx_hash } : {}),
      minerId: outcome.minerId ?? planAgentActive.minerId,
    },
  );
  await event(
    task,
    "step_succeeded",
    `Answer delivered by Telegraph miner ${outcome.minerId ?? planAgentActive.minerId} (signal ${outcome.signalHash}); checking the node signal (keccak re-derivation) before it counts as a fact`,
  );

  // Verify the paid answer against the node signal before it counts as a fact.
  let signal: VerifyOutcome;
  try {
    signal = await hivePaidDeps.verifySignal(outcome.signalHash);
  } catch (err) {
    signal = { kind: "unverified", detail: err instanceof Error ? err.message : String(err) };
  }
  const signalStatus: NonNullable<HiveAgentResult["signalVerified"]> =
    signal.kind === "verified" ? "verified" : signal.kind === "recorded" ? "recorded" : "unverified";
  const signalNote = signal.kind === "unverified" ? signal.detail : signal.note;
  const answer = answerTextOf(outcome.result);
  const raw: Record<string, unknown> = {
    result: outcome.result ?? null,
    minerId: outcome.minerId ?? null,
    minerName: outcome.minerName ?? null,
    receipt: outcome.receipt,
    signalHash: outcome.signalHash,
  };
  const base: HiveAgentResult = {
    ...run.agents[index],
    paid: true,
    minerId: outcome.minerId ?? planAgentActive.minerId,
    minerSlug: planAgentActive.minerSlug,
    endpoint: planAgentActive.endpoint,
    latencyMs,
    checkedAt,
    answer: answer ?? run.agents[index].answer ?? null,
    raw,
    receiptHash: outcome.receipt.receipt_hash ?? null,
    txHash: outcome.receipt.tx_hash ?? null,
    signalHash: outcome.signalHash,
    costUsdCents: cents,
    signalVerified: signalStatus,
    signalNote,
    source: outcome.minerName ? `Telegraph: ${outcome.minerName}` : `Telegraph miner ${outcome.minerId ?? planAgentActive.minerId}`,
    confidence: null,
    verdict: signalStatus === "verified" ? "signal-verified" : `signal-${signalStatus}`,
    error:
      signalStatus === "verified"
        ? null
        : `Paid answer delivered but NOT counted as a fact: ${signalNote}`.slice(0, 400),
  };
  run.agents[index] =
    signalStatus === "verified"
      ? { ...base, status: "answered", available: true }
      : { ...base, status: "unverified", available: true };
  run.answered = run.agents.filter((a) => a.status === "answered").length;
  run.spendUsdCents = task.spend.spentUsdCents;
  run.note =
    signalStatus === "verified"
      ? `Paid agent ${planAgentActive.role} answered and its node signal re-derived (keccak match). $${(run.spendUsdCents / 100).toFixed(2)} spent so far.`
      : `Paid agent ${planAgentActive.role} delivered an answer, but the node signal did not re-derive. It is recorded as unverified and does not count as a fact. $${(run.spendUsdCents / 100).toFixed(2)} spent so far.`;
  await saveRun(run);
  if (signalStatus === "verified") {
    await event(
      task,
      "step_succeeded",
      `${planAgentActive.label}: paid answer verified against the node signal (keccak re-derivation matched), signal ${outcome.signalHash}`,
    );
  } else {
    await event(
      task,
      "step_failed",
      `${planAgentActive.label}: paid answer NOT counted as a fact — ${signalNote}`,
      { signalHash: outcome.signalHash, signalVerified: signalStatus },
    );
  }
}

/* ------------------------------------------------------------------ */
/* Step: hive_report — verify, reconcile and complete the run          */
/* ------------------------------------------------------------------ */

export async function executeHiveReport(task: TaskRecord, stepTarget: string | undefined): Promise<void> {
  const { runId } = parseTarget(stepTarget);
  if (!runId) throw new Error("hive report step ran without a stored run");
  const run = await getHiveRun(runId);
  if (!run) throw new Error(`hive run ${runId} not found`);
  if (run.approval?.taskId !== task.id) {
    throw new Error("hive run is not linked to this approval task");
  }

  // Any paid agent still pending/running never got an outcome: record it honestly.
  run.agents = run.agents.map((a) =>
    a.paid && (a.status === "pending" || a.status === "running")
      ? { ...a, status: "unavailable" as const, error: "The paid step did not finish, so no answer was recorded." }
      : a,
  );

  if (!canTransition(task.state, "verifying")) {
    throw new Error(`illegal task transition ${task.state} → verifying`);
  }
  task.state = "verifying";
  await event(
    task,
    "verification_started",
    "Verifying the hive run: paid signals must re-derive (keccak), the spend ledger must reconcile, and deep verification runs only when enabled.",
  );

  // Invariant: a paid answer counts only with a verified signal and receipt.
  for (const a of run.agents) {
    if (a.paid && a.status === "answered" && (a.signalVerified !== "verified" || !a.signalHash || !a.receiptHash)) {
      throw new Error(`paid agent ${a.role} is marked answered without a keccak-verified signal and receipt`);
    }
  }
  // Ledger must reconcile against the approved ceiling.
  const ledgerSum = task.spend.entries.reduce((n, e) => n + e.amountUsdCents, 0);
  if (ledgerSum !== task.spend.spentUsdCents) {
    throw new Error(`spend ledger does not reconcile: entries ${ledgerSum}¢ vs recorded ${task.spend.spentUsdCents}¢`);
  }
  if (task.spend.spentUsdCents > task.spend.limitUsdCents) {
    throw new Error(
      `spend $${(task.spend.spentUsdCents / 100).toFixed(2)} exceeded the approved ceiling $${(task.spend.limitUsdCents / 100).toFixed(2)}`,
    );
  }

  const answered = run.agents.filter((a) => a.status === "answered" && a.answer);
  const paidAnswered = answered.filter((a) => a.paid);
  const unverifiedPaid = run.agents.filter((a) => a.paid && a.status === "unverified");
  run.answered = answered.length;
  run.spendUsdCents = task.spend.spentUsdCents;
  if (run.approval) run.approval = { ...run.approval, status: "approved" };
  const checkedAt = new Date(hivePaidDeps.now()).toISOString();

  if (answered.length === 0) {
    run.status = "unavailable";
    run.completedAt = checkedAt;
    run.verification = {
      status: "not_run",
      verdict: null,
      summary: null,
      reason: "No agent answered, so there was nothing to verify.",
      verifier: null,
      verifierMinerId: null,
      counts: null,
      checkedAt,
      error: null,
    };
    run.note = `No agent returned a usable answer. $${(run.spendUsdCents / 100).toFixed(2)} of the $${(
      task.spend.limitUsdCents / 100
    ).toFixed(2)} approved ceiling was spent.`;
    run.error = "no agent returned an answer";
    await saveRun(run);
    await event(
      task,
      "verification_failed",
      "No agent returned an answer, so the run is recorded as unavailable; nothing is presented as a fact.",
    );
    throw new Error("no agent returned an answer — the paid plan produced no usable answer; see the recorded run");
  }

  const shouldVerify =
    hivePaidDeps.deepVerify === true || isDeepVerifyEnabled();
  const verification = shouldVerify
    ? await hivePaidDeps.verifyAnswers(run.question, run.agents)
    : ({
        status: "not_run" as const,
        verdict: null,
        summary: null,
        reason:
          "Deep verification is off. Paid answers ship with their receipts (signal hash) and are re-derivable; the LLM judge is opt-in.",
        verifier: null,
        verifierMinerId: null,
        counts: null,
        checkedAt,
        error: null,
      } as HiveVerification);
  run.status = "completed";
  run.completedAt = checkedAt;
  run.verification = verification;
  run.error = null;
  run.note = `${answered.length} of ${run.agents.length} agent(s) answered (${paidAnswered.length} paid answer(s) signal-verified${
    unverifiedPaid.length ? `, ${unverifiedPaid.length} paid answer(s) recorded as unverified` : ""
  }). Verification: ${verification.status}. Spent $${(run.spendUsdCents / 100).toFixed(2)} of the $${(
    task.spend.limitUsdCents / 100
  ).toFixed(2)} approved ceiling.`;
  await saveRun(run);

  const evidence = paidAnswered.flatMap((a) => [
    { kind: "telegraph_signal" as const, signalHash: a.signalHash as string, minerId: a.minerId ?? a.minerSlug },
    {
      kind: "telegraph_receipt" as const,
      receiptHash: a.receiptHash as string,
      ...(a.txHash ? { txHash: a.txHash } : {}),
      amountUsdCents: a.costUsdCents ?? 0,
    },
  ]);
  const summary = [
    `Hive run: ${answered.length} answered, ${paidAnswered.length} paid answer(s) verified against the node signal, ${unverifiedPaid.length} paid answer(s) unverified.`,
    `Verification: ${verification.status}${verification.verdict ? ` (${verification.verdict})` : ""}.`,
    `Spent $${(run.spendUsdCents / 100).toFixed(2)} of the $${(task.spend.limitUsdCents / 100).toFixed(2)} approved ceiling; the ledger reconciles.`,
    answered.map((a) => `[${a.role}] ${a.answer}`).join("\n\n"),
  ].join("\n");
  task.result = { summary, evidence, completedAt: hivePaidDeps.now() };
  await event(
    task,
    "verification_passed",
    `Hive run verified: ${answered.length} answer(s) counted (${paidAnswered.length} paid signal-verified), ledger reconciles ($${(
      run.spendUsdCents / 100
    ).toFixed(2)} of $${(task.spend.limitUsdCents / 100).toFixed(2)}), verification ${verification.status}.`,
  );
  if (!canTransition(task.state, "completed")) {
    throw new Error(`illegal task transition ${task.state} → completed`);
  }
  task.state = "completed";
  await event(task, "task_completed", "Hive run complete.", {
    verification: verification.status,
    paidVerified: paidAnswered.length,
    unverifiedPaid: unverifiedPaid.length,
  });
}

/* ------------------------------------------------------------------ */
/* Approval-gate bookkeeping                                           */
/* ------------------------------------------------------------------ */

/**
 * Keep the stored hive run in step with the approval gate. Called by
 * /api/tasks/:id/action when a human approves or rejects a hive plan. The
 * executor also calls the approved path, so either order stays consistent.
 */
export async function markHiveApproval(
  runId: string,
  taskId: string,
  decision: "approved" | "rejected",
): Promise<void> {
  const run = await getHiveRun(runId);
  if (!run || run.approval?.taskId !== taskId) return;
  if (run.status !== "awaiting_approval") return;
  const nowIso = new Date(hivePaidDeps.now()).toISOString();
  if (decision === "rejected") {
    run.status = "rejected";
    run.approval = { ...run.approval, status: "rejected" };
    run.completedAt = nowIso;
    run.verification = {
      ...run.verification,
      status: "not_run",
      reason: "The paid plan was rejected at the approval gate; nothing was spent.",
      checkedAt: nowIso,
    };
    run.note = "Paid agents were rejected at the approval gate. Nothing was spent. Free agent answers were not verified.";
    run.error = null;
    await saveRun(run);
    return;
  }
  run.approval = { ...run.approval, status: "approved" };
  run.status = "running";
  run.note = "Paid plan approved at the human gate. Starting the approved paid ask(s)…";
  await saveRun(run);
}

export type { HiveRun };
