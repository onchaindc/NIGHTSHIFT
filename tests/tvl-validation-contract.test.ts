/**
 * Evaluation-contract tests, registration 7296 — hermetic, replaying the
 * validation-style TVL_LOOKUP_GENERAL asks VERBATIM against the intent
 * contract (GET /engine/v1/intents/TVL_LOOKUP_GENERAL): scored field
 * `tvl_usd` — number, USD, decimals 6; response schema (format_version 3)
 * also names `protocol_or_chain` (the subject string) and `as_of` (the
 * reading timestamp).
 *
 * Registration 7296 (nightshift-defi-metrics-v2) was rejected 2026-12-27
 * 02:00:22Z on TVL_LOOKUP_GENERAL: answered 5, only 2 of 5 graded answers
 * scored at least halfway from the known-bad to the known-good answer.
 * The miner-activity log shows the asks arrived as bare ?protocol= names
 * (Lido, eigenlayer, Orca, Hyperliquid Bridge, Across) plus evaluator
 * phrasings with trailing fragments ("current TVL of Firelight and its
 * category."). This pins the three defects the node could grade down:
 *  • the answer payload must carry the contract's schema-named fields
 *    (`protocol_or_chain`, `as_of`) — we emitted `protocol`/`retrieved_at`;
 *  • a bare-name ?query= ("eigenlayer") must resolve, not abstain;
 *  • a trailing sentence fragment must never turn a known protocol into
 *    "not in catalog" (the observed Firelight failure at 00:41:52Z), and
 *    "Hyperliquid Bridge" must never be answered with the Hyperliquid
 *    protocol's number — the wrong-pool class.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { GET as tvlGET } from "@/app/api/miner/tvl/route";

const state = vi.hoisted(() => ({
  tvl: {} as Record<string, string>,
}));

vi.mock("@/lib/minerx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/minerx")>();
  return {
    ...actual,
    cached: async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn(),
    getText: async (url: string) => {
      if (url.includes("lite/protocols2")) {
        return JSON.stringify({
          // The REAL lite catalog carries names and tvl only — no slugs.
          protocols: [
            { name: "Lido Liquid Staking", tvl: 15208458178 },
            { name: "Lido Lend", tvl: 2654288 },
            { name: "EigenCloud", tvl: 3313154082 },
            { name: "Eigenpie", tvl: 2707699 },
            { name: "Orca DEX", tvl: 193955136 },
            { name: "Orca Wavebreak", tvl: 13913 },
            { name: "Hyperliquid", tvl: 7148866083 },
            { name: "Hyperliquid Bridge", tvl: 5451211907 },
            { name: "Hyperliquid HLP", tvl: 139513906 },
            { name: "Firelight", tvl: 41915095 },
            { name: "Across", tvl: 7256354 },
          ],
        });
      }
      if (url.includes("api.llama.fi/protocols")) {
        // The full catalog still knows the pre-rebrand slug.
        return JSON.stringify([{ name: "EigenLayer", slug: "eigenlayer", tvl: 3313154082 }]);
      }
      const m = /api\.llama\.fi\/tvl\/(.+)$/.exec(url);
      if (m) {
        const body = state.tvl[m[1]];
        if (body === undefined) throw new Error("HTTP 404");
        return body;
      }
      throw new Error(`unexpected upstream read: ${url}`);
    },
  };
});

beforeEach(() => {
  // Live /tvl/<slug> numbers, exactly as api.llama.fi serves them (strings).
  state.tvl = {
    "lido-liquid-staking": "15208458177.657852",
    "eigenlayer": "3313154082.311998",
    "orca-dex": "193969049.5245519",
    "hyperliquid-bridge": "5451211906.959419",
    "across": "7273109.796294392",
    "firelight": "42107388.56265192",
  };
});

function req(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/miner/tvl?${query}`);
}

async function body(query: string) {
  const res = await tvlGET(req(query));
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

describe("registration 7296 TVL validation replay — schema conformance", () => {
  it("carries protocol_or_chain and as_of on a resolved answer (?protocol=lido)", async () => {
    const b = await body("protocol=lido");
    expect(b.verdict).toBe("ok");
    expect(b.tvl_usd).toBeCloseTo(15_208_458_177.657852, 3);
    expect(b.protocol_or_chain).toBe("Lido Liquid Staking");
    expect(String(b.as_of)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // the scored field is mirrored four ways, identical
    expect(b.tvl).toBe(b.tvl_usd);
    expect(b.total_value_locked_usd).toBe(b.tvl_usd);
    expect(b.total_tvl_usd).toBe(b.tvl_usd);
  });

  it("carries the schema fields even on honest abstention (?query=?)", async () => {
    const b = await body("query=?");
    expect(b.verdict).toBe("protocol_not_identified");
    expect(b.tvl_usd).toBeNull();
    expect(b.protocol_or_chain).toBeNull();
    expect(String(b.as_of)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("carries the schema fields on not_in_catalog (?protocol=zzznotaproto)", async () => {
    const b = await body("protocol=zzznotaproto");
    expect(b.verdict).toBe("not_in_catalog");
    expect(b.tvl_usd).toBeNull();
    expect(String(b.as_of)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe("registration 7296 TVL validation replay — resolution", () => {
  it("resolves eigenlayer through the full catalog (?protocol=eigenlayer)", async () => {
    const b = await body("protocol=eigenlayer");
    expect(b.verdict).toBe("ok");
    expect(b.tvl_usd).toBeCloseTo(3_313_154_082.311998, 3);
    expect(b.protocol_or_chain).toBe("EigenLayer");
  });

  it("resolves a BARE-name query (?query=eigenlayer) — observed validation ask", async () => {
    const b = await body("query=eigenlayer");
    expect(b.verdict).toBe("ok");
    expect(b.tvl_usd).toBeCloseTo(3_313_154_082.311998, 3);
  });

  it("resolves through a trailing sentence fragment (observed failure phrasing)", async () => {
    const b = await body("query=current%20TVL%20of%20Firelight%20and%20its%20category.");
    expect(b.verdict).toBe("ok");
    expect(b.tvl_usd).toBeCloseTo(42_107_388.56265192, 3);
    expect(b.protocol_or_chain).toBe("Firelight");
  });

  it("answers Hyperliquid Bridge with the BRIDGE's TVL, never the protocol's", async () => {
    const b = await body("protocol=Hyperliquid%20Bridge");
    expect(b.verdict).toBe("ok");
    expect(b.tvl_usd).toBeCloseTo(5_451_211_906.959419, 3);
    // the wrong-pool guard: the Hyperliquid protocol decoy holds 7.15B
    expect(b.tvl_usd as number).toBeLessThan(6_000_000_000);
    expect(b.protocol_or_chain).toBe("Hyperliquid Bridge");
  });

  it("answers Across from the lite catalog (?protocol=Across)", async () => {
    const b = await body("protocol=Across");
    expect(b.verdict).toBe("ok");
    expect(b.tvl_usd).toBeCloseTo(7_273_109.796294392, 3);
  });

  it("answers Orca as the DEX (?protocol=Orca)", async () => {
    const b = await body("protocol=Orca");
    expect(b.verdict).toBe("ok");
    expect(b.tvl_usd).toBeCloseTo(193_969_049.5245519, 3);
    expect(b.protocol_or_chain).toBe("Orca DEX");
  });
});
