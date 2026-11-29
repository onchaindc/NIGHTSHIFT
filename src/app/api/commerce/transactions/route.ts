import { NextRequest, NextResponse } from "next/server";

import { userAddressFromRequest } from "@/lib/api/auth";
import {
  authorizeTransaction,
  bookCapacityService,
  cancelTransaction,
  fundTransaction,
  orderResellerPackage,
  refundTransaction,
  reviewTransactionDelivery,
  settleTransaction,
  startWork,
  submitTransactionDelivery,
  transactionView,
  listTransactionViewsFor,
} from "@/lib/commerce/engine";
import { getReceipt } from "@/lib/commerce/store";
import type { CommerceRailId } from "@/lib/commerce/engine-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sessionAddress(req: NextRequest): string | null {
  const address = userAddressFromRequest(req);
  return address && address.startsWith("0x") ? address.toLowerCase() : null;
}

function railOf(v: unknown): CommerceRailId | null {
  return v === "internal_record" || v === "in_app_credit" || v === "acp_escrow" ? v : null;
}

/**
 * GET /api/commerce/transactions — the caller's transactions across ALL four
 * capabilities, each with its honest stage label and rail notes. Wallet session.
 *
 * POST — action-based, wallet session required. The shared lifecycle actions
 * (the engine enforces who may act — buyer authorizes/reviews/settles-side,
 * provider starts/delivers/refunds-side):
 *   { action: "book", serviceId, rail, acceptanceCriteria?, deadline?, workflowId?, stepId? }
 *       — Capacity booking: price loaded from the live listing, never caller-supplied.
 *   { action: "orderPackage", packageId, rail }
 *       — Reseller order: buyer→reseller transaction at the package price plus
 *         per-component procurements at CURRENT listing prices; settlement
 *         reconciles the realized margin against what actually settled.
 *   { action: "authorize", id }                   — buyer approves these exact terms
 *   { action: "fund", id, acpJobKey? }            — rail-specific (credit transfer / escrow verification)
 *   { action: "start", id }                       — provider starts work
 *   { action: "deliver", id, note, artifactUrl? } — provider submits deliverable + evidence
 *   { action: "review", id, decision, note? }     — buyer accepts or disputes
 *   { action: "settle", id }                      — reconciliation, writes the hash-chained receipt
 *   { action: "cancel", id, reason? }             — honest exit while nothing has moved
 *   { action: "refund", id, reason? }             — provider refunds the credit rail
 */
export async function GET(req: NextRequest) {
  const address = sessionAddress(req);
  if (!address) {
    return NextResponse.json({ error: "sign in with your wallet to see your transactions" }, { status: 401 });
  }
  const transactions = await listTransactionViewsFor(address);
  return NextResponse.json({ transactions, total: transactions.length, address });
}

export async function POST(req: NextRequest) {
  const address = sessionAddress(req);
  if (!address) {
    return NextResponse.json({ error: "sign in with your wallet to act on a transaction" }, { status: 401 });
  }
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const action = body.action;
  const respond = (result: { ok: true; value: unknown } | { ok: false; error: string; status: number }, created = false) =>
    result.ok
      ? NextResponse.json({ transaction: result.value }, { status: created ? 201 : 200 })
      : NextResponse.json({ error: result.error }, { status: result.status });

  if (action === "book") {
    const rail = railOf(body.rail);
    if (!rail) return NextResponse.json({ error: 'rail must be "internal_record", "in_app_credit" or "acp_escrow"' }, { status: 400 });
    const result = await bookCapacityService({
      buyerWallet: address,
      serviceId: body.serviceId,
      rail,
      acceptanceCriteria: body.acceptanceCriteria,
      deadline: body.deadline,
      workflowId: body.workflowId,
      stepId: body.stepId,
    });
    return respond(result, true);
  }

  if (action === "orderPackage") {
    const rail = railOf(body.rail);
    if (!rail) return NextResponse.json({ error: 'rail must be "internal_record", "in_app_credit" or "acp_escrow"' }, { status: 400 });
    const result = await orderResellerPackage({ buyerWallet: address, packageId: body.packageId, rail });
    return respond(result, true);
  }

  if (action === "authorize") return respond(await authorizeTransaction(body.id, address));
  if (action === "fund") return respond(await fundTransaction(body.id, address, { acpJobKey: body.acpJobKey }));
  if (action === "start") return respond(await startWork(body.id, address));
  if (action === "deliver") return respond(await submitTransactionDelivery(body.id, address, { note: body.note, artifactUrl: body.artifactUrl }));
  if (action === "review") return respond(await reviewTransactionDelivery(body.id, address, body.decision, body.note));
  if (action === "settle") {
    const result = await settleTransaction(body.id, address);
    if (!result.ok) return respond(result);
    const receipt = result.value.receiptId ? await getReceipt(result.value.receiptId) : null;
    return NextResponse.json({ transaction: transactionView(result.value), receipt });
  }
  if (action === "cancel") return respond(await cancelTransaction(body.id, address, body.reason));
  if (action === "refund") return respond(await refundTransaction(body.id, address, body.reason));

  return NextResponse.json(
    { error: 'action must be "book", "orderPackage", "authorize", "fund", "start", "deliver", "review", "settle", "cancel" or "refund"' },
    { status: 400 },
  );
}
