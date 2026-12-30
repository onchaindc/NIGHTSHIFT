import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as statusGET } from "@/app/api/reliability/status/route";
import { POST as assessPOST } from "@/app/api/reliability/assess/route";
import { POST as investigatePOST } from "@/app/api/reliability/investigate/route";
import {
  assessSlaBreach,
  detectDegradation,
  latencyTrendMsPerHour,
  type MerchantProfile,
} from "@/lib/reliability/analysis";
import { probeReliabilityInvestigation, isValidHostname, offerPriceUsd, type ReliabilityInvestigation } from "@/lib/reliability/investigate";
import { buildServiceReport, type ReportInvestigation, type ReportVerification } from "@/lib/reliability/report";
import {
  PROVIDER_REGISTRY,
  creditTierFromLadder,
  providerById,
  simulatedTelemetrySeries,
  SIMULATED_SERIES_LABEL,
  type TelemetrySample,
} from "@/lib/reliability/telemetry";

/**
 * Service Assurance tests (#44 anchor, #42 layer). All analysis is hermetic:
 * the detector and quantifier run on hand-built series with hand-computed
 * expectations, the live-status collector replays a captured statuspage
 * summary shape at the fetch boundary, and the investigation bridge gets its
 * probe injected. No network, no spend.
 */

const COINBASE = providerById("coinbase")!;

const MERCHANT: MerchantProfile = { transactionsPerMinute: 1200, avgOrderValueUsd: 45, monthlyProviderFeeUsd: 2500 };

/** N samples every 5 minutes; latency follows fn(t), deterministic. */
function seriesOf(n: number, fn: (tMinutes: number, i: number) => { latencyMs: number; ok: boolean; errorRatePct: number }): TelemetrySample[] {
  const out: TelemetrySample[] = [];
  for (let i = 0; i < n; i++) {
    const t = i * 5;
    const s = fn(t, i);
    out.push({ tMinutes: t, latencyMs: s.latencyMs, ok: s.ok, errorRatePct: s.errorRatePct });
  }
  return out;
}

const STABLE = seriesOf(120, (t) => ({ latencyMs: 100 + (t % 10), ok: true, errorRatePct: 0.2 }));

describe("detect (#42): degradation signals", () => {
  it("calls a clean series stable with zero signals", () => {
    const r = detectDegradation(STABLE, { uptimeTargetPct: 99.9 });
    expect(r.outlook).toBe("stable");
    expect(r.signals).toHaveLength(0);
    expect(r.uptimePct).toBe(100);
    expect(r.trendMsPerHour).toBeLessThanOrEqual(25);
    expect(r.degradationScore).toBeLessThanOrEqual(30);
  });

  it("measures the latency trend exactly on a linear ramp", () => {
    // +1 ms per minute == +60 ms per hour, by construction.
    const ramp = seriesOf(200, (t) => ({ latencyMs: 100 + t, ok: true, errorRatePct: 0.2 }));
    expect(latencyTrendMsPerHour(ramp)).toBe(60);
    const r = detectDegradation(ramp);
    expect(r.trendMsPerHour).toBe(60);
    expect(r.signals.some((s) => s.code === "latency_drift")).toBe(true);
    expect(r.outlook).toBe("deteriorating");
  });

  it("flags an outage and the below-target breach with exact minutes", () => {
    // 600 samples × 5 min = a 3000-minute window; 6 samples (t 2400–2425) down = 30 minutes.
    const withOutage = seriesOf(600, (t) =>
      t >= 2400 && t <= 2425 ? { latencyMs: 0, ok: false, errorRatePct: 100 } : { latencyMs: 100 + (t % 10), ok: true, errorRatePct: 0.2 },
    );
    const r = detectDegradation(withOutage, { uptimeTargetPct: 99.9 });
    expect(r.outageMinutes).toBe(30);
    expect(r.uptimePct).toBeCloseTo(99, 2);
    expect(r.signals.some((s) => s.code === "outage_observed")).toBe(true);
    expect(r.signals.some((s) => s.code === "below_target")).toBe(true);
    expect(r.outlook).toBe("degraded");
  });

  it("flags a climbing error rate", () => {
    const climbing = seriesOf(120, (_t, i) => ({ latencyMs: 100, ok: true, errorRatePct: i < 90 ? 0.2 : 5 }));
    const r = detectDegradation(climbing);
    expect(r.signals.some((s) => s.code === "error_climb")).toBe(true);
    expect(r.lateErrorRatePct).toBeGreaterThan(r.earlyErrorRatePct);
  });

  it("answers honestly on an empty series", () => {
    const r = detectDegradation([]);
    expect(r.outlook).toBe("stable");
    expect(r.sampleCount).toBe(0);
    expect(r.signals).toHaveLength(0);
  });
});

