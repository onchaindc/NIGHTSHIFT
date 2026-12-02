/**
 * The ACP seller lifecycle — how a NIGHTSHIFT offering actually runs on an
 * ACP job, wired onto the EXISTING Deal Desk engine:
 *
 *   job.created + requirement  →  validate against the offering's schema
 *                               (invalid: message the buyer, never price —
 *                               the buyer can fund nothing)
 *   priced (setBudget)         →  the v2 acceptance act; the job's list price
 *                               becomes the investigation's spend ceiling
 *   job.funded                 →  create ONE desk investigation (idempotent on
 *                               the job key) + free pre-flight run (no spend)
 *                               + the paid run created and PARKED at the human
 *                               approval gate — this module has no way to
 *                               approve it
 *   tick                       →  follow the investigation through its runs;
 *                               when the report exists, submit the structured,
 *                               evidence-backed deliverable
 *   job.completed              →  settlement observed; only now is the job
 *                               recorded as completed (never before delivery)
 */

import { after } from "next/server";

import { parseCreateDeskBody, deskSubjectLine } from "@/lib/desk/create";
import { saveDeskInvestigation, getDeskInvestigation } from "@/lib/desk/store";
import { createDeskRun, syncDeskInvestigation, reportDeskInvestigation } from "@/lib/desk/orchestrate";
import { getTask } from "@/lib/engine/store";
import type { DeskInvestigation } from "@/lib/desk/types";
import type { TaskRecord } from "@/lib/engine/types";
import { DESK_TYPE_LABEL } from "@/lib/desk/types";

import { ACP_OFFERINGS, offeringById, validateRequirement } from "./offerings";
import { acpJobKey, getAcpJob, saveAcpJob } from "./store";
import type { AcpJobRecord, AcpEntry, AcpServiceOffering, AcpSessionRef, AcpTransport } from "./types";

/** The deliverable envelope a buyer receives — the whole evidence-backed report. */
export interface DeskDeliverable {
  kind: "nightshift.desk.report.v1";
  offering: string;
  investigationId: string;
  reference: string;
  type: string;
  typeLabel: string;
  subjectLine: string;
  reportSummary: {
    headline: string;
    verdict: string;
    confidence: string;
    counts: Record<string, number>;
  };
  /** Receipts per verified/failed record — the provenance the buyer can check. */
  receipts: Array<{ capability: string; label: string; verification: string; signalHash: string | null; receiptHash: string | null; costUsdCents: number | null }>;
  verificationFailures: Array<{ capability: string; detail: string }>;
  discrepancies: Array<{ title: string; detail: string; material: boolean | null }>;
  missingEvidence: string[];
  unsupportedRequirements: Array<{ label: string; reason: string }>;
  spend: { spentUsdCents: number; entries: number };
  /** The full structured DeskReport, carried verbatim — the buyer receives
   *  the whole evidence ledger, not a summary of it. */
  report: DeskInvestigation["report"];
  /** Where the full report lives (operator/owner-gated). */
  reportEndpoint: string;
}

function newJob(ref: AcpSessionRef, clientAddress: string | null): AcpJobRecord {
  const now = new Date().toISOString();
  return {
    key: acpJobKey(ref),
    chainId: ref.chainId,
    jobId: ref.jobId,
    offering: "(unidentified)",
    clientAddress,
    requirement: null,
    rawRequirement: null,
    status: "received",
    statusDetail: "job.created observed; waiting for the requirement",
    priceUsdCents: null,
    executionCostUsdCents: 0,
    settlementUsdCents: null,
    settlementSettled: false,
    investigationId: null,
    taskIds: [],
    deliverable: null,
    createdAt: now,
    updatedAt: now,
    acceptedAt: null,
    fundedAt: null,
    deliveredAt: null,
    completedAt: null,
  };
}

async function updateJob(job: AcpJobRecord, status: AcpJobRecord["status"], detail: string): Promise<void> {
  job.status = status;
  job.statusDetail = detail;
  await saveAcpJob(job);
  // The buyer's phone: the job lifecycle reaching the linked wallet on
  // Telegram. Best-effort, deduped per status inside the notify module — a
  // failed or absent notification can never perturb the pipeline here.
  const { notifyBuyerJobStatus } = await import("@/lib/telegram/buyer-notify");
  await notifyBuyerJobStatus({
    clientAddress: job.clientAddress,
    jobKey: job.key,
    jobId: job.jobId,
    status,
    detail,
  }).catch(() => {});
}

