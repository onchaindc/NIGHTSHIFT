/**
 * Beehive step 3 — paid Telegraph agents behind the approval gate.
 *
 * Contract under test:
 *  - only uncovered intents get paid agents, ranked from the live catalog by
 *    score, and only offers the node actually priced are planned;
 *  - a paid plan ALWAYS parks at the approval gate (awaiting_approval, $0
 *    spent) until a human approves the engine task;
 *  - a rejected plan spends nothing and never calls the paid rail;
 *  - approved asks run pinned to the planned miner, book real receipt cost in
 *    the task ledger, and count as facts only after keccak re-derivation of
 *    the node signal succeeds;
 *  - an unverified paid signal is recorded as unverified and kept out of
 *    verification; the ledger reconciles against the approved ceiling.
 */

import { afterEach, describe, expect, it } from "vitest";

import type { NetworkIntent, NetworkMiner } from "@/lib/explorer/network";
import type { ProbeOutcome } from "@/lib/terminal/ask";
import type { ExecuteOutcome } from "@/lib/terminal/ask";
import { planHive } from "@/lib/hive/plan";
import { runHive, getHiveRun, saveHiveRun } from "@/lib/hive/run";
import {
  createHivePaidTask,
  mergePaidPlan,
  paidCeilingCents,
  planPaidAgents,
} from "@/lib/hive/paid";
import {
  resetHivePaidDeps,
  setHivePaidDeps,
  markHiveApproval,
} from "@/lib/hive/paid-execute";
import { approveTask, defaultDeps, rejectTask } from "@/lib/engine/engine";
import { getTask } from "@/lib/engine/store";
import type { HiveVerification } from "@/lib/hive/types";

const intents: NetworkIntent[] = [
  { intent_id: "CRYPTO_PRICE_USD", intent_name: "CRYPTO_PRICE_USD", miner_count: 5, lifecycle_state: "active", canonical: true },
  { intent_id: "PURCHASE_ORDER_VERIFY_GENERAL", intent_name: "PURCHASE_ORDER_VERIFY_GENERAL", miner_count: 2, lifecycle_state: "active", canonical: true },
];

const QUESTION = "Is purchase order PO-2026-1042 verified?";

function miner(over: Partial<NetworkMiner> & { id: string; slug: string; name: string; supported_intents: string[] }): NetworkMiner {
  return {
    kind: "miner",
    protocol: "telegraph",
    endpoints: [],
    input_schema: {},
    output_schema: {},
    base_url: "https://miner.test",
    wallet_address: "0x0000000000000000000000000000000000000001",
    activation_status: "active",
    ...over,
  };
}

const catalog: NetworkMiner[] = [
  miner({
    id: "m-low",
    slug: "order-low",
    name: "Order Low",
    supported_intents: ["PURCHASE_ORDER_VERIFY_GENERAL"],
    scores: [{ intent_id: "PURCHASE_ORDER_VERIFY_GENERAL", epoch_id: 322, score: 0.6, rank: 2 }],
  }),
  miner({
    id: "m-top",
    slug: "order-top",
    name: "Order Top",
    supported_intents: ["PURCHASE_ORDER_VERIFY_GENERAL"],
    scores: [{ intent_id: "PURCHASE_ORDER_VERIFY_GENERAL", epoch_id: 322, score: 0.98, rank: 1 }],
  }),
  miner({
    id: "m-own",
    slug: "nightshift-order",
    name: "NIGHTSHIFT order desk",
    supported_intents: ["PURCHASE_ORDER_VERIFY_GENERAL"],
    scores: [{ intent_id: "PURCHASE_ORDER_VERIFY_GENERAL", epoch_id: 322, score: 1, rank: 1 }],
  }),
  miner({
    id: "m-other-intent",
    slug: "someone-else",
    name: "Someone Else",
    supported_intents: ["CRYPTO_PRICE_USD"],
    scores: [{ intent_id: "CRYPTO_PRICE_USD", epoch_id: 322, score: 1, rank: 1 }],
  }),
];

const challenge = (minerId: string, amountCents = 50): ProbeOutcome => ({
  kind: "challenge",
  challenge: { accepts: [] },
  approvedOffer: {
    scheme: "exact",
    network: "eip155:11155111",
    asset: "0xasset",
    payTo: "0xpayto",
    amount: String(amountCents * 10000),
  },
  rails: [
    {
      network: "eip155:11155111",
      asset: "0xasset",
      payTo: "0xpayto",
      amount: String(amountCents * 10000),
      amountCents,
    },
  ],
  pricedOffer: { network: "eip155:11155111", asset: "0xasset", payTo: "0xpayto", amountCents },
  referencedUrl: `https://node.test/engine/v1/ask/${minerId}`,
});

