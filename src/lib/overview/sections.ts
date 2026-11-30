/**
 * Overview section builders — pure functions over already-fetched,
 * caller-projected records, each executed inside `runSection`.
 *
 * Two contracts govern this module:
 *
 * 1. ISOLATION — a section that cannot be built fails ALONE (runSection). The
 *    recurring Overview failure was one malformed persisted record throwing
 *    in a shared map during the server render, killing the entire page.
 *
 * 2. HONESTY ABOUT AVAILABILITY — every builder receives `null` for a source
 *    whose read FAILED and an empty array for a source that read fine and
 *    genuinely holds nothing. A null source never renders as zero: the
 *    snapshot shows "n/a" with the source named as unreadable, and the page
 *    shows a retry action. An empty store renders "0 / none" because it is a
 *    fact, not a fallback.
 *
 * Nothing here synthesizes data: no placeholder activity, no invented
 * states, no decorative widgets.
 */

import { activityTitle } from "@/lib/terminal/activity";
// money must come from the shared server-safe module: importing a value from
// a "use client" module into server code yields an opaque reference that
// throws when called during SSR (see src/lib/ui/format.ts).
import { money } from "@/lib/ui/format";
import { deskSubjectLine } from "@/lib/desk/create";
import type { DeskInvestigation } from "@/lib/desk/types";
import type { Investigation } from "@/lib/assurance/types";
import type { TaskRecord } from "@/lib/engine/types";
import type { BuyerJobView } from "@/lib/acp/buyer";
import type { CommerceJob } from "@/lib/commerce/types";
import type { WatchConfig } from "@/lib/watch/types";
import { MINDS } from "@/lib/minds/registry";
import type { MinerRunRecord } from "@/lib/miner-activity";
import type { NetworkIntent, NetworkMiner, NetworkValidator } from "@/lib/explorer/network";

export type SectionResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Run one section's builder; a throw becomes that section's failure, alone. */
export function runSection<T>(build: () => T): SectionResult<T> {
  try {
    return { ok: true, value: build() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "unknown error" };
  }
}

/** Async variant for sections whose builder awaits further store reads. */
export async function runSectionAsync<T>(build: () => Promise<T>): Promise<SectionResult<T>> {
  try {
    return { ok: true, value: await build() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "unknown error" };
  }
}

/* ------------------------------------------------------------------ */
/* Shared vocabulary                                                   */
/* ------------------------------------------------------------------ */

const TASK_RUNNING = new Set(["created", "planning", "executing", "verifying"]);
const BUYER_OPEN = new Set(["submitted", "reading", "awaiting_payment", "processing", "review_delivery"]);

export interface OverviewInput {
  /** Caller-projected records. `null` means THE READ FAILED — never an empty store. */
  desk: DeskInvestigation[] | null;
  assurance: Investigation[] | null;
  tasks: TaskRecord[] | null;
  buyerViews: BuyerJobView[] | null;
  commerceJobs: CommerceJob[] | null;
  /** Deployment-level monitors (operator-managed, no per-wallet owner). */
  watches: WatchConfig[] | null;
  /** Miner executions served by this deployment (network traffic, never wallet-scoped). */
  minerRuns: MinerRunRecord[] | null;
  buyerScoped: boolean;
  operator: boolean;
  signedIn: boolean;
}

const tsOf = (iso: string | number | null | undefined): number => {
  if (typeof iso === "number") return iso;
  if (typeof iso === "string") {
    const t = Date.parse(iso);
    if (Number.isFinite(t)) return t;
  }
  return 0;
};

const timeOf = (ts: number) =>
  ts > 0 ? new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

/**
 * The personal dashboard counts ONLY the caller's own records.
 *
 * The API projections deliberately hand a wallet user everyone else's tasks as
 * redacted, discovery-level views (that is /history's discovery contract), but
 * the Overview is a PERSONAL picture: counting redacted foreign tasks made the
 * snapshot ("In progress", "Awaiting you", "Completed") show deployment-wide
 * identical numbers to every signed-in visitor, including brand-new wallets
 * with no records of their own. The operator keeps the global picture — the
 * deployment is theirs. A failed read stays null through this helper; an
 * anonymous caller (no wallet, not operator) has no records at all.
 */
export function ownRecords<T extends { owner?: string | null }>(
  records: T[] | null,
  operator: boolean,
  address: string | null,
): T[] | null {
  if (records === null) return null;
  if (operator) return records;
  if (address === null) return [];
  const want = address.toLowerCase();
  return records.filter((r) => (r.owner ?? "").toLowerCase() === want);
}

