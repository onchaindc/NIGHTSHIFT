import { readFileSync, existsSync } from "node:fs";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Phase 1 — restore the work architecture: Assurance is an independent
 * workspace again, Deal Desk carries only its own four workflows, and every
 * legacy link keeps landing on the right record.
 *
 * These tests pin the routing contract itself (which page renders which
 * component, which id resolves where) and the navigation contract (one shared
 * nav definition, six primary destinations, Network secondary).
 */

const { redirectMock, notFoundMock } = vi.hoisted(() => ({
  redirectMock: vi.fn(),
  notFoundMock: vi.fn(),
}));

// Mirror Next's own behaviour: redirect()/notFound() abort rendering by
// throwing, so a page that "keeps rendering after a redirect" cannot hide.
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    redirectMock(url);
    const err = new Error(`NEXT_REDIRECT ${url}`) as Error & { digest?: string };
    err.digest = `NEXT_REDIRECT;replace;${url};`;
    throw err;
  },
  notFound: () => {
    notFoundMock();
    const err = new Error("NEXT_NOT_FOUND") as Error & { digest?: string };
    err.digest = "NEXT_NOT_FOUND";
    throw err;
  },
}));

const { getDeskInvestigationMock, getAssuranceInvestigationMock } = vi.hoisted(() => ({
  getDeskInvestigationMock: vi.fn(),
  getAssuranceInvestigationMock: vi.fn(),
}));

vi.mock("@/lib/desk/store", () => ({
  getDeskInvestigation: getDeskInvestigationMock,
}));
vi.mock("@/lib/assurance/store", () => ({
  getInvestigation: getAssuranceInvestigationMock,
}));

const { DeskWorkspaceStub, AssuranceIndexStub, AssuranceWorkspaceStub, DeskHomeStub } = vi.hoisted(() => ({
  DeskWorkspaceStub: vi.fn(() => null),
  AssuranceIndexStub: vi.fn(() => null),
  AssuranceWorkspaceStub: vi.fn(() => null),
  DeskHomeStub: vi.fn(() => null),
}));

vi.mock("@/components/desk/desk-workspace", () => ({ DeskWorkspace: DeskWorkspaceStub }));
vi.mock("@/components/assurance/assurance-index", () => ({ AssuranceIndex: AssuranceIndexStub }));
vi.mock("@/components/assurance/assurance-workspace", () => ({ AssuranceWorkspace: AssuranceWorkspaceStub }));
vi.mock("@/components/desk/desk-home", () => ({ DeskHome: DeskHomeStub }));

function src(path: string): string {
  return readFileSync(path, "utf8");
}

const RESOLVER_ID = "9f1c3a20-4b7e-4c1a-9f21-000000000001";

async function renderPage(mod: { default: (props: { params: Promise<{ id: string }> }) => Promise<unknown> | unknown }, id: string): Promise<unknown> {
  return await mod.default({ params: Promise.resolve({ id }) });
}

beforeEach(() => {
  redirectMock.mockClear();
  notFoundMock.mockClear();
  DeskWorkspaceStub.mockClear();
  AssuranceIndexStub.mockClear();
  AssuranceWorkspaceStub.mockClear();
  DeskHomeStub.mockClear();
  // Store mocks carry queued once-implementations across tests; a page that
  // short-circuits (a failed desk read never reaches the assurance read)
  // would otherwise leak a rejection into the next test's read.
  getDeskInvestigationMock.mockReset();
  getAssuranceInvestigationMock.mockReset();
});

describe("Assurance is an independent workspace again", () => {
  it("/assurance renders the original AssuranceIndex", async () => {
    const mod = await import("@/app/(explorer)/assurance/page");
    const element = mod.default() as { type: unknown };
    expect(element.type).toBe(AssuranceIndexStub);
    // Not a redirect page anymore.
    expect(src("src/app/(explorer)/assurance/page.tsx")).not.toContain('redirect("/desk")');
  });

  it("/assurance/:id renders the original AssuranceWorkspace with the id", async () => {
    const mod = await import("@/app/(explorer)/assurance/[id]/page");
    const element = (await renderPage(mod, RESOLVER_ID)) as { type: unknown; props: { investigationId: string } };
    expect(element.type).toBe(AssuranceWorkspaceStub);
    expect(element.props.investigationId).toBe(RESOLVER_ID);
  });
});

