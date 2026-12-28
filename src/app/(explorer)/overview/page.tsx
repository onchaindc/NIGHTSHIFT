import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { ArrowRight, BellRing, CheckCircle2, CircleAlert, Coins, FileText, History, Loader, Plus, ShoppingBag, Terminal } from "lucide-react";

import { callerIdentity } from "@/lib/api/auth";
import { investigationsForCaller, tasksForCaller } from "@/lib/api/public";
import { readBounded } from "@/lib/api/bounded-read";
import { listDeskInvestigations } from "@/lib/desk/store";
import { listInvestigations } from "@/lib/assurance/store";
import { listTasks } from "@/lib/engine/store";
import { buildBuyerJobView, listBuyerJobs } from "@/lib/acp/buyer";
import { listCommerceJobs } from "@/lib/commerce/store";
import { money } from "@/lib/ui/format";
import { fetchIntents, fetchMiners, fetchValidators } from "@/lib/explorer/network";
import { collectFleet, type ProviderLiveStatus } from "@/lib/reliability/telemetry";
import {
  buildAwaitingBreakdown,
  buildNetworkDirectory,
  buildNetworkStatus,
  buildQuickAccess,
  buildRecentActivity,
  buildSnapshot,
  buildSpendSummary,
  buildWorkInProgress,
  buildWorkspaceSections,
  ownRecords,
  ownTasks,
  runSection,
  runSectionAsync,
  type ActivityRow,
  type AwaitingBreakdown,
  type NetworkDirectoryData,
  type NetworkItem,
  type QuickAction,
  type SectionPulse,
  type SnapshotStat,
  type SpendSummary,
  type WorkRow,
} from "@/lib/overview/sections";
import { listWatches } from "@/lib/watch/store";
import { WalletSignIn } from "@/components/wallet-sign-in";

export const metadata: Metadata = {
  title: "Overview",
  description:
    "tasks: what is running, what waits on you, what came back, and which network services are configured.",
};

export const dynamic = "force-dynamic";

/**
 * The Overview destination — NIGHTSHIFT's operational command centre, laid out
 * the way the strong dashboards do it: one full-width stat row (the snapshot),
 * then a single main split — the action stream left (work in progress, quick
 * rows, outcomes; full-width list rows of one anatomy) beside a compact context
 * rail right (spend, the live watch, the deployment rails) — then the
 * full-width sections outside the split: the workspace directory and the
 * network that does the work. Actions before outcomes on every screen size,
 * and inside the split nothing is a tile grid, so no orientation fights
 * another and no block stretches into a field of empty space.
 *
 * DATA AVAILABILITY IS NEVER FAKED. Each store read is bounded and its
 * outcome is carried separately from its content: a FAILED read (deadline,
 * rejection) reaches the sections as `null` and renders "n/a" with a retry —
 * never 0, never an empty panel pretending the workspace is empty. A read
 * that succeeded and returned nothing renders an honest "0 / none", because
 * an empty workspace and an unreadable one are different truths. The 20s
 * deadline supersedes the original 8s: cold serverless instances spend their
 * first seconds resolving the database and migrating, and the old deadline
 * expired inside that window — which is exactly what produced the persistent
 * partial-store banner against a healthy database. The instrumentation hook
 * now warms the database before the first request, so warm reads answer in
 * well under a second and the deadline only bounds pathological cases.
 */

const STORE_DEADLINE_MS = 20_000;
/** The node's public catalogs are memoized server-side; the band still bounds
 *  the whole read so a slow node can never stall the page's first paint. */
const NETWORK_DEADLINE_MS = 8_000;
/** The provider status feeds answer in parallel (8s per feed); the bound
 *  covers the whole fleet read so the watch can never stall the page. */
const RELIABILITY_DEADLINE_MS = 12_000;

const timeOf = (ts: number) =>
  ts > 0 ? new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

function SectionHeader({ label, count }: { label: string; count?: number }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h2 className="x-label">{label}</h2>
      {typeof count === "number" && <span className="tabular text-[11px] text-ink-faint">{count}</span>}
    </div>
  );
}

function FailureNote({ what }: { what: string }) {
  return (
    <div role="alert" className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-risk/30 bg-risk/5 px-3 py-2">
      <p className="text-[12px] text-risk">
        <CircleAlert size={12} aria-hidden className="mr-1.5 inline align-[-1px]" />
        The {what} could not be read just now — shown as unavailable, not as empty.
      </p>
      <Link href="/overview" className="shrink-0 text-[11.5px] font-medium text-risk underline underline-offset-2 hover:no-underline">
        Retry
      </Link>
    </div>
  );
}

