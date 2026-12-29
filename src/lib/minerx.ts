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
import { NextRequest, NextResponse } from "next/server";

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
          if ((res.headers["content-encoding"] ?? "") === "gzip") {
            try {
              body = zlib.gunzipSync(body);
            } catch {
              // leave raw bytes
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

export async function getJson<T = unknown>(url: string, timeoutMs = 12_000, headers?: Record<string, string>): Promise<T> {
  const { status, text } = await coreRequest(url, { timeoutMs, headers: { Accept: "application/json", ...(headers ?? {}) } });
  if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
  return JSON.parse(text) as T;
}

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

export async function getText(url: string, timeoutMs = 12_000): Promise<string> {
  let current = url;
  for (let hops = 0; hops < 4; hops++) {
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

export async function rpc<T = unknown>(url: string, method: string, params: unknown[], timeoutMs = 10_000): Promise<T> {
  const { status, text } = await coreRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    timeoutMs,
  });
  if (status < 200 || status >= 300) {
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

const cache = new Map<string, { at: number; value: unknown }>();
export async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}

export function __resetMinerxCacheForTests(): void {
  cache.clear();
}

export function param(url: URL, names: string | string[]): string {
  const list = Array.isArray(names) ? names : [names];
  for (const n of list) {
    const v = url.searchParams.get(n);
    if (v && v.trim()) return v.trim();
  }
  return "";
}

/** Question-shaped keys a JSON body may carry — a POST ask from the network
 *  can arrive under any of these names, so every one is honoured. */
const BODY_QUESTION_KEYS = [
  "query", "q", "question", "text", "message", "prompt", "input", "content",
  "body", "data", "topic", "symbol", "code", "name", "host", "url", "domain",
  "page", "cve", "tx", "tx_hash", "hash", "area", "base", "from", "to",
  "rate", "region", "country", "indicator", "protocol", "chain", "pool",
  "company", "entity", "organisation", "organization", "ip", "address",
  "city", "state", "lat", "lon", "zip", "intent", "mode", "amount",
];

/** Flatten an arbitrary request body into URL search params so a GET-shaped
 *  miner handler can serve a POST ask unchanged. Accepts JSON objects (any
 *  shape — known keys are copied verbatim, the first readable string wins as
 *  `query` when no known key carries one), raw strings (the question itself),
 *  arrays (first string wins), and form-encoded bodies. Nothing here is ever
 *  executed; the values only become query parameters. */
export async function bodyToParams(req: NextRequest): Promise<URLSearchParams> {
  const out = new URLSearchParams();
  let payload: unknown = null;
  try {
    const raw = await req.text();
    if (!raw.trim()) return out;
    const ctype = req.headers.get("content-type") ?? "";
    if (ctype.includes("application/json") || raw.trimStart().startsWith("{") || raw.trimStart().startsWith("[")) {
      payload = JSON.parse(raw) as unknown;
    } else if (ctype.includes("application/x-www-form-urlencoded")) {
      for (const [k, v] of new URLSearchParams(raw)) out.set(k, v.slice(0, 2000));
      return out;
    } else {
      payload = raw;
    }
  } catch {
    return out;
  }
  const add = (k: string, v: unknown) => {
    if (v === null || v === undefined) return;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out.set(k, String(v).slice(0, 2000));
    }
  };
  if (typeof payload === "string") {
    out.set("query", payload.slice(0, 2000));
    return out;
  }
  if (Array.isArray(payload)) {
    const s = payload.find((x) => typeof x === "string" && x.trim());
    if (typeof s === "string") out.set("query", s.slice(0, 2000));
    return out;
  }
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    let fallbackQuery: string | null = null;
    for (const [k, v] of Object.entries(obj)) {
      add(k, v);
      if (typeof v === "string" && v.trim() && fallbackQuery === null && v.length <= 2000) fallbackQuery = v;
    }
    if (![...BODY_QUESTION_KEYS].some((k) => out.get(k)) && fallbackQuery) {
      out.set("query", fallbackQuery);
    }
    // One level of nesting: {meta:{symbol:"BHP"}} still reaches the handler.
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
          if (!out.get(sk)) add(sk, sv);
        }
      }
    }
  }
  return out;
}

/** Serve a miner route's GET handler from a POST ask: the body is flattened
 *  into query params and the GET path is reused byte-for-byte, so the
 *  envelope, activity recording and honesty semantics are identical. */
export function postToGet(getHandler: (req: NextRequest) => Promise<NextResponse>): (req: NextRequest) => Promise<NextResponse> {
  return async (req: NextRequest) => {
    const params = await bodyToParams(req);
    const url = new URL(req.url);
    for (const [k, v] of params) if (!url.searchParams.get(k)) url.searchParams.set(k, v);
    const getReq = new NextRequest(url, { method: "GET", headers: req.headers });
    return getHandler(getReq);
  };
}

/** A hostname token inside free text (news.ycombinator.com, example.co.uk…). */
const HOST_RE = /\b((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24})\b/i;

/** Drop trailing sentence punctuation (and a bare trailing dot) that sticks
 *  to a host when the question ends after the URL — Ace report:
 *  query "… https://immi.homeaffairs.gov.au." kept host "…gov.au." and
 *  scored a healthy site as down. Strip before DNS. */
function normalizeHostToken(host: string): string {
  return host
    .replace(/[.,;:!?)]+$/g, "")
    .replace(/:\d+$/, "")
    .replace(/\.+$/, "")
    .toLowerCase();
}

export function extractHost(text: string): string | null {
  const urlMatch = /https?:\/\/([^\s/"'>]+)/i.exec(text);
  if (urlMatch) {
    const host = normalizeHostToken(urlMatch[1]);
    if (HOST_RE.test(host)) return host;
  }
  const bare = HOST_RE.exec(text);
  return bare ? normalizeHostToken(bare[1]) : null;
}

export function extractIp(text: string): string | null {
  const v4 = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/.exec(text);
  if (v4 && v4[1].split(".").every((o) => Number(o) <= 255)) return v4[1];
  const v6 = /\b(?:[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){2,7})\b/i.exec(text);
  if (v6 && v6[0].includes(":")) return v6[0];
  return null;
}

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
  const caps = text.match(/\b([A-Z][a-z]+(?:\s[A-Z][a-z]+){0,3})\b/g);
  if (caps) {
    const skip = new Set(["What", "Is", "The", "Current", "Temperature", "Weather", "It", "Now", "Today"]);
    const place = caps.reverse().find((c) => !skip.has(c.split(" ")[0]));
    if (place) return place;
  }
  return null;
}

export function roundNum(n: number): number {
  return Math.abs(n) >= 1 ? Number(n.toFixed(6)) : Number(n.toPrecision(8));
}

export function jsonHeaders(maxAge = 60, swr = 300): Record<string, string> {
  return { "Cache-Control": `public, s-maxage=${maxAge}, stale-while-revalidate=${swr}` };
}
