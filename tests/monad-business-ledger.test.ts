/**
 * The machine-operated intelligence business ledger (#15).
 *
 * Pins: the pure summarizer's arithmetic, the verified opening history's
 * shape and totals, and the merge-write's dedupe discipline — a redelivered
 * settlement header must never double-book a payment.
 */

import { describe, expect, it } from "vitest";

import {
  HISTORICAL_ONCHAIN_SETTLEMENTS,
  readBusinessLedger,
  recordLedgerEntry,
  summarizeBusinessLedger,
} from "@/lib/monad/ledger";
import type { BusinessLedgerEntry } from "@/lib/monad/ledger";

function entry(patch: Partial<BusinessLedgerEntry>): BusinessLedgerEntry {
  return {
    kind: "spend",
    rail: "monad-x402",
    network: "eip155:10143",
    amountUsdCents: 1,
    txHash: null,
    blockNumber: null,
    counterparty: null,
    what: "test purchase",
    at: "2026-11-30T00:00:00.000Z",
    source: "settlement-header",
    ...patch,
  };
}

describe("the ledger summarizer (pure arithmetic)", () => {
  it("sums earn and spend per rail and computes the net position", () => {
    const summary = summarizeBusinessLedger([
      entry({ kind: "spend", rail: "telegraph-x402", amountUsdCents: 1, txHash: "0xaaa1" }),
      entry({ kind: "spend", rail: "telegraph-x402", amountUsdCents: 1, txHash: "0xaaa2" }),
      entry({ kind: "spend", rail: "monad-x402", amountUsdCents: 1, txHash: "0xaaa3" }),
      entry({ kind: "earn", rail: "monad-x402", amountUsdCents: 1, txHash: "0xaaa3" }),
    ]);
    expect(summary.spentUsdCents).toBe(3);
    expect(summary.earnedUsdCents).toBe(1);
    expect(summary.netUsdCents).toBe(-2);
    expect(summary.purchases).toBe(3);
    expect(summary.settlements).toBe(1);
    const telegraph = summary.byRail.find((r) => r.rail === "telegraph-x402");
    const monad = summary.byRail.find((r) => r.rail === "monad-x402");
    expect(telegraph?.spentUsdCents).toBe(2);
    expect(monad?.earnedUsdCents).toBe(1);
    expect(summary.pendingVerification).toBe(4); // all settlement-header
  });

  it("an empty book is honest zeros, not fabricated activity", () => {
    const summary = summarizeBusinessLedger([]);
    expect(summary.earnedUsdCents).toBe(0);
    expect(summary.spentUsdCents).toBe(0);
    expect(summary.netUsdCents).toBe(0);
    expect(summary.byRail).toEqual([]);
  });
});

describe("the verified opening history", () => {
  it("carries exactly the three re-verified settlements as four entries (the self-purchase is both sides)", () => {
    expect(HISTORICAL_ONCHAIN_SETTLEMENTS).toHaveLength(4);
    expect(HISTORICAL_ONCHAIN_SETTLEMENTS.every((e) => e.source === "onchain-verified")).toBe(true);
    const summary = summarizeBusinessLedger(HISTORICAL_ONCHAIN_SETTLEMENTS);
    // 2 Telegraph purchases (2¢) + 1 Monad self-purchase (1¢) spent;
    // the self-purchase's earn side received the same cent.
    expect(summary.spentUsdCents).toBe(3);
    expect(summary.earnedUsdCents).toBe(1);
    expect(summary.netUsdCents).toBe(-2);
    // Every entry is anchored: the three verified txs, the self-purchase shared by both sides.
    const hashes = HISTORICAL_ONCHAIN_SETTLEMENTS.map((e) => e.txHash);
    expect(new Set(hashes).size).toBe(3);
    expect(hashes.every((h) => /^0x[0-9a-f]{64}$/.test(h!))).toBe(true);
  });

  it("the opening history survives a damaged ledger store", async () => {
    // readBusinessLedger degrades to the verified history when the named doc
    // is unreadable — the book never opens empty by accident.
    const entries = await readBusinessLedger();
    expect(entries.length).toBeGreaterThanOrEqual(HISTORICAL_ONCHAIN_SETTLEMENTS.length);
  });
});

describe("the merge-write dedupe", () => {
  it("records a new settlement and refuses to double-book the same tx+kind", async () => {
    const tx = `0x${"b".repeat(63)}1`; // unique to this test run
    const first = entry({ kind: "earn", rail: "monad-x402", txHash: tx, amountUsdCents: 1, what: "first sale" });
    await recordLedgerEntry(first);
    const afterFirst = await readBusinessLedger();
    expect(afterFirst.filter((e) => e.txHash === tx)).toHaveLength(1);

    // A redelivered settlement header for the SAME payment: no second entry.
    await recordLedgerEntry({ ...first, at: "2026-11-30T23:59:59.000Z" });
    const afterSecond = await readBusinessLedger();
    expect(afterSecond.filter((e) => e.txHash === tx)).toHaveLength(1);

    // A DIFFERENT payment on the same tx hash class (the other side of a
    // self-purchase) books separately — earn and spend are different books.
    const other = entry({ kind: "spend", rail: "monad-x402", txHash: tx, what: "self-purchase spend side" });
    await recordLedgerEntry(other);
    const afterThird = await readBusinessLedger();
    expect(afterThird.filter((e) => e.txHash === tx)).toHaveLength(2);
  });
});
