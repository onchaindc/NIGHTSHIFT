"use client";

import type { ExecutionEvent, TaskRecord } from "@/lib/engine/types";
import { humanize } from "@/lib/ui/humanize";
// money/timeOf live in the shared server-safe formatter (see lib/ui/format):
// server components must never call a VALUE imported from this client module.
import { money, timeOf } from "@/lib/ui/format";
import { Check, CircleAlert, CircleHelp, CirclePause, CircleSlash, LoaderCircle, Circle, ShieldCheck } from "lucide-react";
import type { LucideIcon } from "lucide-react";

/**
 * Shared task UI: status vocabulary, evidence, activity log, outcome blocks.
 * Used by the Overview, Operations, Approvals, Work History, and Task Details
 * views so every screen presents the same state in the same words. All data
 * comes from the task engine; nothing is invented here.
 */

export const AUDIT_LABEL = "audit-rehearsal"; // keep in sync with scripts/tag-audit-records.mjs

export type Tone = "neutral" | "info" | "good" | "bad";

export const STATUS: Record<TaskRecord["state"], { label: string; icon: LucideIcon; tone: Tone }> = {
  created: { label: "Queued", icon: Circle, tone: "neutral" },
  planning: { label: "Planning", icon: LoaderCircle, tone: "info" },
  awaiting_approval: { label: "Needs approval", icon: CircleHelp, tone: "info" },
  executing: { label: "Working", icon: LoaderCircle, tone: "info" },
  verifying: { label: "Verifying", icon: LoaderCircle, tone: "info" },
  completed: { label: "Completed", icon: Check, tone: "good" },
  failed: { label: "Failed", icon: CircleAlert, tone: "bad" },
  rejected: { label: "Rejected", icon: CircleSlash, tone: "neutral" },
  blocked: { label: "Blocked", icon: CirclePause, tone: "bad" },
};

export const TONE_CHIP: Record<Tone, string> = {
  neutral: "text-ink-soft border-edge bg-panel-2",
  info: "text-blue border-blue/40 bg-blue/10",
  good: "text-teal border-teal/40 bg-teal/10",
  bad: "text-risk border-risk/40 bg-risk/10",
};

/** Activity-feed vocabulary: event type → short, truthful chip label + tone. */
const FEED_TYPE: Partial<Record<ExecutionEvent["type"], { label: string; tone: Tone }>> = {
  goal_accepted: { label: "goal", tone: "neutral" },
  plan_created: { label: "plan", tone: "neutral" },
  criteria_defined: { label: "criteria", tone: "neutral" },
  approval_required: { label: "approval", tone: "info" },
  plan_approved: { label: "approved", tone: "good" },
  plan_rejected: { label: "rejected", tone: "neutral" },
  step_started: { label: "action", tone: "info" },
  step_succeeded: { label: "action", tone: "good" },
  step_failed: { label: "error", tone: "bad" },
  step_retried: { label: "retry", tone: "info" },
  recovery_selected: { label: "recovery", tone: "info" },
  action_started: { label: "action", tone: "info" },
  permission_denied: { label: "denied", tone: "bad" },
  spend_denied: { label: "budget", tone: "bad" },
  spend_recorded: { label: "cost", tone: "good" },
  telegraph_challenge: { label: "price", tone: "info" },
  verification_started: { label: "verify", tone: "info" },
  verification_passed: { label: "verified", tone: "good" },
  criteria_failed: { label: "failed", tone: "bad" },
  criteria_check_passed: { label: "verified", tone: "good" },
  task_completed: { label: "completion", tone: "good" },
  task_failed: { label: "error", tone: "bad" },
  task_blocked: { label: "blocked", tone: "bad" },
  repo_intel_scope: { label: "scope", tone: "info" },
  repo_intel_finding: { label: "finding", tone: "info" },
};

export function feedType(type: ExecutionEvent["type"]): { label: string; tone: Tone } {
  return FEED_TYPE[type] ?? { label: type, tone: "neutral" };
}

export function isLive(s: TaskRecord["state"]) {
  return s === "planning" || s === "executing" || s === "verifying";
}

export function isOpen(s: TaskRecord["state"]) {
  return isLive(s) || s === "awaiting_approval";
}

export function isTestRun(t: TaskRecord) {
  return (t.labels ?? []).includes(AUDIT_LABEL);
}

// money() and timeOf() moved to @/lib/ui/format — taskParts is a "use client"
// module, and a server component importing a VALUE from a client module gets
// an opaque client reference that throws when called during SSR (the Overview
// activity builder died on exactly that). Client-side consumers keep working
// through these re-exports; server-side consumers must import the shared
// module directly.
export { money, timeOf } from "@/lib/ui/format";