const answeredOutcome = (signalHash: string, amountCents = 50): ExecuteOutcome => ({
  kind: "answered",
  urlPath: "/engine/v1/ask/m-top",
  requestSent: { query: QUESTION },
  offer: {
    scheme: "exact",
    network: "eip155:11155111",
    asset: "0xasset",
    payTo: "0xpayto",
    amount: String(amountCents * 10000),
  },
  result: { verified: true, status: "open" },
  minerId: "m-top",
  minerName: "Order Top",
  signalHash,
  receipt: {
    receipt_hash: `rcpt-${signalHash}`,
    rail: "exact",
    payer: "0xpayer",
    miner: "m-top",
    intent: "PURCHASE_ORDER_VERIFY_GENERAL",
    amount_uusdc: String(amountCents * 10000),
    epoch_id: 322,
    settlement: "settled",
    chain: "eip155:11155111",
    tx_hash: "0xtx",
    timestamp: 1_700_000_000,
  },
});

const verified = (signalHash: string) => ({
  kind: "verified" as const,
  signalHash,
  record: { payload: { verified: true } },
  note: "Independent re-derivation matches.",
});

const verificationMock = async (): Promise<HiveVerification> => ({
  status: "verified",
  verdict: "SUPPORTED",
  summary: "ok",
  reason: "ok",
  verifier: "mock verifier",
  verifierMinerId: "6314",
  counts: { verified: 1, contradicted: 0, missingEvidence: 0 },
  checkedAt: "2026-01-01T00:00:00.000Z",
  error: null,
});

afterEach(() => {
  resetHivePaidDeps();
});

describe("hive paid planner", () => {
  it("ranks miners by score (including our own fleet) and prices through the unpaid probe", async () => {
    const freePlan = planHive(QUESTION, intents);
    expect(freePlan.uncovered.length).toBe(1);
    expect(freePlan.uncovered[0].query).toMatch(/purchase order/i);

    const probedSpecs: unknown[] = [];
    const paid = await planPaidAgents({
      uncovered: freePlan.uncovered,
      miners: catalog,
      deps: {
        probe: async (spec) => {
          probedSpecs.push(spec);
          return challenge(String(spec.minerId));
        },
      },
    });

    expect(paid.agents.length).toBe(1);
    const agent = paid.agents[0];
    expect(agent.paid).toBe(true);
    expect(agent.minerId).toBe("m-own");
    expect(agent.minerSlug).toBe("nightshift-order");
    expect(agent.score).toBe(1);
    expect(agent.priceUsdCents).toBe(50);
    expect(agent.approvedOffer?.amount).toBe("500000");
    expect(agent.approvedRails?.length).toBe(1);
    expect(agent.intent).toBe("PURCHASE_ORDER_VERIFY_GENERAL");
    expect(probedSpecs).toEqual([{ query: expect.stringMatching(/purchase order/i), minerId: "m-own" }]);
    expect(paidCeilingCents(paid.agents)).toBe(50);

    const merged = mergePaidPlan(freePlan, paid.agents);
    expect(merged.unavailable).toBeUndefined();
    expect(merged.uncovered).toEqual([]);
    expect(merged.agents.length).toBe(1);
    expect(merged.teamSize).toBe(1);
    expect(merged.rationale).toMatch(/human approval/i);
  });

  it("skips an intent honestly when the unpaid probe is refused or the catalog has no external miner", async () => {
    const freePlan = planHive(QUESTION, intents);
    const refused = await planPaidAgents({
      uncovered: freePlan.uncovered,
      miners: catalog,
      deps: { probe: async () => ({ kind: "rejected", status: 404, body: null, text: "not found" }) },
    });
    expect(refused.agents).toEqual([]);
    expect(refused.skipped[0].reason).toMatch(/HTTP 404/);
    expect(refused.skipped[0].miner).toBe("NIGHTSHIFT order desk");

    const noMiners = await planPaidAgents({
      uncovered: freePlan.uncovered,
      miners: [catalog[3]],
      deps: { probe: async () => challenge("never") },
    });
    expect(noMiners.agents).toEqual([]);
    expect(noMiners.skipped[0].reason).toMatch(/no Telegraph miner/i);
  });

  it("buys one top-scored miner and leaves every later uncovered intent unpaid", async () => {
    const probed: string[] = [];
    const paid = await planPaidAgents({
      uncovered: [
        { intent: "PURCHASE_ORDER_VERIFY_GENERAL", label: "PO", query: "Is PO-1 verified?", reason: "uncovered" },
        { intent: "CRYPTO_PRICE_USD", label: "Price", query: "BTC price", reason: "uncovered" },
      ],
      miners: catalog,
      deps: {
        probe: async (spec) => {
          probed.push(String(spec.minerId));
          return challenge(String(spec.minerId));
        },
      },
    });

    expect(probed).toEqual(["m-own"]);
    expect(paid.agents).toHaveLength(1);
    expect(paid.agents[0].intent).toBe("PURCHASE_ORDER_VERIFY_GENERAL");
    expect(paid.agents[0].score).toBe(1);
    expect(paid.skipped).toEqual([
      {
        intent: "CRYPTO_PRICE_USD",
        miner: null,
        reason: expect.stringMatching(/one paid ask/i),
      },
    ]);
  });

  it("reroutes the probe to the next-ranked miner when the top one refuses", async () => {
    const freePlan = planHive(QUESTION, intents);
    const probed: string[] = [];
    const paid = await planPaidAgents({
      uncovered: freePlan.uncovered,
      miners: catalog,
      deps: {
        probe: async (spec) => {
          probed.push(String(spec.minerId));
          if (spec.minerId === "m-own") {
            return { kind: "rejected", status: 400, body: null, text: "refused" };
          }
          return challenge(String(spec.minerId));
        },
      },
    });

    expect(probed).toEqual(["m-own", "m-top"]);
    expect(paid.agents).toHaveLength(1);
    expect(paid.agents[0].minerId).toBe("m-top");
    expect(paid.agents[0].score).toBe(0.98);
    expect(paid.skipped).toEqual([]);
  });
});

