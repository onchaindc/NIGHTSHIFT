/**
 * Tests for the Cascade discovery-view bridge (src/lib/cascade/discovery-view.ts):
 * the run→map projection, the edge-list JSON export and the incident seed
 * prefill. Pure functions — no network, no stubs needed beyond a canned
 * EngineRun shaped exactly like the engine returns.
 */

import { describe, expect, it } from "vitest";

import { discoveryViewFromRun, engineRunJson, seedFromIncident } from "@/lib/cascade/discovery-view";
import type { EngineRun } from "@/lib/cascade/engine";
import { INCIDENTS } from "@/lib/cascade/incidents";

const ANCHOR = { x: 500, y: 400 };

function fakeRun(): EngineRun {
  const receipt = (rail: "free" | "paid", verdict: string | null) => ({
    httpStatus: 200, verdict, confidence: 0.9, source: verdict ? "stub source" : null,
    retrievedAt: "2026-12-28T00:00:00.000Z", costUsd: rail === "paid" ? 0.01 : 0, rail,
  });
  return {
    seedFinding: "Woolworths lost about A$180m in sales, 8 to 13 Dec 2026",
    incidentId: "woolworths-2026",
    startedAt: "2026-12-28T00:00:00.000Z",
    finishedAt: "2026-12-28T00:00:04.000Z",
    killSwitch: false,
    dryRun: false,
    budget: { capUsd: 0.1, spentUsd: 0.01, capSource: "default" },
    asks: [
      { question: "q1", minerSlug: "nightshift-newsmonitor", minerId: null, intent: "NEWS_SEARCH_GENERAL", rail: "free", status: "confirmed", costUsd: 0 },
      { question: "q2", minerSlug: "nightshift-fingerprint", minerId: null, intent: "INFRASTRUCTURE_FINGERPRINT", rail: "free", status: "exposed", costUsd: 0 },
      { question: "q3", minerSlug: "osuwon-footing", minerId: "7039", intent: "DNS_RECORD_LOOKUP_GENERAL", rail: "paid", status: "unknown", costUsd: 0.01 },
    ],
    nodes: [
      { id: "seed", depth: 0, kind: "seed", label: "seed finding", question: null, minerSlug: null, minerId: null, intent: null, status: "confirmed", source: null, date: null, receipt: null },
      { id: "q1", depth: 1, kind: "followup", label: "q1", question: "What new public reporting exists?", minerSlug: "nightshift-newsmonitor", minerId: null, intent: "NEWS_SEARCH_GENERAL", status: "confirmed", source: "stub source", date: "2026-12-28T00:00:00.000Z", receipt: receipt("free", "monitored") },
      { id: "q2", depth: 1, kind: "followup", label: "q2", question: "What does the fingerprint show?", minerSlug: "nightshift-fingerprint", minerId: null, intent: "INFRASTRUCTURE_FINGERPRINT", status: "exposed", source: "stub source", date: "2026-12-28T00:00:01.000Z", receipt: receipt("free", "certificate_invalid") },
      { id: "q3", depth: 1, kind: "followup", label: "q3", question: "What do DNS records show?", minerSlug: "osuwon-footing", minerId: "7039", intent: "DNS_RECORD_LOOKUP_GENERAL", status: "unknown", source: "receipt 0xabc", date: "2026-12-28T00:00:02.000Z", receipt: receipt("paid", null) },
      { id: "q4", depth: 2, kind: "followup", label: "q4", question: "What new public reporting exists about Yotpo?", minerSlug: "nightshift-newsmonitor", minerId: null, intent: "NEWS_SEARCH_GENERAL", status: "estimate", source: "stub source", date: "2026-12-28T00:00:03.000Z", receipt: receipt("free", "estimate") },
    ],
    edges: [
      { from: "seed", to: "q1", relation: "asks", question: "q1", minerSlug: "nightshift-newsmonitor", minerId: null, rail: "free", receipt: receipt("free", "monitored") },
      { from: "seed", to: "q2", relation: "asks", question: "q2", minerSlug: "nightshift-fingerprint", minerId: null, rail: "free", receipt: receipt("free", "certificate_invalid") },
      { from: "seed", to: "q3", relation: "asks", question: "q3", minerSlug: "osuwon-footing", minerId: "7039", rail: "paid", receipt: receipt("paid", null) },
      { from: "q1", to: "q4", relation: "asks", question: "q4", minerSlug: "nightshift-newsmonitor", minerId: null, rail: "free", receipt: receipt("free", "estimate") },
    ],
    notes: [{ at: "2026-12-28T00:00:00.000Z", note: "stub note" }],
  };
}

