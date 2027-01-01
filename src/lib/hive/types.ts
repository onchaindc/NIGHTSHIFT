/**
 * Beehive orchestration layer — shared record model.
 *
 * One run takes a plain question and fans it out to parallel agents (each one a
 * real NIGHTSHIFT keyless miner endpoint), collects every answer honestly, then
 * asks the independent Praman Desk verifier to check the combined output.
 *
 * Honesty rules (same culture as the rest of the app):
 *  - No agent is invented. Every agent maps to a live /api/miner/* endpoint
 *    that declares the matched intent.
 *  - An agent that refuses or fails is recorded as refused / unavailable with
 *    its own error — never turned into an answer.
 *  - The verifier is a separate, independent service; if it is unreachable the
 *    verification state is "unavailable", never "verified".
 *  - Free agents are this deployment's keyless fleet ($0). Paid Telegraph agents
 *    (external miners for intents the free fleet does not cover) never run
 *    without passing the engine's human approval gate. A paid answer counts as
 *    a fact only after its node signal re-derives (keccak); otherwise it is
 *    recorded as "unverified" and kept out of verification.
 */

export type HiveComplexity = "simple" | "hard";

export type HiveRunStatus =
  | "running"
  | "awaiting_approval"
  | "verifying"
  | "completed"
  | "unavailable"
  | "rejected";

export type HiveAgentStatus =
  | "pending"
  | "running"
  | "answered"
  | "refused"
  | "unverified"
  | "unavailable";

export interface HiveAgentPlan {
  /** Stable per-run agent id, e.g. "agent-1". */
  id: string;
  /** Human role label of the miner, e.g. "Crypto price". */
  role: string;
  label: string;
  /** NIGHTSHIFT miner slug, e.g. "nightshift-crypto". */
  minerSlug: string;
  /** Route directory under /api/miner. */
  dir: string;
  /** Full endpoint path, e.g. "/api/miner/crypto". */
  endpoint: string;
  /** Canonical intent this agent was assigned to answer. */
  intent: string;
  /** The question text sent to this agent. */
  query: string;
  /** True for an external Telegraph miner paid behind the approval gate. */
  paid?: boolean;
  /** Telegraph miner id the paid ask is pinned to (paid agents only). */
  minerId?: string | null;
  /** Fallback miner ids to try, in rank order, if the pinned miner fails at execution time. */
  fallbackMinerIds?: string[];
  /** Live price in USD cents from the unpaid challenge (paid agents only). */
  priceUsdCents?: number | null;
  /** Latest catalog score for this intent, when the miner is scored. */
  score?: number | null;
  /**
   * The exact offer the human approves at the gate (paid agents only). The
   * paid step re-checks the live challenge against it before signing.
   */
  approvedOffer?: {
    scheme: string;
    network: string;
    asset: string;
    payTo: string;
    amount: string;
  } | null;
  /** Every signable rail the approved offer covers, when the node offered several. */
  approvedRails?: Array<{
    network: string;
    asset: string;
    payTo: string;
    amount: string;
    amountCents: number;
  }>;
}

export interface HiveUncoveredIntent {
  intent: string;
  label: string;
  reason: string;
  /** The clause of the question that matched this intent. */
  query?: string;
}

export interface HivePlan {
  question: string;
  complexity: HiveComplexity;
  /** How many agents were actually assigned (never padded with fake agents). */
  teamSize: number;
  /** The size the planner aimed for: 1-2 for simple tasks, 3-4 for hard ones. */
  targetSize: number;
  rationale: string;
  agents: HiveAgentPlan[];
  /** Matched intents no free NIGHTSHIFT miner serves (would need a paid ask). */
  uncovered: HiveUncoveredIntent[];
  /**
   * Clauses that ask for a judgement or a conclusion from the other answers
   * (for example "Do you think this temperature will make it rain?"). No
   * miner answers these directly; they are kept for the final brief.
   */
  assessments?: string[];
  /** Set only when no agent could be planned. */
  unavailable?: string;
}

export interface HiveAgentResult {
  agentId: string;
  role: string;
  minerSlug: string;
  endpoint: string;
  intent: string;
  query: string;
  status: HiveAgentStatus;
  available: boolean;
  verdict: string | null;
  answer: string | null;
  confidence: number | null;
  source: string | null;
  latencyMs: number;
  checkedAt: string;
  error: string | null;
  /** The miner's raw JSON response, retained verbatim (bounded by the miner). */
  raw: Record<string, unknown> | null;
  /** True when this result came from a paid Telegraph miner. */
  paid?: boolean;
  minerId?: string | null;
  /** Node signal hash of a paid answer. */
  signalHash?: string | null;
  /** Telegraph receipt hash of a paid answer. */
  receiptHash?: string | null;
  /** Settlement tx hash when the receipt names one. */
  txHash?: string | null;
  /** What the paid ask cost, from the receipt (USD cents). */
  costUsdCents?: number;
  /**
   * Result of the keccak re-derivation over the node's recorded signal:
   * "verified" (re-derived match), "recorded" (recorded but not re-derived),
   * or "unverified" (signal could not be read). Only "verified" counts as a fact.
   */
  signalVerified?: "verified" | "recorded" | "unverified" | null;
  /** Human explanation of the signal check. */
  signalNote?: string | null;
}

export type HiveVerificationStatus =
  | "pending"
  | "verified"
  | "contradicted"
  | "hold"
  | "unavailable"
  | "not_run";

export interface HiveVerification {
  status: HiveVerificationStatus;
  /** The verifier's own verdict string, verbatim. */
  verdict: string | null;
  summary: string | null;
  reason: string | null;
  verifier: string | null;
  verifierMinerId: string | null;
  counts: { verified: number; contradicted: number; missingEvidence: number } | null;
  checkedAt: string;
  /** Why verification could not run, when it could not. */
  error: string | null;
}

export type HiveClaimStatus = "agree" | "conflict" | "unknown";

/** One line of the final answer brief, with the verifier-driven claim status. */
export interface HiveBriefItem {
  /** The check or clause this line answers. */
  label: string;
  /** agree = verifier approved, conflict = verifier contradicted, unknown = not verified. */
  status: HiveClaimStatus;
  /** The live answer, or the honest reason there is none. */
  text: string;
  /** Which miner (or hive) produced the line. */
  source: string;
  /** True when the hive derived this line from live answers — never verifier-approved. */
  derived?: boolean;
}

export interface HiveRun {
  id: string;
  question: string;
  createdAt: string;
  completedAt: string;
  status: HiveRunStatus;
  plan: HivePlan;
  agents: HiveAgentResult[];
  verification: HiveVerification;
  /** Number of agents whose answer counts (free answers + signal-verified paid answers). */
  answered: number;
  /** Actual spend from the task ledger: $0 for free runs. */
  spendUsdCents: number;
  note: string;
  error: string | null;
  /** Paid plan approval gate link (present when paid agents were planned). */
  approval?: {
    taskId: string;
    ceilingUsdCents: number;
    status: "awaiting_approval" | "approved" | "rejected";
  } | null;
  /** Hard spend ceiling approved (or awaiting approval) at the gate, USD cents. */
  spendLimitUsdCents?: number | null;
  /** Final answer brief: one line per check and per judgement clause. */
  brief?: HiveBriefItem[];
  /** Owning caller (wallet address, visitor id, or client id). Used to keep
   *  each user's runs private; null/undefined means a legacy shared run. */
  owner?: string | null;
}
