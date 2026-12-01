/**
 * Funded-job recovery + escrow auto-release — the two states an ACP job froze
 * in AFTER the buyer paid, with the escrow on-chain and nothing moving.
 *
 * Production chain, both pinned here:
 *
 * 1. MISSED `job.funded` EVENT — the funding transaction lands on-chain, but
 *    the SSE stream dies before the event is delivered (serverless freeze,
 *    redeploy, session hydration skipping the room). The ledger record stays
 *    `accepted` with the price set and no investigation; the intake sweep
 *    only covers UNpriced jobs and the open-job loop skips records without
 *    an investigationId, so nothing ever retried. Four jobs sat like this for
 *    hours. The tick now reads the CHAIN for every priced-but-unstarted job
 *    and opens the investigation when the escrow is funded.
 *
 * 2. PARKED PAID RUN — once the investigation opened, its paid run parked at
 *    the human approval gate with a ceiling EQUAL to the buyer's committed
 *    escrow. The buyer-release gate added a desk button, but every job funded
 *    without that click froze until expiry. The gate's own rule — "the wallet
 *    that funded the escrow IS the human-in-the-loop" — means the human act
 *    already happened: the funding transaction. When the chain confirms the
 *    escrow, the tick releases the run through the SAME approveTask the
 *    buyer's button uses; the engine's ceiling enforcement is unchanged.
 */

import { afterEach, describe, expect, it } from "vitest";

import { handleAcpEntry, tickAcpJobs } from "@/lib/acp/lifecycle";
import { getAcpJob, saveAcpJob } from "@/lib/acp/store";
import { MockAcpTransport } from "@/lib/acp/transport";
import { offeringById } from "@/lib/acp/offerings";
import { getTask } from "@/lib/engine/store";
import { setDeskCapabilityDeps, resetDeskCapabilityDeps } from "@/lib/desk/execute";
import { getDeskInvestigation } from "@/lib/desk/store";
import type { CapabilityRunnerDeps } from "@/lib/minds/capability-runner";
import type { ApprovedOffer, ProbeOutcome, VerifyOutcome } from "@/lib/terminal/ask";
import type { AcpJobRecord, AcpSessionRef } from "@/lib/acp/types";

afterEach(() => resetDeskCapabilityDeps());

const OFFER: ApprovedOffer = {
  scheme: "exact",
  network: "eip155:84532",
  asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  payTo: "0xC0A3FB6d3F1f4B54617d29ffbdA4663Af5F96e2e",
  amount: "10000",
};

const CHALLENGE: ProbeOutcome = {
  kind: "challenge",
  challenge: { accepts: [] },
  approvedOffer: OFFER,
  pricedOffer: { network: OFFER.network, asset: OFFER.asset, payTo: OFFER.payTo, amountCents: 1 },
  referencedUrl: "https://node/engine/v1/ask/x",
};

function fakeDeps(): CapabilityRunnerDeps {
  return {
    probe: async () => CHALLENGE,
    execute: async () => {
      throw new Error("execute must not run without approval");
    },
    verify: async () => ({ kind: "unverified", detail: "x" }) as VerifyOutcome,
    now: () => 1_700_000_000_000,
  };
}

const LU_PRICE = offeringById("nightshift/listing-underwriter")?.priceUsdCents ?? null;
const REQUIREMENT = JSON.stringify({
  offering: "nightshift/listing-underwriter",
  inputs: {
    assetClass: "digital_asset",
    assetName: "USDC",
    tokenSymbol: "USDC",
    chain: "ethereum",
    issuerEntity: "Circle Internet Group, Inc.",
    issuerJurisdiction: "US",
    issuerWebsite: "circle.com",
  },
});

async function startMock(): Promise<MockAcpTransport> {
  const transport = new MockAcpTransport();
  await transport.start({
    onEntry: async (ref, entry) => {
      await handleAcpEntry(transport, ref, entry);
    },
  });
  return transport;
}

/** The exact stranded shape the production jobs froze in: the acceptance act
 *  landed (price recorded) but the funding event never reached the ledger —
 *  priced, unstarted, escrow sitting funded on-chain. */
