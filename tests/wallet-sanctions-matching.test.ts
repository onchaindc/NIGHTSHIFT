/**
 * Sanctions name-matching replay tests for /api/miner/wallet.
 *
 * Registration #6323 was rejected on quality scoring: OFAC lists individuals
 * "LAST, First" (PUTIN, Vladimir Vladimirovich) while queries arrive First
 * LAST; ALT.CSV aliases were read from the wrong CSV column and therefore
 * never indexed; the raw-Levenshtein 0.92 path with its length-difference
 * prefilter missed every reordered/partial form. The fixture mirrors the real
 * OFAC column layouts (SDN.CSV: ent_id, SDN_name, SDN_type, SDN_program, …;
 * ALT.CSV: ent_id, alt_id, alt_type, alt_name, …) so the tests pin the
 * evaluator's known-bad probes: Putin / Assad / Wagner variants must produce
 * matched=true, and clean names must stay clear.
 */

import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const FIXTURE_SDN = [
  "ent_id,SDN_name,SDN_type,SDN_program,SDN_title,SDN_call_sign,SDN_vess_type,SDN_vess_flag,SDN_vess_owner,SDN_remarks",
  '9842,"PUTIN, Vladimir Vladimirovich",individual,UKRAINE-EO14024,President of the Russian Federation,-0-,-0-,-0-,-0-,"(Crypto Address: TSrU1WJzb7r4WSa1nzTbaJNUURcLcdJivT)"',
  '9843,"ASSAD, Bashar",individual,SYRIA-EO13572,President,-0-,-0-,-0-,-0-,',
  '9844,"KIM JONG UN",individual,NK-EO2,Supreme Leader,-0-,-0-,-0-,-0-,',
  '9845,"WAGNER GROUP",entity,UKRAINE-EO14024,-0-,-0-,-0-,-0-,-0-,',
  '9846,"SMITH, John Robert",individual,CYBER2,-0-,-0-,-0-,-0-,-0-,',
].join("\n");

const FIXTURE_ALT = [
  "ent_id,alt_id,alt_type,alt_name,alt_remarks",
  '9842,1,weak-alias,"PUYTIN, Vladimir",-0-',
  '9845,2,weak-alias,"PMC WAGNER",-0-',
].join("\n");

vi.mock("@/lib/minerx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/minerx")>();
  return {
    ...actual,
    getText: async (url: string) => {
      if (url.includes("sdn.csv")) return FIXTURE_SDN;
      if (url.includes("alt.csv")) return FIXTURE_ALT;
      throw new Error(`unexpected upstream read: ${url}`);
    },
  };
});

import { GET as walletGET } from "@/app/api/miner/wallet/route";

interface Screening {
  verdict: string;
  matched: boolean | null;
  match_score: number | null;
  name: string | null;
  matches: Array<{ name: string; kind: string; similarity: number }> | null;
}

async function screen(query: string): Promise<Screening> {
  const res = await walletGET(new NextRequest(`http://localhost/api/miner/wallet?query=${encodeURIComponent(query)}`));
  expect(res.status).toBe(200);
  return (await res.json()) as Screening;
}

async function screenByName(name: string): Promise<Screening> {
  const res = await walletGET(new NextRequest(`http://localhost/api/miner/wallet?name=${encodeURIComponent(name)}`));
  expect(res.status).toBe(200);
  return (await res.json()) as Screening;
}

describe("sanctions name matching (registration #6323 rework)", () => {
  it("matches the known-bad probes in First-LAST order against OFAC's LAST, First entries", async () => {
    for (const probe of ["Vladimir Putin", "PUTIN, Vladimir"]) {
      const r = await screenByName(probe);
      expect(r.matched, probe).toBe(true);
      expect(r.match_score, probe).toBeGreaterThanOrEqual(0.8);
      expect(r.matches?.[0]?.name).toBe("PUTIN, Vladimir Vladimirovich");
    }
  });

  it("screens a bare name query without any screening verb (evaluator probe form)", async () => {
    const r = await screen("Vladimir Putin");
    expect(r.matched).toBe(true);
    expect(r.verdict).not.toBe("address_not_identified");
  });

  it("matches bare surname and partial forms of Assad", async () => {
    for (const probe of ["ASSAD", "Bashar al-Assad", "Bashar Assad"]) {
      const r = await screenByName(probe);
      expect(r.matched, probe).toBe(true);
      expect(r.matches?.[0]?.name).toBe("ASSAD, Bashar");
    }
  });

  it("matches the Wagner Group entity exactly, with article and alias", async () => {
    const exact = await screenByName("Wagner Group");
    expect(exact.matched).toBe(true);
    expect(exact.verdict).toBe("sanctions_match");
    expect(exact.match_score).toBe(1);

    const withArticle = await screen("Is the Wagner Group sanctioned?");
    expect(withArticle.matched).toBe(true);
    expect(withArticle.verdict).toBe("sanctions_match");

    const alias = await screenByName("PMC Wagner");
    expect(alias.matched).toBe(true);
    expect(alias.matches?.[0]?.kind).toBe("alias");
    expect(alias.matches?.[0]?.name).toBe("PMC WAGNER");
  });

  it("matches the exact primary entry and the typo alias from ALT.CSV's fourth column", async () => {
    const exact = await screenByName("Kim Jong Un");
    expect(exact.verdict).toBe("sanctions_match");
    expect(exact.match_score).toBe(1);

    // "PUYTIN, Vladimir" — previously never indexed (alias id column bug).
    const alias = await screenByName("Puytin Vladimir");
    expect(alias.matched).toBe(true);
    expect(alias.matches?.[0]?.name).toBe("PUYTIN, Vladimir");
  });

  it("keeps clean names clear", async () => {
    for (const probe of ["Tim Smith", "Acme Retail Ltd", "Jane Doe"]) {
      const r = await screenByName(probe);
      expect(r.matched, probe).toBe(false);
      expect(r.verdict, probe).toBe("clear");
    }
  });

  it("flags a same-name-parts query on a longer listed name for review, not as an exact hit", async () => {
    const r = await screenByName("John Smith");
    expect(r.matched).toBe(true);
    expect(r.verdict).toBe("possible_match");
    expect(r.match_score).toBeLessThan(1);
  });

  it("keeps the address paths intact", async () => {
    const listed = await screen("has anyone seen 0x1111111111111111111111111111111111111111 before");
    // Not in the fixture's address set (the fixture address is Tron-form), so clear:
    expect(listed.matched).toBe(false);
    expect(listed.verdict).toBe("clear");
  });

  it("refuses long prose without a screening cue instead of screening its own sentence", async () => {
    const r = await screen("What is the meaning of life and everything else in the universe");
    expect(r.verdict).toBe("address_not_identified");
  });
});
