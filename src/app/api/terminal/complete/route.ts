import { NextResponse } from "next/server";
import { telegraphNodeUrl, telegraphFetch, decodeChallenge, extractReceipt } from "@/lib/telegraph/client";
import { recordTerminalOutcome } from "@/lib/terminal/store";
import { payerFromSettlement } from "@/lib/terminal/activity";
import { normalizeAskPath } from "@/lib/terminal/paths";
import { userAddressFromRequest } from "@/lib/api/auth";
import { assembleAskBody, type AskRequestSpec, type ExecuteOutcome } from "@/lib/terminal/ask";
import { withRefererIntent } from "@/lib/terminal/referer-intent";
import { asNativeAskBody } from "@/lib/terminal/native";
import type { TelegraphReceipt } from "@/lib/engine/types";

/** POST /api/terminal/complete — send a signed payment, record activity, return the answer. */
export const maxDuration = 60;

function normalizePayer(value: unknown): string | null {
  return typeof value === "string" && /^0x[a-fA-F0-9]{40}$/.test(value) ? value : null;
}

/** Payer attribution policy: the client's `payer` field is honored only when
 *  a verified session cookie proves the caller owns that address. Every
 *  other source is node-authoritative — the settlement header or the
 *  receipt the node itself wrote. Without this gate, an anonymous caller
 *  could record a failed attempt (with attacker-controlled goal text) as
 *  owned by any victim wallet and have it surface in that wallet's history. */
function payerFromReceipt(receipt: TelegraphReceipt | null): string | null {
  return normalizePayer(receipt?.payer);
}

/** Rebuild the ask spec from the exact body that was signed. */
function specFromPayload(payload: Record<string, unknown>): AskRequestSpec {
  const minerId =
    typeof payload.miner === "string" && payload.miner.trim().length > 0
      ? payload.miner.trim()
      : undefined;
  if (
    typeof payload.intent === "string" &&
    payload.intent.trim().length > 0 &&
    payload.params &&
    typeof payload.params === "object" &&
    !Array.isArray(payload.params)
  ) {
    return { intent: payload.intent.trim(), params: payload.params as Record<string, unknown>, minerId };
  }
  if (typeof payload.query === "string" && payload.query.trim().length > 0) {
    return { query: payload.query.trim(), minerId };
  }
  const nativeBody = asNativeAskBody(payload);
  if (nativeBody) return { rawBody: nativeBody, minerId };
  if (payload.rawBody !== undefined) return { rawBody: payload.rawBody, minerId };
  return { rawBody: payload, minerId };
}

function activityRef(activity: Awaited<ReturnType<typeof recordTerminalOutcome>>) {
  return activity.saved ? { id: activity.id, saved: true } : { saved: false, detail: activity.detail };
}

