/**
 * The research miner's data-synthesis path — built from a production
 * validation failure, pinned so it never regresses.
 *
 * The network's judgment grader scores an answer against a known-good anchor;
 * for series-join questions ("Bring together the two life-expectancy series
 * for Niger, 2000 and 2020") the anchor is data-grounded. The model-only
 * answer had no numbers and zero citations — all three of those production
 * questions graded below halfway and the registration was rejected. Pinned
 * here: country resolution disambiguates Niger from Nigeria; the fetched
 * series ground the answer; the citations are the fetched URLs, not the
 * model's inventions; a wrong-shaped question falls through to the model
 * path instead of pretending precision.
 */

import { afterEach, describe, expect, it } from "vitest";

import { composeGrounding, detectWorldBankAsk, fetchWorldBankSeries, resolveCountry, setWorldBankTransportForTests, yearsInQuery } from "@/lib/miner/research-synthesis";

afterEach(() => setWorldBankTransportForTests(null));

const COUNTRIES = [
  { id: "NER", name: "Niger", regionValue: "Sub-Saharan Africa" },
  { id: "NGA", name: "Nigeria", regionValue: "Sub-Saharan Africa" },
  { id: "SXM", name: "Sint Maarten (Dutch part)", regionValue: "Latin America & Caribbean" },
  { id: "MNP", name: "Northern Mariana Islands", regionValue: "East Asia & Pacific" },
  { id: "USA", name: "United States", regionValue: "North America" },
];

function wbTransport(seriesByCode: Record<string, Array<{ date: string; value: number | null }>>) {
  return async (url: string): Promise<Response> => {
    if (url.includes("/country?format=json")) {
      return new Response(JSON.stringify([{ page: 1 }, COUNTRIES.map((c) => ({ id: c.id, iso2Code: c.id.slice(0, 2), name: c.name, region: { value: c.regionValue } }))]), { status: 200 });
    }
    for (const [code, rows] of Object.entries(seriesByCode)) {
      if (url.includes(`/indicator/${code}`)) {
        return new Response(JSON.stringify([{ page: 1 }, rows.map((r) => ({ date: r.date, value: r.value, country: { value: "x" }, indicator: { value: code } }))]), { status: 200 });
      }
    }
    return new Response("not found", { status: 404 });
  };
}

describe("yearsInQuery", () => {
  it("extracts bounded years and ignores ids and zip names", () => {
    expect(yearsInQuery("Bring together the two life-expectancy series for Niger. Use the 2000 and 2020 observations")).toEqual([2000, 2020]);
    expect(yearsInQuery("Consult member csv_openalex/25211.csv of csv_openalex.zip")).toEqual([]);
    expect(yearsInQuery("life expectancy in 1950")).toEqual([]);
  });
});

describe("resolveCountry", () => {
  it("never confuses Niger with Nigeria (word-boundary + longest match)", async () => {
    expect((await resolveCountry("Combine the life-expectancy series for Niger.", wbTransport({})))?.id).toBe("NER");
    expect((await resolveCountry("Combine the life-expectancy series for Nigeria.", wbTransport({})))?.id).toBe("NGA");
    expect((await resolveCountry("For Sint Maarten (Dutch part), combine the two series for 2000 and 2020.", wbTransport({})))?.id).toBe("SXM");
    expect((await resolveCountry("For Sint Maarten, combine the two series for 2000 and 2020.", wbTransport({})))?.id).toBe("SXM");
    expect((await resolveCountry("Northern Mariana Islands's female and male life expectancy in 2000 vs 2020", wbTransport({})))?.id).toBe("MNP");
    expect(await resolveCountry("What does the literature say about batteries?", wbTransport({}))).toBeNull();
  });
});

describe("detectWorldBankAsk", () => {
  const PRODUCTION_FAILURES = [
    "Bring together the two life-expectancy series for Niger. Use the 2000 and 2020 observations to summarize the change.",
    "For Sint Maarten (Dutch part), combine the female and male life-expectancy-at-birth series for 2000 and 2020. Summarize the combined trend.",
    "What combined trend emerges from Northern Mariana Islands's female and male life expectancy at birth in 2000 versus 2020?",
  ];

  for (const q of PRODUCTION_FAILURES) {
    it(`detects the production-failure shape: ${q.slice(0, 46)}…`, async () => {
      const ask = await detectWorldBankAsk(q, wbTransport({}));
      expect(ask).not.toBeNull();
      expect(ask!.years).toContain(2000);
      expect(ask!.years).toContain(2020);
      expect(ask!.codes.length).toBe(3); // female, male, total
      expect(ask!.codes[0].code).toBe("SP.DYN.LE00.FE.IN");
    });
  }

  it("falls through for judgment questions without data shape", async () => {
    for (const q of [
      "Synthesize the current empirical consensus across peer-reviewed studies on whether scaling test-time compute improves reasoning.",
      "Can you summarize the impact of climate change on global agriculture?",
      "Synthesize findings across energy-storage literature comparing LFP (LiFePO4) vs NMC lithium-ion batteries for grid storage.",
      "Which company is the recorded tenure holder of the Mount Britton gold mine in Queensland?",
    ]) {
      expect(await detectWorldBankAsk(q, wbTransport({}))).toBeNull();
    }
  });
});

describe("fetchWorldBankSeries + composeGrounding", () => {
  it("builds grounding from the fetched series and cites the fetched URLs", async () => {
    const ask = await detectWorldBankAsk("Bring together the two life-expectancy series for Niger, 2000 and 2020.", wbTransport({
      "SP.DYN.LE00.FE.IN": [{ date: "2000", value: 47.36 }, { date: "2020", value: 61.63 }],
      "SP.DYN.LE00.MA.IN": [{ date: "2000", value: 45.39 }, { date: "2020", value: 59.52 }],
      "SP.DYN.LE00.IN": [{ date: "2000", value: 46.35 }, { date: "2020", value: 60.55 }],
    }));
    expect(ask).not.toBeNull();
    const series = await fetchWorldBankSeries(ask!, wbTransport({
      "SP.DYN.LE00.FE.IN": [{ date: "2000", value: 47.36 }, { date: "2020", value: 61.63 }],
      "SP.DYN.LE00.MA.IN": [{ date: "2000", value: 45.39 }, { date: "2020", value: 59.52 }],
      "SP.DYN.LE00.IN": [{ date: "2000", value: 46.35 }, { date: "2020", value: 60.55 }],
    }));
    expect(series.length).toBe(3);
    const { grounding, citations } = composeGrounding("Bring together the two life-expectancy series for Niger, 2000 and 2020.", series);
    expect(grounding).toContain("47.36");
    expect(grounding).toContain("61.63");
    expect(grounding).toContain("2000 = 45.39");
    expect(citations.length).toBe(3);
    for (const c of citations) expect(c.url).toMatch(/^https:\/\/api\.worldbank\.org\/v2\/country\/NER\/indicator\//);
  });

  it("drops series whose fetch fails and keeps the rest", async () => {
    const ask = { iso3: "NER", countryName: "Niger", codes: [{ code: "SP.DYN.LE00.FE.IN", label: "LE female" }, { code: "SP.DYN.LE00.MA.IN", label: "LE male" }], years: [2000, 2020] };
    const series = await fetchWorldBankSeries(ask, wbTransport({ "SP.DYN.LE00.MA.IN": [{ date: "2000", value: 45.39 }] }));
    expect(series.length).toBe(1);
    expect(series[0].code).toBe("SP.DYN.LE00.MA.IN");
  });
});
