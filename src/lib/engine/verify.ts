import { randomUUID } from "node:crypto";
import type { Evidence, TaskRecord, VerificationCriteria } from "./types";
import type { EngineDeps, ExecutionOutputs } from "./engine";
import { reconcileLedger } from "./ledger";
import { extractUsdCost } from "./planner";
import type { SignalRecord } from "@/lib/telegraph/client";

/**
 * Criteria-based verification. The task's VerificationCriteria are defined
 * BEFORE execution; this module checks them against the strongest REAL
 * evidence available and can evaluate to "failed" regardless of how much was
 * spent. A paid answer alone never completes a goal.
 *
 * Checks performed per configured criterion:
 *  1. primaryVerifiedAgainstNodeSignal — the node serves a record for the
 *     answer's signal hash and its recorded result structurally equals the
 *     answer we accepted.
 *  2. answerSane — intent-aware plausibility (for price data: a positive
 *     finite number; for general answers: non-empty shape).
 *  3. answerMaxAgeSeconds — the on-node record's creation time is within the
 *     defined freshness window (missing timestamp ⇒ cannot verify ⇒ fail).
 *  4. ownPaymentSettledOnChain — OUR purchase's settlement tx exists on the
 *     public Base Sepolia RPC with success status (read locally, not taken
 *     from any miner).
 *
 * The strongest verified failure evidence we saw live: a paid miner claimed a
 * settlement tx was "not found" while the local chain read showed status
 * success — verification must side with the checkable record.
 */

export class VerificationFailure extends Error {}

/** Structural equality: strict on values and array order, agnostic to key order. */
function canonicalEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((x, i) => canonicalEqual(x, b[i]));
  }
  const oa = a as Record<string, unknown>;
  const ob = b as Record<string, unknown>;
  const keysA = Object.keys(oa);
  const keysB = Object.keys(ob);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => k in ob && canonicalEqual(oa[k], ob[k]));
}

/** Places where the live signal record carries the answer the client received. */
function candidateResults(record: SignalRecord): unknown[] {
  const result = record.result as { execution?: { result?: unknown } } | undefined;
  const payload = record.payload as { response?: unknown } | undefined;
  return [result?.execution?.result, record.result, payload?.response].filter((x) => x !== undefined);
}

/**
 * Normalization applied before the tolerant comparison: numeric values may be
 * recorded server-side as strings ("77648.845") while the client holds numbers
 * (77648.845), and a field the node drops (verdict: null) may simply be absent.
 * Content identity is never loosened by this, only representation.
 */
function deepNormalize(x: unknown): unknown {
  if (typeof x === "string") {
    if (/^-?\d+(\.\d+)?$/.test(x)) {
      const n = Number(x);
      if (Number.isFinite(n)) return n;
    }
    return x;
  }
  if (x === null || typeof x !== "object") return x;
  if (Array.isArray(x)) return x.map(deepNormalize);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    out[k] = deepNormalize(v);
  }
  return out;
}

function canonicalEquivalent(a: unknown, b: unknown): boolean {
  try {
    return canonicalEqual(deepNormalize(a), deepNormalize(b));
  } catch {
    return false;
  }
}

/** Envelope keys the network layers around an answer before delivering it in
 * one place and not the other (drop the transport wrapper, the content is what
 * must match). Only stripped when it is the sole key holding an object. */
const ENVELOPE_KEYS = new Set(["data", "result", "response"]);

function unwrapEnvelope(x: unknown, depth = 0): unknown {
  if (depth >= 3 || x === null || typeof x !== "object" || Array.isArray(x)) return x;
  const entries = Object.entries(x as Record<string, unknown>);
  if (entries.length === 1 && ENVELOPE_KEYS.has(entries[0][0])) {
    return unwrapEnvelope(entries[0][1], depth + 1);
  }
  return x;
}

