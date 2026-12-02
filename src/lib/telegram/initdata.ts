/**
 * Telegram Mini App `initData` validation — the official Bot API algorithm,
 * no third-party SDK on the server side.
 *
 * Telegram signs the initData string a Mini App receives at launch with the
 * BOT TOKEN (HMAC-SHA256 over the sorted `key=value` pairs, keyed by an
 * HMAC-SHA256 secret derived from the token with the literal key
 * "WebAppData"). Only the bot itself can validate it, which is exactly why
 * it must happen server-side: the signed initData is the ONLY proof a
 * Telegram client can offer that "this really is user X opening OUR app",
 * so it is the identity anchor for everything Telegram-related here.
 *
 * Security properties:
 *   - the hash check is constant-time (a leaked partial secret must not help
 *     a forger compare bytes faster);
 *   - `auth_date` freshness is enforced (a stolen initData string stays
 *     valid only for SIGNATURE_MAX_AGE_S — after that the same string can
 *     never open a session again);
 *   - the bot token never leaves the server and is never logged (reasons
 *     are static strings, never echoing initData contents).
 *
 * Fail-closed: without TELEGRAM_BOT_TOKEN nothing validates — the session
 * bridge refuses every request rather than trusting unsigned data.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

/** How long a signed initData string remains acceptable after its auth_date. */
export const INITDATA_MAX_AGE_S = 60 * 60; // one hour: Mini Apps send fresh initData on every launch

export interface TelegramUserView {
  id: number;
  firstName: string;
  username?: string;
  photoUrl?: string;
}

export type InitDataResult =
  | { ok: true; user: TelegramUserView; authDate: number }
  | { ok: false; reason: string };

function botToken(): string | null {
  const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
  return token || null;
}

/** True when this deployment can validate initData at all. */
export function initDataValidationAvailable(): boolean {
  return botToken() !== null;
}

/**
 * The canonical data-check string — built from URLSearchParams-DECODED
 * `key=value` pairs, `hash` excluded, `signature` INCLUDED, sorted, joined
 * by \n.
 *
 * This mirrors EXACTLY the algorithm of @telegram-apps/init-data-node (the
 * most widely deployed Telegram initData validator), verified against its
 * shipped source: `new URLSearchParams(value).forEach` collects DECODED
 * values, skips only `hash`, sorts the pairs, joins with \n, and HMACs with
 * the HMAC(token, "WebAppData") secret. The values Telegram signs are the
 * DECODED ones — the raw querystring (still percent-encoded, e.g.
 * user=%7B%22id%22…%7D) can NEVER produce a matching hash, because the
 * encoded and decoded forms of the user field always differ. (An earlier
 * canonicalization here used the raw string — that was the real-device
 * "failed the signature check" bug.)
 */
export function dataCheckString(raw: string): string {
  const pairs: string[] = [];
  new URLSearchParams(raw).forEach((value, key) => {
    if (key === "hash") return; // the hash never signs its own string
    pairs.push(`${key}=${value}`);
  });
  pairs.sort();
  return pairs.join("\n");
}

/**
 * The tolerant second canonicalization: `hash` AND `signature` excluded.
 *
 * Telegram's docs are ambiguous about the `signature` field: the third-party
 * (Ed25519) rules exclude it from the check string, while the battle-tested
 * bot-token HMAC implementations include it. Client versions may drift, so
 * the validator accepts the HMAC over EITHER decoded string — both keyed by
 * the same bot-token secret, so a forger without the token can produce
 * neither. Fail-closed still holds: no token, no match; a wrong hash under
 * both variants, no session.
 */
export function dataCheckStringExcludingSignature(raw: string): string {
  const pairs: string[] = [];
  new URLSearchParams(raw).forEach((value, key) => {
    if (key === "hash" || key === "signature") return;
    pairs.push(`${key}=${value}`);
  });
  pairs.sort();
  return pairs.join("\n");
}

function hmacHash(checkString: string, token: string): string {
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  return createHmac("sha256", secret).update(checkString).digest("hex");
}

/** The HMAC verification, exposed for tests: hex hash over the check string. */
export function computeInitDataHash(raw: string, token: string): string {
  return hmacHash(dataCheckString(raw), token);
}

/** Both candidate hashes a client could have presented for `raw`. */
export function initDataHashCandidates(raw: string, token: string): [string, string] {
  return [hmacHash(dataCheckString(raw), token), hmacHash(dataCheckStringExcludingSignature(raw), token)];
}

/**
 * Validate a raw initData string: signature, freshness, and a usable user.
 * `nowMs` is injectable for tests; production uses the wall clock.
 */
export function validateInitData(raw: string | undefined | null, nowMs: number = Date.now()): InitDataResult {
  const token = botToken();
  if (!token) return { ok: false, reason: "the server has no bot token configured — initData cannot be validated" };
  const value = (raw ?? "").trim();
  if (!value) return { ok: false, reason: "initData is missing — open this page from inside Telegram" };

  const params = new URLSearchParams(value);
  const presented = params.get("hash") ?? "";
  if (!presented) return { ok: false, reason: "initData carries no hash — it did not come from Telegram" };

  // Accept the HMAC over either canonicalization (see dataCheckString… above).
  // Constant-time compare against each candidate; on match, proceed.
  const [withSig, withoutSig] = initDataHashCandidates(value, token);
  const presentedBuf = Buffer.from(presented, "hex");
  const matches = [withSig, withoutSig].some((candidate) => {
    const c = Buffer.from(candidate, "hex");
    return c.length === presentedBuf.length && timingSafeEqual(c, presentedBuf);
  });
  if (!matches) {
    return { ok: false, reason: "initData failed the Telegram signature check" };
  }

  const authDateSeconds = Number.parseInt(params.get("auth_date") ?? "", 10);
  if (!Number.isFinite(authDateSeconds)) {
    return { ok: false, reason: "initData carries no readable auth_date" };
  }
  const ageS = Math.floor(nowMs / 1000) - authDateSeconds;
  if (ageS > INITDATA_MAX_AGE_S) {
    return { ok: false, reason: "initData is stale — reopen the Mini App from Telegram" };
  }
  if (ageS < -300) {
    // A small negative skew is clock drift; a large one is a replay of a
    // future-dated string, which no honest client can produce.
    return { ok: false, reason: "initData carries a future auth_date" };
  }

  const userJson = params.get("user");
  if (!userJson) return { ok: false, reason: "initData carries no user" };
  let parsed: { id?: unknown; first_name?: unknown; username?: unknown; photo_url?: unknown };
  try {
    parsed = JSON.parse(userJson) as typeof parsed;
  } catch {
    return { ok: false, reason: "initData user is unreadable" };
  }
  const id = typeof parsed.id === "number" ? parsed.id : Number(parsed.id);
  if (!Number.isFinite(id) || id <= 0) return { ok: false, reason: "initData user has no usable id" };
  return {
    ok: true,
    authDate: authDateSeconds,
    user: {
      id,
      firstName: typeof parsed.first_name === "string" ? parsed.first_name : "there",
      username: typeof parsed.username === "string" ? parsed.username : undefined,
      photoUrl: typeof parsed.photo_url === "string" ? parsed.photo_url : undefined,
    },
  };
}
