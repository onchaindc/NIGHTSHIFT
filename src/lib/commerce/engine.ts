/**
 * The Agent Commerce Engine — ONE transaction lifecycle under all four
 * capabilities (Marketplace, Capacity, Workflows, Reseller), with three
 * explicitly different funding rails and a durable, hash-chained settlement
 * receipt for every settlement.
 *
 * The seven stages (docs/agent-commerce-audit.md):
 *   agreed → authorized → funded → in_progress → delivered → accepted|disputed → settled
 *
 * The engine's honesty rules, enforced structurally:
 *  - agreeing is NOT paying: `agreed` moves nothing, ever;
 *  - "funded" means different things per rail and the funding note says which;
 *  - `internal_record` NEVER moves money — its funding state is
 *    `not_applicable` by construction and `fund` refuses on principle;
 *  - `in_app_credit` is a DIRECT ledger transfer, not escrow — the note says so;
 *  - `acp_escrow` only VERIFIES protocol state the buyer's own signature
 *    created — this module signs nothing and custodies nothing;
 *  - settlement writes a receipt chained to the previous receipt's hash, so
 *    the order of all settlements is tamper-evident;
 *  - every refusal is recorded as an event on the transaction.
 */

import { createHash } from "node:crypto";

import { getAcpJob } from "@/lib/acp/store";
import { creditBalanceOf, transferCredits } from "@/lib/wallet/credits";

import {
  getPackage,
  getReceipt,
  getTransaction,
  getWorkflow,
  getService,
  listReceipts,
  newCommerceId,
  newCommerceReference,
  saveReceipt,
  saveTransaction,
  saveWorkflow,
} from "./store";
import { RAIL_SPECS, STAGE_LABEL } from "./engine-types";
import type {
  CommerceRailId,
  CommerceReceipt,
  CommerceTransaction,
  SettlementKind,
  TransactionStage,
} from "./engine-types";
import type { CommerceResult } from "./types";

const NOW = (): string => new Date().toISOString();

const RAIL_IDS: CommerceRailId[] = ["internal_record", "in_app_credit", "acp_escrow"];

/** Stages from which the transaction can still be cancelled outright. */
const CANCELLABLE: TransactionStage[] = ["agreed", "authorized"];

function fail(error: string, status: number): CommerceResult<never> {
  return { ok: false, error, status };
}

function str(v: unknown, max = 2000): string {
  if (typeof v === "string") return v.trim().slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}

export function railId(v: unknown): CommerceRailId | null {
  const s = str(v, 30);
  return (RAIL_IDS as string[]).includes(s) ? (s as CommerceRailId) : null;
}

function event(
  tx: CommerceTransaction,
  actor: string,
  action: string,
  to: TransactionStage | null,
  detail: string,
): void {
  tx.events = [
    ...tx.events,
    {
      ts: NOW(),
      actor: actor.toLowerCase(),
      action,
      from: tx.stage,
      to,
      detail: detail.slice(0, 400),
    },
  ].slice(-80);
}

async function mutate(
  id: unknown,
  actor: string,
  action: string,
  mutateFn: (tx: CommerceTransaction) => Promise<string | null>,
): Promise<CommerceResult<CommerceTransaction>> {
  const tx = await getTransaction(str(id, 80));
  if (!tx) return fail("no such transaction", 404);
  const error = await mutateFn(tx);
  if (error) {
    event(tx, actor, `${action}:refused`, null, error);
    await saveTransaction(tx);
    return fail(error, 409);
  }
  await saveTransaction(tx);
  return { ok: true, value: tx };
}

/* ------------------------------------------------------------------ */
/* Creation — stage 1: agreed                                          */
/* ------------------------------------------------------------------ */

export interface CreateTransactionInput {
  title: unknown;
  buyerWallet: string;
  providerWallet: string;
  rail: CommerceRailId;
  priceUsdCents: unknown;
  summary: unknown;
  acceptanceCriteria: unknown;
  deadline?: unknown;
  source: CommerceTransaction["source"];
}

/**
 * Create the agreement. NOTHING is authorized or charged here — the record
 * says exactly that in its funding note. Both parties can read it; only the
 * buyer can authorize it.
 */