/** X-PAYMENT-RESPONSE is base64 JSON; only a real receipt is accepted. */
function receiptFromPaymentResponse(raw: string | null): ReturnType<typeof extractReceipt> {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as { receipt_hash?: unknown };
    if (typeof parsed.receipt_hash !== "string") return null;
    return parsed as unknown as NonNullable<ReturnType<typeof extractReceipt>>;
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  let input: {
    urlPath?: string;
    body?: unknown;
    paymentSignature?: string;
    paymentHeader?: string;
    paymentHeaderName?: string;
    payer?: string;
  };
  try {
    input = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }

  const urlPath = normalizeAskPath(input.urlPath ?? "/engine/v1/ask");
  if (!urlPath) {
    return NextResponse.json({ error: "only /engine/v1/ask paths are allowed" }, { status: 400 });
  }
  const paymentHeader = input.paymentHeader ?? input.paymentSignature;
  if (!paymentHeader) {
    return NextResponse.json({ error: "paymentSignature required" }, { status: 400 });
  }
  const paymentHeaderName = input.paymentHeaderName === "X-PAYMENT" ? "X-PAYMENT" : "PAYMENT-SIGNATURE";

  const payload = (input.body ?? {}) as Record<string, unknown>;
  const spec = specFromPayload(payload);
  const checked = assembleAskBody(spec);
  if ("error" in checked) {
    return NextResponse.json({ error: checked.error }, { status: 400 });
  }
  const claimedPayer = normalizePayer(input.payer);
  // Trust boundary: the claimed payer is only usable for attribution when the
  // caller's own signed-in session matches it.
  const sessionPayer = userAddressFromRequest(req);
  const trustedClaim =
    claimedPayer && sessionPayer && claimedPayer.toLowerCase() === sessionPayer.toLowerCase()
      ? claimedPayer
      : null;
  // Size guard before anything is forwarded or recorded: the node (and the
  // activity store) must not absorb unbounded request bodies. The chosen
  // intent is recovered from the Referer (the miner page links carry it) so a
  // pinned multi-intent miner is not refused with `intent_required` at payment.
  const nativeBody = asNativeAskBody(input.body);
  const bodyJson = JSON.stringify(nativeBody ?? withRefererIntent(input.body ?? {}, req));
  if (bodyJson.length > 200_000) {
    return NextResponse.json({ error: "request body too large (200 KB limit)" }, { status: 413 });
  }

  const node = telegraphNodeUrl();
  let res: Response | null = null;
  try {
    res = await telegraphFetch(`${node}${urlPath}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [paymentHeaderName]: paymentHeader,
      },
      body: bodyJson,
      signal: AbortSignal.timeout(55_000),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const detail = `The node could not be reached after signing: ${msg.slice(0, 220)}`;
    const activity = await recordTerminalOutcome(
      { kind: "failed", detail },
      spec,
      trustedClaim ?? undefined,
    );
    return NextResponse.json({ status: 502, error: detail, activity: activityRef(activity) });
  }
  if (!res) {
    return NextResponse.json({ status: 502, error: "The node did not return a response." }, { status: 502 });
  }

  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text.slice(0, 400);
  }

  const paymentResponse = res.headers.get("payment-response") ?? res.headers.get("x-payment-response");
  // Escrow answers carry the standard receipt in X-PAYMENT-RESPONSE (base64
  // JSON); the exact rail also sets X-TELEGRAPH-RECEIPT. Read both, so an
  // escrow purchase can be recorded in Activity instead of being session-only.
  const receipt = extractReceipt(res.headers) ?? receiptFromPaymentResponse(paymentResponse);
  const signalHash =
    parsed && typeof parsed === "object" && "signal_hash" in parsed
      ? String((parsed as { signal_hash?: string }).signal_hash ?? "")
      : "";

  // The signed proof is authoritative; the node's receipt is the next
  // authority; the client value is only trusted when the session owns it.
  const payer = payerFromSettlement(paymentResponse) ?? payerFromReceipt(receipt) ?? trustedClaim ?? undefined;

  if (res.status === 200 && signalHash) {
    if (receipt) {
      const approved = payload.offer as
        | { scheme?: string; network?: string; asset?: string; payTo?: string; amount?: string }
        | undefined;
      const outcome: ExecuteOutcome = {
        kind: "answered",
        urlPath,
        requestSent: input.body,
        offer: {
          scheme: approved?.scheme === "escrow" ? "escrow" : "exact",
          network: approved?.network ?? "eip155:11155111",
          asset: approved?.asset ?? "",
          payTo: approved?.payTo ?? "",
          amount: receipt.amount_uusdc ?? approved?.amount ?? "0",
        },
        result: (parsed as { result?: unknown }).result ?? parsed,
        signalHash,
        receipt,
        settlementHeader: paymentResponse ?? undefined,
        minerName: (parsed as { miner_name?: string }).miner_name,
        minerId: (parsed as { miner_id?: string }).miner_id,
      };
      const activity = await recordTerminalOutcome(outcome, spec, payer);
      return NextResponse.json({
        status: res.status,
        body: parsed,
        paymentResponse,
        // Normalized to base64 JSON for both rails, so the client can show the
        // committed hash and amount rather than a header blob or a blank.
        receipt: Buffer.from(JSON.stringify(receipt), "utf8").toString("base64"),
        activity: activityRef(activity),
      });
    }

    // The answer is real, but without the receipt header there is no honest
    // receipt to store. Deliver it and say plainly that activity was not saved.
    return NextResponse.json({
      status: res.status,
      body: parsed,
      paymentResponse,
      receipt: res.headers.get("x-telegraph-receipt"),
      activity: {
        saved: false,
        detail: "The node delivered an answer without a receipt header, so no activity record was written.",
      },
    });
  }

  const nodeBody = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  const nodeError = typeof nodeBody?.error === "string" ? nodeBody.error : null;
  // "payment required" is only the generic headline; `reason` is the node's
  // actual refusal (insufficient escrow, spent nonce, signer mismatch, …).
  const nodeReason = typeof nodeBody?.reason === "string" && nodeBody.reason.trim() ? nodeBody.reason.trim() : null;
  const detail =
    res.status === 402
      ? nodeReason ?? nodeError ?? "The signed payment did not verify. Nothing was re-sent or charged."
      : `The node answered HTTP ${res.status}${nodeReason ?? nodeError ? `: ${nodeReason ?? nodeError}` : ""}.`;

  const outcome: ExecuteOutcome =
    res.status === 402
      ? { kind: "payment_rejected", detail }
      : { kind: "failed", status: res.status, detail };
  const activity = await recordTerminalOutcome(outcome, spec, payerFromSettlement(paymentResponse) ?? trustedClaim ?? undefined);

  return NextResponse.json({
    status: res.status,
    body: parsed,
    paymentResponse,
    receipt: res.headers.get("x-telegraph-receipt"),
    ...(res.status === 402
      ? { challenge: decodeChallenge(res.headers.get("payment-required")), error: detail }
      : { error: detail }),
    activity: activityRef(activity),
  });
}
