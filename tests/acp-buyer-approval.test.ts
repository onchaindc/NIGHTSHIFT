import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

import { POST as actionPOST } from "@/app/api/tasks/[id]/action/route";
import { saveTask, resetStore } from "@/lib/engine/store";
import { saveAcpJob } from "@/lib/acp/store";
import { resetPersistenceForTests, persistence } from "@/lib/storage";
import { USER_COOKIE, userSessionCookieValue } from "@/lib/api/auth";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { TaskRecord } from "@/lib/engine/types";
import type { AcpJobRecord } from "@/lib/acp/types";
import type { BuyerJobRecord } from "@/lib/acp/buyer";

/**
 * The ACP buyer owns the human-in-the-loop for THEIR job's parked paid run:
 * the buyer funded the escrow, so the buyer's wallet session may approve (or
 * reject) the ownerless task that run parked at the approval gate. Strangers
 * are refused; ownerless tasks NOT linked to an ACP job stay operator-only.
 */

const ORIGINAL = {
  NIGHTSHIFT_DATA_DIR: process.env.NIGHTSHIFT_DATA_DIR,
  NIGHTSHIFT_API_TOKEN: process.env.NIGHTSHIFT_API_TOKEN,
};

const buyerKey = generatePrivateKey();
const buyerAccount = privateKeyToAccount(buyerKey);
const strangerKey = generatePrivateKey();
const strangerAccount = privateKeyToAccount(strangerKey);

beforeEach(() => {
  process.env.NIGHTSHIFT_DATA_DIR = mkdtempSync(path.join(tmpdir(), "ns-buyer-approval-"));
  // User sessions fail closed without the server secret; tests need one.
  process.env.NIGHTSHIFT_API_TOKEN = "test-session-secret";
  resetPersistenceForTests();
  return resetStore();
});

afterEach(() => {
  resetStore();
  resetPersistenceForTests();
  for (const k of ["NIGHTSHIFT_DATA_DIR", "NIGHTSHIFT_API_TOKEN"] as const) {
    if (ORIGINAL[k] === undefined) delete process.env[k];
    else process.env[k] = ORIGINAL[k];
  }
});

let counter = 0;

function parkedTask(id: string): TaskRecord {
  counter += 1;
  return {
    id,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_100,
    state: "awaiting_approval",
    goal: "paid ACP run parked at the human approval gate",
    plan: [],
    events: [],
    spend: { limitUsdCents: 1, spentUsdCents: 0, entries: [] },
    permissions: { allowedActions: [], requiresApproval: true, maxRetries: 0 },
    criteria: {
      primaryVerifiedAgainstNodeSignal: false,
      answerSane: false,
      answerMaxAgeSeconds: 0,
      ownPaymentSettledOnChain: false,
      reconcileLedgerEntries: false,
    },
    result: null,
    error: null,
    origin: { source: "web" },
    jobType: "capability_run",
  };
}

function acpJob(key: string, taskIds: string[], clientAddress: string | null): AcpJobRecord {
  const now = new Date().toISOString();
  return {
    key,
    chainId: 8453,
    jobId: key.split(":")[1] ?? key,
    offering: "asset_intelligence",
    clientAddress,
    requirement: null,
    rawRequirement: null,
    status: "awaiting_approval",
    statusDetail: "paid run parked at the human approval gate",
    priceUsdCents: 1,
    executionCostUsdCents: 0,
    settlementUsdCents: null,
    settlementSettled: false,
    investigationId: null,
    taskIds,
    deliverable: null,
    createdAt: now,
    updatedAt: now,
    acceptedAt: now,
    fundedAt: now,
    deliveredAt: null,
    completedAt: null,
  };
}

function walletRequest(address: string, id: string, body: Record<string, unknown>): NextRequest {
  const cookie = userSessionCookieValue(address);
  if (!cookie) throw new Error("user session cookie unavailable in test env");
  return new NextRequest(`http://localhost/api/tasks/${id}/action`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: `${USER_COOKIE}=${cookie}` },
    body: JSON.stringify(body),
  });
}

/** The buyer's registration record, written the way /api/acp/buyer/jobs does:
 *  the record and its per-wallet index are the wallet binding that survives
 *  a provider record that never learned the client address. */
async function saveBuyerRecord(key: string, address: string, jobId: string): Promise<void> {
  const now = new Date().toISOString();
  const record: BuyerJobRecord = {
    key,
    chainId: 8453,
    jobId,
    offering: "asset_intelligence",
    clientAddress: address,
    txHash: null,
    requirement: {},
    requirementJson: "{}",
    requirementSentAt: null,
    expiresAt: null,
    allowanceTxHash: null,
    fundedTxHash: null,
    completedTxHash: null,
    notes: [],
    createdAt: now,
    updatedAt: now,
  };
  await persistence().writeNamed(`acp-buyer-job-${key}`, record);
  await persistence().writeNamed(`acp-buyer-jobs-${address}`, [key]);
}

describe("POST /api/tasks/:id/action — the ACP buyer releases their own job's run", () => {
  it("the buyer wallet may act on the ownerless task their funded job created", async () => {
    const id = "11111111-1111-4111-8111-000000000001";
    await saveTask(parkedTask(id));
    await saveAcpJob(acpJob("8453:99001", [id], buyerAccount.address.toLowerCase()));

    const res = await actionPOST(walletRequest(buyerAccount.address, id, { action: "reject" }), {
      params: Promise.resolve({ id }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { task?: { state: string } };
    expect(body.task?.state).toBe("rejected");
  });

  it("the buyer record binds the wallet even when the provider record never learned the client address", async () => {
    // The REAL-chain shape: the watcher's intake entries carry no
    // clientAddress, so the provider record has null — the wallet binding
    // lives only in the buyer's own registration record.
    const id = "11111111-1111-4111-8111-000000000004";
    await saveTask(parkedTask(id));
    await saveAcpJob(acpJob("8453:99004", [id], null));
    await saveBuyerRecord("8453:99004", buyerAccount.address.toLowerCase(), "99004");

    const res = await actionPOST(walletRequest(buyerAccount.address, id, { action: "reject" }), {
      params: Promise.resolve({ id }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { task?: { state: string } };
    expect(body.task?.state).toBe("rejected");
  });

  it("a stranger with no buyer record for the job is refused even against a null-clientAddress provider record", async () => {
    const id = "11111111-1111-4111-8111-000000000005";
    await saveTask(parkedTask(id));
    await saveAcpJob(acpJob("8453:99005", [id], null));
    await saveBuyerRecord("8453:99005", buyerAccount.address.toLowerCase(), "99005");

    const res = await actionPOST(walletRequest(strangerAccount.address, id, { action: "reject" }), {
      params: Promise.resolve({ id }),
    });
    expect(res.status).toBe(403);
  });

  it("a stranger's wallet is refused even though the task has no owner", async () => {
    const id = "11111111-1111-4111-8111-000000000002";
    await saveTask(parkedTask(id));
    await saveAcpJob(acpJob("8453:99002", [id], buyerAccount.address.toLowerCase()));

    const res = await actionPOST(walletRequest(strangerAccount.address, id, { action: "reject" }), {
      params: Promise.resolve({ id }),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("only the operator can act");
  });

  it("an ownerless task NOT linked to an ACP job stays operator-only", async () => {
    const id = "11111111-1111-4111-8111-000000000003";
    await saveTask(parkedTask(id));

    const res = await actionPOST(walletRequest(buyerAccount.address, id, { action: "reject" }), {
      params: Promise.resolve({ id }),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("only the operator can act");
  });
});