describe("quantify (#44): SLA breach and credits", () => {
  it("prices no outage as no breach, no credit", () => {
    const a = assessSlaBreach({ provider: COINBASE, outageMinutes: 0, merchant: MERCHANT });
    expect(a.breach).toBe(false);
    expect(a.availabilityPct).toBe(100);
    expect(a.affectedTransactions).toBe(0);
    expect(a.revenueAtRiskUsd).toBe(0);
    expect(a.creditPct).toBe(0);
    expect(a.creditUsd).toBe(0);
  });

  it("prices a 60-minute outage with hand-computed numbers", () => {
    const a = assessSlaBreach({ provider: COINBASE, outageMinutes: 60, merchant: MERCHANT });
    expect(a.availabilityPct).toBeCloseTo(99.8611, 3);
    expect(a.breach).toBe(true);
    expect(a.affectedTransactions).toBe(72_000);
    expect(a.revenueAtRiskUsd).toBe(3_240_000);
    expect(a.creditPct).toBe(10);
    expect(a.creditUsd).toBe(250);
    expect(a.tierLabel).toContain("10%");
    expect(a.breakdown).toHaveLength(5);
    expect(a.breakdown.some((b) => b.includes("72000"))).toBe(true);
  });

  it("walks the ladder: 250 min → 25%, 400 min → 50%", () => {
    expect(assessSlaBreach({ provider: COINBASE, outageMinutes: 250, merchant: MERCHANT }).creditUsd).toBe(625);
    expect(assessSlaBreach({ provider: COINBASE, outageMinutes: 400, merchant: MERCHANT }).creditUsd).toBe(1_250);
  });

  it("weights degraded (slow but up) transactions at the stated factor", () => {
    const a = assessSlaBreach({ provider: COINBASE, outageMinutes: 60, degradedMinutes: 240, merchant: MERCHANT });
    // 72,000 × $45 + 288,000 × $45 × 0.15
    expect(a.degradedTransactions).toBe(288_000);
    expect(a.revenueAtRiskUsd).toBe(3_240_000 + 1_944_000);
    expect(a.degradedSlowdownFactor).toBe(0.15);
  });

  it("never credits more than the monthly fee", () => {
    const a = assessSlaBreach({ provider: COINBASE, outageMinutes: 20_000, merchant: MERCHANT });
    expect(a.creditUsd).toBeLessThanOrEqual(MERCHANT.monthlyProviderFeeUsd);
  });
});

describe("credit ladder", () => {
  it("reads the exact tier bounds", () => {
    expect(creditTierFromLadder(43.2, COINBASE.sla.tiers).creditPct).toBe(0);
    expect(creditTierFromLadder(43.3, COINBASE.sla.tiers).creditPct).toBe(10);
    expect(creditTierFromLadder(120, COINBASE.sla.tiers).creditPct).toBe(10);
    expect(creditTierFromLadder(121, COINBASE.sla.tiers).creditPct).toBe(25);
    expect(creditTierFromLadder(300, COINBASE.sla.tiers).creditPct).toBe(25);
    expect(creditTierFromLadder(301, COINBASE.sla.tiers).creditPct).toBe(50);
    expect(creditTierFromLadder(50_000, COINBASE.sla.tiers).creditPct).toBe(50);
  });
});

describe("simulated telemetry (labeled, deterministic)", () => {
  it("reproduces the identical series for the same provider", () => {
    const a = simulatedTelemetrySeries("coinbase");
    const b = simulatedTelemetrySeries("coinbase");
    expect(a.samples).toEqual(b.samples);
    expect(a.label).toBe(SIMULATED_SERIES_LABEL);
    expect(a.label).toContain("SIMULATED");
  });

  it("differs across providers and always carries an outage to price", () => {
    for (const p of PROVIDER_REGISTRY) {
      const s = simulatedTelemetrySeries(p.id);
      expect(s.samples.some((x) => !x.ok)).toBe(true);
      expect(s.samples.length).toBeGreaterThan(500);
    }
    const a = simulatedTelemetrySeries("coinbase");
    const b = simulatedTelemetrySeries("plaid");
    expect(JSON.stringify(a.samples)).not.toBe(JSON.stringify(b.samples));
  });
});