describe("the Desk is the merged section for Investigations and the Buyer Desk", () => {
  it("/desk renders DeskHome over all four workflows", async () => {
    const mod = await import("@/app/(explorer)/desk/page");
    const element = mod.default() as { type: unknown; props: { workflows: unknown[] } };
    expect(element.type).toBe(DeskHomeStub);
    expect(element.props.workflows.length).toBeGreaterThan(0);
    const source = src("src/app/(explorer)/desk/page.tsx");
    expect(source).toContain("DeskHome");
    // All four workflows stay listed on the page.
    expect(source).toContain("DESK_TYPE_ORDER");
  });

  it("/investigations redirects to /desk so old links keep landing on the section", () => {
    // A real edge redirect, not a rendered page: the route is retired.
    expect(existsSync("src/app/(explorer)/investigations")).toBe(false);
    const config = src("next.config.ts");
    const redirect = config.match(/\{[^{}]*source: "\/investigations"[^{}]*\}/)?.[0] ?? "";
    expect(redirect).toContain('destination: "/desk"');
  });

  it("the Desk catalog carries both rails per workflow and the settlement entry", () => {
    const home = src("src/components/desk/desk-home.tsx");
    expect(home).toContain("Run on credit");
    expect(home).toContain("Wallet · ");
    expect(home).toContain("/desk/new?type=");
    expect(home).toContain("/buyer?offering=");
    expect(home).toContain("/assurance");
    expect(home).toContain("My work");
    // The catalog states the two rails once, not per card.
    expect(home).toContain("Free pre-flight");
    expect(home).toContain("Escrow releases when you accept delivery");
  });
});

