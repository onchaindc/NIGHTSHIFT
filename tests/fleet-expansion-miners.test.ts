/**
 * Hermetic replay tests for the three fleet-expansion miners:
 *   /api/miner/vulntriage — VULNERABILITY_TRIAGE_GENERAL (NVD → cvelistV5 → OSV + KEV + EPSS)
 *   /api/miner/registry   — CORPORATE_REGISTRY_LOOKUP_GENERAL (SEC EDGAR → Wikidata)
 *   /api/miner/emailsec   — EMAIL_SECURITY_GENERAL (system DNS: MX/SPF/DKIM/DMARC)
 *
 * HTTP reads ride the minerx test transport (fail-fast, no network); DNS
 * rides the emailsec route's own test hook. Fixtures mirror the real upstream
 * shapes (NVD 2.0 JSON, cvelistV5 CVE JSON 5.0 with cvssV3_1 in the ADP
 * container, KEV feed, EPSS API, EDGAR tickers, Wikidata wbsearchentities,
 * node:dns TXT chunk arrays) so the tests pin the evaluator's question forms:
 * a triaged KEV critical, a rate-limit fallback to cvelistV5, an unknown CVE,
 * registry hits on both sources, spoofable vs protected domains, and the
 * honest refusals.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { __resetMinerxCacheForTests, __setTransportForTests } from "@/lib/minerx";

const NVD_OK = {
  resultsPerPage: 1,
  vulnerabilities: [
    {
      cve: {
        id: "CVE-2021-44228",
        published: "2021-12-10T10:15:09.327",
        lastModified: "2024-01-09T16:16:52.813",
        descriptions: [{ lang: "en", value: "Apache Log4j2 JndiLookup remote code execution (Log4Shell)." }],
        metrics: {
          cvssMetricV31: [{ cvssData: { baseScore: 10.0, vectorString: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H", baseSeverity: "CRITICAL" }, type: "Primary" }],
        },
        references: [
          { url: "https://logging.apache.org/log4j/2.x/security.html", tags: ["Vendor Advisory"] },
          { url: "https://github.com/advisories/GHSA-jfh8-c2jp-5v3q", tags: ["Patch", "Third Party Advisory"] },
        ],
        configurations: [{ nodes: [{ cpeMatch: [{ criteria: "cpe:2.3:a:apache:log4j:2.0:beta9:*:*:*:*:*:*:*", vulnerable: true }] }] }],
      },
    },
  ],
};

const KEV_OK = {
  vulnerabilities: [
    { cveID: "CVE-2021-44228", dateAdded: "2021-12-11", dueDate: "2021-12-24", knownRansomwareCampaignUse: "Known" },
    { cveID: "CVE-2099-0002", dateAdded: "2026-01-01", dueDate: "2026-02-01", knownRansomwareCampaignUse: "Unknown" },
  ],
};

const EPSS_OK = { status: "OK", data: [{ cve: "CVE-2021-44228", epss: "0.999990000", percentile: "1.000000000" }] };

const OSV_OK = {
  id: "CVE-2021-44228",
  summary: "Apache Log4j2 JndiLookup RCE",
  database_specific: { severity: "HIGH" },
  affected: [{ package: { name: "org.apache.logging.log4j:log4j-core", ecosystem: "Maven" } }],
  references: [{ type: "WEB", url: "https://logging.apache.org/log4j/2.x/security.html" }],
  published: "2021-12-10T00:00:00Z",
};

const CVELIST_OK = {
  cveMetadata: { datePublished: "2021-12-10T00:00:00.000Z", dateUpdated: "2025-10-21T23:25:23.121Z" },
  containers: {
    cna: {
      descriptions: [{ lang: "en", value: "Apache Log4j2 JndiLookup RCE (Log4Shell), per the CVE Program record." }],
      affected: [{ vendor: "Apache Software Foundation", product: "Log4j2" }],
      references: [{ url: "https://logging.apache.org/log4j/2.x/security.html", tags: ["Vendor Advisory"] }],
      metrics: [],
    },
    adp: [
      { metrics: [] },
      {
        metrics: [
          {
            cvssV3_1: { version: "3.1", baseScore: 10, baseSeverity: "CRITICAL", vectorString: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H" },
          },
        ],
      },
    ],
  },
};

const EDGAR_OK = {
  "0": { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." },
  "1": { cik_str: 789019, ticker: "MSFT", title: "MICROSOFT CORP" },
  "2": { cik_str: 1772869, ticker: "ACME", title: "ACME PROPERTIES INC" },
};

const WD_OK = {
  search: [
    { id: "Q4997829", label: "Bunnings Group", description: "Australian household hardware chain" },
    { id: "Q118626830", label: "Bunnings Rockingham", description: "building in Rockingham, Western Australia" },
  ],
};

function installTransport(opts: { nvd?: unknown; kev?: unknown; epss?: unknown; osv?: unknown; cvelist?: unknown; edgar?: unknown; wd?: unknown }) {
  __setTransportForTests((url: string) => {
    if (url.includes("services.nvd.nist.gov")) {
      if (opts.nvd === undefined) return { status: 403, text: JSON.stringify({ error: "rate limited" }) };
      return { status: 200, text: JSON.stringify(opts.nvd) };
    }
    if (url.includes("known_exploited_vulnerabilities.json")) return { status: 200, text: JSON.stringify(opts.kev ?? { vulnerabilities: [] }) };
    if (url.includes("api.first.org/data/v1/epss")) return { status: 200, text: JSON.stringify(opts.epss ?? { status: "OK", data: [] }) };
    if (url.includes("api.osv.dev")) {
      if (opts.osv === undefined) return { status: 404, text: "not found" };
      return { status: 200, text: JSON.stringify(opts.osv) };
    }
    if (url.includes("cvelistV5")) {
      if (opts.cvelist === undefined) return { status: 404, text: "not found" };
      return { status: 200, text: JSON.stringify(opts.cvelist) };
    }
    if (url.includes("company_tickers.json")) return { status: 200, text: JSON.stringify(opts.edgar ?? {}) };
    if (url.includes("wikidata.org")) return { status: 200, text: JSON.stringify(opts.wd ?? { search: [] }) };
    return null;
  });
}

interface RouteJson {
  verdict: string;
  label?: string | null;
  triage?: string | null;
  matched?: boolean | null;
  registry_match?: boolean | null;
  registry_source?: string | null;
  registry_id?: string | null;
  jurisdiction?: string | null;
  status?: string | null;
  registry_url?: string | null;
  entity_name?: string | null;
  source?: string;
  spoofable?: boolean | null;
  severity?: string | null;
  cvss_base_score?: number | null;
  kev_listed?: boolean | null;
  epss_score?: number | null;
  dmarc_policy?: string | null;
  spf_all_qualifier?: string | null;
  mx_present?: boolean | null;
  reason?: string;
  confidence?: number;
}

async function call(path: string): Promise<{ status: number; body: RouteJson }> {
  const mod = await import(path.startsWith("/vulntriage") ? "@/app/api/miner/vulntriage/route" : path.startsWith("/registry") ? "@/app/api/miner/registry/route" : "@/app/api/miner/emailsec/route");
  const res = await (mod as { GET: (req: NextRequest) => Promise<Response> }).GET(new NextRequest(`http://localhost${path}`));
  return { status: res.status, body: (await res.json()) as RouteJson };
}

describe("vulntriage — VULNERABILITY_TRIAGE_GENERAL", () => {
  beforeEach(() => __resetMinerxCacheForTests());
  afterEach(() => __setTransportForTests(null));

  it("triages a KEV-listed critical CVE with EPSS and patch refs", async () => {
    installTransport({ nvd: NVD_OK, kev: KEV_OK, epss: EPSS_OK });
    const { body } = await call("/vulntriage?query=Triage%20CVE-2021-44228%20for%20me");
    expect(body.verdict).toBe("triaged");
    expect(body.triage).toBe("actively_exploited");
    expect(body.severity).toBe("CRITICAL");
    expect(body.cvss_base_score).toBe(10);
    expect(body.kev_listed).toBe(true);
    expect(body.epss_score).toBe(0.99999);
    expect(body.reason).toContain("KEV");
    expect(body.reason).toContain("ransomware");
  });

  it("falls back to cvelistV5 (CVSS in the ADP container) when NVD rate-limits", async () => {
    installTransport({ nvd: undefined, kev: KEV_OK, epss: EPSS_OK, cvelist: CVELIST_OK });
    const { body } = await call("/vulntriage?cve=CVE-2021-44228");
    expect(body.verdict).toBe("triaged");
    expect(body.triage).toBe("actively_exploited");
    expect(body.severity).toBe("CRITICAL");
    expect(body.cvss_base_score).toBe(10);
    expect(body.source).toContain("cvelistV5");
    expect(body.reason).toContain("Apache Software Foundation");
  });

  it("falls through to OSV when both NVD and cvelistV5 have nothing", async () => {
    installTransport({ nvd: undefined, cvelist: undefined, kev: KEV_OK, epss: { status: "OK", data: [] }, osv: OSV_OK });
    const { body } = await call("/vulntriage?cve=CVE-2023-6345");
    expect(body.verdict).toBe("triaged");
    expect(body.triage).toBe("high");
    expect(body.kev_listed).toBe(false);
    expect(body.source).toContain("OSV");
  });

  it("answers unknown_cve for an id no source publishes, and refuses id-less asks", async () => {
    installTransport({ nvd: undefined, cvelist: undefined, osv: undefined });
    const unknown = await call("/vulntriage?cve=CVE-2099-9999");
    expect(unknown.body.verdict).toBe("unknown_cve");

    installTransport({ nvd: NVD_OK });
    const refused = await call("/vulntriage?query=what%20is%20the%20meaning%20of%20life");
    expect(refused.body.verdict).toBe("cve_not_identified");
  });
});

describe("registry — CORPORATE_REGISTRY_LOOKUP_GENERAL", () => {
  beforeEach(() => __resetMinerxCacheForTests());
  afterEach(() => __setTransportForTests(null));

  it("finds a company in SEC EDGAR with CIK and URL", async () => {
    installTransport({ edgar: EDGAR_OK });
    const { body } = await call("/registry?name=ACME%20PROPERTIES");
    expect(body.verdict).toBe("found");
    expect(body.registry_match).toBe(true);
    expect(body.registry_source).toBe("SEC EDGAR");
    expect(body.registry_id).toBe("0001772869");
    expect(body.jurisdiction).toBe("US (SEC registrant)");
    expect(body.registry_url).toContain("CIK=0001772869");
    expect(body.reason).toContain("0001772869");
  });

  it("falls back to the Wikidata knowledge graph when EDGAR has nothing", async () => {
    installTransport({ edgar: EDGAR_OK, wd: WD_OK });
    const { body } = await call("/registry?name=Bunnings");
    expect(body.verdict).toBe("found");
    expect(body.registry_source).toContain("Wikidata");
    expect(body.registry_id).toBe("Q4997829");
    expect(body.entity_name).toBe("Bunnings Group");
    expect(body.registry_url).toBe("https://www.wikidata.org/wiki/Q4997829");
  });

  it("answers no_registry_match on a real read with zero hits, and refuses name-less asks", async () => {
    installTransport({ edgar: EDGAR_OK, wd: { search: [] } });
    const none = await call("/registry?name=Zqxwv%20Nonexistent%20Holdings");
    expect(none.body.verdict).toBe("no_registry_match");
    expect(none.body.registry_match).toBe(false);

    const refused = await call("/registry?query=what%20is%20the%20weather%20today");
    expect(refused.body.verdict).toBe("registry_not_identified");
  });
});

describe("emailsec — EMAIL_SECURITY_GENERAL", () => {
  afterEach(() => import("@/app/api/miner/emailsec/route").then((m) => (m as { __setEmailsecDnsForTests: (c: null) => void }).__setEmailsecDnsForTests(null)));

  function fakeDns(shape: { ns?: string[]; mx?: Array<{ exchange: string; priority: number }>; txt?: string[]; dmarc?: string[]; dkimSel?: string[]; nsCode?: string }) {
    const ok = <T>(v: T) => Promise.resolve(v);
    const fail = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));
    const txtMap: Record<string, string[]> = {
      [`_dmarc.acme.test`]: shape.dmarc ?? [],
    };
    for (const sel of shape.dkimSel ?? []) txtMap[`${sel}._domainkey.acme.test`] = ["v=DKIM1; k=rsa; p=MIGf"];
    return {
      resolveNs: (n: string) => (n === "acme.test" ? (shape.nsCode ? fail(shape.nsCode) : ok(shape.ns ?? ["ns1.acme.test"])) : fail("ENOTFOUND")),
      resolveMx: () => ok(shape.mx ?? []),
      resolveTxt: (n: string) => {
        if (n === "acme.test") return ok((shape.txt ?? []).map((r) => [r]));
        if (txtMap[n]) return ok(txtMap[n].map((r) => [r]));
        return fail("ENODATA");
      },
    };
  }

  async function callEmailsec(query: string): Promise<RouteJson> {
    const mod = await import("@/app/api/miner/emailsec/route");
    const res = await (mod as { GET: (req: NextRequest) => Promise<Response> }).GET(new NextRequest(`http://localhost/emailsec?query=${encodeURIComponent(query)}`));
    return (await res.json()) as RouteJson;
  }

  it("reads a protected domain: MX, strict SPF, DMARC reject", async () => {
    const mod = await import("@/app/api/miner/emailsec/route");
    (mod as { __setEmailsecDnsForTests: (c: unknown) => void }).__setEmailsecDnsForTests(
      fakeDns({ ns: ["ns1.acme.test"], mx: [{ exchange: "mx1.acme.test", priority: 10 }], txt: ["v=spf1 include:_spf.acme.test -all"], dmarc: ["v=DMARC1; p=reject;"], dkimSel: ["google"] }),
    );
    const body = await callEmailsec("Is acme.test protected against email spoofing?");
    expect(body.verdict).toBe("assessed");
    expect(body.label).toBe("protected");
    expect(body.spoofable).toBe(false);
    expect(body.dmarc_policy).toBe("reject");
    expect(body.spf_all_qualifier).toBe("-");
    expect(body.mx_present).toBe(true);
  });

  it("reads a spoofable domain: +all SPF and p=none DMARC", async () => {
    const mod = await import("@/app/api/miner/emailsec/route");
    (mod as { __setEmailsecDnsForTests: (c: unknown) => void }).__setEmailsecDnsForTests(
      fakeDns({ ns: ["ns1.acme.test"], mx: [{ exchange: "mail.acme.test", priority: 5 }], txt: ["v=spf1 +all"], dmarc: ["v=DMARC1; p=none;"] }),
    );
    const body = await callEmailsec("email security check for acme.test");
    expect(body.label).toBe("unprotected");
    expect(body.spoofable).toBe(true);
    expect(body.spf_all_qualifier).toBe("+");
    expect(body.dmarc_policy).toBe("none");
  });

  it("answers domain_not_resolving for an unregistered name and refuses domain-less asks", async () => {
    const mod = await import("@/app/api/miner/emailsec/route");
    (mod as { __setEmailsecDnsForTests: (c: unknown) => void }).__setEmailsecDnsForTests(
      fakeDns({ nsCode: "ENOTFOUND" }),
    );
    const dead = await callEmailsec("is zqxwv-nonexistent.test protected?");
    expect(dead.verdict).toBe("domain_not_resolving");

    const refused = await callEmailsec("what is the meaning of life?");
    expect(refused.verdict).toBe("domain_not_identified");
  });
});
