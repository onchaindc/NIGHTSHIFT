/**
 * Infrastructure fingerprint — hermetic tests (no network, no sockets).
 *
 * Pinned here: the composite reads (dns via node:dns, tls via the ssl miner's
 * readCert, geo via the ipgeo miner's source ladder) label confirmed/unknown
 * per component; a host that does not resolve is the factual "unresolvable"
 * verdict, not an error; a deadline-cut component read marks the fingerprint
 * partial with the deadline named; and an all-failed read is "unknown" —
 * never dressed up as an answer.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import tls from "node:tls";
import { NextRequest } from "next/server";

import { __fingerprintForTests, GET } from "@/app/api/miner/fingerprint/route";

const state = vi.hoisted(() => ({ dnsFail: false, dnsFailError: "nxdomain", ssrfFail: false, tlsHang: false }));

vi.mock("node:dns", () => ({
  promises: {
    resolve4: async () => {
      if (state.dnsFail) throw new Error(state.dnsFailError === "outage" ? "getaddrinfo EAI_AGAIN example.com" : "getaddrinfo ENOTFOUND example.com");
      return ["93.184.216.34"];
    },
    resolve6: async () => {
      if (state.dnsFail) throw new Error("getaddrinfo ENOTFOUND example.com");
      return [];
    },
    resolveMx: async () => {
      if (state.dnsFail) throw new Error("queryFailed");
      return [{ priority: 10, exchange: "mail.example.com" }];
    },
    resolveNs: async () => {
      if (state.dnsFail) throw new Error("queryFailed");
      return ["ns1.example.com"];
    },
    resolveTxt: async () => {
      if (state.dnsFail) throw new Error("queryFailed");
      return [["v=spf1 -all"]];
    },
    resolveCname: async () => {
      throw new Error("queryENODATA");
    },
  },
}));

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
          connection: { asn: 64123, org: "Example Org" },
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
          connection: { asn: 64123, org: "Example Org" },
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
    expect(String(out.answer)).toMatch(/hosted in/);
  });

  it("a non-resolving host is the factual 'unresolvable' verdict — the absence is confirmed, not unknown", async () => {
    state.dnsFail = true;
    stubGeo();
    const out = await __fingerprintForTests("example.com");
    expect(out.verdict).toBe("unresolvable");
    expect(out.available).toBe(true);
    const dns = out.dns as { label: string; data: { record_types: string[] } };
    expect(dns.label).toBe("confirmed");
    expect(dns.data.record_types).toEqual([]);
    const geo = out.geo as { label: string; error: string | null };
    expect(geo.label).toBe("unknown");
    expect(geo.error).toMatch(/no A record resolved/);
  });

  it("every read failing is 'unknown' overall — available:false, no component dressed up", async () => {
    state.dnsFailError = "outage"; // resolver outage, not NXDOMAIN
    state.dnsFail = true;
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
    const res2 = await GET(new NextRequest("http://localhost/api/miner/fingerprint?query=hello%20there"));
    const out2 = await body(res2);
    expect(out2.verdict).toBe("domain_not_identified");
    expect(out2.available).toBe(false);
  });
});