/* ------------------------------------------------------------------ */
/* A. Operational snapshot                                             */
/* ------------------------------------------------------------------ */

export interface SnapshotStat {
  key: "active" | "awaiting" | "buyer" | "completed";
  label: string;
  /** null = this stat has no count to show. Why it is null is carried in
   *  `why`: "failed" means the source read FAILED (render "store unreadable",
   *  risk tone — a retry is offered); "wallet-scoped" means this identity
   *  simply has no wallet-scoped source (render "wallet-scoped", faint). */
  count: number | null;
  why: "failed" | "wallet-scoped" | null;
  href: string;
}

export interface AwaitingBreakdown {
  /** Engine runs sitting on the approval gate. */
  runs: number;
  /** Assurance files with an open HOLD/ESCALATE decision. */
  decisions: number;
  /** Buyer jobs whose phase needs a wallet action. */
  buyer: number;
  total: number;
}

/**
 * What "Awaiting you" is made of. The snapshot stat and the work list both
 * derive from this builder, so the number can never disagree with the list —
 * the live Overview once claimed 9 items awaited while listing 2, because
 * the list dropped awaiting runs that carried no goal text.
 */
export function buildAwaitingBreakdown(input: OverviewInput): AwaitingBreakdown {
  const runs = (input.tasks ?? []).filter((t) => t.state === "awaiting_approval").length;
  const decisions = (input.assurance ?? []).filter(
    (a) => a.decision?.outcome === "HOLD" || a.decision?.outcome === "ESCALATE",
  ).length;
  const buyer = input.buyerScoped ? (input.buyerViews ?? []).filter((v) => v.action !== "none").length : 0;
  return { runs, decisions, buyer, total: runs + decisions + buyer };
}

export interface SpendSummary {
  /** Runs that recorded nonzero spend. */
  runs: number;
  spentUsdCents: number;
}

/** Recorded engine spend over the tasks the caller can see — real sums only. */
export function buildSpendSummary(input: OverviewInput): SpendSummary {
  let spentUsdCents = 0;
  let runs = 0;
  for (const t of input.tasks ?? []) {
    const spent = t.spend?.spentUsdCents;
    if (typeof spent === "number" && spent > 0) {
      spentUsdCents += spent;
      runs += 1;
    }
  }
  return { runs, spentUsdCents };
}

const statReady = (sources: unknown[]): boolean => sources.every((s) => s !== null);

export function buildSnapshot(input: OverviewInput): SnapshotStat[] {
  const buyerJobs = input.buyerScoped ? input.buyerViews : null;
  const commerce = input.buyerScoped ? input.commerceJobs : null;

  // In progress: runs executing now, files investigating, buyer jobs in flight.
  const activeSources: unknown[] = [input.tasks, input.desk, input.assurance];
  if (input.buyerScoped) activeSources.push(buyerJobs);
  const activeReady = statReady(activeSources);
  const active = activeReady
    ? (input.tasks as TaskRecord[]).filter((t) => TASK_RUNNING.has(t.state)).length +
      (input.desk as DeskInvestigation[]).filter((d) => d.status === "collecting").length +
      (input.assurance as Investigation[]).filter((a) => a.status === "collecting").length +
      (input.buyerScoped ? (buyerJobs as BuyerJobView[]).filter((v) => BUYER_OPEN.has(v.phase)).length : 0)
    : null;

  // Awaiting you: the approval gate, HOLD/ESCALATE decisions, buyer actions —
  // one shared breakdown so the stat and the work list cannot drift apart.
  const awaitingSources: unknown[] = [input.tasks, input.assurance];
  if (input.buyerScoped) awaitingSources.push(buyerJobs);
  const awaitingReady = statReady(awaitingSources);
  const awaitingBreakdown = awaitingReady ? buildAwaitingBreakdown(input) : null;
  const awaiting = awaitingBreakdown ? awaitingBreakdown.total : null;

  // Completed: everything that reached an outcome.
  const completedSources: unknown[] = [input.tasks, input.desk, input.assurance];
  if (input.buyerScoped) completedSources.push(buyerJobs, commerce);
  const completedReady = statReady(completedSources);
  const completed = completedReady
    ? (input.tasks as TaskRecord[]).filter((t) => t.state === "completed").length +
      (input.desk as DeskInvestigation[]).filter((d) => d.status === "reported").length +
      (input.assurance as Investigation[]).filter((a) => a.decision !== null).length +
      (input.buyerScoped
        ? (buyerJobs as BuyerJobView[]).filter((v) => v.phase === "completed").length +
          (commerce as CommerceJob[]).filter((j) => j.status === "fulfilled").length
        : 0)
    : null;

  // Buyer jobs open: wallet-scoped. A wallet session with a failed read
  // reports "failed"; the operator identity reports the source as absent
  // rather than pretending to have counted.
  const buyerCount = input.buyerScoped
    ? buyerJobs
      ? (buyerJobs as BuyerJobView[]).filter((v) => BUYER_OPEN.has(v.phase)).length
      : null
    : null;
  const buyerWhy: SnapshotStat["why"] = input.buyerScoped ? (buyerJobs ? null : "failed") : "wallet-scoped";

  return [
    { key: "active", label: "In progress", count: active, why: active ? null : activeReady ? null : "failed", href: "#work" },
    { key: "awaiting", label: "Awaiting you", count: awaiting, why: awaiting ? null : awaitingReady ? null : "failed", href: "#work" },
    { key: "buyer", label: "Buyer jobs open", count: buyerCount, why: buyerCount !== null ? null : buyerWhy, href: "/buyer" },
    { key: "completed", label: "Completed", count: completed, why: completed ? null : completedReady ? null : "failed", href: "#recent" },
  ];
}

