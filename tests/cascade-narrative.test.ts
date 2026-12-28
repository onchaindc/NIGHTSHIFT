/**
 * Hermetic tests for the Cascade seven-step brief, the scenario layer on
 * dynamic runs, and the honest map anchors (src/lib/cascade/discovery-view.ts
 * + src/lib/cascade/circumstances.ts anchors).
 *
 * The founder brief's experience flow: what is happening → who is affected →
 * consequences and losses → how it could reach you → what could happen next
 * (best/baseline/worst with visible, switchable assumptions) → how the
 * intelligence was obtained → what to watch. Every narrative line must trace
 * to the run's own receipts or the user's own words; scenarios assign NO
 * probability; an unstated location must pin as DECLARED unknown, never be
 * geolocated or dropped in the sea. All pure — no I/O, no React, no network.
 */

import { describe, expect, it } from "vitest";
import { assumptionActive, narrativeFromRun, scenariosFromRun } from "@/lib/cascade/discovery-view";
import { circumstanceAnchor, parseCircumstances } from "@/lib/cascade/circumstances";
import { project } from "@/lib/cascade/cascade-ui";
import type { EngineRun } from "@/lib/cascade/engine";

/** A minimal receipted run assembled by hand — the exact shape the engine
 *  returns, with the flagship live-run material from 28 Dec 2026. */
function fakeRun(): EngineRun {
  return {
    seedFinding: "I sell strawberries at a roadside stand in Western Australia. I deliver orders with Australia Post and take card payments.",
    incidentId: null,
    mode: "circumstances",
    circumstances: parseCircumstances(
      "I sell strawberries at a roadside stand in Western Australia. I deliver orders with Australia Post and take card payments.",
    ),
    bridges: [
      {
        from: "Woolworths",
        to: "strawberries",
        toKind: "product",
        viaNodeId: "q2",
        note: "A receipted report names both Woolworths and strawberries. If Woolworths's disruption moves strawberries supply, demand or prices, the effect could reach you through that dependency — a possible ripple, not a measured fact.",
      },
    ],
    followUps: ["Do you take card payments, cash, or both?"],
    startedAt: "2026-12-28T12:00:00Z",
    finishedAt: "2026-12-28T12:00:05Z",
    killSwitch: false,
    dryRun: false,
    budget: { capUsd: 0.1, spentUsd: 0, capSource: "default" },
    asks: [
      { question: "What new public reporting exists about strawberries supply and prices in Western Australia?", minerSlug: "nightshift-newsmonitor", minerId: null, intent: "NEWS_SEARCH_GENERAL", rail: "free", status: "confirmed", costUsd: 0 },
      { question: "What new public reporting exists about Australia Post?", minerSlug: "nightshift-newsmonitor", minerId: null, intent: "NEWS_SEARCH_GENERAL", rail: "free", status: "confirmed", costUsd: 0 },
    ],
    nodes: [
      { id: "seed", depth: 0, kind: "seed", label: "I sell strawberries…", question: null, minerSlug: null, minerId: null, intent: null, status: "confirmed", source: null, date: null, receipt: null },
      {
        id: "q1", depth: 1, kind: "followup",
        label: "What new public reporting exists about strawberries supply and prices in Western Australia?",
        question: "What new public reporting exists about strawberries supply and prices in Western Australia?",
        minerSlug: "nightshift-newsmonitor", minerId: null, intent: "NEWS_SEARCH_GENERAL",
        status: "confirmed", source: "Fruit piles up at Perth's biggest market as Woolworths falters", date: "2026-12-28T12:00:02Z",
        receipt: { httpStatus: 200, verdict: "found", confidence: 0.7, source: "Fruit piles up at Perth's biggest market as Woolworths falters", retrievedAt: "2026-12-28T12:00:02Z", costUsd: 0, rail: "free" },
        answerExcerpt: "Fruit piles up at Perth's biggest market as Woolworths supply chain falters. Losses estimated at A$180m; prices up 4.2%.",
        figures: [{ kind: "amount", text: "A$180m" }, { kind: "percent", text: "4.2%" }],
        why: "You sell strawberries — supply gluts or shortages move what you earn.",
      },
      {
        id: "q2", depth: 1, kind: "followup",
        label: "What new public reporting exists about Australia Post?",
        question: "What new public reporting exists about Australia Post?",
        minerSlug: "nightshift-newsmonitor", minerId: null, intent: "NEWS_SEARCH_GENERAL",
        status: "unknown", source: null, date: null,
        receipt: { httpStatus: null, verdict: null, confidence: null, source: null, retrievedAt: null, costUsd: null, rail: "free" },
        answerExcerpt: null,
        why: "You rely on Australia Post — if something disrupts it, it reaches you through that dependency.",
      },
    ],
    edges: [
      { from: "seed", to: "q1", relation: "asks", question: "What new public reporting exists about strawberries supply and prices in Western Australia?", minerSlug: "nightshift-newsmonitor", minerId: null, rail: "free", receipt: null },
      { from: "seed", to: "q2", relation: "asks", question: "What new public reporting exists about Australia Post?", minerSlug: "nightshift-newsmonitor", minerId: null, rail: "free", receipt: null },
    ],
    notes: [],
  };
}