function shapesEquivalent(answerSide: unknown, candidateSide: unknown): boolean {
  return (
    canonicalEqual(answerSide, candidateSide) ||
    canonicalEquivalent(answerSide, candidateSide) ||
    canonicalEqual(unwrapEnvelope(answerSide), unwrapEnvelope(candidateSide)) ||
    canonicalEquivalent(unwrapEnvelope(answerSide), unwrapEnvelope(candidateSide))
  );
}

function flattenStrings(x: unknown, out: string[] = []): string[] {
  if (typeof x === "string") {
    out.push(x);
  } else if (Array.isArray(x)) {
    for (const item of x) flattenStrings(item, out);
  } else if (x !== null && typeof x === "object") {
    for (const v of Object.values(x as Record<string, unknown>)) flattenStrings(v, out);
  }
  return out;
}

/** Substantive text: long enough to be unique, not a bare URL. */
function substantiveStrings(x: unknown): string[] {
  return [...new Set(flattenStrings(x))].filter((s) => s.length >= 40 && !/^https?:\/\//i.test(s));
}

/** Every finite number the answer carries, in order of appearance. */
function collectNumbers(x: unknown, out: number[] = []): number[] {
  if (typeof x === "number") {
    if (Number.isFinite(x)) out.push(x);
  } else if (Array.isArray(x)) {
    for (const item of x) collectNumbers(item, out);
  } else if (x !== null && typeof x === "object") {
    for (const v of Object.values(x as Record<string, unknown>)) collectNumbers(v, out);
  }
  return out;
}

function scalarAnswerRecordedIn(record: SignalRecord, answer: string | number | boolean): boolean {
  const leaves = flattenLeaves([record.result, record.payload, record.signal]);
  return leaves.some((leaf) => canonicalEquivalent(leaf, answer));
}

function flattenLeaves(x: unknown, out: unknown[] = []): unknown[] {
  if (x === null || x === undefined) return out;
  if (Array.isArray(x)) {
    for (const item of x) flattenLeaves(item, out);
  } else if (typeof x === "object") {
    for (const v of Object.values(x as Record<string, unknown>)) flattenLeaves(v, out);
  } else {
    out.push(x);
  }
  return out;
}

/** Verbatim containment of one recorded string inside the other. */
function containedIn(haystacks: string[], needle: string): boolean {
  return haystacks.some((h) => h === needle || h.includes(needle));
}

/**
 * Does the record materially contain the answer's text? The ask response is
 * the node's intent-shaped normalization of the miner's raw output, while the
 * signal record keeps that raw output (for example {abstained, answer,
 * claims[], evidence}), so an exact structural match is impossible even for a
 * perfectly recorded answer. Structural equality is checked first (layer 1);
 * if no candidate equals the answer, the answer is still credited as verified
 * ONLY when every substantive string it carries appears verbatim in the
 * recorded output material (long, non-URL strings), corroborated by at least
 * one further distinctive string of the answer (or when the answer is short
 * enough that structural checks apply). Refuses otherwise.
 */
export function signalRecordMatchesAnswer(record: SignalRecord | null, answer: unknown): boolean {
  if (!record) return false;
  const candidates = candidateResults(record);
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) continue;
    if (shapesEquivalent(answer, candidate)) {
      return true;
    }
  }

  if (typeof answer === "string" || typeof answer === "number" || typeof answer === "boolean") {
    return scalarAnswerRecordedIn(record, answer);
  }

  if (answer === null || typeof answer !== "object") return false;

  const answerStrings = flattenStrings(answer);
  const sigs = substantiveStrings(answer);
  if (sigs.length === 0) {
    // No long text to anchor on: numeric-facts answers (e.g. CRYPTO_PRICE_USD,
    // where the record holds {data:{amount,"base",currency}} and the ask body
    // reads result into the intent shape — a numeric-ONLY object such as
    // {price_usd: 77957.445} with no asset string at all). Verify only when
    // EVERY number and EVERY non-URL string the answer carries is recorded
    // verbatim: a tampered price is a number the record never held, so it
    // refuses. An answer with neither numbers nor strings has nothing that
    // distinguishes it from noise; refuse rather than wave it through.
    const numbers = collectNumbers(answer);
    if (numbers.length === 0) return false;
    const leaves = flattenLeaves([record.result, record.payload]);
    if (!numbers.every((n) => leaves.some((leaf) => canonicalEquivalent(leaf, n)))) return false;
    const answerTokens = answerStrings.filter((s) => !/^https?:\/\//i.test(s));
    const recordStrings = flattenStrings([record.result, record.payload]);
    return answerTokens.every((s) => containedIn(recordStrings, s)) || answerTokens.length === 0;
  }
  const recordTextSections = flattenStrings([record.result, record.payload]);
  const sigsPresent = sigs.every((s) => containedIn(recordTextSections, s));
  if (!sigsPresent) return false;
  const sigSet = new Set(sigs);
  const others = answerStrings.filter((s) => s.length >= 8 && !sigSet.has(s));
  return others.length === 0 || others.some((s) => containedIn(recordTextSections, s));
}

