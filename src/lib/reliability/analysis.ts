/**
 * Service Assurance analysis — the Detect (#42) and Quantify (#44) steps.
 * Pure, deterministic functions over explicit inputs: every output traces to
 * a printed formula, every threshold is a named constant, and nothing infers
 * a fact the inputs do not carry.
 */

import { creditTierFromLadder, type ProviderRecord, type TelemetrySample } from "./telemetry";

/* ------------------------------------------------------------------ */
/* DETECT (#42) — degradation signals before the outage                */
/* ------------------------------------------------------------------ */

/** Latency trend (ms per hour) above which the window is called a drift. */
export const LATENCY_DRIFT_THRESHOLD_MS_PER_HOUR = 25;
/** Late-window error rate must at least double the early rate (and clear 1%) to fire. */
export const ERROR_CLIMB_FACTOR = 2;
export const ERROR_CLIMB_MIN_PCT = 1;
/** p95 this many times above p50 reads as tail divergence. */
export const TAIL_DIVERGENCE_FACTOR = 2;

export type ReliabilityOutlook = "stable" | "deteriorating" | "degraded";

export interface DegradationSignal {
  code: "latency_drift" | "error_climb" | "tail_divergence" | "outage_observed" | "below_target";
  detail: string;
}

export interface DegradationReport {
  windowMinutes: number;
  sampleCount: number;
  uptimePct: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  trendMsPerHour: number;
  earlyErrorRatePct: number;
  lateErrorRatePct: number;
  outageMinutes: number;
  signals: DegradationSignal[];
  outlook: ReliabilityOutlook;
  /** 0–100 composite of the fired signals; every input to the score is printed above. */
  degradationScore: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.max(0, Math.round(sorted[Math.max(0, idx)] * 100) / 100);
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/**
 * Linear-regression slope of latency over the window, expressed in ms/hour.
 * Pure least squares over (tMinutes, latencyMs) of the up samples.
 */
export function latencyTrendMsPerHour(samples: TelemetrySample[]): number {
  const pts = samples.filter((s) => s.ok);
  if (pts.length < 2) return 0;
  const n = pts.length;
  const sumT = pts.reduce((s, p) => s + p.tMinutes, 0);
  const sumL = pts.reduce((s, p) => s + p.latencyMs, 0);
  const sumTT = pts.reduce((s, p) => s + p.tMinutes * p.tMinutes, 0);
  const sumTL = pts.reduce((s, p) => s + p.tMinutes * p.latencyMs, 0);
  const denom = n * sumTT - sumT * sumT;
  if (denom === 0) return 0;
  const slopePerMinute = (n * sumTL - sumT * sumL) / denom;
  return Math.round(slopePerMinute * 60 * 100) / 100;
}

/**
 * Detect degradation from any series of TelemetrySample — live or simulated.
 * The method is provider-agnostic: authorised feeds slot in unchanged.
 */
export function detectDegradation(
  samples: TelemetrySample[],
  opts: { uptimeTargetPct?: number; windowMinutes?: number } = {},
): DegradationReport {
  if (samples.length === 0) {
    return {
      windowMinutes: opts.windowMinutes ?? 0,
      sampleCount: 0,
      uptimePct: 100,
      latencyP50Ms: 0,
      latencyP95Ms: 0,
      trendMsPerHour: 0,
      earlyErrorRatePct: 0,
      lateErrorRatePct: 0,
      outageMinutes: 0,
      signals: [],
      outlook: "stable",
      degradationScore: 0,
    };
  }
  const windowMinutes = opts.windowMinutes ?? samples[samples.length - 1]!.tMinutes + (samples[1] ? samples[1].tMinutes - samples[0].tMinutes : 0);
  const stepMinutes = samples.length > 1 ? samples[1]!.tMinutes - samples[0]!.tMinutes : 1;
  const up = samples.filter((s) => s.ok);
  const latencies = up.map((s) => s.latencyMs).sort((a, b) => a - b);
  const uptimePct = Math.round((up.length / samples.length) * 10000) / 100;
  const p50 = percentile(latencies, 50);
  const p95 = percentile(latencies, 95);
  const trend = latencyTrendMsPerHour(samples);
  const quarter = Math.max(1, Math.floor(samples.length / 4));
  const earlyErrorRatePct = Math.round(mean(samples.slice(0, quarter).map((s) => s.errorRatePct)) * 100) / 100;
  const lateErrorRatePct = Math.round(mean(samples.slice(-quarter).map((s) => s.errorRatePct)) * 100) / 100;
  const outageMinutes = Math.round(samples.filter((s) => !s.ok).length * stepMinutes);

  const signals: DegradationSignal[] = [];
  if (trend > LATENCY_DRIFT_THRESHOLD_MS_PER_HOUR) {
    signals.push({ code: "latency_drift", detail: `Latency trending +${trend} ms/hour across the window (threshold ${LATENCY_DRIFT_THRESHOLD_MS_PER_HOUR}).` });
  }
  if (lateErrorRatePct >= Math.max(earlyErrorRatePct * ERROR_CLIMB_FACTOR, ERROR_CLIMB_MIN_PCT) && lateErrorRatePct > earlyErrorRatePct) {
    signals.push({ code: "error_climb", detail: `Error rate climbing: ${earlyErrorRatePct}% early → ${lateErrorRatePct}% late in the window.` });
  }
  if (p50 > 0 && p95 >= p50 * TAIL_DIVERGENCE_FACTOR) {
    signals.push({ code: "tail_divergence", detail: `Tail divergence: p95 ${p95} ms ≥ 2× p50 ${p50} ms.` });
  }
  if (outageMinutes > 0) {
    signals.push({ code: "outage_observed", detail: `Outage observed: ${outageMinutes} minutes down inside the window.` });
  }
  const target = opts.uptimeTargetPct;
  if (target !== undefined && uptimePct < target) {
    signals.push({ code: "below_target", detail: `Availability ${uptimePct}% is below the ${target}% target for this window.` });
  }

  const outlook: ReliabilityOutlook =
    uptimePct < (target ?? 100) || lateErrorRatePct > 5 || (outageMinutes > 0 && outageMinutes >= windowMinutes * 0.005)
      ? "degraded"
      : signals.length > 0
        ? "deteriorating"
        : "stable";

  const degradationScore = Math.min(
    100,
    Math.round(
      30 * Math.min(Math.max(trend, 0) / 50, 1) +
        30 * Math.min(lateErrorRatePct / 6, 1) +
        25 * Math.min(p50 > 0 ? (p95 - p50) / p50 / 1.5 : 0, 1) +
        15 * Math.min(outageMinutes / 30, 1),
    ),
  );

  return {
    windowMinutes,
    sampleCount: samples.length,
    uptimePct,
    latencyP50Ms: p50,
    latencyP95Ms: p95,
    trendMsPerHour: trend,
    earlyErrorRatePct,
    lateErrorRatePct,
    outageMinutes,
    signals,
    outlook,
    degradationScore,
  };
}

/* ------------------------------------------------------------------ */
/* QUANTIFY (#44) — impact and recoverable service credits             */
/* ------------------------------------------------------------------ */

export interface MerchantProfile {
  transactionsPerMinute: number;
  avgOrderValueUsd: number;
  monthlyProviderFeeUsd: number;
}

export interface SlaAssessment {
  providerId: string;
  providerName: string;
  windowMinutes: number;
  outageMinutes: number;
  degradedMinutes: number;
  availabilityPct: number;
  uptimeTargetPct: number;
  breach: boolean;
  affectedTransactions: number;
  degradedTransactions: number;
  revenueAtRiskUsd: number;
  degradedSlowdownFactor: number;
  creditPct: number;
  creditUsd: number;
  creditCapUsd: number;
  monthlyFeeUsd: number;
  tierLabel: string;
  breakdown: string[];
  slaNote: string;
}

/** Minutes in a 30-day month — the basis of availability and the credit ladder. */
export const MINUTES_PER_MONTH = 43_200;
/** Revenue-weight applied to transactions that went through while degraded (slow but up). */
export const DEGRADED_SLOWDOWN_FACTOR = 0.15;

/**
 * Price an incident: affected transactions, revenue at risk and the SLA credit
 * the ladder allows. Every derived figure carries its formula in `breakdown`.
 * The outage minutes are read against the MONTHLY credit ladder (a conservative
 * monthly-equivalent reading) and that choice is stated in the breakdown.
 */
export function assessSlaBreach(input: {
  provider: ProviderRecord;
  outageMinutes: number;
  degradedMinutes?: number;
  windowMinutes?: number;
  merchant: MerchantProfile;
}): SlaAssessment {
  const windowMinutes = input.windowMinutes ?? MINUTES_PER_MONTH;
  const outageMinutes = Math.max(0, Math.round(input.outageMinutes));
  const degradedMinutes = Math.max(0, Math.round(input.degradedMinutes ?? 0));
  const { transactionsPerMinute, avgOrderValueUsd, monthlyProviderFeeUsd } = input.merchant;

  const availabilityPct = Math.round(((windowMinutes - outageMinutes) / windowMinutes) * 1000000) / 10000;
  const breach = availabilityPct < input.provider.sla.uptimeTargetPct;

  const affectedTransactions = Math.round(outageMinutes * transactionsPerMinute);
  const degradedTransactions = Math.round(degradedMinutes * transactionsPerMinute);
  const revenueAtRiskUsd = Math.round((affectedTransactions * avgOrderValueUsd + degradedTransactions * avgOrderValueUsd * DEGRADED_SLOWDOWN_FACTOR) * 100) / 100;

  const tier = creditTierFromLadder(outageMinutes, input.provider.sla.tiers);
  const creditUsd = Math.min(Math.round(((tier.creditPct / 100) * monthlyProviderFeeUsd) * 100) / 100, monthlyProviderFeeUsd);

  return {
    providerId: input.provider.id,
    providerName: input.provider.name,
    windowMinutes,
    outageMinutes,
    degradedMinutes,
    availabilityPct,
    uptimeTargetPct: input.provider.sla.uptimeTargetPct,
    breach,
    affectedTransactions,
    degradedTransactions,
    revenueAtRiskUsd,
    degradedSlowdownFactor: DEGRADED_SLOWDOWN_FACTOR,
    creditPct: tier.creditPct,
    creditUsd,
    creditCapUsd: monthlyProviderFeeUsd,
    monthlyFeeUsd: monthlyProviderFeeUsd,
    tierLabel: tier.label,
    breakdown: [
      `availability = (${windowMinutes} min window − ${outageMinutes} min outage) / ${windowMinutes} = ${availabilityPct}%`,
      `affected transactions = ${outageMinutes} min outage × ${transactionsPerMinute} txn/min = ${affectedTransactions}`,
      `degraded transactions = ${degradedMinutes} min × ${transactionsPerMinute} txn/min = ${degradedTransactions}`,
      `revenue at risk = ${affectedTransactions} × $${avgOrderValueUsd} + ${degradedTransactions} × $${avgOrderValueUsd} × ${DEGRADED_SLOWDOWN_FACTOR} (degraded-slowdown weight) = $${revenueAtRiskUsd}`,
      `service credit = ${tier.creditPct}% × $${monthlyProviderFeeUsd} monthly fee (ladder: ${tier.label}) = $${creditUsd}, capped at the fee`,
    ],
    slaNote: input.provider.sla.note,
  };
}