describe("the seven-step brief", () => {
  it("produces exactly the founder's seven steps, in order", () => {
    const steps = narrativeFromRun(fakeRun(), fakeRun().bridges, fakeRun().circumstances);
    expect(steps.map((s) => s.id)).toEqual(["happening", "affected", "losses", "you", "next", "obtained", "watch"]);
  });

  it("step 1 reports only receipted material with dates and the seed", () => {
    const [happening] = narrativeFromRun(fakeRun());
    expect(happening.lines.some((l) => l.text.includes("You asked about"))).toBe(true);
    const fact = happening.lines.find((l) => l.kind === "fact");
    expect(fact).toBeDefined();
    expect(fact!.text).toContain("Receipted 2026-12-28");
    expect(fact!.nodeId).toBe("q1");
  });

  it("step 3 quantifies ONLY from receipted figures and says so when there are none", () => {
    const steps = narrativeFromRun(fakeRun());
    const losses = steps.find((s) => s.id === "losses")!;
    expect(losses.lines.some((l) => l.text.startsWith("A$180m"))).toBe(true);
    expect(losses.lines.some((l) => l.text.startsWith("4.2%"))).toBe(true);
    // a run with no figures must declare the gap, never invent one
    const bare = fakeRun();
    delete bare.nodes[1].figures;
    const lossesBare = narrativeFromRun(bare).find((s) => s.id === "losses")!;
    expect(lossesBare.lines.some((l) => l.kind === "unknown" && l.text.includes("No receipted answer"))).toBe(true);
  });

  it("step 4 carries the ripple as 'possible', never causal, and links the receipt", () => {
    const steps = narrativeFromRun(fakeRun(), fakeRun().bridges, fakeRun().circumstances);
    const you = steps.find((s) => s.id === "you")!;
    const ripple = you.lines.find((l) => l.kind === "possible");
    expect(ripple).toBeDefined();
    expect(ripple!.text).toContain("Woolworths → strawberries");
    expect(ripple!.nodeId).toBe("q2");
  });

  it("step 4 declares the unknown location honestly instead of guessing", () => {
    const run = fakeRun();
    run.circumstances = parseCircumstances("I sell strawberries at a roadside stand.");
    const steps = narrativeFromRun(run, run.bridges, run.circumstances);
    const you = steps.find((s) => s.id === "you")!;
    expect(you.lines.some((l) => l.kind === "unknown" && l.text.includes("did not say where"))).toBe(true);
  });

  it("step 6 attributes every receipted ask: miner, verdict, confidence, rail, cost", () => {
    const steps = narrativeFromRun(fakeRun());
    const obtained = steps.find((s) => s.id === "obtained")!;
    expect(obtained.lines.some((l) => l.text.includes("2 question(s) went to real Telegraph miners"))).toBe(true);
    const perAsk = obtained.lines.filter((l) => l.nodeId === "q1");
    expect(perAsk.some((l) => l.text.includes("nightshift-newsmonitor") && l.text.includes("verdict found"))).toBe(true);
  });

  it("step 7 lists unknowns as open questions, not facts", () => {
    const steps = narrativeFromRun(fakeRun());
    const watch = steps.find((s) => s.id === "watch")!;
    const unknown = watch.lines.find((l) => l.kind === "unknown");
    expect(unknown).toBeDefined();
    expect(unknown!.text).toContain("Australia Post");
    expect(unknown!.text).toMatch(/stays an open question/i);
  });
});