/* ------------------------------------------------------------------ */
/* B. Work in progress                                                 */
/* ------------------------------------------------------------------ */

export interface WorkRow {
  href: string;
  kindLabel: string;
  title: string;
  stateLabel: string;
  nextAction: string;
  awaiting: boolean;
  updatedTs: number;
}

const STALE_COLLECTING_MS = 48 * 60 * 60 * 1000;

export function buildWorkInProgress(input: OverviewInput, now: number): WorkRow[] {
  const rows: WorkRow[] = [];

  for (const t of input.tasks ?? []) {
    if (t.state === "awaiting_approval") {
      // Every run on the approval gate is listed, goal text or not: the
      // snapshot counts it, so dropping it here would lie by omission (the
      // live page claimed "9 awaiting" while the list showed only the two
      // HOLD files). activityTitle falls back to the recorded intent when
      // the goal is empty.
      rows.push({
        href: `/activity/${t.id}`,
        kindLabel: "Run",
        title: activityTitle(t),
        stateLabel: "Awaiting approval",
        nextAction: "Review and approve the plan before anything is spent",
        awaiting: true,
        updatedTs: tsOf(t.updatedAt),
      });
    } else if (TASK_RUNNING.has(t.state) && t.goal) {
      rows.push({
        href: `/activity/${t.id}`,
        kindLabel: "Run",
        title: activityTitle(t),
        stateLabel: "Executing",
        nextAction: "",
        awaiting: false,
        updatedTs: tsOf(t.updatedAt),
      });
    }
  }

  for (const d of input.desk ?? []) {
    const opened = tsOf(d.createdAt);
    if (d.status === "collecting") {
      const stale = now - opened > STALE_COLLECTING_MS;
      rows.push({
        href: `/desk/${d.id}`,
        kindLabel: "Deal Desk",
        title: `${d.reference} · ${deskSubjectLine(d)}`,
        stateLabel: stale ? "Investigating — longer than usual" : "Investigating",
        nextAction: stale ? "Open the file and check what the runs came back with" : "",
        awaiting: false,
        updatedTs: tsOf(d.updatedAt) || opened,
      });
    } else if (d.status === "draft") {
      rows.push({
        href: `/desk/${d.id}`,
        kindLabel: "Deal Desk",
        title: `${d.reference} · ${deskSubjectLine(d)}`,
        stateLabel: "Draft — not run yet",
        nextAction: "Run the investigation when you are ready",
        awaiting: true,
        updatedTs: tsOf(d.updatedAt) || opened,
      });
    }
  }

  for (const a of input.assurance ?? []) {
    const opened = tsOf(a.createdAt);
    const updated = tsOf(a.updatedAt) || opened;
    if (a.decision?.outcome === "HOLD" || a.decision?.outcome === "ESCALATE") {
      rows.push({
        href: `/assurance/${a.id}`,
        kindLabel: "Assurance",
        title: `${a.reference} · ${a.counterparty?.legalName || "counterparty not recorded"}`,
        stateLabel: `Assessed — ${a.decision.outcome}`,
        nextAction: `Review the ${a.decision.outcome} decision before settling`,
        awaiting: true,
        updatedTs: updated,
      });
    } else if (a.status === "collecting") {
      rows.push({
        href: `/assurance/${a.id}`,
        kindLabel: "Assurance",
        title: `${a.reference} · ${a.counterparty?.legalName || "counterparty not recorded"}`,
        stateLabel: "Verifying",
        nextAction: "",
        awaiting: false,
        updatedTs: updated,
      });
    }
  }

  for (const v of input.buyerViews ?? []) {
    if (!BUYER_OPEN.has(v.phase)) continue;
    rows.push({
      href: "/buyer",
      kindLabel: "Buyer job",
      title: `${v.buyer.offering} · ${v.buyer.key}`,
      stateLabel: v.phaseLabel,
      nextAction:
        v.action === "fund"
          ? "Review the provider price and fund the escrow"
          : v.action === "review"
            ? "Review the deliverable and release or reject"
            : "",
      awaiting: v.action !== "none",
      updatedTs: tsOf(v.buyer.updatedAt) || tsOf(v.buyer.createdAt),
    });
  }

  return rows.sort((a, b) => b.updatedTs - a.updatedTs).slice(0, 10);
}

