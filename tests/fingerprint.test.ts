/**
 * Infrastructure fingerprint — hermetic tests (no network, no sockets).
 *
 * The dns miner's seams (readDnsRecords / resolveCnameChain / resolveFirstA)
 * are mocked at the module level rather than raw node:dns: the composite must
 * exercise the miner's own exports, and a builtin-module mock only covered
 * the first variant's dynamic import under vitest (the second variant silently
 * hit the sandbox's real resolver). Pinned here: BOTH the apex and the www
 * variant are read and every result records the hostname it read; a host that
 * does not resolve is the factual "unresolvable" verdict, not an error, and a
 * dead apex with a live www answers from the read that worked; the geo read
 * is classified cdn_edge/origin with the provider labeled "from CNAME"
 * (authoritative, deepest hop wins) or "inferred from IP range" (ASN
 * heuristic, never confirmed); a deadline-cut component read marks the
 * fingerprint partial with the deadline named; and an all-failed read is
 * "unknown" — never dressed up as an answer.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import tls from "node:tls";
import { NextRequest } from "next/server";

import { __fingerprintForTests, GET, selectVariants } from "@/app/api/miner/fingerprint/route";
import { classifyEdge } from "@/lib/cdn-classify";

const state = vi.hoisted(() => ({
  dnsFail: false as false | "all" | "apex",
  dnsFailError: "nxdomain",
  ssrfFail: false,
  tlsHang: false,
  cnameMap: {} as Record<string, string>,
  geoAsn: 64123,
  geoOrg: "Example Org",
  dohFail: false,
  dohTxt: {} as Record<string, string[]>,
}));

/** A resolver failure hitting every queried name, or only non-www names. */
const failFor = (host: string) =>
  state.dnsFail === "all" || (state.dnsFail === "apex" && !String(host).startsWith("www."));

const resolve4Error = (host: string) =>
  state.dnsFailError === "outage" ? "getaddrinfo EAI_AGAIN example.com" : `getaddrinfo ENOTFOUND ${host}`;

// The composite reads the dns miner through its exported seams — mock those,
// not node:dns (see file header). The real module is spread in so the DoH TXT
// parser under test stays the production implementation.
vi.mock("@/app/api/miner/dns/route", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/api/miner/dns/route")>();
  return {
    ...actual,
    // TXT over DoH is served from state so tests pin both the full-set read
    // and the fallback when DoH fails.
    readTxtOverDoh: async (domain: string) => {
      if (state.dohFail) throw new Error("HTTP 503");
      return state.dohTxt[domain] ?? [];
    },
    readDnsRecords: async (domain: string) => {
    if (failFor(domain)) {
      return {
        resolve4_error: resolve4Error(domain),
        a: [],
        aaaa: [],
        mx: [],
        ns: [],
        txt: [],
        cname: null,
        ttl_seconds: null,
        record_types: [],
      };
    }
    const cname = state.cnameMap[domain] ?? null;
    return {
      resolve4_error: null,
      a: ["93.184.216.34"],
      aaaa: [],
      mx: [{ priority: 10, exchange: `mail.${domain}` }],
      ns: ["ns1.example.com"],
      txt: ["v=spf1 -all"],
      cname,
      ttl_seconds: 300,
      record_types: ["A", "MX", "NS", "TXT", ...(cname ? ["CNAME"] : [])],
    };
  },
  resolveCnameChain: async (domain: string) => {
    const chain: string[] = [];
    let current = state.cnameMap[domain] ?? null;
    while (current && chain.length < 3) {
      chain.push(current);
      current = state.cnameMap[current] ?? null;
    }
    return chain;
  },
  resolveFirstA: async (domain: string) => {
    if (failFor(domain)) throw new Error(resolve4Error(domain));
    return "93.184.216.34";
  },
  };
});

// ipgeo's getJson rides node:http (coreRequest) — global fetch never sees
// it, so the source payloads are served by overriding getJson here.
vi.mock("@/lib/minerx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/minerx")>();
  return {
    ...actual,
    getJson: async (url: string) => {
      if (url.includes("ipwho.is")) {
        return {
          success: true,
          country: "United States",
          country_code: "US",
          region: "California",
          city: "Los Angeles",
          latitude: 34.05,
          longitude: -118.24,
          connection: { asn: state.geoAsn, org: state.geoOrg },
        };
      }
      throw new Error(`HTTP 500`);
    },
  };
});

vi.mock("@/lib/watch/ssrf", () => ({
  assertPublicTarget: async () => {
    if (state.ssrfFail) throw new Error("private target refused");
    return { ip: "93.184.216.34" };
  },
}));

