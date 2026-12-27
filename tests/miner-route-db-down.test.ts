/**
 * D4 check — /api/miner/* must answer in well under 3 seconds with the
 * database CONFIGURED but UNREACHABLE.
 *
 * Mechanism under test (PR #13's fail-closed resilience work): the miner
 * route wrapper records every execution, but the write is double-bounded —
 * db/client's BEST_EFFORT_TIMEOUT_MS (~1.5s) around the query itself and a
 * 1.5s Promise.race in minerRoute — and a persisted open breaker skips the
 * write entirely once the store is known-bad. The answer the network sees
 * never depends on the store. Here the DSN points at 127.0.0.1:1 (connection
 * refused instantly) with the real persistence stack in place: the route
 * must still return a full, correct answer, and the added recording latency
 * must keep the whole call under the 3s bound the operator specified.
 */

import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.hoisted(() => {
  // Set BEFORE the persistence modules evaluate: configured-but-dead Postgres.
  process.env.DATABASE_URL = "postgres://nightshift:nightshift@127.0.0.1:1/nightshift";
});

vi.mock("@/lib/minerx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/minerx")>();
  return {
    ...actual,
    // Bypass the module-level cache so every call re-enters the (stubbed)
    // upstreams; the DB path is the thing under test, not the upstreams.
    cached: async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn(),
    getText: async (url: string) => {
      if (url.includes("lite/protocols2")) {
        return JSON.stringify({ protocols: [{ name: "Lido Liquid Staking", tvl: 15208458178 }] });
      }
      if (url.includes("api.llama.fi/tvl/")) return "15208458177.657852";
      throw new Error(`unexpected upstream read: ${url}`);
    },
  };
});

import { GET as tvlGET } from "@/app/api/miner/tvl/route";

describe("miner routes with the database configured but unreachable", () => {
  it("answers the TVL intent in under 3 seconds, answer unaffected", async () => {
    const started = Date.now();
    const res = await tvlGET(new NextRequest("http://localhost/api/miner/tvl?protocol=lido"));
    const elapsed = Date.now() - started;

    expect(res.status).toBe(200);
    const body = (await res.json()) as { verdict: string; tvl_usd: number; protocol_or_chain: string | null };
    expect(body.verdict).toBe("ok");
    expect(body.tvl_usd).toBeGreaterThan(0);
    expect(body.protocol_or_chain).toBe("Lido Liquid Staking");
    expect(elapsed).toBeLessThan(3000);
  });
});
