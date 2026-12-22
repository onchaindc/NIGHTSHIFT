/**
 * EPSS + CISA KEV enrichment — hermetic tests (no network).
 *
 * Pinned here: KEV-listed CVEs label "exposed" with the KEV date carried;
 * EPSS-scored (non-KEV) CVEs label "confirmed"; failed sources leave the
 * facts "unknown" and say so in the reason (never assumed negative —
 * kev_listed is null, not false, when the catalog could not be read); a
 * deadline-cut enrichment run is marked partial; and repeat scans serve
 * EPSS/KEV from cache with zero upstream calls.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __packageScanForTests, __clearScanCacheForTests } from "@/app/api/miner/cve/route";
import { __clearEnrichmentCacheForTests } from "@/lib/threat-enrichment";

type Route = {
  match: (url: string, init?: RequestInit) => boolean;
  behavior: "ok" | "hang" | "fail";
  body?: unknown;
  code?: number;
};

const jsonRes = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function installFetch(routes: Route[]): { calls: string[] } {
  const calls: string[] = [];
  const fn = vi.fn(async (url: unknown, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    calls.push(u);
    const route = routes.find((r) => r.match(u, init));
    if (!route) throw new Error(`unexpected fetch: ${u}`);
    if (route.behavior === "hang") {
      return new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new Error("aborted"));
        init?.signal?.addEventListener("abort", abort, { once: true });
      });
    }
    if (route.behavior === "fail") return new Response("boom", { status: route.code ?? 500 });
    return jsonRes(route.body);
  });
  vi.stubGlobal("fetch", fn);
  return { calls };
}

const graphPayload = {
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

const EXPRESS = { name: "express", version: "4.17.0", system: "npm" as const };

const scanRoutes = (): Route[] => [
  { match: (u) => u.includes("api.deps.dev"), behavior: "ok", body: graphPayload },
  {
    match: (u, init) => u.includes("querybatch") && String(init?.body ?? "").includes("express"),
    behavior: "ok",
    body: batchPayload([["GHSA-root-1"]]),
  },
  { match: (u) => u.includes("querybatch"), behavior: "ok", body: batchPayload([["GHSA-dep-1"]]) },
  { match: (u) => u.includes("/v1/vulns/GHSA-root-1"), behavior: "ok", body: vulnDetail("GHSA-root-1", "CVE-2024-0001", "express") },
  { match: (u) => u.includes("/v1/vulns/GHSA-dep-1"), behavior: "ok", body: vulnDetail("GHSA-dep-1", "CVE-2024-0002", "body-parser") },
];

const kevFeed = {
  title: "CISA Catalog of Known Exploited Vulnerabilities",
  vulnerabilities: [{ cveID: "CVE-2024-0001", dateAdded: "2026-01-15", knownRansomwareCampaignUse: "Known" }],
};

const epssBody = (pairs: Array<[string, string, string]>) => ({
  data: pairs.map(([cve, epss, percentile]) => ({ cve, epss, percentile })),
  total_results: pairs.length,
});

async function body(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

beforeEach(() => {
  vi.restoreAllMocks();
  __clearScanCacheForTests();
  __clearEnrichmentCacheForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("EPSS + CISA KEV enrichment", () => {
  it("a KEV-listed CVE is 'exposed': listed true with date added, KEV count in the reason", async () => {
    const { calls } = installFetch([
      ...scanRoutes(),
      { match: (u) => u.includes("api.first.org"), behavior: "ok", body: epssBody([["CVE-2024-0002", "0.94121", "0.99124"]]) },
      { match: (u) => u.includes("cisa.gov"), behavior: "ok", body: kevFeed },
    ]);
    const res = await __packageScanForTests(EXPRESS);
    const out = await body(res);
    const vulns = out.vulns as Array<{ osv_id: string; label: string; kev_listed: boolean | null; kev_date_added: string | null; epss_score: number | null }>;
    const root = vulns.find((v) => v.osv_id === "GHSA-root-1");
    const dep = vulns.find((v) => v.osv_id === "GHSA-dep-1");
    expect(root?.label).toBe("exposed");
    expect(root?.kev_listed).toBe(true);
    expect(root?.kev_date_added).toBe("2026-01-15");
    expect(dep?.label).toBe("confirmed");
    expect(dep?.epss_score).toBeCloseTo(0.94121);
    expect(out.kev_count).toBe(1);
    expect(out.epss_scored_count).toBe(1);
    expect(String(out.reason)).toMatch(/1 of 2 CVEs CISA KEV-listed/);
    expect(String(out.source)).toContain("CISA KEV");
    // one bulk EPSS call for both CVEs, one KEV feed read
    expect(calls.filter((c) => c.includes("api.first.org")).length).toBe(1);
    expect(calls.filter((c) => c.includes("cisa.gov")).length).toBe(1);
  });

  it("a failed KEV read never reads as 'not listed': kev_listed stays null and the reason names the gap", async () => {
    installFetch([
      ...scanRoutes(),
      { match: (u) => u.includes("api.first.org"), behavior: "ok", body: epssBody([["CVE-2024-0001", "0.12", "0.55"], ["CVE-2024-0002", "0.94", "0.99"]]) },
      { match: (u) => u.includes("cisa.gov"), behavior: "fail", code: 503 },
    ]);
    const res = await __packageScanForTests(EXPRESS);
    const out = await body(res);
    const vulns = out.vulns as Array<{ label: string; kev_listed: boolean | null }>;
    expect(vulns.every((v) => v.label === "confirmed")).toBe(true);
    expect(vulns.every((v) => v.kev_listed === null)).toBe(true);
    expect(String(out.reason)).toMatch(/CISA KEV catalog read failed — KEV status unknown/);
    expect(String(out.reason)).toMatch(/2 of 2 EPSS-scored/);
    expect(out.kev_count).toBe(0);
  });

  it("both enrichment sources failing leaves every fact 'unknown' with the scan itself still complete", async () => {
    installFetch([
      ...scanRoutes(),
      { match: (u) => u.includes("api.first.org"), behavior: "fail", code: 500 },
      { match: (u) => u.includes("cisa.gov"), behavior: "fail", code: 500 },
    ]);
    const res = await __packageScanForTests(EXPRESS);
    const out = await body(res);
    const vulns = out.vulns as Array<{ label: string; epss_score: number | null; kev_listed: boolean | null }>;
    expect(vulns.every((v) => v.label === "unknown")).toBe(true);
    expect(vulns.every((v) => v.epss_score === null && v.kev_listed === null)).toBe(true);
    expect(String(out.reason)).toMatch(/CISA KEV catalog read failed — KEV status unknown; FIRST EPSS read failed — EPSS unknown/);
    expect(out.partial).toBe(false); // the vulnerability scan itself is complete
    expect(out.verdict).toBe("package_scan");
  });

  it("a deadline-cut enrichment run is marked partial with the deadline named", async () => {
    installFetch([
      ...scanRoutes(),
      { match: (u) => u.includes("api.first.org"), behavior: "hang" },
      { match: (u) => u.includes("cisa.gov"), behavior: "hang" },
    ]);
    const res = await __packageScanForTests(EXPRESS, { deadlineMs: 400 });
    const out = await body(res);
    expect(out.partial).toBe(true);
    expect(String(out.reason)).toMatch(/EPSS\/KEV enrichment read stopped at the 8s deadline/);
  });

  it("repeat scans serve EPSS and KEV from cache — zero enrichment upstream calls", async () => {
    const { calls } = installFetch([
      ...scanRoutes(),
      { match: (u) => u.includes("api.first.org"), behavior: "ok", body: epssBody([["CVE-2024-0002", "0.94121", "0.99124"]]) },
      { match: (u) => u.includes("cisa.gov"), behavior: "ok", body: kevFeed },
    ]);
    await __packageScanForTests(EXPRESS);
    const afterFirst = calls.length;
    const second = await __packageScanForTests(EXPRESS);
    const out = await body(second);
    expect(out.verdict).toBe("package_scan");
    expect((out.vulns as Array<{ label: string }>)[0].label).toBe("exposed"); // cache hit, same labels
    expect(calls.length).toBe(afterFirst);
  });
});