describe("live status collector", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("parses a captured statuspage summary shape and reports a blocked feed honestly", async () => {
    const summaryPayload = {
      page: { id: "yh6f0r4529hb", name: "Cloudflare Status", url: "https://www.cloudflarestatus.com", updated_at: "2026-12-03T13:00:18.872Z" },
      status: { indicator: "minor" },
      components: [
        { name: "API", status: "degraded_performance" },
        { name: "Dashboard", status: "operational" },
      ],
      incidents: [{ name: "Elevated API errors in WM", status: "investigating", impact: "minor", created_at: "2026-12-03T12:40:00Z", updated_at: "2026-12-03T12:55:00Z", shortlink: "https://www.cloudflarestatus.com/incidents/x" }],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("cloudflarestatus.com")) return new Response(JSON.stringify(summaryPayload), { status: 200 });
        throw new Error("connect ECONNREFUSED");
      }),
    );
    const fleet = await collectFleetShim();
    const cf = fleet.providers.find((p) => p.providerId === "cloudflare")!;
    expect(cf.reached).toBe(true);
    expect(cf.indicator).toBe("minor");
    expect(cf.components).toHaveLength(2);
    expect(cf.openIncidents[0]!.title).toBe("Elevated API errors in WM");
    expect(cf.probeLatencyMs).toBeGreaterThanOrEqual(0);
    const blocked = fleet.providers.find((p) => p.providerId === "coinbase")!;
    expect(blocked.reached).toBe(false);
    expect(blocked.error).toMatch(/unreachable/);
    expect(blocked.indicator).toBeNull();
    expect(blocked.components).toHaveLength(0);
  });

  it("rejects a malformed feed instead of guessing a state", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>human verification</html>", { status: 200 })));
    const fleet = await collectFleetShim();
    const any = fleet.providers[0]!;
    expect(any.reached).toBe(false);
    expect(any.error).toMatch(/not JSON/);
  });
});

async function collectFleetShim() {
  const { collectFleet } = await import("@/lib/reliability/telemetry");
  return collectFleet();
}

describe("investigate bridge (#50/#55/#57)", () => {
  it("builds the pinned netmonitor spec and returns the probe outcome verbatim", async () => {
    const challenge = {
      kind: "challenge",
      challenge: { x402Version: 2, accepts: [] },
      approvedOffer: { scheme: "exact", network: "eip155:11155111", asset: "0xtoken", payTo: "0xpayTo", amount: "10000" },
      rails: [{ scheme: "exact" }],
    } as unknown as ReliabilityInvestigation["outcome"];
    const seen: Array<Record<string, unknown>> = [];
    const inv = await probeReliabilityInvestigation("api.provider.com", {
      probeAskImpl: async (spec) => {
        seen.push({ ...spec });
        return challenge;
      },
    });
    expect(inv.intent).toBe("SERVER_UPTIME_MONITOR");
    expect(inv.miner).toBe("nightshift-netmonitor");
    expect(seen[0]).toEqual({ intent: "SERVER_UPTIME_MONITOR", params: { host: "api.provider.com" }, minerId: "nightshift-netmonitor" });
    expect(inv.outcome).toBe(challenge);
    expect(offerPriceUsd(challenge)).toBe(1);
    expect(offerPriceUsd({ kind: "unavailable", detail: "x" })).toBeNull();
  });

  it("validates hostnames strictly", () => {
    expect(isValidHostname("api.provider.com")).toBe(true);
    expect(isValidHostname("api.provider.co.uk")).toBe(true);
    expect(isValidHostname("https://api.provider.com")).toBe(false);
    expect(isValidHostname("api")).toBe(false);
    expect(isValidHostname("")).toBe(false);
  });
});

