/**
 * The machine-operated intelligence business ledger (#15) — every cent the
 * agent business PAID for outside intelligence and EARNED selling its own,
 * each entry anchored to an on-chain settlement tx.
 *
 * Two rails, one ledger:
 *   - spend: the Telegraph paid-inference rail (x402 exact, real $0.01 asks)
 *     and the Monad rail's own purchases;
 *   - earn: payments RECEIVED by NIGHTSHIFT's sell-side payable resource —
 *     recorded at settlement time from the PAYMENT-RESPONSE the facilitator
 *     returned.
 *
 * Nothing in this module is invented: an entry exists only because a
 * settlement header or an on-chain receipt said so. The three historical
 * settlements were re-verified independently on their public RPCs (status
 * SUCCESS, ERC-20 Transfer event, exact amounts) and are carried as
 * `onchain-verified` seed entries so the ledger opens with its real history
 * instead of an empty book.
 */

import { persistence } from "@/lib/storage";

export type BusinessRail = "telegraph-x402" | "monad-x402";

export interface BusinessLedgerEntry {
  kind: "earn" | "spend";
  rail: BusinessRail;
  /** The chain the settlement landed on (eip155:…). */
  network: string;
  amountUsdCents: number;
  txHash: string | null;
  blockNumber: number | null;
  counterparty: string | null;
  what: string;
  at: string;
  /** settlement-header: recorded from the live PAYMENT-RESPONSE at settle time.
   *  onchain-verified: re-verified against the public RPC (status + Transfer event). */
  source: "settlement-header" | "onchain-verified";
}

const LEDGER_DOC = "monad-business-ledger";
const MAX_ENTRIES = 500;

/**
 * The verified opening history (all three re-checked on their public RPCs
 * from this working copy — see scripts/verify-telegraph-txs.mjs for the two
 * Base Sepolia settlements):
 *  - two $0.01 Telegraph purchases (payer 0xE00E…c4b → payTo 0xC0A3…6e2e,
 *    blocks 65594934 / 65595131, both SUCCESS with the exact 10000-atomic
 *    Transfer event);
 *  - the Monad self-purchase: $0.01 paid AND $0.01 earned in one settlement
 *    (facilitator-paid gas, block 84095085, eip155:10143).
 */
export const HISTORICAL_ONCHAIN_SETTLEMENTS: BusinessLedgerEntry[] = [
  {
    kind: "spend",
    rail: "telegraph-x402",
    network: "eip155:84532",
    amountUsdCents: 1,
    txHash: "0x4c7f37870733f2ee7be0e08a2bd083de340b1c0db7db7f398ce82b909b8d2dd9",
    blockNumber: 65594934,
    counterparty: "0xC0A3FB6d3F1f4B54617d29ffbdA4663Af5F96e2e",
    what: "Telegraph paid ask — MONAD_KNOWLEDGE_GENERAL (honest abstention; no data for the query)",
    at: "2026-11-30T12:14:15.000Z",
    source: "onchain-verified",
  },
  {
    kind: "spend",
    rail: "telegraph-x402",
    network: "eip155:84532",
    amountUsdCents: 1,
    txHash: "0xe64ff65e8bd2074b89c0d4882a3968e0f03f4b66c4da120cb148dbd90682a749",
    blockNumber: 65595131,
    counterparty: "0xC0A3FB6d3F1f4B54617d29ffbdA4663Af5F96e2e",
    what: "Telegraph paid ask — CRYPTO_PRICE_USD (Bitstamp spot: $59,253.93)",
    at: "2026-11-30T12:14:55.000Z",
    source: "onchain-verified",
  },
  {
    kind: "spend",
    rail: "monad-x402",
    network: "eip155:10143",
    amountUsdCents: 1,
    txHash: "0xf3963b042c215531e448d1f193d51277a17d2b60e42625a3814239a50c3e6fad",
    blockNumber: 84095085,
    counterparty: null,
    what: "Monad self-purchase — live network snapshot from our own payable resource",
    at: "2026-11-30T12:32:58.000Z",
    source: "onchain-verified",
  },
  {
    kind: "earn",
    rail: "monad-x402",
    network: "eip155:10143",
    amountUsdCents: 1,
    txHash: "0xf3963b042c215531e448d1f193d51277a17d2b60e42625a3814239a50c3e6fad",
    blockNumber: 84095085,
    counterparty: null,
    what: "Monad self-purchase — payment received by our sell-side payable resource",
    at: "2026-11-30T12:32:58.000Z",
    source: "onchain-verified",
  },
];

