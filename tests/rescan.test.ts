/**
 * Scheduled re-scan — hermetic tests (no network, isolated data dir).
 *
 * Pinned here: registration takes an honest baseline snapshot and refuses
 * non-https / private webhooks; a tick with no diff fires no webhook; a real
 * diff (vulnerability added) fires exactly one webhook POST carrying the
 * added key; a failed scan is recorded as an error and never reads as "no
 * vulnerabilities"; a failed webhook delivery is recorded as failed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";

import { registerRescan, runDueRescans, getRescanJob } from "@/lib/rescan";
import { __clearScanCacheForTests } from "@/app/api/miner/cve/route";
import { resetPersistenceForTests } from "@/lib/storage";

const state = vi.hoisted(() => ({ webhookOk: true, scanMutate: "none" as "none" | "added" }));

vi.mock("@/lib/watch/ssrf", () => ({
  assertPublicTarget: async (url: string) => {
    const host = new URL(url).hostname;
    if (/^(127\.|10\.|192\.168\.|localhost)/i.test(host)) throw new Error("private target refused");
    return { ip: "93.184.216.34" };
  },
}));

const jsonRes = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const graphPayload = (mutate: string) =>
  mutate === "added"
    ? {
        nodes: [
          { versionKey: { name: "express", version: "4.17.0" } },
          { versionKey: { name: "body-parser", version: "1.19.0" } },
          { versionKey: { name: "cookie", version: "1.0.2" } },
        ],
        edges: [
          { fromNode: 0, toNode: 1 },
          { fromNode: 0, toNode: 2 },
        ],
      }
    : {
        nodes: [
          { versionKey: { name: "express", version: "4.17.0" } },
          { versionKey: { name: "body-parser", version: "1.19.0" } },
        ],
        edges: [{ fromNode: 0, toNode: 1 }],
      };

const vulnDetail = (id: string, cve: string, pkg: string) => ({
  id,
  aliases: [cve],
  summary: `${id} in ${pkg}`,
  severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H" }],
  database_specific: { severity: "HIGH" },
  affected: [{ package: { name: pkg, ecosystem: "npm" }, ranges: [{ events: [{ fixed: "2.0.0" }] }] }],
});

const batchPayload = (results: Array<Array<string> | null>) => ({
  results: results.map((vulns) => (vulns === null ? null : { vulns: vulns.map((id) => ({ id })) })),
});

function installScanFetch(): { calls: string[] } {
  const calls: string[] = [];
  const fn = vi.fn(async (url: unknown, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    if (u.startsWith("http://localhost/webhook") || u.startsWith("https://hooks.example.com")) {
      calls.push(u);
      if (!state.webhookOk) return new Response("nope", { status: 500 });
      return jsonRes({ ok: true });
    }
    if (u.includes("api.deps.dev")) return jsonRes(graphPayload(state.scanMutate));
    if (u.includes("querybatch")) {
      const rootBatch = String(init?.body ?? "").includes("express");
      return jsonRes(
        rootBatch
          ? batchPayload([["GHSA-root-1"]])
          : batchPayload(state.scanMutate === "added" ? [["GHSA-dep-1"], ["GHSA-dep-2"]] : [["GHSA-dep-1"], null]),
      );
    }
    if (u.includes("/v1/vulns/GHSA-root-1")) return jsonRes(vulnDetail("GHSA-root-1", "CVE-2024-0001", "express"));
    if (u.includes("/v1/vulns/GHSA-dep-1")) return jsonRes(vulnDetail("GHSA-dep-1", "CVE-2024-0002", "body-parser"));
    if (u.includes("/v1/vulns/GHSA-dep-2")) return jsonRes(vulnDetail("GHSA-dep-2", "CVE-2024-0003", "cookie"));
    // EPSS + KEV enrichment endpoints are unreachable in the test — labels unknown
    if (u.includes("api.first.org") || u.includes("cisa.gov")) throw new Error("unreachable in test");
    throw new Error(`unexpected fetch: ${u}`);
  });
  vi.stubGlobal("fetch", fn);
  return { calls };
}

let dataDir: string;

beforeEach(() => {
  vi.restoreAllMocks();
  state.webhookOk = true;
  state.scanMutate = "none";
  __clearScanCacheForTests(); // the scan cache is process-global; a fresh
  // lambda would start cold, so must every test
  dataDir = mkdtempSync(join(tmpdir(), "rescan-test-"));
  process.env.NIGHTSHIFT_DATA_DIR = dataDir;
  resetPersistenceForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.NIGHTSHIFT_DATA_DIR;
  resetPersistenceForTests();
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* best-effort cleanup */
  }
});