export async function createTransaction(input: CreateTransactionInput): Promise<CommerceResult<CommerceTransaction>> {
  const title = str(input.title, 200);
  const summary = str(input.summary, 4000);
  const criteria = str(input.acceptanceCriteria, 2000);
  const price = Number(str(input.priceUsdCents, 20));
  const buyer = input.buyerWallet.toLowerCase();
  const provider = input.providerWallet.toLowerCase();
  if (!title) return fail("a transaction title is required", 400);
  if (!buyer.startsWith("0x") || !provider.startsWith("0x")) return fail("buyer and provider must be wallet addresses", 400);
  if (buyer === provider) return fail("the buyer and the provider cannot be the same wallet", 400);
  if (!Number.isFinite(price) || !Number.isInteger(price) || price <= 0) {
    return fail("price must be a positive whole number of USD cents", 400);
  }
  if (!summary) return fail("describe the agreed scope — the summary is required", 400);
  if (!criteria) return fail("record what the buyer will check the delivery against — the acceptance criteria are required", 400);
  const deadline = str(input.deadline, 120) || null;

  const now = NOW();
  const tx: CommerceTransaction = {
    id: newCommerceId(),
    reference: newCommerceReference("transaction"),
    title,
    buyerWallet: buyer,
    providerWallet: provider,
    rail: input.rail,
    priceUsdCents: price,
    scope: { summary, acceptanceCriteria: criteria, deadline },
    stage: "agreed",
    funding: {
      state: input.rail === "internal_record" ? "not_applicable" : "pending",
      rail: input.rail,
      note: RAIL_SPECS[input.rail].fundingNote,
      confirmedAt: null,
    },
    delivery: null,
    acceptance: null,
    settlement: null,
    receiptId: null,
    source: input.source,
    componentTxIds: [],
    parentTxId: null,
    events: [],
    createdAt: now,
    updatedAt: now,
  };
  event(tx, "system", "created", "agreed", `Agreement recorded on the ${RAIL_SPECS[input.rail].label} rail for ${price}¢. Nothing authorized or paid yet.`);
  await saveTransaction(tx);
  return { ok: true, value: tx };
}

/* ------------------------------------------------------------------ */
/* Stage 2: authorized — the buyer's explicit approval of THESE terms  */
/* ------------------------------------------------------------------ */

export function authorizeTransaction(id: unknown, buyerWallet: string): Promise<CommerceResult<CommerceTransaction>> {
  const buyer = buyerWallet.toLowerCase();
  return mutate(id, buyer, "authorize", async (tx) => {
    if (tx.buyerWallet !== buyer) return "only the buyer can authorize this transaction";
    if (tx.stage !== "agreed") return `only an agreed transaction can be authorized (current stage: ${tx.stage})`;
    // Soft check for the credit rail: refuse early when the balance cannot
    // possibly cover the price — funding itself re-checks and records.
    if (tx.rail === "in_app_credit") {
      const balance = await creditBalanceOf(buyer);
      if (balance < tx.priceUsdCents) {
        return `insufficient in-app credit balance: ${balance}¢ available, ${tx.priceUsdCents}¢ required — top up from the faucet before authorizing`;
      }
    }
    tx.stage = "authorized";
    event(tx, buyer, "authorize", "authorized", `Buyer approved the exact terms: ${tx.priceUsdCents}¢ on the ${RAIL_SPECS[tx.rail].label} rail. ${RAIL_SPECS[tx.rail].fundingNote}`);
    return null;
  });
}

/* ------------------------------------------------------------------ */
/* Stage 3: funded — rail-specific, honestly different                 */
/* ------------------------------------------------------------------ */

