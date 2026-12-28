import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  __setPortAuditProbesForTests,
  answerPortAudit,
  extractCtHostnames,
  normalizeHost,
  SRV_DAEMON_NAMES,
  type ProbeFns,
  type WebProbe,
} from "@/lib/portaudit/miner";
import { setSsrfResolverForTests } from "@/lib/watch/ssrf";

function probe(over: Partial<WebProbe>): WebProbe {
  return { ok: true, status: 200, serverHeader: null, location: null, tlsProtocol: null, cert: null, error: null, ...over };
}

const OPEN_443 = probe({
  status: 200,
  serverHeader: "Vercel",
  tlsProtocol: "TLSv1.3",
  cert: { issuerOrg: "Let's Encrypt", subjectCN: "example.com", sanCount: 3, notAfter: new Date(Date.now() + 54 * 86_400_000).toUTCString() },
});
const REDIRECT_80 = probe({ status: 301, location: "https://example.com/", serverHeader: "Vercel" });

const CT_DATA = [
  { name_value: "example.com\nwww.example.com" },
  { name_value: "*.example.com" },
  { name_value: "other.net" },
];

const FULL_PROBES: ProbeFns = {
  https: async () => OPEN_443,
  http: async () => REDIRECT_80,
  doh: async (host: string, type: string) => {
    if (type === "MX") {
      return { status: 0, data: { Answer: [{ name: "example.com", type: 15, data: "10 mx1.example.com." }, { name: "example.com", type: 15, data: "5 mx2.example.com." }] } };
    }
    if (type === "TXT") {
      return { status: 0, data: { Answer: [{ name: "example.com", type: 16, data: '"v=spf1 -all"' }, { name: "example.com", type: 16, data: '"google-site-verification=abc"' }] } };
    }
    if (type === "NS") {
      return { status: 0, data: { Answer: [{ name: "example.com", type: 2, data: "ns1.example.com." }] } };
    }
    if (host.startsWith("_xmpp-client")) {
      return { status: 0, data: { Answer: [{ name: "_xmpp-client._tcp.example.com", type: 33, data: "10 5 5222 xmpp.example.com." }] } };
    }
    return null;
  },
  crtsh: async () => ({ status: 0, data: CT_DATA }),
};

describe("normalizeHost — garbage in the host parameter never reaches a socket", () => {
  it("strips scheme, credentials, path, port and trailing dot", () => {
    expect(normalizeHost("https://example.com/")).toBe("example.com");
    expect(normalizeHost("http://user:pass@example.com:8443/path")).toBe("example.com");
    expect(normalizeHost("EXAMPLE.com.")).toBe("example.com");
  });
  it("accepts IP literals", () => {
    expect(normalizeHost("93.184.216.34")).toBe("93.184.216.34");
  });
  it("rejects underscored and dotless junk", () => {
    expect(normalizeHost("bad_host.example.com")).toBeNull();
    expect(normalizeHost("justaword")).toBeNull();
    expect(normalizeHost("")).toBeNull();
  });
});

describe("extractCtHostnames — CT disclosure", () => {
  it("collects names under the audited domain, wildcard-stripped, distinct", () => {
    const names = extractCtHostnames(CT_DATA, "example.com");
    expect(names).toEqual(["example.com", "www.example.com"]);
  });
});

