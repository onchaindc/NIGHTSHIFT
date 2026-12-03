/**
 * Service Assurance investigation — the Investigate step (#50/#55/#57).
 *
 * When detection fires or an operator wants a second opinion, the workflow
 * purchases specialist intelligence from the network: the canonical
 * SERVER_UPTIME_MONITOR ask pinned to the NIGHTSHIFT netmonitor miner. The
 * unpaid probe (probeAsk) validates the request and returns the live x402
 * challenge — the exact offer the user would approve. Nothing is signed here,
 * ever: payment continues through the Terminal's client-signed rail after
 * explicit approval, exactly like the Counterparty flow.
 */

import { probeAsk, type AskRequestSpec, type ProbeOutcome } from "@/lib/terminal/ask";

export const RELIABILITY_INVESTIGATION_INTENT = "SERVER_UPTIME_MONITOR";
export const RELIABILITY_INVESTIGATION_MINER = "nightshift-netmonitor";

/** A bare hostname (no scheme, no path) — what the netmonitor miner accepts. */
export function isValidHostname(host: string): boolean {
  return /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(host.trim());
}

export interface ReliabilityInvestigation {
  spec: AskRequestSpec;
  intent: string;
  miner: string;
  outcome: ProbeOutcome;
}

/** The challenged offer's price in USD cents→dollars, derived from the atomic amount. */
export function offerPriceUsd(outcome: ProbeOutcome): number | null {
  if (outcome.kind !== "challenge") return null;
  const amount = (outcome.approvedOffer as { amount?: unknown } | undefined)?.amount;
  return typeof amount === "string" && /^\d+$/.test(amount) ? Number(amount) / 10000 : null;
}

export async function probeReliabilityInvestigation(
  host: string,
  deps: { probeAskImpl?: typeof probeAsk } = {},
): Promise<ReliabilityInvestigation> {
  const spec: AskRequestSpec = {
    intent: RELIABILITY_INVESTIGATION_INTENT,
    params: { host: host.trim() },
    minerId: RELIABILITY_INVESTIGATION_MINER,
  };
  const outcome = await (deps.probeAskImpl ?? probeAsk)(spec);
  return { spec, intent: RELIABILITY_INVESTIGATION_INTENT, miner: RELIABILITY_INVESTIGATION_MINER, outcome };
}
