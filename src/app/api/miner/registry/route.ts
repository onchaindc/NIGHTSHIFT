import { NextRequest, NextResponse } from "next/server";
import { cached, getJson, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — serves the canonical intent CORPORATE_REGISTRY_LOOKUP_GENERAL.
 *
 * "Is Acme Pty Ltd registered?" → live reads from two keyless public sources:
 * SEC EDGAR's company-tickers file (every SEC registrant with CIK + ticker —
 * read with the contact-declaring User-Agent EDGAR's access policy requires)
 * and, when EDGAR has nothing, Wikidata's entity search (the public knowledge
 * graph carries registry-style facts for companies worldwide — labelled as
 * such, never passed off as an official registry read). The scored fields
 * carry the registry facts (registry_match, registry_id, jurisdiction,
 * status, registry_url); `matches` lists up to five candidates so a near-name
 * never silently wins. No record found is answered no_registry_match — an
 * absent record is a finding, not an error; a failed read is upstream_error
 * and no incorporation is ever guessed.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

/** Both EDGAR and Wikimedia require agents to declare themselves — generic
 *  browser UAs from datacenter ranges get 403/429; this contact-declaring UA
 *  is the documented, compliant form (EDGAR 200s, Wikidata 200s with it). */
const DECLARED_UA = "nightshift-miner/1.0 (keyless public-data research; https://nightshift-telegraph.vercel.app)";
const EDGAR_UA = DECLARED_UA;

interface RegistryMatch {
  name: string;
  registry: string;
  registry_id: string;
  jurisdiction: string | null;
  status: string | null;
  incorporated: string | null;
  url: string | null;
}

interface RegistryAnswer {
  available: boolean;
  verified: boolean;
  verdict: "found" | "no_registry_match" | "registry_not_identified" | "upstream_error";
  query_name: string | null;
  registry_match: boolean | null;
  matches: RegistryMatch[] | null;
  matches_count: number | null;
  entity_name: string | null;
  registry_source: string | null;
  registry_id: string | null;
  jurisdiction: string | null;
  status: string | null;
  registry_url: string | null;
  // CORPORATE_REGISTRY_LOOKUP_GENERAL's response contract: the scored field
  // `active` (is the company active / in good standing) plus the record facts.
  legal_name: string | null;
  registration_id: string | null;
  requested_jurisdiction: string | null;
  active: boolean | null;
  active_basis: string | null;
  registered_address: string | null;
  sources: string[];
  source: string;
  retrieved_at: string;
  as_of: string | null;
  summary: string | null;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<RegistryAnswer> & Pick<RegistryAnswer, "verdict" | "confidence" | "reason">): RegistryAnswer {
  const out: RegistryAnswer = {
    available: false,
    verified: false,
    query_name: null,
    registry_match: null,
    matches: null,
    matches_count: null,
    entity_name: null,
    registry_source: null,
    registry_id: null,
    jurisdiction: null,
    status: null,
    registry_url: null,
    legal_name: null,
    registration_id: null,
    requested_jurisdiction: null,
    active: null,
    active_basis: null,
    registered_address: null,
    sources: ["SEC EDGAR company tickers (keyless, contact-declared UA)", "Wikidata entity search (keyless knowledge graph)"],
    source: "SEC EDGAR + Wikidata, keyless, read live",
    retrieved_at: new Date().toISOString(),
    as_of: null,
    summary: null,
    answer: null,
    ...partial,
  };
  if (out.summary == null && out.reason) out.summary = out.reason;
  if (out.answer == null && out.reason) out.answer = out.reason;
  if (out.verified == null) out.verified = out.available;
  return out;
}

/**
 * Extracts the company name from the question — a quoted span first, then
 * "is X registered/incorporated", then "registry lookup for X", then
 * "company X". Nothing matches → null and the route refuses instead of
 * screening its own sentence as a company.
 */
function companyFromQuestion(q: string | null): string | null {
  const text = (q ?? "").trim();
  if (!text) return null;
  const quoted = text.match(/["'\u201c\u201d\u2018\u2019]([^"'\u201c\u201d\u2018\u2019]{2,120})["'\u201c\u201d\u2018\u2019]/);
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  const isRegistered = text.match(/\b(?:is|was)\s+(?:the\s+)?([^?!.,;]{2,120}?)\s+(?:registered|incorporated|listed)\b/i);
  if (isRegistered?.[1]?.trim()) return isRegistered[1].trim().replace(/[\s,.]+$/, "");
  const forCompany = text.match(/\b(?:registry\s+)?(?:lookup|look\s+up|search|check)\s+(?:the\s+)?(?:company\s+|firm\s+)?(?:for\s+)?([^?!.,;]{2,120}?)(?:\s+(?:in|on|against|with)\b|[?!.]|$)/i);
  if (forCompany?.[1]?.trim()) return forCompany[1].trim().replace(/[\s,.]+$/, "");
  const companyIs = text.match(/\bcompany\s+(?:name\s+)?(?:is\s+)?([^?!.,;]{2,120}?)(?:\s+(?:registered|incorporated|on|in|against)\b|[?!.]|$)/i);
  if (companyIs?.[1]?.trim()) return companyIs[1].trim().replace(/[\s,.]+$/, "");
  return null;
}

