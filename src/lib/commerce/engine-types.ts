/**
 * The shared Agent Commerce transaction lifecycle — the types behind the
 * Commerce Engine (`./engine`). One lifecycle under all four capabilities,
 * three explicitly different funding rails, honest names throughout:
 *
 *   agreeing to work  ≠ paying for it      (authorized/funded stages)
 *   a delivery note   ≠ verified delivery  (delivered vs accepted)
 *   marking complete  ≠ settlement         (settled + a durable receipt)
 *
 * The seven stages map 1:1 to the product spec in docs/agent-commerce-audit.md.
 */

/** The three funding rails. They are different products with different guarantees. */
export type CommerceRailId = "internal_record" | "in_app_credit" | "acp_escrow";

export type TransactionStage =
  | "agreed" /** 1 — scope, price, delivery and deadline are on the record */
  | "authorized" /** 2 — the buyer explicitly approved these exact terms */
  | "funded" /** 3 — payment confirmed on the rail, or its absence disclosed */
  | "in_progress" /** 4 — the provider is working */
  | "delivered" /** 5 — deliverable + evidence submitted */
  | "accepted" /** 6 — buyer accepted against the agreed criteria */
  | "disputed" /** 6 — buyer rejected the delivery; provider may resubmit */
  | "settled" /** 7 — reconciled/released, durable receipt written */
  | "cancelled"; /** ended before settlement, with the reason on the record */

export type FundingState = "not_applicable" | "pending" | "confirmed" | "failed";

export interface CommerceTxEvent {
  ts: string;
  /** The wallet that acted, or "system". */
  actor: string;
  action: string;
  from: TransactionStage | null;
  to: TransactionStage | null;
  detail: string;
}

export interface TransactionFunding {
  state: FundingState;
  rail: CommerceRailId;
  /** The honest rail-specific note shown wherever the funding state renders. */
  note: string;
  confirmedAt: string | null;
  /** in_app_credit only: the balances the transfer left behind. */
  buyerBalanceAfterUsdCents?: number;
  providerBalanceAfterUsdCents?: number;
  /** acp_escrow only: the verified on-chain job. */
  acpJobKey?: string;
  acpChainId?: number;
  acpJobId?: string;
}

export interface TransactionDelivery {
  note: string;
  artifactUrl: string | null;
  submittedAt: string;
}

export interface TransactionAcceptance {
  decision: "accepted" | "disputed";
  note: string | null;
  at: string;
}

export type SettlementKind = "record_only" | "ledger_transfer_reconciled" | "acp_escrow_settled";

export interface TransactionSettlement {
  kind: SettlementKind;
  at: string;
  note: string;
  /** reseller package orders: the realized margin = price − actual settled component costs. */
  realizedMarginUsdCents?: number;
  actualComponentCostUsdCents?: number;
}

/** Where a transaction came from — the join back to the capability record. */
export interface TransactionSource {
  kind: "marketplace" | "capacity" | "reseller_package" | "reseller_component" | "direct";
  ref: string | null;
  label: string;
}

export interface CommerceTransaction {
  id: string;
  reference: string;
  title: string;
  buyerWallet: string;
  providerWallet: string;
  rail: CommerceRailId;
  /** The agreed total for the BUYER side of this transaction, USD cents. */
  priceUsdCents: number;
  scope: {
    summary: string;
    /** What the buyer will check the delivery against — recorded at agreement. */
    acceptanceCriteria: string;
    deadline: string | null;
  };
  stage: TransactionStage;
  funding: TransactionFunding;
  delivery: TransactionDelivery | null;
  acceptance: TransactionAcceptance | null;
  settlement: TransactionSettlement | null;
  /** Set once: the receipt document carrying the settlement proof. */
  receiptId: string | null;
  source: TransactionSource;
  /** reseller package orders: the procurement transactions of the components. */
  componentTxIds: string[];
  /** reseller component procurements: their package order. */
  parentTxId: string | null;
  /** Append-only audit trail — every stage change and refusal, newest last. */
  events: CommerceTxEvent[];
  createdAt: string;
  updatedAt: string;
}

/** A durable settlement receipt. The chain of hashes makes the ORDER of all
 *  settlements tamper-evident: each receipt commits to the hash of the one
 *  written before it. */
export interface CommerceReceipt {
  txId: string;
  txReference: string;
  title: string;
  buyerWallet: string;
  providerWallet: string;
  rail: CommerceRailId;
  priceUsdCents: number;
  settlementKind: SettlementKind;
  settlementNote: string;
  realizedMarginUsdCents: number | null;
  /** sha256(prevHash + canonical payload) — the receipt's own integrity hash. */
  hash: string;
  /** The hash of the receipt written immediately before this one (null = first). */
  prevHash: string | null;
  createdAt: string;
}

export interface RailSpec {
  id: CommerceRailId;
  label: string;
  /** What funding means here — shown before the buyer authorizes. */
  fundingNote: string;
  /** What settlement means here — shown with the receipt. */
  settleNote: string;
}

/** The honest rail descriptions — every surface renders these verbatim. */
export const RAIL_SPECS: Record<CommerceRailId, RailSpec> = {
  internal_record: {
    id: "internal_record",
    label: "Internal record — no payment",
    fundingNote:
      "No funding applies on this rail: agreeing records the coordination only. Nothing is charged, held, owed or escrowed — this rail never moves money.",
    settleNote:
      "Reconciled as an internal record. No funds moved at any point in this transaction — nothing was charged, held or released.",
  },
  in_app_credit: {
    id: "in_app_credit",
    label: "In-app credit — direct transfer",
    fundingNote:
      "Funding debits the buyer's in-app credit balance and credits the provider's in one recorded transfer. This is a DIRECT transfer on the operator-run ledger — NOT escrow: no funds are held pending delivery, no blockchain transaction occurs, and NIGHTSHIFT operates the ledger.",
    settleNote:
      "Reconciled: the direct credit transfer made at funding is final. The receipt records both balances after the transfer.",
  },
  acp_escrow: {
    id: "acp_escrow",
    label: "ACP escrow — on-chain (Virtuals protocol)",
    fundingNote:
      "Funding is verified from the buyer's own ACP job on the Virtuals protocol: the buyer's signature moves the funds into the protocol escrow on-chain. NIGHTSHIFT never custodies these funds and cannot release them — only the protocol's evaluator flow can.",
    settleNote:
      "Settled on the ACP escrow rail: the Virtuals protocol released the escrow on-chain. NIGHTSHIFT only verified and recorded the settlement.",
  },
};

/** Human label for a stage — one honest phrase per stage, used by every UI surface. */
export const STAGE_LABEL: Record<TransactionStage, string> = {
  agreed: "Agreed — nothing authorized or paid yet",
  authorized: "Authorized — awaiting funding",
  funded: "Funded",
  in_progress: "Work in progress",
  delivered: "Delivered — awaiting buyer review",
  accepted: "Accepted by buyer",
  disputed: "Disputed — provider may resubmit",
  settled: "Settled — receipt recorded",
  cancelled: "Cancelled",
};