describe("answerPortAudit — bounded connect scan with honest attribution", () => {
  beforeEach(() => {
    setSsrfResolverForTests(async (hostname) => {
      if (hostname === "internal.example") return [{ address: "10.0.0.5", family: 4 }];
      if (hostname === "noexist.invalid") throw new Error("NXDOMAIN");
      return [{ address: "93.184.216.34", family: 4 }];
    });
    __setPortAuditProbesForTests({
      ...FULL_PROBES,
      shodan: async () => ({ ports: [22, 80], hostnames: ["example.com"], cpes: null, tags: ["cloud"] }),
      tcp: async (_ip, ports) =>
        ports.map((p) =>
          p === 22
            ? { port: 22, state: "open" as const, banner: "SSH-2.0-OpenSSH_8.2", note: null }
            : { port: p, state: "closed" as const, banner: null, note: "connection refused" },
        ),
    });
  });
  afterEach(() => {
    setSsrfResolverForTests(null);
    __setPortAuditProbesForTests(null);
  });

  it("reports the open ports with the web endpoints' TLS and certificate facts", async () => {
    const a = await answerPortAudit({ host: "example.com" });
    expect(a.verdict).toBe("audit_complete");
    expect(a.label).toBe("audit_reported");
    expect(a.verified).toBe(true);
    expect(a.resolved_ip).toBe("93.184.216.34");
    // 22 live-confirmed by the connect scan (with banner), 80 and 443 by the web probes
    expect(a.open_ports?.map((o) => [o.port, o.live])).toEqual([[22, true], [80, true], [443, true]]);
    expect(a.open_ports?.[0].banner).toBe("SSH-2.0-OpenSSH_8.2");
    expect(a.services?.[0]).toMatchObject({ port: 443, state: "open", server_banner: "Vercel", tls_protocol: "TLSv1.3", cert_issuer_org: "Let's Encrypt" });
    expect(a.services?.[0].cert_days_to_expiry).toBeGreaterThan(0);
    expect(a.services?.[1]).toMatchObject({ port: 80, state: "open", status: 301, redirect_to: "https://example.com/" });
    expect(a.mail_exchangers?.[0]).toEqual({ priority: 5, exchange: "mx2.example.com" });
    expect(a.srv_daemons?.[0]).toEqual({ service: "_xmpp-client._tcp", target: "xmpp.example.com", port: 5222 });
    expect(a.txt_notables).toMatchObject({ spf_record: true, verification_tokens: 1 });
    expect(a.scan_mode).toBe("connect_scan + shodan_internetdb");
    expect(a.passive_note).toContain("no service brute-force");
    // the graded answer LEADS with the open-port list
    expect(a.summary).toContain("has 3 open TCP ports");
    expect(a.summary).toContain("22/tcp (ssh — banner \"SSH-2.0-OpenSSH_8.2\")");
  });

  it("a private address is refused outright — SSRF", async () => {
    const a = await answerPortAudit({ host: "internal.example" });
    expect(a.verdict).toBe("host_unresolvable");
    expect(a.services).toBeNull();
    expect(a.reason).toMatch(/private|public address/);
  });

  it("a non-resolving host is host_unresolvable, not an audit", async () => {
    const a = await answerPortAudit({ host: "noexist.invalid" });
    expect(a.verdict).toBe("host_unresolvable");
    expect(a.label).toBe("host_unresolvable");
    expect(a.reason).toMatch(/does not resolve/);
  });

  it("a host where every read is empty is host_unreachable — a finding, not an error", async () => {
    __setPortAuditProbesForTests({
      https: async () => probe({ ok: false, error: "timeout" }),
      http: async () => probe({ ok: false, error: "ECONNREFUSED" }),
      doh: async () => null,
      crtsh: async () => null,
      shodan: async () => null,
      tcp: async () => [],
    });
    const a = await answerPortAudit({ host: "example.com" });
    expect(a.verdict).toBe("host_unreachable");
    expect(a.label).toBe("host_unreachable");
    expect(a.open_ports).toEqual([]);
    expect(a.reason).toContain("a finding");
    expect(a.reason).toContain("every read is empty");
  });

  it("a Shodan-reported port the live connect did not confirm is labelled, never passed off as observed", async () => {
    __setPortAuditProbesForTests({
      ...FULL_PROBES,
      shodan: async () => ({ ports: [9929, 31337], hostnames: null, cpes: null, tags: null }),
      tcp: async () => [],
    });
    const a = await answerPortAudit({ host: "example.com" });
    expect(a.verdict).toBe("audit_complete");
    expect(a.open_ports?.map((o) => [o.port, o.live])).toEqual([[80, true], [443, true], [9929, false], [31337, false]]);
    expect(a.summary).toContain("open per Shodan's public scan record of this IP; the live connect was not answered");
  });

  it("web endpoints down but DNS evidence present still reports the audit", async () => {
    __setPortAuditProbesForTests({
      https: async () => probe({ ok: false, error: "timeout" }),
      http: async () => probe({ ok: false, error: "timeout" }),
      doh: FULL_PROBES.doh,
      crtsh: async () => null,
      shodan: async () => null,
      tcp: async () => [],
    });
    const a = await answerPortAudit({ host: "example.com" });
    expect(a.verdict).toBe("audit_complete");
    expect(a.services?.every((s) => s.state === "closed_or_unreachable")).toBe(true);
    expect(a.mail_exchangers?.length).toBe(2);
    expect(a.confidence).toBe(0.7);
  });

  it("a null MX (RFC 7505) is a finding, not a mail exchanger with an empty name", async () => {
    __setPortAuditProbesForTests({
      https: async () => OPEN_443,
      http: async () => REDIRECT_80,
      doh: async (_host: string, type: string) =>
        type === "MX"
          ? { status: 0, data: { Answer: [{ name: "example.com", type: 15, data: "0 ." }] } }
          : null,
      crtsh: async () => null,
    });
    const a = await answerPortAudit({ host: "example.com" });
    expect(a.verdict).toBe("audit_complete");
    expect(a.mail_exchangers).toBeNull();
    expect(a.summary).toContain("null MX (RFC 7505)");
    expect(a.summary).not.toContain("1 mail exchanger");
  });

  it("an empty host is refused with instructions", async () => {
    const a = await answerPortAudit({});
    expect(a.verdict).toBe("host_unresolvable");
    expect(a.reason).toContain("supply ?host=");
  });

  it("the SRV daemon list is bounded and published-only", () => {
    expect(SRV_DAEMON_NAMES.length).toBeLessThanOrEqual(10);
    expect(SRV_DAEMON_NAMES.every((n) => n.startsWith("_"))).toBe(true);
  });
});
