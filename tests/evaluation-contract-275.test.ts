/**
 * Evaluation-contract tests, epoch 275 — hermetic, replaying the node's ACTUAL
 * evaluation questions VERBATIM (captured from the miner-activity log,
 * epochs 274–275; the same questions repeat each epoch) against the scorer's
 * contract (GET /engine/v1/intents/{intent}: liquidity_usd — number, USD,
 * decimals 6; latitude — number, decimal degrees).
 *
 * The two score-0 causes this pins:
 *  • liquidity (miner 6545): for "the ETH/USDC pool on Uniswap" DexScreener's
 *    free-text index returns ONLY a $0.9M Uniswap-v4 pool while the canonical
 *    v3 0.05% pool holds tens of millions — the wrapped-native token read and
 *    GeckoTerminal's dex pool list must run even when NO chain is named, and
 *    the deepest venue-consistent pool wins. And a question naming a venue
 *    plus placeholder tokens ("Curve StableSwap … Token-X") is never answered
 *    from another venue's real pool — the replay of that question returned an
 *    Orca WBTC/cbBTC pool on 2026-12-25.
 *  • ipgeo (miner 6246): the graded signal is the response's `reason` field
 *    (the signal_mapping's reason_field) — it must carry the full substantive
 *    answer (location, ASN, coordinates), not a provenance note; and the
 *    legacy-resolver question is answered with a live Team Cymru BGP read
 *    (announced prefix, origin ASN, AS holder, RIR country, anycast note).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { GET as liquidityGET } from "@/app/api/miner/liquidity/route";
import { GET as ipgeoGET, setCymruTxtForTests } from "@/app/api/miner/ipgeo/route";

const state = vi.hoisted(() => ({
  calls: [] as string[],
  dexSearch: {} as Record<string, unknown>,
  tokenPools: {} as Record<string, unknown[]>,
  geckoDexPools: {} as Record<string, unknown>,
  geckoPools: {} as Record<string, unknown>,
  ipwhois: {} as Record<string, unknown>,
}));

vi.mock("@/lib/minerx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/minerx")>();
  return {
    ...actual,
    getJson: async (url: string) => {
      state.calls.push(url);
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
      if (url.includes("ipwho.is/")) {
        const body = state.ipwhois[url.split("ipwho.is/")[1]];
        if (!body) throw new Error(`HTTP 404`);
        return body;
      }
      throw new Error(`unexpected getJson: ${url}`);
    },
    getAllow404: async (url: string) => {
      state.calls.push(url);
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
  state.dexSearch = {};
  state.tokenPools = {};
  state.geckoDexPools = {};
  state.geckoPools = {};
  state.ipwhois = {};
});

afterEach(() => {
  setCymruTxtForTests(null);
});

const jsonOf = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;
const get = (url: string) => new NextRequest(`http://localhost${url}`);

/** The node's verbatim epoch-275 questions (miner-activity log). */
const LIQ_UNISWAP_Q = "What is the current liquidity depth of the ETH/USDC pool on Uniswap?";
const LIQ_CURVE_Q =
  "In a Curve StableSwap pool holding 92% Token-X and 8% USDC (severely imbalanced during a depeg event), what happens to marginal slippage when a trader tries to sell an additional $2M of Token-X for USDC?";
const IPGEO_CLOUDFLARE_Q = "What is the geographic location of the IP address 1.1.1.1?";
const IPGEO_LEGACY_RESOLVER_Q =
  "Legacy resolver verification for IP 4.2.2.1: state its live BGP announced prefix, origin ASN, registered AS holder, RIR country code, and anycast deployment note.";

