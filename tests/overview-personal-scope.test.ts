/**
 * The Overview is a PERSONAL dashboard.
 *
 * Regression (live production): the page fed the API projections straight
 * into the snapshot builders. Those projections deliberately include every
 * other wallet's tasks as redacted, discovery-level views (and the
 * demonstration assurance files for everyone), so the snapshot counts —
 * "In progress", "Awaiting you", "Completed" — were deployment-wide and
 * identical for every signed-in visitor, including brand-new wallets with no
 * records of their own. The page now narrows every source to the caller's
 * own records via ownRecords before any builder runs; these tests pin the
 * helper and the builders' behaviour over the narrowed input.
 */

import { describe, expect, it } from "vitest";

import { buildRecentActivity, buildSnapshot, buildWorkInProgress, ownRecords } from "@/lib/overview/sections";
import type { TaskRecord } from "@/lib/engine/types";
import type { Investigation } from "@/lib/assurance/types";
import type { DeskInvestigation } from "@/lib/desk/types";

const X = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const Y = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

let counter = 0;

function task(overrides: Partial<TaskRecord> & { owner?: string | null }): TaskRecord {
  counter += 1;
  return {
    id: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
    createdAt: 1_700_000_000_000 + counter,
    updatedAt: 1_700_000_050_000 + counter,
    state: "completed",
    goal: "Investigate MARA HOLDINGS INC, United States.",
    plan: null,
    events: [],
    spend: { limitUsdCents: 100, spentUsdCents: 0, entries: [] },
    permissions: { allowedActions: [], requiresApproval: false, maxRetries: 0 },
    criteria: {
      answerSane: false,
      goalIntent: "information",
      primarySource: "free",
      answerMaxAgeSeconds: 0,
      reconcileLedgerEntries: false,
      ownPaymentSettledOnChain: false,
      primaryVerifiedAgainstNodeSignal: false,
    },
    result: null,
    error: null,
    origin: { source: "web" },
    jobType: "mind_investigation",
    owner: overrides.owner ?? null,
    ...overrides,
  } as TaskRecord;
}

function assurance(owner: string | null, overrides: Partial<Investigation> = {}): Investigation {
  counter += 1;
  return {
    id: `assr-${counter}`,
    reference: `NS-ASR-${counter}`,
    kind: "assurance",
    createdAt: new Date(1_700_000_000_000 + counter).toISOString(),
    updatedAt: new Date(1_700_000_100_000 + counter).toISOString(),
    status: "reported",
    dataMode: "live",
    owner,
    counterparty: { legalName: `Counterparty ${counter}` },
    evidence: [],
    decision: { outcome: "PROCEED" },
    ...overrides,
  } as unknown as Investigation;
}

function desk(owner: string | null, overrides: Partial<DeskInvestigation> = {}): DeskInvestigation {
  counter += 1;
  return {
    id: `desk-${counter}`,
    reference: `NS-CP-${counter}`,
    kind: "desk",
    type: "counterparty_due_diligence",
    createdAt: new Date(1_700_000_000_000 + counter).toISOString(),
    updatedAt: new Date(1_700_000_100_000 + counter).toISOString(),
    status: "reported",
    dataMode: "live",
    owner,
    subject: { legalName: `Desk Subject ${counter}`, jurisdiction: "US" },
    unsupported: [],
    evidence: [],
    findings: [],
    report: null,
    runs: [],
    spendLimitUsdCents: 100,
    operator: { createdBy: "test", tenant: "test" },
    audit: [],
    ...overrides,
  } as DeskInvestigation;
}

describe("ownRecords — the personal dashboard counts only the caller's own records", () => {
  const tasks = [
    task({ owner: X, state: "completed" }),
    task({ owner: X, state: "awaiting_approval" }),
    task({ owner: Y, state: "completed" }),
    // The redacted discovery projection of a foreign task: owner omitted
    // entirely (publicTaskView does not carry it), goal blanked.
    task({ owner: undefined, state: "completed", goal: "" }),
  ];

  it("keeps only the wallet's own tasks for a signed-in user", () => {
    const scoped = ownRecords(tasks, false, X);
    expect(scoped).toHaveLength(2);
    expect(scoped!.every((t) => (t.owner ?? "").toLowerCase() === X)).toBe(true);
  });

  it("keeps everything for the operator, nothing for the anonymous caller", () => {
    expect(ownRecords(tasks, true, null)).toHaveLength(4);
    expect(ownRecords(tasks, false, null)).toHaveLength(0);
  });

  it("passes a failed read through as null, never as an empty store", () => {
    expect(ownRecords(null, false, X)).toBeNull();
    expect(ownRecords(null, true, null)).toBeNull();
  });

  it("matches owners case-insensitively (checksummed session vs stored address)", () => {
    const scoped = ownRecords(tasks, false, X.toUpperCase());
    expect(scoped).toHaveLength(2);
  });
});