describe("scheduled re-scan", () => {
  it("registration refuses non-https and private webhooks without scanning anyone", async () => {
    await expect(registerRescan({ package: "express", version: "4.17.0", webhook_url: "http://hooks.example.com/x" })).rejects.toThrow(
      /https:\/\//,
    );
    await expect(registerRescan({ package: "express", version: "4.17.0", webhook_url: "https://127.0.0.1/x" })).rejects.toThrow(
      /private target/,
    );
  });

  it("registration takes a baseline snapshot; a no-change tick fires no webhook", async () => {
    installScanFetch();
    const { job, baseline } = await registerRescan({
      package: "express",
      version: "4.17.0",
      webhook_url: "https://hooks.example.com/x",
      interval_minutes: 60,
    });
    expect(baseline.available).toBe(true);
    expect(baseline.vulns.length).toBe(2);
    expect(job.last_snapshot?.count).toBe(2);
    expect(job.next_scan_at).toBeGreaterThan(Date.now());
    const summary = await runDueRescans(Date.now() + 61 * 60_000);
    expect(summary.checked).toBe(1);
    expect(summary.changed).toBe(0);
    expect(summary.delivered).toBe(0);
    const after = await getRescanJob(job.id);
    expect(after?.webhook_last_status).toBeNull();
  });

  it("a real diff (vulnerability added) fires exactly one webhook POST carrying the added key", async () => {
    const { calls } = installScanFetch();
    const { job } = await registerRescan({
      package: "express",
      version: "4.17.0",
      webhook_url: "https://hooks.example.com/x",
      interval_minutes: 60,
    });
    state.scanMutate = "added";
    __clearScanCacheForTests(); // a fresh lambda would re-read upstreams
    const summary = await runDueRescans(Date.now() + 61 * 60_000);
    expect(summary.checked).toBe(1);
    expect(summary.changed).toBe(1);
    expect(summary.delivered).toBe(1);
    const webhookCalls = calls.filter((c) => c.startsWith("https://hooks.example.com"));
    expect(webhookCalls.length).toBe(1);
    const after = await getRescanJob(job.id);
    expect(after?.webhook_last_status).toBe("delivered");
    expect(after?.last_diff?.changed).toBe(true);
    expect(after?.last_diff?.added).toContain("GHSA-dep-2@cookie@1.0.2");
    expect(after?.last_diff?.count_before).toBe(2);
    expect(after?.last_diff?.count_after).toBe(3);
  });

  it("a failed scan is recorded as an error and never reads as 'no vulnerabilities'", async () => {
    installScanFetch();
    const { job } = await registerRescan({
      package: "express",
      version: "4.17.0",
      webhook_url: "https://hooks.example.com/x",
      interval_minutes: 60,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        if (String(url).includes("api.deps.dev")) return new Response("boom", { status: 500 });
        throw new Error("network down");
      }),
    );
    __clearScanCacheForTests(); // the tick must hit the failing upstream
    const summary = await runDueRescans(Date.now() + 61 * 60_000);
    expect(summary.errors.length).toBeGreaterThan(0);
    const after = await getRescanJob(job.id);
    expect(after?.last_error).toMatch(/did not answer|scan failed/);
    expect(after?.last_snapshot?.count).toBe(2); // baseline untouched
    expect(after?.webhook_last_status).toBeNull();
  });

  it("a failed webhook delivery is recorded as failed, not silently dropped", async () => {
    installScanFetch();
    const { job } = await registerRescan({
      package: "express",
      version: "4.17.0",
      webhook_url: "https://hooks.example.com/x",
      interval_minutes: 60,
    });
    state.webhookOk = false;
    state.scanMutate = "added";
    __clearScanCacheForTests();
    const summary = await runDueRescans(Date.now() + 61 * 60_000);
    expect(summary.changed).toBe(1);
    expect(summary.failed).toBe(1);
    const after = await getRescanJob(job.id);
    expect(after?.webhook_last_status).toBe("failed");
    expect(after?.webhook_attempts).toBe(1);
    expect(after?.last_change_at).not.toBeNull(); // the change is still recorded
  });
});
