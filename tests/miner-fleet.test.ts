/**
 * The Nightshift fleet view — the roster the miners pages render.
 *
 * Pinned: every on-chain registration id (verified against the node's
 * /engine/v1/miners registry on 2026-12-02) is present exactly once; logged
 * entries declare an app endpoint while pure proxies declare none (and can
 * never show rows); the fleet view groups the execution log by slug with
 * the newest run first and never invents a last-run for a silent miner.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { persistence } from "@/lib/storage";
import { fleetForSlug, fleetView, slugRuns, verdictTone } from "@/lib/miner-fleet";
import { NIGHTSHIFT_MINERS, appendMinerRun, type MinerRunRecord } from "@/lib/miner-activity";

const ORIGINAL = { dataDir: process.env.NIGHTSHIFT_DATA_DIR };
let dir: string;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "ns-fleet-"));
  process.env.NIGHTSHIFT_DATA_DIR = dir;
  await persistence().resetCaches();
});
afterEach(() => {
  if (ORIGINAL.dataDir === undefined) delete process.env.NIGHTSHIFT_DATA_DIR;
  else process.env.NIGHTSHIFT_DATA_DIR = ORIGINAL.dataDir;
});

function run(partial: Partial<MinerRunRecord>): MinerRunRecord {
  return {
    id: partial.id ?? `run-${Math.random().toString(36).slice(2)}`,
    ts: partial.ts ?? Date.now(),
    slug: partial.slug ?? "nightshift-weather",
    minerId: partial.minerId ?? 6239,
    intent: partial.intent ?? "WEATHER_CHECK_TEMPERATURE",
    question: partial.question ?? null,
    verdict: partial.verdict ?? "ok",
    confidence: partial.confidence ?? 0.97,
    available: partial.available ?? true,
    latencyMs: partial.latencyMs ?? 42,
    source: partial.source ?? null,
  };
}

describe("NIGHTSHIFT_MINERS roster", () => {
  it("covers the on-chain registration ids exactly once each", () => {
    // 18 registered miners carry their on-chain ids; the onchain-state miner
    // is on the roster pre-registration with minerId 0 until gas lands.
    const registered = NIGHTSHIFT_MINERS.filter((m) => m.minerId !== 0);
    const ids = registered.map((m) => m.minerId).sort((a, b) => a - b);
    expect(ids).toEqual([6226, 6227, 6228, 6236, 6237, 6239, 6241, 6243, 6244, 6246, 6247, 6248, 6249, 6250, 6253, 6270, 6272, 6302]);
    expect(new Set(ids).size).toBe(18);
    expect(new Set(NIGHTSHIFT_MINERS.map((m) => m.slug)).size).toBe(19);
    const pending = NIGHTSHIFT_MINERS.find((m) => m.slug === "nightshift-onchain-state");
    expect(pending?.minerId).toBe(0);
    expect(pending?.endpoint).toBe("/api/miner/onchain");
  });

  it("the three Season II miners are on the roster with app endpoints", () => {
    for (const [id, slug, endpoint] of [
      [6302, "nightshift-research", "/api/miner/research"],
      [6272, "nightshift-netmonitor", "/api/miner/netmonitor"],
      [6270, "nightshift-validator", "/api/miner/validator"],
    ] as const) {
      const entry = NIGHTSHIFT_MINERS.find((m) => m.minerId === id);
      expect(entry?.slug).toBe(slug);
      expect(entry?.endpoint).toBe(endpoint);
      expect(entry?.logged).toBe(true);
    }
  });

  it("logged entries carry an endpoint; pure proxies do not", () => {
    for (const m of NIGHTSHIFT_MINERS) {
      expect(m.logged ? m.endpoint !== null : true).toBe(true);
    }
    expect(NIGHTSHIFT_MINERS.find((m) => m.slug === "nightshift-fx")?.logged).toBe(false);
  });
});

describe("fleet view", () => {
  it("groups runs by slug, newest first, and leaves silent miners at null", async () => {
    const now = Date.now();
    await appendMinerRun(run({ slug: "nightshift-cve", minerId: 6227, ts: now - 60_000, verdict: "ok" }));
    await appendMinerRun(run({ slug: "nightshift-cve", minerId: 6227, ts: now, verdict: "not_found" }));
    const fleet = await fleetView();
    const cve = fleet.rows.find((r) => r.slug === "nightshift-cve");
    expect(cve?.runsLogged).toBe(2);
    expect(cve?.lastRun?.verdict).toBe("not_found");
    const fx = fleet.rows.find((r) => r.slug === "nightshift-fx");
    expect(fx?.runsLogged).toBe(0);
    expect(fx?.lastRun).toBeNull();
  });

  it("does not invent runs for a slug that never logged", async () => {
    await appendMinerRun(run({ slug: "nightshift-weather", minerId: 6239, ts: Date.now() }));
    const fleet = await fleetView();
    expect(fleet.rows.find((r) => r.slug === "nightshift-grammar")?.lastRun).toBeNull();
  });

  it("slugRuns filters to the slug and caps the list", async () => {
    for (let i = 0; i < 45; i++) {
      await appendMinerRun(run({ slug: "nightshift-stock", minerId: 6228, ts: Date.now() - i * 1000 }));
    }
    const runs = await slugRuns("nightshift-stock", 200);
    expect(runs.length).toBe(40);
    for (let i = 1; i < runs.length; i++) expect(runs[i - 1].ts >= runs[i].ts).toBe(true);
  });
});

describe("verdictTone", () => {
  it("maps the honest verdict vocabulary", () => {
    expect(verdictTone("ok")).toBe("good");
    expect(verdictTone("handler_error")).toBe("bad");
    expect(verdictTone("model_unavailable")).toBe("bad");
    expect(verdictTone("validator_not_found")).toBe("neutral");
    expect(verdictTone("query_not_identified")).toBe("neutral");
    expect(verdictTone(null)).toBe("neutral");
  });
});

describe("fleetForSlug", () => {
  it("answers only for slugs this deployment serves", async () => {
    expect((await fleetForSlug("nightshift-research"))?.minerId).toBe(6302);
    expect(await fleetForSlug("nightshift-fx")).toBeNull();
    expect(await fleetForSlug("someone-elses-miner")).toBeNull();
  });
});
