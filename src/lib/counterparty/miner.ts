/**
 * B2B_IDENTITY_ENRICHMENT_GENERAL — disclosed counterparties (the counterparty
 * miner, GET /api/miner/counterparty).
 *
 * What this miner answers: supplier and customer links that an organisation's
 * OWN published documents state — annual reports, ASX announcements, AusTender
 * contract notices. Every link carries its verbatim quote, the source URL, the
 * publisher and the document date; direction (sells_to_it / buys_from_it) is
 * stated only as the document states it, never inferred from context.
 *
 * Honesty model (the whole design in three rules):
 *
 *   1. An entry enters VERIFIED_INDEX only after its quote has been checked
 *      word for word against the primary document (the per-entry `checkedAt`
 *      records when). Nothing else is served, ever.
 *   2. An organisation outside the index is answered `entity_not_identified`
 *      — a stated coverage limit, not a guess and not an error.
 *   3. An organisation whose verified documents name no counterparty would be
 *      answered `no_counterparty_found` — an absent link is a finding, not an
 *      error.
 *
 * v1 ships the index built on 2026-12-28 (Inghams Group Limited, the worked
 * example ace's PLAN.md asks for). Live per-request document reads (AusTender
 * export, ASX announcement search) are deliberately NOT promised from this
 * deployment: the AusTender export endpoints are gone (404 on
 * austender.gov.au) and tenders.gov.au / data.gov.au block cloud egress, both
 * observed 2026-12-28. The index grows one verified document at a time.
 */

export const MAX_NAME_LENGTH = 200;

export interface VerifiedCounterpartyLink {
  /** The other organisation, as the document names it. */
  counterpart: string;
  /** Exactly as the document states it: the organisation sells to or buys from the counterpart. */
  direction: "sells_to_it" | "buys_from_it";
  /** What the document says the relationship is, in one phrase. */
  relation: string;
  /** Verbatim from the primary document. */
  quote: string;
  /** The primary document itself, not an aggregator. */
  url: string;
  publisher: string;
  publishedAt: string;
  sourceType: string;
  page?: number;
  /** When the quote was checked word for word against the document. */
  checkedAt: string;
}

export interface VerifiedEntity {
  canonical: string;
  /** Lower-case phrases that identify the organisation in a question. */
  aliases: string[];
  domain?: string;
  asx?: string;
  /** B2B_IDENTITY_ENRICHMENT_GENERAL fields, from the same verified primary
   *  documents as the counterparty links. `employeeCount` is the floor of the
   *  company's own stated figure (e.g. "8,000-plus"); `employeeBasis` quotes
   *  the document's words so the number can be re-checked. */
  employeeCount?: number;
  employeeBasis?: string;
  industry?: string;
  headquarters?: string;
  counterparties: VerifiedCounterpartyLink[];
  /** One-sentence counterparty answer with the evidence behind it. */
  summary: string;
  /** Names of the documents consulted, for the `sources` field. */
  documents: string[];
}

export interface CounterpartyAnswer {
  available: boolean;
  verified: boolean;
  verdict: "answered" | "no_counterparty_found" | "entity_not_identified" | "upstream_error";
  entity_name: string | null;
  // B2B_IDENTITY_ENRICHMENT_GENERAL's published field list (company, domain,
  // employee_count, industry, headquarters). Null for an organisation outside
  // the verified index — a stated coverage limit, never a guess.
  company: string | null;
  domain: string | null;
  employee_count: number | null;
  employee_count_basis: string | null;
  industry: string | null;
  headquarters: string | null;
  counterparties:
    | {
        counterpart: string;
        direction: string;
        relation: string;
        quote: string;
        url: string;
        publisher: string;
        publishedAt: string;
        sourceType: string;
        page?: number;
      }[]
    | null;
  counterparties_count: number | null;
  disclosed_in: { url: string; publisher: string; publishedAt: string; sourceType: string }[] | null;
  label: string | null;
  b2b_match: boolean | null;
  source: string | null;
  sources: string[];
  summary: string | null;
  answer: string | null;
  as_of: string | null;
  confidence: number;
  reason: string;
}

/**
 * The verified index. Each entry below carries a quote that was confirmed
 * word for word against the primary document on `checkedAt` (the annual
 * report PDF page and the ASX announcement PDF were both read directly).
 * Add organisations only under rule 1 in the header comment.
 */
export const VERIFIED_INDEX: VerifiedEntity[] = [
  {
    canonical: "Inghams Group Limited",
    aliases: ["inghams"],
    domain: "inghams.com.au",
    asx: "ING",
    // From the company's own FY25 Annual Report (already in this index's
    // documents): "8,000-plus employees demonstrated exceptional resilience
    // and adaptability" — the count is the floor of the company's own figure.
    employeeCount: 8000,
    employeeBasis: '"8,000-plus employees" — Inghams Group Limited FY25 Annual Report',
    industry: "integrated poultry production and processing",
    headquarters: "North Ryde, Sydney NSW, Australia (registered office: Level 4, 1 Julius Avenue, North Ryde NSW 2113)",
    counterparties: [
      {
        counterpart: "Woolworths Group Limited",
        direction: "sells_to_it",
        relation: "multi-year supply agreement",
        quote: "The renewal of our multi-year supply agreement with Woolworths",
        url: "https://inghams.com.au/wp-content/uploads/2026/09/2025-Inghams-Annual-Report-For-website-v2.pdf",
        publisher: "inghams.com.au",
        publishedAt: "2025-08-22",
        sourceType: "annual report",
        page: 13,
        checkedAt: "2026-12-28",
      },
      {
        counterpart: "Woolworths Group Limited",
        direction: "sells_to_it",
        relation: "significant and valued customer, affected by Woolworths' cyber incidents",
        quote:
          "Woolworths is a significant and valued customer of Inghams, and the Company acknowledges Woolworths' ongoing efforts to respond to these cyber incidents.",
        url: "https://announcements.asx.com.au/asxpdf/20261215/pdf/077vcyp89z1rc9.pdf",
        publisher: "INGHAMS GROUP LIMITED (ASX: ING)",
        publishedAt: "2026-12-15",
        sourceType: "ASX announcement",
        checkedAt: "2026-12-28",
      },
    ],
    summary:
      "Inghams' own 2025 annual report names Woolworths as its multi-year supply-agreement customer, and its 15 December 2026 ASX announcement calls Woolworths a significant and valued customer of Inghams.",
    documents: [
      "Inghams Group Limited 2025 Annual Report (p. 13)",
      "Inghams Group Limited ASX announcement, 15 December 2026",
    ],
  },
];

