import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { normalizedEvmPrivateKey } from "@/lib/chain/keys";
import { monadPayerAddress, monadPayerPrivateKey } from "@/lib/monad/network";
import { payerAddress } from "@/lib/terminal/ask";
import { telegraphPayerAddress } from "@/lib/telegraph/client";

/**
 * Deployment consoles very often hold the payer key WITHOUT the 0x prefix.
 * viem's privateKeyToAccount refuses bare hex, and every reader used to
 * swallow that throw and report the deployment as "not configured" — even
 * though the secret was present and funded. The normalizer must accept both
 * spellings and every consumer must derive the same address for them.
 */
const ORIGINAL_MONAD_KEY = process.env.MONAD_EVM_PRIVATE_KEY;
const ORIGINAL_TELEGRAPH_KEY = process.env.TELEGRAPH_EVM_PRIVATE_KEY;

const rawKey = generatePrivateKey();
const expectedAccount = privateKeyToAccount(rawKey);
const bareHex = rawKey.replace(/^0x/i, "");
const paddedBareHex = `  ${bareHex}\n`;

function resetEnv(monad?: string, telegraph?: string) {
  if (monad === undefined) delete process.env.MONAD_EVM_PRIVATE_KEY;
  else process.env.MONAD_EVM_PRIVATE_KEY = monad;
  if (telegraph === undefined) delete process.env.TELEGRAPH_EVM_PRIVATE_KEY;
  else process.env.TELEGRAPH_EVM_PRIVATE_KEY = telegraph;
}

beforeEach(() => resetEnv());
afterEach(() => {
  resetEnv(ORIGINAL_MONAD_KEY, ORIGINAL_TELEGRAPH_KEY);
});

describe("normalizedEvmPrivateKey", () => {
  it("accepts a 0x-prefixed key unchanged", () => {
    expect(normalizedEvmPrivateKey(rawKey)).toBe(rawKey);
  });

  it("adds the 0x prefix to bare hex and trims surrounding whitespace", () => {
    expect(normalizedEvmPrivateKey(bareHex)).toBe(rawKey);
    expect(normalizedEvmPrivateKey(paddedBareHex)).toBe(rawKey);
  });

  it("rejects empty, short, and non-hex values as null (honest 'not usable')", () => {
    expect(normalizedEvmPrivateKey(undefined)).toBeNull();
    expect(normalizedEvmPrivateKey("")).toBeNull();
    expect(normalizedEvmPrivateKey("   ")).toBeNull();
    expect(normalizedEvmPrivateKey(`${bareHex.slice(0, 62)}`)).toBeNull();
    expect(normalizedEvmPrivateKey(`zz${bareHex.slice(2)}`)).toBeNull();
  });
});

describe("monad rail key readers", () => {
  it("derives the same payer address from the prefixed and bare spellings", () => {
    resetEnv(rawKey, undefined);
    expect(monadPayerPrivateKey()).toBe(rawKey);
    expect(monadPayerAddress()).toBe(expectedAccount.address);
    resetEnv(bareHex, undefined);
    expect(monadPayerPrivateKey()).toBe(rawKey);
    expect(monadPayerAddress()).toBe(expectedAccount.address);
  });

  it("falls back to the telegraph key name and normalizes it too", () => {
    resetEnv(undefined, bareHex);
    expect(monadPayerPrivateKey()).toBe(rawKey);
    expect(monadPayerAddress()).toBe(expectedAccount.address);
  });

  it("reports not-configured for a malformed key instead of throwing", () => {
    resetEnv("not-a-key", undefined);
    expect(monadPayerPrivateKey()).toBeNull();
    expect(monadPayerAddress()).toBeNull();
  });
});

describe("telegraph and terminal payer readers", () => {
  it("telegraphPayerAddress accepts the bare-hex spelling", () => {
    resetEnv(undefined, bareHex);
    expect(telegraphPayerAddress()).toBe(expectedAccount.address);
  });

  it("telegraphPayerAddress reports null for malformed keys", () => {
    resetEnv(undefined, "0x1234");
    expect(telegraphPayerAddress()).toBeNull();
  });

  it("payerAddress (terminal ask) accepts the bare-hex spelling", () => {
    resetEnv(undefined, bareHex);
    expect(payerAddress()).toBe(expectedAccount.address);
  });

  it("payerAddress (terminal ask) reports null when unconfigured", () => {
    resetEnv(undefined, undefined);
    expect(payerAddress()).toBeNull();
  });
});
