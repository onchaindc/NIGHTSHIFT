import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resetStore } from "@/lib/engine/store";
import { taskOwnedBy, taskForCaller, tasksForCaller } from "@/lib/api/public";
import { userSessionCookieValue, USER_COOKIE } from "@/lib/api/auth";
import { recordTerminalOutcome, type RecordedActivity } from "@/lib/terminal/store";
import type { TaskRecord } from "@/lib/engine/types";
import { ownTasks } from "@/lib/overview/sections";

/*
 * Ownership regression: terminal asks recorded the paying wallet as
 * terminal.payerAddress but never wrote task.owner, and every ownership
 * gate checked owner only — so a wallet kept hitting "Restricted activity
 * record" on ITS OWN asks. The fix writes owner at recording time and the
 * gates accept the payer the settlement proof names.
 */

const PAYER = "0x099daaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaad39".toLowerCase();
const OTHER = "0x2222222222222222222222222222222222222222";

const ORIGINAL = { dataDir: process.env.NIGHTSHIFT_DATA_DIR, token: process.env.NIGHTSHIFT_API_TOKEN };

beforeEach(() => {
  process.env.NIGHTSHIFT_DATA_DIR = mkdtempSync(path.join(tmpdir(), "ns-ownership-"));
  process.env.NIGHTSHIFT_API_TOKEN = "ownership-test-token";
  return resetStore();
});
afterEach(() => {
  for (const [k, v] of Object.entries(ORIGINAL)) {
    if (v === undefined) delete process.env[k as "NIGHTSHIFT_DATA_DIR" | "NIGHTSHIFT_API_TOKEN"];
    else process.env[k as "NIGHTSHIFT_DATA_DIR" | "NIGHTSHIFT_API_TOKEN"] = v;
  }
});

function askRecord(partial?: Partial<TaskRecord>): TaskRecord {
  // The pre-fix shape: owner absent, the payer only on terminal.payerAddress.
  return {
    id: "terminal-abc123",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    state: "completed",
    jobType: "terminal_request",
    goal: "Terminal ask (GAS_PRICE_GENERAL), guided parameters",
    plan: null,
    events: [],
    spend: { limitUsdCents: 1, spentUsdCents: 1, entries: [] },
    criteria: {
      primaryVerifiedAgainstNodeSignal: false,
      answerSane: false,
      answerMaxAgeSeconds: 0,
      ownPaymentSettledOnChain: false,
      reconcileLedgerEntries: false,
    },
    permissions: { allowedActions: ["telegraph.ask"], requiresApproval: true, maxRetries: 0 },
    result: null,
    error: null,
    origin: { source: "web" },
    labels: ["terminal"],
    terminal: {
      intent: "GAS_PRICE_GENERAL",
      miner: "nightshift-gas",
      endpointPath: "/api/miner/gas",
      request: { intent: "GAS_PRICE_GENERAL", params: { chain: "base" } },
      payerAddress: PAYER,
    },
    ...partial,
  } as TaskRecord;
}

describe("taskOwnedBy — owner OR settlement payer", () => {
  it("recognizes the payer of a pre-fix ask record (owner absent)", () => {
    expect(taskOwnedBy(askRecord(), PAYER)).toBe(true);
    expect(taskOwnedBy(askRecord(), OTHER)).toBe(false);
  });

  it("still honors an explicit owner", () => {
    expect(taskOwnedBy(askRecord({ owner: OTHER } as Partial<TaskRecord>), OTHER)).toBe(true);
    // payer does not override a DIFFERENT explicit owner when payer also matches:
    // both fields agree to grant; a foreign owner with a payer record grants to owner.
    expect(taskOwnedBy(askRecord({ owner: OTHER } as Partial<TaskRecord>), PAYER)).toBe(true);
  });

  it("case-insensitive on both fields", () => {
    expect(taskOwnedBy(askRecord({ owner: PAYER.toUpperCase() } as Partial<TaskRecord>), PAYER)).toBe(true);
  });
});

describe("API projections honor the payer", () => {
  it("taskForCaller returns the payer's ask IN FULL (not the redacted view)", () => {
    const cookie = userSessionCookieValue(PAYER);
    expect(cookie).not.toBe("");
    const req = new Request("http://nightshift.local/", { headers: { cookie: `${USER_COOKIE}=${cookie}` } });
    const { task, redacted } = taskForCaller(req, askRecord());
    expect(redacted).toBe(false);
    expect(task.terminal).toBeDefined(); // redacted views drop the terminal block
  });

  it("tasksForCaller full-fidelity only for the payer; others get the public view", () => {
    const cookie = userSessionCookieValue(PAYER);
    const req = new Request("http://nightshift.local/", { headers: { cookie: `${USER_COOKIE}=${cookie}` } });
    const mine = askRecord();
    const theirs = askRecord({ id: "terminal-other", terminal: { ...askRecord().terminal!, payerAddress: OTHER } });
    const { tasks } = tasksForCaller(req, [mine, theirs]);
    expect(tasks[0].terminal).toBeDefined();
    expect(tasks[1].terminal).toBeUndefined();
  });
});

describe("ask recording writes the owner", () => {
  const receipt = {
    receipt_hash: "0xreceipt",
    rail: "exact",
    payer: PAYER,
    miner: "nightshift-gas",
    intent: "GAS_PRICE_GENERAL",
    amount_uusdc: "10000",
    epoch_id: 1,
    settlement: "0xsettle",
    chain: "eip155:84532",
    tx_hash: "0xtx",
    timestamp: Date.now(),
  };

  it("answered ask: task.owner = the paying wallet", async () => {
    const outcome = {
      kind: "answered" as const,
      urlPath: "/api/miner/gas",
      requestSent: { intent: "GAS_PRICE_GENERAL" },
      offer: { scheme: "exact" as const, network: "eip155:84532", asset: "0xusdc", payTo: "0xminer", amount: "10000" },
      result: { gas_price_gwei: 0.02 },
      signalHash: "0xsignal",
      receipt,
      durationMs: 42,
    };
    const saved: RecordedActivity = await recordTerminalOutcome(outcome, { intent: "GAS_PRICE_GENERAL" } as never, PAYER);
    expect(saved.saved).toBe(true);
    const { getTask } = await import("@/lib/engine/store");
    const task = await getTask(`terminal-0xsignal`);
    expect(task?.owner).toBe(PAYER);
    expect(task?.terminal?.payerAddress).toBe(PAYER);
  });

  it("failed attempt: still owned by the wallet that tried to pay", async () => {
    const outcome = { kind: "failed" as const, status: 500, detail: "the node answered 500" };
    const saved = await recordTerminalOutcome(outcome, { intent: "GAS_PRICE_GENERAL" } as never, PAYER);
    expect(saved.saved).toBe(true);
    const { listTasks } = await import("@/lib/engine/store");
    const rows = await listTasks();
    expect(rows.some((r) => r.owner === PAYER)).toBe(true);
  });
});

describe("overview personal scope (ownTasks)", () => {
  it("counts payer-attributed asks as the caller's own", () => {
    const mine = askRecord();
    const theirs = askRecord({ id: "terminal-other", terminal: { ...askRecord().terminal!, payerAddress: OTHER } });
    const scoped = ownTasks([mine, theirs], false, PAYER);
    expect(scoped).not.toBeNull();
    expect(scoped).toHaveLength(1);
    expect(scoped![0].id).toBe("terminal-abc123");
    // operator keeps everything; anonymous keeps nothing
    expect(ownTasks([mine, theirs], true, null)).toHaveLength(2);
    expect(ownTasks([mine, theirs], false, null)).toHaveLength(0);
  });
});