/* ------------------------------------------------------------------ */
/* C. Recent activity                                                  */
/* ------------------------------------------------------------------ */

export interface ActivityRow {
  href: string;
  kindLabel: string;
  title: string;
  meta: string;
  ts: number;
  failed: boolean;
}

export function buildRecentActivity(input: OverviewInput): ActivityRow[] {
  const rows: ActivityRow[] = [];

  for (const d of input.desk ?? []) {
    if (d.status !== "reported") continue;
    const confidence = d.report?.confidence ? ` · ${d.report.confidence.replaceAll("_", " ")}` : "";
    rows.push({
      href: `/desk/${d.id}`,
      kindLabel: "Deal Desk",
      title: `${d.reference} · ${deskSubjectLine(d)}`,
      meta: `Report ready${confidence}`,
      ts: tsOf(d.updatedAt) || tsOf(d.createdAt),
      failed: false,
    });
  }
  for (const a of input.assurance ?? []) {
    if (a.decision === null) continue;
    rows.push({
      href: `/assurance/${a.id}`,
      kindLabel: "Assurance",
      title: `${a.reference} · ${a.counterparty?.legalName || "counterparty not recorded"}`,
      meta: `Decision: ${a.decision.outcome}`,
      ts: tsOf(a.updatedAt) || tsOf(a.createdAt),
      failed: a.decision.outcome === "ESCALATE",
    });
  }
  for (const t of input.tasks ?? []) {
    if (t.state === "completed" && t.goal) {
      const spent = typeof t.spend?.spentUsdCents === "number" ? t.spend.spentUsdCents : 0;
      rows.push({
        href: `/activity/${t.id}`,
        kindLabel: "Run",
        title: activityTitle(t),
        meta: spent > 0 ? `Answered · ${money(spent)}` : "Answered",
        ts: tsOf(t.createdAt),
        failed: false,
      });
    } else if ((t.state === "failed" || t.state === "blocked") && t.goal) {
      rows.push({
        href: `/activity/${t.id}`,
        kindLabel: "Run",
        title: activityTitle(t),
        meta: "Failed — open the run for the recorded reason",
        ts: tsOf(t.createdAt),
        failed: true,
      });
    }
  }
  for (const v of input.buyerViews ?? []) {
    if (v.phase !== "completed" && v.phase !== "failed" && v.phase !== "rejected" && v.phase !== "expired") continue;
    rows.push({
      href: "/buyer",
      kindLabel: "Buyer job",
      title: `${v.buyer.offering} · ${v.buyer.key}`,
      meta: v.phaseLabel,
      ts: tsOf(v.buyer.updatedAt) || tsOf(v.buyer.createdAt),
      failed: v.phase === "failed" || v.phase === "rejected" || v.phase === "expired",
    });
  }
  for (const j of input.commerceJobs ?? []) {
    rows.push({
      href: "/buyer",
      kindLabel: "Commerce",
      title: `${j.offeringId} · ${j.section.replaceAll("_", " ")}`,
      // The intro rail RECORDS the $0.01 price on the receipt — no wallet is
      // ever charged (no signature, no escrow, no on-chain movement), and the
      // row says so rather than reading like a payment.
      meta: j.status === "fulfilled" ? `Delivered · ${money(j.priceUsdCents)} recorded — nothing charged` : "Failed",
      ts: tsOf(j.updatedAt) || tsOf(j.createdAt),
      failed: j.status !== "fulfilled",
    });
  }
  // Watches are deployment-level monitors; a configured or re-checked watch
  // is a real workspace event even though it is not a per-wallet record.
  for (const w of input.watches ?? []) {
    const lastSummary = Object.values(w.fingerprints ?? {}).find((f) => f.summary)?.summary;
    const checked = w.lastCheckedAt ?? 0;
    const ts = Math.max(w.updatedAt || 0, w.createdAt || 0, checked);
    rows.push({
      href: "/console",
      kindLabel: "Watch",
      title: `${w.name} · ${w.protocol}`,
      meta:
        checked > 0
          ? lastSummary
            ? `Last check ${timeOf(checked)} · latest change: ${lastSummary}`
            : `Last check ${timeOf(checked)} · no change recorded`
          : `${w.sources.length} source${w.sources.length === 1 ? "" : "s"} configured · never checked yet`,
      ts,
      failed: false,
    });
  }

  // Miner executions are deployment-level too: the network called OUR
  // endpoints. They belong in the same recent feed as everything else the
  // workspace did, with the verdict as the outcome line.
  for (const r of input.minerRuns ?? []) {
    const confidence =
      typeof r.confidence === "number" ? ` · confidence ${r.confidence.toFixed(2)}` : "";
    const question = r.question ? ` — “${r.question.slice(0, 90)}”` : "";
    rows.push({
      href: "/miners",
      kindLabel: "Miner",
      title: `${r.slug} · ${r.intent.replaceAll("_", " ")}`,
      meta: `${r.verdict ?? "answered"}${confidence} · ${r.latencyMs}ms${question}`,
      ts: r.ts,
      failed: r.available === false,
    });
  }

  return rows.sort((a, b) => b.ts - a.ts).slice(0, 12);
}

