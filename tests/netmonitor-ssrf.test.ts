/**
 * Netmonitor (SERVER_UPTIME_MONITOR) — hermetic SSRF + response-shape pins.
 *
 * Ace/Cascade needs website-check sources that return http_status, tls_ok,
 * latency_ms, source, retrieved_at. This suite pins:
 *   1. full URL in `url=` is accepted (regression: empty query masked stated)
 *   2. response carries the Ace field set when a public target is probed
 *   3. non-public DNS (metadata / loopback / RFC1918) is refused without egress
 *   4. HTTPS-only: safeHttpGet is invoked with httpsOnly: true (Doctor parity)
 *
 * Network is fully stubbed — no real DNS, TLS, or HTTP.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const safeHttpGetMock = vi.fn();
const isNotPublicIpMock = vi.fn((ip: string) => {
  if (ip.startsWith("127.") || ip.startsWith("10.") || ip.startsWith("192.168.") || ip === "169.254.169.254") return true;
  if (ip === "::1") return true;
  return false;
});

vi.mock("@/lib/watch/ssrf", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/watch/ssrf")>();
  return {
    ...actual,
    safeHttpGet: (...args: Parameters<typeof actual.safeHttpGet>) => safeHttpGetMock(...args),
    isNotPublicIp: (ip: string) => isNotPublicIpMock(ip),
  };
});

const resolve4Mock = vi.fn();
vi.mock("node:dns", () => ({
  default: {
    resolve4: (host: string, cb: (err: Error | null, addrs?: string[]) => void) => resolve4Mock(host, cb),
  },
  resolve4: (host: string, cb: (err: Error | null, addrs?: string[]) => void) => resolve4Mock(host, cb),
}));

vi.mock("node:tls", () => {
  return {
    default: {
      connect: (opts: { host: string; servername?: string }, onConnect?: () => void) => {
        const socket = {
          getPeerCertificate: () => ({
            valid_to: new Date(Date.now() + 70 * 86_400_000).toUTCString(),
            subject: { CN: opts.servername ?? opts.host },
            issuer: { O: "Test CA" },
          }),
          authorizationError: null as string | null,
          destroy: () => undefined,
          setTimeout: () => undefined,
          on: () => socket,
        };
        queueMicrotask(() => onConnect?.());
        return socket;
      },
    },
  };
});

vi.mock("@/lib/miner-activity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/miner-activity")>();
  return {
    ...actual,
    minerRoute: (_meta: unknown, handle: (req: NextRequest) => Promise<Response>) => handle,
  };
});

import { GET } from "@/app/api/miner/netmonitor/route";

function req(url: string): NextRequest {
  return new NextRequest(`http://localhost${url}`);
}

beforeEach(() => {
  safeHttpGetMock.mockReset();
  resolve4Mock.mockReset();
  isNotPublicIpMock.mockClear();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("netmonitor — host extraction", () => {
  it("accepts a full URL in url= (Ace website-check shape)", async () => {
    resolve4Mock.mockImplementation((_host: string, cb: (e: Error | null, a?: string[]) => void) => {
      cb(null, ["203.0.113.10"]);
    });
    safeHttpGetMock.mockResolvedValue({
      status: 200,
      body: "ok",
      headers: {},
    });

    const res = await GET(req("/api/miner/netmonitor?url=https://immi.homeaffairs.gov.au/"));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.verdict).not.toBe("host_not_identified");
    expect(body.host).toBe("immi.homeaffairs.gov.au");
    expect(body.http_status).toBe(200);
    expect(body.latency_ms).toEqual(expect.any(Number));
    expect(body.tls_ok).toBe(true);
    expect(body.cert_valid).toBe(true);
    expect(typeof body.source).toBe("string");
    expect(typeof body.retrieved_at).toBe("string");
    expect(safeHttpGetMock).toHaveBeenCalled();
    const opts = safeHttpGetMock.mock.calls[0]?.[1] as { httpsOnly?: boolean };
    expect(opts?.httpsOnly).toBe(true);
  });

  it("accepts host= bare hostname", async () => {
    resolve4Mock.mockImplementation((_host: string, cb: (e: Error | null, a?: string[]) => void) => {
      cb(null, ["203.0.113.10"]);
    });
    safeHttpGetMock.mockResolvedValue({ status: 200, body: "ok", headers: {} });

    const res = await GET(req("/api/miner/netmonitor?host=example.com"));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.host).toBe("example.com");
    expect(body.http_status).toBe(200);
    expect(body.tls_ok).toBe(true);
  });
});

describe("netmonitor — SSRF parity with Doctor", () => {
  it("refuses metadata / non-public resolution without calling safeHttpGet", async () => {
    resolve4Mock.mockImplementation((_host: string, cb: (e: Error | null, a?: string[]) => void) => {
      cb(null, ["169.254.169.254"]);
    });

    const res = await GET(req("/api/miner/netmonitor?host=metadata.example"));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.verdict).toBe("blocked_non_public");
    expect(body.http_status).toBeNull();
    expect(safeHttpGetMock).not.toHaveBeenCalled();
  });

  it("refuses loopback resolution", async () => {
    resolve4Mock.mockImplementation((_host: string, cb: (e: Error | null, a?: string[]) => void) => {
      cb(null, ["127.0.0.1"]);
    });

    const res = await GET(req("/api/miner/netmonitor?host=localhost.example"));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.verdict).toBe("blocked_non_public");
    expect(safeHttpGetMock).not.toHaveBeenCalled();
  });
});
