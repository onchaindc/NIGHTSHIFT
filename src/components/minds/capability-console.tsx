"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ChevronDown,
  CircleAlert,
  Loader2,
  Radio,
  ShieldCheck,
} from "lucide-react";

import type { TaskRecord } from "@/lib/engine/types";
import { vibrate } from "@/lib/haptics";
import { useRunWatchdog } from "@/components/minds/run-watchdog";
import { openTaskStream } from "@/components/minds/task-stream";
import { REPORT_STATUS_DOT } from "@/components/minds/status-chip";
import RunFlow, { fmtUsd } from "@/components/minds/run-flow";
import { SampleFill } from "@/components/sample-fill";
import { WalletSignIn, paidRunsOpen, sessionOwnsRun, type SessionState } from "@/components/wallet-sign-in";
import type { CapabilityReport } from "@/lib/minds/capability-runner";

/**
 * The shared capability console — the same visual arrangement as the Bitcoin
 * Mining Intelligence page, generic over any Mind's verified matrix:
 *
 *   inputs (compact) → run mode → the RunFlow panel (a five-stage tracker,
 *   one plain-language headline per state, the state's action up front,
 *   warnings as banners) → a plain-language capability report → operator
 *   access
 *
 * Honesty rules carried over from the flagship: a free preflight prices the
 * routes and records gaps; a paid run is one attempt per dimension behind the
 * human approval gate; nothing here rewrites a Mind's catalogue status.
 * Machine evidence (intents, providers, hashes) is available but collapsed —
 * the page speaks to the reader, the audit trail is one click away.
 */

export interface ConsoleParamView {
  name: string;
  required: boolean;
  description: string;
  sample?: string | number;
}

export interface ConsoleDimensionView {
  id: string;
  label: string;
  requirement: string;
  status: "verified" | "partial" | "gap";
  intent?: string;
  provider?: string;
  priceUsdCents?: number;
  params: ConsoleParamView[];
}

export interface CapabilityConsoleProps {
  slug: string;
  name: string;
  /** The catalogue status of the owning Mind — the console never changes it. */
  mindStatus: "available" | "in_development" | "planned";
  ceilingUsdCents: number;
  dimensions: ConsoleDimensionView[];
  probedAt?: string;
}

type Session = "loading" | "anonymous" | "user" | "visitor" | "operator" | "unavailable";

const TERMINAL = new Set(["completed", "failed", "rejected", "blocked"]);

const REPORT_STATUS_TONE: Record<string, string> = {
  verified: "x-tag x-tag-teal",
  recorded: "x-tag x-tag-amber",
  unverified: "x-tag x-tag-risk",
  routable_unverified: "x-tag x-tag-muted",
  gap: "x-tag x-tag-muted",
};

/** Reader-facing status words; the machine label stays in the evidence drawer. */
const REPORT_STATUS_LABEL: Record<string, string> = {
  verified: "Answer verified",
  recorded: "Answer recorded",
  unverified: "Could not verify",
  routable_unverified: "Priced, not purchased",
  gap: "Unsupported",
};

function sessionMode(body: unknown): Session {
  if (!body || typeof body !== "object") return "unavailable";
  const mode = (body as { mode?: unknown }).mode;
  // "user" (wallet session) and "operator" both unlock the paid path.
  return mode === "operator" ? "operator" : mode === "user" ? "user" : mode === "anonymous" ? "anonymous" : "unavailable";
}

function shortHash(hash: string | undefined): string {
  return hash ? `${hash.slice(0, 10)}…${hash.slice(-6)}` : "—";
}