/* ------------------------------------------------------------------ */
/* C2. Workspace sections — every domain, one grid                     */
/* ------------------------------------------------------------------ */

export interface PulseCount {
  label: string;
  /** null renders an honest dash: the domain has no such counter. */
  count: number;
}

export interface SectionPulse {
  href: string;
  label: string;
  description: string;
  counts: PulseCount[];
  /** Title of the most recent record in the domain, when one exists. */
  latestLabel: string | null;
  latestTs: number;
  /** True when the source read FAILED (render unavailable, risk tone). */
  failed: boolean;
  /** True when the domain exists only for wallet sessions (operator sees the
   *  honest "wallet-scoped" note rather than a zero). */
  walletScoped: boolean;
}

const TASK_JOB_LABEL: Record<NonNullable<TaskRecord["jobType"]>, string> = {
  goal: "Run",
  protocol_watch: "Watch check",
  terminal_request: "Terminal ask",
  mind_investigation: "Mind investigation",
  index_desk: "Index desk",
  capability_run: "Capability run",
};

/**
 * One pulse per workspace domain — the Overview used to surface only the
 * Deal Desk / Assurance / run family, which made the watches, terminal asks,
 * mind investigations, index-desk work and the minds catalogue invisible on
 * the page that claims to be the operational picture. Every domain here is
 * built from the SAME stores the section pages read; nothing is estimated.
 * A failed read marks its pulse failed alone; a wallet-scoped domain says so
 * for the operator identity instead of rendering a fake zero.
 */
