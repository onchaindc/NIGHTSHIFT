"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bookmark, CircleAlert, Coins, Loader2, Pause, Play, Plus, ShieldCheck } from "lucide-react";

/**
 * The Overview right rail — the operational surface the old page replaced
 * with network readiness:
 *
 *   Spend today  — real spent-vs-cap from /api/spend/standing, plus the
 *                  device-local kill switch (v1) that blocks paid runs here.
 *   Needs attention — approvals waiting, failed runs, disagreements, read
 *                  from /api/tasks for the caller's clearance.
 *   Watchlist    — browser-local deltas for v1; the Protocol Watch store is
 *                  operator-gated, so the Overview keeps its own list and
 *                  says so instead of implying a server record.
 */

type SpendStanding = {
  signedIn?: boolean;
  spentCents?: number;
  capCents?: number | null;
  remainingCents?: number | null;
  windowHours?: number;
};

type TaskLite = {
  id?: string;
  state?: string;
  goal?: string;
  result?: { mindIntel?: { disagreements?: unknown[] }; conflicts?: unknown[] } | null;
};

type WatchItem = { name?: string; target?: string; at?: string; delta?: string | null };

function usd(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return "—";
  return `$${(cents / 100).toFixed(2)}`;
}

function timeAgo(value: string | undefined): string {
  if (!value) return "just now";
  const then = new Date(value).getTime();
  if (!Number.isFinite(then)) return "just now";
  const minutes = Math.max(0, Math.round((Date.now() - then) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return `${hours}h ago`;
}

export function OverviewRail() {
  const [spend, setSpend] = useState<SpendStanding | null>(null);
  const [tasks, setTasks] = useState<TaskLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [killOn, setKillOn] = useState(false);
  const [watches, setWatches] = useState<WatchItem[]>([]);
  const [watchError, setWatchError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [spendRes, tasksRes] = await Promise.all([
        fetch("/api/spend/standing", { cache: "no-store" }).catch(() => null),
        fetch("/api/tasks", { cache: "no-store" }).catch(() => null),
      ]);
      if (spendRes?.ok) setSpend((await spendRes.json()) as SpendStanding);
      if (tasksRes?.ok) {
        const body = (await tasksRes.json()) as { tasks?: TaskLite[] };
        setTasks(Array.isArray(body.tasks) ? body.tasks : []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const readWatches = () => {
      try {
        const raw = window.localStorage.getItem("nightshift.watchlist");
        setWatches(raw ? (JSON.parse(raw) as WatchItem[]) : []);
      } catch {
        setWatches([]);
      }
    };
    const readKill = () => setKillOn(window.localStorage.getItem("nightshift.kill") === "1");
    readWatches();
    readKill();
    window.addEventListener("nightshift:watchlist", readWatches);
    window.addEventListener("nightshift:kill", readKill);
    window.addEventListener("storage", readWatches);
    return () => {
      window.removeEventListener("nightshift:watchlist", readWatches);
      window.removeEventListener("nightshift:kill", readKill);
      window.removeEventListener("storage", readWatches);
    };
  }, [refresh]);

  const toggleKill = useCallback(() => {
    const next = !killOn;
    setKillOn(next);
    try {
      window.localStorage.setItem("nightshift.kill", next ? "1" : "0");
      window.dispatchEvent(new Event("nightshift:kill"));
    } catch {
      /* storage unavailable — the switch stays visual only */
    }
  }, [killOn]);

  // Removing or clearing a watch writes the same browser-local list. A
  // storage failure (quota, private mode) is reported instead of thrown.
  const writeWatches = useCallback((next: WatchItem[]) => {
    try {
      window.localStorage.setItem("nightshift.watchlist", JSON.stringify(next));
      setWatches(next);
      setWatchError(null);
      window.dispatchEvent(new Event("nightshift:watchlist"));
    } catch {
      setWatchError("This browser could not save the change (storage is full or blocked). The watch list is unchanged.");
    }
  }, []);

  const removeWatch = useCallback(
    (index: number) => {
      writeWatches(watches.filter((_, i) => i !== index));
    },
    [watches, writeWatches],
  );

  const clearWatches = useCallback(() => {
    writeWatches([]);
  }, [writeWatches]);

  const approvals = tasks.filter((t) => t.state === "awaiting_approval").length;
  const failed = tasks.filter((t) => t.state === "failed").length;
  const disagreements = tasks.filter(
    (t) => (t.result?.mindIntel?.disagreements?.length ?? 0) > 0 || (t.result?.conflicts?.length ?? 0) > 0,
  ).length;
  const spent = spend?.spentCents ?? 0;
  const cap = spend?.capCents ?? null;
  const pct = cap && cap > 0 ? Math.min(100, Math.round((spent / cap) * 100)) : 0;

  return (
    <aside className="min-w-0 space-y-4">
      {/* Spend today + kill switch */}
      <div className="x-card p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="x-label flex items-center gap-1.5">
              <Coins size={11} aria-hidden className="text-teal" /> SPEND TODAY
            </p>
            <p className="tabular mt-1.5 text-[24px] font-semibold leading-none tracking-[-0.02em] text-ink">
              {loading && !spend ? "…" : usd(spent)}
              {cap !== null ? <span className="text-[13px] font-normal text-ink-faint"> / {usd(cap)}</span> : null}
            </p>
            {cap !== null && (
              <p className="mt-1 text-[10.5px] text-ink-faint">
                {usd(Math.max(0, cap - spent))} left in the rolling {spend?.windowHours ?? 24}h window
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={toggleKill}
            aria-pressed={killOn}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
              killOn ? "border-risk/50 bg-risk/10 text-risk" : "border-edge bg-panel-2 text-ink-soft hover:border-edge-strong hover:text-ink"
            }`}
          >
            {killOn ? <Play size={11} aria-hidden /> : <Pause size={11} aria-hidden />}
            {killOn ? "Resume paid runs" : "Kill switch"}
          </button>
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-panel-2" role="img" aria-label={`Spent ${pct}% of cap`}>
          <div className="h-full rounded-full bg-teal" style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">
          {killOn
            ? "Paid runs are blocked on this device until the switch is turned back on."
            : `Rolling ${spend?.windowHours ?? 24}h cap. The kill switch blocks paid runs on this device.`}
        </p>
        <Link href="/money" className="mt-2 inline-flex items-center gap-1 text-[11px] text-teal underline decoration-teal/30 underline-offset-2">
          Money →
        </Link>
      </div>

      {/* Needs attention */}
      <div className="x-card p-5">
        <p className="x-label flex items-center gap-1.5">
          <CircleAlert size={11} aria-hidden className="text-amber" /> NEEDS ATTENTION
        </p>
        {loading ? (
          <p className="mt-2 flex items-center gap-1.5 text-[12px] text-ink-faint">
            <Loader2 size={12} className="animate-spin" aria-hidden /> Reading tasks…
          </p>
        ) : approvals + failed + disagreements === 0 ? (
          <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
            Nothing waiting. Approvals, failures and disagreements land here as they happen.
          </p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {approvals > 0 && (
              <li className="flex items-start gap-2 text-[12px] text-ink-soft">
                <CircleAlert size={12} className="mt-0.5 shrink-0 text-amber" aria-hidden />
                Approval waiting · {approvals} task{approvals === 1 ? "" : "s"}
              </li>
            )}
            {failed > 0 && (
              <li className="flex items-start gap-2 text-[12px] text-ink-soft">
                <CircleAlert size={12} className="mt-0.5 shrink-0 text-risk" aria-hidden />
                Failed · {failed} run{failed === 1 ? "" : "s"}
              </li>
            )}
            {disagreements > 0 && (
              <li className="flex items-start gap-2 text-[12px] text-ink-soft">
                <ShieldCheck size={12} className="mt-0.5 shrink-0 text-teal" aria-hidden />
                Disagreement · {disagreements} finding{disagreements === 1 ? "" : "s"}
              </li>
            )}
          </ul>
        )}
        <Link href="/activity" className="mt-2 inline-flex items-center gap-1 text-[11px] text-teal underline decoration-teal/30 underline-offset-2">
          Open activity →
        </Link>
      </div>

      {/* Watchlist · what changed */}
      <div className="x-card p-5">
        <div className="flex items-center justify-between gap-2">
          <p className="x-label flex items-center gap-1.5">
            <Bookmark size={11} aria-hidden className="text-teal" /> WATCHLIST · WHAT CHANGED
          </p>
          <span className="rounded-[6px] border border-edge bg-panel-2 px-1.5 py-0.5 text-[9.5px] uppercase tracking-wide text-ink-faint">
            browser-local · v1
          </span>
        </div>
        {watches.length === 0 ? (
          <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
            Save a plan as a watch and its deltas appear here. The list lives in this browser for v1; scheduled
            re-checks come with Protocol Watch, not from this page.
          </p>
        ) : (
          <>
            <ul className="mt-2 space-y-1.5">
              {watches.slice(0, 5).map((watch, index) => (
                <li key={`${watch.name}-${index}`} className="text-[12px] leading-relaxed">
                  <span className="flex items-start justify-between gap-2">
                    <span className="min-w-0">
                      <span className="font-medium text-ink">{watch.name ?? "Watch"}</span>
                      <span className="block truncate text-[11px] text-ink-faint">
                        {watch.target ?? "—"} · {timeAgo(watch.at)}
                      </span>
                      <span className="block text-[10.5px] text-ink-faint">
                        {watch.delta ? `Changed: ${watch.delta}` : "Watching — no change checked yet."}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => removeWatch(index)}
                      aria-label={`Remove watch ${watch.name ?? "item"}`}
                      className="shrink-0 rounded-[6px] border border-edge bg-panel px-1.5 py-0.5 text-[10.5px] text-ink-faint transition-colors hover:border-edge-strong hover:text-ink"
                    >
                      Remove
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={clearWatches}
              className="mt-2 inline-flex items-center gap-1 text-[11px] text-ink-faint underline decoration-edge-strong underline-offset-2 hover:text-ink-soft"
            >
              Clear all
            </button>
          </>
        )}
        {watchError && (
          <p className="mt-2 rounded-lg border border-amber/40 bg-amber-soft/40 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-deep">
            {watchError}
          </p>
        )}
        <p className="mt-2 text-[10.5px] leading-relaxed text-ink-faint">
          Browser-local for v1 — no server cron runs from this list. Scheduled re-checks are a Protocol Watch feature.
        </p>
        <Link
          href="/watch"
          className="mt-2 inline-flex items-center gap-1 text-[11px] text-teal underline decoration-teal/30 underline-offset-2"
        >
          <Plus size={11} aria-hidden /> Open Protocol Watch →
        </Link>
      </div>
    </aside>
  );
}
