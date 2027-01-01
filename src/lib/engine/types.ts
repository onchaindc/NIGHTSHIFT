import type { RepoReport } from "@/lib/watch/repo-intel";
import type { MindInvestigationReport } from "@/lib/mind/report";
import type { IndexDeskReport } from "@/lib/indexdesk/report";

/**
 * NIGHTSHIFT task engine — shared types.
 *
 * The engine is a plain TypeScript module: it imports nothing from Next.js,
 * so the same code serves the web app and the Telegram bot.
 */

/** All states a task moves through. Transitions are constrained by ALLOWED_TRANSITIONS. */
export type TaskState =
  | "created" // goal accepted, nothing yet planned
  | "planning" // building the plan
  | "awaiting_approval" // plan built, waiting for explicit user approval
  | "executing" // running plan steps (purchases happen here)
  | "verifying" // checking the result against real evidence
  | "completed" // result verified against evidence
  | "failed" // a step or verification failed outright
  | "rejected" // user rejected the plan
  | "blocked"; // cannot proceed (missing credentials/integration blockers)

/** Actions the engine may perform on the user's behalf. */
export type ActionId = "telegraph.ask" | "telegram.notify" | "chain.read";

/** Execution event types. `data` carries structured proof (hashes, amounts, errors). */
export type ExecutionEventType =
  | "goal_accepted"
  | "plan_created"
  | "criteria_defined"
  | "approval_required"
  | "plan_approved"
  | "plan_rejected"
  | "step_started"
  | "step_succeeded"
  | "step_failed"
  | "step_retried"
  | "recovery_selected"
  | "action_started"
  | "permission_denied"
  | "spend_denied"
  | "spend_recorded"
  | "telegraph_challenge"
  | "verification_started"
  | "verification_passed"
  | "verification_failed"
  | "criteria_failed"
  | "criteria_check_passed"
  | "task_completed"
  | "task_failed"
  | "task_blocked"
  // The req 4.6 follow-up loop: recorded on the parent when its report's open
  // points were fired back at the fleet's keyless desks (or proposed as paid
  // asks for the operator).
  | "followups_fired"
  // Protocol Watch lifecycle events
  | "watch_source_checked"
  | "watch_baseline"
  | "watch_change_detected"
  | "watch_corroborated"
  | "watch_paid_skipped"
  | "watch_report_ready"
  // Repository Intelligence events (recorded reads + classified findings)
  | "repo_intel_scope"
  | "repo_intel_finding"
  | "delivery_started"
  | "delivery_succeeded"
  | "delivery_failed"
  | "delivery_skipped"
  // Watch scheduling: an interrupted scan was reconciled by a later worker.
  | "scan_interrupted"
  // Mind investigation events (baseline dossier + reasoned report)
  | "mind_baseline_ready"
  | "mind_report_ready"
  // Index Reconstitution Desk events (per-asset dossier + proposal)
  | "index_baseline_ready"
  | "index_proposal_ready"
  // Generic capability run (verified dimensions, explicit gaps)
  | "capability_baseline_ready"
  | "capability_report_ready"
  // Two-way Minds round trip (report delivered, Mind reply received/pending/failed)
  | "mind_reply_received"
  | "mind_reply_pending"
  | "mind_reply_corrected"
  | "approval_drift_repark"
  | "mind_reply_error";

export interface ExecutionEvent {
  id: string;
  ts: number; // unix ms
  type: ExecutionEventType;
  message: string;
  data?: Record<string, unknown>;
}

/**
 * Success criteria, fixed BEFORE execution. Measurable and checked against
 * real evidence; verification can never relax them.
 */
