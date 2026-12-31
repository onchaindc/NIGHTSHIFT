"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CircleAlert, Eye, ShieldCheck, Wallet } from "lucide-react";

type WatchItem = { name?: string; target?: string; at?: string };

function readKill(): boolean {
  if (typeof window === "undefined") return false;
  return window.localStorage.getItem("nightshift.kill") === "1";
}

function readWatch(): WatchItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem("nightshift.watchlist");
    return raw ? (JSON.parse(raw) as WatchItem[]) : [];
  } catch {
    return [];
  }
}

export function OverviewRail() {
  const [killOn, setKillOn] = useState(false);
  const [watch, setWatch] = useState<WatchItem[]>([]);

  useEffect(() => {
    const read = () => {
      setKillOn(readKill());
      setWatch(readWatch());
    };
    read();
    window.addEventListener("nightshift:kill", read);
    window.addEventListener("nightshift:watchlist", read);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener("nightshift:kill", read);
      window.removeEventListener("nightshift:watchlist", read);
      window.removeEventListener("storage", read);
    };
  }, []);

  const toggleKill = useCallback(() => {
    const next = !killOn;
    try {
      if (next) window.localStorage.setItem("nightshift.kill", "1");
      else window.localStorage.removeItem("nightshift.kill");
      window.dispatchEvent(new Event("nightshift:kill"));
    } catch {
      /* storage unavailable */
    }
    setKillOn(next);
  }, [killOn]);

  const recent = watch.slice(0, 5);

  return (
    <aside className="min-w-0 space-y-4">
      {/* Spend against cap + kill switch */}
      <section className="x-card p-4">
        <p className="x-label">Spend · cap</p>
        <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">
          Paid runs stop at the Desk&apos;s approval gate. Default cap{" "}
          <span className="tabular font-semibold text-ink">$0.10</span> per run.
        </p>
        <div className="mt-3 flex items-center justify-between gap-2">
          <span className="text-[11.5px] text-ink-faint">Kill switch</span>
          <button
            type="button"
            onClick={toggleKill}
            aria-pressed={killOn}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11.5px] font-medium transition-colors ${
              killOn
                ? "border-ink bg-ink text-paper"
                : "border-edge bg-panel-2 text-ink-soft hover:border-edge-strong hover:text-ink"
            }`}
          >
            <ShieldCheck size={12} aria-hidden />
            {killOn ? "On — paid runs blocked" : "Off — paid runs allowed"}
          </button>
        </div>
        <Link href="/money" className="mt-3 inline-flex items-center gap-1 text-[11px] text-ink-faint hover:text-ink">
          <Wallet size={11} aria-hidden /> Open Money <ArrowRight size={11} aria-hidden />
        </Link>
      </section>

      {/* Needs attention */}
      <section className="x-card p-4">
        <p className="x-label">Needs attention</p>
        {watch.length === 0 ? (
          <p className="mt-2 text-[12px] leading-relaxed text-ink-faint">
            Nothing saved yet. Save a task as a watch from the plan preview.
          </p>
        ) : (
          <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
            <span className="tabular font-semibold text-ink">{watch.length}</span> saved watch{watch.length === 1 ? "" : "es"}.
            {killOn ? " Paid runs are blocked until the kill switch is off." : ""}
          </p>
        )}
      </section>

      {/* Watch deltas */}
      <section className="x-card p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="x-label">Watch deltas</p>
          <Link href="/watch" className="inline-flex items-center gap-1 text-[11px] text-ink-faint hover:text-ink">
            <Eye size={11} aria-hidden /> Open watch <ArrowRight size={11} aria-hidden />
          </Link>
        </div>
        {recent.length === 0 ? (
          <p className="mt-2 text-[12px] leading-relaxed text-ink-faint">No watch items yet.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {recent.map((item, i) => (
              <li key={`${item.name}-${item.at}-${i}`} className="flex items-start gap-2 text-[12px]">
                <CircleAlert size={12} className="mt-0.5 shrink-0 text-ink-faint" aria-hidden />
                <span className="min-w-0">
                  <span className="block font-medium text-ink">{item.name ?? "Watch"}</span>
                  <span className="block truncate text-[11px] text-ink-faint">{item.target ?? ""}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}