describe("scenarios on dynamic runs — assumption sets, never probabilities", () => {
  it("defaults: best disables ripples, baseline and worst enable them", () => {
    const run = fakeRun();
    for (const scenario of ["best", "baseline", "worst"] as const) {
      const view = scenariosFromRun(run, scenario);
      expect(view.assumptions.length).toBeGreaterThanOrEqual(1);
      expect(view.assumptions[0].defaultOn).toBe(scenario !== "best");
    }
  });

  it("worst adds the propagation assumption and continuations are labelled modelled", () => {
    const view = scenariosFromRun(fakeRun(), "worst");
    expect(view.assumptions.some((a) => a.id === "worst:propagation")).toBe(true);
    for (const a of view.assumptions) {
      if (a.id === "worst:propagation") continue;
      expect(a.continuation).toMatch(/Modelled narrative, not a measured fact/);
    }
  });

  it("no probability anywhere in a scenario view", () => {
    const run = fakeRun();
    for (const scenario of ["best", "baseline", "worst"] as const) {
      const view = scenariosFromRun(run, scenario);
      const dump = JSON.stringify(view).toLowerCase();
      expect(dump).not.toMatch(/probability|likelihood|p=\d/);
    }
  });

  it("user overrides win over scenario defaults", () => {
    const run = fakeRun();
    const best = scenariosFromRun(run, "best");
    const key = best.assumptions[0].id;
    expect(assumptionActive(best, key, {})).toBe(false);
    expect(assumptionActive(best, key, { [key]: true })).toBe(true);
    const worst = scenariosFromRun(run, "worst");
    expect(assumptionActive(worst, key, { [key]: false })).toBe(false);
  });

  it("assumption ids match bridge from→to pairs so the map can draw them", () => {
    const run = fakeRun();
    const view = scenariosFromRun(run, "baseline");
    const bridgeKey = `${run.bridges![0].from.toLowerCase()}→${run.bridges![0].to.toLowerCase()}`;
    expect(view.assumptions.some((a) => a.id === bridgeKey)).toBe(true);
  });
});

describe("honest map anchors for circumstances", () => {
  it("a named city wins over a named state ('Perth' beats 'Western Australia')", () => {
    const profile = parseCircumstances("I sell strawberries at a roadside stall in Perth, Western Australia.");
    const a = circumstanceAnchor(profile);
    expect(a.place).toBe("Perth");
    expect(a.declaredUnknown).toBe(false);
    expect(a.lat).toBeCloseTo(-31.95, 1);
    expect(a.lng).toBeCloseTo(115.86, 1);
    // and it must land ON the map canvas, not in the sea
    const p = project(a.lng, a.lat);
    expect(p.x).toBeGreaterThan(0);
    expect(p.y).toBeGreaterThan(0);
  });

  it("a stated state anchors at its real centroid inside the canvas", () => {
    const profile = parseCircumstances("I sell strawberries at a roadside stand in Western Australia.");
    const a = circumstanceAnchor(profile);
    expect(a.place).toBe("Western Australia");
    const p = project(a.lng, a.lat);
    expect(p.x).toBeGreaterThan(0);
    expect(p.y).toBeGreaterThan(0);
  });

  it("an unstated location pins as DECLARED unknown at the offshore marker", () => {
    const profile = parseCircumstances("I sell strawberries at a roadside stand.");
    const a = circumstanceAnchor(profile);
    expect(a.place).toBeNull();
    expect(a.declaredUnknown).toBe(true);
    // the declared-unknown pin is still inside the drawable canvas
    const p = project(a.lng, a.lat);
    expect(p.x).toBeGreaterThanOrEqual(0);
    expect(p.y).toBeGreaterThanOrEqual(0);
  });

  it("a truck driver's route endpoints anchor the corridor", () => {
    const profile = parseCircumstances("I'm a truck driver operating between Sydney and Melbourne.");
    const a = circumstanceAnchor(profile);
    expect(a.declaredUnknown).toBe(false);
    expect(["Sydney", "Melbourne"]).toContain(a.place);
  });
});
