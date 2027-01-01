/**
 * Beehive orchestration layer (step 1) — hermetic tests, no network.
 *
 * Contract under test:
 *  - the planner assigns only real NIGHTSHIFT miners that serve the matched
 *    live intent; simple tasks target 1-2 agents, hard tasks target 3-4;
 *  - no match or no fleet miner → an honest unavailable plan, never invented;
 *  - the runner records answered / refused / unavailable outcomes verbatim;
 *  - the verifier verdict maps honestly and an unreachable verifier is
 *    "unavailable", never "verified";
 *  - a run spends $0 (free keyless fleet only) and persists.
 */

import { describe, expect, it } from "vitest";

import type { NetworkIntent } from "@/lib/explorer/network";
import { fleetServesIntent, planHive, questionClauses } from "@/lib/hive/plan";
import { getHiveRun, listHiveRuns, runHive, saveHiveRun, type HiveDeps } from "@/lib/hive/run";
import { FLEET_REGISTRY } from "@/lib/fleet-registry";
import type { HiveRun } from "@/lib/hive/types";

const intents: NetworkIntent[] = [
  { intent_id: "CRYPTO_PRICE_USD", intent_name: "CRYPTO_PRICE_USD", miner_count: 5, lifecycle_state: "active", canonical: true },
  { intent_id: "CVE_LOOKUP_CVSS", intent_name: "CVE_LOOKUP_CVSS", miner_count: 4, lifecycle_state: "active", canonical: true },
  { intent_id: "WEATHER_CHECK_TEMPERATURE", intent_name: "WEATHER_CHECK_TEMPERATURE", miner_count: 3, lifecycle_state: "active", canonical: true },
  { intent_id: "ACADEMIC_SEARCH_GENERAL", intent_name: "ACADEMIC_SEARCH_GENERAL", miner_count: 6, lifecycle_state: "active", canonical: true },
];

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("hive planner", () => {
  it("splits a multi-part question into clauses", () => {
    const clauses = questionClauses("What is the BTC price? What is the CVSS score of CVE-2024-3094?");
    expect(clauses.length).toBeGreaterThanOrEqual(2);
    expect(clauses.some((c) => /BTC price/i.test(c))).toBe(true);
    expect(clauses.some((c) => /CVE-2024-3094/.test(c))).toBe(true);
  });

  it("matches fleet entries by intent, ignoring the _GENERAL/_VERIFY suffix", () => {
    const cve = FLEET_REGISTRY.find((e) => e.slug === "cve")!;
    expect(fleetServesIntent(cve, "CVE_LOOKUP_CVSS")).toBe(true);
    expect(fleetServesIntent(cve, "CRYPTO_PRICE_USD")).toBe(false);
  });

  it("plans 1-2 real agents for a simple task", () => {
    const plan = planHive("What is the price of BTC right now?", intents);
    expect(plan.unavailable).toBeUndefined();
    expect(plan.complexity).toBe("simple");
    expect(plan.targetSize).toBe(2);
    expect(plan.teamSize).toBeGreaterThanOrEqual(1);
    expect(plan.teamSize).toBeLessThanOrEqual(2);
    expect(plan.agents.every((a) => a.endpoint.startsWith("/api/miner/"))).toBe(true);
    expect(plan.agents.some((a) => a.intent === "CRYPTO_PRICE_USD")).toBe(true);
    expect(plan.agents.some((a) => a.minerSlug === "crypto")).toBe(true);
  });

  it("plans 3-4 agents across matched intents for a harder task", () => {
    const plan = planHive(
      "What is the price of BTC? What is the CVSS score of CVE-2024-3094? What is the weather in London?",
      intents,
    );
    expect(plan.unavailable).toBeUndefined();
    expect(plan.complexity).toBe("hard");
    expect(plan.targetSize).toBe(4);
    expect(plan.teamSize).toBeGreaterThanOrEqual(3);
    expect(plan.teamSize).toBeLessThanOrEqual(4);
    const assigned = new Set(plan.agents.map((a) => a.minerSlug));
    expect(assigned.has("crypto")).toBe(true);
    expect(assigned.has("cve")).toBe(true);
    expect(assigned.has("weather")).toBe(true);
  });

  it("carries the place across clauses and keeps judgement clauses for the brief", () => {
    const weatherIntents: NetworkIntent[] = [
      ...intents,
      { intent_id: "WEATHER_FORECAST_GENERAL", intent_name: "WEATHER_FORECAST_GENERAL", miner_count: 2, lifecycle_state: "active", canonical: true },
    ];
    const question =
      "Will it rain today in Nigeria? What is the temperature? Do you think this temperature will make it rain?";
    const plan = planHive(question, weatherIntents);
    expect(plan.unavailable).toBeUndefined();
    const forecast = plan.agents.find((a) => a.minerSlug === "forecast");
    const weather = plan.agents.find((a) => a.minerSlug === "weather");
    expect(forecast).toBeDefined();
    expect(weather).toBeDefined();
    expect(forecast?.query).toMatch(/Nigeria/);
    expect(forecast?.query).toMatch(/next 24 hours/i);
    expect(weather?.query).toMatch(/temperature/i);
    expect(weather?.query).toMatch(/Nigeria/);
    expect(plan.assessments).toEqual([expect.stringMatching(/Do you think this temperature will make it rain/i)]);
  });

  it("never invents an agent when no live intent matches", () => {
    const plan = planHive("zzzz qqqq xxxx", intents);
    expect(plan.agents).toEqual([]);
    expect(plan.teamSize).toBe(0);
    expect(plan.unavailable).toMatch(/No live intent matched/i);
  });

  it("reports an honest unavailable plan when the intent catalog is unavailable", () => {
    const plan = planHive("What is the price of BTC?", []);
    expect(plan.unavailable).toMatch(/intent catalog could not be read/i);
    expect(plan.agents).toEqual([]);
  });

  it("names matched intents that no NIGHTSHIFT miner serves instead of guessing", () => {
    const unsupported: NetworkIntent[] = [
      { intent_id: "PURCHASE_ORDER_VERIFY_GENERAL", intent_name: "PURCHASE_ORDER_VERIFY_GENERAL", miner_count: 2, lifecycle_state: "active", canonical: true },
    ];
    const plan = planHive("Is purchase order PO-2026-1042 verified?", unsupported);
    expect(plan.agents).toEqual([]);
    expect(plan.teamSize).toBe(0);
    expect(plan.uncovered.length).toBe(1);
    expect(plan.uncovered[0].intent).toBe("PURCHASE_ORDER_VERIFY_GENERAL");
    expect(plan.uncovered[0].reason).toMatch(/paid Telegraph ask/i);
    expect(plan.unavailable).toMatch(/No NIGHTSHIFT keyless miner serves/i);
  });
});

