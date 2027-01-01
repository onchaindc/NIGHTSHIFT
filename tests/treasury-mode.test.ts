import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { paidRunGate } from "@/lib/api/userSpend";
import { taskForCaller, tasksForCaller, publicTaskView } from "@/lib/api/public";

// The route hands execution to `after()` — Next's request-scoped background
// work — which cannot run outside a real request. Stub it as a no-op: these
// tests are about what the gate and createTask record, never about asking
// the live network.
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: () => undefined };
});
import { USER_COOKIE, userSessionCookieValue } from "@/lib/api/auth";
import { GET as sessionGET } from "@/app/api/session/route";
import { GET as modeGET, POST as modePOST } from "@/app/api/payments/mode/route";
import { createTask } from "@/lib/engine/engine";
import { getTask, resetStore } from "@/lib/engine/store";
import { creditBalanceOf, debitCreditsForRun, grantCredits } from "@/lib/wallet/credits";
import { resetPersistenceForTests } from "@/lib/storage";
import {
  VISITOR_COOKIE,
  networkAllowanceKey,
  paymentMode,
  paymentModeSync,
  releaseTreasuryUse,
  resetPaymentModeCacheForTests,
  setPaymentMode,
  treasurySpendTodayCents,
  treasuryStanding,
  visitorCookieValue,
  visitorIdFromCookie,
} from "@/lib/payments/treasury";

/**
 * Treasury Mode: the deployment's treasury wallet pays for everyone's paid
 * runs, with a per-caller daily allowance enforced on the server and a
 * separate overall spending cap. With the mode switched off, every path
 * below must behave exactly as it did before (wallet session + credit).
 */

const TOKEN = "treasury-test-server-secret";
const PAYER_KEY = "0x" + "11".repeat(32);

let dataRoot: string | null = null;

