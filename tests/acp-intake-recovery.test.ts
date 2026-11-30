/**
 * Intake recovery — the unpriced-job sweep that keeps the buyer's flow FLOWING.
 *
 * The production failure this pins: a buyer created an ACP job on-chain (the
 * requirement rode the description), the provider's SSE saw `job.created` and
 * recorded the job, but the one-shot description read missed (the off-chain
 * API had not indexed the job) and the room message never arrived (the buyer
 * wallet is not an ACP-registered agent; a failed post is swallowed). Nothing
 * ever retried — the tick skipped every job without an investigation, session
 * hydration skips empty rooms, the cron runs once a day — so the buyer's desk
 * sat at "NIGHTSHIFT is reading your request" until the job expired on-chain.
 *
 * The fix, pinned here: `tickAcpJobs` now retries intake for every job stuck
 * at `received`/`validated` without a price, and the acceptance act itself is
 * re-runnable when a previous `setBudget` crashed after the validation was
 * recorded.
 */

import { describe, expect, it } from "vitest";

import { handleAcpEntry, tickAcpJobs } from "@/lib/acp/lifecycle";
import { getAcpJob, saveAcpJob } from "@/lib/acp/store";
import { MockAcpTransport } from "@/lib/acp/transport";
import { offeringById } from "@/lib/acp/offerings";
import { sweepNudgeDue } from "@/lib/acp/runtime";
import type { AcpJobRecord } from "@/lib/acp/types";
import type { AcpSessionRef } from "@/lib/acp/types";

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

/** The mock, started so entries run the REAL provider pipeline. */
async function startMock(): Promise<MockAcpTransport> {
  const transport = new MockAcpTransport();
  await transport.start({
    onEntry: async (ref, entry) => {
      await handleAcpEntry(transport, ref, entry);
    },
  });
  return transport;
}

/** setBudget that dies exactly once — the acceptance act that never landed. */
class FlakySetBudgetTransport extends MockAcpTransport {
  failNextSetBudget = true;
  async setBudget(ref: AcpSessionRef, amountUsdCents: number): Promise<void> {
    if (this.failNextSetBudget) {
      this.failNextSetBudget = false;
      throw new Error("no live ACP session bound for job (the instance died before the acceptance act was recorded)");
    }
    return await super.setBudget(ref, amountUsdCents);
  }
}

/** A record in the exact stranded state the screenshot showed: provider saw
 *  job.created, the requirement never arrived, nothing priced, offering
 *  "(unidentified)". */
function strandedRecord(jobId: string): AcpJobRecord {
  const now = new Date().toISOString();
  return {
    key: `8453:${jobId}`,
    chainId: 8453,
    jobId,
    offering: "(unidentified)",
    clientAddress: "0xbuyer",
    requirement: null,
    rawRequirement: null,
    status: "received",
    statusDetail: "job.created observed; waiting for the requirement",
    priceUsdCents: null,
    executionCostUsdCents: 0,
    settlementUsdCents: null,
    settlementSettled: false,
    investigationId: null,
    taskIds: [],
    deliverable: null,
    createdAt: now,
    updatedAt: now,
    acceptedAt: null,
    fundedAt: null,
    deliveredAt: null,
    completedAt: null,
  };
}

