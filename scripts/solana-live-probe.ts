/**
 * Live probe for the Solana intelligence integration — the read-only
 * inspection module (src/lib/assurance/solana.ts) against the real mainnet
 * RPC. Evidence for the Season II Solana call ("intelligence integrations"):
 * the same module the Enterprise Decision Assurance desk uses, verified
 * against the chain it claims to read.
 *
 * Reads the USDC mint (a live, uncontroversial address) via inspectMint and a
 * base58 round-trip. Nothing here signs or broadcasts anything — the module
 * is read-only by design.
 *
 * Run: bun scripts/solana-live-probe.ts
 */

import { inspectMint, isValidSolanaAddress, base58Decode, base58Encode, solanaCluster, solanaRpcUrl } from "../src/lib/assurance/solana";

/** Mainnet USDC mint. */
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

async function main(): Promise<void> {
  console.log("=== Solana intelligence — live read through the production module ===");
  console.log("rpc endpoint :", solanaRpcUrl());
  console.log("cluster      :", solanaCluster());

  // Codec sanity: a decoded address must re-encode to itself.
  const decoded = base58Decode(USDC_MINT);
  const roundTrip = decoded ? base58Encode(decoded) : null;
  console.log("base58 rt    :", roundTrip === USDC_MINT ? "round-trips exactly" : `MISMATCH (${roundTrip})`);
  console.log("address valid:", isValidSolanaAddress(USDC_MINT));

  const mint = await inspectMint(USDC_MINT);
  console.log("mint         :", USDC_MINT);
  console.log("decimals     :", mint.decimals ?? "(n/a)");
  console.log("supply       :", mint.supply ?? "(n/a)");
  console.log("freeze auth  :", mint.freezeAuthority ?? "(none)");
  console.log("raw inspection keys:", Object.keys(mint).join(", "));
}

main().catch((err) => {
  console.error("PROBE FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});