export interface VerificationCriteria {
  primaryVerifiedAgainstNodeSignal: boolean;
  answerSane: boolean;
  answerMaxAgeSeconds: number;
  ownPaymentSettledOnChain: boolean;
  /** Reconcile the purchase ledger (receipts, txs, hashes, sums) during verification. */
  reconcileLedgerEntries: boolean;
  /** The answer must concern this chain (from the goal text), when known. */
  expectedChain?: string;
  /** The answer must concern this asset (from the goal text), when known. */
  expectedAsset?: string;
  /** Cross-check the purchased answer against our own public chain RPC read. */
  crossCheckChainTelemetry?: boolean;
  /** Goal threshold like "transfers under $0.01" — verified from real evidence only. */
  maxFeeUsdFor21000Gas?: number;
  /** Max relative deviation allowed between the purchased answer and the chain read. */
  agreementToleranceRatio?: number;
  /**
   * Intent classified from the goal text BEFORE execution (fixed at creation):
   * information (researched answer), preparation (guidance material, action not
   * executed), or execution (external action required; currently unsupported).
   */
  goalIntent?: "information" | "preparation" | "execution";
  /**
   * Where the primary answer comes from: "telegraph" (paid inference) or
   * "free" (public sources + read-only chain RPC, never spends). Verification
   * checks the matching evidence kind only.
   */
  primarySource?: "telegraph" | "free";
  /** Free plan requirement: a real chain read of this chain must exist. */
  freeChainRead?: string;
  /** Free plan requirement: a real public-source price lookup for this asset must exist. */
  freeAssetLookup?: string;
  /**
   * Free plan requirement (req 4.6 follow-up loop): the plan's free_miner_ask
   * step must record at least one real miner-endpoint outcome. Verification
   * passes on the EVIDENCE of the asks (each outcome carries the honest
   * verdict or refusal) — never on every ask having succeeded.
   */
  freeMinerAsk?: boolean;
  /**
   * True when the goal requires evidence of an actual external action
   * (transaction receipt plus an independent outcome check). An inference
   * response, a payment receipt for AI inference, or a self-reported
   * confidence score is NEVER sufficient execution evidence.
   */
  requiresExecutionEvidence?: boolean;
}

export interface SpendEntry {
  ts: number;
  description: string;
  amountUsdCents: number;
  source: "telegraph";
  receiptHash?: string;
  txHash?: string;
  signalHash?: string;
}

export interface TaskPermissions {
  allowedActions: ActionId[];
  /** If true, the plan must be explicitly approved before any paid action runs. */
  requiresApproval: boolean;
  maxRetries: number;
}

export interface TaskResult {
  summary: string;
  /** Evidence backing the summary. A task is completed ONLY when evidence verifies. */
  evidence: Evidence[];
  completedAt: number;
  /**
   * A completed Repository Intelligence report, present only when the
   * investigation stage actually ran. Its absence is what distinguishes a
   * routine no-change check from a completed technical examination.
   */
  repoReport?: RepoReport;
  /**
   * A completed Mind investigation report, present only for
   * mind_investigation tasks: the reasoned deliverable with the
   * with/without-Telegraph comparison and the evidence-tracing reasoning.
   */
  mindReport?: MindInvestigationReport;
  /**
   * A completed Index Reconstitution Desk report, present only for
   * index_desk tasks: the deterministic constituent/weighting proposal with
   * per-asset evidence, declared-vs-verified input provenance and the
   * missing-dimension ledger.
   */
  indexDeskReport?: IndexDeskReport;
  /** A completed generic capability report for a Mind (probe/paid/mixed). */
  capabilityReport?: import("@/lib/minds/capability-runner").CapabilityReport;
  /** The Bitcoin Mining Intelligence product report, derived from committed answers. */
  bitcoinMiningReport?: import("@/lib/bitcoinmining/report").BitcoinMiningReport;
  /**
   * The two-way Minds by Animoca Brands round trip for this investigation,
   * present only when the report was actually delivered to a connected Mind:
   * the bound alias, the pre-send correlation fingerprint, the delivery/reply
   * status and the Mind's reply. A reply is an LLM response (provenance
   * "mind-reply") — recorded verbatim, never presented as a network-verified
   * fact and never mixed into verified evidence.
   */
  mindsDelivery?: import("@/lib/mind/builder-receive").MindsDeliveryRecord;
}

