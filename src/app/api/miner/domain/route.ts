import { NextRequest, NextResponse } from "next/server";
import { cached, extractHost, getAllow404Follow, getText, jsonHeaders, param, postForm } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — serves the canonical intent URL_SAFE_GENERAL.
 *
 * "Is this domain/URL listed as malicious?" — answered from keyless public
 * infrastructure only: RDAP (rdap.org) gives registration date, registrar
 * and lifecycle status; the OpenPhish public feed and URLhaus give live
 * phishing/malware blocklist facts. Canonical input param is url (a full URL
 * or bare host). Canonical output fields (detections, sources, safe, host,
 * url, checked_at, summary) sit alongside the fleet's own registration facts.
 * Impersonation is a judgment — this specialist returns the facts a judgment
 * needs (fresh registration, blocklist presence) and never labels a domain
 * malicious without a blocklist hit.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface RdapAnswer {
  available: boolean;
  verdict: "ok" | "blocklisted" | "unregistered" | "domain_not_identified" | "upstream_error";
  url_verdict: "Safe" | "Suspicious" | "Malicious" | "Unknown" | null;
  domain: string | null;
  host: string | null;
  url: string | null;
  safe: boolean | null;
  detections: number | null;
  sources: string[] | null;
  checked_at: string | null;
  registered: boolean | null;
  registered_at: string | null;
  age_days: number | null;
  registrar: string | null;
  lifecycle_status: string[] | null;
  openphish_listed: boolean | null;
  urlhaus_urls: number | null;
  blocklist_hits: string[] | null;
  source: string;
  retrieved_at: string;
  as_of: string | null;
  summary: string | null;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<RdapAnswer> & Pick<RdapAnswer, "verdict" | "confidence" | "reason">): RdapAnswer {
  const out: RdapAnswer = {
    available: false,
    domain: null,
    host: null,
    url: null,
    safe: null,
    url_verdict: null,
    detections: null,
    sources: null,
    checked_at: null,
    registered: null,
    registered_at: null,
    age_days: null,
    registrar: null,
    lifecycle_status: null,
    openphish_listed: false,
    urlhaus_urls: null,
    blocklist_hits: [],
    source: "RDAP (rdap.org) + OpenPhish public feed + URLhaus (keyless)",
    retrieved_at: new Date().toISOString(),
    as_of: null,
    summary: null,
    answer: null,
    ...partial,

  };
  if (out.summary == null && out.reason) out.summary = out.reason;
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

interface RdapRecord {
  events?: { eventAction?: string; eventDate?: string }[];
  entities?: { roles?: string[]; vcardArray?: unknown[] }[];
  status?: string[];
  handle?: string;
}

/** OpenPhish public feed, host-normalized into a Set. The feed is large; one
 *  read per 30 minutes, shared by every lookup on the instance. */
async function openPhishHosts(): Promise<Set<string>> {
  return cached("openphish-hosts", 30 * 60_000, async () => {
    const text = await getText("https://openphish.com/feed.txt", 20_000);
    const hosts = new Set<string>();
    for (const line of text.split("\n")) {
      const host = line.trim();
      if (!host) continue;
      const withProto = host.includes("://") ? host : `https://${host}`;
      const h = extractHost(withProto);
      if (h) hosts.add(h.toLowerCase());
    }
    return hosts;
  });
}

async function rdapFacts(domain: string) {
  const { status, body } = await getAllow404Follow<RdapRecord>(`https://rdap.org/domain/${encodeURIComponent(domain)}`, 15_000);
  if (status === 404) return { found: false as const };
  if (status < 200 || status >= 300 || !body || typeof body !== "object") throw new Error(`RDAP HTTP ${status}`);
  const registration = body.events?.find((e) => e.eventAction === "registration")?.eventDate ?? null;
  const registrar = body.entities?.find((e) => e.roles?.includes("registrar"));
  let registrarName: string | null = null;
  const vcard = registrar?.vcardArray?.[1];
  if (Array.isArray(vcard)) {
    for (const entry of vcard as unknown[]) {
      if (Array.isArray(entry) && entry[0] === "fn" && typeof entry[3] === "string") {
        registrarName = entry[3];
        break;
      }
    }
  }
  return {
    found: true as const,
    registeredAt: registration,
    registrar: registrarName,
    status: (body.status ?? []).slice(0, 8),
  };
}

async function urlhausHost(domain: string): Promise<number> {
  try {
    const body = await postForm<{ urls?: unknown[]; query_status?: string }>("https://urlhaus-api.abuse.ch/v1/host/", { host: domain }, 15_000);
    if (body.query_status === "no_results") return 0;
    return body.urls?.length ?? 0;
  } catch {
    return -1; // feed unavailable, never zero
  }
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const reqUrl = new URL(req.url);
  const query = param(reqUrl, ["query", "q"]);
  const stated = param(reqUrl, ["url", "domain", "host"]);
  const raw = (stated || extractHost(query) || query || "").trim().slice(0, 300);
  const lowered = raw.toLowerCase();
  const domain = lowered.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");

  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) {
    return NextResponse.json(
      answer({ verdict: "domain_not_identified", confidence: 0.01, reason: `No registrable domain could be recovered from "${raw}".` }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    const [rdap, phishHosts, haus] = await Promise.all([
      rdapFacts(domain) as Promise<{ found: boolean; registeredAt?: string | null; registrar?: string | null; status?: string[] }>,
      openPhishHosts().catch(() => new Set<string>()).then((s) => s.has(domain)),
      urlhausHost(domain),
    ]);

    if (!rdap.found) {
      return NextResponse.json(
        answer({
          verdict: "unregistered",
          domain,
          host: domain,
          url: raw,
          safe: null,
          url_verdict: phishHosts ? "Malicious" : "Unknown",
          detections: phishHosts ? 1 : 0,
          sources: phishHosts ? ["OpenPhish"] : [],
          checked_at: new Date().toISOString(),
          registered: false,
          openphish_listed: phishHosts,
          urlhaus_urls: haus === -1 ? null : haus,
          blocklist_hits: phishHosts ? ["OpenPhish"] : [],
          confidence: 0.85,
          reason: `"${domain}" is not registered in RDAP — it resolves to no registration record.`,
          answer: `"${domain}" has no registration record in RDAP — an unregistered name${phishHosts ? " that ALSO appears on the OpenPhish feed" : ", not a blocked one"}.`,
          as_of: new Date().toISOString(),
          summary: `"${domain}" is not registered in RDAP${phishHosts ? " and appears on the OpenPhish feed" : ""}.`,
        }),
        { headers: jsonHeaders(300, 3600) },
      );
    }

    const registeredAt = rdap.registeredAt ?? null;
    const ageDays = registeredAt ? Math.round((Date.now() - new Date(registeredAt).getTime()) / 86_400_000) : null;
    const hits: string[] = [];
    if (phishHosts) hits.push("OpenPhish public feed");
    if (haus > 0) hits.push("URLhaus");

    const verdict: RdapAnswer["verdict"] = hits.length > 0 ? "blocklisted" : "ok";
    const fresh = ageDays !== null && ageDays <= 30;
    const summaryText =
      (hits.length
        ? `${domain} appears on ${hits.join(" and ")} — listed as malicious; do not trust it.`
        : `${domain} is registered${registeredAt ? ` since ${registeredAt.slice(0, 10)}` : ""} and absent from both blocklists.`) +
      (fresh && !hits.length ? " Note: the domain is under 30 days old." : "");
    return NextResponse.json(
      answer({
        available: true,
        verdict,
        domain,
        host: domain,
        url: raw,
        safe: hits.length ? false : true,
        url_verdict: hits.length ? "Malicious" : "Safe",
        detections: hits.length,
        sources: hits,
        checked_at: new Date().toISOString(),
        registered: true,
        registered_at: registeredAt,
        age_days: ageDays,
        registrar: rdap.registrar ?? null,
        lifecycle_status: rdap.status ?? [],
        openphish_listed: phishHosts,
        urlhaus_urls: haus === -1 ? null : haus,
        blocklist_hits: hits,
        confidence: haus === -1 ? 0.85 : 0.95,
        reason:
          `RDAP: registered ${registeredAt ?? "date unavailable"}${rdap.registrar ? ` via ${rdap.registrar}` : ""}.` +
          (hits.length ? ` Blocklisted by ${hits.join(" and ")}.` : " No blocklist hit on OpenPhish or URLhaus.") +
          (fresh && !hits.length ? " Registration is under 30 days old — fresh domains are the standard phishing-infrastructure profile, though not proof of anything." : ""),
        as_of: new Date().toISOString(),
        summary: summaryText,
        answer: summaryText,
      }),
      { headers: jsonHeaders(120, 900) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        domain,
        confidence: 0,
        reason: `RDAP/blocklist read failed (${err instanceof Error ? err.message : String(err)}); no verdict is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
const route = minerRoute({ slug: "nightshift-domain", minerId: 0, intents: ["URL_SAFE_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);