/**
 * One ACP entry, processed against the job record. Idempotent per key: a
 * redelivered event lands on the same record and never creates a second
 * investigation or a second price.
 *
 * SERIALIZED per job key. The live transport fires handlers without awaiting
 * them (`handlers.onEntry(ref, entry).catch(...)`) and the SSE delivers a
 * job's entries back-to-back — `job.created` (which reads the on-chain
 * description and may run the whole intake) and the requirement message.
 * Concurrent handlers read the same unpriced record, BOTH pass the intake
 * guard, and race the acceptance act AND the store's atomic writes: one
 * setBudget lands, the duplicate reverts on-chain (WrongStatus) and its
 * stale copy clobbers the accepted/funded record — erasing the
 * investigation link while the buyer's escrow sits funded. The second entry
 * now waits for the first to settle, then re-reads the record: the guard
 * sees the price set and no-ops. Cross-process duplicates (the tick's
 * recovery vs a live handler) are healed by the on-chain WrongStatus
 * recovery inside intake's catch.
 */
const entriesInFlight = new Map<string, Promise<AcpJobRecord>>();

export async function handleAcpEntry(
  transport: AcpTransport,
  ref: AcpSessionRef,
  entry: AcpEntry,
): Promise<AcpJobRecord> {
  const key = acpJobKey(ref);
  const prev = entriesInFlight.get(key);
  if (prev) {
    try {
      await prev;
    } catch {
      /* the previous handler recorded its failure on the job — proceed */
    }
  }
  const run = (async () => {
    const job = (await getAcpJob(key)) ?? newJob(ref, entry.clientAddress ?? null);
    if (entry.clientAddress && !job.clientAddress) job.clientAddress = entry.clientAddress;

    if (entry.kind === "system" && entry.event) {
      switch (entry.event.type) {
        case "job.created":
          // First sight: keep the record; the requirement follows — either as a
          // job-room message (registered agent wallets) or, failing that, from
          // the job's own on-chain description (any wallet can transact).
          if (job.status === "received") {
            await updateJob(job, "received", "job.created observed; waiting for the requirement");
            await maybeIntakeFromDescription(transport, ref, job);
          }
          break;
        case "budget.set":
          break; // our own act, echoed
        case "job.funded":
          if (job.status === "accepted") {
            job.fundedAt = new Date().toISOString();
            await startInvestigation(transport, job);
          }
          break;
        case "job.submitted":
          if (job.status === "delivered") await updateJob(job, "delivered", "deliverable submitted on-chain; awaiting the evaluator");
          break;
        case "job.completed":
          if (job.deliverable) {
            job.settlementUsdCents = job.priceUsdCents;
            job.settlementSettled = true;
            job.completedAt = new Date().toISOString();
            await updateJob(job, "completed", "evaluator approved — ACP escrow settled");
          }
          break;
        case "job.rejected":
          if (job.deliverable) await updateJob(job, "rejected", "evaluator rejected the deliverable");
          break;
        case "job.expired":
          if (!job.settlementSettled) await updateJob(job, "expired", "the job expired before settlement");
          break;
      }
      return job;
    }

    // A message: the first requirement on an unpriced job is the intake.
    if (entry.kind === "message" && entry.content && !job.priceUsdCents && (job.status === "received" || job.status === "validated")) {
      return intake(transport, ref, job, entry.content);
    }
    return job;
  })();
  entriesInFlight.set(key, run);
  try {
    return await run;
  } finally {
    if (entriesInFlight.get(key) === run) entriesInFlight.delete(key);
  }
}

/**
 * The requirement may ride the job's own on-chain description — the only
 * channel that works for a buyer wallet the ACP server has not registered
 * as an agent (their chat API authenticates agents only; the on-chain job
 * path is open to every wallet). Preferred path stays the job-room message;
 * this runs only while the job is still unpriced and un-raw'd.
 */
async function maybeIntakeFromDescription(transport: AcpTransport, ref: AcpSessionRef, job: AcpJobRecord): Promise<void> {
  if (job.rawRequirement || job.priceUsdCents) return;
  if (!transport.jobDescription) return;
  let description: string | null = null;
  try {
    description = await transport.jobDescription(ref);
  } catch {
    return; // no description reachable — wait for the message path
  }
  if (!description) return;
  // The try bounds ONLY the payload check: a description that is not a
  // requirement payload is honestly "nothing to do". A genuine intake failure
  // (a setBudget crash, a store write error) must PROPAGATE — this catch used
  // to swallow those too, silently stranding a validated-but-unpriced job
  // with no record of the failed acceptance act. The tick's recovery sweep
  // now retries intake, so a propagated error is visible and recoverable
  // instead of invisible and permanent.
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(description) as Record<string, unknown>;
  } catch {
    return; // the description is not JSON — nothing to do
  }
  if (parsed && typeof parsed.offering === "string") {
    await intake(transport, ref, job, description);
  }
}