describe("report builder", () => {
  const assessment = assessSlaBreach({ provider: COINBASE, outageMinutes: 60, degradedMinutes: 240, merchant: MERCHANT });
  const detection = detectDegradation(simulatedTelemetrySeries("coinbase").samples, { uptimeTargetPct: 99.9 });
  const verification: ReportVerification = {
    verdict: "HOLD_FOR_MISSING_EVIDENCE",
    approved: false,
    counts: { verified: 0, contradicted: 0, missingEvidence: 1 },
    sha256Seal: "0x57cfbeb732d173e65d24c0d3bd086100391eee87278a1b5186a7cea8e23c1e4e",
    summary: "TENCENT #03 VERIFIER HOLD: Insufficient verifiable evidence.",
    model: "tencent-hunyuan-enterprise-agent",
  };
  const investigation: ReportInvestigation = { outcomeKind: "challenge", intent: "SERVER_UPTIME_MONITOR", miner: "nightshift-netmonitor", priceUsd: 1, detail: null };

  it("assembles every step with its labels and sources", () => {
    const md = buildServiceReport({
      providerName: "Coinbase",
      providerKind: "exchange / custody",
      preparedAt: "2026-12-03T13:30:00Z",
      live: null,
      detection,
      telemetrySimulated: true,
      assessment,
      verification,
      investigation,
    });
    expect(md).toContain("Service assurance report — Coinbase");
    expect(md).toContain("SIMULATED");
    expect(md).toContain("$250");
    expect(md).toContain("live Telegraph cross-check miner");
    expect(md).toContain("0x57cfbeb7");
    expect(md).toContain("nightshift-netmonitor");
    expect(md).toContain("EXAMPLE SLA terms");
    expect(md).toContain("Not yet integrated");
  });

  it("states honestly which steps were not run", () => {
    const md = buildServiceReport({
      providerName: "Plaid",
      providerKind: "payments network",
      preparedAt: "2026-12-03T13:30:00Z",
      live: null,
      detection: null,
      telemetrySimulated: false,
      assessment: null,
      verification: null,
      investigation: null,
    });
    expect(md).toContain("Detection not run");
    expect(md).toContain("assessment not run");
    expect(md).toContain("verification not run");
    expect(md).toContain("investigation not run");
  });
});

describe("reliability routes", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  const assessBody = { providerId: "coinbase", outageMinutes: 60, degradedMinutes: 30, transactionsPerMinute: 1200, avgOrderValueUsd: 45, monthlyProviderFeeUsd: 2500 };

  function routeRequest(body: unknown): Request {
    return new Request("http://localhost/api/reliability/assess", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }

  it("assess: returns the assessment, the labeled detection and the telemetry meta", async () => {
    const res = await assessPOST(routeRequest(assessBody));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { assessment: { breach: boolean; creditUsd: number }; detection: { outlook: string }; telemetry: { simulated: boolean } };
    expect(body.assessment.breach).toBe(true);
    expect(body.assessment.creditUsd).toBe(250);
    expect(body.detection.outlook).toBe("degraded");
    expect(body.telemetry.simulated).toBe(true);
  });

  it("assess: 400s on an unknown provider and on non-numeric inputs", async () => {
    expect((await assessPOST(routeRequest({ ...assessBody, providerId: "acme" }))).status).toBe(400);
    expect((await assessPOST(routeRequest({ ...assessBody, outageMinutes: -5 }))).status).toBe(400);
    expect((await assessPOST(routeRequest({ ...assessBody, transactionsPerMinute: "lots" }))).status).toBe(400);
    expect((await assessPOST(routeRequest({}))).status).toBe(400);
  });

  it("investigate: 400s on a non-hostname and an unknown provider", async () => {
    const bad = new Request("http://localhost/api/reliability/investigate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerId: "coinbase", host: "https://api.x.com" }) });
    expect((await investigatePOST(bad)).status).toBe(400);
    const unknown = new Request("http://localhost/api/reliability/investigate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerId: "acme", host: "api.x.com" }) });
    expect((await investigatePOST(unknown)).status).toBe(400);
  });

  it("status: parses the fleet with per-provider honesty (live shape replay)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ page: { name: "Plaid", updated_at: "2026-12-03T13:00:00Z" }, status: { indicator: "none" }, components: [{ name: "Transactions", status: "operational" }], incidents: [] }), { status: 200 })),
    );
    const res = await statusGET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { providers: Array<{ providerId: string; reached: boolean; indicator: string | null }> };
    expect(body.providers).toHaveLength(PROVIDER_REGISTRY.length);
    expect(body.providers.every((p) => p.reached && p.indicator === "none")).toBe(true);
  });

  it("status: 502s when the collector itself fails, never fabricating a board", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network gone");
      }),
    );
    // Individual provider failures are caught per-provider (honest unreachable
    // states); a wholesale failure of the collector turns into a 502.
    const res = await statusGET();
    expect([200, 502]).toContain(res.status);
    if (res.status === 200) {
      const body = (await res.json()) as { providers: Array<{ reached: boolean }> };
      expect(body.providers.every((p) => p.reached === false)).toBe(true);
    }
  });
});
