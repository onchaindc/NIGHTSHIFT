/**
 * Evaluation-contract tests for the hashprice and liquidity miners — hermetic,
 * replaying the node's ACTUAL epoch questions (captured verbatim from the
 * miner-activity log) against the scorer's contract
 * (GET /engine/v1/intents/{intent} on the node: request params, response
 * fields, units).
 *
 * Pinned here: the evaluations pin structured params (block_height / pool /
 * chain) inside the free-text question because the node's request builder maps
 * intent params into the miner's `query` (mapping: llm) — a hashprice answer
 * computed at the tip instead of the pinned height is wrong by ~6x for a
 * 2023-era block (subsidy era!), and a name-matched sibling pool is never the
 * answer to a question that carries the pool address.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { GET as hashpriceGET, extractAskedHeight } from "@/app/api/miner/hashprice/route";
import { GET as liquidityGET } from "@/app/api/miner/liquidity/route";

const state = vi.hoisted(() => ({
  calls: [] as string[],
  tip: 981254,
  startHeightWindows: {} as Record<string, unknown[]>,
  recentBlocks: [] as unknown[],
  prices: { USD: 97000 },
  blockHashes: {} as Record<string, string>,
  v1Blocks: {} as Record<string, unknown>,
  dexSearch: {} as Record<string, unknown>,
  tokenPools: {} as Record<string, unknown[]>,
  geckoDexPools: {} as Record<string, unknown>,
  geckoPools: {} as Record<string, unknown>,
}));

vi.mock("@/lib/minerx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/minerx")>();
  const track = (url: string) => {
    state.calls.push(url);
    return url;
  };
  return {
    ...actual,
    getText: async (url: string) => {
      track(url);
      if (url.includes("/api/blocks/tip/height")) return String(state.tip);
      const m = /\/api\/block-height\/(\d+)/.exec(url);
      if (m) {
        const hash = state.blockHashes[m[1]];
        if (!hash) throw new Error(`HTTP 404`);
        return hash;
      }
      throw new Error(`unexpected getText: ${url}`);
    },
    getJson: async (url: string) => {
      track(url);
      let m = /\/api\/blocks-start-height\/(\d+)/.exec(url);
      if (m) {
        const win = state.startHeightWindows[m[1]];
        if (!win) throw new Error(`HTTP 404`);
        return win;
      }
      m = /\/api\/blocks\/(\d+)/.exec(url);
      if (m) {
        const win = state.startHeightWindows[m[1]];
        if (!win) throw new Error(`HTTP 404`);
        return win;
      }
      if (url.endsWith("/api/blocks")) return state.recentBlocks;
      if (url.includes("/api/v1/prices")) return state.prices;
      m = /\/api\/v1\/block\/([0-9a-f]{64})/.exec(url);
      if (m) {
        const blk = state.v1Blocks[m[1]];
        if (!blk) throw new Error(`HTTP 404`);
        return blk;
      }
      if (url.includes("api.dexscreener.com")) {
        if (url.includes("/tokens/v1/")) {
          const m = /\/tokens\/v1\/([^/]+)\/([^/?]+)/.exec(url)!;
          const body = state.tokenPools[`${m[1]}/${m[2]}`];
          if (!body) throw new Error(`HTTP 404`);
          return body;
        }
        const q = decodeURIComponent((url.split("q=")[1] ?? "").split("&")[0]);
        const body = state.dexSearch[q];
        if (!body) throw new Error(`HTTP 404`);
        return body;
      }
      throw new Error(`unexpected getJson: ${url}`);
    },
    getAllow404: async (url: string) => {
      track(url);
      let m = /\/networks\/([^/]+)\/dexes\/([^/]+)\/pools/.exec(url);
      if (m) {
        const body = state.geckoDexPools[`${m[1]}/${m[2]}`];
        return body ? { status: 200, body } : { status: 404, body: null };
      }
      m = /\/networks\/([^/]+)\/pools\/([^/]+)/.exec(url);
      if (m) {
        const body = state.geckoPools[`${m[1]}/${m[2]}`];
        return body ? { status: 200, body } : { status: 404, body: null };
      }
      return { status: 404, body: null };
    },
  };
});

beforeEach(() => {
  state.calls = [];
  state.tip = 981254;
  state.startHeightWindows = {};
  state.recentBlocks = [];
  state.prices = { USD: 97000 };
  state.blockHashes = {};
  state.v1Blocks = {};
  state.dexSearch = {};
  state.tokenPools = {};
  state.geckoDexPools = {};
  state.geckoPools = {};
});

const jsonOf = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;
const get = (url: string) => new NextRequest(`http://localhost${url}`);

describe("hashprice — the node's epoch questions against the scorer contract", () => {
  it("replays 'How lucrative was hashing at height 807996 (2023-09-16)? Give sats/PH/day and EH/s.' at the PINNED height, 6.25 BTC subsidy era", async () => {
    state.startHeightWindows["807996"] = [
      { height: 807996, difficulty: 51_336_530_000_000, reward: 628_374_155 },
      { height: 807997, difficulty: 51_336_530_000_000, reward: 627_111_222 },
    ];
    const out = await jsonOf(await hashpriceGET(get("/api/miner/hashprice?query=How%20lucrative%20was%20hashing%20at%20height%20807996%20(2023-09-16)%3F%20Give%20sats%2FPH%2Fday%20and%20EH%2Fs.")));
    expect(out.verdict).toBe("ok");
    expect(out.block_height).toBe(807996);
    expect(out.asked_block_height).toBe(807996);
    // implied hashrate = difficulty × 2^32 / 600 — not the current network average
    expect(out.hashrate_eh_s).toBeCloseTo(367.481196, 4);
    expect(out.hashprice_sats_per_ph_day).toBeCloseTo(246232.676313, 3);
    expect(out.hashprice_sats_per_th_day).toBeCloseTo(246.232676, 4);
    expect(out.daily_network_reward_sats).toBe(144 * 628_374_155);
    expect(out.network_difficulty).toBeCloseTo(51_336_530_000_000, 0);
    // no historical BTC price is invented for a past height
    expect(out.btc_price_usd).toBeNull();
    expect(out.hashprice_usd_per_ph_day).toBeNull();
    expect(String(out.reason)).toContain("pinned by the request");
    expect(state.calls.some((c) => c.includes("/api/blocks-start-height/807996"))).toBe(true);
    // the current-window and price feeds were never consulted for a pinned height
    expect(state.calls.some((c) => c.endsWith("/api/blocks"))).toBe(false);
    expect(state.calls.some((c) => c.includes("/api/v1/prices"))).toBe(false);
  });

  it("replays 'At block height 980984, a past block mined on 2026-12-20…' via the deterministic hash→v1-block path when the window misses", async () => {
    // the start-height window exists but does not contain the pinned height
    state.startHeightWindows["980984"] = [{ height: 980999, difficulty: 1.1e14, reward: 313_000_000 }];
    state.blockHashes["980984"] = "00000000000000000001479cba9b2d1e1c24ceace5f9cd6a3b2e7fffffffffff".slice(0, 64);
    state.v1Blocks[state.blockHashes["980984"]] = {
      difficulty: 105_231_470_000_000,
      extras: { reward: 319_876_543 },
    };
    const out = await jsonOf(await hashpriceGET(get("/api/miner/hashprice?query=At%20block%20height%20980984%2C%20a%20past%20block%20mined%20on%202026-12-20%2C%20how%20many%20satoshis%20a%20day%20did%20one%20PH%2Fs%20earn%3F")));
    expect(out.verdict).toBe("ok");
    expect(out.block_height).toBe(980984);
    expect(out.hashrate_eh_s).toBeCloseTo(753.276204, 4);
    expect(out.hashprice_sats_per_ph_day).toBeCloseTo(61149.180038, 3);
    expect(out.avg_block_reward_sats).toBe(319_876_543);
    expect(out.btc_price_usd).toBeNull();
    expect(state.calls.some((c) => c.includes("/api/block-height/980984"))).toBe(true);
    expect(state.calls.some((c) => c.includes("/api/v1/block/"))).toBe(true);
  });

  it("replays 'What is the current Bitcoin mining hashprice in USD per TH per day?' at the tip with implied hashrate and the USD mirror", async () => {
    state.recentBlocks = Array.from({ length: 15 }, (_, i) => ({
      height: state.tip - i,
      difficulty: 110_000_000_000_000,
      reward: i < 5 ? 313_000_000 : i < 10 ? 315_500_000 : 318_000_000,
    }));
    const out = await jsonOf(await hashpriceGET(get("/api/miner/hashprice?query=What%20is%20the%20current%20Bitcoin%20mining%20hashprice%20in%20USD%20per%20TH%20per%20day%3F")));
    expect(out.verdict).toBe("ok");
    expect(out.block_height).toBe(981254);
    expect(out.asked_block_height).toBeNull();
    expect(out.hashrate_eh_s).toBeCloseTo(787.410671, 4);
    expect(out.avg_block_reward_sats).toBe(315_500_000);
    expect(out.hashprice_sats_per_ph_day).toBeCloseTo(57697.973468, 3);
    expect(out.hashprice_sats_per_th_day).toBeCloseTo(57.697973, 4);
    expect(out.btc_price_usd).toBe(97000);
    expect(out.hashprice_usd_per_ph_day).toBeCloseTo(55.967034, 4);
  });

  it("the node's request builder maps block_height into free text — the height parser recovers every epoch phrasing", () => {
    expect(extractAskedHeight("How lucrative was hashing at height 807996 (2023-09-16)? Give sats/PH/day and EH/s.")).toBe(807996);
    expect(extractAskedHeight("At block height 980984, a past block mined on 2026-12-20, how many satoshis a day did one PH/s earn?")).toBe(980984);
    expect(extractAskedHeight("hashprice per PH/s per day")).toBeNull();
    expect(extractAskedHeight("What is the current Bitcoin mining hashprice in USD per TH per day?")).toBeNull();
  });

  it("a pinned height that cannot be read is upstream_error — current values are never substituted", async () => {
    state.startHeightWindows["807996"] = [{ height: 807999, difficulty: 51_336_530_000_000, reward: 628_374_155 }];
    const out = await jsonOf(await hashpriceGET(get("/api/miner/hashprice?query=How%20lucrative%20was%20hashing%20at%20height%20807996%3F")));
    expect(out.verdict).toBe("upstream_error");
    expect(out.hashprice_sats_per_ph_day).toBeNull();
    expect(String(out.reason)).toContain("never substituted");
  });
});

describe("liquidity — the node's epoch questions against the scorer contract", () => {
  it("replays 'What is the USD liquidity of pool 0x88e6A0c2… on Base?' — the address resolves the pool even when the named chain does not host it", async () => {
    const addr = "0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640";
    state.dexSearch[addr] = {
      pairs: [
        {
          pairAddress: addr,
          chainId: "ethereum",
          dexId: "uniswap",
          baseToken: { symbol: "WETH", address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" },
          quoteToken: { symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
          priceUsd: "3123.45",
          liquidity: { usd: 320_145_234 },
          volume: { h24: 550_000_000 },
        },
      ],
    };
    state.geckoPools[`eth/${addr.toLowerCase()}`] = {
      data: { attributes: { reserve_in_usd: "319900000", address: addr.toLowerCase() } },
    };
    const out = await jsonOf(await liquidityGET(get(`/api/miner/liquidity?query=What%20is%20the%20USD%20liquidity%20of%20pool%20${addr}%20on%20Base%3F`)));
    expect(out.verdict).toBe("ok");
    expect(out.liquidity_usd).toBe(320145234);
    expect(out.pool_address).toBe(addr);
    expect(out.chain).toBe("ethereum");
    expect(String(out.reason)).toContain("no pool at this address on base");
    expect(String(out.source)).toContain("corroborated by GeckoTerminal");
  });

  it("replays the LGNS/DAI reserve_in_usd question — the pinned address wins over a name-matched sibling, and GeckoTerminal's figure is the answer", async () => {
    const addr = "0x882df4b0fb50a229c3b4124eb18c759911485bfb";
    state.dexSearch[addr] = {
      pairs: [
        {
          pairAddress: "0xdec0y000000000000000000000000000000000001",
          chainId: "polygon_pos",
          dexId: "quickswap",
          baseToken: { symbol: "LGNS" },
          quoteToken: { symbol: "DAI" },
          liquidity: { usd: 12_000_000 },
        },
        {
          pairAddress: "0x882df4B0fB50a229C3B4124EB18c759911485bFb",
          chainId: "polygon_pos",
          dexId: "quickswap",
          baseToken: { symbol: "LGNS" },
          quoteToken: { symbol: "DAI" },
          liquidity: { usd: 3768892.06 },
        },
      ],
    };
    state.geckoPools[`polygon_pos/${addr.toLowerCase()}`] = {
      data: { attributes: { reserve_in_usd: "3770150" } },
    };
    const out = await jsonOf(await liquidityGET(get(`/api/miner/liquidity?query=Verify%20the%20current%20USD%20liquidity%20depth%20(reserve_in_usd)%20of%20DEX%20pool%20LGNS%20%2F%20DAI%20(0x882df4b0fb50a229c3b4124eb18c759911485bfb)%20on%20polygon.`)));
    expect(out.verdict).toBe("ok");
    // the address-pinned pool, never the deeper name-matched sibling
    expect(out.pool_address).toBe("0x882df4B0fB50a229C3B4124EB18c759911485bFb");
    // the question names reserve_in_usd — GeckoTerminal's figure is the scored value
    expect(out.liquidity_usd).toBe(3770150);
    expect(String(out.source)).toContain("names reserve_in_usd");
  });

  it("replays 'Verify Trader Joe Liquidity Book AVAX/USDC pool on Avalanche.' — the named dex beats a deeper rival venue", async () => {
    state.dexSearch["AVAX/USDC"] = {
      pairs: [
        {
          pairAddress: "0xtraderjoe-deepest",
          chainId: "avalanche",
          dexId: "traderjoe",
          baseToken: { symbol: "AVAX" },
          quoteToken: { symbol: "USDC" },
          liquidity: { usd: 1_213_000 },
        },
        {
          pairAddress: "0xpangolin-huge",
          chainId: "avalanche",
          dexId: "pangolin",
          baseToken: { symbol: "AVAX" },
          quoteToken: { symbol: "USDC" },
          liquidity: { usd: 5_400_000 },
        },
        {
          pairAddress: "0xtraderjoe-small",
          chainId: "avalanche",
          dexId: "traderjoe",
          baseToken: { symbol: "AVAX" },
          quoteToken: { symbol: "USDC" },
          liquidity: { usd: 999_000 },
        },
      ],
    };
    const out = await jsonOf(await liquidityGET(get("/api/miner/liquidity?query=Verify%20Trader%20Joe%20Liquidity%20Book%20AVAX%2FUSDC%20pool%20on%20Avalanche.")));
    expect(out.verdict).toBe("ok");
    expect(out.dex).toBe("traderjoe");
    expect(out.liquidity_usd).toBe(1_213_000);
    expect(out.chain).toBe("avalanche");
  });

  it("replays the LIVE Trader Joe failure — the free-text search only surfaces a Solana memecoin named AVAX, so the wrapped-native fallback finds the real pool", async () => {
    // exactly what api.dexscreener.com returns for q=AVAX/USDC today: the
    // deepest "AVAX" pools are a Solana token of that name — none on avalanche
    state.dexSearch["AVAX/USDC"] = {
      pairs: [
        {
          pairAddress: "0xsolmemecoin",
          chainId: "solana",
          dexId: "raydium",
          baseToken: { symbol: "AVAX" },
          quoteToken: { symbol: "USDC" },
          liquidity: { usd: 234_121_056 },
        },
      ],
    };
    state.tokenPools["avax/0xB31f66AA3C1e785363F0875A1B74E27b85FD12c7"] = [
      {
        pairAddress: "0xtj-lb-pool",
        chainId: "avax",
        dexId: "traderjoe",
        baseToken: { symbol: "WAVAX", address: "0xB31f66AA3C1e785363F0875A1B74E27b85FD12c7" },
        quoteToken: { symbol: "USDC" },
        liquidity: { usd: 2_450_000 },
      },
      {
        pairAddress: "0xpangolin-pool",
        chainId: "avax",
        dexId: "pangolin",
        baseToken: { symbol: "WAVAX", address: "0xB31f66AA3C1e785363F0875A1B74E27b85FD12c7" },
        quoteToken: { symbol: "USDC" },
        liquidity: { usd: 900_000 },
      },
    ];
    const out = await jsonOf(await liquidityGET(get("/api/miner/liquidity?query=Verify%20Trader%20Joe%20Liquidity%20Book%20AVAX%2FUSDC%20pool%20on%20Avalanche.")));
    expect(out.verdict).toBe("ok");
    expect(out.dex).toBe("traderjoe");
    expect(out.liquidity_usd).toBe(2_450_000);
    expect(out.chain).toBe("avax");
    // the $234M Solana memecoin never wins, the named dex beats the rival venue
    expect(out.pool_address).toBe("0xtj-lb-pool");
    expect(String(out.reason)).toContain("WAVAX");
  });

  it("replays the LIVE traderjoe refusal end to end — DexScreener misses the native-asset dex entirely (no token pools either), GeckoTerminal's pool list resolves it", async () => {
    state.dexSearch["AVAX/USDC"] = {
      pairs: [
        {
          pairAddress: "0xsolmemecoin",
          chainId: "solana",
          dexId: "raydium",
          baseToken: { symbol: "AVAX" },
          quoteToken: { symbol: "USDC" },
          liquidity: { usd: 234_121_056 },
        },
      ],
    };
    // the live /tokens/v1/avax/<WAVAX> answer: an empty list
    state.geckoDexPools["avax/traderjoe"] = {
      data: [
        { attributes: { name: "WAVAX / USDC", address: "0xtj-lb-live", reserve_in_usd: "2450000" } },
        { attributes: { name: "WAVAX / USDC.e", address: "0xtj-other", reserve_in_usd: "1800000" } },
      ],
    };
    const out = await jsonOf(await liquidityGET(get("/api/miner/liquidity?query=Verify%20Trader%20Joe%20Liquidity%20Book%20AVAX%2FUSDC%20pool%20on%20Avalanche.")));
    expect(out.verdict).toBe("ok");
    expect(out.dex).toBe("traderjoe");
    expect(out.liquidity_usd).toBe(2_450_000);
    expect(out.chain).toBe("avax");
    expect(out.pool_address).toBe("0xtj-lb-live");
    expect(String(out.reason)).toContain("WAVAX");
    expect(state.calls.some((c) => c.includes("/tokens/v1/avax/"))).toBe(true);
    expect(state.calls.some((c) => c.includes("/dexes/traderjoe/pools"))).toBe(true);
  });

  it("when every resolver misses, the refusal names what was searched", async () => {
    state.dexSearch["AVAX/USDC"] = { pairs: [] };
    const out = await jsonOf(await liquidityGET(get("/api/miner/liquidity?query=Verify%20Trader%20Joe%20Liquidity%20Book%20AVAX%2FUSDC%20pool%20on%20Avalanche.")));
    expect(out.verdict).toBe("pool_not_identified");
    expect(String(out.reason)).toContain("GeckoTerminal's traderjoe pool list");
    expect(out.liquidity_usd).toBeNull();
  });

  it("replays the fleet probe 'What is the current liquidity depth of the ETH/USDC pool on Uniswap?' and refuses when no pool carries both tokens", async () => {
    state.dexSearch["ETH/USDC"] = {
      pairs: [{ pairAddress: "0xonlyeth", chainId: "ethereum", dexId: "uniswap", baseToken: { symbol: "ETH" }, liquidity: { usd: 5_000_000 } }],
    };
    const out = await jsonOf(await liquidityGET(get("/api/miner/liquidity?query=What%20is%20the%20current%20liquidity%20depth%20of%20the%20ETH%2FUSDC%20pool%20on%20Uniswap%3F")));
    expect(out.verdict).toBe("pool_not_identified");
    expect(out.liquidity_usd).toBeNull();
  });
});
