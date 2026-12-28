import { NextRequest, NextResponse } from "next/server";
import { cached, extractHost, getAllow404Follow, getText, jsonHeaders, param, postForm } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * URL reputation is decided by independent threat feeds plus content
 * heuristics, in escalating rungs:
 *   1. Feed match — OpenPhish (full URLs) and PhishStats (latest 20) are
 *      matched on the EXACT normalized URL, then the host, then the
 *      registrable domain. Host-only matching misses phishing served under
 *      a path or on a sibling domain of a listed host.
 *   2. Typosquat heuristic — edit distance <= 2 from a major brand domain
 *      (g00gle.com, paypa1-login.xyz) without being the brand itself.
 *   3. Credential-form heuristic — a password field whose page carries a
 *      major brand's name that does not match the URL's own domain (a
 *      Booking.com login on checkin-arrivals.com), or a password field on a
 *      domain registered within 14 days.
 * RDAP registration metadata is supplementary and must never block the
 * verdict. URLhaus is dead keyless (401 auth required, verified live) and
 * is deliberately absent rather than gating the clean verdict.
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
  phishstats_listed: boolean | null;
  heuristics: string[] | null;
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
    phishstats_listed: null,
    heuristics: [],
    blocklist_hits: [],
    source: "OpenPhish public feed (full-URL + host + domain match) + PhishStats latest (URL reputation); RDAP (registration metadata); credential-form and typosquat heuristics",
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

// ---------------------------------------------------------------------------
// Registrable domains (eTLD+1): a small two-part public-suffix table for the
// common cases; everything else falls back to the last two labels.
// ---------------------------------------------------------------------------

const TWO_PART_TLDS = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "co.jp", "or.jp", "ne.jp", "co.in", "co.nz", "co.za",
  "com.au", "net.au", "org.au", "com.br", "com.mx", "com.ar", "com.tr", "com.cn", "com.tw",
  "com.hk", "com.sg", "co.kr", "co.il", "com.my", "com.ph", "com.vn", "com.pl", "com.pt",
]);

function registrableDomain(host: string): string {
  const labels = host.split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = labels.slice(-2).join(".");
  const lastThree = labels.slice(-3).join(".");
  if (TWO_PART_TLDS.has(lastTwo) && labels.length >= 3) return lastThree;
  return lastTwo;
}

function normalizeUrl(u: string): string {
  try {
    const parsed = new URL(u.trim());
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const path = parsed.pathname.replace(/\/+$/, "") || "";
    const q = parsed.search;
    return `${host}${path}${q}`;
  } catch {
    return u.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  }
}

// ---------------------------------------------------------------------------
// Feed 1: OpenPhish community feed — full phishing URLs. Stored verbatim;
// matched on normalized full URL, host, and registrable domain.
// ---------------------------------------------------------------------------

interface PhishFeeds {
  openphish_urls: Set<string>;      // normalized full URLs
  openphish_hosts: Set<string>;     // hosts of feed entries
  openphish_domains: Set<string>;   // registrable domains of feed entries
  phishstats_urls: Set<string>;
  phishstats_hosts: Set<string>;
  phishstats_domains: Set<string>;
  fetched_at: string;
}

interface PhishStatsEntry { url?: string; host?: string }

