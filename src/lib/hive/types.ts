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
 *  - Step 1 runs the free keyless fleet only: spendUsdCents is always 0. Paid
 *    Telegraph asks (external miners) are planned later behind the approval gate.
 */

export type HiveComplexity = "simple" | "hard";

export type HiveRunStatus = "running" | "verifying" | "completed" | "unavailable";

export type HiveAgentStatus = "pending" | "running" | "answered" | "refused" | "unavailable";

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
}

export interface HiveUncoveredIntent {
  intent: string;
  label: string;
  reason: string;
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

export interface HiveRun {
  id: string;
  question: string;
  createdAt: string;
  completedAt: string;
  status: HiveRunStatus;
  plan: HivePlan;
  agents: HiveAgentResult[];
  verification: HiveVerification;
  /** Number of agents that returned a real answer (available=true). */
  answered: number;
  /** Always 0 in step 1: free keyless fleet calls only. */
  spendUsdCents: number;
  note: string;
  error: string | null;
}
