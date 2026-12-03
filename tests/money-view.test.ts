import { describe, expect, it } from "vitest";

import { buildMoneyView, LIST_PRICE_USD_CENTS, type MoneyInputs } from "@/lib/money-view";
import { PEER_CATALOG, peerBySlug, peerUrl, buyPeerCall } from "@/lib/peer-ledger";

/**
 * The money page prints profit. These tests pin the arithmetic and the
 * honesty rules: settled money and volume × list price never blend, a peer
 * that answers "unavailable" is not an error, and every catalog entry names
 * a real verified probe.
 */

function inputs(overrides: Partial<MoneyInputs> = {}): MoneyInputs {
  return {
    serving: {
      rows: [
        { slug: "nightshift-fx", requests: 6, intentCount: 3 },
        { slug: "nightshift-crypto", requests: 53, intentCount: 1 },
      ],
      networkCatalogAvailable: true,
      runsLogged: 12,
      logWindow: 240,
    },
    buying: {
      rows: [
        { ts: 1, peerName: "Truvian", intent: "ONCHAIN_TX_LOOKUP_GENERAL", request: "0x…", status: "ok", latencyMs: 500, listedCostUsdCents: 1, settledCostUsdCents: 0, summary: "confirmed" },
        { ts: 2, peerName: "Gauge", intent: "LIVE_PORT_CONGESTION_GENERAL", request: "Helsinki", status: "no_answer", latencyMs: 300, listedCostUsdCents: 1, settledCostUsdCents: 0, summary: "peer answered without a usable result" },
      ],
      purchases: 2,
      listedCostUsdCents: 0,
      settledCostUsdCents: 0,
    },
    commerce: { transactions: 1, agreedUsdCents: 500, settledUsdCents: 500, settledCount: 1, packagesListed: 2 },
    paidRuns: { entries: 3, totalUsdCents: 120, last24hUsdCents: 20 },
    ...overrides,
  };
}

describe("buildMoneyView", () => {
  it("bills serving at the network list price and totals the per-miner rows", () => {
    const v = buildMoneyView(inputs());
    expect(v.serving.totalRequests).toBe(59);
    expect(LIST_PRICE_USD_CENTS).toBe(1);
    expect(v.serving.billedAtListUsdCents).toBe(59);
  });

  it("keeps settled peer money (zero) apart from listed peer money", () => {
    const v = buildMoneyView(inputs());
    expect(v.buying.listedCostUsdCents).toBe(2);
    expect(v.buying.settledCostUsdCents).toBe(0);
  });

  it("computes the modeled margin as billing − peer list − paid-run spend", () => {
    const v = buildMoneyView(inputs());
    expect(v.margin.modeledUsdCents).toBe(59 - 2 - 120);
  });

  it("computes the settled net from receipts, peer settled cost and paid-run spend", () => {
    const v = buildMoneyView(inputs());
    expect(v.margin.settledNetUsdCents).toBe(500 - 0 - 120);
  });

  it("adds a staleness note when the network catalog is unreachable", () => {
    const v = buildMoneyView(
      inputs({
        serving: { rows: [], networkCatalogAvailable: false, runsLogged: 0, logWindow: 240 },
      }),
    );
    expect(v.notes.some((n) => n.includes("unreachable"))).toBe(true);
    expect(v.serving.billedAtListUsdCents).toBe(0);
  });
});

describe("peer ledger", () => {
  it("lists only verified peers with a probe note and a $0.01 list price", () => {
    expect(PEER_CATALOG.length).toBeGreaterThanOrEqual(4);
    for (const p of PEER_CATALOG) {
      expect(p.verified).toMatch(/^\d{4}-\d{2}-\d{2}:/);
      expect(p.listedPriceUsdCents).toBe(1);
      expect(p.listedPriceRawUsdc).toBe(10000);
      expect(p.summary.length).toBeGreaterThan(20);
    }
  });

  it("resolves catalog entries by slug and rejects unknown ones", async () => {
    expect(peerBySlug("truvian-onchain-truth")?.team).toBe("Truvian");
    const bought = await buyPeerCall("not-a-peer", "x");
    expect(bought.error).toContain("unknown peer");
  });

  it("validates the peer URL input before spending a call", () => {
    const peer = PEER_CATALOG[0];
    expect(() => peerUrl(peer, "   ")).toThrow();
    expect(() => peerUrl(peer, "x".repeat(801))).toThrow();
    expect(peerUrl(peer, "  0xabc  ")).toContain(`${peer.path}?${peer.param}=0xabc`);
  });
});

describe("classify", () => {
  it("rebuilds the answer from Gauge-shaped structured payloads", async () => {
    const { classify } = await import("@/lib/peer-ledger");
    const r = classify(
      { port: "Helsinki (Helsingfors) (FIHEL)", vessels_waiting: 0, wait_hours: 0.04, congestion_level: "low" },
      200,
    );
    expect(r.status).toBe("ok");
    expect(r.summary).toContain("Helsinki");
    expect(r.summary).toContain("0 vessels waiting");
    expect(r.summary).toContain("low");
  });

  it("keeps an explicit unavailable verdict as no_answer, not an error", async () => {
    const { classify } = await import("@/lib/peer-ledger");
    const r = classify({ status: "ok", quote_available: false, summary: "Insufficient data. This destination has fully priced prepaid packages only up to 5 kg." }, 200);
    expect(r.status).toBe("no_answer");
    expect(r.summary).toContain("Insufficient data");
  });

  it("treats a non-200 as an error with the status in the summary", async () => {
    const { classify } = await import("@/lib/peer-ledger");
    expect(classify({}, 502).status).toBe("error");
    expect(classify({}, 502).summary).toBe("HTTP 502");
  });
});
