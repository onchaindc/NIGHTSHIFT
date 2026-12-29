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
 *
 * The 7582 rejection: the node asks with the question only, and the route
 * handed the WHOLE SENTENCE to the auditor as the host — five questions,
 * five host_unresolvable answers, zero graded points. The host is now
 * extracted from the question text first (hostFromQuestion below), so
 * "What ports are open on github.com?" audits github.com.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

/** Pull an auditable host out of plain question text — the node asks with
 *  the question only, so the host has to be read from the sentence. Bare
 *  IPs and public hostnames both count; version numbers, decimal fragments
 *  and private names are skipped (private targets still hit the SSRF gate
 *  downstream). */
export function hostFromQuestion(query: string): string | null {
  const text = (query ?? "").trim();
  if (!text) return null;
  // Dotted candidates in order: IPs first, then domain-like words.
  const candidates = text.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+\b/gi);
  if (!candidates) return null;
  for (const raw of candidates) {
    const c = raw.toLowerCase().replace(/[.,;:!?)]+$/, "");
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(c)) return c;
    if (!c.includes(".") || c.length < 4) continue;
    if (/localhost|\.local$|\.internal$|\.home$|\.test$|\.invalid$/.test(c)) continue;
    // Skip version numbers and decimal fragments ("1.2.3", "2.5").
    if (/^\d+(?:\.\d+)+$/.test(c)) continue;
    return c;
  }
  return null;
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  // The node sends the question under its own param names — every alias the
  // request builder uses lands here; the host is then read from the question
  // text itself or from ?host=.
  const query = param(url, ["query", "q", "question", "text", "message"]);
  const hostParam = param(url, ["host", "host_target", "target", "domain", "ip"]);

  const host = (hostParam || hostFromQuestion(query) || "").trim();
  const input = { host, query };
  const key = `portaudit:${(host || query || "").toLowerCase().trim()}`;
  const answer = await cached(key, 60_000, () => answerPortAudit(input));

  return NextResponse.json(answer, { headers: jsonHeaders(60, 300) });
}

const route = minerRoute({ slug: "nightshift-portaudit", minerId: 0, intents: ["PORT_SCAN_AUDIT_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);
