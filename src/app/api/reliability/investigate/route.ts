import { NextResponse } from "next/server";

import { isValidHostname, offerPriceUsd, probeReliabilityInvestigation } from "@/lib/reliability/investigate";
import { providerById } from "@/lib/reliability/telemetry";

/**
 * POST /api/reliability/investigate — the Investigate step (#50/#55/#57).
 *
 * Body: { providerId, host }
 *
 * Runs the UNPAID pre-flight of the canonical SERVER_UPTIME_MONITOR ask,
 * pinned to the NIGHTSHIFT netmonitor miner, for a host the operator wants
 * independently probed. The node validates the request and prices it; the
 * live x402 challenge comes back untouched. Nothing is signed here — payment
 * continues through the Terminal's client-signed rail after explicit approval.
 */
export const maxDuration = 45;

export async function POST(req: Request) {
  let body: { providerId?: unknown; host?: unknown };
  try {
    body = (await req.json()) as { providerId?: unknown; host?: unknown };
  } catch {
    return NextResponse.json({ error: "Send application/json with { providerId, host }." }, { status: 400 });
  }

  const provider = typeof body.providerId === "string" ? providerById(body.providerId) : null;
  if (!provider) {
    return NextResponse.json({ error: "Unknown providerId." }, { status: 400 });
  }
  const host = typeof body.host === "string" ? body.host.trim() : "";
  if (!isValidHostname(host)) {
    return NextResponse.json({ error: "host must be a bare hostname (e.g. api.provider.com), no scheme or path." }, { status: 400 });
  }

  const investigation = await probeReliabilityInvestigation(host);
  const outcome = investigation.outcome;
  if (outcome.kind === "challenge") {
    return NextResponse.json({
      status: "challenge",
      intent: investigation.intent,
      miner: investigation.miner,
      offer: {
        priceUsd: offerPriceUsd(outcome),
        approvedOffer: outcome.approvedOffer,
        rails: outcome.rails ?? null,
      },
      body: { intent: investigation.spec.intent, params: investigation.spec.params },
    });
  }
  if (outcome.kind === "rejected") {
    return NextResponse.json({ status: "rejected", intent: investigation.intent, miner: investigation.miner, status_code: outcome.status, text: outcome.text.slice(0, 300), node: outcome.body });
  }
  return NextResponse.json({ status: "unavailable", intent: investigation.intent, miner: investigation.miner, detail: outcome.detail });
}
