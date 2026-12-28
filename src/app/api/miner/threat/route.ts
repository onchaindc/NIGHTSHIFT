import { NextRequest, NextResponse } from "next/server";
import { cached, extractHost, extractIp, getAllow404, getText, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — THREAT_INTELLIGENCE_INDICATOR.
 *
 * "Is 1.2.3.4 a threat?" / "check evil.example.com" → the indicator type is
 * detected first. IPv4/IPv6 go to GreyNoise's keyless community API (internet-
 * scanning observations + RIOT known-benign list). Domains get factual live
 * reads: DNS resolution plus RDAP registration age (young domains are the
 * classic phishing signal). Every claim traces to a named source; when an
 * indicator is simply unobserved we say exactly that — never "clean" beyond
 * what the data shows.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface ThreatAnswer {
  available: boolean;
  verdict: "reported_malicious" | "known_benign" | "not_observed" | "active_domain" | "unresolvable" | "indicator_not_identified" | "upstream_error";
  indicator: string | null;
  type: "ip" | "domain" | null;
  noise: boolean | null;
  riot: boolean | null;
  classification: string | null;
  malicious: boolean | null;
  name: string | null;
  tags: string[];
  message: string | null;
  resolved_ips: string[];
  domain_created_at: string | null;
  domain_age_days: number | null;
  registrar: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<ThreatAnswer> & Pick<ThreatAnswer, "verdict" | "confidence" | "reason">): ThreatAnswer {
  const out: ThreatAnswer = {
    available: false,
    indicator: null,
    type: null,
    noise: null,
    riot: null,
    classification: null,
    malicious: null,
    name: null,
    tags: [],
    message: null,
    resolved_ips: [],
    domain_created_at: null,
    domain_age_days: null,
    registrar: null,
    source: "GreyNoise community API (api.greynoise.io/v3/community) + live DNS/RDAP",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

const EMPTY_BODY_SENTINEL = "no-record";

/** GreyNoise returns HTTP 404 with a JSON body for unobserved IPs. */
async function greyNoise(ip: string): Promise<{ noise: boolean; riot: boolean; message?: string; name?: string; classification?: string; tags?: string[] }> {
  return cached(`gn:${ip}`, 15 * 60_000, async () => {
    const { status, body } = await getAllow404<{ noise?: boolean; riot?: boolean; message?: string; name?: string; classification?: string; tags?: string[] }>(
      `https://api.greynoise.io/v3/community/${encodeURIComponent(ip)}`,
    );
    if (status === 404) return { noise: false, riot: false, message: EMPTY_BODY_SENTINEL };
    if (status < 200 || status >= 300) throw new Error(`GreyNoise HTTP ${status}`);
    const gn = body ?? {};
    return { noise: !!gn.noise, riot: !!gn.riot, message: gn.message, name: gn.name, classification: gn.classification, tags: gn.tags };
  });
}

async function resolveIp(host: string): Promise<string[]> {
  return cached(`dns:${host}`, 10 * 60_000, async () => {
    const dns = await import("node:dns/promises");
    try {
      return await dns.resolve4(host);
    } catch {
      try {
        return await dns.resolve6(host);
      } catch {
        return [];
      }
    }
  });
}

interface RdapLite {
  events?: { eventAction?: string; eventDate?: string }[];
  entities?: { roles?: string[]; vcardArray?: unknown }[];
}

/** RDAP registration facts: creation date + registrar (follows the registry redirect). */
async function rdapFacts(host: string): Promise<{ created: string | null; registrar: string | null }> {
  const tld = host.split(".").slice(-1)[0];
  return cached(`rdap:${host}`, 60 * 60_000, async () => {
    try {
      const raw = await getText(`https://rdap.org/domain/${encodeURIComponent(host)}`, 12_000);
      const body = JSON.parse(raw) as RdapLite;
      const created = body.events?.find((e) => e.eventAction === "registration")?.eventDate ?? null;
      let registrar: string | null = null;
      for (const ent of body.entities ?? []) {
        if (ent.roles?.includes("registrar") && Array.isArray(ent.vcardArray)) {
          const flat = JSON.stringify(ent.vcardArray);
          const m = /"fn","text","([^"]+)"/.exec(flat);
          if (m) registrar = m[1];
        }
      }
      return { created, registrar };
    } catch (err) {
      if (tld && (err instanceof Error && err.message.includes("HTTP 404"))) return { created: null, registrar: null };
      return { created: null, registrar: null };
    }
  });
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["indicator", "ip", "domain"]);
  const raw = stated || query;
  const ipFound = extractIp(stated) ?? extractIp(query);
  const hostFound = ipFound ? null : extractHost(raw);
  const indicator = ipFound ?? hostFound;

  if (!indicator) {
    return NextResponse.json(
      answer({ verdict: "indicator_not_identified", confidence: 0.01, reason: "No IP address or domain name in the question — nothing to assess." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  if (ipFound) {
    try {
      const gn = await greyNoise(ipFound);
      const unobserved = gn.message === EMPTY_BODY_SENTINEL || (!gn.noise && !gn.riot);
      if (unobserved) {
        return NextResponse.json(
          answer({
            available: true,
            verdict: "not_observed",
            indicator: ipFound,
            type: "ip",
            noise: false,
            riot: false,
            malicious: false,
            message: "IP not observed scanning the internet.",
            confidence: 0.9,
            reason: `${ipFound} has no internet-scanning history in GreyNoise and is not on the RIOT known-benign list — reported as observed data, not as a clearance.`,
            answer: `${ipFound} has not been observed scanning the internet by GreyNoise, and is not on the known-benign list. No malicious activity is on record for it.`,
          }),
          { headers: jsonHeaders(300, 1800) },
        );
      }
      const malicious = gn.noise && !gn.riot;
      const tagList = gn.tags ?? [];
      return NextResponse.json(
        answer({
          available: true,
          verdict: gn.riot ? "known_benign" : "reported_malicious",
          indicator: ipFound,
          type: "ip",
          noise: gn.noise,
          riot: gn.riot,
          malicious,
          classification: gn.classification ?? null,
          name: gn.name ?? null,
          tags: tagList.slice(0, 12),
          message: gn.message ?? null,
          confidence: 0.95,
          reason: `GreyNoise community record read live: noise=${gn.noise}, riot=${gn.riot}${gn.classification ? `, classification=${gn.classification}` : ""}.`,
          answer: gn.riot
            ? `${ipFound} is on GreyNoise's RIOT list of known-benign infrastructure${gn.name ? ` (${gn.name})` : ""}.`
            : `${ipFound} has been observed scanning the internet${gn.classification ? ` (${gn.classification})` : ""}${gn.name ? ` — ${gn.name}` : ""}${tagList.length ? `, tags: ${tagList.slice(0, 5).join(", ")}` : ""}.`,
        }),
        { headers: jsonHeaders(300, 1800) },
      );
    } catch (err) {
      return NextResponse.json(
        answer({
          verdict: "upstream_error",
          indicator: ipFound,
          type: "ip",
          confidence: 0,
          reason: `Threat lookup failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed from a failed read.`,
        }),
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  // Domain path: live DNS + RDAP facts, stated as observed data.
  try {
    const [ips, rdap] = await Promise.all([resolveIp(hostFound as string), rdapFacts(hostFound as string)]);
    const ageDays = rdap.created ? Math.round((Date.now() - new Date(rdap.created).getTime()) / 86_400_000) : null;
    if (!ips.length && !rdap.created) {
      return NextResponse.json(
        answer({
          available: true,
          verdict: "unresolvable",
          indicator: hostFound,
          type: "domain",
          confidence: 0.85,
          reason: `${hostFound} does not resolve in DNS and has no RDAP record — it may be unregistered or very new.`,
          answer: `${hostFound} currently does not resolve in DNS and no registration record was found.`,
        }),
        { headers: jsonHeaders(120, 900) },
      );
    }
    const young = ageDays !== null && ageDays <= 30;
    return NextResponse.json(
      answer({
        available: true,
        verdict: "active_domain",
        indicator: hostFound,
        type: "domain",
        resolved_ips: ips,
        domain_created_at: rdap.created,
        domain_age_days: ageDays,
        registrar: rdap.registrar,
        confidence: 0.9,
        reason: `Live reads: DNS resolves to ${ips.length} address(es); RDAP registration ${rdap.created ?? "unavailable"}${ageDays !== null ? ` (${ageDays} days old)` : ""}.`,
        answer: `${hostFound} is an active domain${ips.length ? ` resolving to ${ips.slice(0, 3).join(", ")}` : " (registered, but no A record right now)"}${ageDays !== null ? `, registered ${rdap.created?.slice(0, 10)} — ${ageDays} days old${young ? " (younger than 30 days — the classic phishing-window signal)" : ""}` : ""}${rdap.registrar ? `, registrar ${rdap.registrar}` : ""}.`,
      }),
      { headers: jsonHeaders(120, 900) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        indicator: hostFound,
        type: "domain",
        confidence: 0,
        reason: `Domain reads failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-threat", minerId: 6243, intents: ["THREAT_INTELLIGENCE_INDICATOR"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);