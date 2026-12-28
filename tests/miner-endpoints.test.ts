/**
 * Track 1 miner endpoints — CVE_LOOKUP_CVSS and STOCK_PRICE_US_EQUITY.
 *
 * These routes are what the Telegraph node's request builder and evaluators
 * hit. Pinned here: the question arrives verbatim and the identifier is
 * recovered from it; answers are shaped for the signal mapping
 * (confidence/verdict/reason); unknown ids and symbols are answered honestly
 * ("not found" / "not identified") rather than guessed; upstream failures
 * never turn into fabricated numbers; the score/price appear under every
 * alias the evaluators plausibly read.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The stock fallback ladder (Stooq, Nasdaq) rides node:http coreRequest —
// stubbing global fetch never reaches it, so the upstream-failure test hung
// on real egress (Yahoo 429s, Stooq blackholes) depending on the host. The
// flag below makes those two helpers return their HTTP 404 receipts
// deterministically; it is false everywhere else, so no other test changes.
const fallbackMocks = vi.hoisted(() => ({ hermetic404: false }));
vi.mock("@/lib/minerx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/minerx")>();
  return {
    ...actual,
    getText: ((...args: Parameters<typeof actual.getText>) =>
      fallbackMocks.hermetic404 ? Promise.reject(new Error("HTTP 404")) : actual.getText(...args)) as typeof actual.getText,
    getAllow404: ((...args: Parameters<typeof actual.getAllow404>) =>
      fallbackMocks.hermetic404 ? Promise.resolve({ status: 404, body: null }) : actual.getAllow404(...args)) as typeof actual.getAllow404,
    getJson: ((...args: Parameters<typeof actual.getJson>) =>
      fallbackMocks.hermetic404 ? Promise.reject(new Error("HTTP 404")) : actual.getJson(...args)) as typeof actual.getJson,
  };
});
import { NextRequest } from "next/server";

import { GET as cveGET, extractCveId } from "@/app/api/miner/cve/route";
import { GET as stockGET, extractSymbol } from "@/app/api/miner/stock/route";

const nvdPayload = (metrics: Record<string, unknown>, id = "CVE-2021-44228") => ({
  resultsPerPage: 1,
  vulnerabilities: [
    {
      cve: {
        id,
        published: "2021-12-10T10:15:00",
        descriptions: [{ lang: "en", value: "Apache Log4j2 JNDI features…" }],
        metrics,
      },
    },
  ],
});

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function req(url: string): NextRequest {
  return new NextRequest(`http://localhost${url}`);
}

beforeEach(() => {
  vi.restoreAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CVE miner — /api/miner/cve", () => {
  it("recovers the CVE id from a verbatim question and returns the NVD base score with aliases", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonRes(
          nvdPayload({
            cvssMetricV31: [
              { type: "Primary", cvssData: { baseScore: 10.0, baseSeverity: "CRITICAL", vectorString: "CVSS:3.1/AV:N" } },
              { type: "Secondary", cvssData: { baseScore: 9.9, baseSeverity: "CRITICAL", vectorString: "CVSS:3.1/x" } },
            ],
          }),
        ),
      ),
    );
    const res = await cveGET(req("/api/miner/cve?query=What%20is%20the%20CVSS%20score%20of%20CVE-2021-44228%3F"));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.available).toBe(true);
    expect(body.verdict).toBe("known_cve");
    expect(body.score).toBe(10.0);
    expect(body.base_score).toBe(10.0);
    expect(body.cvss_score).toBe(10.0);
    expect(body.severity).toBe("CRITICAL");
    expect(body.confidence).toBeGreaterThan(0.5);
    expect(String(body.reason)).toContain("CVE-2021-44228");
    // The primary metric wins over the secondary one.
    expect(body.vector_string).toBe("CVSS:3.1/AV:N");
  });

  it("answers a question without any CVE identifier honestly — never a guess", async () => {
    const res = await cveGET(req("/api/miner/cve?query=What%20is%20the%20weather%3F"));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.verdict).toBe("no_cve_identified");
    expect(body.score).toBeNull();
    expect(body.available).toBe(false);
  });

  it("distinguishes an unknown id (not found) from an existing one without CVSS (no metric)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonRes({ resultsPerPage: 0, vulnerabilities: [] })));
    const missing = (await cveGET(req("/api/miner/cve?cve_id=CVE-2099-0001")).then((r) => r.json())) as Record<string, unknown>;
    expect(missing.verdict).toBe("not_found_in_nvd");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonRes(nvdPayload({}))),
    );
    const noMetric = (await cveGET(req("/api/miner/cve?cve_id=CVE-2021-44228")).then((r) => r.json())) as Record<string, unknown>;
    expect(noMetric.verdict).toBe("no_cvss_recorded");
    expect(noMetric.score).toBeNull();
  });

  it("falls back through v3.0 and v2 when no v3.1 metric exists", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonRes(
          nvdPayload({
            cvssMetricV30: [{ type: "Primary", cvssData: { baseScore: 7.5, baseSeverity: "HIGH", vectorString: "CVSS:3.0/AV:N" } }],
            cvssMetricV2: [{ type: "Primary", cvssData: { baseScore: 5.0, baseSeverity: "MEDIUM", vectorString: "AV:N/AC:L" } }],
          }),
        ),
      ),
    );
    const body = (await cveGET(req("/api/miner/cve?cve_id=CVE-2015-1234")).then((r) => r.json())) as Record<string, unknown>;
    expect(body.score).toBe(7.5);
    expect(body.score_v2).toBe(5.0);
    expect(String(body.metric_source)).toContain("v3.0");
  });

  it("an upstream failure says so instead of fabricating a number", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonRes({ message: "boom" }, 503)));
    const body = (await cveGET(req("/api/miner/cve?cve_id=CVE-2021-44228")).then((r) => r.json())) as Record<string, unknown>;
    expect(body.verdict).toBe("upstream_error");
    expect(body.score).toBeNull();
    expect(body.confidence).toBe(0);
  });

  it("extractCveId handles spaced and lowercase ids", () => {
    expect(extractCveId("cvss of cve 2021 44228 please")).toBe("CVE-2021-44228");
    expect(extractCveId("score of CVE-2024-3094?")).toBe("CVE-2024-3094");
    expect(extractCveId("nothing here")).toBeNull();
  });
});

describe("stock miner — /api/miner/stock", () => {
  const yahooPayload = (price: number, symbol = "AAPL", currency = "USD", exchange = "NasdaqGS") => ({
    chart: {
      result: [
        {
          meta: {
            symbol,
            currency,
            fullExchangeName: exchange,
            regularMarketPrice: price,
            chartPreviousClose: price - 1.5,
            regularMarketTime: 1_700_000_000,
          },
        },
      ],
    },
  });

  it("recovers a ticker from a verbatim question and quotes the live price with aliases", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonRes(yahooPayload(358.54))));
    const res = await stockGET(req("/api/miner/stock?query=What%20is%20the%20current%20share%20price%20of%20%24AAPL%3F"));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.available).toBe(true);
    expect(body.verdict).toBe("quoted");
    expect(body.symbol).toBe("AAPL");
    expect(body.price).toBe(358.54);
    expect(body.regular_market_price).toBe(358.54);
    expect(body.last_price).toBe(358.54);
    expect(body.current_price).toBe(358.54);
    expect(body.currency).toBe("USD");
    expect(body.change).toBeCloseTo(1.5, 4);
    expect(body.confidence).toBeGreaterThan(0.5);
  });

  it("maps well-known company names to tickers (word-boundary, not substring)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonRes(yahooPayload(420.1, "MSFT"))));
    const body = (await stockGET(req("/api/miner/stock?query=What%20is%20Microsoft%20trading%20at%3F")).then((r) => r.json())) as Record<string, unknown>;
    expect(body.symbol).toBe("MSFT");
    expect(body.price).toBe(420.1);
  });

  it("never reads USD, US or NYSE as a ticker", () => {
    expect(extractSymbol("What is the price of NVDA in USD on the NYSE?")).toBe("NVDA");
    expect(extractSymbol("US market cap of Apple?")).toBe("AAPL");
    expect(extractSymbol("nothing numeric here")).toBeNull();
  });

  it("answers an unknown company honestly and an upstream failure says so", async () => {
    const body = (await stockGET(req("/api/miner/stock?query=What%20is%20the%20price%20of%20xyzzy%3F")).then((r) => r.json())) as Record<string, unknown>;
    expect(body.verdict).toBe("symbol_not_identified");
    expect(body.price).toBeNull();

    // The whole ladder agrees the symbol does not exist: Yahoo 404 (global
    // fetch stub), Stooq and Nasdaq 404 (hermetic fallback mocks above) —
    // which is exactly the definitive-404 classification, with no live
    // network on the path.
    fallbackMocks.hermetic404 = true;
    try {
      vi.stubGlobal("fetch", vi.fn(async () => jsonRes({ chart: { result: [] } }, 404)));
      const failed = (await stockGET(req("/api/miner/stock?symbol=NOPE")).then((r) => r.json())) as Record<string, unknown>;
      expect(failed.verdict).toBe("not_found_on_yahoo");
      expect(failed.price).toBeNull();
    } finally {
      fallbackMocks.hermetic404 = false;
    }
  });

  it("quotes exchange-suffixed ASX symbols live with the listing's own currency (WOW.AX → AUD/ASX)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonRes(yahooPayload(27.11, "WOW.AX", "AUD", "ASX"))));
    const res = await stockGET(req("/api/miner/stock?symbol=WOW.AX"));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.available).toBe(true);
    expect(body.verdict).toBe("quoted");
    expect(body.symbol).toBe("WOW.AX");
    expect(body.price).toBe(27.11);
    expect(body.regular_market_price).toBe(27.11);
    expect(body.currency).toBe("AUD");
    expect(body.exchange).toBe("ASX");
    // Honest aliasing: the AUD price is NOT a USD figure.
    expect(body.price_usd).toBeNull();
    expect(String(body.reason)).toContain("AUD 27.11");
  });

  it("recovers an exchange-suffixed ticker from a verbatim question (MPL.AX)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonRes(yahooPayload(5.43, "MPL.AX", "AUD", "ASX"))));
    const body = (await stockGET(req("/api/miner/stock?query=What%20is%20MPL.AX%20trading%20at%3F")).then((r) => r.json())) as Record<string, unknown>;
    expect(body.symbol).toBe("MPL.AX");
    expect(body.price).toBe(5.43);
    expect(body.currency).toBe("AUD");
  });

  it("treats a Yahoo 404 on a suffixed symbol as definitive and honestly skips the US-only ladder", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonRes({ chart: { result: [] } }, 404)));
    const body = (await stockGET(req("/api/miner/stock?symbol=WOW.AX")).then((r) => r.json())) as Record<string, unknown>;
    expect(body.verdict).toBe("not_found_on_yahoo");
    expect(body.price).toBeNull();
    expect(String(body.reason)).toContain("not attempted");
    expect(String(body.reason)).toContain("exchange-suffixed");
  });
});