function fail(msg: string): never {
  throw new VerificationFailure(msg);
}

export async function verifyTask(
  task: TaskRecord,
  outputs: ExecutionOutputs,
  deps: EngineDeps,
): Promise<void> {
  const criteria = task.criteria;
  const c = deps.now;
  const evidence: Evidence[] = [];

  // Defense in depth: an execution goal (swap, deployment, transfer...) can
  // only complete with third-party proof of the action itself. A purchased
  // answer, a payment receipt for AI inference, or a self-reported confidence
  // score can never satisfy this, so verification refuses outright.
  if (criteria.requiresExecutionEvidence) {
    fail(
      "the goal requires evidence of an actual external action (a transaction receipt plus an independent outcome verification) that no current integration can produce, so the task cannot be verified as complete", 
    );
  }

  // ------------------------------------------------------------------
  // FREE plan verification: real public reads are the only accepted source.
  // A paid answer can never substitute, and a missing free read cannot be
  // replaced by anything the network says.
  // ------------------------------------------------------------------
  if (criteria.primarySource === "free") {
    return verifyFreeResearch(task, outputs, criteria, deps);
  }

  if (!outputs.primary?.signalHash) {
    fail("no verifiable evidence: execution produced no Telegraph signal hash");
  }
  const signalEvidence: Evidence = {
    kind: "telegraph_signal",
    signalHash: outputs.primary!.signalHash!,
    minerId: outputs.primary!.minerId,
  };

  // 1 + 3: answer must match the node's record, and be fresh.
  const record = await deps.telegraph.lookupSignal(signalEvidence.signalHash);
  if (criteria.primaryVerifiedAgainstNodeSignal) {
    if (!record || (record.result === undefined && record.payload === undefined && record.signal_hash === undefined)) {
      fail(`the node returned no record for signal ${signalEvidence.signalHash}`);
    }
    if (!signalRecordMatchesAnswer(record, outputs.primary!.answer)) {
      fail("the answer recorded on the node does not match the answer returned to us, refusing to verify");
    }
  }

  if (criteria.answerMaxAgeSeconds > 0) {
    const createdAt = (record.signal as { created_at?: string } | undefined)?.created_at;
    if (!createdAt) {
      fail("the node's signal record carries no creation timestamp, so answer freshness cannot be proven");
    }
    const answerMs = Date.parse(createdAt);
    if (!Number.isFinite(answerMs)) fail(`the node's timestamp is not a readable date: ${createdAt}`);
    const ageSeconds = (c() - answerMs) / 1000;
    if (ageSeconds < -30) fail("the node's signal record claims a creation time in the future");
    if (ageSeconds > criteria.answerMaxAgeSeconds) {
      fail(
        `the answer is ${Math.round(ageSeconds)}s old; the task requires evidence fresher than ${criteria.answerMaxAgeSeconds}s`,
      );
    }
  }

  // 2: intent-aware plausibility. The engine auto-routes intents; for numeric
  // price data require a positive finite amount, otherwise require a non-empty
  // answer shape. Verified against the REAL answer, never an expectation.
  const answer = outputs.primary!.answer as { data?: { amount?: unknown } };
  const numeric = answer?.data?.amount;
  if (answer && numeric !== undefined) {
    const n = Number(numeric);
    if (!Number.isFinite(n) || n <= 0) {
      fail(`the purchased answer is not plausible: amount ${JSON.stringify(numeric)} is not a positive finite number`);
    }
    if (criteria.answerSane && n > 10_000_000) {
      fail(`the purchased answer failed the sanity ceiling: amount ${n} exceeds the plausible numeric bound`);
    }
  } else if (!answer || Object.keys(answer).length === 0) {
    fail("the purchased answer is empty; there is nothing verifiable to act on");
  }

  // GOAL-SPECIFIC criteria: a lookup only completes the goal that asked for it.
  if (criteria.expectedAsset && answer) {
    const assetMention = findLooseString(answer, criteria.expectedAsset);
    if (!assetMention) {
      // The ask body reads miner output into the intent shape, which can be a
      // numeric-only object ({price_usd: 77957.665}) with no asset field at
      // all. Asset identity is then proven against the record served for the
      // SAME signal — already verified above to match the delivered answer —
      // but ONLY from the purchased response content (a request string that
      // merely quotes the asset is not evidence). Neither the answer nor the
      // recorded response naming the asset means the goal cannot be
      // attributed to the request; refuse fail-closed.
      const recordedResponses: unknown[] = [
        (record.result as { execution?: { result?: unknown } } | undefined)?.execution?.result,
        (record.payload as { response?: unknown } | undefined)?.response,
      ].filter((part) => part !== undefined && part !== null);
      const assetInRecordedResponse =
        criteria.primaryVerifiedAgainstNodeSignal &&
        recordedResponses.some((part) => findLooseString(part, criteria.expectedAsset!));
      if (!assetInRecordedResponse) {
        fail(
          `the purchased answer is not about the requested asset: the goal named ${criteria.expectedAsset}, but neither the answer nor the node's recorded response for this signal carries a matching symbol/asset field. A successful purchase would not complete this goal`,
        );
      }
    }
  }
  if (criteria.expectedChain && answer) {
    const chainMention = findLooseString(answer, criteria.expectedChain!);
    if (!chainMention) {
      fail(
        `the purchased answer is not about the requested chain: the goal named ${criteria.expectedChain}, but the answer carries no matching chain field`,
      );
    }
  }

  evidence.push(signalEvidence);
  if (outputs.crossCheck) {
    evidence.push(outputs.crossCheck.evidence);
    if (outputs.crossCheck.evidence.kind === "chain_gas_crosscheck" && !outputs.crossCheck.evidence.agreed) {
      fail(
        `the purchased gas telemetry disagrees with our own chain read: ${outputs.crossCheck.evidence.answerGasGwei} gwei vs ${outputs.crossCheck.evidence.chainGasGwei} gwei (beyond ${(outputs.crossCheck.evidence.toleranceRatio * 100).toFixed(0)}% tolerance)`,
      );
    }
    // The goal's own threshold (e.g. "transfers under $0.05") is verified ONLY
    // from the purchased answer's own cost estimate — never assumed.
    if (criteria.maxFeeUsdFor21000Gas != null && answer) {
      const usdCost = extractUsdCost(answer);
      if (usdCost == null) {
        fail(
          `the goal requires a transfer fee under $${criteria.maxFeeUsdFor21000Gas}, but the purchased answer reports no USD cost estimate to check against`,
        );
      }
      if (usdCost > criteria.maxFeeUsdFor21000Gas) {
        fail(
          `the purchased telemetry reports a 21000-gas transfer costing $${usdCost}, which does not meet the goal's requirement of under $${criteria.maxFeeUsdFor21000Gas}. The goal is NOT achieved (nothing was fabricated to fit it)`,
        );
      }
    }
  }
  if (outputs.primary!.receipt) {
    evidence.push({
      kind: "telegraph_receipt",
      receiptHash: outputs.primary!.receipt!.receipt_hash,
      txHash: outputs.primary!.receipt!.tx_hash,
      amountUsdCents: Math.round((outputs.primary!.costUsd ?? 0) * 100),
    });
  }

  // 4: our own payment must be mined on-chain with success status. Refuses to
  // accept a miner's CLAIM about settlement (we saw such a claim be wrong).
  if (criteria.ownPaymentSettledOnChain) {
    const settlement = outputs.settlement;
    if (!settlement) {
      fail("the settlement step never produced a chain read, so on-chain payment confirmation is unproven");
    }
    if (settlement.status !== "success" || !settlement.blockNumber) {
      fail(
        `the payment settlement is not confirmed on-chain: tx ${settlement.txHash.slice(0, 18)}… status "${settlement.status}"${settlement.blockNumber ? ` at block ${settlement.blockNumber}` : ""}`,
      );
    }
    evidence.push({
      kind: "on_chain_settlement",
      txHash: settlement.txHash,
      status: settlement.status,
      blockNumber: settlement.blockNumber!,
      rpcUrl: settlement.rpcUrl,
    });
  }

  // LEDGER RECONCILIATION: receipts, txs, signal hashes and sums must tie out.
  if (criteria.reconcileLedgerEntries) {
    const rec = reconcileLedger(task);
    if (!rec.consistent) {
      fail(`the purchase ledger does not reconcile: ${rec.problems.join("; ")}`);
    }
    if (rec.uncertainPricedAttempts > 0) {
      // Flagged, not failed: the network may have collected for routing-failed
      // attempts that never delivered an answer. Client data cannot disprove it.
      task.events.push({
        id: randomUUID(),
        ts: c(),
        type: "criteria_check_passed",
        message: `Ledger reconciles; ${rec.uncertainPricedAttempts} priced attempt(s) delivered no answer, any settlement for those is unknowable from the client`,
      });
    }
  }

  const baseSummary = summarizeAnswer(outputs.primary!);
  const summary =
    criteria.goalIntent === "preparation"
      ? `Preparation material only. NIGHTSHIFT did not execute the underlying action; external execution remains unverified.\n\n${baseSummary}`
      : baseSummary;
  task.result = {
    summary,
    evidence,
    completedAt: c(),
  };
}