function normalize(text: string): string {
  return text
    .toLowerCase()
    // Possessives must not break the whole-word match ("Inghams' customers").
    .replace(/[''`]/g, "")
    .replace(/[^a-z0-9.&-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function wholeWordPhrase(haystack: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^| )${escaped}( |$)`).test(haystack);
}

/** Resolve the organisation named in the request against the verified index. */
export function resolveEntity(input: { name: string; domain: string; query: string }): VerifiedEntity | null {
  const nameText = normalize(input.name);
  const queryText = normalize(input.query);
  const domainText = normalize(input.domain).replace(/^www\./, "");
  for (const entity of VERIFIED_INDEX) {
    if (entity.domain && domainText && (domainText === entity.domain || domainText.endsWith(`.${entity.domain}`))) {
      return entity;
    }
    for (const text of [nameText, queryText]) {
      if (!text) continue;
      if (entity.asx && wholeWordPhrase(text, entity.asx.toLowerCase())) return entity;
      for (const alias of entity.aliases) {
        if (wholeWordPhrase(text, alias)) return entity;
      }
    }
  }
  return null;
}

/** Build the full canonical answer for the request, per the registered output schema. */
export function answerCounterparty(input: { name: string; domain: string; query: string }): CounterpartyAnswer {
  const requested = (input.name || input.query || "").trim();
  const asOf = new Date().toISOString();
  const indexSource = "the miner's verified document index (primary documents, quotes checked word for word)";

  if (!requested && !input.domain) {
    return {
      available: true,
      verified: false,
      verdict: "entity_not_identified",
      entity_name: null,
      company: null,
      domain: null,
      employee_count: null,
      employee_count_basis: null,
      industry: null,
      headquarters: null,
      counterparties: null,
      counterparties_count: null,
      disclosed_in: null,
      label: null,
      b2b_match: null,
      source: indexSource,
      sources: [],
      summary: null,
      answer: null,
      as_of: asOf,
      confidence: 0.01,
      reason:
        "No organisation was supplied — supply ?name= (an organisation name, brand or domain). Nothing is guessed.",
    };
  }

  if (requested.length > MAX_NAME_LENGTH) {
    return {
      available: true,
      verified: false,
      verdict: "entity_not_identified",
      entity_name: null,
      company: null,
      domain: null,
      employee_count: null,
      employee_count_basis: null,
      industry: null,
      headquarters: null,
      counterparties: null,
      counterparties_count: null,
      disclosed_in: null,
      label: null,
      b2b_match: null,
      source: indexSource,
      sources: [],
      summary: null,
      answer: null,
      as_of: asOf,
      confidence: 0.01,
      reason: `MAX_PARAM_VALUE: the organisation name is longer than ${MAX_NAME_LENGTH} characters and is rejected; nothing is guessed.`,
    };
  }

  const entity = resolveEntity(input);
  if (!entity) {
    return {
      available: true,
      verified: false,
      verdict: "entity_not_identified",
      entity_name: null,
      company: null,
      domain: null,
      employee_count: null,
      employee_count_basis: null,
      industry: null,
      headquarters: null,
      counterparties: null,
      counterparties_count: null,
      disclosed_in: null,
      label: null,
      b2b_match: null,
      source: indexSource,
      sources: [],
      summary: null,
      answer: null,
      as_of: asOf,
      confidence: 0.85,
      reason: `"${requested}" is not in this miner's verified document index yet. Disclosed counterparties are answered only from an organisation's own published documents after each quote is checked word for word against the primary document, so an organisation outside the index is a stated coverage limit — never a guess and never an empty no_counterparty_found.`,
    };
  }

  const counterparties = entity.counterparties.map(({ checkedAt: _checkedAt, ...link }) => link);
  const disclosedIn = Object.values(
    Object.fromEntries(
      entity.counterparties.map((link) => [
        link.url,
        { url: link.url, publisher: link.publisher, publishedAt: link.publishedAt, sourceType: link.sourceType },
      ]),
    ),
  );

  return {
    available: true,
    verified: true,
    verdict: "answered",
    entity_name: entity.canonical,
    company: entity.canonical,
    domain: entity.domain ?? null,
    employee_count: entity.employeeCount ?? null,
    employee_count_basis: entity.employeeBasis ?? null,
    industry: entity.industry ?? null,
    headquarters: entity.headquarters ?? null,
    counterparties,
    counterparties_count: counterparties.length,
    disclosed_in: disclosedIn,
    label: "counterparty_documented",
    b2b_match: true,
    source: `the organisation's own published documents (${entity.documents.join("; ")})`,
    sources: entity.documents,
    summary: entity.summary,
    answer: entity.summary,
    as_of: asOf,
    confidence: 0.97,
    reason: `Read from ${entity.canonical}'s own published documents; every quote was checked word for word against the primary document (most recently 2026-12-28), and direction is stated as the documents state it.`,
  };
}
