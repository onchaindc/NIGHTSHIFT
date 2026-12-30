import { NextResponse } from "next/server";

import { resolveMinerPin } from "@/lib/miner-activity";
import {
  assembleAskBody,
  probeAsk,
  type ApprovedOffer,
  type AskRequestSpec,
} from "@/lib/terminal/ask";
import { refererIntent } from "@/lib/terminal/referer-intent";
import { resolvePinnedNativeBody } from "@/lib/terminal/native";

/**
 * POST /api/terminal/preview — the UNPAID pre-flight of the terminal.
 *
 * Posts the assembled request to the node exactly as execution would, but
 * with no payment: the node validates input/routing BEFORE charging, so
 * invalid params, unknown miners and unroutable intents are detected here for
 * free. A valid request returns the live x402 challenge for approval.
 * Screens nothing: the node's own verdict is the displayed result.
 */

export interface PreviewBody {
  intent?: string;
  params?: Record<string, unknown>;
  query?: string;
  miner?: string;
  rawBody?: unknown;
}

function isApprovedOfferShape(v: unknown): v is ApprovedOffer {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.scheme === "string" &&
    typeof o.network === "string" &&
    typeof o.asset === "string" &&
    typeof o.payTo === "string" &&
    typeof o.amount === "string" &&
    /^\d+$/.test(o.amount)
  );
}

export function specFromBody(b: PreviewBody): AskRequestSpec {
  const spec: AskRequestSpec = {};
  if (typeof b.intent === "string" && b.intent.trim().length > 0) spec.intent = b.intent.trim();
  if (b.params !== undefined) spec.params = b.params;
  if (typeof b.query === "string" && b.query.trim().length > 0) spec.query = b.query;
  if (typeof b.miner === "string" && b.miner.trim().length > 0) spec.minerId = resolveMinerPin(b.miner.trim());
  if (b.rawBody !== undefined) spec.rawBody = b.rawBody;
  return spec;
}

export async function POST(req: Request) {
  let parsedBody: PreviewBody;
  try {
    const parsed = (await req.json()) as PreviewBody;
    parsedBody = parsed ?? {};
  } catch {
    return NextResponse.json({ status: "invalid", detail: "Send application/json." }, { status: 400 });
  }
  // A preview request never pays: any offer it carries is ignored and the
  // node is asked for a fresh, unpaid challenge.
  const spec = specFromBody(parsedBody);
  // The miner page links "Ask this miner" with the chosen intent in the page
  // URL; a pinned multi-intent miner refuses a query-only body, so the
  // already-chosen intent is recovered from the Referer here.
  if (spec.minerId && spec.query && !spec.intent) spec.intent = refererIntent(req);

  const assembled = assembleAskBody(spec);
  if ("error" in assembled) {
    // Local input validation failed: nothing is sent to the node.
    return NextResponse.json({ status: "invalid", detail: assembled.error, request: { error: assembled.error } }, { status: 400 });
  }
  let requestPreview: { path: string; body: unknown } = { path: assembled.urlPath, body: assembled.body };

  // The Terminal pays from the user's wallet. Prefer the escrow rail when the
  // node offers it so Ethereum Sepolia test USDC can pay without requiring a
  // separate Base Sepolia balance.
  let probe = await probeAsk(spec, { preferEscrow: true });

  // A pinned canonical ask can be refused by the node with 503 "could not
  // route" even when the miner's native form is accepted. Retry once in the
  // native pinned form (the miner's own endpoint + payload) when the catalog
  // names a single endpoint for that intent; the paid request then uses the
  // same native body.
  if (
    spec.minerId &&
    probe.kind === "rejected" &&
    (probe.status === 503 || /could not route this question now/i.test(probe.text))
  ) {
    const native = await resolvePinnedNativeBody(spec.minerId, spec);
    if (native) {
      const nativeProbe = await probeAsk({ rawBody: native.body, minerId: native.minerId }, { preferEscrow: true });
      if (nativeProbe.kind === "challenge") {
        probe = nativeProbe;
        requestPreview = { path: `/engine/v1/ask/${encodeURIComponent(native.minerId)}`, body: native.body };
      }
    }
  }

  switch (probe.kind) {
    case "challenge": {
      const extra =
        probe.escrow
          ? { name: "Telegraph USDC", version: undefined }
          : ((probe.challenge.accepts ?? []).find((a) => a.scheme === "exact" && a.network?.startsWith("eip155:"))?.extra as
              | { name?: string; version?: string }
              | undefined);
      const timeoutEntry = probe.escrow
        ? undefined
        : (probe.challenge.accepts ?? []).find((a) => a.scheme === "exact" && a.network?.startsWith("eip155:"));
      return NextResponse.json({
        status: "challenge",
        request: requestPreview,
        offer: probe.approvedOffer,
        payment: {
          x402Version: probe.challenge.x402Version ?? null,
          scheme: probe.approvedOffer.scheme,
          network: probe.approvedOffer.network,
          asset: probe.approvedOffer.asset,
          assetName: extra?.name ?? null,
          assetVersion: extra?.version ?? null,
          amount: probe.approvedOffer.amount,
          amountUsdCents: Math.round((Number(probe.approvedOffer.amount) / 10000) * 100) / 100,
          payTo: probe.approvedOffer.payTo,
          maxTimeoutSeconds: timeoutEntry?.maxTimeoutSeconds ?? null,
          resource: probe.challenge.resource ?? null,
        },
      });
    }
    case "rejected":
      return NextResponse.json(
        { status: "refused", httpStatus: probe.status, request: requestPreview, node: probe.body ?? probe.text },
        {},
      );
    case "unavailable":
      return NextResponse.json({ status: "unavailable", detail: probe.detail, request: requestPreview });
  }
}
