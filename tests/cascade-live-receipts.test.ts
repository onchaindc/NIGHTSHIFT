/**
 * Cascade live miner receipts — /api/cascade/incidents?live=1
 *
 * Pins how the Cascade page consumes the fleet's registered specialist
 * miners: DNS + TLS reads of the affected organisations' own domains plus
 * live share quotes for the ASX-listed ones, each receipted with an honest
 * verified flag (a failed or refused read is a receipt that says so, never
 * a guess). Hermetic: the route's internal miner calls are intercepted at
 * global fetch, no network on the path.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NextRequest } from "next/server";

import { __resetMinerxCacheForTests } from "@/lib/minerx";
import { GET as incidentsGET } from "@/app/api/cascade/incidents/route";

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function req(url: string): NextRequest {
  return new NextRequest(`http://localhost${url}`);
}

const DNS_OK = { available: true, verdict: "ok", reason: "Resolved live: A/MX/NS/TXT records present." };
const SSL_OK = { available: true, verdict: "pass", reason: "Read the live certificate served on :443; chain valid." };
const STOCK_OK = {
  available: true,
  verdict: "quoted",
  symbol: "WOW.AX",
  price: 27.11,
  currency: "AUD",
  market_time: "2026-12-27T05:00:00.000Z",
  exchange: "ASX",
  answer: "WOW.AX is trading at AUD 27.11.",
};

function stubMiners(stock: Record<string, unknown>): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/miner/dns")) return jsonRes(DNS_OK);
      if (url.includes("/api/miner/ssl")) return jsonRes(SSL_OK);
      if (url.includes("/api/miner/stock")) return jsonRes(stock);
      return jsonRes({ error: "unexpected internal fetch" }, 500);
    }),
  );
}

beforeEach(() => {
  __resetMinerxCacheForTests();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("cascade live receipts — the page's miner consumption", () => {
  it("attaches DNS, TLS and a live share-quote receipt for the woolworths incident", async () => {
    stubMiners(STOCK_OK);
    const res = await incidentsGET(req("/api/cascade/incidents?incidentId=woolworths-2026&live=1"));
    const body = (await res.json()) as { liveEvidence?: { receipts: Array<Record<string, unknown>>; rail?: string } };
    const receipts = body.liveEvidence?.receipts ?? [];
    const kinds = receipts.map((r) => String(r.endpoint));
    expect(receipts).toHaveLength(3);
    expect(kinds.some((u) => u.includes("/api/miner/dns"))).toBe(true);
    expect(kinds.some((u) => u.includes("/api/miner/ssl"))).toBe(true);
    expect(kinds.some((u) => u.includes("/api/miner/stock"))).toBe(true);
    const stock = receipts.find((r) => String(r.endpoint).includes("/api/miner/stock"))!;
    expect(stock.verified).toBe(true);
    expect(String(stock.summary)).toContain("WOW.AX");
    expect(String(stock.summary)).toContain("AUD");
    expect(String(stock.summary)).toContain("ASX");
    expect(String(body.liveEvidence?.rail)).toContain("live share quotes");
  });

  it("receipts a refused quote as an honest negative — verified stays false, nothing is guessed", async () => {
    stubMiners({ available: false, verdict: "symbol_not_identified", reason: "No US-listed ticker or known company name in the question — no quote is guessed." });
    const res = await incidentsGET(req("/api/cascade/incidents?incidentId=woolworths-2026&live=1"));
    const body = (await res.json()) as { liveEvidence?: { receipts: Array<Record<string, unknown>> } };
    const stock = (body.liveEvidence?.receipts ?? []).find((r) => String(r.endpoint).includes("/api/miner/stock"))!;
    expect(stock.verified).toBe(false);
    expect(String(stock.summary)).toContain("honest negative");
  });

  it("keeps DNS/TLS receipts while the stock read fails upstream — the rest of the graph still receipts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/miner/dns")) return jsonRes(DNS_OK);
        if (url.includes("/api/miner/ssl")) return jsonRes(SSL_OK);
        // A true network failure (not an HTTP error response): fetch itself
        // rejects, which is the path the receipt's catch clause exists for.
        throw new Error("upstream exploded");
      }),
    );
    const res = await incidentsGET(req("/api/cascade/incidents?incidentId=woolworths-2026&live=1"));
    const body = (await res.json()) as { liveEvidence?: { receipts: Array<Record<string, unknown>> } };
    const receipts = body.liveEvidence?.receipts ?? [];
    expect(receipts).toHaveLength(3);
    const stock = receipts.find((r) => String(r.endpoint).includes("/api/miner/stock"))!;
    expect(stock.verified).toBe(false);
    expect(String(stock.summary)).toContain("live read failed upstream");
    const dns = receipts.find((r) => String(r.endpoint).includes("/api/miner/dns"))!;
    expect(dns.verified).toBe(true);
  });

  it("does not attach live evidence without live=1", async () => {
    stubMiners(STOCK_OK);
    const res = await incidentsGET(req("/api/cascade/incidents?incidentId=woolworths-2026"));
    const body = (await res.json()) as { liveEvidence?: unknown };
    expect(body.liveEvidence).toBeUndefined();
  });
});