describe("hive runner, verifier and store", () => {
  const baseDeps = (overrides: Partial<HiveDeps> = {}): Partial<HiveDeps> => ({
    now: () => 1_700_000_000_000,
    timeoutMs: 1_000,
    inProcess: false,
    ...overrides,
  });

  it("runs agents in parallel, records answers, and verifies with the verifier's own verdict", async () => {
    let calls = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      calls += 1;
      const url = String(input);
      if (url.includes("/api/miner/crypto")) {
        return jsonResponse({
          available: true,
          verdict: "quoted",
          answer: "BTC is trading at $100,000 USD.",
          confidence: 0.99,
          source: "median of 5 exchanges",
        });
      }
      if (url.includes("/api/miner/cve")) {
        return jsonResponse({
          available: true,
          verdict: "looked_up",
          answer: "CVE-2024-3094 has CVSS 10.0.",
          confidence: 0.98,
        });
      }
      return jsonResponse({ available: true, answer: "London is 12 °C." });
    }) as unknown as typeof fetch;

    const verify = async () => ({
      verdict: "SUPPORTED",
      approved: true,
      summary: "All claims verified against supplied evidence.",
      reason: "ok",
      model: "deterministic-verifier",
      minerId: "6314",
      counts: { verified: 3, contradicted: 0, missingEvidence: 0 },
    });

    const run = await runHive(
      "What is the price of BTC? What is the CVSS score of CVE-2024-3094?",
      intents,
      { origin: "https://nightshift.test", deepVerify: true, deps: baseDeps({ fetchImpl, verify }) },
    );

    expect(run.status).toBe("completed");
    expect(run.answered).toBe(run.agents.length);
    expect(run.spendUsdCents).toBe(0);
    expect(run.agents.every((a) => a.status === "answered")).toBe(true);
    expect(calls).toBe(run.agents.length);
    expect(run.verification.status).toBe("verified");
    expect(run.verification.verdict).toBe("SUPPORTED");
    expect(run.verification.verifierMinerId).toBe("6314");
    expect(run.note).toMatch(/Free keyless run; \$0 spent/);
  });

  it("records a refusing or failing agent honestly and still completes when another answers", async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/miner/crypto")) {
        return jsonResponse({ available: false, verdict: "symbol_not_identified", reason: "No crypto asset in the question." });
      }
      if (url.includes("/api/miner/cve")) {
        throw new Error("upstream down");
      }
      return jsonResponse({ available: true, answer: "ok" });
    }) as unknown as typeof fetch;
    const verify = async () => ({
      verdict: "HOLD_FOR_MISSING_EVIDENCE",
      approved: false,
      summary: "Missing evidence.",
      reason: "not enough",
      model: null,
      minerId: "6314",
      counts: { verified: 0, contradicted: 0, missingEvidence: 1 },
    });

    const run = await runHive(
      "What is the price of BTC? What is the CVSS score of CVE-2024-3094? What is the weather in London?",
      intents,
      { origin: "https://nightshift.test", deepVerify: true, deps: baseDeps({ fetchImpl, verify }) },
    );

    const crypto = run.agents.find((a) => a.minerSlug === "crypto")!;
    const cve = run.agents.find((a) => a.minerSlug === "cve")!;
    const weather = run.agents.find((a) => a.minerSlug === "weather")!;
    expect(crypto.status).toBe("refused");
    expect(crypto.available).toBe(false);
    expect(crypto.answer).toMatch(/No crypto asset/);
    expect(cve.status).toBe("unavailable");
    expect(cve.error).toMatch(/upstream down/);
    expect(weather.status).toBe("answered");
    expect(run.answered).toBe(1);
    expect(run.verification.status).toBe("hold");
  });

  it("marks verification unavailable (never verified) when the verifier is unreachable", async () => {
    const fetchImpl = (async () =>
      jsonResponse({ available: true, answer: "BTC is $100,000." })) as unknown as typeof fetch;
    const verify = async () => {
      throw new Error("Verifier unreachable");
    };

    const run = await runHive("What is the price of BTC right now?", intents, {
      origin: "https://nightshift.test",
      deepVerify: true,
      deps: baseDeps({ fetchImpl, verify }),
    });

    expect(run.answered).toBeGreaterThan(0);
    expect(run.verification.status).toBe("unavailable");
    expect(run.verification.error).toMatch(/Verifier unreachable/);
    expect(run.status).toBe("completed");
  });

  it("returns an honest unavailable run with $0 spent when plan has no agents", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return jsonResponse({ available: true, answer: "nope" });
    }) as unknown as typeof fetch;
    const verify = async () => {
      throw new Error("should not be called");
    };

    const run = await runHive("zzzz qqqq xxxx", intents, {
      origin: "https://nightshift.test",
      deps: baseDeps({ fetchImpl, verify }),
    });

    expect(run.status).toBe("unavailable");
    expect(run.agents).toEqual([]);
    expect(run.answered).toBe(0);
    expect(run.spendUsdCents).toBe(0);
    expect(run.verification.status).toBe("not_run");
    expect(called).toBe(false);
  });

  it("emits progress snapshots so the dashboard can show each agent and the verifier live", async () => {
    const fetchImpl = (async () =>
      jsonResponse({ available: true, answer: "Answer." })) as unknown as typeof fetch;
    const verify = async () => ({
      verdict: "SUPPORTED",
      approved: true,
      summary: "ok",
      reason: "ok",
      model: null,
      minerId: "6314",
      counts: { verified: 1, contradicted: 0, missingEvidence: 0 },
    });
    const snapshots: HiveRun[] = [];

    const run = await runHive("What is the price of BTC right now?", intents, {
      origin: "https://nightshift.test",
      deepVerify: true,
      deps: baseDeps({ fetchImpl, verify }),
      runId: "hive-progress-test",
      onProgress: (snapshot) => {
        snapshots.push(snapshot);
      },
    });

    expect(snapshots.length).toBeGreaterThanOrEqual(3);
    expect(snapshots[0].status).toBe("running");
    expect(snapshots[0].agents.every((a) => a.status === "pending")).toBe(true);
    expect(snapshots.some((s) => s.agents.some((a) => a.status === "running"))).toBe(true);
    expect(snapshots.some((s) => s.status === "verifying")).toBe(true);
    expect(snapshots[snapshots.length - 1].status).toBe("completed");
    expect(snapshots[snapshots.length - 1].verification.status).toBe("verified");
    expect(run.id).toBe("hive-progress-test");
    // Every snapshot is a detached copy: mutating the final run never rewrites history.
    expect(snapshots[0].verification.status).toBe("pending");
  });

  it("builds an answer brief with verifier-driven claim status and a line for each judgement clause", async () => {
    const weatherIntents: NetworkIntent[] = [
      ...intents,
      { intent_id: "WEATHER_FORECAST_GENERAL", intent_name: "WEATHER_FORECAST_GENERAL", miner_count: 2, lifecycle_state: "active", canonical: true },
    ];
    const question =
      "Will it rain today in Nigeria? What is the temperature? Do you think this temperature will make it rain?";
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/miner/forecast")) {
        return jsonResponse({ available: true, verdict: "ok", answer: "Over the next 24 hours in Nigeria, 40% peak precipitation probability." });
      }
      return jsonResponse({ available: true, verdict: "ok", answer: "It is currently 28°C in Nigeria." });
    }) as unknown as typeof fetch;

    const hold = async () => ({
      verdict: "HOLD_FOR_MISSING_EVIDENCE",
      approved: false,
      summary: "Insufficient verifiable evidence.",
      reason: "hold",
      model: null,
      minerId: "6314",
      counts: { verified: 0, contradicted: 0, missingEvidence: 1 },
    });
    const held = await runHive(question, weatherIntents, {
      origin: "https://nightshift.test",
      deepVerify: true,
      deps: baseDeps({ fetchImpl, verify: hold }),
    });
    expect(held.verification.status).toBe("hold");
    expect(held.brief?.length).toBe(held.plan.agents.length + 1);
    expect(held.brief?.every((b) => b.status === "unknown")).toBe(true);
    expect(held.brief?.some((b) => /Do you think/i.test(b.label))).toBe(true);
    // The judgement clause gets a derived reading of the live numbers, clearly
    // marked derived, and stays unknown (never verifier-approved).
    const derived = held.brief?.find((b) => /Do you think/i.test(b.label));
    expect(derived?.status).toBe("unknown");
    expect(derived?.derived).toBe(true);
    expect(derived?.text).toMatch(/40%/);
    expect(derived?.text).toMatch(/28°C/);
    expect(derived?.text).toMatch(/not a verifier-approved claim/i);
    expect(derived?.source).toMatch(/derived from live answers/i);

    const supported = async () => ({
      verdict: "SUPPORTED",
      approved: true,
      summary: "ok",
      reason: "ok",
      model: null,
      minerId: "6314",
      counts: { verified: 2, contradicted: 0, missingEvidence: 0 },
    });
    const verified = await runHive(question, weatherIntents, {
      origin: "https://nightshift.test",
      deepVerify: true,
      deps: baseDeps({ fetchImpl, verify: supported }),
    });
    expect(verified.verification.status).toBe("verified");
    expect(verified.brief?.filter((b) => b.status === "agree").length).toBe(2);
    // A judgement clause is never marked agree: no miner answered it.
    expect(verified.brief?.find((b) => /Do you think/i.test(b.label))?.status).toBe("unknown");
  });

  it("prefers structured miner fields for the derived reading and stays honest when no rain probability exists", async () => {
    const { buildHiveBrief } = await import("@/lib/hive/brief");
    const base = {
      role: "Forecast",
      label: "Forecast",
      minerSlug: "nightshift-forecast",
      endpoint: "/api/miner/forecast",
      intent: "WEATHER_FORECAST_GENERAL",
      query: "q",
      status: "answered" as const,
      available: true,
      verdict: "ok",
      confidence: 0.9,
      source: null,
      latencyMs: 10,
      checkedAt: "2026-01-01T00:00:00.000Z",
      error: null,
    };
    const brief = buildHiveBrief({
      plan: {
        agents: [
          {
            id: "agent-1",
            role: "Forecast",
            label: "Forecast",
            minerSlug: "nightshift-forecast",
            dir: "forecast",
            endpoint: "/api/miner/forecast",
            intent: "WEATHER_FORECAST_GENERAL",
            query: "q",
          },
        ],
        assessments: ["Do you think this temperature will make it rain?"],
      },
      agents: [
        {
          ...base,
          agentId: "agent-1",
          answer: "Forecast is in.",
          raw: { precipitation_probability_pct: 5, temp_max_c: 31.2 },
        },
      ],
      verification: { status: "not_run" },
    });
    const derived = brief.find((b) => b.derived);
    expect(derived?.text).toMatch(/peak rain probability 5%/);
    expect(derived?.text).toMatch(/temperature 31\.2°C/);
    expect(derived?.text).toMatch(/Rain is unlikely/i);
    expect(derived?.status).toBe("unknown");

    const noRain = buildHiveBrief({
      plan: { agents: [], assessments: ["Do you think this temperature will make it rain?"] },
      agents: [{ ...base, agentId: "agent-1", answer: "It is 22°C.", raw: { temperature_c: 22 } }],
      verification: { status: "not_run" },
    });
    expect(noRain[0]?.derived).toBe(true);
    expect(noRain[0]?.text).toMatch(/No live rain probability/i);
  });

  it("persists runs and reads them back newest first", async () => {
    const make = (id: string): HiveRun => ({
      id,
      question: "test question",
      createdAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:00:01.000Z",
      status: "unavailable",
      plan: {
        question: "test question",
        complexity: "simple",
        teamSize: 0,
        targetSize: 0,
        rationale: "no plan",
        agents: [],
        uncovered: [],
      },
      agents: [],
      verification: {
        status: "not_run",
        verdict: null,
        summary: null,
        reason: "no plan",
        verifier: null,
        verifierMinerId: null,
        counts: null,
        checkedAt: "2026-01-01T00:00:00.000Z",
        error: null,
      },
      answered: 0,
      spendUsdCents: 0,
      note: "no plan",
      error: "no plan",
    });
    const first = make("hive-test-first");
    const second = make("hive-test-second");
    await saveHiveRun(first);
    await saveHiveRun(second);

    const rows = await listHiveRuns(50);
    const ids = rows.map((r) => r.id);
    expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(first.id));
    expect((await getHiveRun(first.id))?.id).toBe(first.id);
  });
});