export type Evidence =
  | { kind: "telegraph_signal"; signalHash: string; minerId: string }
  | { kind: "telegraph_receipt"; receiptHash: string; txHash?: string; amountUsdCents: number }
  | { kind: "on_chain_settlement"; txHash: string; status: string; blockNumber: number; rpcUrl: string }
  | {
      kind: "chain_gas_crosscheck";
      chain: string;
      chainGasGwei: number;
      answerGasGwei: number;
      toleranceRatio: number;
      agreed: boolean;
      rpcUrl: string;
    }
  | {
      /**
       * Evidence from a Protocol Watch run: a finding that restates what a
       * configured source actually returned. Not a payment signal; carrying
       * the real source label and confidence instead of a fake hash.
       */
      kind: "watch_finding";
      sourceLabel: string;
      findingKind: string;
      confidence: string;
      url: string | null;
      corroboratedBy?: string[];
    }
  | {
      /** Free research evidence: a real read of public chain data (RPC). */
      kind: "chain_read";
      chain: string;
      gasPriceWei: number;
      gasPriceGwei: number;
      rpcUrl: string;
    }
  | {
      /**Repository Intelligence evidence: a classified finding restating data
       * actually fetched from GitHub (commit hashes, advisory ids, versions). */
      kind: "repo_intel";
      findingTitle: string;
      severity: string;
      category: string;
      evidence: string[];
      url: string | null;
    }
  | {
      /** Free research evidence: a real read of a public source (e.g. a price API). */
      kind: "public_source_lookup";
      url: string;
      asset: string;
      priceUsd: number;
      fetchedAt: string;
    }
  | {
      /**
       * Free miner-ask evidence (the req 4.6 follow-up loop): what the
       * deployment's own keyless specialist miner endpoint actually answered.
       * The honest verdict and refusal text are carried verbatim — a refusal
       * is evidence of the ask, never a fabricated number.
       */
      kind: "free_miner_ask";
      dimension: string;
      minerSlug: string;
      intent: string | null;
      endpoint: string;
      httpStatus: number | null;
      available: boolean;
      verdict: string | null;
      answer: string | null;
      fetchedAt: string;
    }
  | {
      /**
       * Mind investigation evidence: restates what the investigation actually
       * established — the unpaid probe verdict and, when a purchase ran and
       * verified, the hash-committed facts with their verification status.
       */
      kind: "counterparty_finding";
      entity: string;
      jurisdiction?: string;
      probeStatus: "challenge" | "rejected" | "unavailable";
      signalHash?: string;
      receiptHash?: string;
      costUsdCents?: number;
      verificationStatus: string;
      facts: Array<{ field: string; value: unknown }>;
      missing: string[];
      disagreements?: Array<{ field: string; left: string; right: string; note?: string }>;
    }
  | {
      /**
       * Index Reconstitution Desk evidence: what one asset's investigation
       * actually established — per-dimension probe/purchase verdicts with
       * their hashes, costs and verification status, plus which weighting
       * inputs were user-declared rather than network-verified.
       */
      kind: "index_asset_finding";
      symbol: string;
      issuer: string;
      issuerJurisdiction?: string;
      dimensions: Array<{
        dimension: "registry" | "price" | "supply" | "liquidity" | "holders" | "filings";
        status: "verified" | "recorded" | "missing" | "not_probed" | "declared_only";
        signalHash?: string;
        receiptHash?: string;
        costUsdCents?: number;
        value?: unknown;
        detail: string;
      }>;
      totalCostUsdCents: number;
    };

export type PlanStepKind =
  | "telegraph_ask"
  | "verify_settlement"
  | "cross_check"
  | "verify_evidence"
  // Free research steps: public sources + read-only chain RPC, no payments
  | "free_chain_read"
  | "free_public_lookup"
  // Free miner ask (the req 4.6 follow-up loop): fire the investigation's own
  // open questions at the deployment's keyless specialist miner endpoints —
  // $0 by construction, honest refusals recorded as outcomes
  | "free_miner_ask"
  // Protocol Watch steps
  | "watch_check"
  | "watch_corroborate"
  | "watch_investigate"
  | "watch_repo_investigate"
  | "watch_deliver"
  | "watch_report"
  // Mind investigation steps (autonomous investigations over Counterparty Intelligence)
  | "mind_baseline"
  | "counterparty_ask"
  | "mind_report"
  // Index Reconstitution Desk steps (first specialist Mind over verified market-data intents)
  | "index_baseline"
  | "index_data_ask"
  | "index_report"
  // Generic capability runs over the verified Mind matrix
  | "capability_baseline"
  | "capability_ask"
  | "capability_report"
  // Settlement assurance: pre-settlement verification of one transaction
  | "assurance_baseline"
  | "assurance_intel"
  | "assurance_report"
  // Deal Desk specialised investigation workflows (four types, one engine path)
  | "desk_baseline"
  | "desk_intel"
  | "desk_report"
  // Beehive paid Telegraph agents (external miners for uncovered intents)
  | "hive_paid_ask"
  | "hive_report";

