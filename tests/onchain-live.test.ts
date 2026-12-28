/**
 * LIVE keyless verification for the on-chain-state miner (no spend, no key).
 *
 * Opt-in only: runs when ONCHAIN_LIVE_TEST=1 (`npm test` never runs it).
 * It exercises the REAL serve() against REAL keyless publicnode/flashbots
 * RPCs — ENS resolution on mainnet, a historical eth_getBalance block read,
 * live USDC total supply, and a transaction lookup whose hash is fetched
 * live from the chain itself (no remembered fixture). Deep-history state on
 * archive-gated chains must come back as the honest archive refusal.
 */

import { describe, expect, it } from "vitest";

import { __onchainInternalsForTests as f } from "@/app/api/miner/onchain/route";

const gated = process.env.ONCHAIN_LIVE_TEST === "1";

const HOLDER = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045"; // vitalik.eth
// Historical balance of vitalik.eth at block 20,000,000 — read live from the
// archive-capable flashbots endpoint; the raw wei is pinned and the test
// derives the gwei figure from it (self-verifying unit math).
const HIST_BLOCK = 20_000_000;
const HIST_WEI_HEX = "0x1adaf9da673446ab89";

const emptyParams = { intent: "", address: "", block: "", chain: "", metric: "", token: "", tx_hash: "", query: "" };

async function rpc(url: string, method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return ((await res.json()) as { result?: unknown }).result;
}

describe.skipIf(!gated)("on-chain-state LIVE (keyless publicnode/flashbots)", () => {
  it("resolves vitalik.eth through the mainnet registry and reads its live balance", async () => {
    const out = await f.serve({ ...emptyParams, address: "vitalik.eth", chain: "ethereum" });
    expect(out.verdict).toBe("ok");
    expect(out.ens_resolved_address).toBe(HOLDER);
    expect(out.balance).not.toBeNull();
    expect(out.balance_gwei!).toBeGreaterThan(0);
    expect(out.verified).toBe(true);
  }, 30_000);

  it("reads a historical balance AT the named block — archive answer or honest refusal, never a guess", async () => {
    const out = await f.serve({ ...emptyParams, intent: "ONCHAIN_METRIC_VERIFY_GENERAL", address: HOLDER, block: String(HIST_BLOCK), chain: "ethereum" });
    if (out.verdict === "ok") {
      expect(out.block_tag).toBe(`0x${HIST_BLOCK.toString(16)}`);
      // The archive-capable endpoint answered: the value must match the
      // pinned block state exactly (block state is immutable).
      expect(out.balance_gwei).toBe(Number(BigInt(HIST_WEI_HEX)) / 1e9);
      expect(out.tx_count).not.toBeNull();
      expect(out.verified).toBe(true);
    } else {
      // Every keyless endpoint refused the deep-history read: the refusal
      // must name the archive cause, and the scored field stays null.
      expect(out.verdict).toBe("upstream_error");
      expect(out.balance_gwei).toBeNull();
      expect(out.verified).toBe(false);
      expect(out.reason).toMatch(/archive/i);
    }
  }, 30_000);

  it("refuses deep-history state on archive-gated chains honestly", async () => {
    const out = await f.serve({ ...emptyParams, intent: "ONCHAIN_METRIC_VERIFY_GENERAL", address: HOLDER, block: "1000", chain: "polygon" });
    expect(out.verdict).toBe("upstream_error");
    expect(out.balance_gwei).toBeNull();
    expect(out.reason).toMatch(/archive/i);
  }, 30_000);

  it("reads the live USDC total supply in whole tokens", async () => {
    const out = await f.serve({ ...emptyParams, intent: "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL", token: "USDC", chain: "ethereum" });
    expect(out.verdict).toBe("ok");
    expect(out.token_symbol).toBe("USDC");
    expect(out.token_decimals).toBe(6);
    expect(out.total_supply).toBeGreaterThan(1_000_000);
    expect(out.verified).toBe(true);
  }, 30_000);

  it("looks up a transaction fetched live from the latest block", async () => {
    const block = (await rpc("https://ethereum-rpc.publicnode.com", "eth_getBlockByNumber", ["latest", true])) as { transactions: { hash: string }[] } | null;
    const hash = block?.transactions?.[0]?.hash;
    expect(hash, "latest block carried no transactions to probe with").toBeTruthy();
    const out = await f.serve({ ...emptyParams, intent: "ONCHAIN_TX_LOOKUP_GENERAL", tx_hash: hash as string, chain: "ethereum" });
    expect(out.status).toBe("confirmed");
    expect(out.block_number).not.toBeNull();
    expect(out.from).toBeTruthy();
    expect(out.verified).toBe(true);
  }, 30_000);

  it("answers the honest negative for a well-formed hash that does not exist", async () => {
    const out = await f.serve({ ...emptyParams, intent: "ONCHAIN_TX_LOOKUP_GENERAL", tx_hash: "0x" + "cd".repeat(32), chain: "ethereum" });
    expect(out.status).toBe("not_found");
    expect(out.block_number).toBeNull();
    expect(out.verified).toBe(false);
  }, 30_000);
});
