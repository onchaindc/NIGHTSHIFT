/**
 * The follow-up loop (req 4.6): when a Minds capability investigation
 * finishes, the report itself says what is still open — dimensions the free
 * run never purchased, answers carried without independent verification,
 * fields the source did not return. This module derives those open points as
 * questions and fires them at the fleet's OWN keyless specialist miners
 * automatically: a free_miner_ask step whose executor reads the deployment's
 * /api/miner/* endpoints directly (the same receipted, honest-refusing
 * surfaces the Cascade page consumes). $0 by construction; a refusal or a
 * failed read is recorded verbatim, never guessed around.
 *
 * Questions that only a PAID Telegraph ask could answer (dims routed to
 * external network providers) are recorded as PROPOSALS on the parent —
 * never fired — because spend still requires the human approval gate.
 *
 * Execution model (serverless-safe): the child is created and left
 * "executing"; the first opportunistic run happens inside the parent's
 * remaining function window (fire-and-forget). When the window dies first,
 * the child is NOT reaped like an ordinary stalled run (the stall reaper
 * skips followup-labeled records) — the daily scheduler tick re-runs it via
 * recoverStaleFollowUps. One hop deep: a followup child never fires
 * followups of its own.
 */
import { randomUUID } from "node:crypto";

import type { TaskRecord, FreeMinerAskSpec } from "@/lib/engine/types";
import { FOLLOWUP_LABEL, followUpParentLabel } from "@/lib/engine/types";
import { getTask, listTasks, saveTask } from "@/lib/engine/store";
import { CAPABILITIES, type CapabilityDimension } from "@/lib/minds/capabilities";
import { mindBySlug } from "@/lib/minds/registry";
import { NIGHTSHIFT_MINERS } from "@/lib/miner-activity";
import { defaultDeps, runTask, createTask, type EngineDeps } from "@/lib/engine/engine";
import { persistence } from "@/lib/storage";

/** Maximum questions derived per investigation — the loop stays a nudge, not
 *  a flood. */
export const MAX_FOLLOW_UPS = 5;

/** Orphaned followup children younger than this are left alone (the parent's
 *  window may still be running them); past it, the tick re-runs them. */
const STALE_FOLLOWUP_IDLE_MS = 10 * 60_000;

const LEASE_TTL_MS = 10 * 60_000;

/** Step kinds that spend money — a recoverable followup must never carry one
 *  (children are planned free; this is a belt-and-braces re-check). */
const PAID_STEP_KINDS = new Set([
  "capability_ask",
  "intel_ask",
  "telegraph_ask",
  "cross_check",
  "verify_settlement",
]);

/** The capability-run config a parent investigation planned with — carried in
 *  its capability_baseline step target so the follow-up can reuse the SAME
 *  per-dimension inputs verbatim. */
export function parseCapabilityConfig(parent: TaskRecord): { slug: string; mode: string; inputs: Record<string, Record<string, unknown>> } | null {
  const step = (parent.plan ?? []).find((s) => s.kind === "capability_baseline");
  if (!step?.target) return null;
  try {
    const raw = JSON.parse(step.target) as { slug?: unknown; mode?: unknown; inputs?: unknown };
    if (typeof raw.slug !== "string" || (raw.mode !== "free" && raw.mode !== "intel")) return null;
    if (typeof raw.inputs !== "object" || raw.inputs === null || Array.isArray(raw.inputs)) return null;
    return { slug: raw.slug, mode: raw.mode, inputs: raw.inputs as Record<string, Record<string, unknown>> };
  } catch {
    return null;
  }
}

/** Derive the open points a completed investigation itself reported, joined
 *  against the capability matrix and the fleet roster:
 *  - dims routed to one of OUR OWN nightshift-* specialists (keyless,
 *    receipted miner endpoints) → a free miner ask; the free run never
 *    purchased them and the fleet can read them directly;
 *  - dims routed to external network providers → a paid PROPOSAL for the
 *    operator, never fired (spend needs the human gate);
 *  - verified dims and gaps are closed — no follow-up.
 *  Required dimension inputs the parent actually supplied are reused; a dim
 *  whose required inputs are absent is skipped — parameters are never
 *  guessed. Every question cites the dimension that raised it. */