function req(
  url: string,
  opts: { ip?: string; cookie?: string; bearer?: string; body?: unknown } = {},
): NextRequest {
  const headers: Record<string, string> = {};
  if (opts.ip) headers["x-real-ip"] = opts.ip;
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  return new NextRequest(`http://localhost${url}`, {
    method: opts.body === undefined ? "GET" : "POST",
    headers,
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
}

const walletCookie = (address: string) => `${USER_COOKIE}=${userSessionCookieValue(address)}`;

async function freshStore(): Promise<void> {
  if (dataRoot) rmSync(dataRoot, { recursive: true, force: true });
  dataRoot = mkdtempSync(path.join(tmpdir(), "ns-treasury-"));
  process.env.NIGHTSHIFT_DATA_DIR = dataRoot;
  resetStore();
  resetPersistenceForTests();
}

beforeEach(async () => {
  vi.stubEnv("NIGHTSHIFT_API_TOKEN", TOKEN);
  vi.stubEnv("TELEGRAPH_EVM_PRIVATE_KEY", PAYER_KEY);
  vi.stubEnv("NIGHTSHIFT_TREASURY_MODE", "");
  delete process.env.NIGHTSHIFT_TREASURY_DAILY_USES;
  delete process.env.NIGHTSHIFT_TREASURY_DAILY_CAP_CENTS;
  delete process.env.NIGHTSHIFT_TREASURY_RUN_LIMIT_CENTS;
  vi.stubEnv("VERCEL", "");
  resetPaymentModeCacheForTests();
  await freshStore();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  resetPaymentModeCacheForTests();
  resetStore();
  resetPersistenceForTests();
  if (dataRoot) rmSync(dataRoot, { recursive: true, force: true });
  dataRoot = null;
  delete process.env.NIGHTSHIFT_DATA_DIR;
});

describe("payment mode", () => {
  it("is Treasury Mode by default and switches off with the env flag", async () => {
    expect(paymentModeSync()).toBe("treasury");
    expect(await paymentMode()).toBe("treasury");
    vi.stubEnv("NIGHTSHIFT_TREASURY_MODE", "0");
    resetPaymentModeCacheForTests();
    expect(paymentModeSync()).toBe("user");
    expect(await paymentMode()).toBe("user");
  });

  it("an operator override beats the environment and is read back after a cold start", async () => {
    await setPaymentMode("user");
    expect(paymentModeSync()).toBe("user");
    resetPaymentModeCacheForTests(); // a new serverless instance
    expect(await paymentMode()).toBe("user");
    await setPaymentMode("treasury");
    vi.stubEnv("NIGHTSHIFT_TREASURY_MODE", "0");
    resetPaymentModeCacheForTests();
    expect(await paymentMode()).toBe("treasury");
  });

  it("GET /api/payments/mode tells the browser the mode and allowance, and nothing secret", async () => {
    const res = await modeGET(req("/api/payments/mode", { ip: "203.0.113.9" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ mode: "treasury", label: "Treasury Mode", active: true, dailyUses: 10, usesToday: 0, usesLeft: 10 });
    expect(JSON.stringify(body)).not.toMatch(/11\.repeat|private|TOKEN|secret/);
    expect(JSON.stringify(body)).not.toContain(PAYER_KEY.slice(4));
  });

  it("POST /api/payments/mode is operator-only and flips the live behaviour", async () => {
    const denied = await modePOST(req("/api/payments/mode", { body: { mode: "user" } }));
    expect(denied.status).toBe(401);

    const switched = await modePOST(req("/api/payments/mode", { bearer: TOKEN, body: { mode: "user" } }));
    expect(switched.status).toBe(200);
    // From now on a visitor is refused exactly as before Treasury Mode.
    const gate = await paidRunGate(req("/api/x", { ip: "203.0.113.9" }), "runs");
    expect(gate.kind).toBe("deny");
    if (gate.kind === "deny") {
      expect(gate.status).toBe(401);
      expect(gate.error).toContain("sign in with your wallet");
    }

    const bad = await modePOST(req("/api/payments/mode", { bearer: TOKEN, body: { mode: "whatever" } }));
    expect(bad.status).toBe(400);

    const back = await modePOST(req("/api/payments/mode", { bearer: TOKEN, body: { mode: "treasury" } }));
    expect(back.status).toBe(200);
    expect((await paidRunGate(req("/api/x", { ip: "203.0.113.9" }), "runs")).kind).toBe("allow");
  });
});

describe("the paid-run gate under Treasury Mode", () => {
  it("lets a visitor with no wallet run, and marks the grant", async () => {
    const gate = await paidRunGate(req("/api/x", { ip: "203.0.113.9" }), "intel runs");
    expect(gate.kind).toBe("allow");
    if (gate.kind === "allow") {
      expect(gate.operator).toBe(false);
      expect(gate.userAddress).toMatch(/^visitor-ip:/);
      expect(gate.treasury).toMatchObject({ runLimitCents: 25 });
      expect(typeof gate.treasury?.reservationId).toBe("string");
    }
  });

  it("allows 10 paid uses per network per day, then refuses the 11th", async () => {
    for (let i = 0; i < 10; i++) {
      const gate = await paidRunGate(req("/api/x", { ip: "203.0.113.9" }), "intel runs");
      expect(gate.kind, `run ${i + 1}`).toBe("allow");
    }
    const eleventh = await paidRunGate(req("/api/x", { ip: "203.0.113.9" }), "intel runs");
    expect(eleventh.kind).toBe("deny");
    if (eleventh.kind === "deny") {
      expect(eleventh.status).toBe(429);
      expect(eleventh.error).toContain("used all 10 paid runs");
      expect(eleventh.error).toContain("resets at 00:00 UTC");
    }
    // Another network is unaffected: the allowance is per caller.
    expect((await paidRunGate(req("/api/x", { ip: "198.51.100.7" }), "runs")).kind).toBe("allow");
  });

  it("does not reset when browser data is cleared: the allowance follows the network, not the cookie", async () => {
    for (let i = 0; i < 10; i++) await paidRunGate(req("/api/x", { ip: "203.0.113.9", cookie: `${VISITOR_COOKIE}=${visitorCookieValue("a".repeat(16))}` }), "runs");
    const cleared = req("/api/x", { ip: "203.0.113.9" }); // fresh browser: no cookie at all
    expect((await paidRunGate(cleared, "runs")).kind).toBe("deny");
    const otherCookie = req("/api/x", { ip: "203.0.113.9", cookie: `${VISITOR_COOKIE}=${visitorCookieValue("b".repeat(16))}` });
    expect((await paidRunGate(otherCookie, "runs")).kind).toBe("deny");
  });

  it("refuses loudly, without spending, when no treasury wallet is configured", async () => {
    vi.stubEnv("TELEGRAPH_EVM_PRIVATE_KEY", "");
    const gate = await paidRunGate(req("/api/x", { ip: "203.0.113.9" }), "runs");
    expect(gate.kind).toBe("deny");
    if (gate.kind === "deny") {
      expect(gate.status).toBe(503);
      expect(gate.error).toContain("no treasury wallet configured");
    }
  });

  it("a signed-in wallet is user-funded: no treasury grant, credit is the budget", async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    await grantCredits(account.address, 100, "seed");
    const cookie = walletCookie(account.address);
    const gate = await paidRunGate(req("/api/x", { ip: "203.0.113.9", cookie }), "runs");
    expect(gate.kind).toBe("allow");
    if (gate.kind === "allow") {
      expect(gate.userAddress).toBe(account.address.toLowerCase());
      expect(gate.treasury).toBeUndefined();
    }
    expect(await creditBalanceOf(account.address)).toBe(100); // gate does not debit
    expect(networkAllowanceKey(req("/api/x", { ip: "203.0.113.9" }))).not.toContain(account.address.toLowerCase());
  });

  it("a separate overall cap stops everyone once the day's worst case is committed", async () => {
    vi.stubEnv("NIGHTSHIFT_TREASURY_DAILY_CAP_CENTS", "50"); // two runs of the $0.25 limit
    expect((await paidRunGate(req("/api/x", { ip: "203.0.113.1" }), "runs")).kind).toBe("allow");
    expect((await paidRunGate(req("/api/x", { ip: "203.0.113.2" }), "runs")).kind).toBe("allow");
    const third = await paidRunGate(req("/api/x", { ip: "203.0.113.3" }), "runs");
    expect(third.kind).toBe("deny");
    if (third.kind === "deny") {
      expect(third.status).toBe(429);
      expect(third.error).toContain("daily spending cap");
    }
  });

  it("the operator is never capped", async () => {
    vi.stubEnv("NIGHTSHIFT_TREASURY_DAILY_CAP_CENTS", "1");
    for (let i = 0; i < 12; i++) {
      const gate = await paidRunGate(req("/api/x", { ip: "203.0.113.9", bearer: TOKEN }), "runs");
      expect(gate.kind).toBe("allow");
      if (gate.kind === "allow") expect(gate.operator).toBe(true);
    }
  });
});

describe("what a granted run becomes", () => {
  async function grantedRun(ip: string, owner?: string) {
    const gate = await paidRunGate(req("/api/x", { ip }), "runs");
    if (gate.kind !== "allow" || !gate.treasury) throw new Error("fixture: gate refused");
    return createTask({
      goal: "what is the gas price right now",
      spendLimitUsdCents: 100,
      requiresApproval: true,
      mode: "paid",
      origin: { source: "web" },
      ...(gate.userAddress ? { owner: gate.userAddress } : {}),
      treasury: gate.treasury,
    });
  }

  it("is sponsored: marked, hard-capped at the per-run limit, and runs without an approval step", async () => {
    const task = await grantedRun("203.0.113.9");
    expect(task.funding).toBe("treasury");
    expect(task.treasury?.reservationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(task.spend.limitUsdCents).toBe(25); // the caller asked for 100
    expect(task.permissions.requiresApproval).toBe(false);
    expect(task.state).toBe("executing");
    expect(task.owner).toMatch(/^visitor-ip:/);
  });

  it("is readable in full by the visitor who started it, and only as a projection by others", async () => {
    const task = await grantedRun("203.0.113.9");
    const mine = taskForCaller(req(`/api/tasks/${task.id}`, { ip: "203.0.113.9" }), task);
    expect(mine.redacted).toBe(false);
    expect(mine.task.goal).toBe(task.goal);

    const stranger = taskForCaller(req(`/api/tasks/${task.id}`, { ip: "198.51.100.7" }), task);
    expect(stranger.redacted).toBe(true);
    expect(stranger.task.goal).toBe("");
    expect(stranger.task).toEqual(publicTaskView(task));

    const list = tasksForCaller(req("/api/tasks", { ip: "203.0.113.9" }), [task]);
    expect(list.tasks[0]?.goal).toBe(task.goal);
    // Another visitor is recognised (no "sign in" banner) but sees only the projection.
    const strangerList = tasksForCaller(req("/api/tasks", { ip: "198.51.100.7" }), [task]);
    expect(strangerList.redacted).toBe(false);
    expect(strangerList.tasks[0]?.goal).toBe("");
  });

  it("a signed-in wallet's run debits its own credit (user-funded)", async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    await grantCredits(account.address, 100, "seed");
    const cookie = walletCookie(account.address);
    const gate = await paidRunGate(req("/api/x", { ip: "203.0.113.9", cookie }), "runs");
    expect(gate.kind).toBe("allow");
    if (gate.kind !== "allow") throw new Error("fixture: gate refused");
    const task = await createTask({
      goal: "what is the gas price right now",
      mode: "paid",
      origin: { source: "web" },
      owner: gate.userAddress!,
    });
    await debitCreditsForRun(task.owner, 7, task.id, "test ask");
    expect(await creditBalanceOf(account.address)).toBe(93);
  });

  it("still debits credit for an ordinary (user-funded) task", async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    await grantCredits(account.address, 100, "seed");
    const task = await createTask({ goal: "what is the gas price right now", mode: "paid", origin: { source: "web" }, owner: account.address });
    await debitCreditsForRun(task.owner, 7, task.id, "test ask");
    expect(await creditBalanceOf(account.address)).toBe(93);
  });

  it("counts towards the overall cap at its worst case while running, and at what it spent once finished", async () => {
    const a = await grantedRun("203.0.113.1");
    const b = await grantedRun("203.0.113.2");
    expect(await treasurySpendTodayCents()).toBe(50); // two in-flight runs, their whole limits
    a.state = "completed";
    a.spend.spentUsdCents = 7;
    const { saveTask } = await import("@/lib/engine/store");
    await saveTask(a);
    expect(await treasurySpendTodayCents()).toBe(32); // 7 spent + b's 25 reserved
    expect(b.state).toBe("executing");
  });

  it("keeps its mark in the store, where every reader and the debit guard see it", async () => {
    const task = await grantedRun("203.0.113.9");
    const again = await getTask(task.id);
    expect(again?.funding).toBe("treasury");
    expect(again?.treasury?.reservationId).toBe(task.treasury?.reservationId);
    expect(again?.owner).toBe(task.owner);
  });
});

describe("switching back to user-funded payments", () => {
  beforeEach(async () => {
    vi.stubEnv("NIGHTSHIFT_TREASURY_MODE", "0");
    resetPaymentModeCacheForTests();
  });

  it("refuses anonymous callers with the old sign-in message", async () => {
    const gate = await paidRunGate(req("/api/x", { ip: "203.0.113.9", cookie: `${VISITOR_COOKIE}=${visitorCookieValue("a".repeat(16))}` }), "intel runs");
    expect(gate.kind).toBe("deny");
    if (gate.kind === "deny") {
      expect(gate.status).toBe(401);
      expect(gate.error).toContain("sign in with your wallet");
    }
  });

  it("still works for a funded wallet, and takes no treasury grant", async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    await grantCredits(account.address, 100, "seed");
    const gate = await paidRunGate(req("/api/x", { cookie: walletCookie(account.address) }), "runs", 5);
    expect(gate.kind).toBe("allow");
    if (gate.kind === "allow") {
      expect(gate.treasury).toBeUndefined();
      expect(gate.userAddress).toBe(account.address.toLowerCase());
    }
  });

  it("hides a visitor's runs again", async () => {
    vi.stubEnv("NIGHTSHIFT_TREASURY_MODE", "");
    resetPaymentModeCacheForTests();
    const gate = await paidRunGate(req("/api/x", { ip: "203.0.113.9" }), "runs");
    if (gate.kind !== "allow" || !gate.treasury) throw new Error("fixture: gate refused");
    const task = await createTask({
      goal: "what is the gas price right now",
      mode: "paid",
      origin: { source: "web" },
      owner: gate.userAddress ?? undefined,
      treasury: gate.treasury,
    });
    expect(taskForCaller(req(`/api/tasks/${task.id}`, { ip: "203.0.113.9" }), task).redacted).toBe(false);

    vi.stubEnv("NIGHTSHIFT_TREASURY_MODE", "0");
    resetPaymentModeCacheForTests();
    expect(taskForCaller(req(`/api/tasks/${task.id}`, { ip: "203.0.113.9" }), task).redacted).toBe(true);
  });
});