function acceptedRecord(jobId: string): AcpJobRecord {
  const now = new Date().toISOString();
  return {
    key: `8453:${jobId}`,
    chainId: 8453,
    jobId,
    offering: "nightshift/listing-underwriter",
    clientAddress: null, // the real-chain watcher's entries carry no address
    requirement: (JSON.parse(REQUIREMENT).inputs ?? {}) as Record<string, string>, // the intake stores the validated subject: the FLAT guided-form answers
    rawRequirement: REQUIREMENT,
    status: "accepted",
    statusDetail: "priced 0.01 USD via setBudget; awaiting the buyer's funding",
    priceUsdCents: LU_PRICE,
    executionCostUsdCents: 0,
    settlementUsdCents: null,
    settlementSettled: false,
    investigationId: null,
    taskIds: [],
    deliverable: null,
    createdAt: now,
    updatedAt: now,
    acceptedAt: now,
    fundedAt: null,
    deliveredAt: null,
    completedAt: null,
  };
}

describe("the funded-job recovery (a missed job.funded event no longer strands the escrow)", () => {
  it("opens the investigation for a priced job whose escrow the chain shows FUNDED", async () => {
    setDeskCapabilityDeps(fakeDeps());
    const transport = await startMock();
    transport.chainJobs.set("8453:83130", { status: 1, budgetRaw: "10000" });
    await saveAcpJob(acceptedRecord("83130"));

    const tick = await tickAcpJobs(transport);
    const healed = await getAcpJob("8453:83130");
    expect(healed?.status, healed?.statusDetail).toBe("awaiting_approval");
    expect(healed?.fundedAt).toBeTruthy();
    expect(healed?.investigationId).toBeTruthy();
    const inv = await getDeskInvestigation(healed!.investigationId!);
    expect(inv?.runs).toHaveLength(2);
    const paid = await getTask(inv!.runs.find((r) => r.mode === "intel")!.taskId);
    expect(paid?.state).toBe("awaiting_approval"); // parked, never auto-approved INTO SPEND without the chain's word
    expect(paid?.spend.spentUsdCents).toBe(0);
    expect(tick.notes.some((n) => n.includes("funded-job recovery"))).toBe(true);
  });

  it("touches nothing when the chain does not confirm funding (unfunded or unreadable)", async () => {
    const transport = await startMock();
    await saveAcpJob(acceptedRecord("83131"));

    // No chain entry at all — the read returns null (an RPC failure looks the
    // same): no investigation, the record keeps its status and detail.
    await tickAcpJobs(transport);
    const untouched = await getAcpJob("8453:83131");
    expect(untouched?.status).toBe("accepted");
    expect(untouched?.investigationId).toBeNull();
    expect(untouched?.statusDetail).toContain("awaiting the buyer's funding");

    // The job is priced but the chain still says OPEN (0): the buyer has not
    // paid — opening an investigation would spend against nothing.
    transport.chainJobs.set("8453:83131", { status: 0, budgetRaw: "10000" });
    await tickAcpJobs(transport);
    expect((await getAcpJob("8453:83131"))?.status).toBe("accepted");
    expect((await getAcpJob("8453:83131"))?.investigationId).toBeNull();
  });

  it("is idempotent: a record that already carries its investigation is never re-opened", async () => {
    setDeskCapabilityDeps(fakeDeps());
    const transport = await startMock();
    transport.chainJobs.set("8453:83132", { status: 1, budgetRaw: "10000" });
    await saveAcpJob(acceptedRecord("83132"));
    await tickAcpJobs(transport);
    const first = await getAcpJob("8453:83132");
    const invId = first!.investigationId!;

    await tickAcpJobs(transport);
    expect((await getAcpJob("8453:83132"))?.investigationId).toBe(invId);
    const inv = await getDeskInvestigation(invId);
    expect(inv?.runs).toHaveLength(2);
  });
});

