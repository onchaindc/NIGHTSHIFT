import { describe, expect, it } from "vitest";

import { incidentById, INCIDENTS, SIM_TARGETS, BACKTEST_PREDICTIONS } from "@/lib/cascade/incidents";
import { AU_STATES, FIT_VIEWBOX, OCEAN_VIEWBOX } from "@/lib/cascade/australia-geo";
import {
  calibrationSet,
  detonate,
  exportBrief,
  footprintExposure,
  HORIZONS,
  project,
  replayAt,
  replaySteps,
} from "@/lib/cascade/cascade-ui";

describe("cascade map geometry", () => {
  it("carries real state geometry inside the ocean space", () => {
    expect(AU_STATES.length).toBeGreaterThanOrEqual(8);
    const codes = AU_STATES.map((s) => s.code);
    for (const c of ["WA", "SA", "NSW", "QLD", "VIC", "TAS", "NT"]) expect(codes).toContain(c);
    for (const s of AU_STATES) {
      for (const m of s.path.matchAll(/-?\d+\.?\d*,-?\d+\.?\d*/g)) {
        const [x, y] = m[0].split(",").map(Number);
        expect(x, s.code).toBeGreaterThan(-60);
        expect(x, s.code).toBeLessThan(1060);
        expect(y, s.code).toBeGreaterThan(-60);
        expect(y, s.code).toBeLessThan(900);
      }
    }
    expect(FIT_VIEWBOX.width).toBeGreaterThan(700);
    expect(FIT_VIEWBOX.height).toBeGreaterThan(600);
    expect(OCEAN_VIEWBOX.width).toBe(1000);
  });

  it("keeps every seeded node on the map canvas", () => {
    for (const incident of INCIDENTS) {
      for (const node of incident.nodes) {
        const p = project(node.lng, node.lat);
        expect(p.x, `${incident.id}/${node.id}`).toBeGreaterThan(-10);
        expect(p.x, `${incident.id}/${node.id}`).toBeLessThan(1010);
        expect(p.y, `${incident.id}/${node.id}`).toBeGreaterThan(-10);
        expect(p.y, `${incident.id}/${node.id}`).toBeLessThan(940);
      }
    }
  });
});

describe("cascade projection", () => {
  it("places Sydney right of Perth and below Brisbane", () => {
    const syd = project(151.21, -33.87);
    const per = project(115.86, -31.95);
    const bri = project(153.03, -27.47);
    expect(syd.x).toBeGreaterThan(per.x);
    expect(syd.y).toBeGreaterThan(bri.y);
  });
});

describe("replay — knowledge at time T (req 4.8/4.9)", () => {
  const medibank = incidentById("medibank-2022")!;

  it("never shows later evidence than the requested time", () => {
    const view = replayAt(medibank, "2022-10-20");
    const labels = view.nodes.map((n) => n.id);
    expect(labels).toContain("mb-origin");
    expect(labels).not.toContain("mb-darkweb"); // published from 2022-11-09
    expect(labels).not.toContain("mb-oaic"); // proceedings from 2024-06-05
    expect(labels).not.toContain("mb-settlement"); // 2026-04-03
  });

  it("shows the full record once time reaches the evidence", () => {
    const view = replayAt(medibank, "2026-12-01");
    const labels = view.nodes.map((n) => n.id);
    expect(labels).toContain("mb-oaic");
    expect(labels).toContain("mb-settlement");
    expect(view.timeline.some((t) => t.headline.includes("A$250M"))).toBe(true);
  });

  it("summarises what was known", () => {
    const early = replayAt(medibank, "2022-10-13");
    expect(early.knownSummary).toContain("Latest development");
  });

  it("exposes slider steps", () => {
    expect(replaySteps(medibank).length).toBe(medibank.timeline.length);
  });
});

describe("detonate — hypothetical disruption (req 4.8)", () => {
  it("simulates the prototype's AWS Sydney target with depth bound by horizon", () => {
    const aws = SIM_TARGETS[0];
    const d24 = detonate(undefined, aws, 24, "baseline");
    const d720 = detonate(undefined, aws, 720, "baseline");
    expect(d24.simulation).toBe(true);
    expect(d24.depth).toBe(2);
    expect(d720.depth).toBe(4);
    expect(d720.nodes.length).toBeGreaterThan(d24.nodes.length);
    expect(d24.disclaimer).toContain("SIMULATION");
  });

  it("scenario choice materially changes the cascade (founder requirement)", () => {
    const ww = incidentById("woolworths-2026")!;
    const base = detonate(ww, ww.detonatable!, 168, "baseline");
    const worst = detonate(ww, ww.detonatable!, 168, "worst");
    const best = detonate(ww, ww.detonatable!, 168, "best");
    const nodeCount = (d: ReturnType<typeof detonate>) => d.nodes.length;
    expect(nodeCount(worst)).toBe(nodeCount(base)); // same tree shape…
    const pBase = base.nodes.find((n) => n.id === "sim-ww-online")!.probability;
    const pWorst = worst.nodes.find((n) => n.id === "sim-ww-online")!.probability;
    const pBest = best.nodes.find((n) => n.id === "sim-ww-online")!.probability;
    expect(pWorst).toBeGreaterThan(pBase);
    expect(pBest).toBeLessThan(pBase);
  });

  it("every simulated node carries derived probability + assumptions, and stays out of confirmed facts", () => {
    const d = detonate(undefined, SIM_TARGETS[1], 720, "worst");
    for (const n of d.nodes) {
      expect(n.probability).toBeGreaterThanOrEqual(0.02);
      expect(n.probability).toBeLessThanOrEqual(0.97);
      expect((n.assumptions ?? []).length).toBeGreaterThan(0);
      expect(n.evidence[0].source.name).toContain("simulation");
    }
    expect(d.assumptions.some((a) => a.includes("explicit model choices"))).toBe(true);
  });

  it("horizon scaling is explicit", () => {
    expect(HORIZONS[168].exposure).toBeGreaterThan(HORIZONS[24].exposure);
  });
});

