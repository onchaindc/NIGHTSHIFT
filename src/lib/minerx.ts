/**
 * Shared helpers for the NIGHTSHIFT miner resolver routes.
 * House rules: keyless upstreams only, honest "not identified" verdicts
 * (never guess), a scored field mirrored under plausible aliases, a
 * natural-language `answer`, and no-answer-on-failed-reads.
 */

export const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

/**
 * Core HTTP on node:http(s) — deliberately NOT global fetch, which Next.js
 * instruments (dev caching/dedupe) in ways that break some upstream hosts.
 * Returns {status, text}; callers decide what is a failure.
 */
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";

/** Test transport override — installed by hermetic route tests (see
 *  tests/forecast-utc-window.test.ts). A match takes over the request and
 *  returns the canned {status,text}; null falls through to the real socket.
 *  Never set outside vitest. */
export let __transportForTests: ((url: string) => { status: number; text: string } | null) | null = null;
export function __setTransportForTests(fn: ((url: string) => { status: number; text: string } | null) | null): void {
  __transportForTests = fn;
}

function coreRequest(
  urlStr: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number },
): Promise<{ status: number; text: string; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((resolve, reject) => {
    if (__transportForTests) {
      const hit = __transportForTests(urlStr);
      if (hit) {
        resolve({ status: hit.status, text: hit.text, headers: {} });
        return;
      }
      // No match under test: fail fast instead of leaking to the network.
      reject(new Error(`no test transport match for ${urlStr}`));
      return;
    }
    let url: URL;
    try {
      url = new URL(urlStr);
    } catch {
      reject(new Error(`invalid URL: ${urlStr}`));
      return;
    }
    // The socket `timeout` option only fires on an idle OPEN connection — a
    // blackholed connect (SYN with no answer) never triggers it and the
    // request would hang for minutes. This wall-clock deadline is the real
    // budget: whatever the socket state, the read is dead at timeoutMs.
    const hardMs = opts.timeoutMs ?? 12_000;
    const deadline = setTimeout(() => {
      req.destroy(new Error(`upstream timed out after ${hardMs}ms`));
    }, hardMs);
    deadline.unref?.();
    const mod = url.protocol === "http:" ? http : https;
    const req = mod.request(
      url,
      {
        method: opts.method ?? "GET",
        headers: { "User-Agent": UA, "Accept-Encoding": "identity", ...(opts.headers ?? {}) },
        timeout: hardMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          clearTimeout(deadline);
          let body = Buffer.concat(chunks);
          // Some upstreams refuse identity encoding and REQUIRE gzip; when a
          // caller opted into gzip, transparently decompress so every reader
          // below keeps seeing plain text.
          if ((res.headers["content-encoding"] ?? "") === "gzip") {
            try {
              body = zlib.gunzipSync(body);
            } catch {
              // leave the raw bytes; the JSON/text parse will report honestly
            }
          }
          resolve({ status: res.statusCode ?? 0, text: body.toString("utf8"), headers: res.headers });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`upstream timed out after ${opts.timeoutMs ?? 12_000}ms`));
    });
    req.on("error", (err) => {
      clearTimeout(deadline);
      reject(err);
    });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

/** GET that hands the caller the status even on 404 (GreyNoise reports
 *  "unobserved IPs" as 404 + JSON body). */
export async function getAllow404<T = unknown>(url: string, timeoutMs = 12_000): Promise<{ status: number; body: T | null }> {
  const { status, text } = await coreRequest(url, { timeoutMs, headers: { Accept: "application/json" } });
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  return { status, body: parsed as T | null };
}

/** Keyless JSON GET with timeout; non-2xx throws with the upstream's status.
 *  Optional extra headers for upstreams that require a declared caller UA
 *  (SEC EDGAR's access policy) or an API key header. */
export async function getJson<T = unknown>(url: string, timeoutMs = 12_000, headers?: Record<string, string>): Promise<T> {
  const { status, text } = await coreRequest(url, { timeoutMs, headers: { Accept: "application/json", ...(headers ?? {}) } });
  if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
  return JSON.parse(text) as T;
}

/** GET that follows up to 4 redirects (RDAP's rdap.org bootstrap always 302s
 *  to the authoritative server) and hands the caller the final status even on
 *  404, with the parsed JSON body when one exists. */
export async function getAllow404Follow<T = unknown>(url: string, timeoutMs = 15_000): Promise<{ status: number; body: T | null }> {
  let current = url;
  for (let hops = 0; hops < 4; hops++) {
    const { status, text, headers } = await coreRequest(current, { timeoutMs, headers: { Accept: "application/json" } });
    if (status >= 300 && status < 400) {
      const loc = Array.isArray(headers.location) ? headers.location[0] : headers.location;
      if (!loc) return { status, body: null };
      current = new URL(loc, current).toString();
      continue;
    }
    if (status < 200 || status >= 300) return { status, body: null };
    try {
      return { status, body: JSON.parse(text) as T };
    } catch {
      return { status, body: null };
    }
  }
  return { status: 0, body: null };
}

/** Keyless GET returning raw text (XML, CSV, plain numbers); follows redirects. */
export async function getText(url: string, timeoutMs = 12_000): Promise<string> {
  let current = url;
  for (let hops = 0; hops < 4; hops++) {
    // A browser User-Agent is not cosmetic: empty-UA requests hang (never
    // resolve, never error) against several official hosts — FRED's
    // fredgraph CSV is the observed case — so every GET carries one.
    const { status, text, headers } = await coreRequest(current, { timeoutMs, headers: { Accept: "*/*", "User-Agent": UA } });
    if (status >= 300 && status < 400) {
      const loc = Array.isArray(headers.location) ? headers.location[0] : headers.location;
      if (!loc) throw new Error(`HTTP ${status} without Location`);
      current = new URL(loc, current).toString();
      continue;
    }
    if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
    return text;
  }
  throw new Error("too many redirects");
}

/** Keyless POST with form-encoded body (LanguageTool style). */
export async function postForm<T = unknown>(
  url: string,
  params: Record<string, string>,
  timeoutMs = 15_000,
): Promise<T> {
  const body = new URLSearchParams(params).toString();
  const { status, text } = await coreRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    timeoutMs,
  });
  if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
  return JSON.parse(text) as T;
}