/** Read the persisted ledger; a missing or damaged record degrades to the verified history only. */
export async function readBusinessLedger(): Promise<BusinessLedgerEntry[]> {
  try {
    const stored = await persistence().readNamed<{ entries?: BusinessLedgerEntry[] }>(LEDGER_DOC);
    const entries = Array.isArray(stored?.entries) ? stored.entries : [];
    return [...HISTORICAL_ONCHAIN_SETTLEMENTS, ...entries];
  } catch {
    return [...HISTORICAL_ONCHAIN_SETTLEMENTS];
  }
}

/**
 * Append one settlement entry (merge-write, deduped by kind+txHash so a
 * redelivered settlement header or a retry can never double-book a payment).
 * A ledger write failure is logged and swallowed: bookkeeping must never
 * break the purchase or the sale it describes.
 */
export async function recordLedgerEntry(entry: BusinessLedgerEntry): Promise<void> {
  try {
    const prev = await persistence().readNamed<{ entries?: BusinessLedgerEntry[] }>(LEDGER_DOC);
    const entries = Array.isArray(prev?.entries) ? prev.entries : [];
    const duplicate = entries.some(
      (e) => e.kind === entry.kind && entry.txHash !== null && e.txHash === entry.txHash && e.rail === entry.rail,
    );
    if (duplicate) return;
    const next = [...entries, entry].slice(-MAX_ENTRIES);
    await persistence().writeNamed(LEDGER_DOC, { entries: next, updatedAt: new Date().toISOString() });
  } catch (err) {
    console.error("business-ledger write failed:", err instanceof Error ? err.message : err);
  }
}

export interface BusinessLedgerSummary {
  earnedUsdCents: number;
  spentUsdCents: number;
  netUsdCents: number;
  earnCount: number;
  spendCount: number;
  purchases: number;
  settlements: number;
  byRail: Array<{ rail: BusinessRail; earnedUsdCents: number; spentUsdCents: number; count: number }>;
  /** Entries whose settlement could be, but has not yet been, independently re-verified on-chain. */
  pendingVerification: number;
}

/** PURE: the ledger's money position. The only place arithmetic happens. */
export function summarizeBusinessLedger(entries: BusinessLedgerEntry[]): BusinessLedgerSummary {
  let earned = 0;
  let spent = 0;
  let earnCount = 0;
  let spendCount = 0;
  let pendingVerification = 0;
  const rails = new Map<BusinessRail, { earnedUsdCents: number; spentUsdCents: number; count: number }>();
  for (const e of entries) {
    const rail = rails.get(e.rail) ?? { earnedUsdCents: 0, spentUsdCents: 0, count: 0 };
    rail.count += 1;
    if (e.kind === "earn") {
      earned += e.amountUsdCents;
      earnCount += 1;
      rail.earnedUsdCents += e.amountUsdCents;
    } else {
      spent += e.amountUsdCents;
      spendCount += 1;
      rail.spentUsdCents += e.amountUsdCents;
    }
    if (e.source === "settlement-header") pendingVerification += 1;
    rails.set(e.rail, rail);
  }
  return {
    earnedUsdCents: earned,
    spentUsdCents: spent,
    netUsdCents: earned - spent,
    earnCount,
    spendCount,
    purchases: spendCount,
    settlements: earnCount,
    byRail: [...rails.entries()].map(([rail, v]) => ({ rail, ...v })),
    pendingVerification,
  };
}