export function deriveFollowUps(parent: TaskRecord): { asks: FreeMinerAskSpec[]; proposals: string[] } {
  const asks: FreeMinerAskSpec[] = [];
  const proposals: string[] = [];
  const report = parent.result?.capabilityReport;
  if (!report) return { asks, proposals };
  const config = parseCapabilityConfig(parent);
  const matrixById = new Map<string, CapabilityDimension>();
  if (config) {
    for (const d of CAPABILITIES[config.slug]?.dimensions ?? []) matrixById.set(d.id, d);
  }
  const seen = new Set<string>();
  for (const dim of report.dimensions) {
    if (asks.length >= MAX_FOLLOW_UPS) break;
    const matrix = matrixById.get(dim.dimension);
    // Gaps are unsupported by design — the gap ledger already says why — and
    // verified dims are closed.
    if (dim.status === "gap" || !matrix || matrix.status === "gap") continue;
    if (dim.status === "verified") continue;
    if (!matrix.intent) continue;
    const provider = matrix.provider;
    const ours = typeof provider === "string" && provider.startsWith("nightshift-");
    if (!ours) {
      proposals.push(
        `${dim.label}: routed to ${provider === "router" ? "the node's router" : `the external provider "${provider ?? "none"}"`} on intent ${matrix.intent} — answering it needs a paid Telegraph ask, which requires the human approval gate.`,
      );
      continue;
    }
    // One of our own miners serves this dimension keylessly. Refuse to ask
    // without the inputs the parent actually supplied.
    const inputs = config?.inputs[dim.dimension] ?? {};
    const params: Record<string, string> = {};
    let missingRequired = false;
    for (const [name, spec] of Object.entries(matrix.params ?? {})) {
      const value = inputs[name];
      if (value === undefined || value === null || String(value).length === 0) {
        if (spec.required) {
          missingRequired = true;
          break;
        }
        continue;
      }
      params[name] = String(value);
    }
    if (missingRequired) continue;
    // Endpoint mapping: the roster is the registered subset; the desk
    // providers (package, domain, site, …) follow the verified convention
    // nightshift-X → /api/miner/X — confirmed against the route tree on
    // 2026-12-27 (all 11 desk routes exist) and against every roster entry.
    const roster = NIGHTSHIFT_MINERS.find((m) => m.slug === provider);
    const endpoint = roster?.endpoint ?? `/api/miner/${provider.slice("nightshift-".length)}`;
    if (!endpoint) continue;
    const hole =
      dim.status === "routable_unverified"
        ? "the free run recorded routing only and never obtained an answer"
        : dim.verificationReason
          ? `the recorded answer is not independently verified (${dim.verificationReason})`
          : dim.missingFields?.length
            ? `the source did not return: ${dim.missingFields.join(", ")}`
            : "the report left this dimension without a verified answer";
    const key = dim.dimension;
    if (seen.has(key)) continue;
    seen.add(key);
    asks.push({
      dimension: dim.dimension,
      label: dim.label,
      minerSlug: provider,
      intent: matrix.intent,
      endpoint,
      params,
      question: `${matrix.requirement} (${hole})`,
    });
  }
  if (asks.length > MAX_FOLLOW_UPS) asks.length = MAX_FOLLOW_UPS;
  return { asks, proposals };
}

export interface FireFollowUpsOutcome {
  parentTaskId: string;
  asks: FreeMinerAskSpec[];
  proposals: string[];
  childTaskId: string | null;
  /** Why nothing was fired, when nothing was. */
  skipped?: string;
}

/**
 * Fire the loop for a completed investigation. NEVER throws and NEVER changes
 * the parent's terminal state — the loop is bookkeeping on top of a finished
 * run, exactly like miner-activity recording. Returns null when the parent
 * does not qualify (not completed, already a followup, no capability plan).
 */