/**
 * Verification for free-research plans. Every accepted number must trace to a
 * real read this task actually performed (chain RPC or a public source), with
 * the exact evidence this plan demanded. Nothing is renamed, inferred or
 * substituted: a failed read fails the task.
 */
function verifyFreeResearch(
  task: TaskRecord,
  outputs: ExecutionOutputs,
  criteria: VerificationCriteria,
  deps: EngineDeps,
): void {
  const evidence: Evidence[] = [];

  const read = outputs.freeRead;
  if (criteria.freeChainRead) {
    if (!read) {
      fail(`the plan requires a real chain read of ${criteria.freeChainRead}, but none was recorded`);
    }
    if (read!.chain !== criteria.freeChainRead) {
      fail(`the chain read returned ${read!.chain}, but the goal asked about ${criteria.freeChainRead}; the plan's evidence does not cover the goal`);
    }
    if (!(Number.isFinite(read!.gasPriceGwei) && read!.gasPriceGwei > 0) || !(Number.isFinite(read!.gasPriceWei) && read!.gasPriceWei > 0)) {
      fail(`the chain read is not a plausible gas reading: ${JSON.stringify(read)}`);
    }
    evidence.push({
      kind: "chain_read",
      chain: read!.chain,
      gasPriceWei: read!.gasPriceWei,
      gasPriceGwei: read!.gasPriceGwei,
      rpcUrl: read!.rpcUrl,
    });
  }

  const lookup = outputs.freeLookup;
  if (criteria.freeAssetLookup) {
    if (!lookup) {
      fail(`the plan requires a real public-source price lookup for ${criteria.freeAssetLookup}, but none was recorded`);
    }
    if (!(Number.isFinite(lookup!.priceUsd) && lookup!.priceUsd > 0)) {
      fail(`the public-source price lookup returned no plausible USD price: ${JSON.stringify(lookup!)}`);
    }
    evidence.push({ kind: "public_source_lookup", url: lookup!.url, asset: lookup!.asset, priceUsd: lookup!.priceUsd, fetchedAt: lookup!.fetchedAt });
    // Plan-aware freshness: free price plans record the fetch time, so a stale
    // read fails verification instead of silently completing an outdated answer.
    if ((criteria.answerMaxAgeSeconds ?? 0) > 0) {
      const fetchedMs = Date.parse(lookup!.fetchedAt);
      if (!Number.isFinite(fetchedMs)) {
        fail(`the recorded public-source lookup carries an unreadable fetch timestamp (${lookup!.fetchedAt}); answer freshness cannot be verified`);
      }
      const ageSeconds = (deps.now() - fetchedMs) / 1000;
      if (ageSeconds < -30) fail("the recorded public-source read claims a fetch time in the future; the evidence cannot be trusted");
      if (ageSeconds > (criteria.answerMaxAgeSeconds ?? 0)) {
        fail(
          `the recorded public-source read is ${Math.round(ageSeconds)}s old; the plan requires evidence fresher than ${criteria.answerMaxAgeSeconds}s. Re-run the goal to refresh the read`,
        );
      }
    }
  }

  const minerAsks = outputs.minerAsks;
  if (criteria.freeMinerAsk) {
    if (!minerAsks || minerAsks.length === 0) {
      fail("the plan requires real miner-endpoint asks (the req 4.6 follow-up loop), but none were recorded");
    }
    for (const ask of minerAsks!) {
      evidence.push({
        kind: "free_miner_ask",
        dimension: ask.dimension,
        minerSlug: ask.minerSlug,
        intent: ask.intent,
        endpoint: ask.endpoint,
        httpStatus: ask.httpStatus,
        available: ask.available,
        verdict: ask.verdict,
        answer: ask.answer,
        fetchedAt: ask.fetchedAt,
      });
    }
    // Verification passes on the EVIDENCE of the asks, never on every ask
    // having succeeded: an honest refusal recorded verbatim IS the outcome
    // the follow-up loop exists to collect.
    const answered = minerAsks!.filter((a) => a.available).length;
    task.events.push({
      id: randomUUID(),
      ts: deps.now(),
      type: "criteria_check_passed",
      message: `Miner asks verified as evidence: ${answered}/${minerAsks!.length} endpoint(s) answered available; ${minerAsks!.length - answered} honest refusal(s)/failure(s) recorded verbatim`,
    });
  }

  if (
    !criteria.freeChainRead &&
    !criteria.freeAssetLookup &&
    !criteria.freeMinerAsk &&
    !outputs.freeRead &&
    !outputs.freeLookup &&
    !outputs.minerAsks
  ) {
    fail("the free plan produced no evidence at all: nothing was read publicly, so there is nothing to verify");
  }

  // The goal's own USD threshold ("21000-gas transfer under $0.50") is computed
  // ONLY from the real free reads: gas price (wei) × 21000 gas × native USD.
  let feeUsd: number | null = null;
  if (criteria.maxFeeUsdFor21000Gas != null) {
    if (!read) fail("the goal's fee threshold cannot be checked without the chain read, which did not happen");
    if (!lookup) {
      fail(
        `the goal requires a transfer fee under $${criteria.maxFeeUsdFor21000Gas}, but no USD price for the chain's native token was read publicly, so the fee cannot be computed from real data`,
      );
    }
    feeUsd = (read!.gasPriceGwei * 1e-9) * 21_000 * lookup!.priceUsd;
    task.events.push({
      id: randomUUID(),
      ts: deps.now(),
      type: "criteria_check_passed",
      message: `Fee computed from free reads only: ${read!.gasPriceGwei.toFixed(6)} gwei × 21000 × $${lookup!.priceUsd} = $${feeUsd.toFixed(4)} per 21000-gas transfer (requirement: under $${criteria.maxFeeUsdFor21000Gas})`,
    });
    if (feeUsd > criteria.maxFeeUsdFor21000Gas) {
      fail(
        `the goal requires a 21000-gas transfer under $${criteria.maxFeeUsdFor21000Gas}, but the real free reads compute $${feeUsd.toFixed(4)}. The goal is NOT achieved (the reads were not bent to fit the threshold)`,
      );
    }
  }
  task.result = { summary: summarizeFreeResearch(read, lookup, feeUsd, outputs.minerAsks), evidence, completedAt: deps.now() };
}

