/**
 * Sports phrasing sensitivity — hermetic tests (no network).
 *
 * Pinned here: the doctor's five phrasings of the SAME fixture question (the
 * exact strings PROBES["nightshift-sports"] sends) must all land on the same
 * verdict and the same game. Two sensitivities broke that before:
 *
 *   1. "Man Utd" — a plain alias of Manchester United that the keyword table
 *      never matched. The needles collapsed to just "liverpool", so that one
 *      phrasing answered a DIFFERENT Liverpool fixture (verdict ok) while the
 *      other four honestly refused (team_not_playing).
 *   2. "latest result?" / "fixture score?" — result questions the wantsResult
 *      regex did not recognize, so those phrasings ran score-question
 *      semantics (a scheduled game answered as ok) where the others refused.
 *
 * The ESPN board is canned via __setTransportForTests; any URL outside the
 * day board (the ±1-day and last-7-days walks) gets no match and fails fast —
 * exactly the honest no-data path.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NextRequest } from "next/server";

import { __resetMinerxCacheForTests, __setTransportForTests } from "@/lib/minerx";
import { GET } from "@/app/api/miner/sports/route";
import { PROBES } from "@/lib/doctor";

const SPORTS = PROBES["nightshift-sports"];

const json = (body: unknown): string => JSON.stringify(body);

interface CannedTeam { homeAway: string; team: { displayName: string }; score: string }
function event(home: string, away: string, homeScore: string | null, awayScore: string | null, state: string): unknown {
  return {
    date: "2026-12-24T20:00Z",
    name: `${away} at ${home}`,
    competitions: [
      {
        competitors: [
          { homeAway: "home", team: { displayName: home }, score: homeScore },
          { homeAway: "away", team: { displayName: away }, score: awayScore },
        ] as CannedTeam[],
        status: { type: { state, shortDetail: state === "post" ? "FT" : state === "pre" ? "Scheduled" : "LIVE" } },
        venue: { fullName: "Test Arena" },
      },
    ],
  };
}

async function ask(query: string): Promise<Record<string, unknown>> {
  const res = await GET(new NextRequest(`https://test.local/api/miner/sports?query=${encodeURIComponent(query)}`));
  return (await res.json()) as Record<string, unknown>;
}

beforeEach(() => __resetMinerxCacheForTests());
afterEach(() => __setTransportForTests(null));

/** Install a board that answers ONLY the today (no-dates) scoreboard read. */
function board(events: unknown[]): void {
  __setTransportForTests((url) => {
    if (url.includes("site.api.espn.com") && url.includes("soccer/eng.1/scoreboard") && !url.includes("dates=")) {
      return { status: 200, text: json({ events }) };
    }
    return null; // the ±1 day / last-meeting walks find no data — honest
  });
}

describe("the doctor's five sports phrasings agree", () => {
  it("finished pair game on the board: all five report the same final, never a decoy", async () => {
    board([
      event("Everton", "Liverpool", "0", "3", "post"), // decoy: a DIFFERENT finished Liverpool fixture
      event("Manchester United", "Liverpool", "2", "1", "post"), // the asked head-to-head
    ]);
    const answers = await Promise.all(SPORTS.phrasings.map((q) => ask(q)));
    for (const q of SPORTS.phrasings) {
      // "Man Utd" must resolve to the pair, not collapse to one needle.
      expect(answers.some((a) => a.verdict === "ok"), q).toBe(true);
    }
    const first = answers[0];
    for (let i = 1; i < answers.length; i++) {
      expect(answers[i].verdict, SPORTS.phrasings[i]).toBe(first.verdict);
      expect(answers[i].winner, SPORTS.phrasings[i]).toBe(first.winner);
      expect(answers[i].score, SPORTS.phrasings[i]).toBe(first.score);
    }
    expect(first.verdict).toBe("ok");
    expect(first.winner).toBe("Manchester United");
    expect(first.score).toBe("1-2"); // away-home
    expect(first.league).toBe("Premier League");
  });

  it("no pair game on the board: all five refuse the same way — a lone Liverpool fixture is never dressed up as the answer", async () => {
    board([
      event("Everton", "Liverpool", "0", "2", "post"), // Liverpool played — but NOT the asked fixture
      event("Arsenal", "Chelsea", null, null, "pre"),
    ]);
    const answers = await Promise.all(SPORTS.phrasings.map((q) => ask(q)));
    for (let i = 0; i < answers.length; i++) {
      expect(answers[i].verdict, SPORTS.phrasings[i]).toBe("team_not_playing");
    }
  });

  it("only a scheduled pair game: all five answer the honest no_finished_games, none serve the scheduled game as ok", async () => {
    board([event("Manchester United", "Liverpool", null, null, "pre")]);
    const answers = await Promise.all(SPORTS.phrasings.map((q) => ask(q)));
    for (let i = 0; i < answers.length; i++) {
      expect(answers[i].verdict, SPORTS.phrasings[i]).toBe("no_finished_games");
      expect(answers[i].intent_hint, SPORTS.phrasings[i]).toBe("GAME_RESULT_GENERAL");
    }
  });

  it("the sample question runs the same semantics as the phrasings", async () => {
    board([event("Manchester United", "Liverpool", "2", "1", "post")]);
    const a = await ask(SPORTS.sample);
    expect(a.verdict).toBe("ok");
    expect(a.winner).toBe("Manchester United");
  });

  it("the unknown probe stays an honest refusal", async () => {
    board([event("Manchester United", "Liverpool", "2", "1", "post")]);
    const a = await ask(SPORTS.unknown);
    expect(a.verdict).toBe("league_not_identified");
  });

  it("short club names resolve to the right league and fixture", async () => {
    board([event("Chelsea", "Arsenal", "1", "2", "post")]);
    const a = await ask("che vs ars");
    expect(a.league).toBe("Premier League");
    expect(a.verdict).toBe("ok");
    expect(a.winner).toBe("Arsenal");
    expect(a.score).toBe("2-1");
  });
});
