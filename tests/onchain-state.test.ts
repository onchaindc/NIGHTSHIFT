/**
 * On-chain-state miner — hermetic tests (no network; the RPC layer is
 * injected). Pinned here: historical reads ride the question's block tag
 * (never HEAD), the scored fields carry exact unit math (wei→gwei→whole
 * units), unknown symbols/addresses/chains are honest negatives, and the
 * ONCHAIN_METRIC_VERIFY enum excludes chains outside ethereum/polygon/
 * arbitrum.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { __onchainInternalsForTests as f } from "@/app/api/miner/onchain/route";
import { __resetMinerxCacheForTests } from "@/lib/minerx";

const encString = (s: string): string =>
  "0x" +
  "0".repeat(64) +
  Buffer.byteLength(s).toString(16).padStart(64, "0") +
  Buffer.from(s, "utf8").toString("hex");

const encAddr = (addr: string): string => "0x" + "0".repeat(24) + addr.toLowerCase().slice(2);

const RESOLVER = "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e".toLowerCase();
const HOLDER = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045"; // vitalik.eth
const USDC_ETH = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48".toLowerCase();
const HASH = "0x" + "ab".repeat(32);

const emptyParams = {
  intent: "",
  address: "",
  block: "",
  chain: "",
  metric: "",
  token: "",
  tx_hash: "",
  query: "",
};

afterEach(() => {
  __resetMinerxCacheForTests();
  vi.restoreAllMocks();
});

describe("ONCHAIN_METRIC_VERIFY_GENERAL", () => {
  it("reads balance AT the named block and mirrors wei→gwei→whole units", async () => {
    const call = vi.fn(async (_url: string, method: string) => {
      if (method === "eth_getBalance") return "0x56bc75e2d63100000"; // 100 ETH
      if (method === "eth_getTransactionCount") return "0x2a"; // 42
      throw new Error(`unexpected ${method}`);
    });
    const out = await f.serve({ ...emptyParams, intent: "ONCHAIN_METRIC_VERIFY_GENERAL", address: HOLDER, block: "20000000", chain: "ethereum", query: "" }, call);
    expect(out.verdict).toBe("ok");
    expect(out.verified).toBe(true);
    expect(out.balance).toBe(100);
    expect(out.balance_gwei).toBe(100_000_000_000);
    expect(out.tx_count).toBe(42);
    expect(out.block_tag).toBe("0x1312d00");
    const balanceCall = call.mock.calls.find((c) => c[1] === "eth_getBalance");
    expect((balanceCall as unknown as [string, string, string[]])[2][1]).toBe("0x1312d00");
    expect(out.intent_served).toBe("ONCHAIN_METRIC_VERIFY_GENERAL");
  });

  it("refuses chains outside the intent's enum (base) with zero RPC calls", async () => {
    const call = vi.fn(async () => {
      throw new Error("no RPC should be attempted");
    });
    const out = await f.serve({ ...emptyParams, intent: "onchain_metric_verify_general", address: HOLDER, block: "1", chain: "base" }, call);
    expect(out.verdict).toBe("chain_not_supported");
    expect(out.verified).toBe(false);
    expect(out.balance_gwei).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });
});

describe("TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL", () => {
  it("decodes totalSupply()/decimals() from the contract and reads the live symbol", async () => {
    const call = vi.fn(async (_url: string, _method: string, params: unknown[]) => {
      const data = (params[0] as { to: string; data: string }).data;
      if (data.startsWith("0x18160ddd")) return "0x049c3cc2c7fdfa3f"; // raw supply units
      if (data.startsWith("0x313ce567")) return "0x6"; // 6 decimals
      if (data.startsWith("0x95d89b41")) return encString("USDC");
      throw new Error("unexpected eth_call selector");
    });
    const out = await f.serve({ ...emptyParams, intent: "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL", token: "USDC", chain: "ethereum" }, call);
    expect(out.verdict).toBe("ok");
    expect(out.token_symbol).toBe("USDC");
    expect(out.token_decimals).toBe(6);
    // raw 0x049c3cc2c7fdfa3f = 333,349,934,895,999,87? verify arithmetic instead of trusting a comment:
    expect(out.total_supply).toBe(Number(BigInt("0x049c3cc2c7fdfa3f")) / 1e6);
    expect(out.verified).toBe(true);
    const supplyCall = call.mock.calls.find((c) => (c[2] as unknown as { data: string }[])[0].data.startsWith("0x18160ddd"));
    expect(((supplyCall as unknown as [string, string, { to: string; data: string }[]])[2][0] as { to: string }).to.toLowerCase()).toBe(USDC_ETH);
  });

  it("answers token_not_identified for an unverified symbol — no guessed contract", async () => {
    const call = vi.fn(async () => {
      throw new Error("no RPC should be attempted");
    });
    const out = await f.serve({ ...emptyParams, intent: "token_total_supply_verify_general", token: "foobartoken", chain: "ethereum" }, call);
    expect(out.verdict).toBe("token_not_identified");
    expect(out.total_supply).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });
});

describe("ONCHAIN_TX_LOOKUP_GENERAL", () => {
  it("maps hash + receipt to confirmed with scored block_number and value", async () => {
    const call = vi.fn(async (_url: string, method: string) => {
      if (method === "eth_getTransactionByHash") return { from: HOLDER, to: USDC_ETH, blockNumber: "0x1234", value: "0xde0b6b3a7640000" };
      if (method === "eth_getTransactionReceipt") return { status: "0x1" };
      throw new Error(`unexpected ${method}`);
    });
    const out = await f.serve({ ...emptyParams, intent: "ONCHAIN_TX_LOOKUP_GENERAL", tx_hash: HASH, chain: "ethereum" }, call);
    expect(out.status).toBe("confirmed");
    expect(out.block_number).toBe(0x1234);
    expect(out.value_eth).toBe(1);
    expect(out.verified).toBe(true);
    expect(out.from).toBe(HOLDER);
  });

  it("answers the honest negative not_found with a null scored block", async () => {
    const call = vi.fn(async (_url: string, method: string) => {
      if (method === "eth_getTransactionByHash") return null;
      throw new Error(`unexpected ${method}`);
    });
    const out = await f.serve({ ...emptyParams, intent: "onchain_tx_lookup_general", tx_hash: HASH, chain: "polygon" }, call);
    expect(out.status).toBe("not_found");
    expect(out.block_number).toBeNull();
    expect(out.verified).toBe(false);
    expect(out.verdict).toBe("ok");
  });
});

describe("ONCHAIN_TX_LOOKUP_GENERAL", () => {
  it("dispatches on a structured tx_hash with no intent param (||, not ??, in the dispatch)", async () => {
    const HASH = "0x" + "ab".repeat(32);
    const call = vi.fn(async (_url: string, method: string) => {
      if (method === "eth_getTransactionByHash") return { from: HOLDER, to: "0x" + "cd".repeat(20), blockNumber: "0x10d4f", value: "0xde0b6b3a7640000" };
      if (method === "eth_getTransactionReceipt") return { status: "0x1" };
      throw new Error(`unexpected ${method}`);
    });
    const out = await f.serve({ ...emptyParams, chain: "ethereum", tx_hash: HASH }, call);
    expect(out.intent_served).toBe("ONCHAIN_TX_LOOKUP_GENERAL");
    expect(out.status).toBe("confirmed");
    expect(out.verified).toBe(true);
    expect(out.block_number).toBe(68943);
  });
});

describe("WALLET_BALANCE_CHECK_GENERAL", () => {
  it("resolves ENS through the mainnet registry, then reads the native balance", async () => {
    const call = vi.fn(async (_url: string, method: string, params: unknown[]) => {
      if (method === "eth_call") {
        const { data } = params[0] as { to: string; data: string };
        if (data.startsWith("0x0178b8bf")) return encAddr("0x231b0Ee14048e9dCcD1d247744d114a4EBEC9d20".toLowerCase()); // resolver(bytes32) on the registry
        if (data.startsWith("0x3b3b57de")) return encAddr(HOLDER); // addr(bytes32) on the resolver
        throw new Error(`unexpected eth_call selector ${data.slice(0, 10)}`);
      }
      if (method === "eth_getBalance") return "0xde0b6b3a7640000"; // 1 ETH
      throw new Error(`unexpected ${method}`);
    });
    const out = await f.serve({ ...emptyParams, address: "vitalik.eth", chain: "ethereum" }, call);
    expect(out.intent_served).toBe("WALLET_BALANCE_CHECK_GENERAL");
    expect(out.ens_name).toBe("vitalik.eth");
    expect(out.ens_resolved_address).toBe(HOLDER);
    expect(out.balance).toBe(1);
    expect(out.balance_gwei).toBe(1_000_000_000);
    expect(out.verified).toBe(true);
  });

  it("reads an ERC-20 balance with contract-reported symbol and decimals", async () => {
    const call = vi.fn(async (_url: string, method: string, params: unknown[]) => {
      if (method === "eth_call") {
        const { data } = params[0] as { to: string; data: string };
        if (data.startsWith("0x70a08231")) return "0x" + BigInt(25_000_000).toString(16); // 25 USDC
        if (data.startsWith("0x313ce567")) return "0x6";
        if (data.startsWith("0x95d89b41")) return encString("USDC");
        throw new Error("unexpected eth_call selector");
      }
      throw new Error(`unexpected ${method}`);
    });
    const out = await f.serve({ ...emptyParams, address: HOLDER, chain: "base", token: "USDC" }, call);
    expect(out.balance).toBe(25);
    expect(out.token_symbol).toBe("USDC");
    expect(out.token_decimals).toBe(6);
    expect(out.verified).toBe(true);
  });

  it("refuses a bare 0x address with no chain — no default chain is guessed", async () => {
    const call = vi.fn(async () => {
      throw new Error("no RPC should be attempted");
    });
    const out = await f.serve({ ...emptyParams, address: HOLDER }, call);
    expect(out.verdict).toBe("chain_not_identified");
    expect(out.balance).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });
});