describe("the snapshot reflects the narrowed input, not the deployment", () => {
  const deskRows = [desk(X, { status: "reported" }), desk(Y, { status: "reported" })];
  const assuranceRows = [assurance(X), assurance(Y)];
  const foreignRedacted = [task({ owner: undefined, state: "completed", goal: "" })];

  it("a brand-new wallet with no records shows honest zeros", () => {
    const fresh = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    const input = {
      desk: ownRecords(deskRows, false, fresh),
      assurance: ownRecords(assuranceRows, false, fresh),
      tasks: ownRecords(foreignRedacted, false, fresh),
      buyerViews: [],
      commerceJobs: [],
      watches: [],
      minerRuns: [],
      buyerScoped: true,
      operator: false,
      signedIn: true,
    };
    const snapshot = buildSnapshot(input);
    const completed = snapshot.find((s) => s.key === "completed")!;
    const awaiting = snapshot.find((s) => s.key === "awaiting")!;
    expect(completed.count).toBe(0);
    expect(awaiting.count).toBe(0);
  });

  it("a wallet with its own records counts exactly those", () => {
    const input = {
      desk: ownRecords(deskRows, false, X),
      assurance: ownRecords(assuranceRows, false, X),
      tasks: ownRecords(
        [task({ owner: X, state: "completed" }), task({ owner: X, state: "awaiting_approval" }), ...foreignRedacted],
        false,
        X,
      ),
      buyerViews: [],
      commerceJobs: [],
      watches: [],
      minerRuns: [],
      buyerScoped: true,
      operator: false,
      signedIn: true,
    };
    const snapshot = buildSnapshot(input);
    expect(snapshot.find((s) => s.key === "completed")!.count).toBe(3); // own task + own desk + own assurance
    expect(snapshot.find((s) => s.key === "awaiting")!.count).toBe(1);
  });

  it("the operator's snapshot stays deployment-wide", () => {
    const input = {
      desk: deskRows,
      assurance: assuranceRows,
      tasks: [task({ owner: X, state: "completed" }), task({ owner: Y, state: "completed" })],
      buyerViews: null,
      commerceJobs: null,
      watches: [],
      minerRuns: [],
      buyerScoped: false,
      operator: true,
      signedIn: true,
    };
    const snapshot = buildSnapshot(input);
    // 2 own/foreign tasks + 2 desk files + 2 assurance decisions — everything.
    expect(snapshot.find((s) => s.key === "completed")!.count).toBe(6);
  });

  it("work-in-progress and recent activity never list another wallet's runs", () => {
    const input = {
      desk: ownRecords(deskRows, false, Y),
      assurance: ownRecords(assuranceRows, false, Y),
      // Exactly what the page feeds the builders after the fix: the caller's
      // own records only, even though the store also holds X's awaiting run.
      tasks: ownRecords([task({ owner: X, state: "awaiting_approval" }), task({ owner: Y, state: "awaiting_approval" })], false, Y),
      buyerViews: [],
      commerceJobs: [],
      watches: [],
      minerRuns: [],
      buyerScoped: true,
      operator: false,
      signedIn: true,
    };
    const work = buildWorkInProgress(input, 1_700_001_000_000);
    expect(work).toHaveLength(1);
    // Only Y's own awaiting run appears; X's never entered the input.
    const recent = buildRecentActivity(input);
    // Neither awaiting run reaches "recent" (only completed/failed runs do).
    expect(recent.filter((r) => r.kindLabel === "Run")).toHaveLength(0);
    expect(recent.filter((r) => r.kindLabel === "Deal Desk")).toHaveLength(1); // Y's own reported desk file
  });
});
