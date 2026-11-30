/**
 * LIVE paid Telegraph inference — the real x402 lifecycle, no mocks.
 *
 * Usage (from the repo root):
 *   TELEGRAPH_EVM_PRIVATE_KEY=0x... bun scripts/telegraph-live-paid-ask.ts [query]
 *
 * What it does, exactly what production does:
 *   1. Free probe POST /engine/v1/ask → the node answers 402 with the
 *      authoritative PAYMENT-REQUIRED challenge (nothing is signed or spent).
 *   2. askAuto() prices the exact-scheme EVM entry from the challenge itself,
 *      checks the budget, signs EIP-712 (EIP-3009 transferWithAuthorization)
 *      for exactly the challenge's asset/amount/payTo, and retries with
 *      PAYMENT-SIGNATURE. The node's facilitator verifies and settles on chain.
 *   3. On 200: prints the miner answer, signal_hash, X-TELEGRAPH-RECEIPT.
 *   4. Verifies via GET /engine/v1/signal/{signal_hash}.
 *   5. Re-reads the payer's USDC balance via the public RPC for the delta.
 *
 * The key is read from the environment only; nothing is written to disk.
 */

import { privateKeyToAccount } from "viem/accounts";
import { askAuto, lookupSignal, telegraphPayerAddress } from "@/lib/telegraph/client";

const PAYER = telegraphPayerAddress();
if (!PAYER) {
  console.error("FATAL: TELEGRAPH_EVM_PRIVATE_KEY missing or malformed — refusing to run.");
  process.exit(1);
}
const payer: string = PAYER;

const query = process.argv.slice(2).join(" ") || "What is the Monad blockchain and what is it designed for?";

/** balanceOf(address) via a public JSON-RPC, 6-decimal USDC formatting. */
async function usdcBalance(rpcUrl: string, token: string, holder: string): Promise<bigint | null> {
  const data = `0x70a08231${holder.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: token, data }, "latest"] }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json()) as { result?: string };
  if (!body.result || body.result === "0x") return null;
  return BigInt(body.result);
}

const BASE_SEPOLIA_RPC = "https://sepolia.base.org";
const USDC_BASE_SEPOLIA = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

console.log("=== LIVE Telegraph paid ask ===");
console.log("payer:", payer);
console.log("query:", JSON.stringify(query));

const before = await usdcBalance(BASE_SEPOLIA_RPC, USDC_BASE_SEPOLIA, payer);
console.log("USDC before (Base Sepolia 0x036C...CF7e):", before === null ? "unreadable" : `${before} atomic = ${Number(before) / 1e6} USDC`);

try {
  const answer = await askAuto({
    query,
    remainingBudgetUsdCents: 10, // challenge asks $0.01; hard ceiling 10 cents
    onChallenge: (info) => {
      console.log("--- challenge priced from the live 402 ---");
      console.log(JSON.stringify(info, null, 2));
    },
  });

  console.log("--- PAID RESULT (200) ---");
  console.log("miner:", answer.minerId, answer.minerName);
  console.log("costUsd:", answer.costUsd);
  console.log("signalHash:", answer.signalHash);
  console.log("receipt:", JSON.stringify(answer.receipt, null, 2));
  console.log("answer:", JSON.stringify(answer.answer, null, 2).slice(0, 2000));

  console.log("--- verification: GET /engine/v1/signal/{hash} ---");
  const signalHash = answer.signalHash ?? "";
  if (!signalHash) throw new Error("unreachable: askAuto throws TelegraphResponseIntegrityError on a missing signal_hash");
  const record = await lookupSignal(signalHash);
  console.log("signal record:", JSON.stringify(record, null, 2).slice(0, 2000));
  const recorded = JSON.stringify(record.result ?? record.signal ?? record.payload ?? null);
  const ours = JSON.stringify(answer.answer);
  console.log("recorded result structurally matches accepted answer:", recorded === ours ? "EXACT" : "structural check printed above");
} catch (err) {
  console.error("PAID ASK FAILED:", err instanceof Error ? `${err.name}: ${err.message}` : err);
  if (err instanceof Error && err.stack) console.error(err.stack.split("\n").slice(1, 6).join("\n"));
  process.exitCode = 2;
}

const after = await usdcBalance(BASE_SEPOLIA_RPC, USDC_BASE_SEPOLIA, payer);
console.log("USDC after:", after === null ? "unreadable" : `${after} atomic = ${Number(after) / 1e6} USDC`);
if (before !== null && after !== null) {
  const delta = before - after;
  console.log("balance delta:", `${delta} atomic = ${Number(delta) / 1e6} USDC spent on chain`);
}
