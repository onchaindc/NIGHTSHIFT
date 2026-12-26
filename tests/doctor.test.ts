/**
 * Doctor MVP — hermetic tests (no network).
 *
 * Pinned here: a healthy miner passes all five free checks; a miner that
 * answers a nonsense probe with a scored value fails "honest unknown" as a
 * hallucination; a missing source fails check 4; phrasing disagreement fails
 * check 2; the run rate limit trips at the configured count; and the paid ask
 * is skipped (not charged) when the paid path is not wired.
 *
 * Hardening pins: guardedFetchJson is the ONLY outbound door (HTTPS-only,
 * metadata/loopback/private DNS refused, redirects revalidated, Doctor
 * User-Agent); the paid ask is capped per miner AND fleet-wide per day with a
 * kill switch; and the limiter scope — nothing but /api/doctor is limited, so
 * the node's evaluator traffic and Rita's card reads can never be blocked by
 * the doctor.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NextRequest, NextResponse } from "next/server";

import {
  DOCTOR_USER_AGENT,
  __resetDoctorLimitsForTests,
  chargePaidCap,
  checkRunRate,
  guardedFetchJson,
  paidCapBlockReason,
  paidCapGlobalPerDay,
  paidCapPerDay,
  paidKillSwitchOn,
  runDoctor,
  runRateLimitPerHour,
  type DoctorIo,
} from "@/lib/doctor";
import { setSsrfResolverForTests, type ResolveFn } from "@/lib/watch/ssrf";
import { config as proxyConfig, proxy } from "@/proxy";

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

  it("the paid ask targets the miner under test: the transport is handed 6227, not the auto router", async () => {
    const targets: Array<{ minerId: number; slug: string }> = [];
    const io = ioFor(answer(10.0));
    io.paidAsk = async (_query, _budgetCents, target) => {
      targets.push({ ...target });
      return { costUsd: 0.01, receiptHash: "rcpt_ok", rail: "x402", amountUusdc: "10000", servingMiner: "6227", signalHash: "sig" };
    };
    const r = await runDoctor("6227", io, { base: "https://x", paid: true });
    expect(targets).toEqual([{ minerId: 6227, slug: "nightshift-cve" }]);
    expect(r.paid_ask?.status).toBe("pass");
  });

  it("the 6331-vs-6227 case: a receipt naming a different miner is a WARN, never a pass", async () => {
    // The ask was pinned to miner 6227 (nightshift-cve); the node's answer
    // came back with a receipt that names miner 6331 instead. Whatever the
    // receipt settled, it is NOT evidence that 6227 works: WARN, verdict warn.
    const io = ioFor(answer(10.0));
    io.paidAsk = async (_query, _budgetCents, target) => {
      expect(target.minerId).toBe(6227); // the ask was aimed at 6227
      return { costUsd: 0.01, receiptHash: "rcpt_6331", rail: "x402", amountUusdc: "10000", servingMiner: "6331", signalHash: "sig_6331" };
    };
    const r = await runDoctor("6227", io, { base: "https://x", paid: true });
    expect(r.paid_ask?.status).toBe("warn");
    expect(r.paid_ask?.detail).toContain("node served a different miner");
    expect(r.paid_ask?.detail).toContain("6331");
    expect(r.paid_ask?.serving_miner).toBe("6331");
    expect(r.paid_ask?.receipt_hash).toBe("rcpt_6331");
    expect(r.verdict).toBe("warn");
    expect(r.grade).toBe("B");
  });

  it("a receipt that names no serving miner is a WARN, not a pass", async () => {
    const io = ioFor(answer(10.0));
    io.paidAsk = async () => ({ costUsd: 0.01, receiptHash: "rcpt_anon", rail: "x402", amountUusdc: "10000", servingMiner: null, signalHash: "sig" });
    const r = await runDoctor("6227", io, { base: "https://x", paid: true });
    expect(r.paid_ask?.status).toBe("warn");
    expect(r.paid_ask?.detail).toContain("names no serving miner");
    expect(r.verdict).toBe("warn");
  });

  it("a receipt naming the miner under test by slug also counts as served-by-target", async () => {
    const io = ioFor(answer(10.0));
    io.paidAsk = async () => ({ costUsd: 0.01, receiptHash: "rcpt_slug", rail: "x402", amountUusdc: "10000", servingMiner: "nightshift-cve", signalHash: "sig" });
    const r = await runDoctor("6227", io, { base: "https://x", paid: true });
    expect(r.paid_ask?.status).toBe("pass");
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

/* ── Hardening: the SSRF door ─────────────────────────────────────────────── */

