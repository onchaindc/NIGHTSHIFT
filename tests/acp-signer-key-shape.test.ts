import { describe, expect, it } from "vitest";

import { assertPrivyAuthorizationKeyShape } from "@/lib/acp/transport";

/**
 * The ACP rail's only key input is the Privy wallet-AUTHORIZATION key: a
 * base64 PKCS#8 P-256 key, optionally prefixed `wallet-auth:`/`wallet-api:`.
 * An EVM hex private key (the easy mistake) must be rejected BEFORE Privy's
 * importer throws its opaque "Invalid wallet authorization private key", and
 * the error must say exactly what to set instead. Keys are shape-checked
 * only — the test generates its own throwaway key material.
 */

async function generatePkcs8P256Base64(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const der = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  return Buffer.from(new Uint8Array(der)).toString("base64");
}

describe("assertPrivyAuthorizationKeyShape — the ACP key gate", () => {
  it("accepts a base64 PKCS#8 P-256 key (the Privy dashboard export shape)", async () => {
    const key = await generatePkcs8P256Base64();
    expect(() => assertPrivyAuthorizationKeyShape(key)).not.toThrow();
  });

  it("accepts the prefixed wallet-auth: / wallet-api: forms", async () => {
    const key = await generatePkcs8P256Base64();
    expect(() => assertPrivyAuthorizationKeyShape(`wallet-auth:${key}`)).not.toThrow();
    expect(() => assertPrivyAuthorizationKeyShape(`wallet-api:${key}`)).not.toThrow();
  });

  it("names the exact mistake for an EVM hex private key", () => {
    const evmKey = `0x${"ab".repeat(32)}`;
    try {
      assertPrivyAuthorizationKeyShape(evmKey);
      expect.unreachable("an EVM key must be rejected");
    } catch (err) {
      expect((err as Error).message).toContain("EVM-style hex private key");
      expect((err as Error).message).toContain("wallet-AUTHORIZATION");
      expect((err as Error).message).toContain("Privy dashboard");
    }
  });

  it("rejects base64 that does not decode to PKCS#8 (no 04 20 marker)", () => {
    // Valid base64, but a random 64-byte payload without the DER marker.
    const junk = Buffer.from(new Uint8Array(64).fill(7)).toString("base64");
    try {
      assertPrivyAuthorizationKeyShape(junk);
      expect.unreachable("marker-less bytes must be rejected");
    } catch (err) {
      expect((err as Error).message).toContain("04 20");
      expect((err as Error).message).toContain("PKCS#8");
    }
  });

  it("rejects non-base64 garbage with an actionable message", () => {
    try {
      assertPrivyAuthorizationKeyShape("not a key at all !!!");
      expect.unreachable("garbage must be rejected");
    } catch (err) {
      expect((err as Error).message).toContain("ACP_SIGNER_PRIVATE_KEY");
    }
  });
});
