import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  __setDcTelTransportForTests,
  answerDcTel,
  assessCooling,
  parsePueTables,
  resolveSite,
} from "@/lib/dctel/miner";

const PUE_HTML = `
<div id="2026-pue-yearly-report">2026 PUE Yearly Report</div>
<table>
<tr role="row"><td><b>Fleet wide PUE</b></td><td><b>Quarterly PUE</b></td><td><b>Trailing twelve-month (TTM) PUE</b></td></tr>
<tr role="row"><td>Fleet</td><td>1.08</td><td>1.09</td></tr>
<tr role="row"><td>Berkeley County, South Carolina</td><td>1.07</td><td>1.10</td></tr>
<tr role="row"><td>Council Bluffs, Iowa</td><td>1.12</td><td>1.11</td></tr>
</table>
<table>
<tr role="row"><td>Fleet</td><td>1.09</td><td>1.09</td></tr>
<tr role="row"><td>Berkeley County, South Carolina</td><td>1.08</td><td>1.09</td></tr>
<tr role="row"><td>Council Bluffs, Iowa (2nd facility)</td><td>1.07</td><td>1.08</td></tr>
</table>
`;

const WX = (t: number, h: number) =>
  JSON.stringify({ current: { temperature_2m: t, relative_humidity_2m: h } });

describe("parsePueTables — the operator's report is quoted verbatim", () => {
  it("parses the fleet row and the campus rows", () => {
    const r = parsePueTables(PUE_HTML);
    expect(r.fleet).toEqual({ quarterly: 1.09, ttm: 1.09 });
    expect(r.campuses.get("berkeley county, south carolina")).toEqual({ quarterly: 1.08, ttm: 1.09 });
    expect(r.campuses.get("council bluffs, iowa")).toEqual({ quarterly: 1.12, ttm: 1.11 });
    expect(r.campuses.get("council bluffs, iowa (2nd facility)")).toEqual({ quarterly: 1.07, ttm: 1.08 });
    expect(r.reportLabel).toBe("2026 PUE Yearly Report");
  });

  it("the LAST occurrence of a campus wins — the operator's most recent quarter", () => {
    const r = parsePueTables('<div>2025 PUE Yearly Report</div><table><tr role="row"><td>X, Y</td><td>1.20</td><td>1.30</td></tr></table><table><tr role="row"><td>X, Y</td><td>1.05</td><td>1.06</td></tr></table>');
    expect(r.campuses.get("x, y")).toEqual({ quarterly: 1.05, ttm: 1.06 });
    expect(r.reportLabel).toBe("2025 PUE Yearly Report");
  });
});

describe("resolveSite — question phrasing lands on the served campus", () => {
  it("city aliases resolve", () => {
    expect(resolveSite("What is the PUE at Council Bluffs?")?.name).toBe("Council Bluffs, Iowa");
    expect(resolveSite("rack inlet in Ashburn")?.name).toBe("Loudoun County, Virginia");
    expect(resolveSite("Pryor OK facility")?.name).toBe("Mayes County, Oklahoma");
    expect(resolveSite("Changua County Taiwan")?.name).toBe("Changhua County, Taiwan"); // the page's own spelling
  });

  it("(2nd facility) suffixes match their own row", () => {
    const r = resolveSite("Council Bluffs 2nd facility telemetry");
    expect(r?.name).toBe("Council Bluffs, Iowa (2nd facility)");
    expect(resolveSite("Council Bluffs, Iowa")?.name).toBe("Council Bluffs, Iowa");
  });

  it("an unknown site does not resolve", () => {
    expect(resolveSite("the moon")).toBeNull();
  });
});

describe("assessCooling — ASHRAE A1 boundaries", () => {
  it("below allowable cold / recommended / allowable band / hot", () => {
    expect(assessCooling(14).state).toBe("below_recommended_envelope_cold");
    expect(assessCooling(22).state).toBe("within_recommended_envelope");
    expect(assessCooling(27).state).toBe("within_recommended_envelope");
    expect(assessCooling(30).state).toBe("above_recommended_within_allowable");
    expect(assessCooling(33).state).toBe("above_allowable_envelope_hot");
  });
});

