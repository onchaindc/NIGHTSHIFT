/**
 * LIVE Monad x402 purchase — the #13 proof: one paid call that settles on
 * eip155:10143 through the Monad-hosted facilitator, with the tx hash
 * recorded and independently confirmed.
 *
 * Usage (from the repo root, server running locally):
 *   MONAD_EVM_PRIVATE_KEY=0x... bun scripts/monad-live-buy.ts [url]
 *
 * Default URL is the local payable resource; pass any Monad x402 URL.
 * The key is read from the environment only; nothing is written to disk.
 */

import { monadX402Buy } from "@/lib/monad/client";
import { monadPayerAddress, monadRailConfig, monadX402Network } from "@/lib/monad/network";

const url = process.argv.slice(2).join(" ") || "http://localhost:3210/api/monad/x402/payable";
const rail = monadRailConfig(monadX402Network());
const payer = monadPayerAddress();

if (!payer) {
  console.error("FATAL: MONAD_EVM_PRIVATE_KEY (or TELEGRAPH_EVM_PRIVATE_KEY) missing or malformed.");
  process.exit(1);
}

async function usdcBalance(holder: string): Promise<bigint | null> {
  const data = `0x70a08231${holder.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;
  const res = await fetch(rail.rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: rail.usdcAsset, data }, "latest"] }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json()) as { result?: string };
  if (!body.result || body.result === "0x") return null;
  return BigInt(body.result);
}

console.log("=== LIVE Monad x402 purchase ===");
console.log("resource:", url);
console.log("rail:", rail.chainId === 10143 ? "eip155:10143 (Monad testnet)" : "eip155:143 (Monad mainnet)");
console.log("asset:", rail.usdcAsset);
console.log("buyer:", payer);

const before = await usdcBalance(payer);
console.log("USDC before:", before === null ? "unreadable" : `${before} atomic = ${Number(before) / 1e6} USDC`);

try {
  const result = await monadX402Buy(url, {
    maxUsdCents: 5,
    onChallenge: (info) => {
      console.log("--- challenge priced from the live 402 ---");
      console.log(JSON.stringify(info, null, 2));
    },
  });

  console.log("--- PAID RESULT ---");
  console.log("body:", JSON.stringify(result.body, null, 2));
  console.log("settlement (PAYMENT-RESPONSE):", JSON.stringify(result.settlement, null, 2));
  const txHash = result.settlement?.transaction;
  if (txHash) {
    console.log("settlement tx:", txHash);
    const receipt = await fetch(rail.rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [txHash] }),
      signal: AbortSignal.timeout(15_000),
    })
      .then((r) => r.json() as Promise<{ result: { status?: string; blockNumber?: string } | null }>)
      .catch(() => null);
    if (receipt?.result) {
      console.log(
        "independent receipt check:",
        receipt.result.status === "0x1" ? "SUCCESS" : receipt.result.status === "0x0" ? "FAILED" : receipt.result.status,
        "block:",
        receipt.result.blockNumber ? Number(BigInt(receipt.result.blockNumber)) : null,
      );
    } else {
      console.log("receipt not yet available via RPC (settlement may still be indexing)");
    }
  }
} catch (err) {
  console.error("MONAD BUY FAILED:", err instanceof Error ? err.message : err);
  process.exitCode = 2;
}

const after = await usdcBalance(payer);
console.log("USDC after:", after === null ? "unreadable" : `${after} atomic = ${Number(after) / 1e6} USDC`);
if (before !== null && after !== null) {
  const delta = before - after;
  console.log("balance delta:", `${delta} atomic = ${Number(delta) / 1e6} USDC spent on chain`);
}