export function fundTransaction(
  id: unknown,
  buyerWallet: string,
  opts: { acpJobKey?: unknown } = {},
): Promise<CommerceResult<CommerceTransaction>> {
  const buyer = buyerWallet.toLowerCase();
  return mutate(id, buyer, "fund", async (tx) => {
    if (tx.buyerWallet !== buyer) return "only the buyer can fund this transaction";
    if (tx.stage !== "authorized") return `funding follows authorization (current stage: ${tx.stage})`;
    if (tx.funding.state === "confirmed") return "this transaction is already funded";

    if (tx.rail === "internal_record") {
      return "this rail never moves money — it is a coordination record; start work instead of funding";
    }

    if (tx.rail === "in_app_credit") {
      const transfer = await transferCredits(buyer, tx.providerWallet, tx.priceUsdCents, `commerce ${tx.reference}: ${tx.title.slice(0, 80)}`);
      if (!transfer.ok) {
        tx.funding.state = "failed";
        tx.funding.note = `The transfer was refused, nothing moved: ${transfer.error}`;
        return `the credit transfer was refused, nothing moved: ${transfer.error}`;
      }
      tx.funding.state = "confirmed";
      tx.funding.confirmedAt = NOW();
      tx.funding.note = RAIL_SPECS.in_app_credit.fundingNote;
      tx.funding.buyerBalanceAfterUsdCents = transfer.buyerBalanceAfterUsdCents;
      tx.funding.providerBalanceAfterUsdCents = transfer.providerBalanceAfterUsdCents;
      tx.stage = "funded";
      event(tx, buyer, "fund", "funded", `Direct ledger transfer confirmed: buyer balance ${transfer.buyerBalanceAfterUsdCents}¢, provider balance ${transfer.providerBalanceAfterUsdCents}¢. Not escrow — the transfer is final at settlement reconciliation.`);
      return null;
    }

    // acp_escrow: verify the buyer's own on-chain job — never simulate funding.
    const key = str(opts.acpJobKey, 60);
    if (!/^\d+:\d+$/.test(key)) return "the ACP escrow rail needs the on-chain job key as chainId:jobId";
    const job = await getAcpJob(key);
    if (!job) return `no ACP job record found for ${key} — the provider must have observed the job first`;
    if (job.clientAddress && job.clientAddress.toLowerCase() !== buyer) {
      return "the ACP job belongs to a different wallet than this transaction's buyer";
    }
    const FUNDED_STATES = ["funded", "pre_flight", "awaiting_approval", "executing", "delivered", "completed"];
    if (!FUNDED_STATES.includes(job.status)) {
      return `the ACP job has not been funded yet (its status: ${job.status}) — fund it through the ACP journey with your own wallet signature first`;
    }
    if (job.priceUsdCents !== null && job.priceUsdCents !== tx.priceUsdCents) {
      return `the ACP job's escrow amount (${job.priceUsdCents}¢) does not match this transaction's price (${tx.priceUsdCents}¢)`;
    }
    tx.funding.state = "confirmed";
    tx.funding.confirmedAt = NOW();
    tx.funding.note = RAIL_SPECS.acp_escrow.fundingNote;
    tx.funding.acpJobKey = key;
    tx.funding.acpChainId = job.chainId;
    tx.funding.acpJobId = job.jobId;
    tx.stage = "funded";
    event(tx, buyer, "fund", "funded", `Escrow funding verified from ACP job ${key} (protocol state; NIGHTSHIFT custodies nothing).`);
    return null;
  });
}

/* ------------------------------------------------------------------ */
/* Stage 4: work in progress                                           */
/* ------------------------------------------------------------------ */

export function startWork(id: unknown, providerWallet: string): Promise<CommerceResult<CommerceTransaction>> {
  const provider = providerWallet.toLowerCase();
  return mutate(id, provider, "start", async (tx) => {
    if (tx.providerWallet !== provider) return "only the provider can start work";
    const needsFunding = tx.rail !== "internal_record";
    if (needsFunding && tx.stage !== "funded") {
      return needsFunding && tx.stage === "authorized"
        ? "the buyer must fund the transaction before work starts"
        : `work starts from the funded stage (current stage: ${tx.stage})`;
    }
    if (!needsFunding && tx.stage !== "authorized") {
      return `work starts from the authorized stage on this rail (current stage: ${tx.stage})`;
    }
    tx.stage = "in_progress";
    event(tx, provider, "start", "in_progress", "The provider started work.");
    return null;
  });
}

/* ------------------------------------------------------------------ */
/* Stage 5: delivered — the actual deliverable + evidence              */
/* ------------------------------------------------------------------ */

function cleanArtifactUrl(raw: string): { ok: true; url: string | null } | { ok: false; error: string } {
  if (!raw) return { ok: true, url: null };
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("unsupported protocol");
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: "the delivery artifact must be a valid http(s) URL" };
  }
}

