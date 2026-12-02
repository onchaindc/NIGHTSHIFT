/**
 * The shared escrow funding sequence, extracted from the Terminal so every
 * paid flow (Terminal, Counterparty Intel, the Minds that follow) runs the
 * identical approve → deposit → re-check path with no drift.
 *
 * The chain holds deposits, but only the node joins them with what was
 * already billed, so the node's ledger `available` — not an on-chain view —
 * decides whether the next ask can be paid. The ledger check stays with the
 * caller; this module does the two wallet transactions and waits them out.
 */
import { encodeFunctionData } from "viem";

import { fetchEscrowAccount } from "@/lib/telegraph/ledger";

export const ESCROW_RPC = "https://ethereum-sepolia-rpc.publicnode.com";
export const ESCROW_DEPOSIT_UUSDC = 100_000n; // 0.10 test USDC: ten $0.01 asks
export const ESCROW_DEPOSIT_ABI = [
  { type: "function", name: "depositUSDC", stateMutability: "nonpayable", inputs: [{ name: "amount", type: "uint256" }], outputs: [] },
] as const;
export const ERC20_APPROVE_ABI = [
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
] as const;

/**
 * Spendable escrow, from the node's own ledger. The chain holds deposits, but
 * only the node joins them with what was already billed, so `available` — not
 * a raw on-chain view — decides whether the next ask can be paid.
 */
export async function escrowAvailable(nodeUrl: string, address: string): Promise<bigint | null> {
  const account = await fetchEscrowAccount(nodeUrl, address);
  return account?.available ?? null;
}

/** Wait for a Sepolia receipt; reverts throw, stalls say so honestly. */
export async function waitForTransaction(hash: string): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    try {
      const res = await fetch(ESCROW_RPC, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [hash] }),
      });
      const body = (await res.json()) as { result?: { status?: string } | null };
      if (body.result?.status === "0x1") return;
      if (body.result?.status === "0x0") throw new Error("The escrow transaction reverted.");
    } catch (err) {
      if (err instanceof Error && /reverted/i.test(err.message)) throw err;
    }
  }
  throw new Error("The escrow transaction is still pending. Wait a moment, then try paying again.");
}

export interface EscrowFundArgs {
  /** The escrow contract from the live offer. */
  payTo: string;
  /** The test USDC token from the live offer. */
  asset: string;
  chainId: number;
  amountUusdc: bigint;
  address: string;
  sendTransaction: (
    args: { to: `0x${string}`; data: `0x${string}`; chainId: number },
    opts: { address: string },
  ) => Promise<{ hash: string }>;
}

/**
 * Approve the escrow contract for the test USDC, then depositUSDC — the
 * exact sequence the Terminal ran by hand. Two wallet confirmations; the
 * caller re-reads the node's ledger afterwards and speaks for itself.
 */
export async function approveAndDepositEscrow(args: EscrowFundArgs): Promise<void> {
  const approveData = encodeFunctionData({
    abi: ERC20_APPROVE_ABI,
    functionName: "approve",
    args: [args.payTo as `0x${string}`, args.amountUusdc],
  });
  const approved = await args.sendTransaction(
    { to: args.asset as `0x${string}`, data: approveData, chainId: args.chainId },
    { address: args.address },
  );
  await waitForTransaction(approved.hash);

  const depositData = encodeFunctionData({
    abi: ESCROW_DEPOSIT_ABI,
    functionName: "depositUSDC",
    args: [args.amountUusdc],
  });
  const deposited = await args.sendTransaction(
    { to: args.payTo as `0x${string}`, data: depositData, chainId: args.chainId },
    { address: args.address },
  );
  await waitForTransaction(deposited.hash);
}