describe("a use is only spent when a run is actually created", () => {
  async function usesSettledAt(ip: string, want: number): Promise<number> {
    // The route's refund is fire-and-forget, so give the store a moment.
    for (let i = 0; i < 40; i++) {
      const standing = await treasuryStanding(req("/api/x", { ip }));
      if (standing.uses === want) return standing.uses;
      await new Promise((r) => setTimeout(r, 25));
    }
    return (await treasuryStanding(req("/api/x", { ip }))).uses;
  }

  it("gives the use back, and a repeated or unknown refund is harmless", async () => {
    const gate = await paidRunGate(req("/api/x", { ip: "203.0.113.9" }), "runs");
    if (gate.kind !== "allow" || !gate.treasury) throw new Error("fixture: gate refused");
    expect((await treasuryStanding(req("/api/x", { ip: "203.0.113.9" }))).uses).toBe(1);
    await releaseTreasuryUse(gate.treasury.reservationId);
    expect((await treasuryStanding(req("/api/x", { ip: "203.0.113.9" }))).uses).toBe(0);
    await releaseTreasuryUse(gate.treasury.reservationId);
    await releaseTreasuryUse("not-a-reservation");
    expect((await treasuryStanding(req("/api/x", { ip: "203.0.113.9" }))).uses).toBe(0);
  });

  it("a request the planner refuses does not cost one of the ten", async () => {
    const { POST: investigate } = await import("@/app/api/minds/[slug]/investigate/route");
    const res = await investigate(
      new NextRequest("http://localhost/api/minds/portsentinel/investigate", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "203.0.113.9" },
        body: JSON.stringify({ inputs: {}, mode: "intel" }),
      }),
      { params: Promise.resolve({ slug: "portsentinel" }) },
    );
    expect(res.status).toBe(400);
    expect(await usesSettledAt("203.0.113.9", 0)).toBe(0);
  });

  it("a created run keeps its use, is sponsored and starts at once", async () => {
    const { POST: investigate } = await import("@/app/api/minds/[slug]/investigate/route");
    const { CAPABILITIES } = await import("@/lib/minds/capabilities");
    const { sampleParams } = await import("@/lib/minds/capability-runner");
    const inputs: Record<string, Record<string, unknown>> = {};
    for (const dim of CAPABILITIES["portsentinel"].dimensions) {
      if (dim.status !== "gap") inputs[dim.id] = sampleParams(dim);
    }
    const res = await investigate(
      new NextRequest("http://localhost/api/minds/portsentinel/investigate", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "203.0.113.9" },
        body: JSON.stringify({ inputs, mode: "intel" }),
      }),
      { params: Promise.resolve({ slug: "portsentinel" }) },
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as { task: { funding?: string; owner?: string; state: string; permissions: { requiresApproval: boolean } } };
    expect(body.task.funding).toBe("treasury");
    expect(body.task.owner).toMatch(/^visitor-ip:/);
    expect(body.task.state).toBe("executing");
    expect(body.task.permissions.requiresApproval).toBe(false);
    expect(await usesSettledAt("203.0.113.9", 1)).toBe(1);
  });
});

