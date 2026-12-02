/**
 * The canonical Telegram link message — PURE, client-safe (no server imports:
 * the Mini App signing page builds it in the browser, the server validates it).
 * Kept separate from linking.ts, which drags the persistence layer with it.
 */

/** The canonical link message — the Telegram-side twin of the web sign-in template. */
export function buildTelegramLinkMessage(input: { code: string; telegramUserId: number; atIso: string }): string {
  return [
    "NIGHTSHIFT Telegram link",
    `Code: ${input.code}`,
    `Telegram: ${input.telegramUserId}`,
    `Time: ${input.atIso}`,
    "Purpose: prove wallet ownership",
    "",
    "This signature links your wallet to your Telegram account. It is NOT a transaction and moves no funds.",
  ].join("\n");
}

/** Shape and freshness of a presented link message (±10 minutes clock slack). */
export function telegramLinkMessageValid(
  message: string,
): { ok: true; code: string; telegramUserId: number } | { ok: false; reason: string } {
  const m =
    /^NIGHTSHIFT Telegram link\nCode: ([A-Za-z0-9]{6})\nTelegram: (\d+)\nTime: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\nPurpose: prove wallet ownership/.exec(
      message,
    );
  if (!m) return { ok: false, reason: "the signed message is not the NIGHTSHIFT Telegram link template" };
  const time = Date.parse(m[3]);
  if (!Number.isFinite(time)) return { ok: false, reason: "the signed message carries an unreadable time" };
  if (Math.abs(Date.now() - time) > 10 * 60 * 1000) {
    return { ok: false, reason: "the signed message has expired — sign a fresh one and retry" };
  }
  return { ok: true, code: m[1], telegramUserId: Number(m[2]) };
}