function summarizeFreeResearch(
  read: ExecutionOutputs["freeRead"],
  lookup: ExecutionOutputs["freeLookup"],
  feeUsd: number | null,
  asks?: ExecutionOutputs["minerAsks"],
): string {
  const lines: string[] = [];
  if (read) {
    lines.push(`${read.chain} gas price: ${read.gasPriceGwei.toFixed(6)} gwei (${read.gasPriceWei} wei), read live from the public RPC ${read.rpcUrl}. Cost: $0.00.`);
  }
  if (lookup) {
    lines.push(`${lookup.asset} USD price: $${lookup.priceUsd}, read from the public key-less source ${lookup.url} at ${lookup.fetchedAt}. Cost: $0.00.`);
  }
  if (feeUsd != null) {
    lines.push(`Computed from free reads only: a 21000-gas transfer costs about $${feeUsd.toFixed(4)}.`);
  }
  if (asks?.length) {
    const answered = asks.filter((a) => a.available).length;
    lines.push(
      `Follow-up miner asks (req 4.6 loop): ${answered}/${asks.length} of the fleet's keyless specialists answered; every refusal and failure is recorded verbatim. Cost: $0.00.`,
    );
    for (const a of asks) {
      lines.push(
        `- ${a.minerSlug}${a.intent ? ` (${a.intent})` : ""}: ${a.available ? `available, verdict "${a.verdict ?? "n/a"}"` : `refused/failed${a.httpStatus ? ` (HTTP ${a.httpStatus})` : ""}`}${a.answer ? ` — ${a.answer}` : ""}`,
      );
    }
  }
  return lines.join("\n") || "No free evidence was recorded.";
}

function summarizeAnswer(answer: TelegraphAnswerShape): string {
  const answerText = JSON.stringify(answer.answer, null, 2);
  const minerLine = [answer.minerName, `miner ${answer.minerId}`].filter(Boolean).join(" / ");
  return `${minerLine}\n\n${answerText.length > 4000 ? answerText.slice(0, 4000) + "…(truncated)" : answerText}`;
}

type TelegraphAnswerShape = { answer: Record<string, unknown>; minerId: string; minerName?: string };

/**
 * Loose key-or-value containment: the answer must actually mention the asset /
 * chain the goal requested (e.g. a symbol field "BTCUSDT" mentions "BTC"),
 * not merely be a successful purchase.
 */
function findLooseString(obj: unknown, needle: string): object | null {
  const lower = needle.toLowerCase();
  let matched: object | null = null;
  const visit = (node: unknown) => {
    if (node === null || typeof node !== "object") {
      if (typeof node === "string" && node.toLowerCase().includes(lower)) matched = { found: true } as object;
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key.toLowerCase().includes(lower) && (typeof value === "number" || typeof value === "string")) {
        matched = { found: true } as object;
      }
      visit(value);
    }
  };
  visit(obj);
  return matched;
}
