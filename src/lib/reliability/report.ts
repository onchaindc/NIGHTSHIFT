/**
 * Service Assurance report — the Report step. A pure string builder over the
 * outputs of the other steps: live status (Monitor), degradation findings
 * (Detect), the priced incident (Quantify), the independent verification
 * (Verify) and the network investigation (Investigate). Every number appears
 * with its source, every simulated input is labeled, and the report states
 * what the demonstration does NOT have (authorised SLA feeds, executed
 * contracts) rather than implying it.
 */

import type { DegradationReport, SlaAssessment } from "./analysis";
import { DEGRADED_SLOWDOWN_FACTOR } from "./analysis";
import type { ProviderLiveStatus } from "./telemetry";

export interface ReportVerification {
  verdict: string;
  approved: boolean;
  counts: { verified: number; contradicted: number; missingEvidence: number };
  sha256Seal: string;
  summary: string | null;
  model: string | null;
  provenance?: { minerId: string; minerSlug: string; baseUrl: string; fetchedAt: string };
}

export interface ReportInvestigation {
  outcomeKind: "challenge" | "rejected" | "unavailable" | "not_run";
  intent: string;
  miner: string;
  priceUsd: number | null;
  detail: string | null;
}

export interface ServiceReportInput {
  providerName: string;
  providerKind: string;
  preparedAt: string;
  live: ProviderLiveStatus | null;
  detection: DegradationReport | null;
  telemetrySimulated: boolean;
  assessment: SlaAssessment | null;
  verification: ReportVerification | null;
  investigation: ReportInvestigation | null;
}

