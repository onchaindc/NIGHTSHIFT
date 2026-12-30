import { NextRequest, NextResponse } from "next/server";

import { requestAuthorized, userAddressFromRequest } from "@/lib/api/auth";
import {
  paymentMode,
  paymentModeSwitchDurable,
  publicPaymentInfo,
  setPaymentMode,
  treasuryStanding,
  type PaymentMode,
} from "@/lib/payments/treasury";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/payments/mode — what the browser may know about payments: which
 * mode is active, the daily allowance and (for this caller) how many of its
 * paid uses are left today. Never any key material, address or secret.
 *
 * POST /api/payments/mode — operator only (bearer token or operator session):
 * { mode: "treasury" | "user" }. Switches between Treasury Mode and
 * user-funded payments at runtime, without a redeploy. The choice is stored
 * durably and overrides NIGHTSHIFT_TREASURY_MODE until changed again.
 */
export async function GET(req: NextRequest) {
  const mode = await paymentMode();
  const wallet = userAddressFromRequest(req);
  const standing = await treasuryStanding(req, wallet);
  return NextResponse.json({
    ...publicPaymentInfo(mode),
    active: mode === "treasury",
    usesToday: standing.uses,
    usesLeft: Math.max(0, standing.dailyUses - standing.uses),
    dailyCapCents: standing.capCents,
    ...(standing.unavailableReason && mode === "treasury" ? { unavailableReason: standing.unavailableReason } : {}),
  });
}

export async function POST(req: NextRequest) {
  if (!requestAuthorized(req)) {
    return NextResponse.json({ error: "only the operator can change the payment mode" }, { status: 401 });
  }
  let body: { mode?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON: { mode: \"treasury\" | \"user\" }" }, { status: 400 });
  }
  if (body.mode !== "treasury" && body.mode !== "user") {
    return NextResponse.json({ error: "mode must be \"treasury\" or \"user\"" }, { status: 400 });
  }
  if (!paymentModeSwitchDurable()) {
    return NextResponse.json(
      { error: "the payment mode cannot be switched at runtime here: this deployment has no durable store, so the choice would not survive. Set NIGHTSHIFT_TREASURY_MODE instead." },
      { status: 503 },
    );
  }
  const mode: PaymentMode = body.mode;
  await setPaymentMode(mode);
  return NextResponse.json({ ...publicPaymentInfo(mode), active: mode === "treasury", switchedAt: Date.now() });
}
