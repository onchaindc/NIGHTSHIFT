/**
 * Sports team-schedule fallback — hermetic (no network).
 *
 * When today's board has no head-to-head for a named pair, the route falls
 * back to the first team's season schedule to find the most recent meeting
 * (which may be weeks or months ago). These tests pin that path using canned
 * ESPN responses for the teams list and the team schedule.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NextRequest } from "next/server";

import { __resetMinerxCacheForTests, __setTransportForTests } from "@/lib/minerx";
import { GET } from "@/app/api/miner/sports/route";

const json = (body: unknown): string => JSON.stringify(body);

beforeEach(() => __resetMinerxCacheForTests());
afterEach(() => __setTransportForTests(null));

describe("team-schedule fallback for a named pair", () => {
  it("returns the most recent meeting from the team schedule when today's board has none", async () => {
    __setTransportForTests((url) => {
      // today's EPL board: no Man Utd vs Liverpool game
      if (url.includes("soccer/eng.1/scoreboard") && !url.includes("dates=") && !url.includes("/teams/")) {
        return { status: 200, text: json({ events: [] }) };
      }
      // teams list
      if (url.includes("soccer/eng.1/teams") && !url.includes("/teams/")) {
        return { status: 200, text: json({ sports: [{ leagues: [{ teams: [
          { team: { id: "364", displayName: "Liverpool" } },
          { team: { id: "360", displayName: "Manchester United" } },
        ] }] }] }) };
      }
      // team schedule (Liverpool's)
      if (url.includes("/teams/364/schedule")) {
        return {
          status: 200,
          text: json({
            events: [
              {
                date: "2026-11-22T16:30Z",
                name: "Manchester United at Liverpool",
                competitions: [
                  {
                    competitors: [
                      { homeAway: "home", team: { displayName: "Liverpool" }, score: { value: 4, displayValue: "4" } },
                      { homeAway: "away", team: { displayName: "Manchester United" }, score: { value: 0, displayValue: "0" } },
                    ],
                    status: { type: { state: "post", shortDetail: "FT" } },
                    venue: { fullName: "Anfield" },
                  },
                ],
              },
            ],
          }),
        };
      }
      return null;
    });

    const res = await GET(new NextRequest("https://test.local/api/miner/sports?game=Manchester+United+vs+Liverpool"));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.verdict).toBe("ok");
    expect(body.home_team).toBe("Liverpool");
    expect(body.away_team).toBe("Manchester United");
    expect(body.home_score).toBe(4);
    expect(body.away_score).toBe(0);
    expect(body.winner).toBe("Liverpool");
    expect(body.status).not.toBeNull();
  });

  it("stays honest when the schedule read is unavailable", async () => {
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