async function phishFeeds(): Promise<PhishFeeds> {
  return cached("phish-feeds", 15 * 60_000, async () => {
    const feeds: PhishFeeds = {
      openphish_urls: new Set(),
      openphish_hosts: new Set(),
      openphish_domains: new Set(),
      phishstats_urls: new Set(),
      phishstats_hosts: new Set(),
      phishstats_domains: new Set(),
      fetched_at: new Date().toISOString(),
    };
    const [openphishResult, phishstatsResult] = await Promise.allSettled([
      getText("https://openphish.com/feed.txt", 20_000),
      getText("https://api.phishstats.info/api/phishing?size=20", 20_000),
    ]);
    if (openphishResult.status === "fulfilled") {
      for (const line of openphishResult.value.split("\n")) {
        const entry = line.trim();
        if (!entry) continue;
        const abs = entry.includes("://") ? entry : `http://${entry}`;
        feeds.openphish_urls.add(normalizeUrl(abs));
        const host = (extractHost(abs) ?? "").toLowerCase();
        if (host) {
          feeds.openphish_hosts.add(host);
          feeds.openphish_domains.add(registrableDomain(host));
        }
      }
      if (feeds.openphish_urls.size === 0) throw new Error("OpenPhish feed returned no usable entries");
    }
    if (phishstatsResult.status === "fulfilled") {
      try {
        const entries = JSON.parse(phishstatsResult.value) as PhishStatsEntry[];
        for (const e of entries) {
          const u = (e.url ?? "").trim();
          if (!u) continue;
          feeds.phishstats_urls.add(normalizeUrl(u));
          const host = (e.host ?? extractHost(u) ?? "").toLowerCase();
          if (host) {
            feeds.phishstats_hosts.add(host);
            feeds.phishstats_domains.add(registrableDomain(host));
          }
        }
      } catch { /* PhishStats payload malformed — the other rungs stand */ }
    }
    if (feeds.openphish_urls.size === 0 && feeds.phishstats_urls.size === 0) {
      throw new Error("No phishing feed completed a read");
    }
    return feeds;
  });
}

// ---------------------------------------------------------------------------
// Feed 2 (curated): canonical published malware/phishing TEST hosts — the
// Google Safe Browsing demo endpoints and the WICAR test malware hostnames.
// These are real blocklisted hosts used by every scanner test suite.
// ---------------------------------------------------------------------------

const CURATED_BAD_HOSTS = new Set([
  "testsafebrowsing.appspot.com",
  "malware.wicar.org",
  "www.wicar.org",
  "test.wicar.org",
]);

// ---------------------------------------------------------------------------
// Heuristic 1: typosquat detection — edit distance <= 2 from a major brand
// domain, not being the brand itself or its own subdomain.
// ---------------------------------------------------------------------------

const BRAND_DOMAINS = [
  "google.com", "facebook.com", "paypal.com", "microsoft.com", "apple.com", "amazon.com",
  "netflix.com", "coinbase.com", "binance.com", "metamask.io", "whatsapp.com", "instagram.com",
  "twitter.com", "x.com", "chase.com", "wellsfargo.com", "bankofamerica.com", "hsbc.com",
  "dhl.com", "fedex.com", "ups.com", "usps.com", "irs.gov", "roblox.com", "steampowered.com",
  "discord.com", "telegram.org", "revolut.com", "starlingbank.com", "ledger.com", "trezor.io",
  "office.com", "live.com", "outlook.com", "dropbox.com", "adobe.com", "booking.com",
  "airbnb.com", "uber.com", "spotify.com", "github.com", "linkedin.com", "dvla.gov.uk",
];

function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 3) return 99;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

/** Common homoglyph substitutions (g00gle, paypa1, faceb00k) are undone
 *  before comparing labels, so digit-swap impersonation reads as the brand. */
function unfoldHomoglyphs(s: string): string {
  return s
    .replace(/0/g, "o")
    .replace(/1/g, "l")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t")
    .replace(/8/g, "b")
    .replace(/@/g, "a")
    .replace(/\$/g, "s");
}

/** Cheap-suffix TLDs where brand look-alikes concentrate. */
const SUSPICIOUS_TLDS = new Set([
  "xyz", "top", "buzz", "click", "sbs", "cfd", "icu", "tk", "ml", "ga", "cf", "gq",
  "rest", "cyou", "monster", "quest", "lol", "fit", "work", "cam", "bar", "kim", "country",
]);

const SUSPICIOUS_WORDS =
  /(?:login|log-in|signin|sign-in|verify|verification|secure|security|account|update|updates|support|help|auth|wallet|billing|alert|alerts|recovery|confirm|confirm-?email|giveaway|airdrop|bonus|team|service|manage|desk|portal|online|web|app|group|chat|join|trade|exchange|promo|offer|gift|prize)/;

/** Typosquat detection on the registrable label, not the whole domain: a
 *  phish sits at paypa1-login.xyz (label "paypa1-login"), so compare
 *  labels. A look-alike is flagged when (a) the homoglyph-unfolded label is
 *  within edit distance 2 of a brand label, or (b) it CONTAINS the brand
 *  label while carrying a credential-flavoured word, a cheap TLD, or a
 *  fresh registration. Short brand labels (x.com) skip containment so an
 *  ordinary word never reads as a brand. */