vi.mock("@/app/api/miner/ssl/route", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/api/miner/ssl/route")>();
  return {
    ...actual,
    readCert: async (_host: string, _port: number, timeoutMs: number) => {
      if (state.tlsHang) {
        return new Promise<{ cert: tls.PeerCertificate; authError: string | null }>((_res, rej) =>
          setTimeout(() => rej(new Error("TLS handshake timed out")), Math.max(50, timeoutMs)),
        );
      }
      const cert = {
        valid_to: new Date(Date.now() + 90 * 86_400_000).toISOString(),
        valid_from: new Date(Date.now() - 30 * 86_400_000).toISOString(),
        issuer: { O: "Let's Encrypt", CN: "R3" },
        subject: { CN: "example.com" },
        subjectaltname: "DNS:example.com, DNS:www.example.com",
      };
      return { cert: cert as unknown as tls.PeerCertificate, authError: null };
    },
  };
});

const jsonRes = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function stubGeo(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown) => {
      const u = String(url);
      if (u.includes("ipwho.is")) {
        return jsonRes({
          success: true,
          country: "United States",
          country_code: "US",
          region: "California",
          city: "Los Angeles",
          latitude: 34.05,
          longitude: -118.24,
          connection: { asn: state.geoAsn, org: state.geoOrg },
        });
      }
      throw new Error(`unexpected fetch: ${u}`);
    }),
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  state.dnsFail = false;
  state.dnsFailError = "nxdomain";
  state.ssrfFail = false;
  state.tlsHang = false;
  state.cnameMap = {};
  state.geoAsn = 64123;
  state.geoOrg = "Example Org";
  state.dohFail = false;
  state.dohTxt = {};
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function body(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

describe("infrastructure fingerprint", () => {
  it("all three reads land: confirmed label, verdict ok, every component carries its source", async () => {
    stubGeo();
    const out = await __fingerprintForTests("example.com");
    expect(out.verdict).toBe("ok");
    expect(out.label).toBe("confirmed");
    expect(out.components_confirmed).toBe(3);
    expect(out.partial).toBe(false);
    const dns = out.dns as { label: string; data: { a: string[]; mx: { exchange: string }[]; record_types: string[] }; source: string | null };
    expect(dns.label).toBe("confirmed");
    expect(dns.data.a).toEqual(["93.184.216.34"]);
    expect(dns.data.mx[0].exchange).toBe("mail.example.com");
    expect(dns.data.record_types).toEqual(["A", "MX", "NS", "TXT"]);
    const tls2 = out.tls as { label: string; data: { valid: boolean; days_remaining: number; issuer: string } };
    expect(tls2.data.valid).toBe(true);
    expect(tls2.data.days_remaining).toBeGreaterThan(80);
    expect(tls2.data.issuer).toContain("Let's Encrypt");
    const geo = out.geo as { label: string; data: { country: string; asn: number; org: string } };
    expect(geo.data.country).toBe("United States");
    expect(geo.data.asn).toBe(64123);
    expect(String(out.answer)).toMatch(/resolves with A/);
    expect(String(out.answer)).toMatch(/origin server, not a CDN edge/);
  });

  it("both the apex and the www variant are read, each result recording the hostname it read", async () => {
    stubGeo();
    const out = await __fingerprintForTests("example.com");
    expect(out.variants).toEqual(["example.com", "www.example.com"]);
    expect(out.read_host).toBe("example.com");
    const results = out.results as { hostname: string; verdict: string; components_confirmed: number }[];
    expect(results).toHaveLength(2);
    expect(results[0].hostname).toBe("example.com");
    expect(results[1].hostname).toBe("www.example.com");
    for (const r of results) {
      expect(r.verdict).toBe("ok");
      expect(r.components_confirmed).toBe(3);
    }
    // top-level dns/tls/geo are the primary (apex) read
    const dns = out.dns as { data: { a: string[] } };
    expect(dns.data.a).toEqual(["93.184.216.34"]);
    expect(String(out.reason)).toMatch(/example\.com: 3\/3 confirmed.*www\.example\.com: 3\/3 confirmed/);
  });

  it("a www query also reads the bare apex, with www as the primary read", async () => {
    stubGeo();
    const out = await __fingerprintForTests("www.example.com");
    expect(out.variants).toEqual(["www.example.com", "example.com"]);
    expect(out.read_host).toBe("www.example.com");
    const results = out.results as { hostname: string }[];
    expect(results.map((r) => r.hostname)).toEqual(["www.example.com", "example.com"]);
  });

  it("a dead apex with a live www answers from the www read that worked", async () => {
    state.dnsFail = "apex";
    stubGeo();
    const out = await __fingerprintForTests("example.com");
    expect(out.verdict).toBe("ok");
    expect(out.read_host).toBe("www.example.com");
    const results = out.results as { hostname: string; verdict: string }[];
    expect(results[0].verdict).toBe("unresolvable");
    expect(results[1].verdict).toBe("ok");
    const dns = out.dns as { data: { record_types: string[] } };
    expect(dns.data.record_types).toContain("MX");
  });

  it("a CNAME chain pointing at a CDN names the provider 'from CNAME'", async () => {
    state.cnameMap = { "www.example.com": "d31k2v3x.cloudfront.net" };
    stubGeo();
    const out = await __fingerprintForTests("example.com");
    const results = out.results as {
      hostname: string;
      dns: { data: { cname: string | null; cname_chain: string[] } };
      geo: { data: { geo_basis: string | null; provider: string | null; provider_source: string | null } };
      answer: string;
    }[];
    // apex: no CNAME, plain org IP → origin, inferred from the IP range
    expect(results[0].dns.data.cname).toBeNull();
    expect(results[0].dns.data.cname_chain).toEqual([]);
    expect(results[0].geo.data.geo_basis).toBe("origin");
    expect(results[0].geo.data.provider).toBe("Example Org");
    expect(results[0].geo.data.provider_source).toBe("inferred from IP range");
    // www: the chain carries the CloudFront target → authoritative evidence
    expect(results[1].dns.data.cname).toBe("d31k2v3x.cloudfront.net");
    expect(results[1].dns.data.cname_chain).toEqual(["d31k2v3x.cloudfront.net"]);
    expect(results[1].geo.data.geo_basis).toBe("cdn_edge");
    expect(results[1].geo.data.provider).toBe("Amazon CloudFront");
    expect(results[1].geo.data.provider_source).toBe("from CNAME");
    expect(String(results[1].answer)).toMatch(/Amazon CloudFront CDN edge, from CNAME/);
    expect(String(results[0].answer)).toMatch(/origin server, not a CDN edge/);
  });

  it("a CDN ASN with no CNAME evidence is 'inferred from IP range', never confirmed", async () => {
    state.geoAsn = 16509;
    state.geoOrg = "Amazon Technologies Inc.";
    stubGeo();
    const out = await __fingerprintForTests("example.com");
    const results = out.results as { geo: { data: { geo_basis: string; provider: string; provider_source: string } } }[];
    for (const r of results) {
      expect(r.geo.data.geo_basis).toBe("cdn_edge");
      expect(r.geo.data.provider).toBe("Amazon CloudFront");
      expect(r.geo.data.provider_source).toBe("inferred from IP range");
    }
    expect(String(out.answer)).toMatch(/inferred from IP range/);
  });

  it("a non-resolving host is the factual 'unresolvable' verdict — the absence is confirmed, not unknown", async () => {
    state.dnsFail = "all";
    stubGeo();
    const out = await __fingerprintForTests("example.com");
    expect(out.verdict).toBe("unresolvable");
    expect(out.available).toBe(true);
    expect(out.read_host).toBe("example.com");
    const dns = out.dns as { label: string; data: { record_types: string[] } };
    expect(dns.label).toBe("confirmed");
    expect(dns.data.record_types).toEqual([]);
    const geo = out.geo as { label: string; error: string | null };
    expect(geo.label).toBe("unknown");
    expect(geo.error).toMatch(/no A record resolved/);
  });

  it("every read failing is 'unknown' overall — available:false, no component dressed up", async () => {
    state.dnsFailError = "outage"; // resolver outage, not NXDOMAIN
    state.dnsFail = "all";
    state.ssrfFail = true;
    const out = await __fingerprintForTests("example.com");
    expect(out.verdict).toBe("upstream_error");
    expect(out.available).toBe(false);
    expect(out.label).toBe("unknown");
    expect(out.components_confirmed).toBe(0);
    expect(String(out.answer)).toMatch(/unknown rather than guessed/);
  });

  it("a deadline-cut TLS read marks the fingerprint partial while dns and geo stay confirmed", async () => {
    state.tlsHang = true;
    stubGeo();
    const out = await __fingerprintForTests("example.com", { deadlineMs: 300 });
    expect(out.partial).toBe(true);
    expect(String(out.reason)).toMatch(/component reads stopped at the 8s deadline/);
    expect(out.components_confirmed).toBe(2);
    const tls2 = out.tls as { label: string; error: string | null };
    expect(tls2.label).toBe("unknown");
    expect(Number(out.elapsed_ms)).toBeLessThan(2_000);
    expect(out.verdict).toBe("ok");
  });

  it("the GET endpoint shapes the envelope and refuses hostless questions", async () => {
    stubGeo();
    const res = await GET(new NextRequest("http://localhost/api/miner/fingerprint?query=fingerprint%20example.com"));
    const out = await body(res);
    expect(out.verdict).toBe("ok");
    expect(out.host).toBe("example.com");
    expect(out.read_host).toBe("example.com");
    const res2 = await GET(new NextRequest("http://localhost/api/miner/fingerprint?query=hello%20there"));
    const out2 = await body(res2);
    expect(out2.verdict).toBe("domain_not_identified");
    expect(out2.available).toBe(false);
  });
});

describe("fingerprint TXT — the DoH read replaces the truncating system read", () => {
  it("parses a DoH TXT answer: quoted character-strings join, escapes resolve", async () => {
    const dnsRoute = await import("@/app/api/miner/dns/route");
    expect(dnsRoute.parseDohTxtAnswer('"asv=8b19c88adaf9b9d9"')).toBe("asv=8b19c88adaf9b9d9");
    expect(dnsRoute.parseDohTxtAnswer('"part1 " "part2"')).toBe("part1 part2");
    expect(dnsRoute.parseDohTxtAnswer('"say \\"hi\\""')).toBe('say "hi"');
    expect(dnsRoute.parseDohTxtAnswer("")).toBe("");
  });

  it("a 91-record TXT zone comes back in full — no slice, DoH named as the source", async () => {
    const big = Array.from({ length: 91 }, (_, i) => `vendor-${i}-verification=token${i}`);
    state.dohTxt = { "example.com": big, "www.example.com": ["www-verification=token"] };
    stubGeo();
    const out = await __fingerprintForTests("example.com");
    const dns = out.dns as { data: { txt: string[]; txt_source: string; record_types: string[] }; source: string | null };
    expect(dns.data.txt).toHaveLength(91);
    expect(dns.data.txt_source).toBe("cloudflare-doh-1.1.1.1");
    expect(dns.data.record_types).toContain("TXT");
    expect(String(dns.source)).toContain("1.1.1.1 DoH");
    const results = out.results as { hostname: string; dns: { data: { txt: string[]; txt_source: string } } }[];
    expect(results[1].dns.data.txt).toEqual(["www-verification=token"]);
    expect(results[1].dns.data.txt_source).toBe("cloudflare-doh-1.1.1.1");
  });

  it("a failing DoH read falls back to the system TXT set, source labeled system-resolvers", async () => {
    state.dohFail = true;
    stubGeo();
    const out = await __fingerprintForTests("example.com");
    const dns = out.dns as { data: { txt: string[]; txt_source: string }; source: string | null };
    expect(dns.data.txt).toEqual(["v=spf1 -all"]);
    expect(dns.data.txt_source).toBe("system-resolvers");
    expect(String(dns.source)).not.toContain("1.1.1.1 DoH");
  });
});

describe("selectVariants", () => {
  it("pairs an apex with its www sibling and strips www back to the apex", () => {
    expect(selectVariants("example.com")).toEqual(["example.com", "www.example.com"]);
    expect(selectVariants("www.example.com")).toEqual(["www.example.com", "example.com"]);
    expect(selectVariants("example.com.au")).toEqual(["example.com.au", "www.example.com.au"]);
  });
});

describe("classifyEdge", () => {
  it("CNAME evidence is authoritative, and the deepest hop names the edge", () => {
    expect(classifyEdge(["www.example.com.edgekey.net"], 16509, "Amazon Technologies Inc.")).toEqual({
      geo_basis: "cdn_edge",
      provider: "Akamai",
      provider_source: "from CNAME",
    });
    expect(classifyEdge(["d1.cloudfront.net", "e2.b.akamaiedge.net"], 16509, "Amazon")).toEqual({
      geo_basis: "cdn_edge",
      provider: "Akamai",
      provider_source: "from CNAME",
    });
    expect(classifyEdge(["a.b.azurefd.net"], 8075, "Microsoft Corporation")).toEqual({
      geo_basis: "cdn_edge",
      provider: "Microsoft Azure Front Door",
      provider_source: "from CNAME",
    });
  });

  it("known CDN ASNs infer the edge from the IP range", () => {
    expect(classifyEdge([], 13335, "Cloudflare, Inc.")).toEqual({
      geo_basis: "cdn_edge",
      provider: "Cloudflare",
      provider_source: "inferred from IP range",
    });
    expect(classifyEdge([], 54113, null)).toEqual({
      geo_basis: "cdn_edge",
      provider: "Fastly",
      provider_source: "inferred from IP range",
    });
  });

  it("everything else is an origin, labeled from the IP's registration (or bare ASN)", () => {
    expect(classifyEdge(["origin-host.example.com"], 8075, "Microsoft Corporation")).toEqual({
      geo_basis: "origin",
      provider: "Microsoft Corporation",
      provider_source: "inferred from IP range",
    });
    expect(classifyEdge([], 64512, null)).toEqual({
      geo_basis: "origin",
      provider: "AS64512",
      provider_source: "inferred from IP range",
    });
    expect(classifyEdge([], null, null)).toEqual({ geo_basis: null, provider: null, provider_source: null });
  });
});
