/**
 * The Autonomous Financial Intelligence agent (#14).
 *
 * Pins, offline (deps injected — the agent's own logic is what's under test,
 * the rails are proven live elsewhere): the budget guard stops the buying
 * loop BEFORE an over-budget purchase, claims compose verbatim with their
 * receipts, abstentions are a claim class and not an error, a rail failure
 * stops the loop, and every purchase lands in the business ledger (#15).
 */

import { afterEach, describe, expect, it } from "vitest";

import { runFinancialIntelligenceAgent, type FinancialAgentDeps } from "@/lib/monad/financial-agent";
import { readBusinessLedger } from "@/lib/monad/ledger";
import type { TelegraphAnswer, TelegraphReceipt } from "@/lib/engine/types";

type FakeAnswer = Pick<TelegraphAnswer, "answer" | "minerId" | "minerName" | "costUsd" | "signalHash" | "receipt">;

function receipt(patch: Partial<TelegraphReceipt> = {}): TelegraphReceipt {
  return {
    receipt_hash: "0xreceipt",
    rail: "x402",
    payer: "0xpayer",
    miner: "0xminer",
    intent: "CRYPTO_PRICE_USD",
    amount_uusdc: "10000",
    epoch_id: 1,
    settlement: "onchain",
    chain: "eip155:84532",
    timestamp: 1_700_000_000,
    ...patch,
  };
}

function substantiveAnswer(): FakeAnswer {
  return {
    answer: { result: { source: "cex_bitstamp", kind: "price", usd: 59253.93 } },
    minerId: "32005",
    minerName: "Bitstamp Spot Price",
    costUsd: 0.01,
    signalHash: "0xsignal",
    receipt: receipt({ tx_hash: "0xspend" }),
  };
}

afterEach(async () => {
  // The agent writes ledger entries into the shared store; tests use
  // tx-hash uniqueness to avoid interference, nothing to reset globally.
});

describe("the financial agent's buying loop", () => {
  it("buys the playbook, composes claims with their receipts, and ledgers every spend", async () => {
    const asked: string[] = [];
    const report = await runFinancialIntelligenceAgent({
      playbook: [
        { question: "Current price of Bitcoin in USD", ledgerWhat: "agent ask 1" },
        { question: "What is the Monad blockchain?", ledgerWhat: "agent ask 2" },
      ],
      ask: async (o) => {
        asked.push(o.query);
        if (o.remainingBudgetUsdCents < 1) throw new Error("budget guard did not leave room for this ask");
        const a = substantiveAnswer();
        return { ...a, receipt: receipt({ tx_hash: `0x${"c".repeat(63)}${asked.length}`, intent: "CRYPTO_PRICE_USD" }) };
      },
      now: () => "2026-11-30T13:00:00.000Z",
    });

    expect(asked).toHaveLength(2);
    expect(report.claims).toHaveLength(2);
    expect(report.claims[0].source).toBe("cex_bitstamp");
    expect(report.claims[0].txHash).toBeTruthy();
    expect(report.claims[0].abstention).toBe(false);
    expect(report.spend).toEqual({ plannedUsdCents: 2, spentUsdCents: 2, budgetUsdCents: 3, withinBudget: true });
    expect(report.audit.purchases).toBe(2);
    expect(report.audit.failures).toBe(0);
    expect(report.verdict).toContain("2 substantive");
    expect(report.kind).toBe("nightshift.financial-agent.report.v1");

    // Every purchase is in the ledger, anchored to its own tx.
    const entries = await readBusinessLedger();
    const agentEntries = entries.filter((e) => e.what.includes("agent ask"));
    expect(agentEntries.length).toBeGreaterThanOrEqual(2);
    expect(agentEntries.every((e) => e.kind === "spend" && e.txHash?.startsWith("0x"))).toBe(true);
    expect(agentEntries.every((e) => e.source === "settlement-header")).toBe(true);
  });

  it("treats an abstention as a claim class, not an error — the spend is still real", async () => {
    const report = await runFinancialIntelligenceAgent({
      playbook: [{ question: "Some query with no data", ledgerWhat: "agent abstention ask" }],
      ask: async () => ({
        answer: { kind: "abstention", reason: "no_data" },
        minerId: "7444",
        minerName: "Telegraph Knowledge",
        costUsd: 0.01,
        signalHash: "0xsignal2",
        receipt: receipt({ intent: "TELEGRAPH_KNOWLEDGE_GENERAL", tx_hash: `0x${"d".repeat(64)}` }),
      }),
    });
    expect(report.claims).toHaveLength(1);
    expect(report.claims[0].abstention).toBe(true);
    expect(report.spend.spentUsdCents).toBe(1);
    expect(report.audit.abstentions).toBe(1);
    expect(report.verdict).toContain("honest abstention");
  });

  it("the budget guard stops the loop before an over-budget purchase", async () => {
    const asked: string[] = [];
    const report = await runFinancialIntelligenceAgent({
      playbook: [
        { question: "q1", ledgerWhat: "budget ask 1" },
        { question: "q2", ledgerWhat: "budget ask 2" },
        { question: "q3", ledgerWhat: "budget ask 3" },
      ],
      maxSpendUsdCents: 2,
      ask: async (o) => {
        asked.push(o.query);
        const a = substantiveAnswer();
        return { ...a, receipt: receipt({ tx_hash: `0x${"e".repeat(63)}${asked.length}` }) };
      },
    });
    // Budget 2¢ buys exactly two 1¢ asks; the third never fires.
    expect(asked).toHaveLength(2);
    expect(report.spend.withinBudget).toBe(true);
    expect(report.spend.budgetUsdCents).toBe(2);
  });

  it("a rail failure stops the loop and is named in the audit — never retried into a double-spend", async () => {
    const asked: string[] = [];
    const report = await runFinancialIntelligenceAgent({
      playbook: [
        { question: "first works", ledgerWhat: "fail ask 1" },
        { question: "second fails", ledgerWhat: "fail ask 2" },
        { question: "never reached", ledgerWhat: "fail ask 3" },
      ],
      ask: async (o) => {
        asked.push(o.query);
        if (o.query === "second fails") throw new Error("the rail rejected the signed payment (funding gap)");
        const a = substantiveAnswer();
        return { ...a, receipt: receipt({ tx_hash: `0x${"f".repeat(63)}${asked.length}` }) };
      },
    });
    expect(asked).toEqual(["first works", "second fails"]);
    expect(report.audit.failures).toBe(1);
    expect(report.audit.failReasons[0]).toContain("funding gap");
    expect(report.verdict).toContain("rail failure");
  });
});