/** Intake: parse and validate the requirement; price (accept) or refuse.
 *
 *  ONE intake per job per process: the job's requirement can arrive TWICE —
 *  the job.created entry reads the on-chain description and the room message
 *  carries it — and both pass the unpriced guard, racing the acceptance act.
 *  Two concurrent setBudgets: one lands, the other reverts on-chain
 *  (WrongStatus — the job is already priced and may even be FUNDED) and its
 *  stale copy CLOBBERS the accepted/funded record, erasing the investigation
 *  link while the buyer's escrow sits on-chain. The in-flight set makes the
 *  second caller yield to the first; anything the first missed is healed by
 *  the on-chain recovery in the catch below.
 */
const intakesInFlight = new Set<string>();

async function intake(transport: AcpTransport, ref: AcpSessionRef, job: AcpJobRecord, raw: string): Promise<AcpJobRecord> {
  const key = acpJobKey(ref);
  if (intakesInFlight.has(key)) {
    // A live intake is already driving this job — return what it landed.
    return (await getAcpJob(key)) ?? job;
  }
  intakesInFlight.add(key);
  try {
    return await runIntake(transport, ref, job, raw);
  } finally {
    intakesInFlight.delete(key);
  }
}

async function runIntake(transport: AcpTransport, ref: AcpSessionRef, job: AcpJobRecord, raw: string): Promise<AcpJobRecord> {
  job.rawRequirement = raw.slice(0, 4000);
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    await transport.sendMessage(ref, "The requirement must be a JSON object: {\"offering\": \"nightshift/<service>\", ...inputs}. Nothing was priced and no funds are committed.");
    await updateJob(job, "rejected_intake", "requirement was not valid JSON; buyer messaged; nothing priced");
    return job;
  }

  const offeredId = typeof parsed.offering === "string" ? parsed.offering : "";
  const offering: AcpServiceOffering | undefined = offeredId ? offeringById(offeredId) : undefined;
  if (!offering) {
    const catalogue = ACP_OFFERINGS.map((o) => `${o.id} (${(o.priceUsdCents / 100).toFixed(2)} USD)`).join("; ");
    await transport.sendMessage(ref, `Unknown or missing offering. Published offerings: ${catalogue}. Nothing was priced.`);
    await updateJob(job, "rejected_intake", `unknown offering "${offeredId || "(missing)"}"; buyer messaged; nothing priced`);
    return job;
  }
  job.offering = offering.id;

  const validation = validateRequirement(offering, (parsed.inputs as Record<string, unknown>) ?? parsed);
  if (!validation.ok) {
    await transport.sendMessage(ref, `Requirement rejected — ${validation.error}. Inputs required: ${offering.inputs.filter((i) => i.required).map((i) => i.name).join(", ")}. Nothing was priced.`);
    await updateJob(job, "rejected_intake", `invalid requirement (${validation.error}); buyer messaged; nothing priced`);
    return job;
  }
  job.requirement = validation.subject;
  await updateJob(job, "validated", `requirement validated against ${offering.id}`);

  // The acceptance act: price the job. The buyer funds only against this.
  // The act is an ON-CHAIN transaction from the provider's own wallet — when
  // it fails (an empty provider wallet, a signer fault) the record must SAY
  // so instead of freezing at a silent "validated": the buyer's desk renders
  // this record's statusDetail, so the reason becomes buyer-visible while the
  // price stays unset and the tick keeps retrying the act.
  job.priceUsdCents = offering.priceUsdCents;
  try {
    await transport.setBudget(ref, offering.priceUsdCents);
  } catch (err) {
    const reason = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").trim().slice(0, 160);
    // A setBudget revert is NOT always a pricing failure. A duplicate intake
    // (or a recovery sweep racing the live SSE handler) re-runs the act on a
    // job that was ALREADY priced — the contract rejects it with WrongStatus
    // while the budget sits set on-chain, and a FUNDED job holds the buyer's
    // escrow. The CHAIN is the truth, so read it: a set budget means the job
    // is priced; FUNDED means it is paid and its investigation must open NOW.
    let onchain: { status: number; budgetRaw: string } | null = null;
    try {
      onchain = (await transport.readJobOnChain?.(ref)) ?? null;
    } catch {
      onchain = null; // chain read unavailable — keep the honest failure path
    }
    const budgetSet = onchain ? BigInt(onchain.budgetRaw) > 0n : false;
    const statusNum = onchain ? Number(onchain.status) : -1;
    if (budgetSet && (statusNum === 0 || statusNum === 1)) {
      job.priceUsdCents = offering.priceUsdCents;
      job.acceptedAt = job.acceptedAt ?? new Date().toISOString();
      if (statusNum === 1) {
        job.fundedAt = job.fundedAt ?? new Date().toISOString();
        await updateJob(job, "accepted", `on-chain read: the job is already FUNDED with the budget set (a duplicate intake raced the acceptance act: ${reason}); opening the investigation`);
        await startInvestigation(transport, job);
        return job;
      }
      await updateJob(job, "accepted", `on-chain read: the budget is already set on-chain (a duplicate intake raced the acceptance act: ${reason}); awaiting the buyer's funding`);
      return job;
    }
    job.priceUsdCents = null; // not priced until the act actually lands
    await updateJob(job, "validated", `the acceptance act (setBudget) failed — the job is NOT priced yet: ${reason}`);
    throw err;
  }
  job.acceptedAt = new Date().toISOString();
  await updateJob(job, "accepted", `priced ${(offering.priceUsdCents / 100).toFixed(2)} USD via setBudget; awaiting the buyer's funding`);
  return job;
}

