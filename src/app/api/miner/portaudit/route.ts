import { NextRequest, NextResponse } from "next/server";
import { cached, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";
import { answerPortAudit } from "@/lib/portaudit/miner";

/**
 * Track 1 miner endpoint — PORT_SCAN_AUDIT_GENERAL.
 *
 * Answers "what services/ports/banners does <host> expose?" with a PASSIVE
 * audit: the host's own public web endpoints (443 with TLS + certificate +
 * banner, 80 with redirect target) probed exactly like any web client,
 * DNS-published service evidence (MX / SRV / NS / TXT via the public DoH
 * resolver) and certificate-transparency disclosure (crt.sh). No port
 * beyond 80/443 is ever probed and the answer says so. Private and
 * non-resolving targets are refused as host_unresolvable; a host that
 * answers nothing is host_unreachable — a finding, not an error.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  // The node sends the question under its own param names — every alias the
  // request builder uses lands here; the host is then read from the question
  // text itself (the 7582 rejection fix) or from ?host=.
  const query = param(url, ["query", "q", "question", "text", "message"]);
  const hostParam = param(url, ["host", "host_target", "target", "domain", "ip"]);

  const input = { host: hostParam, query };
  const key = `portaudit:${(hostParam || query || "").toLowerCase().trim()}`;
  const answer = await cached(key, 60_000, () => answerPortAudit(input));

  return NextResponse.json(answer, { headers: jsonHeaders(60, 300) });
}

const route = minerRoute({ slug: "nightshift-portaudit", minerId: 0, intents: ["PORT_SCAN_AUDIT_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);
