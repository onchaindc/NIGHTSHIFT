import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Hexagon, Landmark, Search, ShieldCheck, Wallet } from "lucide-react";

import { WorkToday } from "@/components/overview/work-today";
import { OverviewRail } from "@/components/overview/overview-rail";

export const metadata: Metadata = {
  title: "Overview",
  description:
    "Work today: type a task, see the plan and the price before anything is paid, and keep spend, approvals and watch deltas in view.",
};

export const dynamic = "force-dynamic";

/**
 * Overview — the task-first front page.
 *
 * The page opens on the work, not on the network: a task, a plan preview with
 * each check's miner and list price, a free dry run, and a paid run that only
 * leaves through the Desk's approval gate. The right rail carries the three
 * things the person at the desk actually needs between runs — spend against
 * the cap with a kill switch, what needs attention, and what changed on the
 * watchlist. Everything else (miner counts, score histograms, the live-answer
 * gallery, the two-miner demo) belongs to Anjoman's catalog or to the desks
 * this page links out to.
 */
export default function OverviewPage() {
  return (
    <div>
      <section>
        <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,0.85fr)] lg:items-start">
            <WorkToday />
            <OverviewRail />
          </div>

          <footer className="mt-10 border-t border-edge pt-6">
            <p className="x-label">OPEN</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <Link
                href="/hive"
                className="x-card x-card-link p-4"
              >
                <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                  <Hexagon size={13} className="text-teal" aria-hidden /> Hive
                </p>
                <p className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">
                  One question, parallel agents, then a verifier — live.
                </p>
              </Link>
              <Link
                href="/investigations"
                className="x-card x-card-link p-4"
              >
                <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                  <Search size={13} className="text-teal" aria-hidden /> Investigations
                </p>
                <p className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">
                  Files, evidence and verification for every run.
                </p>
              </Link>
              <Link href="/buyer" className="x-card x-card-link p-4">
                <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                  <Landmark size={13} className="text-teal" aria-hidden /> Buyer Desk
                </p>
                <p className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">
                  Buy specialist work through your own wallet.
                </p>
              </Link>
              <Link href="/money" className="x-card x-card-link p-4">
                <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                  <Wallet size={13} className="text-teal" aria-hidden /> Money
                </p>
                <p className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">
                  Spend, caps and what each run actually cost.
                </p>
              </Link>
              <Link href="/reliability" className="x-card x-card-link p-4">
                <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                  <ShieldCheck size={13} className="text-teal" aria-hidden /> Reliability
                </p>
                <p className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">
                  Service assurance and the fleet&apos;s own health.
                </p>
              </Link>
            </div>
            <p className="mt-4 flex items-center gap-1 text-[11px] text-ink-faint">
              Launch, don&apos;t duplicate <ArrowRight size={11} aria-hidden />
            </p>
          </footer>
        </div>
      </section>
    </div>
  );
}