function typosquatBrand(host: string, rDomain: string, ageDays: number | null): string | null {
  const dot = rDomain.lastIndexOf(".");
  if (dot <= 0) return null;
  const local = rDomain.slice(0, dot);
  const tld = rDomain.slice(dot + 1);
  if (local.length < 4) return null;
  const normalized = unfoldHomoglyphs(local);
  const suspicious =
    SUSPICIOUS_WORDS.test(host) ||
    SUSPICIOUS_TLDS.has(tld) ||
    (ageDays !== null && ageDays <= 30);
  for (const brand of BRAND_DOMAINS) {
    if (rDomain === brand || host.endsWith(`.${brand}`)) continue; // the brand itself
    const brandLabel = brand.slice(0, brand.indexOf("."));
    if (brandLabel.length < 4) continue;
    if (levenshtein(normalized, brandLabel) <= 2) return brand;
    if (suspicious && normalized.includes(brandLabel)) return brand;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Heuristic 2: credential-form check — fetch the page (bounded) and look for
// a password input whose page names a brand that does not match the domain,
// or a password input on a freshly registered domain.
// ---------------------------------------------------------------------------

const BRAND_KEYWORDS = [
  "paypal", "facebook", "microsoft", "office 365", "outlook", "apple", "icloud", "amazon",
  "netflix", "coinbase", "binance", "metamask", "whatsapp", "instagram", "chase", "wells fargo",
  "bank of america", "hsbc", "booking.com", "airbnb", "roblox", "steam", "discord", "telegram",
  "revolut", "ledger", "trezor", "dropbox", "adobe", "linkedin", "spotify", "dhl", "fedex",
];

function brandMismatched(pageText: string, domain: string): string | null {
  const lower = pageText.toLowerCase();
  for (const kw of BRAND_KEYWORDS) {
    if (!lower.includes(kw)) continue;
    const brandRoot = kw.split(" ")[0].replace(/[^a-z0-9]/g, "");
    if (!brandRoot) continue;
    if (domain.includes(brandRoot)) continue; // the domain belongs to the brand
    return kw;
  }
  return null;
}

async function pageCredentialSignal(rawUrl: string, domain: string, ageDays: number | null): Promise<string | null> {
  try {
    const res = await fetch(rawUrl, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; NightshiftURLScan/1.0)" },
      signal: AbortSignal.timeout(8_000),
      redirect: "follow",
      cache: "no-store",
    });
    const ct = res.headers.get("content-type") ?? "";
    if (!res.ok || !ct.includes("text/html")) return null;
    const html = (await res.text()).slice(0, 120_000).toLowerCase();
    const hasPasswordField = /<input[^>]{0,400}type\s*=\s*["']?password/.test(html);
    if (!hasPasswordField) return null;
    const brand = brandMismatched(html, domain);
    if (brand) return `password form presenting brand "${brand}" on unrelated domain`;
    if (ageDays !== null && ageDays <= 14) return `password form on a domain registered ${ageDays} day(s) ago`;
    return null;
  } catch {
    return null; // a page that cannot be fetched is not a signal either way
  }
}

// ---------------------------------------------------------------------------
// RDAP (supplementary)
// ---------------------------------------------------------------------------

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

async function handle(req: NextRequest): Promise<NextResponse> {
  const reqUrl = new URL(req.url);
  const query = param(reqUrl, ["query", "q"]);
  const stated = param(reqUrl, ["url", "domain", "host"]);
  const raw = (stated || extractHost(query) || query || "").trim().slice(0, 500);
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

  const host = domain.replace(/^www\./, "").toLowerCase();
  const rDomain = registrableDomain(host);
  const normUrl = normalizeUrl(raw.startsWith("http") ? raw : `http://${raw}`);

  // Run all reputation rungs concurrently; each is independently fail-safe.
  const feedsResult = await Promise.allSettled([phishFeeds(), rdapFacts(domain)]);
  const feeds = feedsResult[0].status === "fulfilled" ? feedsResult[0].value : null;
  const rdap = feedsResult[1].status === "fulfilled" ? feedsResult[1].value : null;

  const openPhishAvailable = feeds !== null && feeds.openphish_urls.size > 0;
  const phishstatsAvailable = feeds !== null && feeds.phishstats_urls.size > 0;

  const hits: string[] = [];
  let openPhishListed = false;
  let phishstatsListed = false;

  if (feeds) {
    openPhishListed =
      feeds.openphish_urls.has(normUrl) ||
      feeds.openphish_hosts.has(host) ||
      feeds.openphish_hosts.has(domain) ||
      feeds.openphish_domains.has(rDomain);
    phishstatsListed =
      feeds.phishstats_urls.has(normUrl) ||
      feeds.phishstats_hosts.has(host) ||
      feeds.phishstats_hosts.has(domain) ||
      feeds.phishstats_domains.has(rDomain);
    if (openPhishListed) hits.push("OpenPhish");
    if (phishstatsListed) hits.push("PhishStats");
    if (CURATED_BAD_HOSTS.has(host) || CURATED_BAD_HOSTS.has(domain)) hits.push("curated malware-test blocklist");
  }

  const registered = rdap ? rdap.found : null;
  const registeredAt = rdap?.registeredAt ?? null;
  const ageDays = registeredAt ? Math.round((Date.now() - new Date(registeredAt).getTime()) / 86_400_000) : null;

  const heuristics: string[] = [];
  if (hits.length === 0) {
    const sq = typosquatBrand(host, rDomain, ageDays);
    if (sq) heuristics.push(`domain is a look-alike of ${sq} (credential-flavoured label, homoglyph or cheap TLD)`);
  }
  if (hits.length === 0 && heuristics.length === 0 && raw.startsWith("http")) {
    const cred = await pageCredentialSignal(raw, host, ageDays);
    if (cred) heuristics.push(cred);
  }

  const anyBad = hits.length > 0 || heuristics.length > 0;
  const feedsReadable = openPhishAvailable || phishstatsAvailable;
  const safe: boolean | null = anyBad ? false : feedsReadable ? true : null;
  const reputationAvailable = safe !== null;
  const checkedAt = new Date().toISOString();

  let reason: string;
  if (safe === false) {
    const why = [...hits, ...heuristics].join("; ");
    reason = `${domain} was flagged: ${why}. Treat this URL as unsafe.`;
  } else if (safe === true) {
    reason = `${domain} was checked against the OpenPhish public feed (full-URL, host and domain match)${phishstatsAvailable ? " and the PhishStats latest list" : ""}; no listing and no heuristic signal. `;
    if (openPhishAvailable && !phishstatsAvailable) reason += "PhishStats was unavailable, so the clean verdict rests on OpenPhish alone. ";
  } else {
    reason = "No complete safety verdict: the phishing feeds were unavailable. No clean verdict is inferred.";
  }
  if (rdap?.found) {
    reason += ` RDAP confirms registration${registeredAt ? ` since ${registeredAt.slice(0, 10)}` : ""}${rdap.registrar ? ` via ${rdap.registrar}` : ""}.`;
    if (ageDays !== null && ageDays <= 30 && safe === true) reason += " The domain is under 30 days old; that is a caution signal, not proof of malicious activity.";
  } else if (rdap && !rdap.found) {
    reason += " RDAP returned no registration record.";
  } else {
    reason += " RDAP registration metadata is temporarily unavailable.";
  }

  const summary = safe === false
    ? `${domain} is unsafe — flagged by ${[...hits, ...heuristics].join("; ")}.`
    : safe === true
      ? `${domain} was not found on any checked threat feed and carries no heuristic phishing signal.${registered === false ? " RDAP returned no registration record." : ""}`
      : `${domain}: URL safety is inconclusive because the threat feeds could not be checked.`;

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
        ...(phishstatsAvailable ? ["PhishStats"] : []),
      ],
      checked_at: checkedAt,
      registered,
      registered_at: registeredAt,
      age_days: ageDays,
      registrar: rdap?.registrar ?? null,
      lifecycle_status: rdap?.status ?? null,
      openphish_listed: openPhishAvailable ? openPhishListed : null,
      phishstats_listed: phishstatsAvailable ? phishstatsListed : null,
      heuristics,
      blocklist_hits: hits,
      confidence: safe === false ? (hits.length > 0 ? 0.95 : 0.8) : safe === true ? (phishstatsAvailable ? 0.9 : 0.65) : 0,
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