describe("the session endpoint", () => {
  it("reports a visitor, issues its cookie once, and keeps the same identity afterwards", async () => {
    const first = await sessionGET(req("/api/session", { ip: "203.0.113.9" }));
    expect(first.headers.get("set-cookie")).toContain(`${VISITOR_COOKIE}=`);
    expect(first.headers.get("set-cookie")).toContain("HttpOnly");
    const body = (await first.json()) as { mode: string; address: string };
    expect(body.mode).toBe("visitor");
    expect(body.address).toMatch(/^visitor:[0-9a-f]{32}$/);

    const id = body.address.slice("visitor:".length);
    const cookie = `${VISITOR_COOKIE}=${visitorCookieValue(id)}`;
    expect(visitorIdFromCookie(visitorCookieValue(id))).toBe(id);
    expect(visitorIdFromCookie(`${id}.forged`)).toBeNull();
    const second = await sessionGET(req("/api/session", { ip: "203.0.113.9", cookie }));
    expect(second.headers.get("set-cookie")).toBeNull(); // stable, not re-minted
    expect(((await second.json()) as { mode: string; address: string }).address).toBe(body.address);
  });

  it("reports the old modes when Treasury Mode is off", async () => {
    vi.stubEnv("NIGHTSHIFT_TREASURY_MODE", "0");
    resetPaymentModeCacheForTests();
    const res = await sessionGET(req("/api/session", { ip: "203.0.113.9" }));
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(((await res.json()) as { mode: string }).mode).toBe("anonymous");
  });

  it("still prefers a wallet session over the visitor identity", async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    const res = await sessionGET(req("/api/session", { ip: "203.0.113.9", cookie: walletCookie(account.address) }));
    const body = (await res.json()) as { mode: string; address?: string };
    expect(body.mode).toBe("user");
    expect(body.address).toBe(account.address.toLowerCase());
  });

  it("reports how many uses this caller has left today", async () => {
    await paidRunGate(req("/api/x", { ip: "203.0.113.9" }), "runs");
    await paidRunGate(req("/api/x", { ip: "203.0.113.9" }), "runs");
    const standing = await treasuryStanding(req("/api/x", { ip: "203.0.113.9" }));
    expect(standing).toMatchObject({ mode: "treasury", uses: 2, dailyUses: 10, capCents: 500, runLimitCents: 25, unavailableReason: null });
    const body = await (await modeGET(req("/api/payments/mode", { ip: "203.0.113.9" }))).json();
    expect(body).toMatchObject({ usesToday: 2, usesLeft: 8 });
  });
});
