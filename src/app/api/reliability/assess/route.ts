import { NextResponse } from "next/server";

import { assessSlaBreach, detectDegradation } from "@/lib/reliability/analysis";
import { providerById, simulatedTelemetrySeries, SIMULATED_SERIES_LABEL } from "@/lib/reliability/telemetry";

/**
 * POST /api/reliability/assess — the Quantify step (#44) with the Detect step
 * (#42) alongside.
 *
 * Body: { providerId, outageMinutes, degradedMinutes?, transactionsPerMinute,
 *         avgOrderValueUsd, monthlyProviderFeeUsd }
 *
 * The SLA math is real and every formula is echoed in the breakdown; the
 * merchant profile is the CALLER'S OWN numbers (echoed back verbatim). The
 * degradation detection runs on the provider's SIMULATED demonstration series
 * (labeled) — the method is the deliverable until authorised feeds connect.
 */
export const maxDuration = 30;

const MAX_OUTAGE_MINUTES = 43_200; // a full month
const MAX_TPM = 1_000_000;
const MAX_USD = 100_000_000;

function finiteNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Send application/json with { providerId, outageMinutes, degradedMinutes?, transactionsPerMinute, avgOrderValueUsd, monthlyProviderFeeUsd }." }, { status: 400 });
  }

  const provider = typeof body.providerId === "string" ? providerById(body.providerId) : null;
  if (!provider) {
    return NextResponse.json({ error: `Unknown providerId. Registered: ${["coinbase", "plaid", "circle", "twilio", "cloudflare", "infura"].join(", ")}.` }, { status: 400 });
  }

  const outageMinutes = finiteNumber(body.outageMinutes);
  if (outageMinutes === null || outageMinutes < 0 || outageMinutes > MAX_OUTAGE_MINUTES) {
    return NextResponse.json({ error: `outageMinutes must be a number between 0 and ${MAX_OUTAGE_MINUTES}.` }, { status: 400 });
  }
  const degradedMinutes = body.degradedMinutes === undefined ? 0 : finiteNumber(body.degradedMinutes);
  if (degradedMinutes === null || degradedMinutes < 0 || degradedMinutes > MAX_OUTAGE_MINUTES) {
    return NextResponse.json({ error: `degradedMinutes must be a number between 0 and ${MAX_OUTAGE_MINUTES}.` }, { status: 400 });
  }

  const transactionsPerMinute = finiteNumber(body.transactionsPerMinute);
  const avgOrderValueUsd = finiteNumber(body.avgOrderValueUsd);
  const monthlyProviderFeeUsd = finiteNumber(body.monthlyProviderFeeUsd);
  if (transactionsPerMinute === null || transactionsPerMinute < 0 || transactionsPerMinute > MAX_USD) {
    return NextResponse.json({ error: `transactionsPerMinute must be a number between 0 and ${MAX_USD}.` }, { status: 400 });
  }
  if (avgOrderValueUsd === null || avgOrderValueUsd < 0 || avgOrderValueUsd > MAX_USD) {
    return NextResponse.json({ error: `avgOrderValueUsd must be a number between 0 and ${MAX_USD}.` }, { status: 400 });
  }
  if (monthlyProviderFeeUsd === null || monthlyProviderFeeUsd < 0 || monthlyProviderFeeUsd > MAX_USD) {
    return NextResponse.json({ error: `monthlyProviderFeeUsd must be a number between 0 and ${MAX_USD}.` }, { status: 400 });
  }

  const assessment = assessSlaBreach({
    provider,
    outageMinutes,
    degradedMinutes,
    merchant: { transactionsPerMinute, avgOrderValueUsd, monthlyProviderFeeUsd },
  });

  const series = simulatedTelemetrySeries(provider.id);
  const detection = detectDegradation(series.samples, { uptimeTargetPct: provider.sla.uptimeTargetPct });

  return NextResponse.json({
    status: "assessed",
    assessment,
    detection,
    telemetry: { simulated: true, label: SIMULATED_SERIES_LABEL, windowMinutes: series.windowMinutes, stepMinutes: series.stepMinutes },
  });
}
