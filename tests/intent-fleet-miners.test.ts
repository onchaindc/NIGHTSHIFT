/**
 * Hermetic replay tests for the eight intent-gap fleet miners:
 *   /api/miner/asx        — STOCK_PRICE_ASX_EQUITY (stockanalysis.com quotes + honest ASX-announcement block)
 *   /api/miner/sentiment  — SENTIMENT_ANALYSIS_GENERAL (deterministic lexicon, no network)
 *   /api/miner/yield      — CRYPTO_YIELD_RATE_GENERAL (DefiLlama pools, base/reward APY split)
 *   /api/miner/macro      — MACRO_ECONOMIC_INDICATOR_GENERAL (World Bank annual series)
 *   /api/miner/marketdata — FINANCIAL_DATA_GENERAL (market cap / volume / 52w range)
 *   /api/miner/tgn        — TELEGRAPH_KNOWLEDGE_GENERAL (live node catalogs + curated base)
 *   /api/miner/gridpower  — GRID_POWER_PRICE_GENERAL (Energinet Elspotprices)
 *   /api/miner/storm      — STORM_ALERT_GENERAL (NOAA NWS active alerts)
 *
 * HTTP reads ride a stubbed global fetch (the routes use fetch directly, not
 * the minerx transport); fixtures mirror the real upstream shapes verified
 * live from this sandbox on 2026-12-27. The tests pin the evaluator's question
 * forms, the honesty refusals (unknown symbol, unmapped indicator, uncovered
 * grid, non-US region, blocked announcements) and the envelope convention
 * (verified/label/confidence/reason/answer on every response).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { __resetMinerxCacheForTests } from "@/lib/minerx";

/* ------------------------------------------------------------------ fixtures */

// The route marks a quote stale when its trade date is more than 5 days old.
// Keep the fixture's trade date relative to today so this test does not rot.
const SA_TODAY = new Date().toISOString().slice(0, 10);
const SA_BHP = {
  status: 200,
  data: {
    c: 0.85, e: false, h: 58.95, l: 58.41, o: 58.5, p: 58.66, u: "2:15 PM AEDT",
    v: 3603370, cl: 57.81, cp: 1.47, ex: "ASX", mc: 206201708251, ms: "closed",
    pd: 58.66, td: SA_TODAY, ts: Date.now(), cdr: 1, ets: 0, h52: 68.77, l52: 55.21,
  },
};

const LLAMA_POOLS = {
  status: "success",
  data: [
    { project: "Lido", symbol: "STETH-ETH", chain: "Ethereum", apy: 3.1, apyBase: 3.1, apyReward: null, tvlUsd: 15_296_282_422, stablecoin: false },
    { project: "Aave V3", symbol: "USDC", chain: "Base", apy: 8.4, apyBase: 5.1, apyReward: 3.3, tvlUsd: 820_000_000, stablecoin: true },
    { project: "Venus", symbol: "USDT", chain: "BNB", apy: 2.1, apyBase: 2.1, apyReward: null, tvlUsd: 41_000_000, stablecoin: true },
  ],
};

const WB_ROWS = {
  lastupdated: "2026-12-16",
  rows: [
    { date: "2025", value: 2.9 },
    { date: "2024", value: 3.8 },
    { date: "2023", value: 5.2 },
  ],
};

const NWS_FL = {
  features: [
    { properties: { event: "Flood Warning", areaDesc: "Brevard, FL", severity: "Severe", headline: "Flood Warning issued", onset: "2026-12-27T10:00:00Z", ends: "2026-12-28T02:00:00Z" } },
    { properties: { event: "Rip Current Statement", areaDesc: "Coastal Volusia", severity: "Moderate", headline: "Rip currents", onset: "2026-12-27T06:00:00Z", ends: null } },
  ],
};

// Timestamps are computed relative to test time so the routes' "latest priced
// hour" filters (tsMs <= now) always see the fixture rows.
const T_NOW = Date.now();
const ELERING = {
  success: true,
  data: {
    fi: [
      { timestamp: Math.floor((T_NOW - 3_600_000) / 1000), price: 71.42 },
      { timestamp: Math.floor((T_NOW - 5_400_000) / 1000), price: 66.1 },
    ],
    ee: [{ timestamp: Math.floor((T_NOW - 3_600_000) / 1000), price: 61.2 }],
  },
};