describe("hive paid approval gate", () => {
  const setup = async (amountCents = 50) => {
    const runId = `hive-paid-${Math.random().toString(36).slice(2)}`;
    const freePlan = planHive(QUESTION, intents);
    const paid = await planPaidAgents({
      uncovered: freePlan.uncovered,
      miners: catalog,
      deps: { probe: async () => challenge("m-own", amountCents) },
    });
    const task = await createHivePaidTask({ runId, question: QUESTION, paidAgents: paid.agents });
    expect(task.state).toBe("awaiting_approval");
    expect(task.permissions.requiresApproval).toBe(true);
    expect(task.spend.limitUsdCents).toBe(amountCents);
    expect(task.plan?.map((s) => s.kind)).toEqual(["hive_paid_ask", "hive_report"]);
    expect(task.plan?.[0].description).toMatch(/PAID Telegraph ask/i);
    expect(task.plan?.[0].description).toMatch(/at most \$0\.50/);

    const run = await runHive(QUESTION, intents, {
      origin: "https://nightshift.test",
      runId,
      plan: mergePaidPlan(freePlan, paid.agents),
      approval: { taskId: task.id, ceilingUsdCents: amountCents },
      onProgress: (snapshot) => saveHiveRun(snapshot),
      deps: { inProcess: false, now: () => 1_700_000_000_000 },
    });
    await saveHiveRun(run);
    return { run, task, runId };
  };

  it("parks the paid plan at the gate with $0 spent and the agent still pending", async () => {
    const { run, task } = await setup();
    expect(run.status).toBe("awaiting_approval");
    expect(run.spendUsdCents).toBe(0);
    expect(run.spendLimitUsdCents).toBe(50);
    expect(run.approval).toEqual({ taskId: task.id, ceilingUsdCents: 50, status: "awaiting_approval" });
    expect(run.agents.length).toBe(1);
    expect(run.agents[0].status).toBe("pending");
    expect(run.agents[0].paid).toBe(true);
    expect(run.agents[0].minerId).toBe("m-own");
    expect(run.verification.status).toBe("not_run");
    expect(run.answered).toBe(0);
    expect(run.note).toMatch(/wait for approval/i);
    expect(run.note).toMatch(/Nothing was spent/);
  });

  it("pays only after approval, verifies the signal (keccak), books the ledger and completes", async () => {
    const { run, task } = await setup();
    const executed: unknown[] = [];
    const verifiedHashes: string[] = [];
    let verifierAgents: unknown[] = [];
    const fixedNow = 1_700_000_100_000;
    setHivePaidDeps({
      now: () => fixedNow,
      execute: async (input) => {
        executed.push(input);
        return answeredOutcome("0xsignal-ok");
      },
      verifySignal: async (hash) => {
        verifiedHashes.push(hash);
        return verified(hash);
      },
      verifyAnswers: async (_q, agents) => {
        verifierAgents = agents.filter((a) => a.status === "answered");
        return verificationMock();
      },
      deepVerify: true,
    });

    expect(executed.length).toBe(0);
    const done = await approveTask(task.id, defaultDeps());
    expect(done.state).toBe("completed");

    expect(executed.length).toBe(1);
    const input = executed[0] as { spec: { minerId?: string; query: string }; approved: boolean; approvedOffer: { amount: string } };
    expect(input.approved).toBe(true);
    expect(input.spec.minerId).toBe("m-own");
    expect(input.spec.query).toMatch(/purchase order/i);
    expect(input.approvedOffer.amount).toBe("500000");
    expect(verifiedHashes).toEqual(["0xsignal-ok"]);

    const stored = await getHiveRun(run.id);
    expect(stored?.status).toBe("completed");
    expect(stored?.spendUsdCents).toBe(50);
    expect(stored?.answered).toBe(1);
    expect(stored?.approval?.status).toBe("approved");
    expect(stored?.agents[0].status).toBe("answered");
    expect(stored?.agents[0].signalVerified).toBe("verified");
    expect(stored?.agents[0].signalHash).toBe("0xsignal-ok");
    expect(stored?.agents[0].receiptHash).toBe("rcpt-0xsignal-ok");
    expect(stored?.agents[0].costUsdCents).toBe(50);
    expect(stored?.verification.status).toBe("verified");

    // Only the verified answer was handed to the independent verifier.
    expect(verifierAgents.length).toBe(1);

    // The engine task's spend ledger carries the real receipt cost.
    const savedTask = await getTask(task.id);
    expect(savedTask?.spend.spentUsdCents).toBe(50);
    expect(savedTask?.spend.limitUsdCents).toBe(50);
    expect(savedTask?.spend.entries.length).toBe(1);
    expect(savedTask?.spend.entries[0].receiptHash).toBe("rcpt-0xsignal-ok");
    expect(savedTask?.spend.entries[0].source).toBe("telegraph");
    expect(savedTask?.result?.evidence.some((e) => e.kind === "telegraph_signal")).toBe(true);
    expect(savedTask?.result?.evidence.some((e) => e.kind === "telegraph_receipt")).toBe(true);
  });

  it("records a delivered paid answer as unverified (not a fact) when the node signal does not re-derive", async () => {
    const { run, task } = await setup();
    let verifierCalled = false;
    setHivePaidDeps({
      execute: async () => answeredOutcome("0xsignal-bad"),
      verifySignal: async (hash) => ({
        kind: "recorded",
        signalHash: hash,
        record: {},
        reason: "hash_mismatch",
        note: "The signal is recorded, but re-deriving the hash over the recorded payload did not match.",
      }),
      verifyAnswers: async () => {
        verifierCalled = true;
        return verificationMock();
      },
    });

    const done = await approveTask(task.id, defaultDeps());
    expect(done.state).toBe("failed");

    const stored = await getHiveRun(run.id);
    expect(stored?.status).toBe("unavailable");
    expect(stored?.answered).toBe(0);
    expect(stored?.agents[0].status).toBe("unverified");
    expect(stored?.agents[0].available).toBe(true);
    expect(stored?.agents[0].answer).toContain("open");
    expect(stored?.agents[0].signalVerified).toBe("recorded");
    expect(stored?.agents[0].error).toMatch(/NOT counted as a fact/);
    // The ask itself was real money: the spend is still booked and reconciles.
    expect(stored?.spendUsdCents).toBe(50);
    expect(verifierCalled).toBe(false);
    expect(stored?.verification.status).toBe("not_run");
  });

  it("Treasury Mode sponsors the paid asks: no approval gate, the engine runs them and the report finishes the run", async () => {
    const runId = `hive-sponsored-${Math.random().toString(36).slice(2)}`;
    const freePlan = planHive(QUESTION, intents);
    const paid = await planPaidAgents({
      uncovered: freePlan.uncovered,
      miners: catalog,
      deps: { probe: async () => challenge("m-own", 50) },
    });
    const task = await createHivePaidTask({
      runId,
      question: QUESTION,
      paidAgents: paid.agents,
      treasury: { reservationId: "res-1", runLimitCents: 50 },
    });
    expect(task.state).toBe("executing");
    expect(task.permissions.requiresApproval).toBe(false);
    expect(task.funding).toBe("treasury");
    expect(task.spend.limitUsdCents).toBe(50);

    const run = await runHive(QUESTION, intents, {
      origin: "https://nightshift.test",
      runId,
      plan: mergePaidPlan(freePlan, paid.agents),
      approval: { taskId: task.id, ceilingUsdCents: task.spend.limitUsdCents },
      sponsored: true,
      onProgress: (snapshot) => saveHiveRun(snapshot),
      deps: { inProcess: false, now: () => 1_700_000_000_000 },
    });
    await saveHiveRun(run);
    // Sponsored: the paid ask starts right away, never parked at the gate.
    expect(run.status).toBe("running");
    expect(run.approval?.status).toBe("approved");
    expect(run.agents[0].status).toBe("pending");
    expect(run.agents[0].paid).toBe(true);
    expect(run.note).toMatch(/sponsored by the treasury/i);

    let executed = 0;
    setHivePaidDeps({
      execute: async () => {
        executed += 1;
        return answeredOutcome("0xsignal-sponsored");
      },
      verifySignal: async (hash) => verified(hash),
      verifyAnswers: async () => verificationMock(),
    });
    const { runTask } = await import("@/lib/engine/engine");
    const done = await runTask(task.id, defaultDeps());
    expect(done.state).toBe("completed");
    expect(executed).toBe(1);

    const stored = await getHiveRun(runId);
    expect(stored?.status).toBe("completed");
    expect(stored?.spendUsdCents).toBe(50);
    expect(stored?.agents[0].status).toBe("answered");
    expect(stored?.agents[0].signalVerified).toBe("verified");
  });

  it("rejecting the plan spends nothing and never calls the paid rail", async () => {
    const { run, task, runId } = await setup();
    let executed = false;
    setHivePaidDeps({
      execute: async () => {
        executed = true;
        return answeredOutcome("0xnever");
      },
    });

    // A mismatched task id cannot touch another run.
    await markHiveApproval(runId, "some-other-task", "rejected");
    expect((await getHiveRun(runId))?.status).toBe("awaiting_approval");

    const rejected = await rejectTask(task.id, defaultDeps());
    expect(rejected.state).toBe("rejected");
    await markHiveApproval(runId, task.id, "rejected");

    const stored = await getHiveRun(runId);
    expect(stored?.status).toBe("rejected");
    expect(stored?.approval?.status).toBe("rejected");
    expect(stored?.spendUsdCents).toBe(0);
    expect(stored?.agents[0].status).toBe("pending");
    expect(stored?.note).toMatch(/Nothing was spent/);
    expect(executed).toBe(false);
    expect((await getTask(task.id))?.spend.entries.length).toBe(0);
  });

  it("signs nothing when the approved ceiling cannot cover the ask (budget guard)", async () => {
    const { run, task } = await setup(50);
    // Shrink the task ceiling after creation: the paid step must refuse, not sign.
    const storedTask = await getTask(task.id);
    if (!storedTask) throw new Error("task missing");
    storedTask.spend.limitUsdCents = 10;
    const { saveTask } = await import("@/lib/engine/store");
    await saveTask(storedTask);

    let executed = false;
    setHivePaidDeps({
      execute: async () => {
        executed = true;
        return answeredOutcome("0xnever");
      },
      verifySignal: async (hash) => verified(hash),
      verifyAnswers: async () => verificationMock(),
    });

    const done = await approveTask(task.id, defaultDeps());
    expect(done.state).toBe("failed");
    expect(executed).toBe(false);

    const stored = await getHiveRun(run.id);
    expect(stored?.spendUsdCents).toBe(0);
    expect(stored?.status).toBe("unavailable");
    expect(stored?.agents[0].status).toBe("unavailable");
    expect(stored?.agents[0].error).toMatch(/only \$0\.10 of the approved ceiling remains/);
    expect((await getTask(task.id))?.spend.entries.length).toBe(0);
  });
});
