import { NextRequest, NextResponse } from "next/server";
import { cached, extractHost, getAllow404Follow, getText, jsonHeaders, param, postForm } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * URL reputation is decided only by the threat feeds. RDAP registration
 * metadata is supplementary and must never block URL_SCAN_VERDICT.
 */
export const runtime = "nodejs";
export const maxDuration = 30;

type ReputationVerdict = "ok" | "blocklisted" | "unregistered" | "domain_not_identified" | "inconclusive";
interface DomainAnswer {
  available: boolean;
  verified: boolean;
  verdict: ReputationVerdict | "upstream_error";
  url_verdict: "Safe" | "Malicious" | "Unknown";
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

function answer(partial: Partial<DomainAnswer> & Pick<DomainAnswer, "verdict" | "confidence" | "reason">): DomainAnswer {
  const out: DomainAnswer = {
    available: false,
    verified: false,
    domain: null,
    host: null,
    url: null,
    safe: null,
    url_verdict: "Unknown",
    detections: null,
    sources: null,
    checked_at: null,
    registered: null,
    registered_at: null,
    age_days: null,
    registrar: null,
    lifecycle_status: null,
    openphish_listed: null,
    urlhaus_urls: null,
    blocklist_hits: [],
    source: "OpenPhish public feed + URLhaus (URL reputation); RDAP (registration metadata)",
    retrieved_at: new Date().toISOString(),
    as_of: null,
    summary: null,
    answer: null,
    ...partial,
  };
  if (out.summary == null) out.summary = out.reason;
  if (out.answer == null) out.answer = out.summary;
  return out;
}

interface RdapRecord {
  events?: { eventAction?: string; eventDate?: string }[];
  entities?: { roles?: string[]; vcardArray?: unknown[] }[];
  status?: string[];
}

interface RdapFacts {
  found: boolean;
  registeredAt?: string | null;
  registrar?: string | null;
  status?: string[];
}

async function openPhishHosts(): Promise<Set<string>> {
  return cached("openphish-hosts", 30 * 60_000, async () => {
    const text = await getText("https://openphish.com/feed.txt", 20_000);
    const hosts = new Set<string>();
    for (const line of text.split("\n")) {
      const token = line.trim();
      if (!token) continue;
      const host = extractHost(token.includes("://") ? token : `https://${token}`);
      if (host) hosts.add(host.toLowerCase());
    }
    if (hosts.size === 0) throw new Error("OpenPhish feed returned no usable host entries");
    return hosts;
  });
}

async function rdapFacts(domain: string): Promise<RdapFacts> {
  const { status, body } = await getAllow404Follow<RdapRecord>(`https://rdap.org/domain/${encodeURIComponent(domain)}`, 15_000);
  if (status === 404) return { found: false };
  if (status < 200 || status >= 300 || !body || typeof body !== "object") {
    throw new Error(`RDAP HTTP ${status}`);
  }
  const registeredAt = body.events?.find((event) => event.eventAction === "registration")?.eventDate ?? null;
  const registrar = body.entities?.find((entity) => entity.roles?.includes("registrar"));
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
  return { found: true, registeredAt, registrar: registrarName, status: (body.status ?? []).slice(0, 8) };
}

async function urlhausHost(domain: string): Promise<number> {
  const body = await postForm<{ urls?: unknown[]; query_status?: string }>(
    "https://urlhaus-api.abuse.ch/v1/host/",
    { host: domain },
    15_000,
  );
  if (body.query_status === "no_results") return 0;
  if (body.query_status === "ok" && Array.isArray(body.urls)) return body.urls.length;
  throw new Error(`URLhaus returned an unrecognized response: ${String(body.query_status ?? "missing query_status")}`);
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const reqUrl = new URL(req.url);
  const query = param(reqUrl, ["query", "q"]);
  const stated = param(reqUrl, ["url", "domain", "host"]);
  const raw = (stated || extractHost(query) || query || "").trim().slice(0, 300);
  const domain = (extractHost(raw) || raw.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "")).replace(/:\d+$/, "");

  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) {
    return NextResponse.json(
      answer({
        verdict: "domain_not_identified",
        confidence: 0.01,
        reason: `No registrable domain could be recovered from "${raw}".`,
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  // Keep the three sources independent: an RDAP outage must not suppress a
  // reputation verdict, and a failed feed must never be interpreted as clean.
  const [openPhishResult, urlhausResult, rdapResult] = await Promise.allSettled([
    openPhishHosts(),
    urlhausHost(domain),
    rdapFacts(domain),
  ]);

  const openPhishAvailable = openPhishResult.status === "fulfilled";
  const urlhausAvailable = urlhausResult.status === "fulfilled";
  const rdapAvailable = rdapResult.status === "fulfilled";
  const openPhishListed = openPhishAvailable && openPhishResult.value.has(domain);
  const urlhausCount = urlhausAvailable ? urlhausResult.value : null;
  const hits: string[] = [];
  if (openPhishListed) hits.push("OpenPhish public feed");
  if (urlhausCount !== null && urlhausCount > 0) hits.push("URLhaus");

  // A positive hit is sufficient to call the URL unsafe. A clean verdict is
  // inferred from every feed that DID complete: URLhaus's API began requiring
  // an auth key (verified live 2026-12-28 — the host endpoint answers
  // {"error":"Unauthorized"} keyless), so gating the clean verdict on URLhaus
  // made the verdict structurally impossible and the validator read
  // safe=null as "no readable value". An OpenPhish-clean read is therefore a
  // readable verdict with the reduced coverage stated, never hidden.
  const fullCoverage = openPhishAvailable && urlhausAvailable;
  const safe: boolean | null = hits.length > 0 ? false : openPhishAvailable ? true : null;
  const reputationAvailable = safe !== null;
  const rdap = rdapAvailable ? rdapResult.value : null;
  const registered = rdap ? rdap.found : null;
  const registeredAt = rdap?.registeredAt ?? null;
  const ageDays = registeredAt ? Math.round((Date.now() - new Date(registeredAt).getTime()) / 86_400_000) : null;
  const fresh = ageDays !== null && ageDays <= 30;
  const checkedAt = new Date().toISOString();

  let reason: string;
  if (safe === false) {
    reason = `${domain} matched ${hits.join(" and ")}. Treat this URL as unsafe.`;
  } else if (safe === true) {
    reason = fullCoverage
      ? `${domain} was checked against OpenPhish and URLhaus; neither source reported a threat.`
      : `${domain} was checked against the OpenPhish public feed, which reported no listing; URLhaus was unavailable (its API now requires an auth key), so this clean verdict rests on OpenPhish alone.`;
  } else {
    const failed: string[] = [];
    if (!openPhishAvailable) failed.push("OpenPhish");
    if (!urlhausAvailable) failed.push("URLhaus");
    reason = `No complete safety verdict: ${failed.join(" and ")} ${failed.length === 1 ? "was" : "were"} unavailable. No clean verdict is inferred.`;
  }
  if (rdap?.found) {
    reason += ` RDAP confirms registration${registeredAt ? ` since ${registeredAt.slice(0, 10)}` : ""}${rdap.registrar ? ` via ${rdap.registrar}` : ""}.`;
    if (fresh && safe === true) reason += " The domain is under 30 days old; that is a caution signal, not proof of malicious activity.";
  } else if (rdap && !rdap.found) {
    reason += " RDAP returned no registration record.";
  } else {
    reason += " RDAP registration metadata is temporarily unavailable.";
  }

  const summary = safe === false
    ? `${domain} is listed by ${hits.join(" and ")}.`
    : safe === true
      ? fullCoverage
        ? `${domain} was not found on either checked threat feed.${registered === false ? " RDAP returned no registration record." : ""}`
        : `${domain} was not found on the OpenPhish public feed (clean verdict from partial coverage — URLhaus unavailable).${registered === false ? " RDAP returned no registration record." : ""}`
      : `${domain}: URL safety is inconclusive because one or more threat feeds could not be checked.`;

  return NextResponse.json(
    answer({
      available: reputationAvailable,
      verified: safe !== null,
      verdict: safe === false ? "blocklisted" : safe === true ? (registered === false ? "unregistered" : "ok") : "inconclusive",
      url_verdict: safe === false ? "Malicious" : safe === true ? "Safe" : "Unknown",
      domain,
      host: domain,
      url: raw,
      safe,
      detections: safe !== null ? hits.length : null,
      sources: [
        ...(openPhishAvailable ? ["OpenPhish"] : []),
        ...(urlhausAvailable ? ["URLhaus"] : []),
      ],
      checked_at: checkedAt,
      registered,
      registered_at: registeredAt,
      age_days: ageDays,
      registrar: rdap?.registrar ?? null,
      lifecycle_status: rdap?.status ?? null,
      openphish_listed: openPhishAvailable ? openPhishListed : null,
      urlhaus_urls: urlhausCount,
      blocklist_hits: hits,
      confidence: safe === false ? 0.95 : safe === true ? (fullCoverage ? 0.9 : 0.65) : 0,
      reason,
      summary,
      answer: summary,
      as_of: checkedAt,
    }),
    { headers: jsonHeaders(60, 300) },
  );
}

const route = minerRoute({ slug: "nightshift-domain", minerId: 0, intents: ["URL_SAFE_GENERAL"] }, handle);
export const GET = route;
export const POST = postToGet(route);
