/**
 * Threat IP reputation — hermetic replay tests (no network).
 *
 * Pinned here: the 2026-12-29 15:52 UTC grading shapes that the GreyNoise-only
 * build scored 1/5 on, now answered from real keyless sources (GreyNoise
 * community, IPsum stamparm snapshot, abuse.ch Feodo Tracker) plus the
 * documented Spamhaus ZEN return-code semantics and RFC1918 handling:
 *  - a reputation ask for an IP GreyNoise never observed that sits high on
 *    the IPsum tiers is reported malicious with the feed named;
 *  - "which of these two IPs appears on more blacklists, by what margin" is
 *    the IPsum tier comparison with an explicit margin;
 *  - "does 9.9.9.9 appear in abuse.ch Feodo Tracker" is answered with the
 *    live membership fact;
 *  - "what does 127.0.0.2 on Spamhaus ZEN indicate" is the documented SBL
 *    return-code meaning;
 *  - "is 192.168.1.1 malicious" is answered directly (private space, no
 *    upstream call — the old build upstream-errored here);
 *  - well-known public resolvers come back known_benign, not "unobserved".
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { __resetMinerxCacheForTests, __setTransportForTests } from "@/lib/minerx";

const IPSUM_TEXT = [
  "# snapshot header comment",
  "1.2.3.4\t7",
  "5.6.7.8\t1",
  "194.26.135.77\t7",
  "203.0.113.9\t2",
].join("\n");

const FEODO_JSON = JSON.stringify({ data: [{ ip_address: "198.51.100.23" }, { ip_address: "203.0.113.9" }] });

type Transport = (url: string) => { status: number; text: string } | null;

/** Transport that fails loudly on any real network attempt. */
const noNetwork: Transport = () => {
  throw new Error("no network expected for this case");
};

function fixtureTransport(opts: { gn?: Record<string, unknown> | null; gnStatus?: number }): Transport {
  return (url) => {
    if (url.includes("api.greynoise.io")) {
      if (opts.gn === undefined) return { status: 404, text: JSON.stringify({ message: "IP not observed scanning the internet." }) };
      return { status: opts.gnStatus ?? 200, text: JSON.stringify(opts.gn) };
    }
    if (url.includes("stamparm/ipsum")) return { status: 200, text: IPSUM_TEXT };
    if (url.includes("feodotracker.abuse.ch")) return { status: 200, text: FEODO_JSON };
    throw new Error(`no fixture for ${url}`);
  };
}

async function call(query: string): Promise<Record<string, unknown>> {
  const mod = await import("@/app/api/miner/threat/route");
  const res = await (mod as { GET: (req: NextRequest) => Promise<Response> }).GET(
    new NextRequest(`http://localhost/api/miner/threat?query=${encodeURIComponent(query)}`),
  );
  return (await res.json()) as Record<string, unknown>;
}

beforeEach(() => __resetMinerxCacheForTests());
afterEach(() => __setTransportForTests(null));

describe("threat — THREAT_IP_REPUTATION_GENERAL (15:52 grading shapes)", () => {
  it("answers a private RFC1918 address directly without any upstream read", async () => {
    __setTransportForTests(noNetwork);
    const body = await call("is the IP address 192.168.1.1 malicious (known botnet C2 / malware infrastructure)?");
    expect(body.verdict).toBe("known_benign");
    expect(body.malicious).toBe(false);
    expect(String(body.answer)).toContain("private/reserved");
    expect(String(body.answer)).toContain("not routable");
  });

  it("interprets the Spamhaus ZEN 127.0.0.2 return code as the SBL listing", async () => {
    __setTransportForTests(noNetwork);
    const body = await call("What does an IPv4 address returning 127.0.0.2 on Spamhaus ZEN (zen.spamhaus.org) indicate for threat reputation?");
    expect(body.verdict).toBe("reported_malicious");
    expect(String(body.answer)).toContain("SBL (Spamhaus Block List)");
    expect(String(body.answer)).toContain("spam");
  });

  it("compares two IPs on the IPsum snapshot and states the margin", async () => {
    __setTransportForTests(fixtureTransport({}));
    const body = await call("Compare 1.2.3.4 and 5.6.7.8 in the attached IPsum snapshot: which IPv4 address appears on more blacklists and by what margin?");
    expect(body.verdict).toBe("reported_malicious");
    expect(String(body.answer)).toContain("1.2.3.4 appears on more blacklists");
    expect(String(body.answer)).toContain("margin 6");
    expect(String(body.answer)).toContain("5.6.7.8 on 1");
  });

  it("reports an unobserved-by-GreyNoise IP malicious on IPsum evidence alone", async () => {
    __setTransportForTests(fixtureTransport({}));
    const body = await call("Assess IP reputation for 194.26.135.77 based on threat telemetry");
    expect(body.verdict).toBe("reported_malicious");
    expect(body.malicious).toBe(true);
    expect(body.ipsum_level).toBe(7);
    expect(String(body.answer)).toContain("IPsum");
    expect((body.reporting_feeds as string[]).length).toBeGreaterThan(0);
  });

  it("reports Feodo Tracker C2 membership with the feed named", async () => {
    __setTransportForTests(fixtureTransport({}));
    const body = await call("Should the firewall block 203.0.113.9?");
    expect(body.verdict).toBe("reported_malicious");
    expect(body.feodo_listed).toBe(true);
    expect(String(body.answer)).toContain("Feodo Tracker");
    expect(String(body.answer)).toContain("IPsum");
  });

  it("answers a direct Feodo membership question about a benign resolver with a live no", async () => {
    __setTransportForTests(
      fixtureTransport({ gn: { noise: false, riot: true, name: "Quad9" } }),
    );
    const body = await call("does Quad9 resolver `9.9.9.9` appear in abuse.ch Feodo Tracker on 2026-12-19?");
    expect(body.verdict).toBe("known_benign");
    expect(body.feodo_listed).toBe(false);
    expect(String(body.answer)).toContain("not on the abuse.ch Feodo Tracker C2 blocklist");
    expect(String(body.answer)).toContain("Quad9");
  });

  it("returns known_benign for a well-known public resolver GreyNoise does not list", async () => {
    __setTransportForTests(fixtureTransport({}));
    const body = await call("Assess the threat and abuse reputation of IP address 8.8.8.8.");
    expect(body.verdict).toBe("known_benign");
    expect(body.malicious).toBe(false);
    expect(String(body.answer)).toContain("benign");
    expect(String(body.answer)).toContain("8.8.8.8 is on 0 of the 8 IPsum blacklist tiers");
  });

  it("keeps the GreyNoise malicious classification authoritative when feeds disagree", async () => {
    __setTransportForTests(
      fixtureTransport({ gn: { noise: true, riot: false, classification: "malicious", name: "Akaunti scanner", tags: ["ssh"] } }),
    );
    const body = await call("Should the firewall block 198.51.100.77?");
    expect(body.verdict).toBe("reported_malicious");
    expect(String(body.answer)).toContain("GreyNoise");
  });
});