const money = (v: number): string => `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

export function buildServiceReport(input: ServiceReportInput): string {
  const lines: string[] = [];
  lines.push(`# Service assurance report — ${input.providerName}`);
  lines.push("");
  lines.push(`Prepared ${input.preparedAt} by NIGHTSHIFT Service Assurance (provider kind: ${input.providerKind}).`);
  lines.push("");
  lines.push(
    input.telemetrySimulated
      ? "**Data labels: LIVE status feeds where reached · SIMULATED telemetry series · EXAMPLE SLA terms.**"
      : "**Data labels: LIVE status feeds where reached · EXAMPLE SLA terms.**",
  );
  lines.push("");

  /* Monitor */
  lines.push("## 1 · Monitor — live provider status");
  lines.push("");
  if (input.live?.reached) {
    lines.push(`- Feed: ${input.live.source} · fetched ${input.live.fetchedAt} (round trip ${input.live.probeLatencyMs ?? "?"} ms — our probe of the status feed, not their network latency).`);
    lines.push(`- Published indicator: **${input.live.indicator ?? "unknown"}**${input.live.pageName ? ` (page: ${input.live.pageName})` : ""}${input.live.updatedAt ? `, updated ${input.live.updatedAt}` : ""}.`);
    lines.push(`- Components tracked: ${input.live.components.length}${input.live.components.length ? ` — degraded ones: ${input.live.components.filter((c) => c.status && c.status !== "operational").map((c) => `${c.name} (${c.status})`).join(", ") || "none"}` : ""}.`);
    lines.push(`- Open incidents published: ${input.live.openIncidents.length}${input.live.openIncidents.length ? ` — ${input.live.openIncidents.map((i) => `"${i.title}" (${i.status}, impact ${i.impact})`).join("; ")}` : ""}.`);
  } else if (input.live) {
    lines.push(`- Feed UNREACHABLE: ${input.live.error ?? "no reason recorded"} (source: ${input.live.source ?? "none"}). No status is inferred or invented.`);
  } else {
    lines.push("- Live status not collected for this report.");
  }
  lines.push("");

  /* Detect */
  lines.push("## 2 · Detect — degradation findings (#42 intelligence layer)");
  lines.push("");
  if (input.detection) {
    if (input.telemetrySimulated) {
      lines.push("> Telemetry series: **SIMULATED** (deterministic demonstration data). The detector's method is the deliverable — authorised feeds replace the series without analysis changes.");
      lines.push("");
    }
    lines.push(`- Window: ${input.detection.windowMinutes} minutes across ${input.detection.sampleCount} samples.`);
    lines.push(`- Availability in window: ${input.detection.uptimePct}% · latency p50/p95: ${input.detection.latencyP50Ms} / ${input.detection.latencyP95Ms} ms.`);
    lines.push(`- Latency trend: ${input.detection.trendMsPerHour >= 0 ? "+" : ""}${input.detection.trendMsPerHour} ms/hour · error rate early→late: ${input.detection.earlyErrorRatePct}% → ${input.detection.lateErrorRatePct}% · outage minutes: ${input.detection.outageMinutes}.`);
    lines.push(`- Outlook: **${input.detection.outlook}** (composite score ${input.detection.degradationScore}/100).`);
    lines.push(input.detection.signals.length ? `- Signals fired: ${input.detection.signals.map((s) => `${s.code} — ${s.detail}`).join(" | ")}` : "- No degradation signals fired for this window.");
  } else {
    lines.push("- Detection not run for this report.");
  }
  lines.push("");

  /* Quantify */
  lines.push("## 3 · Quantify — incident impact and recoverable service credits (#44 anchor)");
  lines.push("");
  if (input.assessment) {
    lines.push(`- Inputs (echoed): outage ${input.assessment.outageMinutes} min · degraded ${input.assessment.degradedMinutes} min · window ${input.assessment.windowMinutes} min · merchant profile as entered (echoed inside the breakdown lines).`);
    lines.push(`- Availability: ${input.assessment.availabilityPct}% against a ${input.assessment.uptimeTargetPct}% target → **${input.assessment.breach ? "SLA BREACH" : "no breach on availability"}**.`);
    lines.push(`- Affected transactions: **${input.assessment.affectedTransactions}** · degraded (slow but up): ${input.assessment.degradedTransactions}.`);
    lines.push(`- Revenue at risk: **${money(input.assessment.revenueAtRiskUsd)}** (degraded transactions weighted at ×${input.assessment.degradedSlowdownFactor}).`);
    lines.push(`- Recoverable service credit: **${money(input.assessment.creditUsd)}** — ${input.assessment.tierLabel}, applied to the ${money(input.assessment.monthlyFeeUsd)} example monthly fee, capped at the fee.`);
    lines.push("");
    lines.push("Calculation breakdown:");
    for (const b of input.assessment.breakdown) lines.push(`  - ${b}`);
    lines.push("");
    lines.push(`> ${input.assessment.slaNote}`);
  } else {
    lines.push("- Incident assessment not run for this report.");
  }
  lines.push("");

  /* Verify */
  lines.push("## 4 · Verify — independent cross-check (#55 companion)");
  lines.push("");
  if (input.verification) {
    const provider = input.verification.provenance
      ? `miner #${input.verification.provenance.minerId} (${input.verification.provenance.minerSlug}) at ${input.verification.provenance.baseUrl}`
      : "live Telegraph cross-check miner";
    lines.push(`- Verifier: ${provider}${input.verification.model ? ` · model ${input.verification.model}` : ""}.`);
    lines.push(`- Verdict: **${input.verification.verdict}** (approved: ${input.verification.approved}) · verified ${input.verification.counts.verified} / contradicted ${input.verification.counts.contradicted} / missing evidence ${input.verification.counts.missingEvidence}.`);
    if (input.verification.summary) lines.push(`- Verifier summary: "${input.verification.summary}".`);
    lines.push(`- Verifier seal: ${input.verification.sha256Seal} (the verifier's seal, not a hash of this report).`);
    lines.push("- The verdict is shown verbatim; NIGHTSHIFT never edits or re-grades it.");
  } else {
    lines.push("- Independent verification not run. Run it from the workflow before acting on the quantified claim.");
  }
  lines.push("");

  /* Investigate */
  lines.push("## 5 · Investigate — specialist intelligence from the network (#50/#55/#57)");
  lines.push("");
  if (input.investigation && input.investigation.outcomeKind !== "not_run") {
    lines.push(`- Intent: ${input.investigation.intent} · pinned miner: ${input.investigation.miner}.`);
    lines.push(`- Probe outcome: **${input.investigation.outcomeKind}**${input.investigation.priceUsd !== null ? ` · live offer: $${input.investigation.priceUsd}/ask` : ""}${input.investigation.detail ? ` · ${input.investigation.detail}` : ""}.`);
    lines.push("- The unpaid probe prices the ask and shows the exact x402 offer; payment completes through the Terminal's client-signed rail after explicit approval (never auto-signed here).");
  } else {
    lines.push("- Network investigation not run. The unpaid probe is free and prices the ask before any approval.");
  }
  lines.push("");

  /* Method */
  lines.push("## 6 · Sources, method and honest limits");
  lines.push("");
  lines.push("- Live status: public provider status feeds (statuspage.io summary JSON), collected at report time with per-feed round-trip latency recorded. Unreachable feeds are reported as unreachable.");
  lines.push(`- Telemetry analysis: ${input.telemetrySimulated ? "SIMULATED deterministic series (method demonstration)" : "authorised series"} — the detector and quantifier are provider-agnostic pure functions over TelemetrySample.`);
  lines.push("- SLA terms: EXAMPLE schedules carried in the provider registry — breach math and credit ladders are real, the terms are not a real contract.");
  lines.push(`- Quantifier assumptions stated: degraded transactions weighted at ×${DEGRADED_SLOWDOWN_FACTOR}; outage minutes read against the monthly credit ladder (conservative monthly-equivalent); revenue at risk is an exposure estimate, not booked loss.`);
  lines.push("- Not yet integrated (honest limits): authorised provider telemetry feeds, executed SLA contracts, transaction-level attribution. The workflow ships with those labeled as future wiring, not pretended.");

  return lines.join("\n");
}