export interface PlanStep {
  id: string;
  kind: PlanStepKind;
  description: string;
  /** Estimated maximum cost in USD cents; the engine refuses to exceed the budget. */
  maxCostUsdCents?: number;
  /** Free-step parameter: the lookup target (e.g. a public price-source id). */
  target?: string;
}

/** Label marking engine-created followup children (the req 4.6 loop). The
 *  stall reaper deliberately skips these — the daily tick re-runs them — and
 *  a followup task never fires followups of its own (one hop deep). */
export const FOLLOWUP_LABEL = "followup";
export function followUpParentLabel(parentId: string): string {
  return `${FOLLOWUP_LABEL}:${parentId}`;
}

/** One planned ask of the req 4.6 follow-up loop: a follow-up question
 *  derived from a finished investigation, aimed at one of the fleet's own
 *  keyless specialist miner endpoints. Carried in the free_miner_ask step
 *  target as JSON. */
export interface FreeMinerAskSpec {
  dimension: string;
  label: string;
  minerSlug: string;
  intent: string | null;
  endpoint: string;
  /** Structured params for the miner route (e.g. package, domain, symbol). */
  params: Record<string, string>;
  /** The follow-up question as natural language (the query fallback). */
  question: string;
}

/** What one miner endpoint actually answered. A refusal or a failed read is
 *  recorded honestly — never guessed around. */
export interface FreeMinerAskOutcome {
  dimension: string;
  minerSlug: string;
  intent: string | null;
  endpoint: string;
  httpStatus: number | null;
  available: boolean;
  verdict: string | null;
  answer: string | null;
  fetchedAt: string;
}

/**
 * Optional provenance for engine task variants. A task with no jobType is an
 * ordinary goal task. Protocol Watch tasks carry the watch reference so the
 * engine can pass watch context to the watch step executors.
 */
export interface WatchRef {
  watchId: string;
  watchName: string;
  /** Who or what triggered this check: "manual" or "auto-scheduler". */
  triggeredBy?: string | null;
  /** The telegram chat that receives the report, if configured. */
  telegramChatId?: string | number | null;
}

/** Facts of one durably recorded interactive Terminal ask (Phase 5b). */
export interface TerminalRunInfo {
  /** Intent the router/miner knowledge provides, when present (e.g. WEATHER_FORECAST). */
  intent?: string | null;
  /** Miner that served the request (id/slug), when the response names one. */
  miner?: string | null;
  /** The engine path the request was paid to (e.g. /engine/v1/ask). */
  endpointPath?: string;
  /** The exact request body the node was paid to answer. */
  request?: unknown;
  /** The user-approved, drift-checked offer (network, asset, payTo, atomic amount). */
  offer?: { scheme: string; network: string; asset: string; payTo: string; amount: string };
  /** Payer's PUBLIC account address; never any key material. */
  payerAddress?: string;
  /** Node-reported timing, when present. */
  durationMs?: number;
  timestamp?: string;
  /** x402 PAYMENT-RESPONSE settlement proof header, verbatim when present. */
  settlementHeader?: string;
}

/** A task is either an ordinary goal, a protocol-watch check run, or a
 * durably recorded interactive Terminal ask (jobTypes share one store so the
 * Activity centre reads a single history). */
export type JobType = "goal" | "protocol_watch" | "terminal_request" | "mind_investigation" | "index_desk" | "capability_run";

