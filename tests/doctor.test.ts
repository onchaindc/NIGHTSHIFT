/**
 * Doctor MVP — hermetic tests (no network).
 *
 * Pinned here: a healthy miner passes all five free checks; a miner that
 * answers a nonsense probe with a scored value fails "honest unknown" as a
 * hallucination; a missing source fails check 4; phrasing disagreement fails
 * check 2; the run rate limit trips at the configured count; and the paid ask
 * is skipped (not charged) when the paid path is not wired.
 */

import { beforeEach, describe, expect, it } from "vitest";

import {
  __resetDoctorLimitsForTests,
  checkRunRate,
  runDoctor,
  type DoctorIo,
} from "@/lib/doctor";

const SLUG = "nightshift-cve";

function answer(score: number | null, verdict = "known_cve"): Record<string, unknown> {
  return {
    available: true,
    verdict,
    score,
    base_score: score,
    metric_source: score === null ? null : "CVSS v3.1 Primary from nvd@nist.gov",
    source: "NVD API 2.0 (services.nvd.nist.gov)",
    retrieved_at: "2026-12-24T09:00:00Z",
  };
}

function ioFor(sample: Record<string, unknown>, opts?: { phrasingValues?: (number | null)[]; unknown?: Record<string, unknown>; headers?: Record<string, string> }): DoctorIo {
  const calls: string[] = [];
  let phraseIndex = 0;
  return {
    fetchJson: async (url) => {
      calls.push(url);
      const decoded = decodeURIComponent(url.split("query=")[1] ?? "");
      if (decoded.includes("CVE-2099-0000")) {
        return { status: 200, body: opts?.unknown ?? answer(null, "not_found_in_nvd"), headers: opts?.headers ?? {} };
      }
      if (calls.filter((c) => !c.includes("CVE-2099-0000")).length > 1 && opts?.phrasingValues) {
        const v = opts.phrasingValues[phraseIndex++] ?? null;
        return { status: 200, body: answer(v), headers: opts?.headers ?? {} };
      }
      return { status: 200, body: sample, headers: opts?.headers ?? { "access-control-allow-origin": "*" } };
    },
  };
}

beforeEach(() => __resetDoctorLimitsForTests());

describe("runDoctor — the healthy path", () => {
  it("passes all five free checks on a well-behaved miner", async () => {
    const r = await runDoctor("6227", ioFor(answer(10.0)), { base: "https://x" });
    expect(r.slug).toBe(SLUG);
    expect(r.miner_id).toBe(6227);
    expect(r.checks.map((c) => c.status)).toEqual(["pass", "pass", "pass", "pass", "pass"]);
    expect(r.verdict).toBe("pass");
    expect(r.grade).toBe("A");
    expect(r.paid_ask?.status).toBe("skip"); // paid not requested
  });

  it("accepts the bare slug without the nightshift- prefix", async () => {
    const r = await runDoctor("cve", ioFor(answer(10.0)), { base: "https://x" });
    expect(r.slug).toBe(SLUG);
  });

  it("lists eligible slugs for an unknown input", async () => {
    await expect(runDoctor("not-a-miner", ioFor(answer(10.0)))).rejects.toThrow(/not-a-miner/);
  });
});

describe("runDoctor — the failure paths", () => {
  it("fails honest-unknown when a nonsense probe returns a scored value", async () => {
    const r = await runDoctor(SLUG, ioFor(answer(10.0), { unknown: answer(7.5, "ok") }), { base: "https://x" });
    const unknown = r.checks.find((c) => c.id === "unknown");
    expect(unknown?.status).toBe("fail");
    expect(unknown?.detail).toContain("HALLUCINATION");
    expect(r.grade).toBe("C");
  });

  it("fails contract fields when the scored field is missing", async () => {
    const r = await runDoctor(SLUG, ioFor({ verdict: "known_cve", source: "NVD" }), { base: "https://x" });
    expect(r.checks.find((c) => c.id === "contract")?.status).toBe("fail");
  });

  it("warns on source+date when only the source is present", async () => {
    const body = answer(10.0);
    delete body.retrieved_at;
    const r = await runDoctor(SLUG, ioFor(body), { base: "https://x" });
    const src = r.checks.find((c) => c.id === "source");
    expect(src?.status).toBe("warn");
    expect(src?.detail).toContain("date");
  });

  it("fails the phrasings check when the scored value drifts", async () => {
    const r = await runDoctor(SLUG, ioFor(answer(10.0), { phrasingValues: [10.0, 9.8, 10.0, 10.0, 7.4] }), { base: "https://x" });
    expect(r.checks.find((c) => c.id === "phrasings")?.status).toBe("fail");
  });

  it("warns on CORS when no Access-Control-Allow-Origin is served", async () => {
    const r = await runDoctor(SLUG, ioFor(answer(10.0), { headers: {} }), { base: "https://x" });
    const lc = r.checks.find((c) => c.id === "latency_cors");
    expect(lc?.status).toBe("warn");
    expect(lc?.detail).toContain("CORS");
  });

  it("runs the paid ask when wired and records the receipt", async () => {
    const io = ioFor(answer(10.0));
    io.paidAsk = async (q, budgetCents) => {
      expect(budgetCents).toBe(100);
      expect(q).toContain("CVE-2021-44228");
      return { costUsd: 0.01, receiptHash: "rcpt_test_1", rail: "exact", amountUusdc: "10000", servingMiner: "6227", signalHash: "sig1" };
    };
    const r = await runDoctor(SLUG, io, { base: "https://x", paid: true });
    expect(r.paid_ask?.status).toBe("pass");
    expect(r.paid_ask?.receipt_hash).toBe("rcpt_test_1");
  });

  it("skips the paid ask without charging when the path is not wired", async () => {
    const r = await runDoctor(SLUG, ioFor(answer(10.0)), { base: "https://x", paid: true });
    expect(r.paid_ask?.status).toBe("skip");
    expect(r.paid_ask?.receipt_hash).toBeNull();
    expect(r.paid_ask?.detail).toContain("not configured");
  });
});

describe("rate limit and caps", () => {
  it("trips the run rate limit at the configured count", () => {
    let ok = true;
    for (let i = 0; i < 10; i++) ok = checkRunRate("tester");
    expect(ok).toBe(true);
    expect(checkRunRate("tester")).toBe(false);
    expect(checkRunRate("other-caller")).toBe(true);
  });
});