const SNAPSHOT_ICONS: Record<string, typeof Loader> = {
  active: Loader,
  awaiting: BellRing,
  buyer: ShoppingBag,
  completed: CheckCircle2,
};

function SnapshotStrip({ stats, failedNames }: { stats: SnapshotStat[]; failedNames: Set<string> }) {
  return (
    <section aria-label="Operational snapshot" className="mt-4">
      <h2 className="x-label">OPERATIONAL SNAPSHOT</h2>
      <div className="x-card relative mt-3 overflow-hidden">
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal/40 to-transparent" />
        <div className="grid grid-cols-2 gap-px bg-edge sm:grid-cols-4">
          {stats.map((s, i) => {
            const Icon = SNAPSHOT_ICONS[s.key] ?? Loader;
            const hot = s.count !== null && s.count > 0;
            const featured = i === 1;
            return (
              <Link
                key={s.key}
                href={s.href}
                className={`group relative px-5 py-5 transition-colors ${featured ? "sm:col-span-2 sm:row-span-2 bg-gradient-to-br from-teal/10 via-panel to-amber/5 hover:from-teal/15" : "bg-panel hover:bg-panel-3"}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className={`tabular font-semibold leading-none tracking-tight ${featured ? "text-[56px]" : "text-[34px]"} ${s.count === null ? "text-ink-faint" : "text-ink"}`}>
                    {s.count === null ? "n/a" : s.count}
                  </p>
                  <span className={`grid size-9 place-items-center rounded-xl border transition-colors ${hot ? (s.key === "awaiting" ? "border-amber/30 bg-amber/10 text-amber" : "border-teal/30 bg-teal/10 text-teal") : "border-edge bg-panel-2 text-ink-faint"}`}>
                    <Icon size={16} strokeWidth={1.8} aria-hidden />
                  </span>
                </div>
                <p className="mt-3 text-[12px] font-medium text-ink-soft">{s.label}</p>
                <p className={`mt-0.5 text-[10px] leading-tight ${s.why === "failed" ? "text-risk" : "text-ink-faint"}`}>
                  {s.why === "failed" ? "store unreadable" : s.why === "wallet-scoped" ? "wallet-scoped source" : s.key === "buyer" ? "open jobs" : "records"}
                </p>
              </Link>
            );
          })}
        </div>
      </div>
      {failedNames.size > 0 && (
        <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">
          Unreadable sources: {[...failedNames].join(", ")}. Unavailable is shown as n/a — never as zero.
        </p>
      )}
    </section>
  );
}

function WorkSection({
  rows,
  failed,
  breakdown,
}: {
  rows: WorkRow[];
  failed: boolean;
  breakdown: AwaitingBreakdown | null;
}) {
  // The stat's "Awaiting you" spelled out: a number that says 9 must be
  // findable in the list beneath it, or the page is lying twice.
  const parts: string[] = [];
  if (breakdown) {
    if (breakdown.runs > 0) parts.push(`${breakdown.runs} run${breakdown.runs === 1 ? "" : "s"} on the approval gate`);
    if (breakdown.decisions > 0)
      parts.push(`${breakdown.decisions} file decision${breakdown.decisions === 1 ? "" : "s"} to review`);
    if (breakdown.buyer > 0) parts.push(`${breakdown.buyer} buyer action${breakdown.buyer === 1 ? "" : "s"}`);
  }
  return (
    <section aria-label="Work in progress" id="work" className="scroll-mt-16">
      <SectionHeader label="WORK IN PROGRESS" count={failed ? undefined : rows.length} />
      {!failed && parts.length > 0 && (
        <p className="mt-1.5 text-[11.5px] leading-snug text-ink-soft">Awaiting you: {parts.join(" · ")}.</p>
      )}
      {failed ? (
        <FailureNote what="work-in-progress sources" />
      ) : rows.length === 0 ? (
        <p className="mt-2 text-[12px] text-ink-faint">Nothing is executing or waiting on you right now.</p>
      ) : (
        <ul className="mt-2 divide-y divide-edge rounded-xl border border-edge bg-panel">
          {rows.map((r) => (
            <li key={`${r.kindLabel}-${r.href}-${r.title}`}>
              <Link href={r.href} className="group block px-4 py-2.5 transition-colors hover:bg-panel-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="shrink-0 rounded border border-edge bg-panel-2 px-1.5 py-px text-[10px] font-medium text-ink-faint">
                      {r.kindLabel}
                    </span>
                    <span className="truncate text-[13px] font-medium text-ink">{r.title}</span>
                    {r.awaiting && <span className="shrink-0 rounded bg-amber/15 px-1.5 py-px text-[10px] font-semibold text-amber">your action</span>}
                  </span>
                  <span className="tabular shrink-0 text-[10.5px] text-ink-faint">{timeOf(r.updatedTs)}</span>
                </div>
                <div className="mt-0.5 flex items-baseline justify-between gap-3 pl-0.5">
                  <span className="text-[11.5px] text-ink-faint">{r.stateLabel}</span>
                  {r.nextAction && <span className="truncate text-right text-[11.5px] font-medium text-amber">{r.nextAction}</span>}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RecentSection({ rows, failed }: { rows: ActivityRow[]; failed: boolean }) {
  return (
    <section aria-label="Recent activity" id="recent" className="scroll-mt-16">
      <SectionHeader label="RECENT ACTIVITY" count={failed ? undefined : rows.length} />
      {failed ? (
        <FailureNote what="recent-activity sources" />
      ) : rows.length === 0 ? (
        <p className="mt-2 text-[12px] text-ink-faint">No recorded outcomes yet.</p>
      ) : (
        <ul className="mt-2 divide-y divide-edge rounded-xl border border-edge bg-panel">
          {rows.map((r) => (
            <li key={`${r.kindLabel}-${r.href}-${r.ts}`}>
              <Link href={r.href} className="group flex items-center justify-between gap-3 px-4 py-2 transition-colors hover:bg-panel-3">
                <span className="min-w-0">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-ink-faint">{r.kindLabel}</span>
                    <span className={`min-w-0 truncate text-[12.5px] font-medium ${r.failed ? "text-risk" : "text-ink"}`}>{r.title}</span>
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-ink-faint">{r.meta}</span>
                </span>
                <span className="tabular shrink-0 text-[10.5px] text-ink-faint">{timeOf(r.ts)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function WorkspaceSections({ pulses }: { pulses: SectionPulse[] }) {
  // Every workspace domain on one grid — the overview used to surface only
  // the desk/assurance/run family, leaving watches, terminal asks, mind
  // investigations and the index desk invisible on the command centre.
  // Each card is built from the same store its section page reads; a failed
  // read shows "unavailable" alone, never zero.
  return (
    <section aria-label="Workspace sections" className="mt-10 scroll-mt-16" id="sections">
      <SectionHeader label="EVERY WORKSPACE SECTION" count={pulses.length} />
      <p className="mt-1.5 max-w-[72ch] text-[11.5px] leading-relaxed text-ink-faint">
        One pulse per domain: the counters its store actually holds, the most recent record, and an honest
        unavailable when a store cannot be read. Wallet-scoped domains say so for the operator identity
        instead of showing a borrowed zero.
      </p>
      <ul className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {pulses.map((p) => (
          <li key={`${p.label}-${p.href}`}>
            <Link
              href={p.href}
              className={`group flex h-full flex-col rounded-2xl border bg-panel px-4 py-4 shadow-[0_1px_0_rgba(22,24,29,0.04)] transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_12px_30px_-22px_rgba(22,24,29,0.4)] ${
                p.failed ? "border-risk/40" : "border-edge hover:border-teal/50"
              }`}
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className="text-[14px] font-medium text-ink transition-colors group-hover:text-teal">{p.label}</span>
                {p.failed ? (
                  <span className="shrink-0 rounded-md border border-risk/30 bg-risk/5 px-2 py-0.5 text-[10px] font-medium text-risk">unavailable</span>
                ) : p.walletScoped ? (
                  <span className="shrink-0 rounded-md border border-edge bg-panel-2 px-2 py-0.5 text-[10px] text-ink-faint">wallet-scoped</span>
                ) : null}
              </span>
              <span className="mt-1.5 text-[11.5px] leading-snug text-ink-faint">{p.description}</span>
              <span className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
                {p.failed
                  ? null
                  : p.counts.map((c) => (
                      <span key={c.label} className="tabular text-[11px] text-ink-soft">
                        <span className="font-semibold text-ink">{c.count}</span> {c.label}
                      </span>
                    ))}
              </span>
              {!p.failed && p.latestLabel && (
                <span className="mt-3 flex items-baseline justify-between gap-2 border-t border-edge pt-2.5">
                  <span className="truncate text-[11px] text-ink-faint">latest: {p.latestLabel}</span>
                  <span className="tabular shrink-0 text-[10px] text-ink-faint">{timeOf(p.latestTs)}</span>
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function NetworkBand({ data }: { data: NetworkDirectoryData }) {
  return (
    <section id="network" aria-label="The Telegraph network" className="mt-10 scroll-mt-20">
      <div className="relative overflow-hidden rounded-3xl border border-edge bg-panel px-6 py-6 sm:px-8 sm:py-8 shadow-[0_1px_0_rgba(22,24,29,0.04)]">
        <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full bg-teal/10 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-20 -left-16 size-64 rounded-full bg-amber/10 blur-3xl" />
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal/40 to-transparent" />
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="x-label !text-[11px]">THE TELEGRAPH NETWORK — LIVE</p>
          <Link
            href="/terminal"
            className="group inline-flex items-center gap-1.5 rounded-[6px] border border-teal bg-teal/5 px-3 py-1.5 text-[11.5px] font-medium text-teal transition-colors hover:bg-teal/10"
          >
            <Terminal size={12} aria-hidden />
            Ask the network
            <ArrowRight size={12} aria-hidden className="transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>
        <h2 className="mt-2.5 text-[20px] font-semibold leading-tight tracking-tight text-ink">
          The network behind every answer.
        </h2>
        <p className="mt-2 max-w-[64ch] text-[12.5px] leading-relaxed text-ink-soft">
          The directory of the network this deployment runs on — who answers, what settles, how to integrate. Counts
          come straight from the node; a directory that cannot be read right now says so instead of showing zero.
        </p>
        <ul className="mt-5 grid gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
          {data.cards.map((c) => (
            <li key={c.href}>
              <Link
                href={c.href}
                className="group flex h-full flex-col rounded-2xl border border-edge bg-panel-2/40 px-4 py-4 shadow-[0_1px_0_rgba(22,24,29,0.04)] transition-all duration-200 hover:-translate-y-0.5 hover:border-teal/50 hover:bg-panel-3 hover:shadow-[0_12px_30px_-22px_rgba(22,24,29,0.4)]"
              >
                <span className="flex items-baseline justify-between gap-2">
                  <span className="text-[13.5px] font-medium text-ink transition-colors group-hover:text-teal">{c.label}</span>
                  {c.count !== null ? (
                    <span className="tabular shrink-0 text-[13px] font-semibold text-ink-soft">{c.count.toLocaleString()}</span>
                  ) : c.why === "failed" ? (
                    <span className="shrink-0 text-[11px] font-medium text-risk">unavailable</span>
                  ) : c.why === "none-published" ? (
                    <span className="shrink-0 text-[10.5px] text-ink-faint">no public roster</span>
                  ) : null}
                </span>
                <span className="mt-1.5 text-[11.5px] leading-snug text-ink-faint">{c.description}</span>
              </Link>
            </li>
          ))}
        </ul>
        {data.topIntents.length > 0 && (
          <div className="mt-4">
            <p className="x-label">MOST-COVERED INTENTS</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {data.topIntents.map((i) => (
                <Link
                  key={i.href}
                  href={i.href}
                  className="rounded-[6px] border border-edge bg-panel px-3 py-1.5 text-[11.5px] text-ink-soft transition-colors hover:border-teal hover:text-teal"
                >
                  {i.name}
                  <span className="tabular ml-1.5 text-ink-faint">{i.minerCount}</span>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function SpendCard({ summary, unreadable }: { summary: SpendSummary | null; unreadable: boolean }) {
  return (
    <section aria-label="Recorded spend">
      <SectionHeader label="RECORDED SPEND" />
      <div className="mt-2 rounded-xl border border-edge bg-panel px-4 py-3.5">
        {unreadable || !summary ? (
          <p className="text-[12px] leading-relaxed text-ink-faint">
            The run store could not be read just now — spend is shown as unavailable, not as zero.
          </p>
        ) : (
          <>
            <p className="tabular flex items-center gap-2 text-[24px] font-semibold leading-none tracking-tight text-ink">
              <Coins size={15} strokeWidth={1.8} aria-hidden className="text-ink-faint" />
              {money(summary.spentUsdCents)}
            </p>
            <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">
              Across {summary.runs} run{summary.runs === 1 ? "" : "s"} that recorded spend, as billed by the engine —
              no estimate. The full ledger lives in{" "}
              <Link href="/activity" className="font-medium text-ink-soft underline underline-offset-2 hover:no-underline">
                activity
              </Link>
              .
            </p>
          </>
        )}
      </div>
    </section>
  );
}

function NetworkSection({ items }: { items: NetworkItem[] }) {
  return (
    <section aria-label="Network status">
      <SectionHeader label="DEPLOYMENT RAILS" />
      <ul className="mt-2 grid gap-y-1.5 rounded-xl border border-edge bg-panel px-4 py-3">
        {items.map((n) => (
          <li key={n.label} className="flex items-baseline gap-2 text-[11.5px]">
            <span
              aria-hidden
              className={`mt-1 size-1.5 shrink-0 rounded-full ${n.configured ? "bg-teal" : "bg-edge-strong"}`}
            />
            <span className="min-w-0">
              <span className={`font-medium ${n.configured ? "text-ink" : "text-ink-faint"}`}>{n.label}</span>
              <span className="text-ink-faint"> — {n.configured ? n.note : "not configured on this deployment"}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function quickActionIcon(a: QuickAction): typeof ArrowRight {
  if (a.href === "/desk/new") return Plus;
  if (a.href.startsWith("/desk/")) return FileText;
  if (a.href === "/history") return History;
  if (a.href === "/console") return Terminal;
  if (a.href.startsWith("/buyer")) return ShoppingBag;
  return ArrowRight;
}

/** Live provider indicator → status word and dot. A reached feed with no
 *  published indicator is reported as such — absence is never upgraded to
 *  "operational", and an unreachable feed is never read as all-clear. */
const INDICATOR_WORD: Record<NonNullable<ProviderLiveStatus["indicator"]>, string> = {
  none: "operational",
  minor: "minor",
  major: "major",
  critical: "critical",
  maintenance: "maintenance",
};

function reliabilityDotClass(p: ProviderLiveStatus): string {
  if (!p.reached) return "bg-edge-strong";
  switch (p.indicator) {
    case "none":
      return "bg-teal";
    case "minor":
    case "maintenance":
      return "bg-amber";
    case "major":
    case "critical":
      return "bg-risk";
    default:
      return "bg-edge-strong";
  }
}

/**
 * Service Assurance — Reliability's home on the Overview. The registered
 * payment-infrastructure providers, each answering from its live public
 * status feed exactly as the Monitor board reads them: reached feeds carry
 * their published indicator, unreachable ones say so, and a failed fleet
 * read renders the whole watch as unavailable — never as all-clear.
 */
function ReliabilityCard({ fleet }: { fleet: ProviderLiveStatus[] | null }) {
  return (
    <section aria-label="Service assurance">
      <SectionHeader label="SERVICE ASSURANCE" />
      <div className="mt-2 rounded-xl border border-edge bg-panel px-4 py-3.5">
        {fleet === null ? (
          <p className="text-[12px] leading-relaxed text-ink-faint">
            The provider status feeds could not be read just now — the watch is shown as unavailable, not as
            all-clear.
          </p>
        ) : (
          <>
            <ul className="grid gap-y-1.5">
              {fleet.map((p) => {
                const word = !p.reached
                  ? "unreachable"
                  : p.indicator
                    ? INDICATOR_WORD[p.indicator]
                    : "no indicator published";
                return (
                  <li
                    key={p.providerId}
                    title={p.reached ? `${p.name} — live status feed, ${p.probeLatencyMs ?? "?"}ms probe` : `${p.name} — feed unreachable`}
                    className="flex items-baseline gap-2 text-[11.5px]"
                  >
                    <span aria-hidden className={`mt-1 size-1.5 shrink-0 rounded-full ${reliabilityDotClass(p)}`} />
                    <span className="min-w-0">
                      <span className="font-medium text-ink">{p.name}</span>
                      <span className="text-ink-faint"> — {word}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 border-t border-edge pt-2.5 text-[11px] leading-relaxed text-ink-faint">
              Payment infrastructure under watch — public status feeds read live, never guessed. The full
              monitor → detect → investigate → quantify → verify workflow lives in{" "}
              <Link href="/reliability" className="font-medium text-teal underline decoration-teal/30 underline-offset-2 hover:no-underline">
                Reliability
              </Link>
              .
            </p>
          </>
        )}
      </div>
    </section>
  );
}

function QuickAccessSection({ actions }: { actions: QuickAction[] }) {
  if (actions.length === 0) return null;
  // One divided list, the same anatomy as the work and activity lists around
  // it — never a tile grid: tiles stretched across the wide column read as a
  // field of empty space with an icon at one end and an arrow at the other.
  return (
    <section aria-label="Quick access">
      <SectionHeader label="QUICK ACCESS" />
      <ul className="mt-2 divide-y divide-edge rounded-xl border border-edge bg-panel">
        {actions.map((a) => {
          const Icon = quickActionIcon(a);
          return (
            <li key={a.href + a.label}>
              <Link
                href={a.href}
                className="group flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-panel-3"
              >
                <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-panel-2 text-ink-faint transition-colors group-hover:bg-teal/10 group-hover:text-teal">
                  <Icon size={13} strokeWidth={1.8} aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-medium text-ink">{a.label}</span>
                  <span className="mt-px block truncate text-[10.5px] text-ink-faint">{a.detail}</span>
                </span>
                <ArrowRight size={13} aria-hidden className="shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default async function OverviewPage() {
  const h = await headers();
  const req = new Request("http://nightshift.local/", {
    headers: {
      ...(h.get("cookie") ? { cookie: h.get("cookie") as string } : {}),
      ...(h.get("authorization") ? { authorization: h.get("authorization") as string } : {}),
    },
  });
  const identity = callerIdentity(req);
  const address = identity.kind === "user" ? identity.address : null;
  const operator = identity.kind === "operator";
  const signedIn = operator || address !== null;

  // Five bounded reads, outcomes carried separately from content. The buyer
  // and commerce stores are wallet-scoped: the operator identity holds no
  // address, so those sources are genuinely absent (distinct from failed).
  // Watches are deployment-level monitors — read for every signed-in view,
  // labeled as workspace-wide in the pulse grid. The node's public catalogs
  // ride the SAME wave: they are independent of every store read, so a memo
  // miss costs one parallel round-trip instead of a second sequential one
  // (the old order read the network only after all six stores settled).
  const [deskAll, assuranceAll, taskAll, buyerRecords, commerceAll, watchesAll, networkCatalogs, fleet] = await Promise.all([
    readBounded(listDeskInvestigations(), STORE_DEADLINE_MS),
    readBounded(listInvestigations(), STORE_DEADLINE_MS),
    readBounded(listTasks(), STORE_DEADLINE_MS),
    address !== null ? readBounded(listBuyerJobs(address), STORE_DEADLINE_MS) : Promise.resolve(null),
    address !== null ? readBounded(listCommerceJobs(address), STORE_DEADLINE_MS) : Promise.resolve(null),
    readBounded(listWatches(), STORE_DEADLINE_MS),
    readBounded(
      Promise.all([fetchMiners(), fetchIntents(), fetchValidators()]),
      NETWORK_DEADLINE_MS,
    ),
    readBounded(collectFleet(), RELIABILITY_DEADLINE_MS),
  ]);

  // Caller projections preserve the failed/empty distinction: a failed read
  // stays null through the projection, an empty one becomes an empty array.
  // Every source is then narrowed to the caller's OWN records (ownRecords):
  // the API projections also carry other wallets' tasks as redacted discovery
  // views and the demonstration assurance files for everyone — right for
  // /history's discovery contract, wrong for a personal dashboard, where they
  // made the snapshot counts identical for every signed-in visitor, including
  // brand-new wallets with no records of their own. The operator keeps the
  // global picture: the deployment is theirs.
  const desk = ownRecords(deskAll, operator, address);
  const assurance = ownRecords(
    assuranceAll ? investigationsForCaller(req, assuranceAll).investigations : null,
    operator,
    address,
  );
  // Tasks use the payer-aware variant: terminal asks recorded the paying
  // wallet as terminal.payerAddress (and now as owner too), and the personal
  // snapshot must count asks signed by THIS wallet as the caller's own.
  const tasks = ownTasks(taskAll ? tasksForCaller(req, taskAll).tasks : null, operator, address);

  const buyerViewsResult = await runSectionAsync(async () => {
    if (!buyerRecords) return null;
    if (buyerRecords.length === 0) return [];
    return Promise.all(buyerRecords.slice(0, 20).map((r) => buildBuyerJobView(r)));
  });
  const buyerViews = buyerViewsResult.ok ? buyerViewsResult.value : null;

  // The network family (miners, intents, validators) was read in the wave
  // above, parallel with the stores; its Outcome shape keeps a failed catalog
  // distinct from an empty one inside the band.
  const directory = networkCatalogs
    ? runSection(() =>
        buildNetworkDirectory({
          miners: networkCatalogs[0].status === "ok" ? networkCatalogs[0].payload : null,
          intents: networkCatalogs[1].status === "ok" ? networkCatalogs[1].payload : null,
          validators: networkCatalogs[2].status === "ok" ? networkCatalogs[2].payload : null,
        }),
      )
    : null;

  const input = {
    desk,
    assurance,
    tasks,
    buyerViews,
    commerceJobs: commerceAll,
    watches: watchesAll,
    buyerScoped: address !== null,
    operator,
    signedIn,
  };

  const failedNames = new Set<string>();
  if (desk === null) failedNames.add("Deal Desk store");
  if (assurance === null) failedNames.add("Assurance store");
  if (tasks === null) failedNames.add("Run store");
  if (watchesAll === null) failedNames.add("Watches store");
  if (address !== null && buyerViews === null) failedNames.add("Buyer jobs store");
  if (address !== null && commerceAll === null) failedNames.add("Commerce store");

  // Sections are isolated: one broken section renders its own honest failure
  // and retry — it never takes the page down. A section also reports failure
  // when its SOURCES failed (null inputs), so a dead store can never render
  // as a tidy empty list.
  const snapshot = runSection(() => buildSnapshot(input));
  const work = runSection(() => buildWorkInProgress(input, Date.now()));
  const recent = runSection(() => buildRecentActivity(input));
  const workspacePulses = signedIn ? runSection(() => buildWorkspaceSections(input)) : null;
  const network = runSection(() => buildNetworkStatus());
  const quickAccess = runSection(() => buildQuickAccess({ signedIn, operator, desk }));
  // The awaiting breakdown is only rendered beside the list it explains; a
  // failed run store keeps both the stat and this line honest (never 0).
  const breakdown = tasks !== null ? runSection(() => buildAwaitingBreakdown(input)) : null;
  const spend = tasks !== null ? runSection(() => buildSpendSummary(input)) : null;

  const workSourcesFailed =
    desk === null || tasks === null || assurance === null || (input.buyerScoped && buyerViews === null);
  const recentSourcesFailed = workSourcesFailed || (input.buyerScoped && commerceAll === null);

  const nothingAtAll =
    signedIn &&
    desk !== null &&
    assurance !== null &&
    tasks !== null &&
    desk.length === 0 &&
    assurance.length === 0 &&
    tasks.length === 0 &&
    (input.buyerScoped === false ||
      ((buyerViews ?? []).length === 0 && (input.commerceJobs ?? []).length === 0));

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10">
      {/* Hero header — a real command centre title, with a soft gradient wash
          behind it so the page opens with presence instead of a bare line. */}
      <header className="relative overflow-hidden rounded-3xl border border-edge bg-panel px-6 py-8 sm:px-8 sm:py-10">
        <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full bg-teal/10 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-20 -left-16 size-64 rounded-full bg-amber/10 blur-3xl" />
        <div className="relative flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="max-w-[60ch]">
            <p className="x-label !text-[11px]">OVERVIEW</p>
            <h1 className="mt-2 text-[40px] font-semibold leading-[1.05] tracking-tight text-ink sm:text-[52px]">
              Your command centre.
            </h1>
            <p className="mt-3 max-w-[52ch] text-[14px] leading-relaxed text-ink-soft">
              Every investigation, run, and approval in one place — what is moving, what waits on you, and what came
              back. Nothing is estimated; only what actually happened is shown.
            </p>
          </div>
          {failedNames.size > 0 ? (
            <p className="pb-1.5 text-[11.5px] text-risk" role="status">
              {`${failedNames.size} record ${failedNames.size === 1 ? "store" : "stores"} unreadable — partial view`}
            </p>
          ) : signedIn ? null : (
            <p className="pb-1.5 text-[11.5px] text-ink-faint">Sign in to read your records</p>
          )}
        </div>
      </header>

      {snapshot.ok ? <SnapshotStrip stats={snapshot.value} failedNames={failedNames} /> : <FailureNote what="operational snapshot" />}

      {/* One split, one grammar. The left column is the action stream — full-width
          list rows only (work, quick access, outcomes), every block the same
          divided-list anatomy, so no orientation ever fights another and no tile
          stretches into a field of empty space. The rail is compact context:
          money, the live watch, the deployment rails. Full-width sections (the
          workspace directory and the network band below) sit outside the split;
          40px separates zones, 24px separates blocks inside a column. */}
      <div className="mt-8 grid items-start gap-4 sm:gap-5 lg:grid-cols-12 lg:gap-6">
        <div className="flex min-w-0 flex-col gap-4 sm:gap-5 lg:col-span-8">
          {/* Records are personal: signed out, the column carries the sign-in
              card instead of a peek at someone else's (or fixture) data. */}
          {!signedIn && (
            <div className="rounded-2xl border border-edge bg-panel px-5 py-5 sm:px-6">
              <p className="text-[13.5px] font-semibold text-ink">Your files live behind your wallet.</p>
              <p className="mt-1.5 max-w-[54ch] text-[12.5px] leading-relaxed text-ink-soft">
                Sign in once and this page fills with the investigations you opened, the answers that came back, and
                anything waiting for your approval. Nothing is estimated or pre-filled.
              </p>
              <div className="mt-4">
                <WalletSignIn />
              </div>
            </div>
          )}

          {/* Bento row: work list (wide) + quick access (narrow) side by side
              on desktop, stacked on mobile. */}
          <div className="grid gap-4 sm:gap-5 lg:grid-cols-3">
            <div className="lg:col-span-2">
              {signedIn &&
                (work.ok && !workSourcesFailed ? (
                  <WorkSection rows={work.value} failed={false} breakdown={breakdown && breakdown.ok ? breakdown.value : null} />
                ) : (
                  <WorkSection rows={[]} failed breakdown={null} />
                ))}
            </div>
            <div className="lg:col-span-1">
              {quickAccess.ok ? <QuickAccessSection actions={quickAccess.value} /> : <FailureNote what="quick access" />}
            </div>
          </div>

          {signedIn &&
            (recent.ok && !recentSourcesFailed ? (
              <RecentSection rows={recent.value} failed={false} />
            ) : (
              <RecentSection rows={[]} failed />
            ))}

          {signedIn && nothingAtAll && (
            <p className="text-[11.5px] leading-relaxed text-ink-faint">
              No files or runs are on record for this wallet yet. When you open an investigation or run an ask, it shows
              up here — and only what actually happened is ever shown.
            </p>
          )}
        </div>

        <aside className="flex min-w-0 flex-col gap-4 sm:gap-5 lg:col-span-4 lg:sticky lg:top-20 lg:self-start">
          {/* The context rail, grouped money → live watch → config: spend, the
              providers under watch, and the deployment rails — infrastructure
              belongs at the end. */}
          {signedIn && <SpendCard summary={spend && spend.ok ? spend.value : null} unreadable={tasks === null} />}
          <ReliabilityCard fleet={fleet?.providers ?? null} />
          {network.ok ? <NetworkSection items={network.value} /> : <FailureNote what="network status" />}
        </aside>
      </div>

      {signedIn &&
        (workspacePulses && workspacePulses.ok ? (
          <WorkspaceSections pulses={workspacePulses.value} />
        ) : (
          <div className="mt-10">
            <FailureNote what="workspace-section stores" />
          </div>
        ))}

      {/* The network band closes the page: personal state first (snapshot, work,
          outcomes, the domains that hold them), the platform behind every answer
          last — one clearly marked section with the live counts and the honest
          unavailable state when the node cannot be read. */}
      {directory && directory.ok ? (
        <NetworkBand data={directory.value} />
      ) : (
        <div className="mt-10 rounded-2xl border border-edge bg-panel/60 px-4 py-4 sm:px-6 sm:py-5" aria-label="The Telegraph network">
          <p className="x-label !text-[11px]">THE TELEGRAPH NETWORK — LIVE</p>
          <p role="status" className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">
            The node&apos;s public catalog could not be read just now, so the miner, intent and validator counts are
            shown as unavailable rather than zero.{" "}
            <Link href="/miners" className="font-medium text-teal underline decoration-teal/30 underline-offset-2 hover:no-underline">
              Try the miner directory directly
            </Link>{" "}
            — it retries against the node on its own page.
          </p>
        </div>
      )}
    </div>
  );
}