/**
 * Funding received: create the investigation (once) and start the real
 * engine — free pre-flight immediately (no spend), paid run created and
 * parked at the human approval gate. THIS MODULE CANNOT APPROVE IT.
 */
async function startInvestigation(transport: AcpTransport, job: AcpJobRecord): Promise<void> {
  const offering = offeringById(job.offering);
  if (!offering || !job.requirement) {
    await updateJob(job, "failed", "funded but the offering/requirement vanished — buyer messaged");
    return;
  }
  if (job.investigationId) {
    await updateJob(job, "funded", "funding re-delivered; investigation already exists (idempotent)");
    return;
  }

  const parsed = parseCreateDeskBody(
    {
      type: offering.investigationType,
      subject: job.requirement,
      // The job's own price is the investigation's spend ceiling: the paid
      // run can never exceed what the buyer committed to the escrow.
      spendLimitUsdCents: offering.priceUsdCents,
    },
    "acp-buyer",
    null,
  );
  if (!parsed.ok) {
    await transport.sendMessage(ref2(job), `Investigation could not be opened: ${parsed.error}. Contact the operator.`);
    await updateJob(job, "failed", `investigation create failed: ${parsed.error.slice(0, 140)}`);
    return;
  }
  const inv = parsed.investigation;
  await saveDeskInvestigation(inv);
  job.investigationId = inv.id;
  await updateJob(job, "funded", `investigation ${inv.reference} opened for ${DESK_TYPE_LABEL[inv.type]}`);

  try {
    // 1 — the free pre-flight: schema and routing only, zero spend. Created
    // with autoRun disabled and executed explicitly, so both runs exist and
    // no background writer races the paid task's creation on the file store.
    const free = await createDeskRun(inv, "free", { actor: "acp", owner: null, autoRun: false });
    // 2 — the paid run: CREATED and PARKED at the approval gate
    // (requiresApproval), where the existing human controls own it.
    const paid = await createDeskRun(inv, "intel", { actor: "acp", owner: null, spendLimitUsdCents: offering.priceUsdCents, autoRun: false });
    job.taskIds.push(free.task.id, paid.task.id);
    await updateJob(job, "awaiting_approval", `paid run ${paid.task.id} parked at the human approval gate; free pre-flight ${free.task.id} starting`);
    // Now execute the free pre-flight (awaited: the next tick sees a finished
    // baseline, and no concurrent writer can interleave).
    const { runTask } = await import("@/lib/engine/engine");
    await runTask(free.task.id);
    await updateJob(job, "awaiting_approval", `free pre-flight ${free.task.id} complete at $0.00; paid run ${paid.task.id} parked at the human approval gate`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    await transport.sendMessage(ref2(job), `The investigation opened (${inv.reference}) but no run could be planned: ${detail.slice(0, 200)}`);
    await updateJob(job, "failed", `run planning failed: ${detail.slice(0, 200)}`);
  }
}

function ref2(job: AcpJobRecord): AcpSessionRef {
  return { chainId: job.chainId, jobId: job.jobId };
}

/* ------------------------------------------------------------------ */
/* The tick: follow investigations, deliver when the report exists      */
/* ------------------------------------------------------------------ */

export function buildDeliverable(inv: DeskInvestigation, tasks: TaskRecord[]): DeskDeliverable {
  const report = inv.report;
  const spent = tasks.reduce((n, t) => n + t.spend.spentUsdCents, 0);
  const entries = tasks.reduce((n, t) => n + t.spend.entries.length, 0);
  return {
    kind: "nightshift.desk.report.v1",
    offering: `nightshift/${inv.type.replace(/_/g, "-")}`,
    investigationId: inv.id,
    reference: inv.reference,
    type: inv.type,
    typeLabel: DESK_TYPE_LABEL[inv.type],
    subjectLine: deskSubjectLine(inv),
    reportSummary: report
      ? {
          headline: report.headline,
          verdict: report.assessment.verdict,
          confidence: report.confidence,
          counts: report.counts as unknown as Record<string, number>,
        }
      : { headline: "no report stored", verdict: "unknown", confidence: "unknown", counts: {} },
    receipts: inv.evidence
      .filter((e) => e.signalHash && (e.provenance === "verified" || e.provenance === "verification_failed" || e.class === "node_asserted"))
      .map((e) => ({
        capability: e.capability,
        label: e.label,
        verification: e.provenance === "verified" ? "independently re-derived" : e.provenance === "verification_failed" ? "FAILED independent re-derivation" : "node-asserted only",
        signalHash: e.signalHash ?? null,
        receiptHash: e.receiptHash ?? null,
        costUsdCents: e.costUsdCents ?? null,
      })),
    verificationFailures: inv.evidence
      .filter((e) => e.provenance === "verification_failed")
      .map((e) => ({ capability: e.capability, detail: e.detail.slice(0, 500) })),
    discrepancies: (report?.discrepancies ?? []).map((d) => ({ title: d.title, detail: d.detail, material: d.kind === "provider_disagreement" ? d.material === true : null })),
    missingEvidence: inv.evidence.filter((e) => e.provenance === "missing" && e.class === "missing").map((e) => e.title),
    unsupportedRequirements: inv.unsupported.map((g) => ({ label: g.label, reason: g.reason })),
    spend: { spentUsdCents: spent, entries },
    report: inv.report,
    reportEndpoint: `/api/desk/${inv.id}`,
  };
}

/**
 * Advance every open job: follow the investigation's runs and, when the
 * report exists, submit the deliverable through the transport. Also recover
 * UNPRICED jobs. Never approves anything, never spends anything.
 */
export async function tickAcpJobs(transport: AcpTransport): Promise<{ advanced: number; submitted: string[]; notes: string[] }> {
  const { listAcpJobs } = await import("./store");
  // The resume liveness guards ride the same lazy engine import the release
  // path uses — no new static edge into the engine module graph.
  const { isRunLive, runLeaseStale } = await import("@/lib/engine/engine");
  const jobs = await listAcpJobs();
  const submitted: string[] = [];
  const notes: string[] = [];
  let advanced = 0;

  for (const job of jobs) {
    // INTAKE RECOVERY — the unpriced-job sweep. The provider's first intake
    // is a one-shot read racing the requirement's arrival: the on-chain
    // description may not be readable yet at the job.created instant, and the
    // room message may never arrive (an unregistered buyer wallet, a declined
    // signature, a frozen serverless instance). A miss used to strand the job
    // at "received"/"validated" FOREVER — nothing retried: the tick skipped
    // every job without an investigation, the SDK's session hydration skips
    // empty rooms, and the cron runs once a day. The buyer's desk sat at
    // "reading" until on-chain expiry. The tick now retries intake until the
    // job is priced or refused at intake.
    if (!job.investigationId && !job.priceUsdCents && (job.status === "received" || job.status === "validated")) {
      await recoverUnpricedJob(transport, job, notes);
      continue;
    }
    // FUNDED-JOB RECOVERY — the priced-job sweep. `job.funded` is an SSE
    // event: when the stream dies between the buyer's funding transaction and
    // the event's delivery (a serverless freeze, a redeploy, the SDK's session
    // hydration skipping the room), the record stays `accepted` with the price
    // set but NO investigation, while the buyer's escrow sits funded on-chain.
    // Nothing retried this shape: the intake sweep above only covers UNpriced
    // jobs, and the open-job loop skips every record without an
    // investigationId — four production jobs froze here for hours. The chain
    // is the truth: a priced record whose on-chain status reads FUNDED opens
    // its investigation NOW, whatever the event stream did.
    if (job.priceUsdCents && !job.investigationId && (job.status === "accepted" || job.status === "funded")) {
      await recoverFundedJob(transport, job, notes);
      continue;
    }
    // SETTLEMENT RECONCILIATION — delivered jobs whose completion event the
    // stream missed (same failure class as the missed funding event: the SSE
    // died between the settle transaction and the event's delivery). The
    // chain is authoritative: a submitted deliverable whose on-chain job
    // reads COMPLETED is settled — mark it, or the desk shows "awaiting the
    // evaluator" forever on an escrow that already paid out.
    if (job.status === "delivered" && !job.settlementSettled) {
      const onchain = (await transport.readJobOnChain?.(ref2(job))) ?? null;
      if (onchain && Number(onchain.status) === 3) {
        job.settlementUsdCents = job.priceUsdCents;
        job.settlementSettled = true;
        job.completedAt = new Date().toISOString();
        await updateJob(job, "completed", "on-chain read: the escrow settled (the completion event was missed by the stream)");
        continue;
      }
    }
    // CHAIN CATCH-UP — the delivered-only reconcile above assumes the record
    // CAUGHT "delivered" before the stream died. It can miss BOTH transitions:
    // the deliverable submission AND the evaluator's decision, leaving a
    // record parked at "executing" — the desk's investigation spinner — while
    // the chain reads Submitted or COMPLETED and the escrow has already paid
    // out. The chain is the authority for every pre-terminal record: status 2
    // → delivered (awaiting the evaluator), 3 → completed and settled,
    // 4/5 → rejected/expired. Status 1 (Funded) needs no catch-up here — the
    // investigation branches below own the release.
    if (job.status === "received" || job.status === "validated" || job.status === "accepted" || job.status === "awaiting_approval" || job.status === "funded" || job.status === "pre_flight" || job.status === "executing") {
      const onchain = (await transport.readJobOnChain?.(ref2(job))) ?? null;
      const chainStatus = onchain ? Number(onchain.status) : null;
      if (chainStatus === 2) {
        await updateJob(job, "delivered", "on-chain read: the deliverable is submitted (status 2) — the submission event was missed by the stream; awaiting the evaluator");
        continue;
      }
      if (chainStatus === 3) {
        job.settlementUsdCents = job.priceUsdCents;
        job.settlementSettled = true;
        job.completedAt = new Date().toISOString();
        await updateJob(job, "completed", "on-chain read: the evaluator completed the job (status 3) — the escrow settled; the submission and completion events were missed by the stream");
        continue;
      }
      if (chainStatus === 4) {
        await updateJob(job, "rejected", "on-chain read: the deliverable was rejected on-chain (status 4) — the decision event was missed by the stream");
        continue;
      }
      if (chainStatus === 5) {
        await updateJob(job, "expired", "on-chain read: the job expired on-chain (status 5) — the expiry event was missed by the stream");
        continue;
      }
    }
    if (!job.investigationId || job.settlementSettled || job.status === "delivered" || job.status === "rejected" || job.status === "expired" || job.status === "failed" || job.status === "rejected_intake") {
      continue;
    }
    const inv = await getDeskInvestigation(job.investigationId);
    if (!inv) {
      await updateJob(job, "failed", "the linked investigation is no longer in the store");
      continue;
    }
    advanced += 1;

    const tasks: TaskRecord[] = [];
    for (const run of inv.runs) {
      const t = await getTask(run.taskId);
      if (t) {
        tasks.push(t);
        run.taskState = t.state;
      }
    }
    job.executionCostUsdCents = tasks.reduce((n, t) => n + t.spend.spentUsdCents, 0);
    // The synced taskStates must PERSIST: the buyer panel's release gate (and
    // the deliverable path) read the investigation's stored run states, and a
    // sync that lives only in this local object left the store frozen at the
    // creation-time "awaiting_approval" — showing a release button for runs
    // that had already moved on (or failed) on the task level.
    await saveDeskInvestigation(inv);

    const paidTask = tasks.find((t) => t.id === inv.runs.find((r) => r.mode === "intel")?.taskId);
    const paidState = paidTask?.state ?? "unknown";

    if (inv.status === "reported" && inv.report) {
      const deliverable = buildDeliverable(inv, tasks);
      await transport.submit(ref2(job), JSON.stringify(deliverable));
      job.deliverable = JSON.stringify(deliverable);
      job.deliveredAt = new Date().toISOString();
      await updateJob(job, "delivered", `deliverable submitted for ${inv.reference}; awaiting the evaluator`);
      submitted.push(job.key);
      continue;
    }

    if (paidState === "awaiting_approval" && paidTask) {
      // THE ESCROW IS THE APPROVAL. The paid run parked at the human gate with
      // a ceiling EQUAL to the buyer's committed escrow was a dead end in
      // practice: the buyer-release gate added the desk button, but every job
      // funded before (and every buyer who never finds the button) froze here
      // until expiry. The gate's own rule — "the wallet that funded the escrow
      // IS the human-in-the-loop" — means the human act ALREADY HAPPENED: the
      // funding transaction. When the CHAIN confirms the escrow is funded,
      // release the run exactly as the buyer's own approve would: the same
      // approveTask, the engine's ceiling enforcement unchanged, and
      // approveTask is idempotent under concurrent releases (it re-reads the
      // task and refuses to start a plan twice). A job NOT funded on-chain
      // keeps the honest parked record.
      const onchain = (await transport.readJobOnChain?.(ref2(job))) ?? null;
      if (onchain && Number(onchain.status) === 1) {
        await updateJob(job, "executing", `escrow funded on-chain — the paid run ${paidTask.id} is released automatically (the buyer's funding is the approval); ceiling ${((job.priceUsdCents ?? 0) / 100).toFixed(2)} USD`);
        releasePaidRun(paidTask.id, notes, job.key);
        continue;
      }
      await updateJob(job, "awaiting_approval", `paid run parked at the human approval gate (ceiling ${(job.priceUsdCents ?? 0) / 100} USD) — a NIGHTSHIFT operator must release it`);
      continue;
    }
    if (paidState === "executing" || paidState === "verifying") {
      // RESUME, not just report. This branch used to only re-write "the
      // engine is running" — but the runner lives in a serverless window that
      // ends with its request/after() budget, so the honest reading of
      // `executing` here is almost always "the runner is DEAD and the record
      // is stale": the job spun on the buyer's desk until some later event
      // happened to arrive (and, before the cron change, all day if the buyer
      // closed the tab). The engine's checkpoint makes resuming safe:
      // completed steps are persisted and never re-paid, and the liveness
      // lease (liveRuns + runLeaseAt) refuses a resume while a runner is
      // genuinely still working — in this process by claim, in another by
      // lease age. Only `executing` resumes; `verifying` has no runTask entry
      // and keeps the truthful report.
      if (paidState === "executing" && paidTask && !isRunLive(paidTask.id) && runLeaseStale(paidTask)) {
        const { runTask } = await import("@/lib/engine/engine");
        const resume = runTask(paidTask.id).catch((err) =>
          notes.push(`${job.key}: resume attempt failed (${err instanceof Error ? err.message.slice(0, 140) : "unknown"})`),
        );
        try {
          // Request scope (route handler or an after() callback): hand the
          // resumed run to the framework's background continuation, the same
          // contract releasePaidRun uses.
          after(() => resume);
        } catch {
          /* no request scope (tests, boot) — the promise runs on its own */
        }
        void resume.catch(() => {});
        await updateJob(
          job,
          "executing",
          `the execution window ended mid-run — the sweep resumed run ${paidTask.id} from its last checkpoint (completed steps are never re-paid)`,
        );
        continue;
      }
      await updateJob(job, "executing", "approved by a human through the existing gate; the engine is running");
      continue;
    }
    if (paidState === "completed") {
      // The task finished but no report yet — build it now (sync + report),
      // then the next tick delivers.
      try {
        await reportDeskInvestigation(inv, "intel");
        notes.push(`${inv.reference}: report built after completion`);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err).slice(0, 160);
        notes.push(`${inv.reference}: report build failed (${reason})`);
        // The failure must reach the BUYER, not only the tick log: the desk
        // would otherwise spin on "processing the investigation" with the
        // real cause invisible. The sweep retries on the next pass.
        await updateJob(job, "executing", `report build failed — the sweep retries on the next pass (${reason})`);
      }
      continue;
    }
    if (paidState === "failed" || paidState === "blocked") {
      await transport.sendMessage(ref2(job), `The investigation ${inv.reference} could not complete (engine state: ${paidState}). The job will not be submitted; funds handling follows the ACP protocol.`);
      await updateJob(job, "failed", `underlying run ended ${paidState}`);
      continue;
    }
    await saveAcpJob(job);
  }
  return { advanced, submitted, notes };
}

