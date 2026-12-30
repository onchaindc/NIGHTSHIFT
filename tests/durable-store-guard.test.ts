import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The moved-team incident: production ran on Vercel while its DATABASE_URL was
 * missing, so persistence silently fell back to per-instance /tmp files. The
 * faucet mint "granted" $10.00 of credit that every later request read back as
 * $0.00, and the paid-run gate denied every run with a balance that could never
 * exist. The store must never lie to a paying surface again: while a Vercel
 * deployment is not durably backed, the faucet refuses to grant and the
 * paid-run gate refuses to charge — loudly, with the fix named in the error.
 */

const USER_ADDR = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1";

describe("durable-store guard", () => {
  beforeEach(() => {
    vi.resetModules();
  // User-funded payments (the mode we switch back to): Treasury Mode is
  // the deployment default and has its own suite (treasury-mode.test.ts).
    vi.stubEnv("NIGHTSHIFT_TREASURY_MODE", "0");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("paidRunGate refuses paid runs with 503 on Vercel without a database", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("NIGHTSHIFT_API_TOKEN", "test-token");
    vi.stubEnv("TELEGRAPH_EVM_PRIVATE_KEY", "");
    delete (process.env as Record<string, string | undefined>).NIGHTSHIFT_DATABASE_URL;
    delete (process.env as Record<string, string | undefined>).DATABASE_URL;
    delete (process.env as Record<string, string | undefined>).DATABASE_URL_UNPOOLED;

    const { paidRunGate } = await import("@/lib/api/userSpend");
    const auth = await import("@/lib/api/auth");

    const req = new Request("https://app.test/api/mind/investigations", {
      headers: { cookie: `ns_user=${auth.userSessionCookieValue(USER_ADDR)}` },
    });
    const gate = await paidRunGate(req, "paid investigations", 3);
    expect(gate.kind).toBe("deny");
    if (gate.kind === "deny") {
      expect(gate.status).toBe(503);
      expect(gate.error).toContain("durable store is not configured");
      expect(gate.error).toContain("DATABASE_URL");
      expect(gate.error).toContain("nothing may be charged");
    }
  });

  it("paidRunGate still checks credit locally (no VERCEL) — the guard must not over-trigger", async () => {
    vi.stubEnv("NIGHTSHIFT_API_TOKEN", "test-token");
    vi.stubEnv("NIGHTSHIFT_DATA_DIR", "");
    delete (process.env as Record<string, string | undefined>).VERCEL;
    delete (process.env as Record<string, string | undefined>).NIGHTSHIFT_ON_VERCEL;
    delete (process.env as Record<string, string | undefined>).NIGHTSHIFT_DATABASE_URL;
    delete (process.env as Record<string, string | undefined>).DATABASE_URL;
    delete (process.env as Record<string, string | undefined>).DATABASE_URL_UNPOOLED;

    const { paidRunGate } = await import("@/lib/api/userSpend");
    const auth = await import("@/lib/api/auth");

    const req = new Request("https://app.test/api/mind/investigations", {
      headers: { cookie: `ns_user=${auth.userSessionCookieValue(USER_ADDR)}` },
    });
    const gate = await paidRunGate(req, "paid investigations", 3);
    // Local file-backed mode: the guard passes through to the normal credit
    // check — a fresh wallet with no balance is denied with 403, not 503.
    expect(gate.kind).toBe("deny");
    if (gate.kind === "deny") {
      expect(gate.status).toBe(403);
      expect(gate.error).toContain("in-app spend credit");
    }
  });

  it("the faucet mint refuses with 503 on Vercel without a database — before any grant", async () => {
    vi.stubEnv("VERCEL", "1");
    delete (process.env as Record<string, string | undefined>).NIGHTSHIFT_DATABASE_URL;
    delete (process.env as Record<string, string | undefined>).DATABASE_URL;
    delete (process.env as Record<string, string | undefined>).DATABASE_URL_UNPOOLED;
    // Even a fully configured faucet must refuse: the grant cannot survive.
    vi.stubEnv("TELEGRAPH_EVM_PRIVATE_KEY", "0x" + "11".repeat(32));

    const { POST } = await import("@/app/api/wallet/mint/route");
    const req = new Request("https://app.test/api/wallet/mint", {
      method: "POST",
      body: JSON.stringify({ address: USER_ADDR }),
      headers: { "content-type": "application/json" },
    });
    const res = await POST(req);
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("durable store is not configured");
    expect(body.error).toContain("Nothing was charged or granted");
  });
});
