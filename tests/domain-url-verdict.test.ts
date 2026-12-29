import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { __resetMinerxCacheForTests, __setTransportForTests } from "@/lib/minerx";
import { GET } from "@/app/api/miner/domain/route";

type FeedState = {
  openPhish?: "ok" | "down";
  openPhishHosts?: string[];
  phishstats?: "ok" | "down";
  phishstatsUrls?: string[];
  rdap?: "ok" | "missing" | "down";
};

function installTransport(state: FeedState = {}) {
  __setTransportForTests((url: string) => {
    if (url.includes("openphish.com/feed.txt")) {
      if (state.openPhish === "down") return { status: 503, text: "temporarily unavailable" };
      const hosts = state.openPhishHosts ?? ["known-threat.invalid"];
      return { status: 200, text: hosts.map((host) => `https://${host}/listed-path`).join("\n") };
    }
    if (url.includes("api.phishstats.info")) {
      if (state.phishstats === "down") return { status: 503, text: "temporarily unavailable" };
      const urls = state.phishstatsUrls ?? ["https://listed-elsewhere.invalid/entry"];
      return {
        status: 200,
        text: JSON.stringify(urls.map((u, i) => ({ id: i + 1, url: u, host: null }))),
      };
    }
    if (url.includes("rdap.org/domain/")) {
      if (state.rdap === "down") return { status: 503, text: "temporarily unavailable" };
      if (state.rdap === "missing") return { status: 404, text: "not found" };
      return {
        status: 200,
        text: JSON.stringify({
          events: [{ eventAction: "registration", eventDate: "2020-01-01T00:00:00Z" }],
          entities: [{ roles: ["registrar"], vcardArray: ["vcard", [["fn", {}, "text", "Example Registrar"]]] }],
          status: ["active"],
        }),
      };
    }
    return null;
  });
}

async function scan(url = "https://clean.example/path") {
  const response = await GET(new NextRequest(`http://localhost/api/miner/domain?url=${encodeURIComponent(url)}`));
  return (await response.json()) as {
    available: boolean;
    verified: boolean;
    safe: boolean | null;
    verdict: string;
    url_verdict: string;
    confidence: number;
    openphish_listed: boolean | null;
    urlhaus_urls: number | null;
    registered: boolean | null;
    reason: string;
  };
}

describe("domain URL reputation — URL_SCAN_VERDICT", () => {
  beforeEach(() => __resetMinerxCacheForTests());
  afterEach(() => {
    __setTransportForTests(null);
    __resetMinerxCacheForTests();
  });

  it("returns safe=true for a clean URL when both reputation feeds complete", async () => {
    // PhishStats completing is what lifts the clean-verdict confidence to 0.9;
    // with only OpenPhish readable the honest figure is 0.65.
    installTransport({ openPhish: "ok", phishstats: "ok", rdap: "ok" });
    const body = await scan();
    expect(body.safe).toBe(true);
    expect(body.verified).toBe(true);
    expect(body.available).toBe(true);
    expect(body.url_verdict).toBe("Safe");
    expect(body.confidence).toBe(0.9);
  });

  it("returns safe=false when OpenPhish confirms a malicious host", async () => {
    installTransport({ openPhish: "ok", openPhishHosts: ["bad.example"], phishstats: "ok", rdap: "ok" });
    const body = await scan("https://bad.example/login");
    expect(body.safe).toBe(false);
    expect(body.verified).toBe(true);
    expect(body.verdict).toBe("blocklisted");
  });

  it("returns safe=false when PhishStats confirms the URL", async () => {
    installTransport({ openPhish: "ok", phishstats: "ok", phishstatsUrls: ["https://clean.example/path"], rdap: "ok" });
    const body = await scan();
    expect(body.safe).toBe(false);
    expect(body.verdict).toBe("blocklisted");
  });

  it("does not let RDAP downtime suppress a complete reputation verdict", async () => {
    installTransport({ openPhish: "ok", phishstats: "ok", rdap: "down" });
    const body = await scan();
    expect(body.safe).toBe(true);
    expect(body.verified).toBe(true);
    expect(body.registered).toBe(null);
    expect(body.reason).toContain("RDAP registration metadata is temporarily unavailable");
  });

  it("does not turn a phishing-feed outage into a clean verdict", async () => {
    installTransport({ openPhish: "down", phishstats: "down", rdap: "ok" });
    const body = await scan();
    expect(body.safe).toBe(null);
    expect(body.verified).toBe(false);
  });

  it("answers with a readable partial-coverage clean verdict when PhishStats is unavailable", async () => {
    // With only OpenPhish readable the clean verdict is real but carries the
    // honest reduced-coverage figure (0.65) and says so in the receipt.
    installTransport({ openPhish: "ok", phishstats: "down", rdap: "ok" });
    const body = await scan();
    expect(body.safe).toBe(true);
    expect(body.verified).toBe(true);
    expect(body.available).toBe(true);
    expect(body.url_verdict).toBe("Safe");
    expect(body.confidence).toBe(0.65);
    expect(body.reason).toContain("OpenPhish alone");
  });

  it("keeps the verdict inconclusive when both threat feeds are unavailable", async () => {
    installTransport({ openPhish: "down", phishstats: "down", rdap: "ok" });
    const body = await scan();
    expect(body.safe).toBe(null);
    expect(body.available).toBe(false);
    expect(body.verdict).toBe("inconclusive");
  });

  it("does not let an absent RDAP registration record erase a clean feed verdict", async () => {
    installTransport({ openPhish: "ok", phishstats: "ok", rdap: "missing" });
    const body = await scan();
    expect(body.safe).toBe(true);
    expect(body.registered).toBe(false);
    expect(body.verdict).toBe("unregistered");
  });

  it("still returns a positive threat verdict when the other feed is unavailable", async () => {
    installTransport({ openPhish: "ok", openPhishHosts: ["bad.example"], phishstats: "down", rdap: "down" });
    const body = await scan("https://bad.example/login");
    expect(body.safe).toBe(false);
    expect(body.verified).toBe(true);
    expect(body.verdict).toBe("blocklisted");
  });
});