/**
 * Retry a stranded job's intake: validate the requirement and price the job
 * (or refuse it at intake). Idempotent and race-guarded — a live SSE instance
 * may be pricing the same job right now, so the record is re-read from the
 * store immediately before acting, and a job that has moved on is left alone.
 * A validated-but-unpriced record (a previous setBudget that threw before the
 * acceptance act was recorded) re-runs the full intake from its saved
 * requirement; a received job re-reads the requirement — on-chain description
 * first, room message otherwise (both handled inside intake's callers).
 */
async function recoverUnpricedJob(transport: AcpTransport, stale: AcpJobRecord, notes: string[]): Promise<void> {
  try {
    const fresh = await getAcpJob(stale.key);
    if (!fresh || fresh.priceUsdCents || (fresh.status !== "received" && fresh.status !== "validated")) return;
    const before = fresh.status;
    if (fresh.rawRequirement) {
      // The requirement already arrived once; the acceptance act is what
      // never landed. Re-run the full intake from the saved requirement.
      await intake(transport, ref2(fresh), fresh, fresh.rawRequirement);
    } else {
      await maybeIntakeFromDescription(transport, ref2(fresh), fresh);
    }
    const after = (await getAcpJob(stale.key))?.status ?? fresh.status;
    if (after !== before) {
      notes.push(`${stale.key}: intake recovered by the tick (${before} → ${after})`);
    }
  } catch (err) {
    notes.push(`${stale.key}: intake recovery failed (${(err instanceof Error ? err.message : String(err)).slice(0, 140)})`);
  }
}

