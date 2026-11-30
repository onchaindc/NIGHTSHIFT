import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { singleRoomCache } from "@/lib/acp/room-cache";

/**
 * The one-signature room contract — written for the observed failure: the
 * Buyer Desk built a fresh ACP transport for every room access, and its
 * history effect re-ran on every jobs poll (the poll replaces the whole
 * jobs array, so the active job's identity churned each pass). Every pass
 * signed a fresh `acp-auth:<timestamp>` challenge, so the wallet's
 * sign-message modal popped every few seconds through the whole payment
 * journey. These tests pin the fix: ONE room per rail (one signature per
 * session), and a bounded backoff after a declined signature so automatic
 * retries never turn a dismissed prompt back into a storm.
 */

describe("singleRoomCache — the Buyer Desk's one-signature job-room contract", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens exactly one room and hands the SAME instance to every caller", async () => {
    const open = vi.fn(async () => ({ name: "room" }));
    const cache = singleRoomCache(open);

    // Concurrent callers share one open (the desk asks on every poll).
    const [a, b, c] = await Promise.all([cache.get(), cache.get(), cache.get()]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    expect(b).toBe(c);

    // Later calls ride the same room — no new transport, no new signature.
    await expect(cache.get()).resolves.toBe(a);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("a declined signature backs off: fast failure with the wallet untouched", async () => {
    const open = vi.fn(async () => {
      throw new Error("user rejected the request");
    });
    const cache = singleRoomCache(open, { backoffMs: 60_000 });

    await expect(cache.get()).rejects.toThrow("user rejected the request");
    expect(open).toHaveBeenCalledTimes(1);
    expect(cache.backingOff()).toBe(true);

    // Within the backoff window every retry fails fast WITHOUT calling the
    // factory — no wallet prompt, no signature request, no storm.
    await expect(cache.get()).rejects.toThrow(/recently declined/);
    await expect(cache.get()).rejects.toThrow(/recently declined/);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("after the backoff window one honest retry is allowed, and success is cached again", async () => {
    let attempts = 0;
    const open = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("signature declined");
      return { attempts };
    });
    const cache = singleRoomCache(open, { backoffMs: 60_000 });

    await expect(cache.get()).rejects.toThrow("signature declined");
    expect(cache.backingOff()).toBe(true);

    vi.advanceTimersByTime(61_000);
    expect(cache.backingOff()).toBe(false);

    const room = await cache.get();
    expect(open).toHaveBeenCalledTimes(2);
    expect(room).toEqual({ attempts: 2 });

    // The successful room is cached like any other — no re-open on reuse.
    await expect(cache.get()).resolves.toBe(room);
    expect(open).toHaveBeenCalledTimes(2);
  });
});
