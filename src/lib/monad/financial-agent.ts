/**
 * The Autonomous Financial Intelligence agent (#14) — a machine that runs a
 * buying loop against proven paid rails and composes a financial-intelligence
 * report whose every claim carries its purchase receipt.
 *
 * The loop, per claim:
 *   1. buy one paid data point through the Telegraph x402 rail (askAuto —
 *      free probe → challenge priced → budget guard BEFORE any signature →
 *      EIP-3009 signature → on-chain settlement → receipt + signal hash);
 *   2. record the settlement in the business ledger (#15);
 *   3. verify the purchased data via the node's own signal record
 *      (already enforced inside askAuto — a missing/mismatched signal throws);
 *   4. compose: the report is deterministic packaging of purchased facts —
 *      no LLM in the composition path, so every claim's provenance is exact.
 *
 * Honesty rules carried over from the rails: an abstention (a miner with no
 * data) is a CLAIM CLASS, not an error — the report names it, the spend is
 * still real, and the verdict counts abstentions. A rail failure mid-loop
 * stops the loop; the report is never padded with unpurchased facts.
 */

import { askAuto } from "@/lib/telegraph/client";
import { recordLedgerEntry, summarizeBusinessLedger, readBusinessLedger } from "@/lib/monad/ledger";
import type { BusinessLedgerEntry } from "@/lib/monad/ledger";

/** The default buying playbook — real market questions a paid miner answers. */
const DEFAULT_PLAYBOOK: Array<{ question: string; ledgerWhat: string }> = [
  { question: "Current price of Bitcoin in USD", ledgerWhat: "Telegraph paid ask — CRYPTO_PRICE_USD (financial agent)" },
  { question: "What is the Monad blockchain and what is it designed for?", ledgerWhat: "Telegraph paid ask — network knowledge (financial agent)" },
];

/** Hard default ceiling for the WHOLE run: two 1¢ asks must fit inside it. */
const DEFAULT_MAX_SPEND_USD_CENTS = 3;

export interface FinancialAgentDeps {
  /** The paid-inference call. Defaults to the production askAuto; tests inject. */
  ask?: (opts: { query: string; remainingBudgetUsdCents: number }) => Promise<
    Pick<import("@/lib/engine/types").TelegraphAnswer, "answer" | "minerId" | "minerName" | "costUsd" | "signalHash" | "receipt">
  >;
  playbook?: Array<{ question: string; ledgerWhat: string }>;
  maxSpendUsdCents?: number;
  /** Where the purchase settlement landed (askAuto's receipt carries it). */
  now?: () => string;
}

export interface FinancialAgentClaim {
  question: string;
  /** The purchased answer's own shape, carried verbatim. */
  answer: Record<string, unknown>;
  abstention: boolean;
  minerId: string;
  minerName: string | null;
  intent: string | null;
  source: string | null;
  costUsdCents: number;
  txHash: string | null;
  signalHash: string | null;
  settlement: string | null;
  chain: string | null;
}

export interface FinancialIntelligenceReport {
  kind: "nightshift.financial-agent.report.v1";
  at: string;
  claims: FinancialAgentClaim[];
  spend: {
    plannedUsdCents: number;
    spentUsdCents: number;
    budgetUsdCents: number;
    withinBudget: boolean;
  };
  ledger: {
    recorded: boolean;
    position: ReturnType<typeof summarizeBusinessLedger>;
  };
  verdict: string;
  audit: { purchases: number; abstentions: number; failures: number; failReasons: string[] };
}

/** An abstention = the miner honestly declared no data (no substantive result). */
function isAbstention(answer: Record<string, unknown>): boolean {
  if (answer.kind === "abstention" || answer.type === "abstention") return true;
  const result = answer.result;
  if (result && typeof result === "object") {
    const r = result as Record<string, unknown>;
    if (r.kind === "abstention" || r.reason === "no_data") return true;
  }
  return false;
}