/** vessels_waiting → "Vessels waiting" */
function humanizeKey(key: string): string {
  const spaced = key.replace(/_/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Reader-friendly values; null drops the row entirely. */
function humanizeValue(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") {
    return Number.isInteger(v) ? v.toLocaleString("en-US") : String(Math.round(v * 1000) / 1000);
  }
  if (typeof v === "object") return null; // nested structures stay in raw evidence
  const s = String(v);
  return s.length > 120 ? `${s.slice(0, 120)}…` : s;
}

/** "verified against the node signal; Independent re-derivation matches: keccak…" → "Independently re-derived against the node signal." */
function plainDetail(status: string, detail: string): string {
  if (status === "verified") return "Live answer, independently re-derived against the node signal.";
  if (status === "recorded") return "The provider returned an answer; verification could not confirm it end to end.";
  if (status === "unverified") return "The provider returned an answer that failed verification. Treat as unconfirmed.";
  if (status === "routable_unverified") return "Route priced live; no answer was purchased on this run.";
  return detail;
}

function friendlyError(status: number, detail?: string): string {
  if (status === 401) return "The session was not accepted. Sign in with your wallet and retry.";
  return detail || `The request failed (HTTP ${status}).`;
}

export default function CapabilityConsole({ slug, name, mindStatus, ceilingUsdCents, dimensions, probedAt }: CapabilityConsoleProps) {
  const routable = dimensions.filter((d) => d.status !== "gap");
  const [inputs, setInputs] = useState<Record<string, Record<string, string>>>(() =>
    Object.fromEntries(routable.map((d) => [d.id, Object.fromEntries(d.params.map((p) => [p.name, ""]))])),
  );
  const [mode, setMode] = useState<"free" | "intel">("free");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [task, setTask] = useState<TaskRecord | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [redacted, setRedacted] = useState(false);
  // Last state seen by the poller — haptics fire only on transitions.
  const prevStateRef = useRef<TaskRecord["state"] | null>(null);
  const [session, setSession] = useState<Session>("loading");
  const [sessionAddress, setSessionAddress] = useState<string | null>(null);
  const [acting, setActing] = useState<"approve" | "reject" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Paid runs are open to the operator, a signed-in wallet, or — under
  // Treasury Mode — a visitor with no wallet (the treasury sponsors it).
  const signedIn = paidRunsOpen(session);
  const [payments, setPayments] = useState<SessionState["payments"]>(undefined);
  // Sponsored = the treasury pays and no approval step follows (the operator
  // keeps the approval gate for its own runs).
  const sponsored = session !== "operator" && payments === "treasury";
  // Approval authority: the operator, or the wallet / visitor that owns THIS
  // run. The server enforces the same rule; this keeps the UI honest up front.
  const canAct = sessionOwnsRun(session, sessionAddress, task?.owner);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const approveGraceUntil = useRef(0);
  const topRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const reportRef = useRef<HTMLDivElement>(null);
  const opsRef = useRef<HTMLDetailsElement>(null);

  // WalletSignIn reports the session it loads (wallet user, operator, or
  // anonymous); both unlock the paid path, anonymous keeps the public view.
  const handleSession = useCallback((next: SessionState) => {
    setSession(
      next.mode === "operator"
        ? "operator"
        : next.mode === "user"
          ? "user"
          : next.mode === "visitor"
            ? "visitor"
            : next.mode === "unavailable"
              ? "unavailable"
              : next.mode === "loading"
                ? "loading"
                : "anonymous",
    );
    setSessionAddress(next.address ?? null);
    setPayments(next.payments);
  }, []);

  useEffect(() => {
    if (mode === "intel" && session === "anonymous") {
      if (opsRef.current) opsRef.current.open = true;
    }
  }, [mode, session]);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const apply = useCallback(
    (body: { task?: TaskRecord; redacted?: boolean }) => {
      if (!body.task) return;
        if (body.task.state === "awaiting_approval" && Date.now() < approveGraceUntil.current) {
          setTask({ ...body.task, state: "executing" });
          setRedacted(!!body.redacted);
          return;
        }
        setTask(body.task);
        setRedacted(!!body.redacted);
        const prev = prevStateRef.current;
        if (prev && prev !== body.task.state) {
          // Haptic milestones on the run console: result ready, failure, and
          // the approval gate needing the human. Transitions only.
          if (body.task.state === "completed") vibrate("success");
          else if (body.task.state === "failed" || body.task.state === "blocked") vibrate("error");
          else if (body.task.state === "awaiting_approval") vibrate("notify");
          // The flow follows the reader: the approval gate and the finished
          // report scroll into view on their transitions, so the state that
          // needs a decision is never sitting below the fold.
          const to = body.task.state;
          setTimeout(() => {
            if (to === "awaiting_approval") flowRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
            else if (to === "completed") (body.redacted ? flowRef : reportRef).current?.scrollIntoView({ behavior: "smooth", block: "start" });
          }, 120);
        }
        prevStateRef.current = body.task.state;
      if (TERMINAL.has(body.task.state)) stopPolling();
    },
    [stopPolling],
  );

  const load = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(`/api/tasks/${encodeURIComponent(id)}`, { cache: "no-store", signal: AbortSignal.timeout(65_000) });
        if (!res.ok) return;
        apply((await res.json()) as { task?: TaskRecord; redacted?: boolean });
      } catch {
        /* transient; next poll retries */
      }
    },
    [apply],
  );

  // SSE live stream: near-instant updates. The 3s poll remains as the
  // fallback; both paths funnel through the same apply() (idempotent —
  // haptic transitions are deduped by the prev-state ref).
  useEffect(() => {
    if (!taskId) return;
    return openTaskStream(taskId, (body) => apply(body as { task?: TaskRecord; redacted?: boolean }));
  }, [taskId, apply]);

  const poll = useCallback(
    (id: string) => {
      stopPolling();
      void load(id);
      pollRef.current = setInterval(() => void load(id), 5000);
    },
    [load, stopPolling],
  );

  useEffect(() => {
    const id = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("task");
    if (id) {
      setTaskId(id);
      poll(id);
    }
    return () => stopPolling();
  }, [poll, stopPolling]);

  const writeUrl = (id: string | null) => {
    if (typeof window === "undefined") return;
    const url = id ? `/minds/${slug}?task=${encodeURIComponent(id)}` : `/minds/${slug}`;
    window.history.replaceState(null, "", url);
  };

  const [resuming, setResuming] = useState(false);
  // Back to a clean slate: a dead run must not leave its machinery on the
  // page — clear the record, clear the URL, put the reader back at the inputs.
  const runAgain = useCallback(() => {
    stopPolling();
    setTask(null);
    setTaskId(null);
    setRedacted(false);
    setError(null);
    setActionError(null);
    prevStateRef.current = null;
    writeUrl(null);
    topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [stopPolling]);

  const resumeRun = useCallback(async () => {
    if (!taskId || resuming) return;
    setResuming(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/resume`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(70_000),
      });
      const body = (await res.json()) as { task?: TaskRecord; error?: string };
      if (!res.ok || !body.task) {
        setActionError(body.error ?? "resume failed; re-run the investigation instead");
        return;
      }
      prevStateRef.current = body.task.state;
      setTask(body.task);
      setTaskId(body.task.id);
      writeUrl(body.task.id);
      poll(body.task.id);
    } catch {
      setActionError("resume failed; re-run the investigation instead");
    } finally {
      setResuming(false);
    }
  }, [taskId, resuming, poll, writeUrl]);

  const fillSamples = () => {
    setInputs(
      Object.fromEntries(
        routable.map((d) => [
          d.id,
          Object.fromEntries(d.params.map((p) => [p.name, p.sample !== undefined ? String(p.sample) : inputs[d.id]?.[p.name] ?? ""])),
        ]),
      ),
    );
  };

  const start = useCallback(async () => {
    setStarting(true);
    setError(null);
    setActionError(null);
    stopPolling();
    setTask(null);
    setTaskId(null);
    setRedacted(false);
    writeUrl(null);
    try {
      const res = await fetch(`/api/minds/${encodeURIComponent(slug)}/investigate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(70_000),
        body: JSON.stringify({
          mode,
          inputs: Object.fromEntries(
            routable.map((d) => [
              d.id,
              Object.fromEntries(Object.entries(inputs[d.id] ?? {}).filter(([, v]) => v.trim() !== "")),
            ]),
          ),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { task?: TaskRecord; error?: string };
      if (!res.ok || !body.task) {
        if (res.status === 401) setSession("anonymous");
        setError(friendlyError(res.status, body.error));
        return;
      }
      setTask(body.task);
      setTaskId(body.task.id);
      writeUrl(body.task.id);
      poll(body.task.id);
      setTimeout(() => flowRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
    } catch {
      setError(friendlyError(0));
    } finally {
      setStarting(false);
    }
  }, [slug, mode, inputs, poll, stopPolling]);

  const act = useCallback(
    async (action: "approve" | "reject") => {
      if (!taskId) return;
      setActing(action);
      setActionError(null);
      try {
        const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/action`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          setActionError(friendlyError(res.status, body.error));
          if (res.status === 401) setSession("anonymous");
          return;
        }
        if (action === "approve") {
          approveGraceUntil.current = Date.now() + 8000;
          setTask((t) => (t ? { ...t, state: "executing" } : t));
          poll(taskId);
        } else {
          stopPolling();
          await load(taskId);
        }
      } catch {
        setActionError(friendlyError(0));
      } finally {
        setActing(null);
      }
    },
    [taskId, poll, load, stopPolling],
  );

  const state = task?.state ?? null;
  const running = state === "created" || state === "planning" || state === "executing" || state === "verifying";
  const watchdog = useRunWatchdog(task);
  const report = task?.result?.capabilityReport as CapabilityReport | undefined;
  const answers = report ? report.counts.verified + report.counts.recorded + report.counts.unverified : 0;
  const priced = report ? report.counts.routable_unverified : 0;

  // The operator-access drawer doubles as the sign-in target: every "sign in
  // to act" affordance on the page opens and scrolls to it.
  const openOperatorAccess = useCallback(() => {
    if (opsRef.current) {
      opsRef.current.open = true;
      opsRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, []);

  return (
    <div className="mt-8 space-y-5">
      {/* The run console */}
      <section ref={topRef} className="x-card overflow-hidden" aria-labelledby="cap-console">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge px-4 py-3 sm:px-5">
          <p className="x-label !mt-0" id="cap-console">Run an investigation</p>
          <span className="text-[11px] text-ink-faint">
            {routable.length} routes · free preflight open · paid ceiling {fmtUsd(ceilingUsdCents / 100)}
          </span>
        </div>
        <div className="space-y-4 px-4 py-4 sm:px-5">
          {routable.length > 0 ? (
            <div className="space-y-3.5">
              {routable.map((d) => (
                <div key={d.id}>
                  <p className="text-[10.5px] uppercase tracking-[0.1em] text-ink-faint">
                    {d.label}
                    <span className="ml-2 normal-case tracking-normal text-ink-faint/80">{fmtUsd((d.priceUsdCents ?? 1) / 100)}</span>
                  </p>
                  <div className="mt-1.5 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                    {d.params.map((p) => (
                      <input
                        key={p.name}
                        value={inputs[d.id]?.[p.name] ?? ""}
                        onChange={(e) =>
                          setInputs((prev) => ({ ...prev, [d.id]: { ...prev[d.id], [p.name]: e.target.value } }))
                        }
                        placeholder={p.description}
                        aria-label={`${d.label}: ${p.description}`}
                        className="x-input"
                      />
                    ))}
                  </div>
                </div>
              ))}
              <div className="mt-1 flex justify-end">
                <SampleFill onFill={fillSamples} label="Fill sample values — replace them with the real subject before running" />
              </div>
            </div>
          ) : (
            <p className="text-[12.5px] leading-relaxed text-ink-soft">
              No routable dimension is defined for this Mind yet, so there is nothing to run.
            </p>
          )}

          <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label="Run mode">
            {[
              {
                value: "free" as const,
                title: "Free preflight",
                body: "Prices every route, records the gap ledger. No payment path exists.",
              },
              {
                value: "intel" as const,
                title: `Paid answers — up to ${fmtUsd(ceilingUsdCents / 100)}`,
                body: sponsored
                  ? "Sponsored by the treasury, starts right away; a failed route is re-routed once automatically."
                  : "Waits for your approval; a failed route is re-routed once automatically.",
              },
            ].map((opt) => {
              const on = mode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setMode(opt.value)}
                  aria-pressed={on}
                  className={`group relative rounded-[11px] border p-3.5 text-left transition-all ${
                    on
                      ? "border-teal/55 bg-teal/[0.04] shadow-[inset_0_0_0_1px_rgba(15,118,110,0.12)]"
                      : "border-edge bg-panel-2 hover:border-edge-strong hover:bg-panel"
                  }`}
                >
                  <span className="flex items-center gap-2 text-[12.5px] font-semibold text-ink">
                    <span
                      aria-hidden
                      className={`grid size-4 place-items-center rounded-full border transition-colors ${
                        on ? "border-teal bg-teal" : "border-edge-strong bg-panel"
                      }`}
                    >
                      {on && <span className="size-1.5 rounded-full bg-panel" />}
                    </span>
                    {opt.value === "free" ? <Radio size={13} aria-hidden className="text-ink-faint" /> : <ShieldCheck size={13} aria-hidden className="text-ink-faint" />}
                    {opt.title}
                  </span>
                  <span className="mt-1.5 block pl-6 text-[11.5px] leading-relaxed text-ink-soft">{opt.body}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t border-edge pt-3.5">
            <button
              type="button"
              // No confirmation gate: paid runs stop at the approval gate
              // anyway, where the exact priced plan is shown before anything
              // is signed.
              onClick={() => void start()}
              disabled={starting || routable.length === 0 || (mode === "intel" && !signedIn)}
              className="btn-primary !min-h-10"
            >
              {starting ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <ArrowRight size={14} aria-hidden />}
              {mode === "free" ? "Run free preflight" : sponsored ? "Run paid intel" : "Build plan & request approval"}
            </button>
            {mode === "intel" && sponsored && (
              <p className="text-[11.5px] leading-relaxed text-ink-soft" data-testid="sponsored-note">
                Sponsored by the NIGHTSHIFT treasury — no wallet needed, up to 10 paid runs a day.
              </p>
            )}
            {mode === "intel" && !signedIn && (
              <button
                type="button"
                onClick={openOperatorAccess}
                className="text-[11.5px] font-medium text-teal hover:underline"
              >
                Sign in with your wallet — paid runs need a session
              </button>
            )}
          </div>
          {error && (
            <p className="flex items-start gap-2 text-[12px] leading-relaxed text-risk">
              <CircleAlert size={13} className="mt-0.5 shrink-0" aria-hidden /> {error}
            </p>
          )}
        </div>
      </section>

      <div ref={flowRef}>
        {task && (
          <RunFlow
            task={task}
            mode={mode}
            routableCount={routable.length}
            ceilingUsdCents={ceilingUsdCents}
            canAct={canAct}
            signedIn={signedIn}
            acting={acting}
            actionError={actionError}
            onApprove={() => void act("approve")}
            onReject={() => void act("reject")}
            onResume={() => void resumeRun()}
            resuming={resuming}
            onRunAgain={runAgain}
            onSignIn={openOperatorAccess}
            onReadReport={() => reportRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
            redacted={redacted}
            watchdog={watchdog}
          />
        )}

        {!task && !running && (
          <p className="rounded-[14px] border border-dashed border-edge bg-panel-2/60 px-4 py-7 text-center text-[12.5px] leading-relaxed text-ink-faint">
            The report lands here — set the inputs above and run it.
          </p>
        )}

        {/* The report — plain language first, evidence collapsed */}
        {!redacted && report && state === "completed" && (
          <section ref={reportRef} className="x-card overflow-hidden" aria-labelledby="cap-report">
            <div className="border-b border-edge px-4 py-3 sm:px-5">
              <h2 id="cap-report" className="text-[16px] font-medium tracking-[-0.01em] text-ink">
                {name} — report
              </h2>
              <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
                {answers > 0 ? (
                  <>
                    <span className="font-medium text-ink">{answers} of {routable.length}</span> routes returned live answers
                    {report.counts.verified > 0 ? " and were re-verified against the network signal" : ""}.
                  </>
                ) : (
                  <>
                    No answers were purchased on this run — <span className="font-medium text-ink">{priced}</span> route
                    {priced === 1 ? "" : "s"} priced live, all recorded below.
                  </>
                )}{" "}
                Spent {fmtUsd(report.spendUsdCents / 100)}.
              </p>
            </div>
            <ul className="border-t border-edge">
              {report.dimensions.map((d) => {
                const values = Object.entries(d.values ?? {})
                  .map(([k, v]) => [humanizeKey(k), humanizeValue(v)] as const)
                  .filter(([, v]) => v !== null)
                  .slice(0, 10);
                return (
                  <li key={d.dimension} className="border-b border-edge px-4 py-3.5 sm:px-5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                        <span aria-hidden className={`inline-block size-1.5 rounded-full ${REPORT_STATUS_DOT[d.status]}`} />
                        <span className="text-[13.5px] font-medium text-ink">{d.label}</span>
                        <span className={REPORT_STATUS_TONE[d.status] ?? "x-tag x-tag-muted"}>
                          <span aria-hidden className={`x-dot ${REPORT_STATUS_DOT[d.status] ?? "bg-ink-faint/40"}`} />
                          {REPORT_STATUS_LABEL[d.status]}
                        </span>
                      </p>
                      {d.priceUsdCents ? (
                        <span className="tabular text-[11px] text-ink-faint">{fmtUsd(d.priceUsdCents / 100)}</span>
                      ) : null}
                    </div>
                    {values.length > 0 ? (
                      <dl className="mt-2 grid gap-x-4 gap-y-1.5 rounded-lg border border-edge bg-panel-2 px-3 py-2.5 text-[12px] sm:grid-cols-2 lg:grid-cols-3">
                        {values.map(([k, v]) => (
                          <div key={k} className="flex flex-wrap items-baseline justify-between gap-x-3">
                            <dt className="text-ink-faint">{k}</dt>
                            <dd className="tabular min-w-0 break-words text-ink">{v}</dd>
                          </div>
                        ))}
                      </dl>
                    ) : (
                      <p className="mt-1 text-[12px] leading-relaxed text-ink-soft">{plainDetail(d.status, d.detail)}</p>
                    )}
                    {d.missingFields && d.missingFields.length > 0 && (
                      <p className="mt-1 text-[11px] break-words text-amber-deep">
                        Not returned: {d.missingFields.map(humanizeKey).join(", ")}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
            <details className="group border-t border-edge">
              <summary className="flex cursor-pointer items-center justify-between gap-2 px-4 py-2.5 text-[11.5px] text-ink-faint sm:px-5">
                Evidence — intents, providers, signal hashes
                <ChevronDown size={13} aria-hidden className="transition-transform group-open:rotate-180" />
              </summary>
              <ul className="border-t border-edge px-4 py-2 text-[10.5px] leading-relaxed text-ink-faint sm:px-5">
                {report.dimensions.map((d) => (
                  <li key={d.dimension} className="break-words border-b border-edge/60 py-1.5 last:border-0">
                    <span className="text-ink-soft">{d.label}</span>
                    {" — "}
                    {d.intent ?? "no intent"}
                    {d.provider ? <> · {d.provider}</> : null}
                    {d.viaRouterFallback && (
                      <span className="ml-1.5 inline-flex items-center rounded border border-amber/40 bg-amber-soft/50 px-1 py-px text-[9.5px] font-medium text-amber-deep">router fallback</span>
                    )}
                    {d.signalHash ? <> · signal {shortHash(d.signalHash)}</> : null}
                    {d.receiptHash ? <> · receipt {shortHash(d.receiptHash)}</> : null}
                    {d.verifiedAt ? <> · {new Date(d.verifiedAt).toLocaleString("en-US", { hour12: false })}</> : null}
                  </li>
                ))}
              </ul>
            </details>
          </section>
        )}
      </div>

      <details ref={opsRef} className="x-card overflow-hidden">
        <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
          <span className="x-label !mt-0">Operator access</span>
          {signedIn ? (
            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-teal">
              <span aria-hidden className="size-1.5 rounded-full bg-teal" />{" "}
              {session === "operator" ? "Signed in" : session === "visitor" ? "Treasury Mode" : "Wallet linked"}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-faint">
              <span aria-hidden className="size-1.5 rounded-full bg-ink-faint/60" /> Browsing anonymously
            </span>
          )}
        </summary>
        <div className="border-t border-edge px-4 py-3 sm:px-5">
          <WalletSignIn onSession={handleSession} />
          <p className="mt-3 border-t border-edge pt-3 text-[11px] leading-relaxed text-ink-faint">
            {sponsored
              ? "Under Treasury Mode paid runs are sponsored by the NIGHTSHIFT treasury and start right away, capped per run and per day; every committed answer is re-derived against its node signal before the report is written."
              : "Paid runs sign exact x402 offers after the approval gate; every committed answer is re-derived against its node signal before the report is written."}
            {probedAt ? ` Capability matrix probed unpaid ${probedAt.slice(0, 10)}.` : ""}{" "}
            <Link href="/minds" className="text-teal hover:underline">
              All Minds
            </Link>
          </p>
        </div>
      </details>
    </div>
  );
}
