import { beforeEach, describe, expect, it } from "vitest";

import { privateKeyToAccount } from "viem/accounts";

import { resetPersistenceForTests } from "@/lib/storage";
import { completeLink, createLinkCode, resetTelegramLinksForTests } from "@/lib/telegram/linking";
import { notifyBuyerJobStatus, resetBuyerNotifyForTests } from "@/lib/telegram/buyer-notify";

const WALLET_KEY = "0x3333333333333333333333333333333333333333333333333333333333333333";
const wallet = privateKeyToAccount(WALLET_KEY);

/** Link a wallet to telegram user 42 (the precondition notifications need). */
async function linkWallet(address: string): Promise<void> {
  const code = await createLinkCode({ id: 42 });
  const message = [
    "NIGHTSHIFT Telegram link",
    `Code: ${code.code}`,
    "Telegram: 42",
    `Time: ${new Date().toISOString()}`,
    "Purpose: prove wallet ownership",
    "",
    "This signature links your wallet to your Telegram account. It is NOT a transaction and moves no funds.",
  ].join("\n");
  const account = privateKeyToAccount(WALLET_KEY);
  // The signature must recover the LINKED address — link the presenting wallet.
  const signature = await account.signMessage({ message });
  const outcome = await completeLink({ code: code.code, address, message, signature });
  if (!outcome.ok) throw new Error(outcome.reason);
}

describe("telegram buyer notifications", () => {
  beforeEach(async () => {
    process.env.TELEGRAM_BOT_TOKEN = "123456:test";
    delete process.env.TELEGRAPH_EVM_PRIVATE_KEY;
    await resetPersistenceForTests();
    await resetTelegramLinksForTests();
    await resetBuyerNotifyForTests();
  });

  it("sends once per status transition, with the desk deep link", async () => {
    await linkWallet(wallet.address.toLowerCase());
    const sent: string[] = [];
    const send = async (_chat: string | number, text: string) => {
      sent.push(text);
    };
    await notifyBuyerJobStatus(
      { clientAddress: wallet.address, jobKey: "8453:33z12b", jobId: "33z12b", status: "funded", detail: "escrow funded" },
      send,
    );
    await notifyBuyerJobStatus(
      { clientAddress: wallet.address, jobKey: "8453:33z12b", jobId: "33z12b", status: "funded", detail: "escrow funded again" },
      send,
    );
    await notifyBuyerJobStatus(
      { clientAddress: wallet.address, jobKey: "8453:33z12b", jobId: "33z12b", status: "executing", detail: "the engine is running" },
      send,
    );
    expect(sent.length).toBe(2);
    expect(sent[0]).toContain("33z12b");
    expect(sent[0]).toContain("funding confirmed on-chain");
    expect(sent[1]).toContain("executing");
  });

  it("stays silent for unlinked wallets and non-notifying statuses", async () => {
    const sent: string[] = [];
    const send = async (_chat: string | number, text: string) => {
      sent.push(text);
    };
    await notifyBuyerJobStatus(
      { clientAddress: wallet.address, jobKey: "8453:a", jobId: "a", status: "funded", detail: "escrow funded" },
      send,
    );
    expect(sent.length).toBe(0); // unlinked wallet: nothing to reach

    await linkWallet(wallet.address.toLowerCase());
    await notifyBuyerJobStatus(
      { clientAddress: wallet.address, jobKey: "8453:b", jobId: "b", status: "validated", detail: "parsed" },
      send,
    );
    expect(sent.length).toBe(0); // validated is not a wake-the-phone moment
  });

  it("does not send when the bot is not configured", async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    await linkWallet(wallet.address.toLowerCase());
    const sent: string[] = [];
    await notifyBuyerJobStatus(
      { clientAddress: wallet.address, jobKey: "8453:c", jobId: "c", status: "delivered", detail: "submitted" },
      async (_chat, text) => {
        sent.push(text);
      },
    );
    expect(sent.length).toBe(0);
  });
});
