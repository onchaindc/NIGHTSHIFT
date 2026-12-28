import { NextRequest, NextResponse } from "next/server";

/**
 * TEMPORARY egress diagnostic — identifies which outbound transports work
 * from this Vercel runtime: fetch vs https.request vs http.request vs raw
 * net.connect, by hostname vs pinned IP. Remove once portaudit's scan mode
 * is verified.
 */
export const runtime = "nodejs";
export const maxDuration = 30;

async function timeIt(label: string, fn: () => Promise<string>): Promise<Record<string, string>> {
  const t0 = Date.now();
  try {
    const r = await fn();
    return { [label]: `ok (${Date.now() - t0}ms): ${r}` };
  } catch (e) {
    return { [label]: `fail (${Date.now() - t0}ms): ${e instanceof Error ? e.message : String(e)}` };
  }
}

export async function GET(req: NextRequest) {
  const host = new URL(req.url).searchParams.get("host") ?? "scanme.nmap.org";
  const dns = (await import("node:dns")).promises;
  const net = (await import("node:net")).default;
  const https = (await import("node:https")).default;
  const http = (await import("node:http")).default;

  let ip4 = "";
  let ip6 = "";
  try {
    const recs = await dns.lookup(host, { all: true, verbatim: true });
    ip4 = recs.find((r) => r.family === 4)?.address ?? "";
    ip6 = recs.find((r) => r.family === 6)?.address ?? "";
  } catch (e) {
    return NextResponse.json({ error: `dns: ${e instanceof Error ? e.message : String(e)}` });
  }

  const results: Record<string, string> = { host, ip4, ip6 };

  Object.assign(
    results,
    await timeIt("fetch_https_hostname", async () => {
      const r = await fetch(`https://${host}/`, { signal: AbortSignal.timeout(6_000) });
      return `HTTP ${r.status}`;
    }),
  );
  Object.assign(
    results,
    await timeIt("fetch_http_hostname", async () => {
      const r = await fetch(`http://${host}/`, { signal: AbortSignal.timeout(6_000) });
      return `HTTP ${r.status}`;
    }),
  );
  Object.assign(
    results,
    await timeIt("https_request_hostname", () =>
      new Promise<string>((resolve, reject) => {
        const req = https.request({ host, port: 443, method: "HEAD", path: "/", timeout: 6_000, rejectUnauthorized: false }, (res) => {
          res.resume();
          resolve(`HTTP ${res.statusCode}`);
          res.destroy();
        });
        req.on("timeout", () => { req.destroy(); reject(new Error("timeout")); });
        req.on("error", reject);
        req.end();
      }),
    ),
  );
  Object.assign(
    results,
    await timeIt("http_request_hostname_80", () =>
      new Promise<string>((resolve, reject) => {
        const req = http.request({ host, port: 80, method: "HEAD", path: "/", timeout: 6_000 }, (res) => {
          res.resume();
          resolve(`HTTP ${res.statusCode}`);
          res.destroy();
        });
        req.on("timeout", () => { req.destroy(); reject(new Error("timeout")); });
        req.on("error", reject);
        req.end();
      }),
    ),
  );
  Object.assign(
    results,
    await timeIt("net_connect_ip4_80", () =>
      new Promise<string>((resolve, reject) => {
        if (!ip4) return reject(new Error("no ip4"));
        const s = net.createConnection({ host: ip4, port: 80 });
        s.setTimeout(6_000);
        s.on("connect", () => { s.destroy(); resolve("connected"); });
        s.on("timeout", () => { s.destroy(); reject(new Error("timeout")); });
        s.on("error", reject);
      }),
    ),
  );
  Object.assign(
    results,
    await timeIt("net_connect_ip4_22", () =>
      new Promise<string>((resolve, reject) => {
        if (!ip4) return reject(new Error("no ip4"));
        const s = net.createConnection({ host: ip4, port: 22 });
        s.setTimeout(6_000);
        s.on("connect", () => { s.destroy(); resolve("connected"); });
        s.on("timeout", () => { s.destroy(); reject(new Error("timeout")); });
        s.on("error", reject);
      }),
    ),
  );

  return NextResponse.json(results, { headers: { "Cache-Control": "no-store" } });
}
