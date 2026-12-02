import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { computeInitDataHash, dataCheckString, dataCheckStringExcludingSignature, validateInitData, INITDATA_MAX_AGE_S } from "@/lib/telegram/initdata";

/**
 * The validation contract, exercised with a REAL HMAC round trip (a locally
 * generated bot token signs the initData exactly the way Telegram's servers
 * do) — not with mocked hashes.
 */
describe("telegram initData validation", () => {
  const TOKEN = "123456:TEST-ABCDEF-token-for-tests-only";

  function rawOf(fields: Record<string, string>): string {
    return Object.entries(fields)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .sort()
      .join("&");
  }

  // Real signing helper — same shape the Bot API uses.
  function sign(fields: Record<string, string>, token = TOKEN): string {
    const pairs = Object.entries(fields).map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
    pairs.sort();
    const secret = createHmac("sha256", "WebAppData").update(token).digest();
    return createHmac("sha256", secret).update(pairs.join("\n")).digest("hex");
  }

  // Sign EXCLUDING the signature field too — the third-party-rules reading of
  // the docs, and the behavior real iOS clients have shipped.
  function signWithoutSignature(fields: Record<string, string>, token = TOKEN): string {
    const pairs = Object.entries(fields)
      .filter(([k]) => k !== "signature")
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
    pairs.sort();
    const secret = createHmac("sha256", "WebAppData").update(token).digest();
    return createHmac("sha256", secret).update(pairs.join("\n")).digest("hex");
  }

  beforeEach(() => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
  });

  it("accepts a properly signed, fresh initData", () => {
    const now = Math.floor(Date.now() / 1000);
    const fields = {
      auth_date: String(now),
      query_id: "AAH-test",
      user: JSON.stringify({ id: 42, first_name: "Ada", username: "ada" }),
    };
    const result = validateInitData(`${rawOf(fields)}&hash=${sign(fields)}`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.user.id).toBe(42);
      expect(result.user.firstName).toBe("Ada");
      expect(result.user.username).toBe("ada");
    }
  });

  it("rejects a tampered field", () => {
    const now = Math.floor(Date.now() / 1000);
    const fields = { auth_date: String(now), user: JSON.stringify({ id: 42, first_name: "Ada" }) };
    const tampered = `${rawOf({ ...fields, user: JSON.stringify({ id: 999, first_name: "Mallory" }) })}&hash=${sign(fields)}`;
    const result = validateInitData(tampered);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/signature check/);
  });

  it("rejects stale auth_date", () => {
    const stale = Math.floor(Date.now() / 1000) - INITDATA_MAX_AGE_S - 60;
    const fields = { auth_date: String(stale), user: JSON.stringify({ id: 42, first_name: "Ada" }) };
    const result = validateInitData(`${rawOf(fields)}&hash=${sign(fields)}`);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/stale/);
  });

  it("rejects a future auth_date beyond clock slack", () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    const fields = { auth_date: String(future), user: JSON.stringify({ id: 42, first_name: "Ada" }) };
    const result = validateInitData(`${rawOf(fields)}&hash=${sign(fields)}`);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/future/);
  });

  it("fails closed without a bot token", () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    const result = validateInitData("auth_date=1&hash=abc");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/no bot token/);
  });

  it("excludes only `hash` from the data-check string", () => {
    const raw = "auth_date=1700000000&signature=abc&user=%7B%22id%22%3A42%7D&hash=deadbeef";
    expect(dataCheckString(raw)).toBe(["auth_date=1700000000", "signature=abc", "user=%7B%22id%22%3A42%7D"].sort().join("\n"));
  });

  it("excludes `hash` and `signature` from the signature-free canonicalization", () => {
    const raw = "auth_date=1700000000&signature=abc&user=%7B%22id%22%3A42%7D&hash=deadbeef";
    expect(dataCheckStringExcludingSignature(raw)).toBe(["auth_date=1700000000", "user=%7B%22id%22%3A42%7D"].sort().join("\n"));
  });

  it("accepts initData whose hash covers the signature field (HMAC-section reading)", () => {
    const now = Math.floor(Date.now() / 1000);
    const fields = {
      auth_date: String(now),
      query_id: "AAH-test",
      signature: "eSaF1eldBase64Value==",
      user: JSON.stringify({ id: 42, first_name: "Ada" }),
    };
    const result = validateInitData(`${rawOf(fields)}&hash=${sign(fields)}`);
    expect(result.ok).toBe(true);
  });

  it("accepts initData whose hash excludes the signature field (third-party-rules reading)", () => {
    const now = Math.floor(Date.now() / 1000);
    const fields = {
      auth_date: String(now),
      query_id: "AAH-test",
      signature: "eSaF1eldBase64Value==",
      user: JSON.stringify({ id: 42, first_name: "Ada" }),
    };
    const result = validateInitData(`${rawOf(fields)}&hash=${signWithoutSignature(fields)}`);
    expect(result.ok).toBe(true);
  });

  it("still rejects a wrong hash when the signature field is present", () => {
    const now = Math.floor(Date.now() / 1000);
    const fields = {
      auth_date: String(now),
      signature: "eSaF1eldBase64Value==",
      user: JSON.stringify({ id: 42, first_name: "Ada" }),
    };
    const result = validateInitData(`${rawOf(fields)}&hash=${"0".repeat(64)}`);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/signature check/);
  });

  it("still rejects a tampered user under the signature-free canonicalization", () => {
    const now = Math.floor(Date.now() / 1000);
    const fields = {
      auth_date: String(now),
      signature: "eSaF1eldBase64Value==",
      user: JSON.stringify({ id: 42, first_name: "Ada" }),
    };
    const tampered = `${rawOf({ ...fields, user: JSON.stringify({ id: 999, first_name: "Mallory" }) })}&hash=${signWithoutSignature(fields)}`;
    const result = validateInitData(tampered);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/signature check/);
  });

  it("computes the documented HMAC chain (computeInitDataHash matches a local re-derivation)", () => {
    const raw = "auth_date=1700000000&user=%7B%22id%22%3A42%7D";
    expect(computeInitDataHash(raw, TOKEN)).toBe(sign({ auth_date: "1700000000", user: JSON.stringify({ id: 42 }) }, TOKEN));
  });
});
