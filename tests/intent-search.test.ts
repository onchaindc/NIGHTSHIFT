import { describe, expect, it } from "vitest";
import { filterIntents } from "@/lib/terminal/intent-search";

/**
 * Pins the round-3 tester report: whole-phrase searches like "crypto price
 * usd" and "liquidity depth" used to find nothing because the matcher
 * required the phrase CONTIGUOUSLY — single words worked, natural phrases
 * didn't. The tokenizer reads underscores/hyphens as spaces, requires every
 * token, and falls back to any-token hits ranked by match count.
 */

const CATALOG = [
  { intent: "CRYPTO_PRICE_USD", description: "Spot price of a crypto asset in USD" },
  { intent: "LIQUIDITY_DEPTH", description: "Order-book liquidity depth for a pair" },
  { intent: "STOCK_PRICE_US_EQUITY", description: "US equity price" },
  { intent: "GAS_PRICE_GENERAL", description: "Current gas price on a chain" },
  { intent: "WEATHER_CHECK_TEMPERATURE", description: "Current temperature for a location" },
];

function intents(list: ReturnType<typeof filterIntents>) {
  return list.map((i) => i.intent);
}

describe("filterIntents (terminal intent search)", () => {
  it("matches the tester's natural phrase 'crypto price usd'", () => {
    expect(intents(filterIntents(CATALOG, "crypto price usd"))).toEqual(["CRYPTO_PRICE_USD"]);
  });

  it("matches the tester's 'liquidity depth'", () => {
    expect(intents(filterIntents(CATALOG, "liquidity depth"))).toEqual(["LIQUIDITY_DEPTH"]);
  });

  it("matches a single word (old behavior preserved)", () => {
    expect(intents(filterIntents(CATALOG, "crypto"))).toEqual(["CRYPTO_PRICE_USD"]);
  });

  it("reads underscores and hyphens as spaces", () => {
    expect(intents(filterIntents(CATALOG, "CRYPTO-PRICE usd"))).toEqual(["CRYPTO_PRICE_USD"]);
    expect(intents(filterIntents(CATALOG, "weather check temperature"))).toEqual(["WEATHER_CHECK_TEMPERATURE"]);
  });

  it("is case-insensitive", () => {
    expect(intents(filterIntents(CATALOG, "Crypto Price USD"))).toEqual(["CRYPTO_PRICE_USD"]);
  });

  it("searches descriptions too", () => {
    expect(intents(filterIntents(CATALOG, "spot price"))).toEqual(["CRYPTO_PRICE_USD"]);
    expect(intents(filterIntents(CATALOG, "order book"))).toEqual(["LIQUIDITY_DEPTH"]);
  });

  it("an extra non-matching word still finds every-token hits via any-token fallback", () => {
    // "crypto price eur" — 'eur' matches nothing; every-token fails, so the
    // fallback ranks by how many tokens matched: crypto(2) > gas(1).
    expect(intents(filterIntents(CATALOG, "crypto price eur"))).toEqual([
      "CRYPTO_PRICE_USD",
      "STOCK_PRICE_US_EQUITY",
      "GAS_PRICE_GENERAL",
    ]);
  });

  it("falls back to the closest hit when tokens spread across intents", () => {
    // "gas temperature" — no intent carries both; both one-token hits return,
    // best first.
    const got = intents(filterIntents(CATALOG, "gas temperature"));
    expect(got).toEqual(["GAS_PRICE_GENERAL", "WEATHER_CHECK_TEMPERATURE"]);
  });

  it("an all-punctuation query yields the honest empty state, not everything", () => {
    expect(filterIntents(CATALOG, "??? !!!")).toEqual([]);
  });

  it("duplicate tokens do not inflate the required count", () => {
    expect(intents(filterIntents(CATALOG, "crypto crypto crypto"))).toEqual(["CRYPTO_PRICE_USD"]);
  });

  it("an empty query returns the full catalog in order", () => {
    expect(filterIntents(CATALOG, "")).toEqual(CATALOG);
    expect(filterIntents(CATALOG, "   ")).toEqual(CATALOG);
  });
});
