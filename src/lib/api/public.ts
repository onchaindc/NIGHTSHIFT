import type { TaskRecord } from "@/lib/engine/types";
import type { Investigation } from "@/lib/assurance/types";
import { payerOf } from "@/lib/terminal/activity";
import {
  callerIdentity,
  bearerTokenOf,
  operatorCookieFromHeader,
  requestAuthorizedFromParts,
  type CallerIdentity,
} from "@/lib/api/auth";
import { treasuryVisitorAddresses } from "@/lib/payments/treasury";

/**
 * Public read projection for task and investigation records.
 *
 * Before this gate, GET /api/tasks, GET /api/tasks/:id and
 * GET /api/mind/investigations handed EVERY record to ANY caller: objectives,
 * full event timelines, purchased intelligence (reports, reasoning, evidence),
 * Terminal request payloads and the spend ledger with receipt and signal
 * hashes. Those are the operator's private operational data.
 *
 * What stays public is genuinely DISCOVERY-level information: that a task
 * exists, its kind, its lifecycle state, when it ran and what it cost in
 * aggregate. Nothing that names objectives, carries purchased content, or
 * resolve to settlement proofs crosses this gate anonymously.
 *
 * One carve-out: a task marked publicResult — an unpaid preflight whose goal
 * is only the caller's own input parameters, with no purchased content — is
 * public by construction and reads in full to anonymous callers.
 */

/** True when a record carries private content that redaction removed. */
export function isRedactedTask(task: TaskRecord): boolean {
  return task.goal === "" && (task.plan === null || task.plan.length === 0) && task.events.length === 0;
}

/**
 * Discovery-level view of a task. The shape stays TaskRecord-compatible so
 * the console components keep compiling and rendering; private fields are
 * emptied (never partially present). Aggregate spend totals stay public —
 * they are the deployment's transparency claim — but the entries that carry
 * receipt hashes, signal hashes and per-payment details do not.
 */
export function publicTaskView(task: TaskRecord): TaskRecord {
  return {
    id: task.id,
    createdAt: typeof task.createdAt === "number" ? task.createdAt : 0,
    updatedAt: typeof task.updatedAt === "number" ? task.updatedAt : 0,
    state: task.state,
    goal: "", // objective withheld
    plan: null, // plan steps name targets and capabilities
    events: [], // event timeline carries step results and hashes
    spend: {
      // Records written before the spend ledger existed carry no spend object
      // at all — the projection reports zero totals rather than throwing on
      // the aggregate fields every consumer reads.
      limitUsdCents: typeof task.spend?.limitUsdCents === "number" ? task.spend.limitUsdCents : 0,
      spentUsdCents: typeof task.spend?.spentUsdCents === "number" ? task.spend.spentUsdCents : 0,
      entries: [], // per-payment ledger: receiptHash, signalHash, payer, miner
    },
    permissions: {
      allowedActions: [],
      requiresApproval: false,
      maxRetries: 0,
    },
    criteria: {
      primaryVerifiedAgainstNodeSignal: false,
      answerSane: false,
      answerMaxAgeSeconds: 0,
      ownPaymentSettledOnChain: false,
      reconcileLedgerEntries: false,
    },
    result: null, // reports, reasoning, evidence
    error: null, // failure text can name internal steps
    origin: { source: task.origin?.source ?? "web" }, // actor (telegram chat id) dropped
    jobType: task.jobType,
    // terminal (request body, offer, payer), watch (monitoring targets) and
    // labels are optional keys: omitted entirely rather than emptied.
  };
}

/** Read authorization for a route-handler Request: bearer token or operator session. */
export function readAuthorized(req: Request): boolean {
  return requestAuthorizedFromParts(bearerTokenOf(req), operatorCookieFromHeader(req.headers.get("cookie")));
}

/**
 * True when this record belongs to the wallet address.
 *
 * Two fields can say so: the explicit `owner` (written by the engine, desk
 * and assurance paths) and — for terminal asks, which recorded the paying
 * wallet long before the owner field existed — the payer the settlement
 * proof names. Checking only `owner` walled every wallet out of its own
 * asks: the record opened as "belongs to another wallet" even for the
 * address that signed the payment.
 */
