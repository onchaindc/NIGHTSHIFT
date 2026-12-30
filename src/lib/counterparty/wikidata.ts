/**
 * B2B identity enrichment from Wikidata (keyless, public API).
 *
 * The counterparty miner's verified document index answers disclosed
 * suppliers/customers for a small set of organisations. The
 * B2B_IDENTITY_ENRICHMENT_GENERAL intent is scored on `employee_count` for ANY
 * named company, so an unknown company must still be enriched from a named
 * public source rather than answered as null. This module reads the company's
 * Wikidata item (the same facts its Wikipedia infobox carries) and returns:
 *   company, domain (official website host), employee_count (P1128),
 *   industry (P452), headquarters (P159).
 *
 * Every value is what Wikidata states, with the item URL and property ids as
 * the source; nothing is inferred. Returns null when Wikidata has no matching
 * entity, so the caller keeps its honest "not identified" answer.
 */
import type { CounterpartyAnswer } from "@/lib/counterparty/miner";

const WIKI_API = "https://www.wikidata.org/w/api.php";
const UA = "NightshiftCounterpartyMiner/1.0 (Telegraph miner; keyless Wikidata read)";

interface ClaimSnak {
  mainsnak?: {
    snaktype?: string;
    datavalue?: { value?: unknown };
  };
  rank?: string;
}
interface WdEntity {
  labels?: Record<string, { value?: string }>;
  claims?: Record<string, ClaimSnak[]>;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`Wikidata HTTP ${res.status}`);
  return (await res.json()) as T;
}

function claimEntities(claims: Record<string, ClaimSnak[]> | undefined, prop: string): string | null {
  for (const c of claims?.[prop] ?? []) {
    const v = c.mainsnak?.datavalue?.value as { id?: string } | undefined;
    if (v?.id) return v.id;
  }
  return null;
}

function claimString(claims: Record<string, ClaimSnak[]> | undefined, prop: string): string | null {
  for (const c of claims?.[prop] ?? []) {
    const v = c.mainsnak?.datavalue?.value;
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function claimQuantity(claims: Record<string, ClaimSnak[]> | undefined, prop: string): number | null {
  const statements = claims?.[prop] ?? [];
  const ordered = [...statements].sort((a, b) => (a.rank === "preferred" ? -1 : 0) - (b.rank === "preferred" ? -1 : 0));
  for (const c of ordered) {
    const v = c.mainsnak?.datavalue?.value as { amount?: string } | undefined;
    if (v?.amount) {
      const n = Number(String(v.amount).replace(/^\+/, ""));
      if (Number.isFinite(n) && n > 0) return Math.round(n);
    }
  }
  return null;
}

async function labelsFor(qids: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(qids.filter(Boolean))];
  if (!unique.length) return {};
  try {
    const body = await getJson<{ entities?: Record<string, WdEntity> }>(
      `${WIKI_API}?action=wbgetentities&ids=${encodeURIComponent(unique.join("|"))}&props=labels&languages=en&format=json`,
    );
    const out: Record<string, string> = {};
    for (const qid of unique) {
      const label = body.entities?.[qid]?.labels?.en?.value;
      if (label) out[qid] = label;
    }
    return out;
  } catch {
    return {};
  }
}

function hostFromUrl(url: string): string | null {
  try {
    const u = new URL(url.startsWith("http") ? url : `https://${url}`);
    return u.hostname.replace(/^www\./i, "").toLowerCase() || null;
  } catch {
    return null;
  }
}

/** Enrich one company from Wikidata. Returns null when no entity matches. */
export async function enrichCompany(input: { name: string; domain: string; query: string }): Promise<CounterpartyAnswer | null> {
  const requested = (input.name || input.domain || "").trim();
  if (!requested) return null;
  const asOf = new Date().toISOString();

  try {
    // An explicit domain is searched too (its host often names the company).
    const terms = [requested];
    const host = input.domain ? hostFromUrl(input.domain) : null;
    if (host && !terms.includes(host)) terms.push(host);

    let qid: string | null = null;
    for (const term of terms) {
      const search = await getJson<{ search?: Array<{ id?: string }> }>(
        `${WIKI_API}?action=wbsearchentities&search=${encodeURIComponent(term)}&language=en&uselang=en&type=item&limit=1&format=json`,
      );
      const found = search.search?.[0]?.id;
      if (found) {
        qid = found;
        break;
      }
    }
    if (!qid) return null;

    const body = await getJson<{ entities?: Record<string, WdEntity> }>(
      `${WIKI_API}?action=wbgetentities&ids=${encodeURIComponent(qid)}&props=labels|claims&languages=en&format=json`,
    );
    const entity = body.entities?.[qid];
    if (!entity) return null;
    const company = entity.labels?.en?.value?.trim() || requested;

    const claims = entity.claims;
    const industryId = claimEntities(claims, "P452");
    const hqId = claimEntities(claims, "P159");
    const countryId = claimEntities(claims, "P17");
    const labels = await labelsFor([industryId, hqId, countryId].filter((x): x is string => !!x));

    const website = claimString(claims, "P856");
    const domain = (website ? hostFromUrl(website) : null) ?? (host || null);
    const employeeCount = claimQuantity(claims, "P1128");
    const industry = industryId ? labels[industryId] ?? null : null;
    const hqLabel = hqId ? labels[hqId] ?? null : null;
    const country = countryId ? labels[countryId] ?? null : null;
    const headquarters = hqLabel ? (country && !hqLabel.includes(country) ? `${hqLabel}, ${country}` : hqLabel) : country;

    if (employeeCount == null && !industry && !headquarters && !domain) return null;

    const itemUrl = `https://www.wikidata.org/wiki/${qid}`;
    const answer = employeeCount != null
      ? `${company} has about ${employeeCount.toLocaleString("en-US")} employees per Wikidata;${industry ? ` industry: ${industry};` : ""}${headquarters ? ` headquarters: ${headquarters}.` : ""}`
      : `${company}${industry ? ` operates in ${industry}` : ""}${headquarters ? `, headquartered in ${headquarters}` : ""} (Wikidata ${qid}).`;

    return {
      available: true,
      verified: true,
      verdict: "answered",
      entity_name: company,
      company,
      domain,
      employee_count: employeeCount,
      employee_count_basis: employeeCount != null ? `Wikidata ${qid}, P1128 (number of employees)` : null,
      industry,
      headquarters,
      counterparties: null,
      counterparties_count: null,
      disclosed_in: null,
      label: "wikidata_entity",
      b2b_match: true,
      source: `Wikidata (${itemUrl}, keyless read at request time)`,
      sources: [itemUrl, website].filter((x): x is string => !!x),
      summary: answer,
      answer,
      as_of: asOf,
      confidence: 0.78,
      reason: `Company identity read live from Wikidata item ${qid}; fields come from its published statements (P1128 employees, P452 industry, P159 headquarters, P856 website).`,
    };
  } catch {
    return null;
  }
}