describe("my footprint — enterprise exposure (req 4.10)", () => {
  it("matches a retail profile through dependencies and sectors", () => {
    const res = footprintExposure({
      name: "Retailer",
      sectors: ["retail"],
      dependencies: ["supermarket supply chain", "loyalty marketing platforms"],
      regions: ["VIC"],
    });
    const ids = res.exposures.map((e) => e.incidentId);
    expect(ids).toContain("woolworths-2026");
    expect(ids).toContain("yotpo-2026");
    const via = res.exposures.find((e) => e.incidentId === "woolworths-2026")!;
    expect(via.level).toBe("indirect");
    expect(via.via.join(" ")).toContain("supermarket supply chain");
    expect(via.whatChanged.length).toBeGreaterThan(0);
    expect(via.needsInvestigation.length).toBeGreaterThan(0);
  });

  it("matches a government profile on identity-document dependencies", () => {
    const res = footprintExposure({ name: "Gov", sectors: ["government"], dependencies: ["identity documents"], regions: ["ACT"] });
    expect(res.exposures.map((e) => e.incidentId)).toContain("optus-2022");
  });

  it("returns nothing for an unrelated profile — no invented exposure", () => {
    const res = footprintExposure({ name: "Unrelated", sectors: ["mining"], dependencies: ["submarine cables"], regions: [] });
    expect(res.exposures).toHaveLength(0);
  });
});

describe("calibration (req 4.9) — Brier over the backtest set", () => {
  it("scores the documented outcomes correctly", () => {
    const calib = calibrationSet();
    expect(calib.items).toHaveLength(BACKTEST_PREDICTIONS.length);
    // items[0]: p=0.6 on "settle by end-2026" — the widely-reported "settled
    // A$250M (Apr 2026)" claim was debunked (that figure is APRA's capital
    // requirement; the consolidated actions remain before the Supreme Court
    // of Victoria), so the outcome is INCORRECT: (0.6 − 0)² = 0.36.
    expect(calib.items[0].brier).toBeCloseTo(0.36, 4);
    expect(calib.items[2].brier).toBeCloseTo(0.2025, 4); // p=0.55, correct
    expect(calib.meanBrier).not.toBeNull();
    expect(calib.meanBrier!).toBeGreaterThanOrEqual(0);
    expect(calib.meanBrier!).toBeLessThanOrEqual(1);
    expect(calib.note).toContain("NOT predictions the live system issued");
  });

  it("the Medibank settlement record reflects the verified court status, not the debunked claim", () => {
    const settlement = incidentById("medibank-2022")!.nodes.find((n) => n.id === "mb-settlement")!;
    expect(settlement.label).toContain("NO settlement");
    expect(settlement.evidence.some((e) => e.source.url.includes("supremecourt.vic.gov.au"))).toBe(true);
    expect(BACKTEST_PREDICTIONS[0].outcome).toBe("incorrect");
  });
});

describe("quality rules — no fabrication anywhere in the seed", () => {
  it("every confirmed node has at least one sourced evidence item with url and date", () => {
    for (const incident of INCIDENTS) {
      for (const node of incident.nodes) {
        if (node.status !== "confirmed") continue;
        const sourced = node.evidence.filter((e) => e.source.url && e.source.date && e.kind !== "open-question");
        expect(sourced.length, `${incident.id}/${node.id}`).toBeGreaterThan(0);
      }
    }
  });

  it("open-question nodes never carry confirmed evidence", () => {
    for (const incident of INCIDENTS) {
      for (const node of incident.nodes) {
        if (node.status === "unknown") {
          expect(node.evidence.some((e) => e.kind === "confirmed")).toBe(false);
        }
      }
    }
  });

  it("every edge that is not open/modelled carries a source", () => {
    for (const incident of INCIDENTS) {
      for (const edge of incident.edges) {
        if (edge.status === "confirmed" || edge.status === "reported") {
          expect(edge.source?.url, `${incident.id}: ${edge.from}->${edge.to}`).toBeTruthy();
        }
      }
    }
  });
});

describe("exported evidence brief", () => {
  it("is dated, carries sources and contains no undefined/NaN", () => {
    const ww = incidentById("woolworths-2026")!;
    const sim = detonate(ww, ww.detonatable!, 24, "baseline");
    const md = exportBrief(ww, { mode: "detonate", sim });
    expect(md).toContain("# Cascade — Dated Evidence Brief");
    expect(md).toContain("Generated: 20");
    expect(md).toContain("https://www.reuters.com");
    expect(md).toContain("## Open questions");
    expect(md).toContain("SIM p=");
    expect(md).not.toContain("undefined");
    expect(md).not.toContain("NaN");
  });
});