describe("discoveryViewFromRun", () => {
  it("fans depth-1 nodes on the anchor's circle and depth-2 around their parent", () => {
    const view = discoveryViewFromRun(fakeRun(), ANCHOR);
    expect(view.nodes.length).toBe(5);
    const depth1 = view.nodes.filter((n) => n.depth === 1);
    for (const n of depth1) {
      const d = Math.hypot(n.x - ANCHOR.x, n.y - ANCHOR.y);
      expect(d).toBeCloseTo(74, 0);
    }
    const depth2 = view.nodes.filter((n) => n.depth === 2);
    expect(depth2.length).toBe(1);
    // The seed sits exactly on the anchor.
    const seed = view.nodes.find((n) => n.id === "seed")!;
    expect(seed.x).toBe(ANCHOR.x);
    expect(seed.y).toBe(ANCHOR.y);
  });

  it("carries statuses verbatim onto edges and never invents a probability field", () => {
    const view = discoveryViewFromRun(fakeRun(), ANCHOR);
    const byTo = Object.fromEntries(view.edges.map((e) => [e.to, e]));
    expect(byTo.q1.status).toBe("confirmed");
    expect(byTo.q2.status).toBe("exposed");
    expect(byTo.q3.status).toBe("unknown");
    expect(byTo.q3.rail).toBe("paid");
    expect(byTo.q4.status).toBe("estimate");
    const json = engineRunJson(fakeRun());
    expect(json).not.toMatch(/probability|"p":|confidence_score/);
  });

  it("summarises the run honestly: statuses, rails, spend, depth", () => {
    const view = discoveryViewFromRun(fakeRun(), ANCHOR);
    expect(view.summary).toMatchObject({
      asks: 3, confirmed: 1, estimate: 1, exposed: 1, unknown: 1,
      freeAsks: 2, paidAsks: 1, depth2: 1, spentUsd: 0.01, capUsd: 0.1,
    });
  });
});

describe("engineRunJson", () => {
  it("exports the edge list any map can draw: seed, budget, nodes, edges", () => {
    const parsed = JSON.parse(engineRunJson(fakeRun()));
    expect(parsed.seedFinding).toContain("Woolworths");
    expect(parsed.budget).toMatchObject({ capUsd: 0.1, spentUsd: 0.01 });
    expect(parsed.nodes.length).toBe(5);
    expect(parsed.edges.length).toBe(4);
    const node = parsed.nodes.find((n: { id: string }) => n.id === "q3");
    expect(node).toMatchObject({ status: "unknown", miner: "osuwon-footing", rail: "paid" });
    expect(node.receipt.costUsd).toBe(0.01);
    const edge = parsed.edges.find((e: { to: string }) => e.to === "q4");
    expect(edge.status).toBe("estimate");
  });
});

describe("seedFromIncident", () => {
  it("builds a 10..500-char seed from an incident's own verified substrate", () => {
    for (const incident of INCIDENTS.slice(0, 3)) {
      const seed = seedFromIncident(incident);
      expect(seed.length).toBeGreaterThanOrEqual(10);
      expect(seed.length).toBeLessThanOrEqual(500);
      expect(seed).not.toMatch(/\bundefined\b|\bNaN\b/);
    }
    const wool = seedFromIncident(INCIDENTS.find((i) => i.id === "woolworths-2026") ?? INCIDENTS[0]);
    expect(wool.toLowerCase()).toContain("woolworths");
  });
});