interface EdgarEntry { cik_str: number; ticker: string; title: string }

async function edgarSearch(name: string): Promise<RegistryMatch[] | null> {
  const entries = await cached<EdgarEntry[] | null>("sec-edgar-tickers", 24 * 60 * 60 * 1000, async () => {
    try {
      const body = await getJson<Record<string, EdgarEntry>>("https://www.sec.gov/files/company_tickers.json", 20_000, {
        "User-Agent": EDGAR_UA,
        Accept: "application/json",
      });
      return Object.values(body);
    } catch {
      return null;
    }
  });
  if (!entries) return null;
  const wanted = name.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
  const wantedTokens = new Set(wanted.split(" ").filter((t) => t.length >= 2));
  const scored = entries
    .map((e) => {
      const title = e.title.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
      const tokens = new Set(title.split(" ").filter((t) => t.length >= 2));
      let overlap = 0;
      for (const t of wantedTokens) if (tokens.has(t)) overlap++;
      return { e, overlap, exact: title === wanted };
    })
    // A shared generic token must not win: "Woolworths Group" once matched
    // UNITEDHEALTH GROUP INC on the single word "group" and was served as a
    // confirmed registry hit. Same bar as the marketdata resolver — an exact
    // title, or at least 60% of the asked tokens present.
    .filter((s) => s.exact || s.overlap >= Math.ceil(wantedTokens.size * 0.6))
    .sort((a, b) => (b.exact ? 1 : 0) - (a.exact ? 1 : 0) || b.overlap - a.overlap)
    .slice(0, 5);
  return scored.map(({ e }) => ({
    name: e.title,
    registry: "SEC EDGAR",
    registry_id: String(e.cik_str).padStart(10, "0"),
    jurisdiction: "US (SEC registrant)",
    status: null,
    incorporated: null,
    url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${String(e.cik_str).padStart(10, "0")}`,
  }));
}

interface WikidataHit { id?: string; label?: string; description?: string }

/** Knowledge-graph fallback: real, public facts for companies outside the SEC
 *  universe — always labelled as Wikidata, never as an official registry. */
async function wikidataSearch(name: string): Promise<RegistryMatch[] | null> {
  try {
    const body = await cached<{ search?: WikidataHit[] }>(`wd:${name.toLowerCase()}`, 60 * 60 * 1000, () =>
      getJson<{ search?: WikidataHit[] }>(
        `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(name)}&language=en&type=item&limit=5&format=json&origin=*`,
        12_000,
        { "User-Agent": DECLARED_UA, "Api-User-Agent": DECLARED_UA, Accept: "application/json" },
      ),
    );
    return (body.search ?? []).slice(0, 5).map((h) => ({
      name: h.label ?? name,
      registry: "Wikidata knowledge graph (not the official registry)",
      registry_id: h.id ?? "",
      jurisdiction: null,
      status: null,
      incorporated: null,
      url: h.id ? `https://www.wikidata.org/wiki/${h.id}` : null,
    }));
  } catch {
    return null;
  }
}

/** Wikidata entity read for the top hit: `active` is false only when the
 *  entity carries a dissolution date (P576) — otherwise the knowledge graph
 *  lists it as an existing organization. Labelled with its basis, never
 *  presented as an official registry status. */