export interface TaskRecord {
  id: string;
  createdAt: number;
  updatedAt: number;
  state: TaskState;
  goal: string;
  plan: PlanStep[] | null;
  events: ExecutionEvent[];
  spend: {
    limitUsdCents: number;
    spentUsdCents: number;
    entries: SpendEntry[];
  };
  permissions: TaskPermissions;
  criteria: VerificationCriteria;
  result: TaskResult | null;
  /** Terminal failure/blocker explanation, machine-readable where possible. */
  error: string | null;
  origin: {
    /** Where the task came from. "mcp" = created through the MCP server. */
    source: "web" | "telegram" | "mcp";
    actor?: string; // telegram chat id, etc.
  };
  /** Task variant: "goal" (default), "protocol_watch", or "terminal_request". */
  jobType?: JobType;
  /**
   * True when the result payload is public by construction: an unpaid
   * preflight with no purchased content whose goal is only the parameters the
   * caller typed (block height, zone, interval). The read gate serves such
   * tasks in full to anonymous callers — the page promise "free preflights
   * are open" — while paid runs stay owner/operator-only.
   */
  publicResult?: boolean;
  /**
   * Owner of the task: the lowercase wallet address of the signed-in user who
   * created it (wallet session), or undefined for server/operator-created
   * runs. Owners see their own tasks in full; everyone else gets the public
   * projection. Approval authority follows ownership: a task's own owner can
   * approve its plan, since the owner IS the human in the loop for that task.
   */
  owner?: string;
  /**
   * "treasury" when the deployment's treasury wallet sponsored this run
   * (Treasury Mode): the caller's in-app credit is never debited for it and
   * the run counts towards the treasury's daily spending cap instead.
   */
  funding?: "treasury";
  /** Treasury Mode bookkeeping: the daily-ledger reservation this run consumed. */
  treasury?: { reservationId: string };
  watch?: WatchRef;
  /**
   * Set when jobType is terminal_request: the facts of the interactive paid
   * ask, exactly as the execute route saw them (request body, user-approved
   * offer, payer public address). No private key material is ever stored.
   */
  terminal?: TerminalRunInfo;
  /**
   * Resume checkpoint: how many leading plan steps completed in the last run.
   * Written by the engine after each step that finished with the task still
   * executing; >0 with steps remaining makes a failed run resumable.
   */
  progress?: { completedSteps?: number };
  /** Serialized ExecutionOutputs snapshot as of the last checkpoint (resume seed). */
  checkpointOutputs?: string | null;
  /**
   * The run's liveness lease: refreshed by the engine at run start and at
   * every checkpoint. A record whose lease is older than the engine's
   * RUN_LEASE_STALE_MS and which no runner in this process claims (isRunLive)
   * is a run that DIED with its serverless window — the ACP tick resumes it
   * from the checkpoint instead of reporting "the engine is running" forever.
   */
  runLeaseAt?: number | null;
  /** Set on a continuation task built by buildResumedTask. */
  resumedFrom?: string;
  /**
   * Optional provenance labels set outside the engine (e.g. "audit-rehearsal"
   * marking tasks created by the automated interaction audit). Labels never
   * change task state, spending, or approval.
   */
  labels?: string[];
}

/**
 * Legal state transitions, enforced by the engine. Any transition not listed
 * here is rejected (an invariant asserted in tests).
 */
export const ALLOWED_TRANSITIONS: Record<TaskState, TaskState[]> = {
  created: ["planning", "blocked", "failed"],
  planning: ["awaiting_approval", "executing", "blocked", "failed"],
  awaiting_approval: ["executing", "rejected"],
  // executing → awaiting_approval: a drifted live offer re-parks the task at
  // the approval gate (never sign silently a rail the human did not approve).
  executing: ["verifying", "awaiting_approval", "failed", "blocked"],
  verifying: ["completed", "failed"],
  completed: [],
  failed: [],
  rejected: [],
  blocked: [],
};

export function canTransition(from: TaskState, to: TaskState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function isTerminal(state: TaskState): boolean {
  return ALLOWED_TRANSITIONS[state].length === 0;
}

export interface TelegraphAnswer {
  answer: Record<string, unknown>; // result read into the intent's shape
  minerId: string;
  minerName?: string;
  costUsd: number | null;
  signalHash: string | null;
  receipt: TelegraphReceipt | null;
}

/** Doc-confirmed shape of the X-TELEGRAPH-RECEIPT header (base64 JSON). */
export interface TelegraphReceipt {
  receipt_hash: string;
  rail: string;
  payer: string;
  miner: string;
  intent: string;
  amount_uusdc: string;
  epoch_id: number;
  settlement: string;
  chain: string;
  tx_hash?: string;
  timestamp: number;
}
