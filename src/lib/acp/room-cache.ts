/**
 * ONE live job room per buyer rail — the fix for the signature-popup storm.
 *
 * The ACP SDK caches its `acp-auth` token PER TRANSPORT INSTANCE
 * (AcpHttpClient.ensureAuthenticated signs the wallet challenge only when
 * the instance has no token yet, or the token nears expiry). The Buyer Desk
 * used to build a fresh SseTransport for every room access while its history
 * effect re-ran on every jobs poll (the poll replaces the whole jobs array,
 * so the active job's object identity churns on each pass) — every pass
 * constructed a new transport with no token, signed a fresh
 * `acp-auth:<timestamp>` challenge, and the wallet showed its sign-message
 * modal again: a Privy popup every few seconds across the whole payment
 * journey. Handing out ONE room per rail means ONE signature per session,
 * re-signed only when the token genuinely nears expiry — the behavior the
 * SDK was designed for.
 *
 * The backoff bounds the dismissal case: when the buyer declines the
 * signature request, opening the room rejects. Automatic retries (the desk
 * polls continuously) must not immediately re-prompt the wallet — within
 * the backoff window get() fails fast WITHOUT touching the wallet, so a
 * dismissed signature costs at most one prompt per window, never one per
 * poll. The purchase itself never depends on the room: the requirement
 * rides the on-chain job description.
 */

export interface SingleRoomCache<T> {
  /**
   * The room: opened at most once (plus one honest retry per backoff window
   * after failures). `fresh` marks an EXPLICIT user act — a tap on the desk
   * or a purchase flow — and overrides the dismissal backoff: a buyer who
   * taps "load the notes" after having declined the signature is asking for
   * the prompt again, and the desk must not sit in backoff against the
   * person it is serving. Background callers (polls, effects) never pass it.
   */
  get(options?: { fresh?: boolean }): Promise<T>;
  /** True while a recent failure still blocks automatic re-opening. */
  backingOff(): boolean;
}

export function singleRoomCache<T>(
  open: () => Promise<T>,
  options: { backoffMs?: number } = {},
): SingleRoomCache<T> {
  const backoffMs = options.backoffMs ?? 60_000;
  let room: Promise<T> | null = null;
  let lastFailureAt = 0;
  return {
    get(cacheOptions?: { fresh?: boolean }): Promise<T> {
      if (room) return room;
      if (!cacheOptions?.fresh && Date.now() - lastFailureAt < backoffMs) {
        return Promise.reject(
          new Error("the job room signature was recently declined — the desk will ask for it again shortly"),
        );
      }
      room = open().then(
        (value) => value,
        (err: unknown) => {
          room = null;
          lastFailureAt = Date.now();
          throw err;
        },
      );
      return room;
    },
    backingOff(): boolean {
      return room === null && Date.now() - lastFailureAt < backoffMs;
    },
  };
}
