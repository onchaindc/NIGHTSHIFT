import { beforeEach, describe, expect, it } from "vitest";

import { privateKeyToAccount } from "viem/accounts";

import { persistence, resetPersistenceForTests } from "@/lib/storage";
import {
  buildTelegramLinkMessage,
  completeLink,
  createLinkCode,
  linkFor,
  listLinks,
  resetTelegramLinksForTests,
  telegramLinkMessageValid,
  telegramUserIdForAddress,
  unlink,
} from "@/lib/telegram/linking";

const WALLET_KEY = "0x1111111111111111111111111111111111111111111111111111111111111111";
const PROVIDER_KEY = "0x2222222222222222222222222222222222222222222222222222222222222222";
const wallet = privateKeyToAccount(WALLET_KEY);
const providerWallet = privateKeyToAccount(PROVIDER_KEY);

/** Sign the canonical link message with the given key, at a fresh timestamp. */
async function signedLink(input: { code: string; telegramUserId: number; key?: string; atIso?: string }) {
  const atIso = input.atIso ?? new Date().toISOString();
  const message = buildTelegramLinkMessage({ code: input.code, telegramUserId: input.telegramUserId, atIso });
  const account = privateKeyToAccount((input.key ?? WALLET_KEY) as `0x${string}`);
  const signature = await account.signMessage({ message });
  return { message, signature, address: account.address };
}

describe("telegram linking", () => {
  beforeEach(async () => {
    delete process.env.TELEGRAPH_EVM_PRIVATE_KEY;
    delete process.env.TELEGRAM_BUILDER_IDS;
    await resetTelegramLinksForTests();
  });

  it("completes the full handshake: code → signature → link", async () => {
    const code = await createLinkCode({ id: 42, username: "ada" });
    const { message, signature, address } = await signedLink({ code: code.code, telegramUserId: 42 });
    const outcome = await completeLink({ code: code.code, address, message, signature });
    expect(outcome.ok).toBe(true);
    expect(outcome.link?.address).toBe(address.toLowerCase());
    expect(outcome.link?.role).toBe("user");

    const stored = await linkFor(42);
    expect(stored?.address).toBe(address.toLowerCase());
    expect(await telegramUserIdForAddress(address)).toBe(42);
    expect((await listLinks()).length).toBe(1);
  });

  it("refuses a code bound to a different Telegram identity", async () => {
    const code = await createLinkCode({ id: 42 });
    const { message, signature, address } = await signedLink({ code: code.code, telegramUserId: 999 });
    const outcome = await completeLink({ code: code.code, address, message, signature });
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toMatch(/different Telegram account/);
    expect(await linkFor(999)).toBeNull();
  });

  it("refuses an unknown or expired code", async () => {
    const { message, signature, address } = await signedLink({ code: "ZZZZZZ", telegramUserId: 42 });
    const outcome = await completeLink({ code: "ZZZZZZ", address, message, signature });
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toMatch(/unknown or expired/);
  });

  it("refuses a stale signed message", async () => {
    const code = await createLinkCode({ id: 42 });
    const old = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    const shape = telegramLinkMessageValid(
      buildTelegramLinkMessage({ code: code.code, telegramUserId: 42, atIso: old }),
    );
    expect(shape.ok).toBe(false);
    const { message, signature, address } = await signedLink({ code: code.code, telegramUserId: 42, atIso: old });
    const outcome = await completeLink({ code: code.code, address, message, signature });
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toMatch(/expired/);
  });

  it("refuses when the signature recovers a different address", async () => {
    const code = await createLinkCode({ id: 42 });
    // Signed by the PROVIDER key, presented as the WALLET address: the
    // signature recovers the signer, not the presented address.
    const { message, signature } = await signedLink({ code: code.code, telegramUserId: 42, key: PROVIDER_KEY });
    const outcome = await completeLink({ code: code.code, address: wallet.address, message, signature });
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toMatch(/different address/);
  });

  it("assigns the operator role to the payer wallet", async () => {
    process.env.TELEGRAPH_EVM_PRIVATE_KEY = PROVIDER_KEY;
    const code = await createLinkCode({ id: 7 });
    const { message, signature, address } = await signedLink({ code: code.code, telegramUserId: 7, key: PROVIDER_KEY });
    const outcome = await completeLink({ code: code.code, address, message, signature });
    expect(outcome.ok).toBe(true);
    expect(outcome.link?.role).toBe("operator");
    expect(address.toLowerCase()).toBe(providerWallet.address.toLowerCase());
  });

  it("assigns the builder role from the allowlist", async () => {
    process.env.TELEGRAM_BUILDER_IDS = " 42 , 77 ";
    const code = await createLinkCode({ id: 42 });
    const { message, signature, address } = await signedLink({ code: code.code, telegramUserId: 42 });
    const outcome = await completeLink({ code: code.code, address, message, signature });
    expect(outcome.ok).toBe(true);
    expect(outcome.link?.role).toBe("builder");
  });

  it("unlinks and updates the reverse index", async () => {
    const code = await createLinkCode({ id: 42 });
    const { message, signature, address } = await signedLink({ code: code.code, telegramUserId: 42 });
    await completeLink({ code: code.code, address, message, signature });
    expect(await telegramUserIdForAddress(address)).toBe(42);
    expect(await unlink(42)).toBe(true);
    expect(await linkFor(42)).toBeNull();
    expect(await telegramUserIdForAddress(address)).toBeNull();
    expect(await unlink(42)).toBe(false);
  });

  it("keeps the link durable across the persistence backend contract", async () => {
    const code = await createLinkCode({ id: 42 });
    const { message, signature, address } = await signedLink({ code: code.code, telegramUserId: 42 });
    await completeLink({ code: code.code, address, message, signature });
    // Re-read through a fresh persistence handle (same backend, same data).
    const raw = await persistence().readNamed<Record<string, { address: string }>>("ns-telegram-links");
    expect(Object.values(raw ?? {})[0]?.address).toBe(address.toLowerCase());
  });

  it("a second code for the same user invalidates the first", async () => {
    const first = await createLinkCode({ id: 42 });
    const second = await createLinkCode({ id: 42 });
    expect(first.code).not.toBe(second.code);
    const { message, signature, address } = await signedLink({ code: first.code, telegramUserId: 42 });
    const outcome = await completeLink({ code: first.code, address, message, signature });
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toMatch(/unknown or expired/);
  });
});