export function clockOf(ts: number) {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function cleanReason(e: string) {
  return e.replace(/^(blocked|failed): /, "");
}

export function compactAnswer(summary: string) {
  // The engine summary starts with a miner status line, then the answer.
  const payload = summary.split("\n").slice(1).join("\n").trim();
  return payload.length > 500 ? payload.slice(0, 500) + "… (the rest is in the activity log)" : payload;
}

export function StatusChip({ state }: { state: TaskRecord["state"] }) {
  const st = STATUS[state] ?? STATUS.created;
  const Icon = st.icon;
  const spins = isLive(state);
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-sm border px-2 py-0.5 text-[11px] font-medium ${TONE_CHIP[st.tone]}`}>
      <Icon aria-hidden size={11} strokeWidth={2.2} className={spins ? "motion-safe:animate-spin" : ""} />
      {st.label}
      {spins && <DotPing />}
    </span>
  );
}

function DotPing() {
  return (
    <span className="relative ml-0.5 inline-flex h-1.5 w-1.5">
      <span className="absolute inline-flex h-full w-full rounded-full bg-current opacity-50 motion-safe:animate-ping" />
      <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-current" />
    </span>
  );
}

export function FeedChip({ type }: { type: ExecutionEvent["type"] }) {
  const ft = feedType(type);
  return (
    <span className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[10.5px] font-medium tabular ${TONE_CHIP[ft.tone]}`}>
      <span aria-hidden className="inline-block h-1 w-1 rounded-full bg-current" />
      {ft.label}
    </span>
  );
}

/** Execution phases computed from the real event log (never guessed). */
export function phaseState(task: TaskRecord) {
  const has = (type: ExecutionEvent["type"]) => task.events.some((e) => e.type === type);
  const plan = has("plan_created");
  const buy = has("step_started") || has("action_started");
  const paid = has("spend_recorded");
  const verified = has("verification_passed");
  const stopped = task.state === "failed" || task.state === "blocked" || task.state === "rejected";
  return { plan, buy, paid, verified, stopped };
}