describe("liquidity epoch 275 — 'the ETH/USDC pool on Uniswap' resolves the canonical pool", () => {
  it("replays the verbatim question: the deepest venue-consistent pool wins, not the one pool the text index surfaces", async () => {
    // Exactly what api.dexscreener.com/latest/dex/search?q=ETH/USDC returns
    // today: a single ethereum+uniswap pair — a minor Uniswap-v4 pool.
    state.dexSearch["ETH/USDC"] = {
      pairs: [
        {
          pairAddress: "0x00b9edc1583bf6ef09ff3a09f6c23ecb57fd7d0bb75625717ec81eed181e22d7",
          chainId: "ethereum",
          dexId: "uniswap",
          baseToken: { symbol: "ETH", address: "0x0000000000000000000000000000000000000000" },
          quoteToken: { symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
          priceUsd: "1574.81",
          liquidity: { usd: 936_663.61 },
          volume: { h24: 1_236_574.46 },
        },
      ],
    };
    // The wrapped-native token read (no chain named → ethereum, the canonical
    // home chain): DexScreener's token index surfaces a small v3 pool.
    state.tokenPools["ethereum/0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"] = [
      {
        pairAddress: "0xe0554a476a092703ab57cd5fa7fe93f4cee1b1d3",
        chainId: "ethereum",
        dexId: "uniswap",
        baseToken: { symbol: "WETH", address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" },
        quoteToken: { symbol: "USDC" },
        liquidity: { usd: 3_106_662 },
      },
    ];
    // GeckoTerminal's dex pool list names the canonical pool the text index
    // misses entirely: the v3 0.05% USDC/WETH pool.
    state.geckoDexPools["eth/uniswap-v3"] = {
      data: [
        { attributes: { name: "USDC / WETH (0.05%)", address: "0x88e6a0c2ddd26feeb64f039a2c41296fcb3f7849", reserve_in_usd: "58624110.68" } },
        { attributes: { name: "UNI / WETH", address: "0xfaa318479b7755b2c1b0f66a3c1e785363f0875a", reserve_in_usd: "1425017" } },
      ],
    };
    const out = await jsonOf(await liquidityGET(get(`/api/miner/liquidity?query=${encodeURIComponent(LIQ_UNISWAP_Q)}`)));
    expect(out.verdict).toBe("ok");
    // the canonical pool's figure — the $0.9M v4 pool is never the answer
    expect(out.liquidity_usd).toBe(58624110.68);
    expect(out.pool_address).toBe("0x88e6a0c2ddd26feeb64f039a2c41296fcb3f7849");
    expect(out.dex).toBe("uniswap");
    // the scored field stays a plain USD number inside the contract's range
    expect(typeof out.liquidity_usd).toBe("number");
    expect(out.liquidity_usd as number).toBeGreaterThan(1);
    expect(out.liquidity_usd as number).toBeLessThan(1_000_000_000_000);
    expect(String(out.reason)).toContain("58,624,111");
    expect(String(out.reason)).toContain("0x88e6a0c2");
    expect(String(out.reason)).toContain("no chain named");
    // the canonical ladder actually ran (wrapped read + GeckoTerminal list)
    expect(state.calls.some((c) => c.includes("/tokens/v1/ethereum/0xC02aaA39"))).toBe(true);
    expect(state.calls.some((c) => c.includes("/dexes/uniswap-v3/pools"))).toBe(true);
  });

  it("replays the verbatim Curve/Token-X depeg question: a hypothetical pool is never substituted with a real one", async () => {
    // Even when the fuzzy text search WOULD surface an unrelated deep pool
    // (the 2026-12-25 20:13 replay answered an Orca WBTC/cbBTC pool on
    // Solana for this question), the abstention is deterministic and no
    // upstream read is even attempted.
    state.dexSearch[LIQ_CURVE_Q] = {
      pairs: [
        {
          pairAddress: "4v8ufj8Hj7UvFgtofQJAtzUud5xomwZfEqfCTHZ4wM72",
          chainId: "solana",
          dexId: "orca",
          baseToken: { symbol: "WBTC" },
          quoteToken: { symbol: "cbBTC" },
          liquidity: { usd: 1_240_965.71 },
        },
      ],
    };
    const out = await jsonOf(await liquidityGET(get(`/api/miner/liquidity?query=${encodeURIComponent(LIQ_CURVE_Q)}`)));
    expect(out.verdict).toBe("pool_not_identified");
    expect(out.available).toBe(false);
    expect(out.liquidity_usd).toBeNull();
    expect(String(out.reason)).toMatch(/placeholder|hypothetical/i);
    // deterministic: the resolver never touched the network for this question
    expect(state.calls.filter((c) => c.includes("dexscreener"))).toHaveLength(0);
  });
});

describe("ipgeo epoch 275 — the graded `reason` carries the answer, and the resolver question gets its BGP fields", () => {
  it("replays the verbatim 1.1.1.1 question: reason and answer both state the location, ASN and coordinates", async () => {
    state.ipwhois["1.1.1.1"] = {
      success: true,
      country: "Australia",
      country_code: "AU",
      region: "Queensland",
      city: "Brisbane",
      latitude: -27.4679371,
      longitude: 153.0280882,
      connection: { asn: 13335, org: "Cloudflare, Inc.", isp: "Cloudflare, Inc." },
    };
    const out = await jsonOf(await ipgeoGET(get(`/api/miner/ipgeo?query=${encodeURIComponent(IPGEO_CLOUDFLARE_Q)}`)));
    expect(out.verdict).toBe("ok");
    expect(out.available).toBe(true);
    expect(out.latitude).toBe(-27.4679371);
    expect(out.country).toBe("Australia");
    // THE FIX: the graded reason field carries the substantive answer — the
    // old text was just "Geolocation read live from ipwho.is for 1.1.1.1."
    expect(String(out.reason)).toContain("located in Brisbane, Queensland, Australia");
    expect(String(out.reason)).toContain("AS13335");
    expect(String(out.reason)).toContain("Cloudflare");
    expect(String(out.reason)).toContain("-27.467937");
    expect(String(out.reason)).toContain("approximate");
    expect(String(out.answer)).toContain("Brisbane");
    // no BGP question asked → the enrichment never runs
    expect(out.bgp_prefix).toBeNull();
    expect(state.calls.some((c) => c.includes("cymru"))).toBe(false);
  });

  it("replays the verbatim 4.2.2.1 legacy-resolver question: live BGP prefix, origin ASN, holder, RIR and anycast note", async () => {
    state.ipwhois["4.2.2.1"] = {
      success: true,
      country: "United States",
      country_code: "US",
      region: "California",
      city: "Los Angeles",
      latitude: 34.0522293,
      longitude: -118.2436823,
      connection: { asn: 3356, org: "Level 3 Parent, LLC", isp: "Level 3 Parent, LLC" },
    };
    setCymruTxtForTests(async (name) => {
      if (name === "origin.1.2.2.4.origin.asn.cymru.com") return ["3356 | 4.2.2.0/24 | US | arin | 1992-12-31"];
      if (name === "AS3356.asn.cymru.com") return ["3356 | LEVEL3 | US | arin | 1992-12-31"];
      return [];
    });
    const out = await jsonOf(await ipgeoGET(get(`/api/miner/ipgeo?query=${encodeURIComponent(IPGEO_LEGACY_RESOLVER_Q)}`)));
    expect(out.verdict).toBe("ok");
    // geolocation still answered…
    expect(out.latitude).toBeCloseTo(34.052229, 5);
    // …and every requested resolver-verification field is present
    expect(out.bgp_prefix).toBe("4.2.2.0/24");
    expect(out.origin_asn).toBe(3356);
    expect(out.as_holder).toBe("LEVEL3");
    expect(out.rir_country).toBe("US");
    expect(String(out.anycast_note)).toContain("anycast");
    expect(String(out.reason)).toContain("4.2.2.0/24 is announced by origin AS3356 (LEVEL3)");
    expect(String(out.reason)).toContain("RIR country US");
    expect(String(out.reason)).toContain("Deployment:");
    expect(String(out.answer)).toContain("4.2.2.0/24");
  });

  it("a failed Cymru read is stated, never invented", async () => {
    state.ipwhois["4.2.2.1"] = {
      success: true,
      country: "United States",
      country_code: "US",
      city: "Los Angeles",
      latitude: 34.0522293,
      longitude: -118.2436823,
      connection: { asn: 3356, org: "Level 3 Parent, LLC" },
    };
    setCymruTxtForTests(async () => []);
    const out = await jsonOf(await ipgeoGET(get(`/api/miner/ipgeo?query=${encodeURIComponent(IPGEO_LEGACY_RESOLVER_Q)}`)));
    expect(out.verdict).toBe("ok");
    expect(out.bgp_prefix).toBeNull();
    expect(String(out.reason)).toContain("not stated");
  });
});