export function buildWorkspaceSections(input: OverviewInput): SectionPulse[] {
  const tasks = input.tasks ?? [];
  const byJob = (jt: TaskRecord["jobType"]) => tasks.filter((t) => (t.jobType ?? "goal") === jt);
  const latestOf = (rows: Array<{ title: string; ts: number }>): { label: string | null; ts: number } => {
    const top = rows.sort((a, b) => b.ts - a.ts)[0];
    return { label: top?.title ?? null, ts: top?.ts ?? 0 };
  };
  const taskTitle = (t: TaskRecord) => (t.goal ? activityTitle(t) : `${TASK_JOB_LABEL[t.jobType ?? "goal"]} ${t.id.slice(0, 8)}`);

  // Runs family.
  const running = tasks.filter((t) => TASK_RUNNING.has(t.state));
  const awaiting = tasks.filter((t) => t.state === "awaiting_approval");
  const runLatest = latestOf(tasks.filter((t) => TASK_RUNNING.has(t.state) || t.state === "completed").map((t) => ({ title: taskTitle(t), ts: tsOf(t.updatedAt) || tsOf(t.createdAt) })));

  // Desk + assurance.
  const desk = input.desk ?? [];
  const assurance = input.assurance ?? [];
  const deskLatest = latestOf(desk.map((d) => ({ title: `${d.reference} · ${deskSubjectLine(d)}`, ts: tsOf(d.updatedAt) || tsOf(d.createdAt) })));
  const assuranceLatest = latestOf(assurance.map((a) => ({ title: `${a.reference} · ${a.counterparty?.legalName || "counterparty not recorded"}`, ts: tsOf(a.updatedAt) || tsOf(a.createdAt) })));

  // Buyer + commerce (wallet-scoped).
  const buyerViews = input.buyerScoped ? input.buyerViews ?? [] : null;
  const commerce = input.buyerScoped ? input.commerceJobs ?? [] : null;
  const buyerLatest = buyerViews
    ? latestOf(buyerViews.map((v) => ({ title: `${v.buyer.offering} · ${v.buyer.key}`, ts: tsOf(v.buyer.updatedAt) || tsOf(v.buyer.createdAt) })))
    : { label: null, ts: 0 };
  const commerceLatest = commerce
    ? latestOf(commerce.map((j) => ({ title: `${j.offeringId} · ${j.section.replaceAll("_", " ")}`, ts: tsOf(j.updatedAt) || tsOf(j.createdAt) })))
    : { label: null, ts: 0 };

  // Watches (deployment-level), terminal asks, mind investigations, minds catalogue.
  const watches = input.watches ?? [];
  const watchLatest = latestOf(watches.map((w) => ({ title: `${w.name} · ${w.protocol}`, ts: Math.max(w.updatedAt || 0, w.createdAt || 0) })));
  const terminalAsks = byJob("terminal_request");
  const terminalLatest = latestOf(terminalAsks.map((t) => ({ title: taskTitle(t), ts: tsOf(t.updatedAt) || tsOf(t.createdAt) })));
  const mindInvestigations = byJob("mind_investigation");
  const mindRunLatest = latestOf(mindInvestigations.map((t) => ({ title: taskTitle(t), ts: tsOf(t.updatedAt) || tsOf(t.createdAt) })));
  const indexDesk = byJob("index_desk");
  const indexLatest = latestOf(indexDesk.map((t) => ({ title: taskTitle(t), ts: tsOf(t.updatedAt) || tsOf(t.createdAt) })));
  const mindsAvailable = MINDS.filter((m) => m.status === "available").length;

  return [
    {
      href: "/activity",
      label: "Runs",
      description: "Engine runs: goals planned, executed and verified with recorded spend.",
      counts: [
        { label: "executing", count: running.length },
        { label: "awaiting approval", count: awaiting.length },
        { label: "completed", count: tasks.filter((t) => t.state === "completed").length },
      ],
      latestLabel: runLatest.label,
      latestTs: runLatest.ts,
      failed: input.tasks === null,
      walletScoped: false,
    },
    {
      href: "/desk",
      label: "Deal Desk",
      description: "Specialised investigations with guided forms and evidence reports.",
      counts: [
        { label: "investigating", count: desk.filter((d) => d.status === "collecting").length },
        { label: "reported", count: desk.filter((d) => d.status === "reported").length },
      ],
      latestLabel: deskLatest.label,
      latestTs: deskLatest.ts,
      failed: input.desk === null,
      walletScoped: false,
    },
    {
      href: "/assurance",
      label: "Assurance",
      description: "Settlement-grade transaction files with recorded decisions.",
      counts: [
        { label: "verifying", count: assurance.filter((a) => a.status === "collecting").length },
        { label: "decided", count: assurance.filter((a) => a.decision !== null).length },
        { label: "hold/escalate", count: assurance.filter((a) => a.decision?.outcome === "HOLD" || a.decision?.outcome === "ESCALATE").length },
      ],
      latestLabel: assuranceLatest.label,
      latestTs: assuranceLatest.ts,
      failed: input.assurance === null,
      walletScoped: false,
    },
    {
      href: "/terminal",
      label: "Terminal",
      description: "Guided and raw asks straight into the engine, recorded like every run.",
      counts: [{ label: "asks recorded", count: terminalAsks.length }],
      latestLabel: terminalLatest.label,
      latestTs: terminalLatest.ts,
      failed: input.tasks === null,
      walletScoped: false,
    },
    {
      href: "/buyer",
      label: "Buyer jobs",
      description: "Agent-commerce jobs: fund the escrow, review the delivery, release or reject.",
      counts: [
        { label: "open", count: buyerViews ? buyerViews.filter((v) => BUYER_OPEN.has(v.phase)).length : 0 },
        { label: "completed", count: buyerViews ? buyerViews.filter((v) => v.phase === "completed").length : 0 },
      ],
      latestLabel: buyerLatest.label,
      latestTs: buyerLatest.ts,
      failed: input.buyerScoped && input.buyerViews === null,
      walletScoped: !input.buyerScoped,
    },
    {
      href: "/buyer",
      label: "Commerce",
      description: "The intro rail's recorded receipts — priced, never charged.",
      counts: [{ label: "receipts", count: commerce ? commerce.length : 0 }],
      latestLabel: commerceLatest.label,
      latestTs: commerceLatest.ts,
      failed: input.buyerScoped && input.commerceJobs === null,
      walletScoped: !input.buyerScoped,
    },
    {
      href: "/console",
      label: "Watches",
      description: "Deployment monitors that poll protocol sources and report changes.",
      counts: [
        { label: "configured", count: watches.length },
        { label: "sources", count: watches.reduce((n, w) => n + w.sources.length, 0) },
        { label: "checked", count: watches.filter((w) => w.lastCheckedAt !== null).length },
      ],
      latestLabel: watchLatest.label,
      latestTs: watchLatest.ts,
      failed: input.watches === null,
      walletScoped: false,
    },
    {
      href: "/minds",
      label: "Minds",
      description: "Specialist intelligence capabilities with honest development status.",
      counts: [
        { label: "available", count: mindsAvailable },
        { label: "in catalogue", count: MINDS.length },
        { label: "investigations", count: mindInvestigations.length },
      ],
      latestLabel: mindRunLatest.label,
      latestTs: mindRunLatest.ts,
      failed: input.tasks === null,
      walletScoped: false,
    },
    {
      href: "/intelligence",
      label: "Index desk",
      description: "Index construction and methodology diligence workspaces.",
      counts: [{ label: "records", count: indexDesk.length }],
      latestLabel: indexLatest.label,
      latestTs: indexLatest.ts,
      failed: input.tasks === null,
      walletScoped: false,
    },
  ];
}

