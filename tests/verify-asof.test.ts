/**
 * Claim verifier + as-of guard — hermetic tests (no network).
 *
 * Verifier: a fresh read inside tolerance confirms the claim; beyond
 * tolerance exposes it; a failed recheck stays unknown (never judged from a
 * failed read); unsupported families refuse honestly.
 * Guard: fresh timestamps confirm, aged ones go stale, impossible (future or
 * post-replay-date) timestamps are exposed, unparseable ones stay unknown.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { GET as verifyGET } from "@/app/api/miner/verify/route";
import { GET as asofGET, judgeAsOf } from "@/app/api/miner/asof/route";

const jsonRes = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function body(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

describe("claim verifier", () => {
  it("a fresh read reproducing the claim confirms it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonRes({ data: { amount: "100.00" } })));
    const res = await verifyGET(new NextRequest("http://localhost/api/miner/verify?slug=crypto&subject=btc&claim=100.9"));
    const out = await body(res);
    // 1.5% of 100 = 1.5 tolerance → 100.9 is inside
    expect(out.label).toBe("confirmed");
    expect(out.verdict).toBe("claim_verified");
    expect(Number(out.recheck_value)).toBe(100);
    expect(out.source).toMatch(/Coinbase.*recheck/);
  });

  it("a read contradicting the claim beyond tolerance exposes it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonRes({ data: { amount: "100.00" } })));
    const res = await verifyGET(new NextRequest("http://localhost/api/miner/verify?slug=crypto&subject=btc&claim=110"));
    const out = await body(res);
    expect(out.label).toBe("exposed");
    expect(Number(out.delta)).toBe(10);
    expect(String(out.reason)).toMatch(/exposed/);
  });

  it("a failed recheck stays unknown — no judgment from a failed read", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("boom", { status: 503 })));
    const res = await verifyGET(new NextRequest("http://localhost/api/miner/verify?slug=crypto&subject=btc&claim=100"));
    const out = await body(res);
    expect(out.verdict).toBe("unknown");
    expect(out.label).toBe("unknown");
    expect(String(out.reason)).toMatch(/failed.*stays unknown|neither confirmed nor exposed/);
  });

  it("unsupported families refuse honestly and static scores use absolute tolerance", async () => {
    const res = await verifyGET(new NextRequest("http://localhost/api/miner/verify?slug=fingerprint&subject=example.com&claim=1"));
    const out = await body(res);
    expect(out.verdict).toBe("unsupported_family");
    expect(String(out.reason)).toMatch(/no independent recheck path/);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonRes({
          vulnerabilities: [{ cve: { metrics: { cvssMetricV31: [{ cvssData: { baseScore: 10.0 } }] } } }],
        }),
      ),
    );
    const res2 = await verifyGET(new NextRequest("http://localhost/api/miner/verify?slug=cve&id=CVE-2021-44228&claim=10.05"));
    const out2 = await body(res2);
    expect(out2.label).toBe("confirmed"); // ±0.1 absolute — mirror rounding
  });
});

describe("as-of guard", () => {
  const NOW = Date.parse("2026-12-22T12:00:00Z");

  it("inside the window: confirmed with the age stated", () => {
    const j = judgeAsOf("2026-12-22T11:58:00Z", "crypto", NOW, NOW);
    expect(j.label).toBe("confirmed");
    expect(j.age_ms).toBe(120_000);
    expect(j.max_age_ms).toBe(5 * 60_000);
  });

  it("past the window: stale, with the honest age and no guessed refresh", () => {
    const j = judgeAsOf("2026-12-22T10:00:00Z", "crypto", NOW, NOW);
    expect(j.label).toBe("stale");
    expect(String(j.reason)).toMatch(/not current, and no refresh is guessed/);
  });

  it("a future timestamp is exposed as impossible", () => {
    const j = judgeAsOf("2026-12-22T13:00:00Z", "crypto", NOW, NOW);
    expect(j.label).toBe("exposed");
    expect(String(j.reason)).toMatch(/impossible/);
  });

  it("information dated after a pinned replay date is exposed, even if fresh relative to now", () => {
    const replayDate = Date.parse("2026-12-22T06:00:00Z");
    const j = judgeAsOf("2026-12-22T09:00:00Z", "cve", replayDate, NOW);
    expect(j.label).toBe("exposed"); // after the replay point, though before now
    expect(String(j.reason)).toMatch(/replay date/);
  });

  it("an unparseable timestamp stays unknown; slow families get wide windows", () => {
    expect(judgeAsOf("not-a-date", "cve", NOW, NOW).label).toBe("unknown");
    const staleCve = judgeAsOf("2026-12-10T00:00:00Z", "cve", NOW, NOW);
    expect(staleCve.label).toBe("confirmed"); // 12 days old — inside NVD's 30d window
  });

  it("the endpoint shapes the envelope for GET and refuses nothing-to-guard", async () => {
    const now = Date.parse("2026-12-22T12:00:00Z");
    const res = await asofGET(new NextRequest(`http://localhost/api/miner/asof?family=stock&retrieved_at=2026-12-22T11:59:00Z&now=${now}`));
    const out = await body(res);
    expect(out.verdict).toBe("as_of_guard");
    expect(out.label).toBe("confirmed");
    const res2 = await asofGET(new NextRequest("http://localhost/api/miner/asof"));
    const out2 = await body(res2);
    expect(out2.verdict).toBe("not_guarded");
  });
});