const AWATTAR_DE = {
  data: [
    { start_timestamp: T_NOW - 3_600_000, end_timestamp: T_NOW, marketprice: 92.54, unit: "Eur/MWh" },
    { start_timestamp: T_NOW - 7_200_000, end_timestamp: T_NOW - 3_600_000, marketprice: 84.31, unit: "Eur/MWh" },
  ],
};

const AWATTAR_AT = {
  data: [{ start_timestamp: T_NOW - 3_600_000, end_timestamp: T_NOW, marketprice: 78.84 }],
};

const NODE_MINERS = Array.from({ length: 3052 }, (_, i) => ({ slug: `miner-${i}` })).concat([
  { slug: "nightshift-asx" }, { slug: "nightshift-storm" },
]);
const NODE_INTENTS = Array.from({ length: 137 }, (_, i) => ({ intent_id: `INTENT_${i}` }));

type FetchHandler = (url: string) => Response | null;

function stubFetch(handler: FetchHandler) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
      const res = handler(url);
      if (res) return res;
      throw new TypeError(`stubbed fetch: no fixture for ${url}`);
    }) as unknown as typeof fetch,
  );
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function call(route: string, query: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const mod = await import(`@/app/api/miner/${route}/route`);
  const res = await (mod as { GET: (req: NextRequest) => Promise<Response> }).GET(
    new NextRequest(`http://localhost/api/miner/${route}?${query}`),
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => __resetMinerxCacheForTests());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------ asx */

describe("asx — STOCK_PRICE_ASX_EQUITY", () => {
  it("quotes a live ASX price for a suffixed ticker ask", async () => {
    stubFetch((url) => (url.includes("stockanalysis.com/api/quotes/a/asx-BHP") ? json(200, SA_BHP) : null));
    const { body } = await call("asx", `query=${encodeURIComponent("What is the current share price of BHP.AX in AUD?")}`);
    expect(body.verdict).toBe("quoted");
    expect(body.price_aud).toBe(58.66);
    expect(body.trade_date).toBe(SA_TODAY);
    expect(body.week52_high).toBe(68.77);
    expect(String(body.answer)).toContain("A$58.66");
    expect(String(body.reason)).toContain("ASX-suffixed ticker");
  });

  it("resolves a well-known company name (Woolworths → WOW)", async () => {
    stubFetch((url) => (url.includes("asx-WOW") ? json(200, { ...SA_BHP, data: { ...SA_BHP.data, p: 31.42 } }) : null));
    const { body } = await call("asx", `query=${encodeURIComponent("What is the Woolworths share price right now?")}`);
    expect(body.code).toBe("WOW");
    expect(body.price_aud).toBe(31.42);
  });

  it("refuses to guess when no ASX code is named", async () => {
    const { body } = await call("asx", `query=${encodeURIComponent("How is the weather in Perth?")}`);
    expect(body.verdict).toBe("symbol_not_identified");
    expect(body.price_aud).toBeNull();
    expect(body.verified).toBe(false);
  });

  it("pins the honest announcements block (ASX gateway refuses datacenter egress)", async () => {
    stubFetch(() => json(404, { error_code: "uri-not-found" }));
    const { body } = await call("asx", `query=BHP&mode=announcements&code=BHP`);
    expect(body.verdict).toBe("announcements_blocked");
    expect(body.announcements).toBeNull();
    expect(String(body.answer)).toContain("refuses datacenter reads");
  });

  it("reports upstream_error without a price when the quote read fails", async () => {
    stubFetch(() => null);
    const { body } = await call("asx", `query=${encodeURIComponent("BHP share price")}`);
    expect(body.verdict).toBe("upstream_error");
    expect(body.price_aud).toBeNull();
  });
});

/* ------------------------------------------------------------------ sentiment */

describe("sentiment — SENTIMENT_ANALYSIS_GENERAL", () => {
  it("scores a negative review with matched terms and negation support", async () => {
    const { body } = await call(
      "sentiment",
      `query=${encodeURIComponent('What is the sentiment of this text?')}&text=${encodeURIComponent("The product broke after one day, terrible quality and support refused the refund.")}`,
    );
    expect(body.verdict).toBe("analyzed");
    expect(body.sentiment).toBe("Negative");
    expect(body.score_normalized as number).toBeLessThan(0);
    expect(body.negative_hits as number).toBeGreaterThan(0);
    expect(String(body.answer)).toContain("not an LLM judgment");
  });

  it("scores a positive sentence positive", async () => {
    const { body } = await call("sentiment", `text=${encodeURIComponent("Excellent service, fast delivery and I love the product. Very happy.")}`);
    expect(body.sentiment).toBe("Positive");
    expect(body.score as number).toBeGreaterThan(0);
  });

  it("handles negation: 'not good' is not positive", async () => {
    const { body } = await call("sentiment", `text=${encodeURIComponent("The update is not good at all.")}`);
    expect((body.score as number) <= 0).toBe(true);
    expect(body.negated_hits as number).toBeGreaterThan(0);
  });

  it("refuses to score when no text is supplied", async () => {
    const { body } = await call("sentiment", `query=${encodeURIComponent("sentiment")}`);
    expect(body.verdict).toBe("text_missing");
    expect(body.available).toBe(false);
  });

  it("is honest about an unmatched text: neutral, low confidence", async () => {
    const { body } = await call("sentiment", `text=${encodeURIComponent("The shipment left the warehouse on the fourth of March.")}`);
    expect(body.sentiment).toBe("Neutral");
    expect(body.confidence as number).toBeLessThanOrEqual(0.4);
    expect(String(body.answer)).toContain("no lexicon terms matched");
  });
});

/* ------------------------------------------------------------------ yield */

describe("yield — CRYPTO_YIELD_RATE_GENERAL", () => {
  it("quotes the top TVL pool with its base/reward APY split", async () => {
    stubFetch((url) => (url.includes("yields.llama.fi/pools") ? json(200, LLAMA_POOLS) : null));
    const { body } = await call("yield", `query=${encodeURIComponent("What is the current APY of Lido on ethereum?")}`);
    expect(body.verdict).toBe("quoted");
    expect(body.protocol).toBe("Lido");
    expect(body.best_apy).toBe(3.1);
    expect(body.best_apy).toBe(body.pools && (body.pools as { apy_base: number }[])[0].apy_base);
    expect(String(body.answer)).toContain("base/reward split");
  });

  it("keeps reward APY visibly separate from base yield", async () => {
    stubFetch((url) => (url.includes("yields.llama.fi/pools") ? json(200, LLAMA_POOLS) : null));
    const { body } = await call("yield", `query=aave usdc yields`);
    expect((body.pools as { apy_base: number; apy_reward: number }[])[0].apy_base).toBe(5.1);
    expect((body.pools as { apy_reward: number }[])[0].apy_reward).toBe(3.3);
  });

  it("is protocol_not_found when nothing matches", async () => {
    stubFetch((url) => (url.includes("yields.llama.fi/pools") ? json(200, LLAMA_POOLS) : null));
    const { body } = await call("yield", `query=${encodeURIComponent("APY of imaginary-protocol-xyz")}`);
    expect(body.verdict).toBe("protocol_not_found");
    expect(body.best_apy).toBeNull();
  });

  it("is upstream_error on a failed DefiLlama read", async () => {
    stubFetch(() => json(500, { error: "boom" }));
    const { body } = await call("yield", `query=lido apy`);
    expect(body.verdict).toBe("upstream_error");
  });
});

/* ------------------------------------------------------------------ macro */

describe("macro — MACRO_ECONOMIC_INDICATOR_GENERAL", () => {
  it("quotes the latest annual print with the previous year for context", async () => {
    stubFetch((url) => (url.includes("api.worldbank.org") && url.includes("FP.CPI.TOTL.ZG") ? json(200, [{ lastupdated: WB_ROWS.lastupdated }, WB_ROWS.rows]) : null));
    const { body } = await call("macro", `query=${encodeURIComponent("What was the latest CPI inflation print for Australia?")}`);
    expect(body.verdict).toBe("quoted");
    expect(body.country_iso).toBe("AUS");
    expect(body.latest_value).toBe(2.9);
    expect(body.latest_year).toBe("2025");
    expect(body.previous_value).toBe(3.8);
    expect(String(body.answer)).toContain("ANNUAL");
  });

  it("names monthly prints and policy rates as not served", async () => {
    stubFetch((url) => (url.includes("api.worldbank.org") ? json(200, [{ lastupdated: WB_ROWS.lastupdated }, WB_ROWS.rows]) : null));
    const { body } = await call("macro", `query=${encodeURIComponent("latest inflation print for Australia")}`);
    expect(String(body.answer)).toContain("not a live monthly read");
  });

  it("is indicator_not_mapped for an unknown indicator", async () => {
    const { body } = await call("macro", `query=${encodeURIComponent("What is the happiness index of Australia?")}`);
    expect(body.verdict).toBe("indicator_not_mapped");
    expect(body.latest_value).toBeNull();
  });

  it("is country_not_resolved when no country is named", async () => {
    const { body } = await call("macro", `query=${encodeURIComponent("What is the latest CPI inflation?")}`);
    expect(body.verdict).toBe("country_not_resolved");
  });
});

/* ------------------------------------------------------------------ marketdata */

describe("marketdata — FINANCIAL_DATA_GENERAL", () => {
  it("answers market cap and volume for a US ticker with the exchange stated", async () => {
    stubFetch((url) => (url.includes("/api/quotes/s/aapl") ? json(200, { data: { ...SA_BHP.data, p: 254.3, cp: -0.4, mc: 3_820_000_000_000, v: 41_903_200 } }) : url.includes("stockanalysis.com") ? json(404, { status: 404 }) : null));
    const { body } = await call("marketdata", `query=${encodeURIComponent("What is the market cap and volume of AAPL right now?")}`);
    expect(body.verdict).toBe("quoted");
    expect(body.exchange).toBe("US");
    expect(body.currency).toBe("USD");
    expect(body.market_cap).toBe(3_820_000_000_000);
    expect(body.volume).toBe(41_903_200);
    expect(String(body.answer)).toContain("market cap");
  });

  it("is not_listed when every covered exchange slug fails", async () => {
    stubFetch(() => json(404, { status: 404 }));
    const { body } = await call("marketdata", `query=${encodeURIComponent("market cap of ZZZZ")}`);
    expect(body.verdict).toBe("not_listed");
    expect(String(body.reason)).toContain("may not be listed");
  });

  it("is symbol_not_identified with no ticker in the question", async () => {
    const { body } = await call("marketdata", `query=${encodeURIComponent("give me the financial data")}`);
    expect(body.verdict).toBe("symbol_not_identified");
  });

  it("resolves an ordinary company from the trailing for/of phrase via the SEC registry (the 7364 fix)", async () => {
    stubFetch((url) => {
      if (url.includes("www.sec.gov/files/company_tickers.json")) {
        return json(200, { "0": { cik_str: 1533535, ticker: "BAM", title: "BROOKFIELD ASSET MANAGEMENT LTD." }, "1": { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." } });
      }
      if (url.includes("/api/quotes/s/bam")) return json(200, { data: { ...SA_BHP.data, p: 41.2, mc: 20_780_000_000, v: 2_100_000 } });
      if (url.includes("stockanalysis.com")) return json(404, { status: 404 });
      return null;
    });
    const { body } = await call("marketdata", `query=${encodeURIComponent("What is the market cap of Brookfield Asset Management?")}`);
    expect(body.verdict).toBe("quoted");
    expect(body.symbol).toBe("BAM");
    expect(body.market_cap).toBe(20_780_000_000);
  });

  it("resolves a non-curated token by name through CoinGecko's search API", async () => {
    stubFetch((url) => {
      if (url.includes("www.sec.gov/files/company_tickers.json")) return json(404, { status: 404 });
      if (url.includes("api.coingecko.com/api/v3/search")) return json(200, { coins: [{ id: "sui", name: "Sui", symbol: "SUI" }] });
      if (url.includes("api.coingecko.com/api/v3/simple/price")) return json(200, { sui: { usd: 3.42, usd_market_cap: 11_800_000_000, usd_24h_vol: 640_000_000 } });
      return null;
    });
    const { body } = await call("marketdata", `query=${encodeURIComponent("What is the market cap of Sui?")}`);
    expect(body.verdict).toBe("quoted");
    expect(body.exchange).toBe("crypto");
    expect(body.market_cap_usd).toBe(11_800_000_000);
  });
});

/* ------------------------------------------------------------------ tgn */

describe("tgn — TELEGRAPH_KNOWLEDGE_GENERAL", () => {
  function stubNode() {
    stubFetch((url) => {
      if (url.includes("/engine/v1/miners")) return json(200, NODE_MINERS);
      if (url.includes("/engine/v1/intents")) return json(200, NODE_INTENTS);
      return null;
    });
  }

  it("answers live miner/intent counts from the node catalogs, not memory", async () => {
    stubNode();
    const { body } = await call("tgn", `query=${encodeURIComponent("How many miners and intents are live on the Telegraph node right now?")}`);
    expect(body.verdict).toBe("answered");
    expect((body.live_counts as { miners: number }).miners).toBe(3054);
    expect((body.live_counts as { intents: number }).intents).toBe(137);
    expect((body.live_counts as { nightshift_miners: number }).nightshift_miners).toBe(2);
    expect(String(body.answer)).toContain("not a memorized number");
  });

  it("serves the curated registration conventions", async () => {
    stubNode();
    const { body } = await call("tgn", `query=${encodeURIComponent("How does miner registration with a YAML descriptor work?")}`);
    expect(body.verdict).toBe("answered");
    expect(body.topic).toBe("miner registration (yaml descriptor + bond)");
    expect((body.facts as string[]).join(" ")).toContain("bond");
  });

  it("answers an ecosystem application by name from the intent contract", async () => {
    stubNode();
    const { body } = await call("tgn", `question=${encodeURIComponent("What is TruthWire?")}`);
    expect(body.verdict).toBe("answered");
    expect(body.topic).toBe("truthwire (application built on telegraph)");
    expect(String(body.answer)).toContain("TruthWire");
    expect(String(body.answer)).toContain("application built on Telegraph");
  });

  it("lands a named-entity question on its own topic, not the generic overview", async () => {
    stubNode();
    const { body } = await call("tgn", `question=${encodeURIComponent("What is Alexandria in the Telegraph protocol?")}`);
    expect(body.verdict).toBe("answered");
    expect(body.topic).toBe("alexandria");
    expect(String(body.answer)).toContain("Alexandria");
  });

  it("brief is one complete sentence of at most 80 characters", async () => {
    stubNode();
    const { body } = await call("tgn", `question=${encodeURIComponent("What is Telegraph?")}`);
    expect(body.brief).toBeTruthy();
    expect(String(body.brief).length).toBeLessThanOrEqual(80);
    expect(String(body.brief).endsWith("intent-s")).toBe(false);
  });

  it("hedges out-of-scope questions with the protocol definition — never invented", async () => {
    stubNode();
    const { body } = await call("tgn", `query=${encodeURIComponent("What is the weather on the moon?")}`);
    expect(body.verdict).toBe("answered");
    expect(String(body.answer)).toContain("Telegraph is the network that measures and ranks intelligence");
    expect(String(body.reason)).toContain("never invented");
  });
});

/* ------------------------------------------------------------------ gridpower */

describe("gridpower — GRID_POWER_PRICE_GENERAL", () => {
  function stubGrid() {
    stubFetch((url) => {
      if (url.includes("dashboard.elering.ee/api/nps/price")) return json(200, ELERING);
      if (url.includes("api.awattar.de")) return json(200, AWATTAR_DE);
      return null;
    });
  }

  it("quotes the latest FI hour in EUR from Elering with the day average", async () => {
    stubGrid();
    const { body } = await call("gridpower", `query=${encodeURIComponent("What is the latest day-ahead electricity price for Finland in EUR?")}`);
    expect(body.verdict).toBe("quoted");
    expect(body.area).toBe("FI");
    expect(body.price_eur_mwh).toBe(71.42);
    expect(body.previous_price_eur_mwh).toBe(66.1);
    expect(String(body.answer)).toContain("Elering");
  });

  it("resolves place names to served zones (Helsinki → FI, Vienna → AT)", async () => {
    stubFetch((url) => (url.includes("api.awattar.at") ? json(200, AWATTAR_AT) : null));
    const { body } = await call("gridpower", `query=${encodeURIComponent("electricity price for Vienna right now")}`);
    expect(body.area).toBe("AT");
    expect(body.price_eur_mwh).toBe(78.84);
    expect(String(body.reason)).toContain("aWATTar's Austrian market feed");
  });

  it("answers coverage_gap for uncovered grids — stale copies are never quoted", async () => {
    const { body } = await call("gridpower", `query=${encodeURIComponent("What is the wholesale power price in Sydney (NEM) right now?")}`);
    expect(body.verdict).toBe("coverage_gap");
    expect(String(body.answer)).toContain("verified stale");
  });

  it("names the served list on area_not_resolved", async () => {
    const { body } = await call("gridpower", `query=${encodeURIComponent("power price for the moon grid")}`);
    expect(body.verdict).toBe("area_not_resolved");
    expect(String(body.reason)).toContain("FI, EE, LV, LT, DE, AT");
  });

  it("is upstream_error when the operator source fails", async () => {
    stubFetch(() => json(500, { error: "boom" }));
    const { body } = await call("gridpower", `query=${encodeURIComponent("day-ahead price for Finland")}`);
    expect(body.verdict).toBe("upstream_error");
  });
});

/* ------------------------------------------------------------------ storm */

describe("storm — STORM_ALERT_GENERAL", () => {
  it("ranks active alerts by severity and names the worst event", async () => {
    stubFetch((url) => (url.includes("api.weather.gov/alerts/active?area=FL") ? json(200, NWS_FL) : null));
    const { body } = await call("storm", `query=${encodeURIComponent("Are there any active storm or flood alerts for Florida right now?")}`);
    expect(body.verdict).toBe("alerts_active");
    expect(body.location).toBe("Florida");
    // "Rip Current Statement" is not a storm-family event — the count is
    // storm alerts only, and the Moderate rip-current advisory must not
    // outrank the Severe flood warning.
    expect(body.active_count).toBe(1);
    expect(body.worst_severity).toBe("severe");
    expect(body.worst_event).toBe("Flood Warning");
    expect(String(body.answer)).toContain("Flood Warning");
  });

  it("treats a clean board as no_active_alerts, not an error", async () => {
    stubFetch((url) => (url.includes("api.weather.gov") ? json(200, { features: [] }) : null));
    const { body } = await call("storm", `query=${encodeURIComponent("active alerts for Florida")}`);
    expect(body.verdict).toBe("no_active_alerts");
    expect(body.available).toBe(true);
    expect(String(body.answer)).toContain("no active storm, hurricane or severe-weather alerts");
  });

  it("answers a non-US location from the global GDACS feed — no refusal", async () => {
    stubFetch((url) => {
      if (url.includes("geocoding-api.open-meteo.com")) return json(200, { results: [{ name: "Sydney", latitude: -33.8688, longitude: 151.2093, country: "Australia", country_code: "AU", admin1: "New South Wales", feature_code: "PPLC" }] });
      if (url.includes("api.open-meteo.com/v1/forecast")) return json(200, { current: { wind_gusts_10m: 20.5, precipitation: 0.2 }, daily: { precipitation_probability_max: [10] } });
      if (url.includes("gdacs.org")) return json(200, "<rss><channel></channel></rss>");
      return null;
    });
    const { body } = await call("storm", `query=${encodeURIComponent("Is there a cyclone warning for Sydney Australia?")}`);
    expect(["alerts_active", "no_active_alerts"]).toContain(body.verdict);
    expect(body.country).toBe("Australia");
    expect(body.available).toBe(true);
  });

  it("is location_not_resolved without a resolvable place", async () => {
    const { body } = await call("storm", `query=${encodeURIComponent("storm alerts somewhere")}`);
    expect(body.verdict).toBe("location_not_resolved");
  });
});
