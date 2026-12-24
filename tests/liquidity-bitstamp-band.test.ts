/**
 * Bitstamp venue order-book path — hermetic tests (no network).
 *
 * Pinned here: depth is summed ONLY inside the stated band, per side (levels
 * beyond the band are excluded even when the book is deep); the venue-ask
 * parser reads the node's verbatim question shapes; both Bitstamp symbol
 * orders are tried; the quote currency converts to USD (USD/USDC 1:1 without
 * a fetch, ECB reference otherwise, and a failed read stays null — never a
 * guessed rate).
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { bandDepthUsd, parseVenueAsk, usdFactor, venuePairSymbol } from "@/app/api/miner/liquidity/route";

const MID = 100;

const jsonRes = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("bandDepthUsd — band-only, per-side", () => {
  const bids: [number, number][] = [[99.5, 2], [99.9, 1], [99.0, 10], [97, 100]];
  const asks: [number, number][] = [[100.5, 2], [101, 1], [102, 10], [110, 100]];

  it("asks: only levels ≤ mid*(1+band) count", () => {
    const r = bandDepthUsd(asks, MID, 0.01, "asks");
    expect(r.depth).toBeCloseTo(100.5 * 2 + 101 * 1, 6); // 102 and 110 sit OUTSIDE the 1% band
    expect(r.levels).toBe(2);
  });

  it("bids: only levels ≥ mid*(1-band) count — the boundary is inclusive", () => {
    const r = bandDepthUsd(bids, MID, 0.01, "bids");
    expect(r.depth).toBeCloseTo(99.5 * 2 + 99.9 * 1 + 99.0 * 10, 6); // 97.0 sits OUTSIDE the 1% band
    expect(r.levels).toBe(3);
  });

  it("a wider band pulls in more levels", () => {
    expect(bandDepthUsd(asks, MID, 0.02, "asks").levels).toBe(3);
    expect(bandDepthUsd(bids, MID, 0.02, "bids").levels).toBe(3);
  });

  it("bad levels are skipped, not counted", () => {
    const r = bandDepthUsd([[NaN, 1], [100.5, NaN], [100.5, 2]] as unknown as [number, number][], MID, 0.01, "asks");
    expect(r.depth).toBeCloseTo(201, 6);
    expect(r.levels).toBe(1);
  });
});

describe("parseVenueAsk — the node's verbatim shapes", () => {
  it("reads the scored bids-within-band question", () => {
    expect(parseVenueAsk("On Bitstamp VIRTUAL/USD on 2026-12-21, is there at least 233,200 USD of bids within 5% of the mid price?"))
      .toEqual({ base: "VIRTUAL", quote: "USD", side: "bids", bandPct: 0.05, threshold: 233200, thresholdCurrency: "USD" });
  });

  it("reads an asks question with the currency stated", () => {
    expect(parseVenueAsk("On Bitstamp BTC/USD, is there at least 5,000,000 USD of asks within 1% of the mid price?"))
      .toEqual({ base: "BTC", quote: "USD", side: "asks", bandPct: 0.01, threshold: 5000000, thresholdCurrency: "USD" });
  });

  it("no band and no threshold → full book, both sides", () => {
    expect(parseVenueAsk("Total liquidity of BTC/USD on bitstamp"))
      .toMatchObject({ base: "BTC", quote: "USD", side: "both", bandPct: null, threshold: null });
  });

  it("still parses a pair when the venue is not the gate", () => {
    expect(parseVenueAsk("USDC/WETH 0.05% pool on ethereum"))
      .toMatchObject({ base: "USDC", quote: "WETH", side: "both", bandPct: null, threshold: null });
  });

  it("no pair at all → null", () => {
    expect(parseVenueAsk("how deep is the pool on ethereum")).toBeNull();
  });
});

describe("venuePairSymbol", () => {
  it("tries both concatenation orders", () => {
    expect(venuePairSymbol("BTC", "USD")).toEqual(["btcusd", "usdbtc"]);
  });
});

describe("usdFactor", () => {
  it("USD and USDC are 1:1 with no fetch", async () => {
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    await expect(usdFactor("USD")).resolves.toBe(1);
    await expect(usdFactor("USDC")).resolves.toBe(1);
    expect(spy).not.toHaveBeenCalled();
  });

  it("EUR converts via the ECB reference", async () => {
    vi.stubGlobal("fetch", vi.fn(async (): Promise<Response> => jsonRes({ rates: { USD: 1.08 } })));
    await expect(usdFactor("EUR")).resolves.toBe(1.08);
  });

  it("a failed rate read stays null — never a guessed rate", async () => {
    vi.stubGlobal("fetch", vi.fn(async (): Promise<Response> => jsonRes({ error: "down" }, 503)));
    await expect(usdFactor("GBP")).resolves.toBeNull();
  });
});
