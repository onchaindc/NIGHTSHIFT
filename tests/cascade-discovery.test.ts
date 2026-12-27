/**
 * Cascade discovery — the dynamic half, hermetic (no network).
 *
 * Pinned here: the newsmonitor miner reads keyless public feeds and receipts
 * every outcome (a blocked feed is reported per-feed, a total failure is an
 * honest upstream_error, a clean zero is no_new_items — never an invention);
 * the wikiwatch miner maps MediaWiki revisions to dated, linked receipts and
 * refuses to guess a page that wasn't named; and the discovery pass fires
 * the plan's asks at the miner endpoints, appends findings to the append-only
 * ledger, dedupes across passes, and labels its persistence honestly
 * (memory-only when no database is configured). A finding is evidence that
 * reporting exists — nothing in these tests treats it as a verified claim.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NextRequest } from "next/server";

import { __resetMinerxCacheForTests } from "@/lib/minerx";
import { parseRssItems, queryTerms, titleMatches } from "@/lib/feedparse";
import { handle as newsHandle } from "@/app/api/miner/newsmonitor/route";
import { handle as wikiHandle, extractPageTitle } from "@/app/api/miner/wikiwatch/route";
import {
  __resetDiscoveryLedgerForTests,
  DISCOVERY_PLAN,
  runDiscoveryPass,
} from "@/lib/cascade/discovery";
import { GET as discoverGET } from "@/app/api/cascade/discover/route";

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function req(url: string): NextRequest {
  return new NextRequest(`http://localhost${url}`);
}

const GOOGLE_RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Woolworths cyber - News</title>
<item><title><![CDATA[Retailer confirms new detail in cyber incident]]></title><link>https://example.com/wws-1</link><guid>wws-1</guid><pubDate>Sat, 26 Dec 2026 09:00:00 GMT</pubDate><source url="https://example.com">Example Wire</source></item>
<item><title>Second report: records advertised for sale remain unverified</title><link>https://example.org/wws-2</link><guid>wws-2</guid><pubDate>Fri, 25 Dec 2026 10:00:00 GMT</pubDate><source url="https://example.org">Other Outlet</source></item>
</channel></rss>`;

const ACSM_RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Australian Cybersecurity Magazine</title>
<item><title>Woolworths hackers advertise customer records for sale</title><link>https://acsm.test/woolworths-sale</link><pubDate>Thu, 24 Dec 2026 08:00:00 GMT</pubDate></item>
<item><title>Unrelated: linux kernel ships patch</title><link>https://acsm.test/kernel</link><pubDate>Thu, 24 Dec 2026 07:00:00 GMT</pubDate></item>
</channel></rss>`;

const WIKI_JSON = {
  query: {
    pages: [
      {
        title: "2026 Australian cyberattacks",
        revisions: [
          { revid: 101, timestamp: "2026-12-26T12:00:00Z", comment: "Added Coles guidance detail" },
          { revid: 100, timestamp: "2026-12-25T01:00:00Z", comment: "" },
        ],
      },
    ],
  },
};

beforeEach(() => {
  __resetMinerxCacheForTests();
  __resetDiscoveryLedgerForTests();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("feedparse", () => {
  it("parses RSS items with source attribution and ISO dates", () => {
    const items = parseRssItems(GOOGLE_RSS, "fallback");
    expect(items).toHaveLength(2);
    expect(items[0].title).toBe("Retailer confirms new detail in cyber incident");
    expect(items[0].source).toBe("Example Wire");
    expect(items[0].publishedAt).toBe("2026-12-26T09:00:00.000Z");
  });

  it("dedupes repeated URLs", () => {
    const twice = GOOGLE_RSS + GOOGLE_RSS;
    expect(parseRssItems(twice, "f")).toHaveLength(2);
  });

  it("matches titles only on content words of the query", () => {
    const terms = queryTerms("Woolworths cyber OR the A$ sale");
    expect(terms).toContain("woolworths");
    expect(terms).not.toContain("the");
    expect(titleMatches("Woolworths hackers advertise records", terms)).toBe(true);
    expect(titleMatches("linux kernel ships patch", terms)).toBe(false);
  });
});

describe("newsmonitor miner", () => {
  it("receipts items from both feeds (curated feed filtered by terms)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("news.google.com")) return new Response(GOOGLE_RSS, { status: 200 });
        if (url.includes("australiancybersecuritymagazine.com.au")) return new Response(ACSM_RSS, { status: 200 });
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );
    const res = await newsHandle(req("/api/miner/newsmonitor?q=Woolworths%20cyber"));
    const body = await res.json();
    expect(body.available).toBe(true);
    expect(body.verdict).toBe("monitored");
    // Google News search returns both items; ACSM contributes only the
    // matching one — the kernel item must not pass the term filter.
    expect(body.count).toBe(3);
    expect(body.items.map((i: { url: string }) => i.url)).not.toContain("https://acsm.test/kernel");
    expect(body.feeds).toHaveLength(2);
    expect(body.feeds.every((f: { status: string }) => f.status === "ok")).toBe(true);
  });

  it("reports a blocked feed per-feed instead of dropping it silently", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("news.google.com")) return new Response(GOOGLE_RSS, { status: 200 });
        return new Response("forbidden", { status: 403 });
      }),
    );
    const res = await newsHandle(req("/api/miner/newsmonitor?q=Woolworths%20cyber"));
    const body = await res.json();
    expect(body.verdict).toBe("monitored");
    expect(body.count).toBe(2);
    const acsm = body.feeds.find((f: { feed: string }) => f.feed === "acsm");
    expect(acsm.status).toBe("blocked");
    expect(acsm.note).toContain("403");
  });

  it("is an honest upstream_error when every feed fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 500 })),
    );
    const res = await newsHandle(req("/api/miner/newsmonitor?q=Woolworths%20cyber"));
    const body = await res.json();
    expect(body.available).toBe(false);
    expect(body.verdict).toBe("upstream_error");
    expect(body.reason).toContain("500");
    expect(body.items).toHaveLength(0);
  });

  it("refuses a too-short query", async () => {
    const res = await newsHandle(req("/api/miner/newsmonitor?q=ab"));
    const body = await res.json();
    expect(body.verdict).toBe("query_too_short");
    expect(body.available).toBe(false);
  });
});

describe("wikiwatch miner", () => {
  it("maps revisions to dated, linked receipts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        expect(String(input)).toContain("titles=2026");
        return jsonRes(WIKI_JSON);
      }),
    );
    const res = await wikiHandle(req("/api/miner/wikiwatch?page=2026%20Australian%20cyberattacks&limit=5"));
    const body = await res.json();
    expect(body.available).toBe(true);
    expect(body.verdict).toBe("watched");
    expect(body.revisions).toHaveLength(2);
    expect(body.revisions[0].url).toContain("oldid=101");
    // An empty edit summary is "(no summary)" — never invented content.
    expect(body.revisions[1].comment).toBe("(no summary)");
    expect(body.latestRevision).toBe("2026-12-26T12:00:00Z");
  });

  it("receipts a missing page as page_missing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonRes({ query: { pages: [{ title: "No Such Page", missing: true }] } })),
    );
    const res = await wikiHandle(req("/api/miner/wikiwatch?page=No%20Such%20Page"));
    const body = await res.json();
    expect(body.available).toBe(false);
    expect(body.verdict).toBe("page_missing");
  });

  it("never guesses a page that the ask did not name", async () => {
    const res = await wikiHandle(req("/api/miner/wikiwatch?query=what%20changed%20recently"));
    const body = await res.json();
    expect(body.verdict).toBe("page_not_identified");
    expect(extractPageTitle("…page '2026 Australian cyberattacks'")).toBe("2026 Australian cyberattacks");
    expect(extractPageTitle("anything", "Explicit_Title")).toBe("Explicit_Title");
  });
});

describe("discovery pass", () => {
  function stubMiners(): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/miner/newsmonitor")) {
          return jsonRes({
            available: true,
            verdict: "monitored",
            count: 2,
            items: [
              { title: "Report: Woolworths details", url: "https://example.com/wws-1", source: "Example Wire", publishedAt: "2026-12-26T09:00:00.000Z" },
              { title: "Report two", url: "https://example.org/wws-2", source: "Other Outlet", publishedAt: null },
            ],
          });
        }
        if (url.includes("/api/miner/wikiwatch")) {
          return jsonRes({
            available: true,
            verdict: "watched",
            canonicalPage: "2026 Australian cyberattacks",
            pageUrl: "https://en.wikipedia.org/wiki/2026_Australian_cyberattacks",
            revisions: [{ revid: 101, timestamp: "2026-12-26T12:00:00Z", comment: "Added detail", url: "https://en.wikipedia.org/wiki/2026_Australian_cyberattacks?oldid=101" }],
          });
        }
        return jsonRes({ error: "unexpected fetch" }, 500);
      }),
    );
  }

  it("fires the plan, appends findings, and labels memory-only persistence honestly", async () => {
    stubMiners();
    const pass = await runDiscoveryPass("https://test.local");
    expect(pass.incidentIds.length).toBeGreaterThan(0);
    expect(pass.asks.length).toBe(DISCOVERY_PLAN.length);
    // Within one pass, the same URL receipts once: the Woolworths news ask
    // takes the two news items and the first wikiwatch ask takes the
    // revision; every later news ask that returns the same items is a clean
    // no_new_items (content-addressed dedupe), not a duplicate finding.
    const receipted = pass.asks.filter((a) => a.outcome === "receipted");
    expect(receipted.map((a) => a.id).sort()).toEqual(["wws-news", "wws-wiki"]);
    expect(pass.asks.filter((a) => a.outcome === "no_new_items").length).toBe(DISCOVERY_PLAN.length - 2);
    // Every finding carries its receipt and question.
    expect(pass.newFindings).toHaveLength(3);
    for (const f of pass.newFindings) {
      expect(f.receipt.endpoint).toContain("/api/miner/");
      expect(f.question.length).toBeGreaterThan(0);
      expect(f.firstSeenAt).toBeTruthy();
    }
    expect(pass.persistence).toBe("memory-only");
    expect(pass.note).toContain("never a verified claim");
  });

  it("dedupes: the second pass re-receipts the asks but appends nothing", async () => {
    stubMiners();
    const first = await runDiscoveryPass("https://test.local");
    const second = await runDiscoveryPass("https://test.local");
    expect(second.newFindings).toHaveLength(0);
    expect(second.asks.every((a) => a.outcome === "no_new_items")).toBe(true);
    expect(second.knownFindings.length).toBe(first.newFindings.length);
  });

  it("scopes to one incident when asked, through the GET route", async () => {
    stubMiners();
    const res = await discoverGET(req("/api/cascade/discover?incidentId=woolworths-2026"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.incidentIds).toEqual(["woolworths-2026"]);
    expect(body.asks.every((a: { intent: string }) => a.intent === "newsmonitor" || a.intent === "wikiwatch")).toBe(true);
    expect(body.surface).toContain("/cascade");

    const missing = await discoverGET(req("/api/cascade/discover?incidentId=nope"));
    expect(missing.status).toBe(404);
    const known = await missing.json();
    expect(known.known).toContain("woolworths-2026");
  });
});