export function submitTransactionDelivery(
  id: unknown,
  providerWallet: string,
  input: { note: unknown; artifactUrl?: unknown },
): Promise<CommerceResult<CommerceTransaction>> {
  const provider = providerWallet.toLowerCase();
  return mutate(id, provider, "deliver", async (tx) => {
    if (tx.providerWallet !== provider) return "only the provider can submit delivery";
    if (tx.stage !== "in_progress" && tx.stage !== "disputed") {
      return `delivery follows work in progress (current stage: ${tx.stage})`;
    }
    const note = str(input.note, 4000);
    if (!note) return "a delivery note describing the completed work is required";
    const url = cleanArtifactUrl(str(input.artifactUrl, 1000));
    if (!url.ok) return url.error;
    tx.delivery = { note, artifactUrl: url.url, submittedAt: NOW() };
    const resubmitted = tx.stage === "disputed";
    tx.stage = "delivered";
    event(tx, provider, "deliver", "delivered", resubmitted
      ? "Re-delivered after the dispute — the buyer reviews again."
      : "Delivery submitted with evidence; awaiting the buyer's review. A delivery note is not verified fulfillment until the buyer accepts.");
    return null;
  });
}

/* ------------------------------------------------------------------ */
/* Stage 6: buyer acceptance                                           */
/* ------------------------------------------------------------------ */

export function reviewTransactionDelivery(
  id: unknown,
  buyerWallet: string,
  decision: unknown,
  note?: unknown,
): Promise<CommerceResult<CommerceTransaction>> {
  const buyer = buyerWallet.toLowerCase();
  return mutate(id, buyer, "review", async (tx) => {
    if (tx.buyerWallet !== buyer) return "only the buyer can review the delivery";
    if (tx.stage !== "delivered") return `there is no delivery awaiting review (current stage: ${tx.stage})`;
    const d = str(decision, 20);
    if (d !== "accept" && d !== "reject") return "decision must be accept or reject";
    const noteText = str(note, 2000) || null;
    tx.acceptance = { decision: d === "accept" ? "accepted" : "disputed", note: noteText, at: NOW() };
    tx.stage = d === "accept" ? "accepted" : "disputed";
    event(tx, buyer, "review", tx.stage, d === "accept"
      ? `Buyer accepted the delivery against the agreed criteria${noteText ? ` — "${noteText.slice(0, 160)}"` : "."} This is an acceptance record, not a settlement.`
      : `Buyer disputed the delivery${noteText ? ` — "${noteText.slice(0, 160)}"` : "."} The provider may resubmit or refund.`);
    return null;
  });
}

/* ------------------------------------------------------------------ */
/* Stage 7: settlement + the durable receipt                           */
/* ------------------------------------------------------------------ */

/** sha256(prevHash + canonical payload) — the chain is the tamper-evidence. */
function receiptHash(prevHash: string | null, payload: Omit<CommerceReceipt, "hash" | "prevHash" | "createdAt">): string {
  const canonical = [
    prevHash ?? "genesis",
    payload.txId,
    payload.txReference,
    payload.buyerWallet,
    payload.providerWallet,
    payload.rail,
    String(payload.priceUsdCents),
    payload.settlementKind,
    payload.settlementNote,
    payload.realizedMarginUsdCents === null ? "null" : String(payload.realizedMarginUsdCents),
  ].join("|");
  return createHash("sha256").update(canonical).digest("hex");
}

async function writeReceipt(tx: CommerceTransaction, kind: SettlementKind, note: string, realizedMarginUsdCents: number | null): Promise<void> {
  const chain = await listReceipts();
  const prev = chain.length > 0 ? chain[chain.length - 1] : null;
  const payload = {
    txId: tx.id,
    txReference: tx.reference,
    title: tx.title,
    buyerWallet: tx.buyerWallet,
    providerWallet: tx.providerWallet,
    rail: tx.rail,
    priceUsdCents: tx.priceUsdCents,
    settlementKind: kind,
    settlementNote: note,
    realizedMarginUsdCents,
  };
  const receipt: CommerceReceipt = {
    ...payload,
    hash: receiptHash(prev?.hash ?? null, payload),
    prevHash: prev?.hash ?? null,
    createdAt: NOW(),
  };
  await saveReceipt(receipt);
  tx.receiptId = receipt.txId;
  tx.settlement = { kind, at: receipt.createdAt, note, ...(realizedMarginUsdCents !== null ? { realizedMarginUsdCents } : {}) };
}