describe("guardedFetchJson — the doctor's only outbound door", () => {
  const publicResolve: ResolveFn = async () => [{ address: "93.184.216.34", family: 4 }];

  afterEach(() => setSsrfResolverForTests(null));

  it("refuses plaintext http:// before any DNS resolution", async () => {
    await expect(guardedFetchJson("http://nightshift.example.com/api/miner/cve")).rejects.toThrow(/https-only/);
  });

  it("refuses garbage URLs", async () => {
    await expect(guardedFetchJson("not a url at all")).rejects.toThrow();
    await expect(guardedFetchJson("ftp://nightshift.example.com/x")).rejects.toThrow(/only http and https/);
  });

  it("blocks targets that resolve into the cloud-metadata address", async () => {
    setSsrfResolverForTests(async () => [{ address: "169.254.169.254", family: 4 }]);
    await expect(guardedFetchJson("https://metadata.threat.test/latest/meta-data")).rejects.toThrow(/non-public address/);
  });

  it("blocks loopback, private and IPv6-ULA resolutions", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.9", "172.16.0.5", "fd00:ec2::254"]) {
      setSsrfResolverForTests(async () => [{ address: ip, family: ip.includes(":") ? 6 : 4 }]);
      await expect(guardedFetchJson("https://host.threat.test/x"), ip).rejects.toThrow(/non-public address|no addresses/);
    }
  });

  it("refuses a redirect to a private address (every hop revalidated)", async () => {
    const resolve: ResolveFn = async (hostname) =>
      hostname === "public.example.com"
        ? [{ address: "93.184.216.34", family: 4 }]
        : [{ address: "10.9.9.9", family: 4 }];
    setSsrfResolverForTests(resolve);
    await expect(
      guardedFetchJson("https://public.example.com/api/miner/cve", 5_000, {}, {
        hop: async () => ({ status: 302, headers: { location: "https://internal.example.com/steal" }, body: "" }),
      }),
    ).rejects.toThrow(/10\.9\.9\.9/);
  });

  it("refuses a redirect that downgrades to http:// (https-only holds across hops)", async () => {
    setSsrfResolverForTests(publicResolve);
    let hops = 0;
    await expect(
      guardedFetchJson("https://public.example.com/api/miner/cve", 5_000, {}, {
        hop: async () => {
          hops++;
          return { status: 302, headers: { location: "http://public.example.com/plain" }, body: "" };
        },
      }),
    ).rejects.toThrow(/https-only/);
    expect(hops).toBe(1); // refused before the second hop was fetched
  });

  it("follows a public https redirect and parses the JSON, sending the Doctor User-Agent on every hop", async () => {
    setSsrfResolverForTests(async (hostname) =>
      hostname === "public.example.com"
        ? [{ address: "93.184.216.34", family: 4 }]
        : [{ address: "8.8.8.8", family: 4 }]);
    const uas: string[] = [];
    const out = await guardedFetchJson("https://public.example.com/api/miner/cve?query=x", 5_000, {}, {
      hop: async ({ url, headers }) => {
        uas.push(headers["User-Agent"] ?? "");
        if (url.hostname === "public.example.com") {
          return { status: 301, headers: { location: "https://mirror.example.net/api/miner/cve?query=x" }, body: "" };
        }
        return { status: 200, headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ verdict: "known_cve", score: 10.0 }) };
      },
    });
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ verdict: "known_cve", score: 10.0 });
    expect(out.headers["access-control-allow-origin"]).toBe("*"); // CORS check still readable
    expect(uas).toHaveLength(2);
    for (const ua of uas) expect(ua).toBe(DOCTOR_USER_AGENT);
  });

  it("a non-JSON body parses to null instead of throwing", async () => {
    setSsrfResolverForTests(publicResolve);
    const out = await guardedFetchJson("https://public.example.com/x", 5_000, {}, {
      hop: async () => ({ status: 200, headers: {}, body: "<html>not json</html>" }),
    });
    expect(out.status).toBe(200);
    expect(out.body).toBeNull();
  });
});

