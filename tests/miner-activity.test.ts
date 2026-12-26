import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest, NextResponse } from "next/server";

import { persistence } from "@/lib/storage";
import { NIGHTSHIFT_MINERS, minerRoute, type MinerRunRecord } from "@/lib/miner-activity";

/* The file backend with a fresh data dir per test — the same process-restart
   simulation the persistence tests use. */
const ORIGINAL = { dataDir: process.env.NIGHTSHIFT_DATA_DIR, sample: process.env.NIGHTSHIFT_MINER_LOG_SAMPLE };
let dir: string;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "ns-miner-runs-"));
  process.env.NIGHTSHIFT_DATA_DIR = dir;
  // These tests exercise the recording MECHANISM (every execution lands as a
  // row), so pin full recording: the sampling policy has its own suite in
  // neon-compute-cuts.test.ts. Without this, success rows are sampled and
  // these assertions would flap on the ids generated per run.
  process.env.NIGHTSHIFT_MINER_LOG_SAMPLE = "1";
  // persistence() is a process singleton: drop its in-memory caches so the
  // next read re-loads THIS test's fresh directory instead of the previous
  // test's rows.
  await persistence().resetCaches();
});
afterEach(() => {
  if (ORIGINAL.dataDir === undefined) delete process.env.NIGHTSHIFT_DATA_DIR;
  else process.env.NIGHTSHIFT_DATA_DIR = ORIGINAL.dataDir;
  if (ORIGINAL.sample === undefined) delete process.env.NIGHTSHIFT_MINER_LOG_SAMPLE;
  else process.env.NIGHTSHIFT_MINER_LOG_SAMPLE = ORIGINAL.sample;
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

describe("miner execution log (file backend)", () => {
  it("round-trips appended runs, newest first, honoring the limit", async () => {
    const store = persistence();
    await store.appendMinerRun(run({ ts: 1000, question: "temperature in Tokyo?" }));
    await store.appendMinerRun(run({ ts: 3000, slug: "nightshift-gas", minerId: 6250, intent: "GAS_PRICE_GENERAL" }));
    await store.appendMinerRun(run({ ts: 2000, verdict: "location_not_found", available: false, confidence: 0.6 }));

    const all = await store.listMinerRuns(50);
    expect(all.map((r) => r.ts)).toEqual([3000, 2000, 1000]);
    expect(all[1].verdict).toBe("location_not_found");
    expect(all[1].available).toBe(false);

    const bounded = await store.listMinerRuns(2);
    expect(bounded).toHaveLength(2);
    expect(bounded[0].ts).toBe(3000);
  });

  it("survives a process restart (cache reset re-reads the file)", async () => {
    const store = persistence();
    await store.appendMinerRun(run({ question: "who won the Arsenal game" }));
    await store.resetCaches();
    const rows = await store.listMinerRuns(10);
    expect(rows).toHaveLength(1);
    expect(rows[0].question).toBe("who won the Arsenal game");
  });
});

describe("minerRoute recording wrapper", () => {
  it("records one row per execution with the intent, verdict and question", async () => {
    const handler = minerRoute(
      { slug: "nightshift-weather", minerId: 6239, intents: ["WEATHER_CHECK_TEMPERATURE"] },
      async () =>
        NextResponse.json({
          available: true,
          verdict: "ok",
          confidence: 0.97,
          temperature_c: 13.7,
          answer: "It is currently 13.7°C in Tokyo.",
        }),
    );
    const req = new NextRequest("http://localhost/api/miner/weather?query=What%20is%20the%20temperature%20in%20Tokyo%3F");
    const res = await handler(req);
    expect(res.status).toBe(200);

    const rows = await persistence().listMinerRuns(10);
    expect(rows).toHaveLength(1);
    expect(rows[0].slug).toBe("nightshift-weather");
    expect(rows[0].minerId).toBe(6239);
    expect(rows[0].intent).toBe("WEATHER_CHECK_TEMPERATURE");
    expect(rows[0].verdict).toBe("ok");
    expect(rows[0].confidence).toBeCloseTo(0.97);
    expect(rows[0].question).toContain("temperature in Tokyo");
    expect(rows[0].latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("uses the response intent_hint when the miner serves several intents", async () => {
    const handler = minerRoute(
      { slug: "nightshift-sports", minerId: 6244, intents: ["SPORTS_SCORE_GENERAL", "GAME_RESULT_GENERAL"] },
      async () => NextResponse.json({ verdict: "ok", confidence: 0.96, intent_hint: "GAME_RESULT_GENERAL" }),
    );
    await handler(new NextRequest("http://localhost/api/miner/sports?query=who%20won%20the%20NBA%20game"));
    const rows = await persistence().listMinerRuns(10);
    expect(rows[0].intent).toBe("GAME_RESULT_GENERAL");
  });

  it("records handler_error and rethrows when the handler crashes", async () => {
    const handler = minerRoute(
      { slug: "nightshift-dns", minerId: 6253, intents: ["DNS_RECORD_LOOKUP_GENERAL"] },
      async () => {
        throw new Error("boom");
      },
    );
    await expect(handler(new NextRequest("http://localhost/api/miner/dns?domain=gmail.com"))).rejects.toThrow("boom");
    const rows = await persistence().listMinerRuns(10);
    expect(rows).toHaveLength(1);
    expect(rows[0].verdict).toBe("handler_error");
    expect(rows[0].available).toBe(false);
  });
});

describe("roster integrity", () => {
  it("covers the on-chain registration ids with unique slugs; only the pure proxy is unlogged", () => {
    expect(NIGHTSHIFT_MINERS).toHaveLength(19);
    const registered = NIGHTSHIFT_MINERS.filter((m) => m.minerId !== 0);
    const ids = registered.map((m) => m.minerId).sort((a, b) => a - b);
    expect(ids).toEqual([6226, 6227, 6228, 6236, 6237, 6239, 6241, 6243, 6244, 6246, 6247, 6248, 6249, 6250, 6253, 6270, 6272, 6302]);
    const slugs = new Set(NIGHTSHIFT_MINERS.map((m) => m.slug));
    expect(slugs.size).toBe(19);
    const unlogged = NIGHTSHIFT_MINERS.filter((m) => !m.logged);
    expect(unlogged.map((m) => m.slug)).toEqual(["nightshift-fx"]);
    expect(unlogged[0].endpoint).toBeNull();
  });
});
