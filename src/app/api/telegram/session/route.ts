import { NextRequest, NextResponse } from "next/server";

import { USER_COOKIE, USER_SESSION_MAX_AGE_S, userSessionCookieValue, userSessionsAvailable } from "@/lib/api/auth";
import { validateInitData, initDataValidationAvailable } from "@/lib/telegram/initdata";
import { linkFor } from "@/lib/telegram/linking";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/telegram/session — the Mini App identity bridge.
 *
 * The Telegram client hands its SIGNED initData (proof, from Telegram's own
 * signature, that user X opened OUR Mini App) to this endpoint; the server
 * validates the signature against the bot token, enforces freshness, and —
 * when that Telegram identity is LINKED to a NIGHTSHIFT wallet (see
 * linking.ts for the wallet-signed handshake) — issues the SAME HttpOnly
 * user session cookie the browser wallet sign-in issues. The existing
 * frontend then works unmodified inside Telegram's webview: Buyer Desk, ACP
 * discovery, the console in read mode — every route that already accepts the
 * user cookie keeps accepting it.
 *
 * Trust chain, explicitly: Telegram signature → telegram user id → stored
 * link (created ONCE by a wallet signature) → session cookie. No cookie is
 * ever issued for an UNLINKED identity — the response says so honestly so
 * the Mini App can show the /link instructions.
 *
 * Fails closed: without TELEGRAM_BOT_TOKEN (signature check) or
 * NIGHTSHIFT_API_TOKEN (cookie HMAC key) no session is issued for anyone.
 */

export async function GET() {
  return NextResponse.json({
    miniAppAuth: initDataValidationAvailable(),
    sessions: userSessionsAvailable(),
  });
}

export async function POST(req: NextRequest) {
  let body: { initData?: unknown };
  try {
    body = (await req.json()) as { initData?: unknown };
  } catch {
    return NextResponse.json({ error: "body must be JSON: { initData }" }, { status: 400 });
  }

  if (!initDataValidationAvailable()) {
    return NextResponse.json({ error: "the server cannot validate Telegram identities (no bot token)" }, { status: 503 });
  }
  if (!userSessionsAvailable()) {
    return NextResponse.json({ error: "the server cannot issue sessions (no HMAC key configured)" }, { status: 503 });
  }

  const validated = validateInitData(typeof body.initData === "string" ? body.initData : undefined);
  if (!validated.ok) {
    return NextResponse.json({ error: validated.reason }, { status: 401 });
  }

  const link = await linkFor(validated.user.id);
  if (!link) {
    return NextResponse.json({
      mode: "unlinked",
      firstName: validated.user.firstName,
      username: validated.user.username ?? null,
      hint: "send /link to the NIGHTSHIFT bot, then sign the link message with your wallet",
    });
  }

  const cookieValue = userSessionCookieValue(link.address);
  if (!cookieValue) {
    return NextResponse.json({ error: "session issuance failed (no signing key)" }, { status: 503 });
  }
  const secure = process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
  const response = NextResponse.json({
    mode: "user",
    address: link.address,
    role: link.role,
    firstName: validated.user.firstName,
    username: validated.user.username ?? null,
  });
  response.cookies.set(USER_COOKIE, cookieValue, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: USER_SESSION_MAX_AGE_S,
  });
  return response;
}