describe("the escrow auto-release (the buyer's funding IS the approval)", () => {
  /** Drive a job through the REAL pipeline to the parked state: requirement,
   *  acceptance act, funding event, investigation opened, paid run parked. */
  async function parkedFundedJob(transport: MockAcpTransport, jobId: string): Promise<string> {
    setDeskCapabilityDeps(fakeDeps());
    const ref: AcpSessionRef = { chainId: 8453, jobId };
    await transport.buyerJob(ref, REQUIREMENT);
    await transport.buyerFunded(ref);
    const job = await getAcpJob(`8453:${jobId}`);
    expect(job?.status).toBe("awaiting_approval");
    const inv = await getDeskInvestigation(job!.investigationId!);
    return inv!.runs.find((r) => r.mode === "intel")!.taskId;
  }

  it("releases the parked paid run when the chain confirms the escrow — the same approveTask, spend ceiling unchanged", async () => {
    const transport = await startMock();
    const paidTaskId = await parkedFundedJob(transport, "83133");

    // The chain confirms the escrow: the tick releases the run.
    transport.chainJobs.set("8453:83133", { status: 1, budgetRaw: "10000" });
    const tick = await tickAcpJobs(transport);
    expect(tick.notes.some((n) => n.includes("released against the funded escrow"))).toBe(true);
    expect((await getAcpJob("8453:83133"))?.status).toBe("executing");

    // The run leaves the gate WITHOUT any other actor (the fake engine runs
    // it to its end — the fake deps refuse real spend, so it finishes failed,
    // never silently parked).
    let state = (await getTask(paidTaskId))?.state;
    for (let i = 0; i < 100 && state === "awaiting_approval"; i++) {
      await new Promise((r) => setTimeout(r, 50));
      state = (await getTask(paidTaskId))?.state;
    }
    expect(state).not.toBe("awaiting_approval");
  });

  it("keeps the run parked when the chain does not confirm the escrow", async () => {
    const transport = await startMock();
    const paidTaskId = await parkedFundedJob(transport, "83134");

    // No chain entry (readJobOnChain returns null): no release, no spend.
    await tickAcpJobs(transport);
    const job = await getAcpJob("8453:83134");
    expect(job?.status).toBe("awaiting_approval");
    expect(job?.statusDetail).toContain("human approval gate");
    expect((await getTask(paidTaskId))?.state).toBe("awaiting_approval");
  });

  it("release is idempotent under a second tick: approveTask never starts the plan twice", async () => {
    const transport = await startMock();
    const paidTaskId = await parkedFundedJob(transport, "83135");
    transport.chainJobs.set("8453:83135", { status: 1, budgetRaw: "10000" });
    await tickAcpJobs(transport);

    // A second tick while the released run is still in flight: the task is no
    // longer awaiting_approval, so the branch does not fire again.
    await tickAcpJobs(transport);
    const job = await getAcpJob("8453:83135");
    expect(["executing", "reported", "delivered", "failed"].includes(job?.status ?? "")).toBe(true);
    const paid = await getTask(paidTaskId);
    expect(paid?.state).not.toBe("awaiting_approval");
    // The released run can never have spent beyond the escrowed ceiling.
    expect(paid?.spend.spentUsdCents).toBeLessThanOrEqual(LU_PRICE ?? 0);
  });
});