/* ── Hardening: paid caps + kill switch ──────────────────────────────────── */

const ENV_BACKUP: Record<string, string | undefined> = {};
function withEnv(name: string, value: string | undefined, fn: () => void | Promise<void>): Promise<void> | void {
  if (!(name in ENV_BACKUP)) ENV_BACKUP[name] = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    const r = fn();
    return r instanceof Promise ? r.finally(() => restoreEnv(name)) : restoreEnv(name);
  } catch (err) {
    restoreEnv(name);
    throw err;
  }
}
function restoreEnv(name: string): void {
  const v = ENV_BACKUP[name];
  if (v === undefined) delete process.env[name];
  else process.env[name] = v;
  delete ENV_BACKUP[name];
}

describe("paid caps — per miner, fleet-wide, kill switch", () => {
  beforeEach(() => __resetDoctorLimitsForTests());

  it("exposes the documented defaults (3/miner/day, 20 fleet-wide/day, 10 runs/hour, switch off)", () => {
    const keys = ["DOCTOR_MAX_PAID_PER_DAY", "DOCTOR_MAX_PAID_PER_DAY_GLOBAL", "DOCTOR_MAX_RUNS_PER_HOUR", "DOCTOR_PAID_KILL_SWITCH"];
    const saved = keys.map((k) => [k, process.env[k]] as const);
    for (const [k] of saved) delete process.env[k];
    try {
      expect(paidCapPerDay()).toBe(3);
      expect(paidCapGlobalPerDay()).toBe(20);
      expect(runRateLimitPerHour()).toBe(10);
      expect(paidKillSwitchOn()).toBe(false);
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("the kill switch accepts 1/true/yes/on and rejects 0/off/empty", () => {
    withEnv("DOCTOR_PAID_KILL_SWITCH", undefined, () => {
      for (const v of ["1", "true", "TRUE", "yes", "On"]) {
        process.env.DOCTOR_PAID_KILL_SWITCH = v;
        expect(paidKillSwitchOn(), v).toBe(true);
      }
      for (const v of ["0", "off", "", "no", "  "]) {
        process.env.DOCTOR_PAID_KILL_SWITCH = v;
        expect(paidKillSwitchOn(), `"${v}"`).toBe(false);
      }
    });
  });

  it("the per-miner cap stops the 4th ask but leaves other miners untouched", () => {
    expect(chargePaidCap("6227")).toBe(true);
    expect(chargePaidCap("6227")).toBe(true);
    expect(chargePaidCap("6227")).toBe(true);
    expect(chargePaidCap("6227")).toBe(false);
    expect(paidCapBlockReason("6227")).toMatch(/miner 6227/);
    expect(chargePaidCap("6546")).toBe(true);
  });

  it("the fleet-wide cap blocks every miner once the global bucket is spent today", () => {
    return withEnv("DOCTOR_MAX_PAID_PER_DAY", "100", () =>
      withEnv("DOCTOR_MAX_PAID_PER_DAY_GLOBAL", "2", () => {
        __resetDoctorLimitsForTests();
        expect(chargePaidCap("6227")).toBe(true);
        expect(chargePaidCap("6546")).toBe(true);
        expect(chargePaidCap("6244")).toBe(false); // global bucket full
        expect(paidCapBlockReason("6244")).toMatch(/Global daily cap/);
      }));
  });

  it("runDoctor reports the kill switch as a skip and never constructs a charge", async () => {
    return withEnv("DOCTOR_PAID_KILL_SWITCH", "1", () => {
      let charged = 0;
      const io = ioFor(answer(10.0));
      io.paidAsk = async () => {
        charged++;
        return { costUsd: 0.01, receiptHash: "rcpt_x", rail: "exact", amountUusdc: "10000", servingMiner: "6227", signalHash: "sig" };
      };
      return runDoctor(SLUG, io, { base: "https://x", paid: true }).then((r) => {
        expect(r.paid_ask?.status).toBe("skip");
        expect(r.paid_ask?.detail).toContain("KILL SWITCH");
        expect(charged).toBe(0);
      });
    });
  });

  it("runDoctor reports the fleet-wide cap with its own message once spent", async () => {
    return withEnv("DOCTOR_MAX_PAID_PER_DAY", "5", () =>
      withEnv("DOCTOR_MAX_PAID_PER_DAY_GLOBAL", "1", () => {
        __resetDoctorLimitsForTests();
        const io = ioFor(answer(10.0));
        io.paidAsk = async () => ({ costUsd: 0.01, receiptHash: "rcpt_1", rail: "exact", amountUusdc: "10000", servingMiner: "6227", signalHash: "sig" });
        return runDoctor(SLUG, io, { base: "https://x", paid: true }).then((r1) => {
          expect(r1.paid_ask?.status).toBe("pass");
          return runDoctor(SLUG, io, { base: "https://x", paid: true }).then((r2) => {
            expect(r2.paid_ask?.status).toBe("skip");
            expect(r2.paid_ask?.detail).toContain("Global daily cap");
          });
        });
      }));
  });
});

/* ── Hardening: limiter scope — evaluator + card traffic can't be blocked ── */

describe("limiter scope — /api/miner/* and every other path stay unlimited", () => {
  const proxyReq = (method: string, path: string): NextRequest =>
    new NextRequest(`https://nightshift-telegraph.vercel.app${path}`, { method });

  it("the edge proxy matches only the public GET-read surfaces (/api/miner/* + /api/cascade/*) and never blocks a request", async () => {
    expect(proxyConfig.matcher).toEqual(["/api/miner/:path*", "/api/cascade/:path*"]);
    // Rita's card reads (fingerprint, cve), the Cascade agent reads, and
    // paths outside the matcher — none may ever be refused by this layer.
    for (const [method, path] of [
      ["GET", "/api/miner/cve?query=CVE-2021-44228"],
      ["GET", "/api/miner/fingerprint?query=github.com"],
      ["GET", "/api/miner/sports?query=score"],
      ["GET", "/api/cascade/incidents"],
      ["GET", "/api/cascade/incidents?incidentId=woolworths-2026"],
      ["POST", "/api/miner/cve"],
      ["OPTIONS", "/api/miner/cve"],
      ["GET", "/api/doctor?miner=6227"],
      ["GET", "/api/miners/activity"],
      ["POST", "/api/doctor"],
    ] as const) {
      const res: NextResponse = proxy(proxyReq(method, path));
      expect([200, 204], `${method} ${path}`).toContain(res.status);
      expect([403, 429], `${method} ${path}`).not.toContain(res.status);
    }
  });

  it("runDoctor itself is never rate-limited (12 runs > the 10/hour default all succeed)", async () => {
    const io = ioFor(answer(10.0));
    for (let i = 0; i < 12; i++) {
      const r = await runDoctor(SLUG, io, { base: "https://x" });
      expect(r.verdict).toBe("pass");
    }
  });
});