export function EvidenceList({ evidence }: { evidence: NonNullable<TaskRecord["result"]>["evidence"] }) {
  return (
    <table className="w-full">
      <tbody>
        {evidence.map((ev, i) => (
          <tr key={i}>
            <td className="py-1.5 pr-3 align-top text-[12px] text-ink-soft">
              {ev.kind === "telegraph_signal" && "Purchased answer"}
              {ev.kind === "telegraph_receipt" && "Payment receipt"}
              {ev.kind === "on_chain_settlement" && "Settlement on chain"}
              {ev.kind === "chain_gas_crosscheck" && "Independent check"}
              {ev.kind === "chain_read" && "Live chain read"}
              {ev.kind === "public_source_lookup" && "Public source"}
              {ev.kind === "watch_finding" && `Source read: ${ev.sourceLabel}`}
              {ev.kind === "repo_intel" && `Repository finding: ${ev.findingTitle}`}
            </td>
            <td className="break-all py-1.5 tabular text-[11px] leading-relaxed text-ink-faint">
              {ev.kind === "public_source_lookup" && (
                <>
                  {ev.asset} price {money(ev.priceUsd)}, read {new Date(ev.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} from{" "}
                  <a href={ev.url} target="_blank" rel="noopener noreferrer" className="text-blue hover:underline underline-offset-2">
                    {ev.url.replace(/^https:\/\//, "").split("?")[0]}
                  </a>
                </>
              )}
              {ev.kind === "chain_read" && (
                <>
                  {ev.chain} gas {ev.gasPriceGwei.toFixed(6)} gwei from{" "}
                  <a href={ev.rpcUrl} target="_blank" rel="noopener noreferrer" className="text-blue hover:underline underline-offset-2">
                    {ev.rpcUrl.replace(/^https:\/\//, "")}
                  </a>
                </>
              )}
              {ev.kind === "telegraph_signal" && ev.signalHash}
              {ev.kind === "telegraph_receipt" && (
                <>
                  {ev.receiptHash}
                  {ev.txHash ? `, tx ${ev.txHash}` : ""}, charged {money(ev.amountUsdCents)}
                </>
              )}
              {ev.kind === "on_chain_settlement" && `${ev.txHash}, status ${ev.status}, block ${ev.blockNumber} (${ev.rpcUrl})`}
              {ev.kind === "chain_gas_crosscheck" &&
                `${ev.answerGasGwei} gwei purchased vs ${ev.chainGasGwei.toFixed(6)} gwei from our own node read on ${ev.chain}, agreed: ${ev.agreed ? "yes" : "no"} (${ev.rpcUrl})`}
              {ev.kind === "watch_finding" &&
                `${ev.findingKind} from a real source read, confidence ${ev.confidence}${ev.corroboratedBy?.length ? `, corroborated by ${ev.corroboratedBy.join(", ")}` : ""}${ev.url ? `, source: ${ev.url}` : ""}`}
              {ev.kind === "repo_intel" &&
                `${ev.severity.toUpperCase()} · ${ev.category} · evidence: ${ev.evidence.slice(0, 3).join("; ")}${ev.url ? `, source: ${ev.url}` : ""}`}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Disclose({ title, meta, children }: { title: string; meta?: string; children: React.ReactNode }) {
  return (
    <details className="x-disc group rounded-md border border-edge bg-panel-2">
      <summary className="flex cursor-pointer select-none items-center justify-between px-3.5 py-2.5 text-[13px] text-ink-soft transition hover:text-ink">
        {title}
        <span className="flex items-center gap-2">
          {meta && <span className="tabular text-[11px] text-ink-faint">{meta}</span>}
          <span aria-hidden className="x-chev" />
        </span>
      </summary>
      <div className="border-t border-edge px-3.5 py-3">{children}</div>
    </details>
  );
}

export function ActivityLog({ events }: { events: ExecutionEvent[] }) {
  return (
    <ol>
      {[...events].reverse().map((e) => (
        <li key={e.id} className="flex items-start gap-2.5 py-1.5">
          <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-ink-faint" aria-hidden />
          <span className="mt-0.5 shrink-0 tabular text-[10.5px] text-ink-faint">
            {clockOf(e.ts)}
          </span>
          <span className="text-[12.5px] leading-snug text-ink-soft">{humanize(e.message)}</span>
        </li>
      ))}
    </ol>
  );
}

export function OutcomeBlock({ task }: { task: TaskRecord }) {  const done = task.state === "completed" && task.result;
  if (done) {
    // Free answers carry real content on their first line (gas figure, price);
    // paid answers open with a miner attribution line that is not the answer;
    // watch results open with the honest outcome statement ("INVESTIGATION
    // COMPLETED…" / "NO CHANGES DETECTED…"), which is the report's verdict.
    const isFreeResult =
      task.result!.evidence.some(
        (ev) => ev.kind === "chain_read" || ev.kind === "public_source_lookup" || ev.kind === "watch_finding" || ev.kind === "repo_intel",
      );
    const isWatchResult = task.result!.evidence.some((ev) => ev.kind === "watch_finding" || ev.kind === "repo_intel");
    const summaryLines = task.result!.summary.split("\n");
    return (
      <div className="rounded-md border border-teal/30 bg-teal/5 p-4">
        <p className="mb-1.5 text-[13px] text-ink-soft">{humanize(summaryLines[0])}</p>
        <pre className="whitespace-pre-wrap tabular text-[12.5px] leading-relaxed text-ink">
          {humanize(isFreeResult ? summaryLines.slice(1).join("\n") || "" : compactAnswer(task.result!.summary))}
        </pre>
        {isWatchResult && task.result!.repoReport && (
          <div className="mt-3 border-t border-teal/20 pt-3">
            <p className="x-label mb-2">Top findings</p>
            <ul className="space-y-2">
              {task.result!.repoReport.findings.slice(0, 5).map((f) => (
                <li key={f.id} className="text-[12.5px] leading-snug text-ink-soft">
                  <span className="font-semibold tabular uppercase">[{f.severity}]</span> {f.title}
                  {f.evidenceUrl && (
                    <>
                      {" "}
                      <a href={f.evidenceUrl} target="_blank" rel="noopener noreferrer" className="text-blue hover:underline underline-offset-2">
                        evidence ↗
                      </a>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }
  if (task.state === "failed") {
    return (
      <div className="rounded-md border border-risk/30 bg-risk/5 p-4">
        <p className="text-[14px] leading-relaxed text-ink">The goal was not met, so nothing is claimed.</p>
        {task.error && <p className="mt-1.5 text-[13px] leading-relaxed text-ink-soft">{humanize(cleanReason(task.error))}</p>}
      </div>
    );
  }
  if (task.state === "blocked") {
    return (
      <div className="rounded-md border border-risk/30 bg-risk/5 p-4">
        <p className="text-[14px] leading-relaxed text-ink">Stopped before it could finish. Nothing was charged.</p>
        {task.error && <p className="mt-1.5 text-[13px] leading-relaxed text-ink-soft">{humanize(cleanReason(task.error))}</p>}
      </div>
    );
  }
  if (task.state === "rejected") {
    return <p className="text-[14px] leading-relaxed text-ink-soft">You rejected the plan. Nothing happened and nothing was charged.</p>;
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Compact status primitives — the shared vocabulary for warnings,
 * confirmations and process states. The rule they enforce: status never
 * buys vertical space it does not need. One row where one row suffices,
 * details on demand, and in-flight states float as a pill instead of
 * stacking another full-width block.
 * ------------------------------------------------------------------ */

export type BannerTone = "neutral" | "info" | "good" | "warn" | "bad";

const BANNER_BOX: Record<BannerTone, string> = {
  neutral: "border-edge bg-panel-2 text-ink-soft",
  info: "border-blue/40 bg-blue/10 text-blue",
  good: "border-teal/40 bg-teal/10 text-teal",
  warn: "border-amber/40 bg-amber-soft/50 text-amber-deep",
  bad: "border-risk/40 bg-risk/10 text-risk",
};

/**
 * One-row banner: icon + title on the first line, optional short detail on
 * the next, optional action pinned right. Replaces the hand-rolled
 * `rounded-lg border px-3.5 py-2.5` blocks every surface used to build.
 */
export function SlimBanner({
  tone = "neutral",
  icon: Icon,
  title,
  detail,
  action,
  children,
  className = "",
  role = "status",
}: {
  tone?: BannerTone;
  icon?: LucideIcon;
  title: React.ReactNode;
  detail?: React.ReactNode;
  /** A compact action pinned to the right edge of the row. */
  action?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  /** "alert" for genuine warnings, "status" (default) for progress. */
  role?: "status" | "alert";
}) {
  return (
    <div className={`rounded-lg border px-3 py-2 ${BANNER_BOX[tone]} ${className}`} role={role}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {Icon && <Icon aria-hidden size={13} className="shrink-0" />}
        <p className="min-w-0 flex-1 text-[12px] font-medium leading-snug">{title}</p>
        {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
      </div>
      {detail && <p className="mt-1 pr-1 text-[11.5px] leading-relaxed opacity-90">{detail}</p>}
      {children}
    </div>
  );
}

/**
 * The shared phase headline card — the one state-first block every run and
 * job view opens with. Extracted from the duplicated TONE_CARD maps (buyer
 * job panel, minds run flow) so the tone language stays identical everywhere.
 */
export type HeadlineTone = "working" | "attention" | "done" | "failed" | "stopped";

export const HEADLINE_BOX: Record<HeadlineTone, string> = {
  working: "border-teal/30 bg-teal/5",
  attention: "border-amber/40 bg-amber-soft/40",
  done: "border-teal/30 bg-teal/5",
  failed: "border-risk/30 bg-risk/5",
  stopped: "border-edge bg-panel-2",
};

export function HeadlineCard({
  tone,
  title,
  sub,
  children,
  className = "",
}: {
  tone: HeadlineTone;
  title: React.ReactNode;
  sub?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`rounded-lg border px-3.5 py-3 ${HEADLINE_BOX[tone]} ${className}`} role="status">
      <p className="flex items-center gap-2 text-[14px] font-medium leading-snug text-ink">
        {tone === "working" && <LoaderCircle size={15} aria-hidden className="shrink-0 animate-spin text-teal" />}
        {tone === "attention" && <ShieldCheck size={15} aria-hidden className="shrink-0 text-amber-deep" />}
        {tone === "done" && <Check size={15} aria-hidden className="shrink-0 text-teal" />}
        {tone === "failed" && <CircleAlert size={15} aria-hidden className="shrink-0 text-risk" />}
        {title}
      </p>
      {sub && <p className="mt-1 text-[12px] leading-relaxed text-ink-soft break-words [overflow-wrap:anywhere]">{sub}</p>}
      {children && <div className="mt-2.5 flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/**
 * In-flight state as a floating pill: fixed to the viewport corner, so a
 * running process costs the layout zero rows. The surfaces that used to
 * render a full-width "Building the report…" block render this instead.
 */
export function ProcessPill({ label, note }: { label: string; note?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-16 right-4 z-40 flex max-w-[min(20rem,calc(100vw-2rem))] items-center gap-2 rounded-[6px] border border-teal/40 bg-panel px-3.5 py-2 shadow-lg shadow-black/5 sm:bottom-5"
    >
      <LoaderCircle size={14} aria-hidden className="shrink-0 motion-safe:animate-spin text-teal" />
      <span className="truncate text-[12px] font-medium text-ink">{label}</span>
      {note && <span className="hidden truncate text-[11px] text-ink-faint sm:inline">{note}</span>}
      <span className="relative ml-0.5 inline-flex h-1.5 w-1.5 shrink-0">
        <span className="absolute inline-flex h-full w-full rounded-full bg-teal opacity-50 motion-safe:animate-ping" />
        <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-teal" />
      </span>
    </div>
  );
}