describe("the settlement reconciliation (a missed job.completed event no longer hides a settled escrow)", () => {
  it("marks a delivered job completed when the chain shows the escrow settled", async () => {
    setDeskCapabilityDeps(fakeDeps());
    const transport = await startMock();
    const ref: AcpSessionRef = { chainId: 8453, jobId: "83136" };
    await transport.buyerJob(ref, REQUIREMENT);
    await transport.buyerFunded(ref);
    let job = await getAcpJob("8453:83136");
    // Parked → (chain says funded → released by the escrow auto-release).
    transport.chainJobs.set("8453:83136", { status: 1, budgetRaw: "10000" });
    await tickAcpJobs(transport);
    job = await getAcpJob("8453:83136");
    expect(job?.status).toBe("executing");

    // The deliverable goes out and the chain settles it — but the ledger
    // missed the job.completed event and froze at `delivered`.
    job = await getAcpJob("8453:83136");
    job!.deliverable = JSON.stringify({ kind: "nightshift.desk.report.v1" });
    job!.deliveredAt = new Date().toISOString();
    await saveAcpJob({ ...job!, status: "delivered", statusDetail: "deliverable submitted; awaiting the evaluator" });
    transport.chainJobs.set("8453:83136", { status: 3, budgetRaw: "10000" });

    await tickAcpJobs(transport);
    const settled = await getAcpJob("8453:83136");
    expect(settled?.status).toBe("completed");
    expect(settled?.settlementSettled).toBe(true);
    expect(settled?.settlementUsdCents).toBe(LU_PRICE);
    expect(settled?.completedAt).toBeTruthy();
  });

  it("CHAIN CATCH-UP: an executing record whose chain reads COMPLETED settles — the submission AND completion events were both missed", async () => {
    // The exact production shape (job 83118): the paid run completed, the
    // deliverable was submitted, the evaluator completed the job — and the
    // SSE stream delivered none of it. The record sat at `executing` (the
    // desk's investigation spinner) while the chain read status 3 and the
    // escrow had already paid out. The old reconcile only covered records
    // that had CAUGHT `delivered` first.
    const transport = await startMock();
    const now = new Date().toISOString();
    await saveAcpJob({
      key: "8453:83138", chainId: 8453, jobId: "83138",
      offering: "nightshift/listing-underwriter", clientAddress: "0xbuyer",
      requirement: (JSON.parse(REQUIREMENT).inputs ?? {}) as Record<string, string>,
      rawRequirement: REQUIREMENT, status: "executing",
      statusDetail: "escrow funded on-chain — the paid run is released automatically",
      priceUsdCents: LU_PRICE, executionCostUsdCents: 1, settlementUsdCents: null,
      settlementSettled: false, investigationId: "inv-83138", taskIds: [],
      deliverable: null, acceptedAt: now, fundedAt: now, deliveredAt: null, completedAt: null,
      createdAt: now, updatedAt: now,
    } as AcpJobRecord);
    transport.chainJobs.set("8453:83138", { status: 3, budgetRaw: "10000" });

    await tickAcpJobs(transport);
    const settled = await getAcpJob("8453:83138");
    expect(settled?.status).toBe("completed");
    expect(settled?.settlementSettled).toBe(true);
    expect(settled?.settlementUsdCents).toBe(LU_PRICE);
    expect(settled?.completedAt).toBeTruthy();
  });

  it("CHAIN CATCH-UP: an executing record whose chain reads SUBMITTED moves to delivered", async () => {
    const transport = await startMock();
    const now = new Date().toISOString();
    await saveAcpJob({
      key: "8453:83139", chainId: 8453, jobId: "83139",
      offering: "nightshift/listing-underwriter", clientAddress: "0xbuyer",
      requirement: (JSON.parse(REQUIREMENT).inputs ?? {}) as Record<string, string>,
      rawRequirement: REQUIREMENT, status: "executing",
      statusDetail: "escrow funded on-chain — the paid run is released automatically",
      priceUsdCents: LU_PRICE, executionCostUsdCents: 1, settlementUsdCents: null,
      settlementSettled: false, investigationId: "inv-83139", taskIds: [],
      deliverable: null, acceptedAt: now, fundedAt: now, deliveredAt: null, completedAt: null,
      createdAt: now, updatedAt: now,
    } as AcpJobRecord);
    transport.chainJobs.set("8453:83139", { status: 2, budgetRaw: "10000" });

    await tickAcpJobs(transport);
    const delivered = await getAcpJob("8453:83139");
    expect(delivered?.status).toBe("delivered");
    // untouched by settlement — the evaluator has not decided yet
    expect(delivered?.settlementSettled).toBe(false);
  });

  it("leaves a genuinely unsettled delivered job untouched", async () => {
    const transport = await startMock();
    const now = new Date().toISOString();
    await saveAcpJob({
      key: "8453:83137", chainId: 8453, jobId: "83137",
      offering: "nightshift/listing-underwriter", clientAddress: "0xbuyer",
      requirement: (JSON.parse(REQUIREMENT).inputs ?? {}) as Record<string, string>,
      rawRequirement: REQUIREMENT, status: "delivered",
      statusDetail: "deliverable submitted; awaiting the evaluator",
      priceUsdCents: LU_PRICE, executionCostUsdCents: 0, settlementUsdCents: null,
      settlementSettled: false, investigationId: "inv-83137", taskIds: [],
      deliverable: '{"kind":"nightshift.desk.report.v1"}',
      createdAt: now, updatedAt: now, acceptedAt: now, fundedAt: now, deliveredAt: now, completedAt: null,
    });
    // No chain entry: the read returns null — the record stays delivered.
    await tickAcpJobs(transport);
    const job = await getAcpJob("8453:83137");
    expect(job?.status).toBe("delivered");
    expect(job?.settlementSettled).toBe(false);
  });
});
