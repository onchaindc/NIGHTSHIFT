/**
 * The req 4.6 follow-up loop, end to end and hermetic:
 *  - derive: the report's own open points become questions aimed at the
 *    fleet's own keyless miners (nightshift-* providers); external providers
 *    become paid proposals; verified dims and gaps stay closed; dims without
 *    their required inputs are never asked (no guessed parameters);
 *  - fire: the child task carries a free_miner_ask + verify_evidence plan,
 *    the followup labels, and the parent records the followups_fired event;
 *  - run: the child asks the real endpoint shape (stubbed at global fetch),
 *    completes on the EVIDENCE of the asks, refusals included;
 *  - one hop: a followup child never fires followups of its own;
 *  - the stall reaper skips followup children; recoverStaleFollowUps re-runs
 *    the orphaned ones.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TaskRecord, VerificationCriteria } from "@/lib/engine/types";
import { FOLLOWUP_LABEL, followUpParentLabel } from "@/lib/engine/types";
import { getTask, saveTask } from "@/lib/engine/store";
import { reapIfStalled, defaultDeps } from "@/lib/engine/engine";
import { CAPABILITIES } from "@/lib/minds/capabilities";
import { deriveFollowUps, fireFollowUpsQuietly, recoverStaleFollowUps } from "@/lib/mind/followups";

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const CONFIG = { slug: "package-watch", mode: "free", inputs: { package_registry_risk: { package: "left-pad", ecosystem: "npm" } } };

const FREE_CRITERIA: VerificationCriteria = {
  primaryVerifiedAgainstNodeSignal: false,
  answerSane: true,
  answerMaxAgeSeconds: 0,
  ownPaymentSettledOnChain: false,
  reconcileLedgerEntries: false,
  goalIntent: "information",
  primarySource: "free",
};

function reportDim(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    dimension: "package_registry_risk",
    label: "Package registry risk",
    status: "routable_unverified",
    detail: "routed, never asked",
    intent: "PACKAGE_SUPPLY_RISK_CHECK",
    provider: "nightshift-package",
    ...overrides,
  };
}

function parentTask(overrides: Partial<TaskRecord> & { dims?: Record<string, unknown>[]; inputs?: Record<string, Record<string, unknown>> } = {}): TaskRecord {
  const { dims = [reportDim()], inputs = CONFIG.inputs, ...rest } = overrides;
  const now = Date.now();
  return {
    id: "parent-1",
    createdAt: now,
    updatedAt: now,
    state: "completed",
    goal: "capability run: package-watch",
    plan: [
      {
        id: "capability-baseline",
        kind: "capability_baseline",
        description: "baseline",
        target: JSON.stringify({ slug: CONFIG.slug, mode: "free", inputs }),
      },
    ],
    events: [],
    spend: { limitUsdCents: 100, spentUsdCents: 0, entries: [] },
    permissions: { allowedActions: [], requiresApproval: false, maxRetries: 2 },
    criteria: FREE_CRITERIA,
    result: {
      summary: "Capability report: 1 dimension routed, none asked.",
      evidence: [],
      completedAt: now,
      capabilityReport: {
        slug: CONFIG.slug,
        preparedAt: new Date(now).toISOString(),
        dimensions: dims as never,
        missing: [],
        spendUsdCents: 0,
        counts: { verified: 0, recorded: 0, unverified: 0, routable_unverified: 1, gap: 0 },
        note: "No paid answer was purchased.",
      },
    },
    error: null,
    origin: { source: "web" },
    ...rest,
  } as TaskRecord;
}

async function waitTerminal(id: string, timeoutMs = 15_000): Promise<TaskRecord | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const t = await getTask(id);
    if (t && (t.state === "completed" || t.state === "failed" || t.state === "blocked")) return t;
    if (Date.now() > deadline) return t;
    await new Promise((r) => setTimeout(r, 100));
  }
}

beforeEach(() => {
  vi.restoreAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("follow-up loop — derive", () => {
  it("turns a fleet-served unasked dimension into a miner ask with the parent's own inputs", () => {
    const { asks, proposals } = deriveFollowUps(parentTask());
    expect(proposals).toHaveLength(0);
    expect(asks).toHaveLength(1);
    expect(asks[0].minerSlug).toBe("nightshift-package");
    expect(asks[0].intent).toBe("RESEARCH_QUERY_GENERAL");
    expect(asks[0].endpoint).toBe("/api/miner/package");
    expect(asks[0].params.package).toBe("left-pad");
    expect(asks[0].params.ecosystem).toBe("npm");
    expect(asks[0].question).toContain("package");
  });

  it("proposes (never fires) dims routed to external network providers", () => {
    // minewatch's "adverse_media" dimension is matrix-routed to the external
    // provider tacitum-adverse-media — the matrix is authoritative, so the
    // fixture uses that mind's own dim id.
    const external = parentTask({
      goal: "capability run: minewatch",
      dims: [reportDim({ dimension: "adverse_media", label: "Adverse media and incidents", intent: "NEWS_SEARCH_GENERAL", provider: "tacitum-adverse-media" })],
      inputs: {},
    });
    (external.plan![0] as { target: string }).target = JSON.stringify({ slug: "minewatch", mode: "free", inputs: {} });
    const { asks, proposals } = deriveFollowUps(external);
    expect(asks).toHaveLength(0);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toContain("tacitum-adverse-media");
    expect(proposals[0]).toContain("approval gate");
  });

  it("keeps verified dims closed and never asks without the required inputs", () => {
    const verified = deriveFollowUps(parentTask({ dims: [reportDim({ status: "verified", verificationReason: undefined })] }));
    expect(verified.asks).toHaveLength(0);

    const noInputs = deriveFollowUps(parentTask({ inputs: {} }));
    expect(noInputs.asks).toHaveLength(0);
    expect(noInputs.proposals).toHaveLength(0);
  });

  it("caps the questions at five", () => {
    // A synthetic matrix mind with seven fleet-served dimensions — the cap
    // keeps the loop a nudge, not a flood.
    const dims = [1, 2, 3, 4, 5, 6, 7].map((i) => ({
      id: `dim_${i}`,
      label: `Dim ${i}`,
      requirement: `Question ${i}?`,
      status: "verified",
      intent: `INTENT_${i}`,
      provider: "nightshift-package",
      params: { package: { type: "string", required: false, description: "x" } },
    }));
    CAPABILITIES["zz-cap-test"] = { slug: "zz-cap-test", readiness: "operational", dimensions: dims as never, plan: {} as never };
    try {
      const parent = parentTask({ dims: dims.map((d) => reportDim({ dimension: d.id, label: d.label, intent: d.intent })) });
      (parent.plan![0] as { target: string }).target = JSON.stringify({ slug: "zz-cap-test", mode: "free", inputs: {} });
      const { asks } = deriveFollowUps(parent);
      expect(asks).toHaveLength(5);
    } finally {
      delete CAPABILITIES["zz-cap-test"];
    }
  });
});

describe("follow-up loop — fire and run", () => {
  it("fires the child (labels, free miner-ask plan) and the child completes on the evidence of the asks", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/miner/package")) {
          return jsonRes({ available: true, verdict: "known_package", answer: "left-pad 1.3.0, no known vulnerabilities, 2 maintainers." });
        }
        return jsonRes({ error: "unexpected fetch" }, 500);
      }),
    );
    const parent = parentTask();
    await saveTask(parent);
    const outcome = await fireFollowUpsQuietly(parent, defaultDeps());
    expect(outcome).not.toBeNull();
    expect(outcome!.skipped).toBeUndefined();
    expect(outcome!.childTaskId).toBeTruthy();
    expect(outcome!.asks).toHaveLength(1);

    const savedParent = await getTask(parent.id);
    expect(savedParent?.events.some((e) => e.type === "followups_fired" && e.message.includes("nightshift-package"))).toBe(true);

    const child = await getTask(outcome!.childTaskId!);
    expect(child?.labels).toEqual([FOLLOWUP_LABEL, followUpParentLabel(parent.id)]);
    expect(child?.plan?.map((s) => s.kind)).toEqual(["free_miner_ask", "verify_evidence"]);
    expect(child?.state).toBe("executing");

    const done = await waitTerminal(child!.id);
    expect(done?.state).toBe("completed");
    const askEvidence = done?.result?.evidence.find((e) => e.kind === "free_miner_ask") as
      | { available: boolean; verdict: string | null; minerSlug: string }
      | undefined;
    expect(askEvidence?.available).toBe(true);
    expect(askEvidence?.verdict).toBe("known_package");
    expect(askEvidence?.minerSlug).toBe("nightshift-package");
    expect(done?.result?.summary).toContain("Follow-up miner asks");

    // One hop deep: the child never fires followups of its own.
    const childOutcome = await fireFollowUpsQuietly(done!, defaultDeps());
    expect(childOutcome?.skipped).toBe("one hop deep — followups never fire followups");
    expect(childOutcome?.childTaskId).toBeNull();
  });

  it("completes honestly when every miner refuses — the refusals are the evidence", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonRes({ available: false, verdict: "package_not_identified", reason: "No package name in the request — nothing is guessed." })),
    );
    const parent = parentTask();
    await saveTask(parent);
    const outcome = await fireFollowUpsQuietly(parent, defaultDeps());
    const done = await waitTerminal(outcome!.childTaskId!);
    expect(done?.state).toBe("completed");
    const askEvidence = done?.result?.evidence.find((e) => e.kind === "free_miner_ask") as { available: boolean; verdict: string | null } | undefined;
    expect(askEvidence?.available).toBe(false);
    expect(askEvidence?.verdict).toBe("package_not_identified");
    expect(done?.result?.summary).toContain("refused/failed");
  });

  it("records only proposals when nothing keyless is open — no child, no spend", async () => {
    // minewatch's adverse-media dim is matrix-routed to the external provider
    // tacitum-adverse-media: a proposal for the operator, never a free ask.
    const parent = parentTask({
      goal: "capability run: minewatch",
      dims: [reportDim({ dimension: "adverse_media", label: "Adverse media and incidents", intent: "NEWS_SEARCH_GENERAL", provider: "tacitum-adverse-media" })],
      inputs: {},
    });
    (parent.plan![0] as { target: string }).target = JSON.stringify({ slug: "minewatch", mode: "free", inputs: {} });
    await saveTask(parent);
    const outcome = await fireFollowUpsQuietly(parent, defaultDeps());
    expect(outcome?.childTaskId).toBeNull();
    expect(outcome?.skipped).toBe("no keyless open points");
    const savedParent = await getTask(parent.id);
    expect(savedParent?.events.some((e) => e.type === "followups_fired" && e.message.includes("tacitum-adverse-media"))).toBe(true);
  });
});

describe("follow-up loop — lifecycle safety", () => {
  it("the stall reaper skips followup children but fails ordinary stalled runs", async () => {
    const old = Date.now() - 200_000;
    const followup = parentTask({ state: "executing", result: null, updatedAt: old, labels: [FOLLOWUP_LABEL, followUpParentLabel("parent-0")] });
    await saveTask(followup);
    const freshFollowup = (await getTask(followup.id))!;
    const untouched = await reapIfStalled(freshFollowup, Date.now());
    expect(untouched.state).toBe("executing");

    const ordinary = parentTask({ state: "executing", result: null, updatedAt: old, id: "ordinary-1" });
    await saveTask(ordinary);
    const freshOrdinary = (await getTask(ordinary.id))!;
    const failed = await reapIfStalled(freshOrdinary, Date.now());
    expect(failed.state).toBe("failed");
    expect(failed.error).toContain("interrupted");
  });

  it("recoverStaleFollowUps re-runs an orphaned child to a terminal state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonRes({ available: true, verdict: "known_package", answer: "left-pad 1.3.0, no known vulnerabilities." })),
    );
    const old = Date.now() - 11 * 60_000;
    const orphan = parentTask({
      id: "orphan-1",
      state: "executing",
      result: null,
      updatedAt: old,
      labels: [FOLLOWUP_LABEL, followUpParentLabel("parent-1")],
      plan: [
        {
          id: "followup-miner-asks",
          kind: "free_miner_ask",
          target: JSON.stringify([
            { dimension: "package_registry_risk", label: "Package registry risk", minerSlug: "nightshift-package", intent: "PACKAGE_SUPPLY_RISK_CHECK", endpoint: "/api/miner/package", params: { package: "left-pad" }, question: "Does this package exist?" },
          ]),
          description: "asks",
        },
        { id: "followup-verify", kind: "verify_evidence", description: "verify" },
      ],
      criteria: { ...FREE_CRITERIA, freeMinerAsk: true },
    });
    await saveTask(orphan);
    const { recovered } = await recoverStaleFollowUps({ deps: defaultDeps(), now: Date.now() });
    expect(recovered).toContain("orphan-1");
    const done = await getTask("orphan-1");
    expect(done?.state).toBe("completed");
  });
});