export function taskOwnedBy(task: TaskRecord, address: string): boolean {
  const want = address.toLowerCase();
  if ((task.owner ?? "").toLowerCase() === want) return true;
  return (payerOf(task) ?? "").toLowerCase() === want;
}

/**
 * True when a Treasury Mode visitor on this request owns the task. Visitors
 * run without a wallet, so their ownership is the visitor identity the gate
 * stamped as owner (see treasuryVisitorAddresses). Nothing when the mode is off.
 */
function visitorOwns(req: Request, task: TaskRecord): boolean {
  return treasuryVisitorAddresses(req).some((address) => taskOwnedBy(task, address));
}

/** Present tasks with the right fidelity for the caller's authorization.
 *
 * Identity-aware since multi-user: the operator sees everything; a signed-in
 * wallet user sees their OWN tasks in full (owner matches their session
 * address) and everyone else's tasks only as the public projection; an
 * anonymous caller sees only public projections, as before — except that a
 * Treasury Mode visitor sees the runs it sponsored for itself in full. */
export function tasksForCaller(req: Request, tasks: TaskRecord[]): { tasks: TaskRecord[]; redacted: boolean } {
  const identity = callerIdentity(req);
  if (identity.kind === "operator") return { tasks, redacted: false };
  if (identity.kind === "user") {
    const address = identity.address;
    return {
      // Same publicResult carve-out taskForCaller applies: a free preflight
      // is public by construction — a signed-in wallet user must not see it
      // MORE redacted than an anonymous visitor does.
      tasks: tasks.map((t) => (t.publicResult || taskOwnedBy(t, address) ? t : publicTaskView(t))),
      redacted: false,
    };
  }
  // A publicResult task is public by construction (unpaid preflight): it
  // crosses the gate in full. The marker stays fail-closed for the whole
  // anonymous list — it says "you are seeing the public projection scope",
  // even when every record happened to be public (or the list is empty).
  const visitor = treasuryVisitorAddresses(req).length > 0;
  return {
    tasks: tasks.map((t) => (t.publicResult || (visitor && visitorOwns(req, t)) ? t : publicTaskView(t))),
    redacted: !visitor,
  };
}

/** Single-task variant of tasksForCaller. */
export function taskForCaller(req: Request, task: TaskRecord): { task: TaskRecord; redacted: boolean } {
  const identity = callerIdentity(req);
  if (identity.kind === "operator") return { task, redacted: false };
  if (identity.kind === "user" && taskOwnedBy(task, identity.address)) {
    return { task, redacted: false };
  }
  if (identity.kind === "anonymous" && visitorOwns(req, task)) return { task, redacted: false };
  if (task.publicResult) return { task, redacted: false };
  return { task: publicTaskView(task), redacted: true };
}

// ---------------------------------------------------------------------------
// Assurance files (Investigation records) follow the same identity model:
//   operator   — every file in full
//   wallet user— their OWN live files in full, demonstration files in full
//   anonymous  — demonstration files only (fixtures carry no private data,
//                and the workspace must stay reviewable without credentials)
// ---------------------------------------------------------------------------

function investigationVisible(identity: CallerIdentity, inv: Investigation): boolean {
  if (inv.dataMode === "demonstration") return true;
  if (identity.kind === "operator") return true;
  if (identity.kind === "user") return inv.owner?.toLowerCase() === identity.address;
  return false;
}

export function investigationsForCaller(
  req: Request,
  investigations: Investigation[],
): { investigations: Investigation[]; scope: "operator" | "user" | "demonstration" } {
  const identity = callerIdentity(req);
  return {
    investigations: investigations.filter((inv) => investigationVisible(identity, inv)),
    scope: identity.kind === "operator" ? "operator" : identity.kind === "user" ? "user" : "demonstration",
  };
}

/** Single-file variant; null when the caller must not see this file at all. */
export function investigationForCaller(req: Request, inv: Investigation): { inv: Investigation; redacted: boolean } | null {
  const identity = callerIdentity(req);
  if (!investigationVisible(identity, inv)) return null;
  return { inv, redacted: identity.kind === "anonymous" && inv.dataMode !== "demonstration" };
}