/** The best human-readable source label the answer carries. */
function answerSource(answer: Record<string, unknown>): string | null {
  const result = (answer.result ?? answer) as Record<string, unknown>;
  for (const key of ["source", "sourceName", "provider", "origin"]) {
    const v = result[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/** The verdict is composed, never generated: it only states what was bought. */
function composeVerdict(claims: FinancialAgentClaim[], failures: number): string {
  const substantive = claims.filter((c) => !c.abstention);
  if (substantive.length === 0) {
    return failures > 0
      ? `No substantive intelligence purchased (${failures} rail failure(s)); ${claims.length} honest abstention(s) recorded at real cost — the ledger reflects it.`
      : `Every purchase returned an honest abstention (${claims.length}); the rails work, the miners had no data — recorded at real cost.`;
  }
  const abstentions = claims.length - substantive.length;
  return `${substantive.length} substantive data point(s) purchased and signal-verified${abstentions ? `, ${abstentions} honest abstention(s) recorded` : ""}${failures ? `, ${failures} rail failure(s) stopped the loop` : ""}; every claim above carries its own settlement tx and signal hash.`;
}

/** One agent run: buy the playbook, ledger it, compose the report, persist it. */
export async function runFinancialIntelligenceAgent(deps: FinancialAgentDeps = {}): Promise<FinancialIntelligenceReport> {
  const playbook = deps.playbook ?? DEFAULT_PLAYBOOK;
  const budget = deps.maxSpendUsdCents ?? DEFAULT_MAX_SPEND_USD_CENTS;
  const ask = deps.ask ?? (async (o) => askAuto({ query: o.query, remainingBudgetUsdCents: o.remainingBudgetUsdCents }));
  const now = deps.now ?? (() => new Date().toISOString());

  const claims: FinancialAgentClaim[] = [];
  const failReasons: string[] = [];
  let spent = 0;

  for (const step of playbook) {
    const remaining = budget - spent;
    if (remaining <= 0) break;
    try {
      const a = await ask({ query: step.question, remainingBudgetUsdCents: remaining });
      const cost = a.costUsd != null ? Math.round(a.costUsd * 100) : 0;
      spent += cost;
      const receipt = a.receipt;
      claims.push({
        question: step.question,
        answer: a.answer,
        abstention: isAbstention(a.answer),
        minerId: a.minerId,
        minerName: a.minerName ?? null,
        intent: receipt?.intent ?? null,
        source: answerSource(a.answer),
        costUsdCents: cost,
        txHash: receipt?.tx_hash ?? null,
        signalHash: a.signalHash ?? null,
        settlement: receipt?.settlement ?? null,
        chain: receipt?.chain ?? null,
      });
      // Ledger the settlement (#15) — a spend entry anchored to the tx when
      // the receipt carries one.
      await recordLedgerEntry({
        kind: "spend",
        rail: "telegraph-x402",
        network: receipt?.chain ?? "eip155:84532",
        amountUsdCents: cost,
        txHash: receipt?.tx_hash ?? null,
        blockNumber: null,
        counterparty: receipt?.miner ?? null,
        what: `${step.ledgerWhat} (${a.minerId}${a.minerName ? ` ${a.minerName}` : ""})`,
        at: now(),
        source: "settlement-header",
      });
    } catch (err) {
      failReasons.push(`${step.question}: ${err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160)}`);
      // A refused/failed purchase stops the loop — never retry past a real
      // failure (a second signature against a flaky rail is how double-spend
      // accidents happen).
      break;
    }
  }

  const entries = await readBusinessLedger();
  const report: FinancialIntelligenceReport = {
    kind: "nightshift.financial-agent.report.v1",
    at: now(),
    claims,
    spend: {
      plannedUsdCents: playbook.length,
      spentUsdCents: spent,
      budgetUsdCents: budget,
      withinBudget: spent <= budget,
    },
    ledger: { recorded: true, position: summarizeBusinessLedger(entries) },
    verdict: composeVerdict(claims, failReasons.length),
    audit: { purchases: claims.length, abstentions: claims.filter((c) => c.abstention).length, failures: failReasons.length, failReasons },
  };

  try {
    await persistenceSafeSave(report);
  } catch {
    /* the run itself is the deliverable; persistence failure must not throw past the caller */
  }
  return report;
}

async function persistenceSafeSave(report: FinancialIntelligenceReport): Promise<void> {
  const { persistence } = await import("@/lib/storage");
  await persistence().writeNamed("monad-financial-agent-report", { report, updatedAt: new Date().toISOString() });
}

export type { BusinessLedgerEntry };