/** A reseller package order may only settle when every component resolved. */
async function packageComponentsResolved(tx: CommerceTransaction): Promise<string | null> {
  if (tx.componentTxIds.length === 0) return null;
  let actualCost = 0;
  for (const componentId of tx.componentTxIds) {
    const component = await getTransaction(componentId);
    if (!component) return `component transaction ${componentId} is missing from the store`;
    if (component.stage === "settled") actualCost += component.priceUsdCents;
    else if (component.stage !== "cancelled") {
      return `component "${component.title}" (${component.reference}) is still ${component.stage} — settle or cancel every component before the package settles, so the margin reflects actual costs`;
    }
  }
  (tx as CommerceTransaction & { __actualCost?: number }).__actualCost = actualCost;
  return null;
}

export function settleTransaction(id: unknown, actorWallet: string): Promise<CommerceResult<CommerceTransaction>> {
  const actor = actorWallet.toLowerCase();
  return mutate(id, actor, "settle", async (tx) => {
    if (tx.buyerWallet !== actor && tx.providerWallet !== actor) {
      return "only the buyer or the provider can record settlement";
    }
    if (tx.settlement) return "this transaction is already settled — its receipt is final";
    if (tx.stage !== "accepted") {
      return `settlement follows buyer acceptance (current stage: ${tx.stage}) — accepting the delivery is not the settlement`;
    }

    // A package order cannot settle while its components are open — on ANY
    // rail — so the margin always reflects what actually resolved.
    const hasComponents = tx.componentTxIds.length > 0;
    const unresolved = hasComponents ? await packageComponentsResolved(tx) : null;
    if (unresolved) return unresolved;
    const actualCost = (tx as CommerceTransaction & { __actualCost?: number }).__actualCost ?? 0;
    const margin = hasComponents ? tx.priceUsdCents - actualCost : null;
    const marginSuffix = hasComponents
      ? ` Realized margin: ${margin}¢ (package price ${tx.priceUsdCents}¢ − actual settled component costs ${actualCost}¢).`
      : "";

    if (tx.rail === "acp_escrow") {
      const key = tx.funding.acpJobKey ?? "";
      const job = key ? await getAcpJob(key) : null;
      if (!job || !job.settlementSettled) {
        return `the ACP escrow has not settled on-chain yet${key ? ` (job ${key})` : ""} — settlement is recorded only when the protocol releases the funds`;
      }
      await writeReceipt(tx, "acp_escrow_settled", RAIL_SPECS.acp_escrow.settleNote + marginSuffix, margin);
      tx.stage = "settled";
      event(tx, actor, "settle", "settled", "Escrow release verified from the ACP protocol; receipt written and chained.");
      return null;
    }

    if (tx.rail === "in_app_credit") {
      if (tx.funding.state !== "confirmed") {
        return "the credit transfer was never confirmed — settlement records the reconciliation only after funding";
      }
      await writeReceipt(tx, "ledger_transfer_reconciled", RAIL_SPECS.in_app_credit.settleNote + marginSuffix, margin);
      tx.stage = "settled";
      event(tx, actor, "settle", "settled", "Direct transfer reconciled; receipt written and chained.");
      return null;
    }

    // internal_record — nothing ever moved; reconciliation is the record itself.
    if (hasComponents) {
      await writeReceipt(
        tx,
        "record_only",
        `${RAIL_SPECS.internal_record.settleNote}${marginSuffix} This is a record-only rail — the margin is an accounting figure, not moved funds.`,
        margin,
      );
      tx.stage = "settled";
      event(tx, actor, "settle", "settled", `Package order reconciled against ${tx.componentTxIds.length} component transaction(s); realized margin ${margin}¢ recorded.`);
      return null;
    }
    await writeReceipt(tx, "record_only", RAIL_SPECS.internal_record.settleNote, null);
    tx.stage = "settled";
    event(tx, actor, "settle", "settled", "Internal record reconciled; receipt written and chained. Nothing was charged at any point.");
    return null;
  });
}

/* ------------------------------------------------------------------ */
/* Cancellation and refund — honest exits                              */
/* ------------------------------------------------------------------ */