export async function fireFollowUpsQuietly(
  parent: TaskRecord,
  deps: EngineDeps = defaultDeps(),
): Promise<FireFollowUpsOutcome | null> {
  try {
    if (parent.state !== "completed") return { parentTaskId: parent.id, asks: [], proposals: [], childTaskId: null, skipped: `parent is ${parent.state}, not completed` };
    // One hop deep: a followup child never fires followups of its own.
    if (parent.labels?.includes(FOLLOWUP_LABEL)) {
      return { parentTaskId: parent.id, asks: [], proposals: [], childTaskId: null, skipped: "one hop deep — followups never fire followups" };
    }
    if (!parseCapabilityConfig(parent)) {
      return { parentTaskId: parent.id, asks: [], proposals: [], childTaskId: null, skipped: "no capability plan to derive follow-ups from" };
    }
    const { asks, proposals } = deriveFollowUps(parent);
    if (asks.length === 0) {
      // Still record the proposals when there are paid concerns worth a human.
      if (proposals.length) await recordOnParent(parent, [], proposals, null);
      return { parentTaskId: parent.id, asks, proposals, childTaskId: null, skipped: "no keyless open points" };
    }
    const mind = mindBySlug(parseCapabilityConfig(parent)!.slug);
    const goal = `Follow-up asks for "${mind?.name ?? parseCapabilityConfig(parent)!.slug}" after task ${parent.id}: ${asks.map((a) => a.label).join("; ")}`.slice(0, 2_000);
    let child: TaskRecord | null = null;
    try {
      child = await createTask(
        {
          goal,
          plan: [
            {
              id: "followup-miner-asks",
              kind: "free_miner_ask",
              target: JSON.stringify(asks),
              description: `Fire ${asks.length} follow-up question(s) at the deployment's own keyless specialist miners ($0, read-only; honest refusals recorded verbatim)`,
            },
            {
              id: "followup-verify",
              kind: "verify_evidence",
              description: "Check every success criterion against the recorded miner-ask evidence before completing",
            },
          ],
          criteria: {
            primaryVerifiedAgainstNodeSignal: false,
            answerSane: true,
            answerMaxAgeSeconds: 0,
            ownPaymentSettledOnChain: false,
            reconcileLedgerEntries: false,
            goalIntent: "information",
            primarySource: "free",
            freeMinerAsk: true,
          },
          mode: "free",
          requiresApproval: false,
          origin: parent.origin,
          spendLimitUsdCents: 100,
        },
        deps,
      );
      child.labels = [FOLLOWUP_LABEL, followUpParentLabel(parent.id)];
      await saveTask(child);
    } catch (err) {
      console.error("followup child creation failed:", err);
      await recordOnParent(parent, asks, [...proposals, `the automatic follow-up task could not be created: ${err instanceof Error ? err.message : String(err)}`], null);
      return { parentTaskId: parent.id, asks, proposals, childTaskId: null, skipped: "child creation failed" };
    }
    await recordOnParent(parent, asks, proposals, child.id);
    // Opportunistic run inside whatever window is left. Fire-and-forget: the
    // daily tick re-runs the child if this window dies first (the stall
    // reaper skips followup-labeled records for exactly this reason).
    void runTask(child.id, deps).catch((err) => {
      console.error(`followup child ${child!.id} run failed (tick will recover):`, err);
    });
    return { parentTaskId: parent.id, asks, proposals, childTaskId: child.id };
  } catch (err) {
    console.error("followup loop failed (parent completion is unaffected):", err);
    return null;
  }
}

async function recordOnParent(parent: TaskRecord, asks: FreeMinerAskSpec[], proposals: string[], childTaskId: string | null): Promise<void> {
  const parts: string[] = [];
  if (asks.length) {
    parts.push(`${asks.length} keyless open point(s) fired at the fleet's own miners: ${asks.map((a) => `${a.label} → ${a.minerSlug}`).join("; ")}`);
  }
  if (proposals.length) {
    parts.push(`${proposals.length} paid proposal(s) recorded for the operator: ${proposals.join(" | ")}`);
  }
  if (childTaskId) parts.push(`followup task ${childTaskId} created (free miner asks, $0)`);
  if (!parts.length) return;
  parent.events.push({
    id: randomUUID(),
    ts: Date.now(),
    type: "followups_fired",
    message: `Follow-up loop: ${parts.join(" — ")}`,
  });
  await saveTask(parent);
}

/** The daily tick's backstop: re-run orphaned followup children. A child whose
 *  parent's window died before the opportunistic run finished stays "executing"
 *  with no live lease; the stall reaper deliberately skips it, and this re-runs
 *  it with a fresh window. Lease-guarded so overlapping ticks never double-run. */
export async function recoverStaleFollowUps(
  options: { idleMs?: number; now?: number; deps?: EngineDeps; max?: number } = {},
): Promise<{ recovered: string[]; considered: number }> {
  const idleMs = options.idleMs ?? STALE_FOLLOWUP_IDLE_MS;
  const now = options.now ?? Date.now();
  const deps = options.deps ?? defaultDeps();
  const max = options.max ?? 3;
  const tasks = await listTasks();
  const candidates = tasks.filter((t) => {
    if (!t.labels?.includes(FOLLOWUP_LABEL)) return false;
    if (t.state !== "executing") return false;
    if ((t.plan ?? []).some((s) => PAID_STEP_KINDS.has(s.kind))) return false;
    return now - t.updatedAt > idleMs;
  });
  const recovered: string[] = [];
  for (const t of candidates.slice(0, max)) {
    const release = await persistence().acquireLease(`task-${t.id}`, LEASE_TTL_MS);
    if (!release) continue; // another worker holds this one
    try {
      const fresh = await getTask(t.id);
      if (!fresh || fresh.state !== "executing" || !fresh.labels?.includes(FOLLOWUP_LABEL)) continue;
      console.log(`followup recovery: re-running orphaned followup task ${fresh.id} (idle ${Math.round((now - fresh.updatedAt) / 1000)}s)`);
      await runTask(fresh.id, deps);
      recovered.push(fresh.id);
    } catch (err) {
      console.error(`followup recovery: re-run failed for task ${t.id}:`, err);
    } finally {
      await release();
    }
  }
  return { recovered, considered: tasks.length };
}

/** All followup children of one parent, newest first (route read path). */
export async function listFollowUpChildren(parentId: string): Promise<TaskRecord[]> {
  const tasks = await listTasks();
  return tasks
    .filter((t) => t.labels?.includes(followUpParentLabel(parentId)))
    .sort((a, b) => b.createdAt - a.createdAt);
}
