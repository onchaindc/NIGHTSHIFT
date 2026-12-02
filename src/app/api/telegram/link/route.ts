import { NextRequest, NextResponse } from "next/server";

import { recoverMessageAddress } from "viem";

import { validateInitData } from "@/lib/telegram/initdata";
import { completeLink, createLinkCode, linkFor } from "@/lib/telegram/linking";
import { telegramLinkMessageValid } from "@/lib/telegram/link-message";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/telegram/link — complete the Telegram ↔ wallet handshake.
 *
 * Body: { code, address, message, signature }. The message MUST be the
 * canonical NIGHTSHIFT Telegram link template (code + telegram id + a fresh
 * timestamp), signed by the wallet whose address is presented. The code must
 * be the one the bot issued to THAT Telegram identity. On success the link
 * is stored and the Mini App can mint sessions for this identity from then
 * on (see /api/telegram/session).
 *
 * POST /api/telegram/link (alternative body: { initData }) — status lookup:
 * which wallet (if any) this Telegram identity is linked to. Read-only.
 *
 * Every failure says WHY, without echoing secret material.
 */

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "body must be JSON: { code, address, message, signature } or { initData }" }, { status: 400 });
  }

  // Status variant — and, with createCode:true, the Mini App's self-service
  // code issuance: a validated Telegram identity can get its own one-time
  // code without visiting the bot first (it is THEIR identity; the code
  // expires in 15 minutes and is single-use, so there is nothing to abuse).
  if (typeof body.initData === "string" && body.code === undefined) {
    const validated = validateInitData(body.initData);
    if (!validated.ok) return NextResponse.json({ error: validated.reason }, { status: 401 });
    const link = await linkFor(validated.user.id);
    if (body.createCode === true && !link) {
      const code = await createLinkCode({ id: validated.user.id, username: validated.user.username });
      return NextResponse.json({
        telegramUserId: validated.user.id,
        linked: false,
        code: code.code,
        expiresAt: new Date(code.expiresAt).toISOString(),
      });
    }
    return NextResponse.json({
      telegramUserId: validated.user.id,
      linked: Boolean(link),
      address: link?.address ?? null,
      role: link?.role ?? null,
    });
  }

  const { code, address, message, signature } = body as {
    code?: unknown;
    address?: unknown;
    message?: unknown;
    signature?: unknown;
  };
  if (typeof code !== "string" || typeof address !== "string" || typeof message !== "string" || typeof signature !== "string") {
    return NextResponse.json({ error: "body must carry { code, address, message, signature } strings" }, { status: 400 });
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    return NextResponse.json({ error: "address must be a 0x-prefixed 20-byte hex address" }, { status: 400 });
  }
  const shape = telegramLinkMessageValid(message);
  if (!shape.ok) return NextResponse.json({ error: shape.reason }, { status: 400 });

  const outcome = await completeLink({ code, address, message, signature });
  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.reason ?? "the link was refused" }, { status: 400 });
  }
  return NextResponse.json({
    linked: true,
    address: outcome.link!.address,
    role: outcome.link!.role,
    telegramUserId: outcome.link!.telegramUserId,
  });
}