describe("answerDcTel — live reads with honest degradation", () => {
  beforeEach(() => {
    __setDcTelTransportForTests((url) => {
      if (url.startsWith("https://datacenters.google/efficiency/")) {
        return { status: 200, text: PUE_HTML };
      }
      if (url.includes("api.open-meteo.com")) {
        return { status: 200, text: WX(19.4, 63) };
      }
      return null;
    });
  });
  afterEach(() => __setDcTelTransportForTests(null));

  it("answers with the operator's verbatim row plus the ambient reading", async () => {
    const a = await answerDcTel({ name: "Council Bluffs, Iowa", query: "" });
    expect(a.verdict).toBe("answered");
    expect(a.label).toBe("telemetry_reported");
    expect(a.verified).toBe(true);
    expect(a.pue_quarterly).toBe(1.12);
    expect(a.pue_ttm).toBe(1.11);
    expect(a.pue_fleet_ttm).toBe(1.09);
    expect(a.ambient_temp_c).toBe(19.4);
    expect(a.cooling_state).toBe("within_recommended_envelope");
    expect(a.rack_inlet_temp_c).toBeNull();
    expect(a.power_draw_kw).toBeNull();
    expect(a.backup_generator_state).toBeNull();
    expect(a.summary).toContain("Council Bluffs, Iowa");
    expect(a.summary).toContain("not published");
    expect(a.reason).toContain("quoted verbatim");
    expect(a.sources.length).toBeGreaterThan(0);
  });

  it("an unknown site is site_not_in_index with the served list — never a guess", async () => {
    const a = await answerDcTel({ name: "Area 51 Datacenter", query: "" });
    expect(a.verdict).toBe("site_not_in_index");
    expect(a.label).toBe("site_not_in_index");
    expect(a.pue_ttm).toBeNull();
    expect(a.reason).toContain("served sites:");
  });

  it("a failed report read is upstream_error with every scored field null", async () => {
    __setDcTelTransportForTests((url) =>
      url.startsWith("https://datacenters.google/efficiency/") ? { status: 503, text: "down" } : { status: 200, text: WX(20, 50) },
    );
    const a = await answerDcTel({ name: "Dublin, Ireland", query: "" });
    expect(a.verdict).toBe("upstream_error");
    expect(a.label).toBeNull();
    expect(a.pue_ttm).toBeNull();
    expect(a.pue_quarterly).toBeNull();
    expect(a.reason).toContain("no telemetry is guessed");
  });

  it("weather failure degrades only the ambient — the PUE still answers", async () => {
    __setDcTelTransportForTests((url) =>
      url.startsWith("https://datacenters.google/efficiency/") ? { status: 200, text: PUE_HTML } : null,
    );
    const a = await answerDcTel({ name: "Council Bluffs, Iowa", query: "" });
    expect(a.verdict).toBe("answered");
    expect(a.pue_ttm).toBe(1.11);
    expect(a.ambient_temp_c).toBeNull();
    expect(a.cooling_state).toBeNull();
    expect(a.confidence).toBe(0.78);
  });

  it("a campus the report no longer prints is pue_unavailable, with fleet still served", async () => {
    __setDcTelTransportForTests((url) =>
      url.startsWith("https://datacenters.google/efficiency/")
        ? { status: 200, text: PUE_HTML.replace(/Council Bluffs, Iowa<\/td><td>1\.12<\/td><td>1\.11<\/td>/, "Council Bluffs, Iowa (3rd facility)</td><td>1.05</td><td>1.06</td>") }
        : { status: 200, text: WX(20, 50) },
    );
    const a = await answerDcTel({ name: "Council Bluffs, Iowa", query: "" });
    expect(a.verdict).toBe("pue_unavailable");
    expect(a.label).toBe("pue_unavailable");
    expect(a.pue_ttm).toBeNull();
    expect(a.pue_fleet_ttm).toBe(1.09);
  });
});