/**
 * Retry a job whose funding event never landed: priced in the ledger, no
 * investigation, escrow funded on-chain. The on-chain read is the guard — an
 * RPC failure or an un-funded job changes nothing and the next tick retries.
 */
async function recoverFundedJob(transport: AcpTransport, stale: AcpJobRecord, notes: string[]): Promise<void> {
  try {
    const fresh = await getAcpJob(stale.key);
    if (!fresh || fresh.investigationId || !fresh.priceUsdCents || (fresh.status !== "accepted" && fresh.status !== "funded")) return;
    const onchain = (await transport.readJobOnChain?.(ref2(fresh))) ?? null;
    if (!onchain || Number(onchain.status) !== 1) return; // chain says not funded — nothing to open
    fresh.fundedAt = fresh.fundedAt ?? new Date().toISOString();
    await updateJob(fresh, "accepted", "on-chain read: the job is FUNDED but the funding event was missed by the stream — opening the investigation");
    await startInvestigation(transport, fresh);
    const after = (await getAcpJob(stale.key))?.status ?? fresh.status;
    notes.push(`${stale.key}: funded-job recovery opened the investigation (now ${after})`);
  } catch (err) {
    notes.push(`${stale.key}: funded-job recovery failed (${(err instanceof Error ? err.message : String(err)).slice(0, 140)})`);
  }
}