/* ------------------------------------------------------------------ */
/* D. Network status                                                   */
/* ------------------------------------------------------------------ */

export interface NetworkItem {
  label: string;
  configured: boolean;
  note: string;
}

/**
 * CONFIGURATION facts only — never live network statistics, never probe
 * counts, nothing that could drift into fabrication. What is configured is
 * checkable in one place and true for every visitor; the page never makes
 * the user wait on a health roundtrip (probe caches exist for /api/status,
 * but Overview renders on store reads alone).
 */
export function buildNetworkStatus(): NetworkItem[] {
  const configured = (key: string) => Boolean(process.env[key]);
  return [
    {
      label: "Telegraph settle rail",
      configured: configured("TELEGRAPH_EVM_PRIVATE_KEY"),
      note: "operator payer wallet for provider settlements",
    },
    {
      label: "Telegram intake",
      configured: configured("TELEGRAM_BOT_TOKEN"),
      note: "asks by message, same engine as the web",
    },
    {
      label: "Agent commerce (ACP)",
      configured: configured("ACP_ENABLED"),
      note: "programmatic buyer/provider job rail",
    },
    {
      label: "Base RPC",
      configured: true,
      note: "public Base endpoint with the engine's bundled fallback",
    },
  ];
}

/* ------------------------------------------------------------------ */
/* E. Network directory                                                */
/* ------------------------------------------------------------------ */

export interface NetworkDirectoryCard {
  href: string;
  label: string;
  description: string;
  /** Live headline number when its source read; null means no number. */
  count: number | null;
  /** Why there is no number: "failed" = the source read FAILED (render
   *  unavailable, risk tone — the directory pages retry against the node);
   *  "none-published" = the network genuinely publishes no registry for this
   *  role (a stated fact, never a zero and never a failure); null = the card
   *  simply has no count column. */
  why: "failed" | "none-published" | null;
}

export interface NetworkDirectoryData {
  cards: NetworkDirectoryCard[];
  /** The most-covered intents, for the direct filter chips into the catalog. */
  topIntents: Array<{ name: string; minerCount: number; href: string }>;
}