export function cancelTransaction(id: unknown, actorWallet: string, reason: unknown): Promise<CommerceResult<CommerceTransaction>> {
  const actor = actorWallet.toLowerCase();
  return mutate(id, actor, "cancel", async (tx) => {
    if (tx.buyerWallet !== actor && tx.providerWallet !== actor) {
      return "only the buyer or the provider can cancel this transaction";
    }
    if (tx.stage === "settled") return "a settled transaction cannot be cancelled — its receipt is final";
    if (tx.rail === "acp_escrow" && tx.funding.state === "confirmed") {
      return "the escrow is funded on-chain — the protocol owns those funds now; resolve through the ACP journey, not by cancelling here";
    }
    if (!CANCELLABLE.includes(tx.stage) && tx.rail !== "internal_record") {
      return tx.rail === "in_app_credit"
        ? "the credit transfer already moved — ask the provider to refund instead of cancelling"
        : `this transaction can no longer be cancelled from stage ${tx.stage}`;
    }
    const why = str(reason, 400) || "no reason recorded";
    tx.stage = "cancelled";
    event(tx, actor, "cancel", "cancelled", `Cancelled: ${why}. Nothing was charged${tx.rail === "internal_record" ? " at any point" : " yet"}.`);
    return null;
  });
}

/** Provider-initiated refund on the credit rail — the honest exit after funding. */
export function refundTransaction(id: unknown, providerWallet: string, reason: unknown): Promise<CommerceResult<CommerceTransaction>> {
  const provider = providerWallet.toLowerCase();
  return mutate(id, provider, "refund", async (tx) => {
    if (tx.providerWallet !== provider) return "only the provider can refund";
    if (tx.rail !== "in_app_credit") return "only the in-app credit rail refunds — the other rails never held funds here";
    if (!["in_progress", "delivered", "disputed"].includes(tx.stage)) {
      return `a refund applies once funds moved and before settlement (current stage: ${tx.stage})`;
    }
    if (tx.funding.state !== "confirmed") return "no confirmed transfer to refund";
    const back = await transferCredits(provider, tx.buyerWallet, tx.priceUsdCents, `commerce refund ${tx.reference}: ${str(reason, 80) || "refunded to buyer"}`);
    if (!back.ok) {
      return `the refund transfer failed, funds unchanged: ${back.error}`;
    }
    tx.funding.state = "failed";
    tx.funding.note = `Refunded to the buyer's ledger balance (now ${back.providerBalanceAfterUsdCents}¢ on the provider side of the reversal). ${str(reason, 200) || ""}`.trim();
    tx.stage = "cancelled";
    event(tx, provider, "refund", "cancelled", `Provider refunded ${tx.priceUsdCents}¢ to the buyer's balance. Reason: ${str(reason, 200) || "not given"}.`);
    return null;
  });
}

/* ------------------------------------------------------------------ */
/* Capability wiring — booking a Capacity service, ordering a package  */
/* ------------------------------------------------------------------ */

/**
 * Book a Capacity service: the price is loaded from the live listing — never
 * caller-supplied — and the booking can ride a workflow step (the step must
 * reference THIS service, and the caller must own the workflow).
 */
export async function bookCapacityService(input: {
  buyerWallet: string;
  serviceId: unknown;
  rail: CommerceRailId;
  acceptanceCriteria?: unknown;
  deadline?: unknown;
  workflowId?: unknown;
  stepId?: unknown;
}): Promise<CommerceResult<CommerceTransaction>> {
  const buyer = input.buyerWallet.toLowerCase();
  const service = await getService(str(input.serviceId, 80));
  if (!service || service.status !== "listed" || service.availability !== "available") {
    return fail("no such currently listed, available service", 404);
  }
  const linkWorkflow = input.workflowId !== undefined && input.workflowId !== null && str(input.workflowId) !== "";
  let stepId: string | null = null;
  if (linkWorkflow) {
    const wf = await getWorkflow(str(input.workflowId, 80));
    if (!wf || wf.ownerWallet !== buyer) return fail("no such workflow for this wallet", 404);
    const step = wf.steps.find((s) => s.id === str(input.stepId, 80));
    if (!step || step.serviceId !== service.id) {
      return fail("that workflow step does not reference this service", 400);
    }
    stepId = step.id;
  }
  const created = await createTransaction({
    title: linkWorkflow ? `${service.name} — booked for "${(await getWorkflow(str(input.workflowId, 80)))!.title.slice(0, 120)}"` : `${service.name} — booking`,
    buyerWallet: buyer,
    providerWallet: service.providerWallet,
    rail: input.rail,
    priceUsdCents: service.priceUsdCents,
    summary: service.summary.slice(0, 2000),
    acceptanceCriteria: str(input.acceptanceCriteria, 2000) || service.delivery || service.summary,
    deadline: input.deadline,
    source: { kind: "capacity", ref: service.id, label: service.reference },
  });
  if (!created.ok) return created;
  if (linkWorkflow && stepId) {
    const wf = await getWorkflow(str(input.workflowId, 80));
    const step = wf?.steps.find((s) => s.id === stepId);
    if (wf && step) {
      step.transactionId = created.value.id;
      await saveWorkflow(wf);
    }
  }
  return created;
}