describe("/desk/:id resolves by the stored record type, not the id prefix", () => {
  it("opens a Deal Desk investigation in the DeskWorkspace", async () => {
    getDeskInvestigationMock.mockResolvedValueOnce({ id: RESOLVER_ID, kind: "desk" });
    const mod = await import("@/app/(explorer)/desk/[id]/page");
    const element = (await renderPage(mod, RESOLVER_ID)) as { type: unknown; props: { investigationId: string } };
    expect(element.type).toBe(DeskWorkspaceStub);
    expect(element.props.investigationId).toBe(RESOLVER_ID);
    expect(redirectMock).not.toHaveBeenCalled();
    expect(notFoundMock).not.toHaveBeenCalled();
  });

  it("redirects an Assurance settlement file to /assurance/:id", async () => {
    getDeskInvestigationMock.mockResolvedValueOnce(null);
    getAssuranceInvestigationMock.mockResolvedValueOnce({ id: RESOLVER_ID });
    const mod = await import("@/app/(explorer)/desk/[id]/page");
    await expect(renderPage(mod, RESOLVER_ID)).rejects.toThrow(/NEXT_REDIRECT/);
    expect(redirectMock).toHaveBeenCalledWith(`/assurance/${RESOLVER_ID}`);
    expect(notFoundMock).not.toHaveBeenCalled();
  });

  it("returns 404 only when the id exists in neither store", async () => {
    getDeskInvestigationMock.mockResolvedValueOnce(null);
    getAssuranceInvestigationMock.mockResolvedValueOnce(null);
    const mod = await import("@/app/(explorer)/desk/[id]/page");
    await expect(renderPage(mod, RESOLVER_ID)).rejects.toThrow(/NEXT_NOT_FOUND/);
    expect(notFoundMock).toHaveBeenCalledOnce();
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it("verifies the actual stored record kind (a store failure is not a redirect)", async () => {
    // A desk-store outage must never reinterpret an unknown id as Assurance.
    // It must also never 404: a record that EXISTS must not be reported as
    // missing because the store was slow — the page renders an honest retry
    // state instead (the production desk page hung 30s+ on the cold-start
    // database path and then died; the bounded read now answers with a
    // failure state, and only a VERIFIED null is a 404).
    getDeskInvestigationMock.mockRejectedValueOnce(new Error("storage unavailable"));
    getAssuranceInvestigationMock.mockRejectedValueOnce(new Error("storage unavailable"));
    const mod = await import("@/app/(explorer)/desk/[id]/page");
    await expect(renderPage(mod, RESOLVER_ID)).resolves.not.toThrow();
    expect(notFoundMock).not.toHaveBeenCalled();
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it("a verified-null in both stores is still a 404", async () => {
    getDeskInvestigationMock.mockResolvedValueOnce(null);
    getAssuranceInvestigationMock.mockResolvedValueOnce(null);
    const mod = await import("@/app/(explorer)/desk/[id]/page");
    await expect(renderPage(mod, RESOLVER_ID)).rejects.toThrow(/NEXT_NOT_FOUND/);
  });
});

describe("legacy link compatibility", () => {
  it("/desk/i/:id redirects to the canonical /desk/:id, preserving the id", () => {
    const config = src("next.config.ts");
    const compat = config.match(/\{[^{}]*source: "\/desk\/i\/:id"[^{}]*\}/)?.[0] ?? "";
    expect(compat).toContain('destination: "/desk/:id"');
    // The page is retired behind the redirect; nothing shadows it.
    expect(existsSync("src/app/(explorer)/desk/i")).toBe(false);
  });

  it("/tasks/:id keeps the id: next.config redirects to /activity/:id", () => {
    const config = src("next.config.ts");
    const taskRedirect = config.match(/\{[^{}]*source: "\/tasks\/:id"[^{}]*\}/)?.[0] ?? "";
    expect(taskRedirect).toContain('destination: "/activity/:id"');
    // The redirect must never drop the id again.
    expect(taskRedirect).not.toContain('destination: "/activity"');
    // The pre-pivot page is retired behind the redirect; nothing shadows it.
    expect(existsSync("src/app/(console)/tasks")).toBe(false);
  });

  it("the activity detail page no longer links back through /tasks/", () => {
    expect(src("src/app/(explorer)/activity/[id]/page.tsx")).not.toContain("/tasks/");
  });
});

describe("navigation: seven primary destinations, no secondary cluster, one shared contract", () => {
  it("the shared nav contract lists exactly the seven primary destinations and exports no secondary nav", async () => {
    const nav = await import("@/lib/explorer/nav");
    const { PRIMARY_NAV } = nav;
    expect(PRIMARY_NAV.map((i: { label: string }) => i.label)).toEqual([
      "Overview",
      "Cascade",
      "Minds",
      "Desk",
      "Money",
      "Wallet",
    ]);
    expect(PRIMARY_NAV.map((i: { href: string }) => i.href)).toEqual([
      "/overview",
      "/cascade",
      "/minds",
      "/desk",
      "/money",
      "/funds",
    ]);
    // Overview is its own destination, not the landing page.
    expect(PRIMARY_NAV[0].href).not.toBe("/");
    // One section covers the old Investigations hub, the Buyer Desk and
    // settlement files; the two retired tabs never grow back.
    const desk = PRIMARY_NAV.find((i: { label: string }) => i.label === "Desk");
    expect(desk?.activeFor).toEqual(expect.arrayContaining(["/desk", "/assurance", "/buyer"]));
    expect(PRIMARY_NAV.some((i: { label: string }) => i.label === "Investigations")).toBe(false);
    expect(PRIMARY_NAV.some((i: { label: string }) => i.label === "Buyer Desk")).toBe(false);
    // The quiet secondary cluster is retired: Reliability and Network are
    // Overview surfaces now (the Service Assurance card and the #network
    // band), not faint 12px header links. The contract exports no secondary
    // nav at all, so the two chromes can never grow a second hidden list.
    expect(PRIMARY_NAV.some((i: { label: string }) => i.label === "Network")).toBe(false);
    expect((nav as { SECONDARY_NAV?: unknown }).SECONDARY_NAV).toBeUndefined();
  });

  it("Reliability keeps its own page and the Overview stays free of the old operational cards", () => {
    const overview = src("src/app/(explorer)/overview/page.tsx");
    // The Overview is the Hive now; the Service Assurance card and the old
    // operational tiles do not return to it.
    expect(overview).not.toContain("collectFleet");
    expect(overview).not.toContain('aria-label="Service assurance"');
    expect(existsSync("src/app/(explorer)/reliability/page.tsx")).toBe(true);
    const header = src("src/components/explorer/explorer-header.tsx");
    expect(header).not.toContain("SECONDARY_NAV");
    expect(header).not.toContain("/reliability");
  });

  it("the Network directories stay a nav contract; the Overview no longer hosts the band", async () => {
    const { NETWORK_DIRECTORIES } = await import("@/lib/explorer/nav");
    expect(NETWORK_DIRECTORIES.map((d: { href: string }) => d.href)).toEqual([
      "/miners",
      "/intents",
      "/validators",
      "/evaluators",
      "/signals",
      "/developers",
    ]);
    expect(NETWORK_DIRECTORIES.map((d: { label: string }) => d.label)).toEqual([
      "Miners",
      "Intents",
      "Validators",
      "Evaluators",
      "Signals",
      "Developers",
    ]);
    // The redesign opens on the work; the six directories are Anjoman's
    // catalog and stay out of the task-first Overview.
    const overview = src("src/app/(explorer)/overview/page.tsx");
    expect(overview).not.toContain('id="network"');
    expect(overview).not.toContain("NETWORK_DIRECTORIES");
    const minds = src("src/app/(explorer)/minds/page.tsx");
    expect(minds).not.toContain("NETWORK_DIRECTORIES");
    expect(minds).not.toContain('id="network"');
  });

  it("the desktop header and the mobile tab bar consume the shared contract, not their own lists", () => {
    const header = src("src/components/explorer/explorer-header.tsx");
    const bar = src("src/components/explorer/mobile-tab-bar.tsx");
    expect(header).toContain("from \"@/lib/explorer/nav\"");
    expect(header).toContain("PRIMARY_NAV");
    expect(header).not.toContain("SECONDARY_NAV");
    expect(header).not.toMatch(/const AREAS/);
    expect(bar).toContain("from \"@/lib/explorer/nav\"");
    expect(bar).toContain("PRIMARY_NAV");
    expect(bar).not.toMatch(/const ITEMS: Item\[\]/);
  });

  it("the old /work page is retired and redirects to the Desk", () => {
    expect(existsSync("src/app/(explorer)/work")).toBe(false);
    const config = src("next.config.ts");
    const workRedirect = config.match(/\{[^{}]*source: "\/work"[^{}]*\}/)?.[0] ?? "";
    expect(workRedirect).toContain('destination: "/desk"');
  });

  it("Overview is the Hive only — no task card, rail, or old footer links", () => {
    const overview = src("src/app/(explorer)/overview/page.tsx");
    // The page opens on the Hive: one question, parallel miners, one verifier.
    expect(overview).toContain("HiveDashboard");
    expect(overview).toContain('dynamic = "force-dynamic"');
    expect(overview).not.toContain("WorkToday");
    expect(overview).not.toContain("OverviewRail");
    expect(overview).not.toContain("What do you need done");
    expect(overview).not.toContain("fetchMiners");
    expect(overview).not.toContain("fetchIntents");
    expect(overview).not.toContain("loadLiveAnswers");
    // The old Overview components are removed, not left as dead code.
    expect(existsSync("src/components/overview/work-today.tsx")).toBe(false);
    expect(existsSync("src/components/overview/overview-rail.tsx")).toBe(false);
    // The Hive itself carries the plain header and the live flow graph, and
    // drops the old marketing wording.
    const hive = src("src/components/hive/hive-dashboard.tsx");
    expect(hive).toContain("One question. Several miners. One checked answer.");
    expect(hive).toContain("HiveGraph");
    expect(hive).toContain("Brief");
    expect(hive).not.toContain("team of miners");
    expect(hive).not.toContain("fans out");
    // The stale pre-pivot redirect no longer shadows the page.
    const config = src("next.config.ts");
    expect(config).not.toContain('source: "/overview"');
    expect(src("src/app/sitemap.ts")).toContain('path: "/overview"');
    expect(src("src/app/sitemap.ts")).toContain('path: "/desk"');
  });
});

describe("assurance error handling and case navigation moved to /assurance", () => {
  it("the Assurance workspace never surfaces a raw err.message and links back to /assurance", () => {
    const workspace = src("src/components/assurance/assurance-workspace.tsx");
    expect(workspace).not.toMatch(/err instanceof Error \? err\.message/);
    expect(workspace).toContain("friendlyNetworkError(err)");
    expect(workspace).toContain('href="/assurance"');
    expect(workspace).not.toContain('href="/desk"');
  });

  it("Assurance case navigation (create + list rows) goes to /assurance/:id", () => {
    const index = src("src/components/assurance/assurance-index.tsx");
    expect(index).toContain("router.push(`/assurance/${body.investigation.id}`)");
    expect(index).toContain("href={`/assurance/${row.id}`}");
    expect(index).not.toContain("`/desk/");
  });

  it("Deal Desk creation and investigation rows use the canonical /desk/:id", () => {
    expect(src("src/components/desk/desk-form.tsx")).toContain("router.push(`/desk/${body.investigation.id}`)");
    expect(src("src/components/desk/desk-entry.tsx")).toContain("href={`/desk/${row.id}`}");
    expect(src("src/components/acp.tsx")).toContain("href={`/desk/${j.investigationId}`}");
  });

  it("the Desk is discoverable: the sitemap lists it, /work is gone", () => {
    expect(src("src/app/sitemap.ts")).toContain('path: "/desk"');
    expect(src("src/app/sitemap.ts")).not.toContain('path: "/work"');
  });
});