const DIRECTORY_META: ReadonlyArray<{
  href: string;
  label: string;
  description: string;
  countOf: "miners" | "intents" | "validators" | null;
  /** Why a card with countOf=null has no number (evaluators: the node
   *  publishes no roster — a stated fact). */
  whyWhenNoCount: NetworkDirectoryCard["why"];
}> = [
  {
    href: "/miners",
    label: "Miners",
    description: "Independent services with published endpoints and prices — routing picks the best available one per ask.",
    countOf: "miners",
    whyWhenNoCount: null,
  },
  {
    href: "/intents",
    label: "Intents",
    description: "The canonical registry of named kinds of question; miners declare what they serve, evaluators score per intent.",
    countOf: "intents",
    whyWhenNoCount: null,
  },
  {
    href: "/validators",
    label: "Validators",
    description: "The registered set that finalizes settlement for every answered round.",
    countOf: "validators",
    whyWhenNoCount: null,
  },
  {
    href: "/evaluators",
    label: "Evaluators",
    description: "The quality layer behind every ranking. The node publishes no evaluator roster — stated as a fact, never invented.",
    countOf: null,
    whyWhenNoCount: "none-published",
  },
  {
    href: "/signals",
    label: "Signals",
    description: "The live daemon feed of answers and outcomes as they land, filterable by kind.",
    countOf: null,
    whyWhenNoCount: null,
  },
  {
    href: "/developers",
    label: "Developers",
    description: "Integrate: the public endpoints, the x402 payment contract, miner registration.",
    countOf: null,
    whyWhenNoCount: null,
  },
];

/**
 * The network family, built for the Overview's band: real live counts where
 * the node publishes a registry, honest "unavailable" where a read FAILED,
 * and a stated "none published" where no registry exists. Same availability
 * honesty as the snapshot — a failed node read never renders as zero.
 */
export function buildNetworkDirectory(input: {
  miners: NetworkMiner[] | null;
  intents: NetworkIntent[] | null;
  validators: NetworkValidator[] | null;
}): NetworkDirectoryData {
  const cards = DIRECTORY_META.map((meta) => {
    if (meta.countOf === null) return { href: meta.href, label: meta.label, description: meta.description, count: null, why: meta.whyWhenNoCount };
    const source = input[meta.countOf];
    if (source === null) return { href: meta.href, label: meta.label, description: meta.description, count: null, why: "failed" as const };
    return { href: meta.href, label: meta.label, description: meta.description, count: source.length, why: null };
  });

  // The filter chips only exist when the intent registry actually read —
  // a failed registry must not render a fake chip row.
  const topIntents = input.intents
    ? [...input.intents]
        .sort((a, b) => b.miner_count - a.miner_count)
        .slice(0, 8)
        .filter((i) => i.intent_name ?? i.intent_id)
        .map((i) => ({
          name: (i.intent_name ?? i.intent_id).toLowerCase().replaceAll("_", " "),
          minerCount: i.miner_count,
          href: `/miners?intent=${encodeURIComponent(i.intent_name ?? i.intent_id)}`,
        }))
    : [];

  return { cards, topIntents };
}

/* ------------------------------------------------------------------ */
/* Quick access                                                        */
/* ------------------------------------------------------------------ */

export interface QuickAction {
  href: string;
  label: string;
  detail: string;
}

/** Deep, state-aware links — never a second navbar. */
export function buildQuickAccess(input: {
  signedIn: boolean;
  operator: boolean;
  desk: DeskInvestigation[] | null;
}): QuickAction[] {
  if (!input.signedIn) return [];
  const actions: QuickAction[] = [];
  const draft = (input.desk ?? []).find((d) => d.status === "draft");
  if (draft) {
    actions.push({
      href: `/desk/${draft.id}`,
      label: `Resume the draft ${draft.reference}`,
      detail: "This file was opened but never run.",
    });
  }
  actions.push({
    href: "/desk/new",
    label: "Open a new Deal Desk investigation",
    detail: "Guided forms straight into the workflows.",
  });
  actions.push({
    href: "/history",
    label: "Full run history",
    detail: "Every ask and file the stores hold, newest first.",
  });
  actions.push({
    href: "/terminal",
    label: "Ask from the Terminal",
    detail: "Guided or raw JSON, recorded like every run.",
  });
  actions.push({
    href: "/minds",
    label: "Run a Mind investigation",
    detail: "Specialist diligence capabilities on the same engine.",
  });
  if (input.operator) {
    actions.push({
      href: "/console",
      label: "Operator console",
      detail: "Approvals, watches and the spend ledger.",
    });
  }
  return actions;
}
