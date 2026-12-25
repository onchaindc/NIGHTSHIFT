/**
 * Neon compute-triage cuts — hermetic tests (no database required).
 *
 * Covers the three behavioral contracts added when project "dc" hit 100% of
 * the Neon free compute quota:
 *  1. DB circuit breaker — repeated connectivity failures must stop query
 *     attempts in-process until a cooldown elapses; successes reset it.
 *  2. Best-effort bound — bookkeeping work resolves to a fallback instead of
 *     hanging past its ~1.5s cap.
 *  3. Miner run-log sampling — failures always recorded, successes sampled.
 *  4. Doctor paid caps fail CLOSED when the counter cannot be read.
 *  5. Boot warmup gate — default OFF on Vercel (metered compute), ON
 *     elsewhere, explicit env overrides everything.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ENV_BACKUP = new Map<string, string | undefined>();

function setEnv(key: string, value: string | undefined): void {
  if (!ENV_BACKUP.has(key)) ENV_BACKUP.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

beforeEach(() => {
  ENV_BACKUP.clear();
});

afterEach(() => {
  for (const [key, value] of ENV_BACKUP) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  ENV_BACKUP.clear();
});

describe("DB circuit breaker", () => {
  it("starts closed and opens after the configured number of connectivity failures", async () => {
    const { dbBreakerOpen, dbBreakerSnapshot, noteDbFailure, noteDbSuccess, dbClose } = await import("@/lib/db/client");
    setEnv("NIGHTSHIFT_DB_BREAKER_THRESHOLD", "3");
    setEnv("NIGHTSHIFT_DB_BREAKER_COOLDOWN_MS", "60000");
    await dbClose(); // fresh breaker state for this process
    expect(dbBreakerOpen()).toBe(false);
    noteDbFailure();
    noteDbFailure();
    expect(dbBreakerOpen()).toBe(false); // below threshold: still closed
    noteDbFailure();
    const snap = dbBreakerSnapshot();
    expect(snap.open).toBe(true);
    expect(snap.failures).toBe(3);
    expect(dbBreakerOpen()).toBe(true);
    // A success (the half-open probe that answered) closes it again.
    noteDbSuccess();
    expect(dbBreakerOpen()).toBe(false);
    expect(dbBreakerSnapshot().failures).toBe(0);
    await dbClose();
  });

  it("re-opens immediately when the half-open re-probe fails after the cooldown", async () => {
    vi.useFakeTimers();
    try {
      const { dbBreakerOpen, noteDbFailure, dbClose, dbBreakerSnapshot } = await import("@/lib/db/client");
      setEnv("NIGHTSHIFT_DB_BREAKER_THRESHOLD", "2");
      setEnv("NIGHTSHIFT_DB_BREAKER_COOLDOWN_MS", "5000");
      await dbClose();
      noteDbFailure();
      noteDbFailure();
      expect(dbBreakerOpen()).toBe(true);
      vi.advanceTimersByTime(5_001);
      expect(dbBreakerOpen()).toBe(false); // half-open: the next query is allowed to re-probe
      noteDbFailure(); // the re-probe failed
      expect(dbBreakerSnapshot().failures).toBe(3);
      expect(dbBreakerOpen()).toBe(true); // still over threshold: closed again at once
      await dbClose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("bestEffort bound", () => {
  it("returns the fallback when the work hangs past the cap", async () => {
    const { bestEffort } = await import("@/lib/db/client");
    const never = new Promise<string>(() => undefined);
    const started = Date.now();
    const result = await bestEffort(never, "fallback", 30);
    expect(result).toBe("fallback");
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("returns the fallback when the work throws, and the value when it resolves", async () => {
    const { bestEffort } = await import("@/lib/db/client");
    expect(await bestEffort(Promise.reject(new Error("boom")), "fb", 100)).toBe("fb");
    expect(await bestEffort(Promise.resolve("value"), "fb", 100)).toBe("value");
  });
});

describe("miner run-log sampling", () => {
  it("always records failures regardless of the sample rate", async () => {
    const { minerLogShouldRecord, minerLogSampleRate } = await import("@/lib/miner-activity");
    setEnv("NIGHTSHIFT_MINER_LOG_SAMPLE", "0");
    expect(minerLogSampleRate()).toBe(0);
    expect(minerLogShouldRecord({ id: "any-id", available: false, verdict: "ok" })).toBe(true);
    expect(minerLogShouldRecord({ id: "any-id", available: true, verdict: "handler_error" })).toBe(true);
    expect(minerLogShouldRecord({ id: "any-id", available: true, verdict: "ok" })).toBe(false); // sampled out
  });

  it("records everything at rate 1 and is deterministic per id at sampled rates", async () => {
    const { minerLogShouldRecord } = await import("@/lib/miner-activity");
    setEnv("NIGHTSHIFT_MINER_LOG_SAMPLE", "1");
    expect(minerLogShouldRecord({ id: "id-a", available: true, verdict: "ok" })).toBe(true);
    setEnv("NIGHTSHIFT_MINER_LOG_SAMPLE", "0.5");
    const run = { id: "58d5e2c8-1f0f-4f89-9c3a-8a2b1c0d9e77", available: true, verdict: "ok" };
    const first = minerLogShouldRecord(run);
    expect(minerLogShouldRecord(run)).toBe(first); // same id → same decision, always
  });

  it("falls back to the default rate for unset or malformed values", async () => {
    const { minerLogSampleRate } = await import("@/lib/miner-activity");
    delete process.env.NIGHTSHIFT_MINER_LOG_SAMPLE;
    expect(minerLogSampleRate()).toBe(0.5);
    setEnv("NIGHTSHIFT_MINER_LOG_SAMPLE", "not-a-number");
    expect(minerLogSampleRate()).toBe(0.5);
    setEnv("NIGHTSHIFT_MINER_LOG_SAMPLE", "2");
    expect(minerLogSampleRate()).toBe(1); // capped
  });
});

describe("doctor paid caps fail closed", () => {
  it("blocks the paid ask when the cap counter cannot be read", async () => {
    const doctor = await import("@/lib/doctor");
    doctor.__resetDoctorLimitsForTests();
    doctor.__failCapCounterReadsForTests(true);
    const reason = doctor.paidCapBlockReason("6227");
    expect(reason).toContain("fail closed");
    expect(reason).toContain("no charge");
    expect(doctor.chargePaidCap("6227")).toBe(false); // no charge without a counter
    doctor.__resetDoctorLimitsForTests();
    expect(doctor.paidCapBlockReason("6227")).toBeNull(); // healthy again
    expect(doctor.chargePaidCap("6227")).toBe(true);
  });

  it("still enforces the ordinary caps when the counter reads fine", async () => {
    const doctor = await import("@/lib/doctor");
    doctor.__resetDoctorLimitsForTests();
    setEnv("DOCTOR_MAX_PAID_PER_DAY", "2");
    setEnv("DOCTOR_MAX_PAID_PER_DAY_GLOBAL", "50");
    expect(doctor.chargePaidCap("6227")).toBe(true);
    expect(doctor.chargePaidCap("6227")).toBe(true);
    expect(doctor.chargePaidCap("6227")).toBe(false); // per-miner day cap reached
    expect(doctor.paidCapBlockReason("6227")).toContain("cap reached for miner 6227");
    doctor.__resetDoctorLimitsForTests();
  });
});

describe("boot warmup gate", () => {
  it("defaults OFF on Vercel and ON elsewhere", async () => {
    const { bootWarmupEnabled } = await import("@/instrumentation");
    delete process.env.NIGHTSHIFT_DB_BOOT_WARMUP;
    delete process.env.VERCEL;
    delete process.env.NIGHTSHIFT_ON_VERCEL;
    expect(bootWarmupEnabled()).toBe(true);
    setEnv("VERCEL", "1");
    expect(bootWarmupEnabled()).toBe(false); // metered compute: no unconditional boot wake-up
  });

  it("lets an explicit env override win over the platform default", async () => {
    const { bootWarmupEnabled } = await import("@/instrumentation");
    setEnv("VERCEL", "1");
    setEnv("NIGHTSHIFT_DB_BOOT_WARMUP", "1");
    expect(bootWarmupEnabled()).toBe(true);
    setEnv("NIGHTSHIFT_DB_BOOT_WARMUP", "0");
    expect(bootWarmupEnabled()).toBe(false);
    delete process.env.VERCEL;
    expect(bootWarmupEnabled()).toBe(false); // forced off even off-Vercel
  });
});
