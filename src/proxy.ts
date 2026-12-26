import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// Open CORS for the public, keyless, READ-ONLY miner reads. Other builders'
// browser pages call these cross-origin with a plain GET fetch (Rita's Cascade
// app at adversarialeval.vercel.app reads /api/miner/fingerprint and
// /api/miner/cve from her page). Two hard limits, tightened from the earlier
// blanket /api/miner/* rule (next.config.ts, commit 73fb3b1):
//
// 1. GET (plus the OPTIONS preflight) only. No state-changing verb becomes
//    cross-origin-readable: a browser POST to any miner route runs without
//    CORS headers, so the answer is unreadable to the calling page. Server-to-
//    server callers (x402, ACP, cron) never need CORS and are unaffected.
// 2. The rescan registry is excluded entirely: POST /api/miner/rescan registers
//    a package@version watch with a webhook URL (a write, with caller-supplied
//    secrets in the payload and the answer), and /api/miner/rescan/tick is its
//    cron trigger. Neither is part of the public read surface.
//
// The headers live here and not in next.config.ts headers() because that
// config cannot exclude a subpath of a matched source.

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

const RESCAN = /^\/api\/miner\/rescan(\/|$)/;

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (RESCAN.test(pathname) || (req.method !== "GET" && req.method !== "OPTIONS")) {
    // No CORS headers: cross-origin BROWSER reads of these stay blocked, while
    // same-origin reads and server-to-server calls keep working as before.
    return NextResponse.next();
  }
  if (req.method === "OPTIONS") {
    return new NextResponse(null, { status: 204, headers: CORS });
  }
  const res = NextResponse.next();
  for (const [key, value] of Object.entries(CORS)) res.headers.set(key, value);
  return res;
}

export const config = {
  matcher: ["/api/miner/:path*", "/api/cascade/:path*"],
};