/**
 * Order a listed reseller package: ONE buyer→reseller transaction at the
 * package price plus per-component procurement transactions (reseller→
 * component owners) priced from the CURRENT listings — a stale advertised
 * price never becomes a fake margin. Package settlement reconciles against
 * what actually settled.
 */
export async function orderResellerPackage(input: {
  buyerWallet: string;
  packageId: unknown;
  rail: CommerceRailId;
}): Promise<CommerceResult<CommerceTransaction>> {
  const buyer = input.buyerWallet.toLowerCase();
  const pkg = await getPackage(str(input.packageId, 80));
  if (!pkg || pkg.status !== "listed") return fail("no such listed package", 404);
  if (pkg.ownerWallet === buyer) return fail("you cannot order your own package", 400);

  const components: Array<{ ref: string | null; name: string; providerWallet: string; priceUsdCents: number; criteria: string }> = [];
  for (const [i, component] of pkg.components.entries()) {
    if (component.source !== "capacity" || !component.ref) {
      return fail(`component ${i + 1} has no verifiable Capacity source — the package cannot be ordered honestly`, 409);
    }
    const service = await getService(component.ref);
    if (!service || service.status !== "listed" || service.availability !== "available") {
      return fail(`component ${i + 1} ("${component.label}") is no longer a listed, available service`, 409);
    }
    components.push({
      ref: component.ref,
      name: service.name,
      providerWallet: service.providerWallet,
      priceUsdCents: service.priceUsdCents,
      criteria: (service.delivery || service.summary).slice(0, 2000),
    });
  }

  const order = await createTransaction({
    title: `${pkg.name} — package order`,
    buyerWallet: buyer,
    providerWallet: pkg.ownerWallet,
    rail: input.rail,
    priceUsdCents: pkg.packagePriceUsdCents,
    summary: pkg.summary.slice(0, 2000),
    acceptanceCriteria: "The consolidated delivery covers every component of the package as agreed.",
    source: { kind: "reseller_package", ref: pkg.id, label: pkg.reference },
  });
  if (!order.ok) return order;
  for (const entry of components) {
    const componentTx = await createTransaction({
      title: `${entry.name} — component procurement for ${order.value.reference}`,
      buyerWallet: pkg.ownerWallet,
      providerWallet: entry.providerWallet,
      rail: input.rail,
      priceUsdCents: entry.priceUsdCents,
      summary: entry.name,
      acceptanceCriteria: entry.criteria,
      source: { kind: "reseller_component", ref: entry.ref, label: pkg.reference },
    });
    if (componentTx.ok) {
      componentTx.value.parentTxId = order.value.id;
      await saveTransaction(componentTx.value);
      order.value.componentTxIds.push(componentTx.value.id);
    }
  }
  await saveTransaction(order.value);
  return order;
}

/* ------------------------------------------------------------------ */
/* Read models                                                         */
/* ------------------------------------------------------------------ */

/** The API/UI shape: the transaction plus the honest rail and stage labels. */
export function transactionView(tx: CommerceTransaction): CommerceTransaction & { railLabel: string; stageLabel: string; fundingNote: string; settleNote: string } {
  const spec = RAIL_SPECS[tx.rail];
  return {
    ...tx,
    railLabel: spec.label,
    stageLabel: STAGE_LABEL[tx.stage],
    fundingNote: spec.fundingNote,
    settleNote: spec.settleNote,
  };
}

export async function listTransactionViewsFor(wallet: string): Promise<ReturnType<typeof transactionView>[]> {
  const { listTransactionsFor } = await import("./store");
  return (await listTransactionsFor(wallet)).map(transactionView);
}