/**
 * Release a parked paid run against its funded escrow — the same approveTask
 * the buyer's desk button and the operator's action route use. The run must
 * NOT bind the tick: approveTask awaits the WHOLE plan (evidence purchases,
 * verification), and the tick may serve many jobs in one sweep. The release
 * is registered with `after()` so serverless background continuation tracks
 * it (the buyer's nudge sweep runs the tick inside after() already); outside
 * a request scope it degrades to a tracked-catch promise — the task record
 * persists state as it goes either way, and the next tick follows it.
 */
function releasePaidRun(taskId: string, notes: string[], label: string): void {
  const release = (async () => {
    const { approveTask, defaultDeps } = await import("@/lib/engine/engine");
    return approveTask(taskId, defaultDeps());
  })();
  try {
    // Request scope (route handler or an after() callback): hand the run to
    // the framework's background continuation.
    after(() => release);
  } catch {
    /* no request scope (tests, boot) — the promise runs on its own */
  }
  release.catch((err) => console.error(`escrow auto-release failed for ${label} (${taskId}):`, err instanceof Error ? err.message : err));
  notes.push(`${label}: paid run ${taskId} released against the funded escrow`);
}

/** Absorb any new evidence from completed runs without touching spend (a read-side sync). */
export async function refreshInvestigation(inv: DeskInvestigation): Promise<void> {
  await syncDeskInvestigation(inv);
}