/** Keyless JSON POST (OSV.dev, JSON APIs that reject form encoding). */
export async function postJson<T = unknown>(
  url: string,
  payload: unknown,
  timeoutMs = 15_000,
): Promise<T> {
  const { status, text } = await coreRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
    timeoutMs,
  });
  if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
  return JSON.parse(text) as T;
}

/** Keyless JSON-RPC POST (public node RPCs). */
export async function rpc<T = unknown>(url: string, method: string, params: unknown[], timeoutMs = 10_000): Promise<T> {
  const { status, text } = await coreRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    timeoutMs,
  });
  if (status < 200 || status >= 300) {
    // The body usually says WHY (publicnode's "Archive requests require a
    // personal token" on deep-history reads, rate-limit text, ...); carrying
    // it lets honest verdicts name the real cause instead of a bare status.
    let detail = "";
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string } };
      detail = parsed.error?.message ?? text.slice(0, 160);
    } catch {
      detail = text.slice(0, 160);
    }
    throw new Error(`HTTP ${status}${detail ? `: ${detail}` : ""}`);
  }
  const body = JSON.parse(text) as { result?: T; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message ?? "RPC error");
  return body.result as T;
}

/** Tiny module-scoped TTL cache — keeps heavy list endpoints (9 MB DefiLlama
 *  catalog) off the hot path and safe for upstream rate limits. */
const cache = new Map<string, { at: number; value: unknown }>();
export async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** Test hook: clears the TTL cache so a hermetic test can install a fresh
 *  canned upstream without a previous test's cached value leaking. Never set
 *  outside vitest. */
export function __resetMinerxCacheForTests(): void {
  cache.clear();
}

/** Read the first present search param among aliases. */
export function param(url: URL, names: string[]): string {
  for (const n of names) {
    const v = url.searchParams.get(n);
    if (v && v.trim()) return v.trim();
  }
  return "";
}

/** A hostname token inside free text (news.ycombinator.com, example.co.uk…). */
const HOST_RE = /\b((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24})\b/i;

export function extractHost(text: string): string | null {
  const urlMatch = /https?:\/\/([^\s/"'>]+)/i.exec(text);
  if (urlMatch) {
    const host = urlMatch[1].replace(/:\d+$/, "").toLowerCase();
    if (HOST_RE.test(host)) return host;
  }
  const bare = HOST_RE.exec(text);
  return bare ? bare[1].toLowerCase() : null;
}

export function extractIp(text: string): string | null {
  const v4 = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/.exec(text);
  if (v4 && v4[1].split(".").every((o) => Number(o) <= 255)) return v4[1];
  const v6 = /\b(?:[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){2,7})\b/i.exec(text);
  if (v6 && v6[0].includes(":")) return v6[0];
  return null;
}

/** Pull a place name out of a weather-style question:
 *  "… temperature in Tokyo?", "weather for New York", "is it raining in Paris?" */
export function extractPlace(text: string): string | null {
  const lower = text.toLowerCase();
  const patterns = [
    /(?:temperature|weather|temp|climate|it)\s+(?:in|at|for|of)\s+([a-z\s,.'-]+?)(?:\?|$|\b(?:right now|today|now|currently|this)\b)/i,
    /\b(?:in|at|for)\s+([a-z][a-z\s,.'-]{1,60}?)(?:\?|$)/i,
  ];
  for (const re of patterns) {
    const m = re.exec(lower);
    if (m) {
      const place = m[1].replace(/\b(temperature|weather|currently|today|right now|now)\b/g, "").replace(/[^a-z\s,.'-]/g, "").trim();
      if (place.length >= 2) return place;
    }
  }
  // Fall back to a capitalized proper-noun run in the original text.
  const caps = text.match(/\b([A-Z][a-z]+(?:\s[A-Z][a-z]+){0,3})\b/g);
  if (caps) {
    const skip = new Set(["What", "Is", "The", "Current", "Temperature", "Weather", "It", "Now", "Today"]);
    const place = caps.reverse().find((c) => !skip.has(c.split(" ")[0]));
    if (place) return place;
  }
  return null;
}

/** Round a numeric answer for the mirrors: keep <=6dp, never lose precision. */
export function roundNum(n: number): number {
  return Math.abs(n) >= 1 ? Number(n.toFixed(6)) : Number(n.toPrecision(8));
}

export function jsonHeaders(maxAge = 60, swr = 300): Record<string, string> {
  return { "Cache-Control": `public, s-maxage=${maxAge}, stale-while-revalidate=${swr}` };
}
