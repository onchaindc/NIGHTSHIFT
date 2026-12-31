/**
 * Sports honest-refusal coverage — hermetic (no network).
 *
 * The ESPN team-schedule fallback was removed; a named pair with no
 * head-to-head anywhere in the search window now refuses honestly. This
 * test pins that honest refusal path using canned ESPN responses.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NextRequest } from "next/server";

import { __resetMinerxCacheForTests, __setTransportForTests } from "@/lib/minerx";
import { GET } from "@/app/api/miner/sports/route";

const json = (body: unknown): string => JSON.stringify(body);

beforeEach(() => __resetMinerxCacheForTests());
afterEach(() => __setTransportForTests(null));

describe("sports honest refusal for a named pair", () => {
  it("stays honest when no game matches the asked team anywhere", async () => {
    __setTransportForTests((url) => {
      if (url.includes("soccer/eng.1/scoreboard") && !url.includes("dates=") && !url.includes("/teams/")) {
        return { status: 200, text: json({ events: [] }) };
      }
      // teams/schedule unavailable
      return null;
    });
    const res = await GET(new NextRequest("https://test.local/api/miner/sports?game=Manchester+United+vs+Liverpool"));
    const body = (await res.json()) as Record<string, unknown>;
    // no game found anywhere → honest refusal
    expect(body.verdict).not.toBe("ok");
  });
});