describe("acp intake recovery (the unpriced-job sweep)", () => {
  it("prices a job stranded at 'received' once its requirement is readable — the tick retries what the SSE entry missed", async () => {
    const transport = await startMock();
    await saveAcpJob(strandedRecord("83095"));
    expect((await getAcpJob("8453:83095"))?.status).toBe("received");

    // The requirement shows up (the on-chain description read now works).
    transport.descriptions.set("8453:83095", REQUIREMENT);

    const tick = await tickAcpJobs(transport);
    const recovered = await getAcpJob("8453:83095");
    expect(recovered?.status).toBe("accepted");
    expect(recovered?.offering).toBe("nightshift/listing-underwriter");
    expect(recovered?.priceUsdCents).toBe(LU_PRICE);
    expect(transport.callsOf("setBudget")).toHaveLength(1);
    expect(tick.notes.some((n) => n.includes("intake recovered by the tick"))).toBe(true);
    expect(tick.submitted).toHaveLength(0);
  });

  it("re-runs the acceptance act for a job stuck at 'validated' because setBudget died before it was recorded", async () => {
    const flaky = new FlakySetBudgetTransport();
    await flaky.start({ onEntry: async (ref, entry) => { await handleAcpEntry(flaky, ref, entry); } });
    // The requirement arrives via the room; validation succeeds and is saved,
    // then setBudget throws — the record freezes at `validated`, unpriced.
    await flaky.buyerJob({ chainId: 8453, jobId: "83101" }, REQUIREMENT).catch(() => {
      /* the acceptance act crashed, exactly as in production */
    });
    const stranded = await getAcpJob("8453:83101");
    expect(stranded?.status).toBe("validated");
    expect(stranded?.priceUsdCents).toBeNull();
    expect(stranded?.rawRequirement).toBeTruthy();

    // The recovery sweep re-runs intake from the saved requirement.
    const tick = await tickAcpJobs(flaky);
    const recovered = await getAcpJob("8453:83101");
    expect(recovered?.status).toBe("accepted");
    expect(recovered?.priceUsdCents).toBe(LU_PRICE);
    expect(flaky.callsOf("setBudget")).toHaveLength(1);
    expect(tick.notes.some((n) => n.includes("intake recovered by the tick"))).toBe(true);
  });

  it("names the acceptance act's failure on the record when setBudget keeps failing (the empty provider wallet), and keeps retrying", async () => {
    // setBudget that NEVER succeeds — the live failure: the provider wallet
    // held 0 ETH on Base, so every acceptance attempt died and six jobs froze
    // at 'validated' with no trace. The record must carry the reason (the
    // buyer's desk renders it) while staying unpriced so the sweep retries
    // once the wallet is funded.
    class AlwaysFailingSetBudgetTransport extends MockAcpTransport {
      async setBudget(): Promise<void> {
        throw new Error("insufficient funds for gas * price + value: the provider wallet holds no ETH on Base");
      }
    }
    const transport = new AlwaysFailingSetBudgetTransport();
    await transport.start({ onEntry: async (ref, entry) => { await handleAcpEntry(transport, ref, entry); } });

    await transport.buyerJob({ chainId: 8453, jobId: "83105" }, REQUIREMENT).catch(() => {
      /* the acceptance act crashed — the failure must be on the record */
    });
    const stranded = await getAcpJob("8453:83105");
    expect(stranded?.status).toBe("validated");
    expect(stranded?.priceUsdCents).toBeNull();
    expect(stranded?.statusDetail).toContain("setBudget) failed");
    expect(stranded?.statusDetail).toContain("insufficient funds");

    // The tick retries and the failure detail survives each attempt.
    const tick = await tickAcpJobs(transport);
    const afterTick = await getAcpJob("8453:83105");
    expect(afterTick?.status).toBe("validated");
    expect(afterTick?.priceUsdCents).toBeNull();
    expect(afterTick?.statusDetail).toContain("NOT priced");
    expect(tick.notes.some((n) => n.includes("8453:83105"))).toBe(true);
  });

  it("never re-prices a job the provider already accepted, and leaves refusals terminal", async () => {
    const transport = await startMock();
    await transport.buyerJob({ chainId: 8453, jobId: "83102" }, REQUIREMENT);
    const accepted = await getAcpJob("8453:83102");
    expect(accepted?.status).toBe("accepted");
    // Counted for THIS job only: the store is shared across the file's tests,
    // and the sweep legitimately retries OTHER unpriced jobs on this mock.
    const budgetCallsForJob = (jobId: string): number =>
      transport.callsOf("setBudget").filter((c) => c.ref.jobId === jobId).length;
    expect(budgetCallsForJob("83102")).toBe(1);

    await tickAcpJobs(transport);
    expect((await getAcpJob("8453:83102"))?.status).toBe("accepted");
    expect(budgetCallsForJob("83102")).toBe(1);

    // A refusal is terminal: the sweep never touches it again.
    await transport.buyerJob({ chainId: 8453, jobId: "83103" }, JSON.stringify({ offering: "nightshift/does-not-exist", inputs: {} }));
    const refused = await getAcpJob("8453:83103");
    expect(refused?.status).toBe("rejected_intake");
    const messages = transport.callsOf("sendMessage").length;
    await tickAcpJobs(transport);
    expect((await getAcpJob("8453:83103"))?.status).toBe("rejected_intake");
    expect(transport.callsOf("sendMessage")).toHaveLength(messages);
  });

  it("a sweep with nothing readable changes nothing, and the NEXT tick prices the job once the requirement appears", async () => {
    const transport = await startMock();
    await saveAcpJob(strandedRecord("83104"));

    // No description anywhere: the sweep reads nothing, changes nothing, and
    // the tick completes without failing.
    const tick = await tickAcpJobs(transport);
    expect((await getAcpJob("8453:83104"))?.status).toBe("received");
    expect(tick.submitted).toHaveLength(0);
    expect(tick.notes.every((n) => !n.includes("8453:83104"))).toBe(true);

    transport.descriptions.set("8453:83104", REQUIREMENT);
    await tickAcpJobs(transport);
    expect((await getAcpJob("8453:83104"))?.status).toBe("accepted");
  });
});

describe("the buyer's sweep nudge throttle", () => {
  it("admits one attempt per window and re-arms after it", () => {
    const t0 = 1_700_000_000_000;
    expect(sweepNudgeDue(t0)).toBe(true);
    expect(sweepNudgeDue(t0 + 1_000)).toBe(false);
    expect(sweepNudgeDue(t0 + 44_999)).toBe(false);
    expect(sweepNudgeDue(t0 + 45_000)).toBe(true);
    expect(sweepNudgeDue(t0 + 45_001)).toBe(false);
  });
});