async function wikidataActive(id: string): Promise<{ active: boolean | null; basis: string }> {
  try {
    const body = await getJson<{ entities?: Record<string, { claims?: Record<string, unknown[]> }> }>(
      `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(id)}&props=claims&format=json&origin=*`,
      12_000,
      { "User-Agent": DECLARED_UA, "Api-User-Agent": DECLARED_UA, Accept: "application/json" },
    );
    const claims = body.entities?.[id]?.claims ?? {};
    const dissolved = Array.isArray(claims["P576"]) && claims["P576"].length > 0;
    return {
      active: !dissolved,
      basis: dissolved
        ? "Wikidata entity carries a dissolution date (P576) — recorded as no longer active"
        : "Wikidata entity lists the organization without a dissolution date (P576) — recorded as active on the knowledge graph",
    };
  } catch {
    return { active: null, basis: "Wikidata entity read failed — active status not assessed" };
  }
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["name", "company", "organisation", "organization"]);
  // The intent's request builder sends the registration jurisdiction alongside
  // the company name (e.g. country=United Kingdom). A non-US jurisdiction is
  // served best by the knowledge-graph read; SEC EDGAR covers US registrants.
  const statedJurisdiction = (param(url, ["jurisdiction", "country", "region"]) || "").trim().slice(0, 120) || null;
  const name = (stated || companyFromQuestion(query) || "").trim().slice(0, 200);

  if (!name) {
    return NextResponse.json(
      answer({
        verdict: "registry_not_identified",
        confidence: 0.01,
        reason: "No company name in the request — nothing is looked up or guessed.",
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    const usLike = /\b(us|usa|u\.s\.|united states|sec)\b/i.test(statedJurisdiction ?? "");
    const order: Array<"edgar" | "wikidata"> = !statedJurisdiction || usLike ? ["edgar", "wikidata"] : ["wikidata", "edgar"];
    let matches: RegistryMatch[] | null = null;
    let source = "";
    let readFailed = true;
    for (const which of order) {
      const found = which === "edgar" ? await edgarSearch(name) : await wikidataSearch(name);
      if (found === null) {
        // that source's read failed outright — the other may still answer
        continue;
      }
      readFailed = false;
      if (found.length) {
        matches = found;
        source = which === "edgar" ? "SEC EDGAR company tickers (keyless)" : "Wikidata knowledge graph (keyless)";
        break;
      }
    }

    if (!matches?.length) {
      return NextResponse.json(
        answer({
          available: !readFailed,
          verified: !readFailed,
          verdict: readFailed ? "upstream_error" : "no_registry_match",
          query_name: name,
          requested_jurisdiction: statedJurisdiction,
          registry_match: false,
          matches: [],
          matches_count: 0,
          confidence: readFailed ? 0 : 0.8,
          reason: readFailed
            ? `The registry reads failed for "${name}"; no incorporation is guessed from a failed read.`
            : `No registry record for "${name}" among SEC registrants or on the Wikidata knowledge graph as of this read — an absent record is a finding, not a proof that no such company exists.`,
        }),
        { headers: jsonHeaders(readFailed ? 60 : 300, readFailed ? 600 : 3600) },
      );
    }

    const top = matches[0];
    const others = matches.length > 1 ? ` ${matches.length - 1} further candidate${matches.length > 2 ? "s" : ""} in matches.` : "";
    // The scored `active` fact, derived from the same live read that produced
    // the match — never guessed when the source cannot support it.
    let active: boolean | null = null;
    let activeBasis: string | null = null;
    if (source.startsWith("SEC EDGAR")) {
      active = true;
      activeBasis = "SEC registrant present in EDGAR's live company-tickers file — an active reporting company";
    } else if (top.registry_id) {
      const wd = await wikidataActive(top.registry_id);
      active = wd.active;
      activeBasis = wd.basis;
    }
    return NextResponse.json(
      answer({
        available: true,
        verified: true,
        verdict: "found",
        query_name: name,
        registry_match: true,
        matches,
        matches_count: matches.length,
        entity_name: top.name,
        legal_name: top.name,
        registration_id: top.registry_id || null,
        registry_source: top.registry,
        registry_id: top.registry_id,
        jurisdiction: top.jurisdiction,
        requested_jurisdiction: statedJurisdiction,
        status: top.status,
        active,
        active_basis: activeBasis,
        registered_address: null,
        registry_url: top.url,
        source,
        confidence: top.registry === "SEC EDGAR" ? 0.92 : 0.82,
        reason: `"${top.name}" found via ${top.registry}${top.registry_id ? `, registry id ${top.registry_id}` : ""}${top.jurisdiction ? ` (${top.jurisdiction})` : ""}${top.status ? `, status ${top.status}` : ""}${active === null ? "" : active ? " — active" : " — not active"} (read live).${others}`,
        as_of: new Date().toISOString(),
      }),
      { headers: jsonHeaders(300, 3600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        query_name: name,
        confidence: 0,
        reason: `Registry read failed (${err instanceof Error ? err.message : String(err)}); no incorporation is guessed from a failed read.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
const route = minerRoute({ slug: "nightshift-registry", minerId: 0, intents: ["CORPORATE_REGISTRY_LOOKUP_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);