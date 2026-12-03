/**
 * The NIGHTSHIFT Minds catalogue.
 *
 * A Mind is a specialist intelligence capability with a named domain, a
 * defined investigation scope, and an honest development status. Only a Mind
 * with a working investigation path is "available"; a definition without a
 * pinned provider is "in development" or "planned" and never pretends
 * otherwise.
 *
 * This registry is the single source of truth for the hub, each profile page,
 * the API descriptor and the sitemap.
 */

export type MindStatus = "available" | "in_development" | "planned";

export interface MindDefinition {
  /** URL identifier for the profile page. */
  slug: string;
  name: string;
  /** Short domain label shown as the kicker, e.g. "Markets · Index construction". */
  domain: string;
  /** One-sentence catalogue description. */
  summary: string;
  /** The business problem the Mind investigates. */
  problem: string;
  /** What the Mind is responsible for investigating. */
  responsibilities: string[];
  /** Business uses the investigation supports. */
  capabilities: string[];
  status: MindStatus;
  /** What exists today, stated plainly. */
  statusNote: string;
  /** The next concrete step before this Mind can run. */
  nextStep: string;
  /** What the Mind does not claim or cover. */
  boundaries: string[];
  /** Where the investigation actually runs. Only for available Minds. */
  href?: string;
}

export const MINDS: MindDefinition[] = [
  {
    slug: "bitcoin-mining-intelligence",
    name: "Bitcoin Mining Intelligence",
    domain: "Digital assets · Mining economics",
    summary:
      "Mining economics, hashrate, pool concentration, energy cost and operating performance in one evidence trail.",
    problem:
      "Mining exposure is usually assessed from market commentary rather than the network's own record. Hashrate, difficulty, pool share and energy cost drift daily, and the assumptions behind an operating report are rarely attached to it.",
    responsibilities: [
      "Network economics: hashrate, difficulty, hashprice and revenue per unit of compute over a stated window.",
      "Pool and operator concentration: share by pool, single-operator exposure and changes in distribution.",
      "Energy sensitivity: cost per kWh assumptions, breakeven hashprice and the effect of utilisation.",
      "Operating performance: uptime, fleet efficiency and the gap between reported and implied output.",
    ],
    capabilities: ["Site and fleet diligence", "Treasury and hedging context", "Concentration risk"],
    status: "available",
    statusNote:
      "Live. A paid run on 2026-11-24 settled and signal-verified hashprice/hashrate, BTC spot price and ERCOT LMP for $0.03. The report derives USD hashprice from committed sats × committed BTC price because the provider leaves USD unavailable. Pool concentration and fleet uptime remain explicit gaps.",
    nextStep:
      "Close the two gaps with a purpose-built pool-attribution / telemetry route; until then, keep the declared-vs-verified line visible and do not infer either.",
    boundaries: [
      "Pool concentration and fleet uptime are unsupported; every report names them and never infers them from network hashrate.",
      "A historical block can be investigated, but the report flags timestamp misalignment with current BTC and grid prices rather than presenting it as a current operating picture.",
    ],
    href: "/minds/bitcoin-mining",
  },
  {
    slug: "index-reconstitution-desk",
    name: "Index Reconstitution Desk",
    domain: "Markets · Index construction",
    summary:
      "Turns a declared universe and weighting rule into a deterministic, evidence-backed constituent proposal.",
    problem:
      "Index changes are usually argued from spreadsheets with no shared provenance. Eligibility, float, liquidity and concentration each come from a different source, and the audit trail rarely survives the meeting.",
    responsibilities: [
      "Asset eligibility: issuer registry status, jurisdiction and legal identity.",
      "Market inputs: network-verified price and total supply where available; declared float and volume where not.",
      "Liquidity and concentration: pool depth, HHI, effective N and top-1/top-3 weights.",
      "Composition: apply the declared weighting rule verbatim and record every exclusion with its reason.",
    ],
    capabilities: ["Rebalance review", "Methodology diligence", "Constituent evidence packs"],
    status: "available",
    statusNote:
      "Live. Free desks probe every dimension without spending; paid asks run only after an operator approves the exact plan.",
    nextStep:
      "Add per-Mind monitoring so a live index can be re-checked on a schedule and compared with its last approved composition.",
    boundaries: [
      "Circulating float and trading volumes have no network intent; they remain declared inputs and are labelled as such.",
      "A proposal is not investment advice and does not execute a rebalance.",
    ],
    href: "/minds/index-desk",
  },
  {
    slug: "counterparty-intelligence",
    name: "Counterparty Intelligence",
    domain: "Corporate · Counterparty diligence",
    summary: "Corporate-registry facts for a named company, split into verified facts, gaps and conflicts.",
    problem:
      "Counterparty files are assembled from registry extracts that rarely say what is missing. A legal name, registration number or active status can be confidently wrong in a deck and impossible to trace afterwards.",
    responsibilities: [
      "Legal identity: registered name, registration ID, LEI and jurisdiction.",
      "Status and address: active/inactive verdict, registered address and incorporation date.",
      "Gaps and conflicts: fields the registry did not return, and disagreements between the answer and the request.",
      "Verification: the hash-committed payload and signal receipt behind every fact.",
    ],
    capabilities: ["KYC refresh", "Supplier onboarding", "Registry evidence"],
    status: "available",
    statusNote:
      "Live. GLEIF's free registry resolves the legal identity before anything is paid, and the ask carries the LEI as the registry identifier (the pinned miner refuses name-only searches). On 2026-11-24 a $0.01 ask returned a signal-verified record for MARA HOLDINGS, INC.: 7 of 9 canonical fields, with legal form and register named as gaps and the US→US-NV jurisdiction refinement reported as a conflict.",
    nextStep: "Add group-structure traversal and scheduled re-checks; single-entity resolution is what runs today.",
    boundaries: [
      "One legal entity per investigation; group structures are OwnershipGraph's domain.",
      "A registry answer is not a legal opinion.",
    ],
    href: "/minds/counterparty",
  },
  {
    slug: "portsentinel",
    name: "PortSentinel",
    domain: "Trade · Maritime",
    summary: "Port congestion, vessel movements, terminal disruption and the shipping dependencies behind a supply chain.",
    problem:
      "A delayed port call becomes a missed production window, yet congestion is read from scattered notices and tracking screens with no source attached to the claim.",
    responsibilities: [
      "Port and terminal status: congestion, closures, berth and draft constraints.",
      "Vessel movements: arrivals, diversions, operators and the dependencies they carry.",
      "Disruption impact: which inbound or outbound flows a terminal interruption affects.",
      "Counterparty exposure: carriers, terminal operators and port authorities involved.",
    ],
    capabilities: ["Supplier continuity", "Logistics diligence", "Disruption monitoring"],
    status: "available",
    statusNote:
      "Live. The console on this page runs seven verified routes — congestion, vessel telemetry, carrier identity, shipment rate, carrier scope, storm risk, route ETA — free for prices and gaps, paid behind the approval gate. Berth and terminal schedules remain unsupported.",
    nextStep:
      "Replace the generic route-ETA fallback with a maritime schedule source or record it as a permanent approximation.",
    boundaries: [
      "Terminal berth schedules and container-level status are unsupported.",
      "Verified routes are not live port or vessel measurements until a paid, verified answer exists.",
    ],
  },
  {
    slug: "minewatch",
    name: "MineWatch",
    domain: "Resources · Mining",
    summary: "Mineral production, mining companies, ownership, licences and the operational risks around an asset.",
    problem:
      "A mining asset's real risk sits in its licence status, ownership chain and production record, not in a summary slide. Those facts rarely arrive together.",
    responsibilities: [
      "Production: reported output, guidance changes and the period each figure covers.",
      "Ownership and control: parent companies, subsidiaries and related parties.",
      "Licences and tenure: permit status, jurisdiction and expiry.",
      "Operational risk: suspensions, incidents and regulatory or community disputes.",
    ],
    capabilities: ["Asset diligence", "Counterparty screening", "Supply-chain provenance"],
    status: "available",
    statusNote:
      "Live. Four routes run through the console — owner identity, filings, operator sanctions, adverse media — free or paid behind the gate. Production volumes and licence tenure stay named gaps.",
    nextStep:
      "Source production and licence data outside Telegraph, or keep them as explicit gaps.",
    boundaries: [
      "Production volumes, guidance and licence tenure are unsupported.",
      "A registry identity is not the asset's ownership chain; the site-to-operator link must be supplied.",
    ],
  },
  {
    slug: "chainforensics",
    name: "ChainForensics",
    domain: "Digital assets · On-chain",
    summary: "Wallet relationships, suspicious transaction flows and the fund path behind an address.",
    problem:
      "A wallet address alone says little. Exposure depends on who controls it, how funds arrived, and which counterparties they passed through.",
    responsibilities: [
      "Wallet clustering: addresses that behave as one controller, with the evidence for the link.",
      "Flow tracing: inbound and outbound paths across hops, bridges and exchanges.",
      "Counterparty risk: sanctioned, flagged or high-risk addresses in the path.",
      "Evidence: every hop tied to a transaction hash and the source that labelled it.",
    ],
    capabilities: ["Incident response", "Counterparty due diligence", "Treasury tracing"],
    status: "available",
    statusNote:
      "Live. Five paid dimensions are signal-verified — transaction lookup, wallet balance, transaction risk, holder concentration and wash trading ($0.05 on 2026-11-25, one attempt each) — and the console runs all six routes free or behind the gate. Clustering, attribution and multi-hop tracing stay unsupported.",
    nextStep:
      "Add a labelling/tracing source before claiming wallet attribution.",
    boundaries: [
      "Wallet clustering, attribution and cross-chain fund-flow tracing are unsupported.",
      "A risk score is a provider judgment, not an identity; nothing here attributes an address to a person.",
    ],
  },
  {
    slug: "ownershipgraph",
    name: "OwnershipGraph",
    domain: "Corporate · Ownership",
    summary: "Corporate structures, beneficial ownership, subsidiaries and related-party exposure.",
    problem:
      "Group structures are assembled from filings in different jurisdictions, and the ultimate owner is often the one fact a counterparty file omits.",
    responsibilities: [
      "Structure: parents, subsidiaries, branches and the jurisdiction of each entity.",
      "Beneficial ownership: declared controllers and the filings that support them.",
      "Related-party exposure: shared directors, addresses and intercompany links.",
      "Gaps: entities the available registers cannot resolve.",
    ],
    capabilities: ["KYC escalation", "Group exposure", "M&A diligence"],
    status: "available",
    statusNote:
      "Live. Five single-entity routes run through the console — identity, firmographics, sanctions, filings, VAT identity — free or paid behind the gate. Beneficial ownership and group traversal stay unsupported and are never inferred.",
    nextStep:
      "Find a verifiable beneficial-ownership or shareholding source before building the graph.",
    boundaries: [
      "Beneficial ownership, parent/subsidiary links and shared-director analysis are unsupported.",
      "The Counterparty intelligence tool resolves one entity; it is not this graph.",
    ],
  },
  {
    slug: "tradeverify",
    name: "TradeVerify",
    domain: "Trade · Documentation",
    summary: "Trade counterparties, cargo documentation, shipment records and the discrepancies between them.",
    problem:
      "Documents, shipment records and counterparty claims are checked by hand, and small mismatches in dates, quantities or parties are where the exposure hides.",
    responsibilities: [
      "Counterparty identity: buyer, seller, agent, carrier and their registry status.",
      "Cargo documents: invoice, bill of lading and certificate fields.",
      "Shipment records: route, dates and quantities as recorded.",
      "Discrepancies: conflicting values, missing documents and the evidence for each.",
    ],
    capabilities: ["Pre-shipment checks", "Document diligence", "Discrepancy review"],
    status: "available",
    statusNote:
      "Live. Six routes run through the console — PO, invoice/ledger, commerce orders, counterparty identity, delivery windows, package status — free or paid behind the gate. Bills of lading and cargo-document extraction stay unsupported.",
    nextStep:
      "Add cargo-document extraction before claiming document-to-document discrepancy review.",
    boundaries: [
      "Bill-of-lading, cargo-document and customs parsing are unsupported.",
      "Verified routes are not a validation of any real shipment until paid answers are reconciled.",
    ],
  },
  {
    slug: "sanctionsdesk",
    name: "SanctionsDesk",
    domain: "Compliance · Sanctions",
    summary: "Sanctions exposure across companies, vessels, individuals and the entities connected to them.",
    problem:
      "Screening a single name misses the vessel it operates, the parent that owns it and the director who links it to a listed party.",
    responsibilities: [
      "Direct exposure: names, identifiers and aliases against sanctions lists.",
      "Vessel and asset exposure: IMO numbers, registrations and ownership.",
      "Related entities: parents, subsidiaries and shared controllers.",
      "Evidence: the list, entry and match basis for every hit.",
    ],
    capabilities: ["Onboarding screening", "Transaction review", "Periodic re-screening"],
    status: "available",
    statusNote:
      "Live. Four routes run through the console — name screening, entity identity, enrichment, vessel-name screening — free or paid behind the gate. IMO/MMSI vessel matching and related-party ownership stay unsupported.",
    nextStep:
      "Add an IMO/MMSI-based vessel screen and an ownership link before claiming exposure analysis.",
    boundaries: [
      "Vessel screening is name-based only; there is no IMO/MMSI match.",
      "Related-party ownership exposure is unsupported; a screen is not a legal determination.",
    ],
  },
  {
    slug: "caseledger",
    name: "CaseLedger",
    domain: "Legal · Litigation",
    summary: "Litigation histories, disputes, court records and the legal exposure around a counterparty.",
    problem:
      "Court records are fragmented by jurisdiction and party name, so a counterparty's dispute history is rebuilt from memory and press coverage.",
    responsibilities: [
      "Case history: matters, courts, jurisdictions and current status.",
      "Parties: claimants, defendants and the entities behind them.",
      "Outcomes and exposure: judgments, settlements and open disputes.",
      "Gaps: jurisdictions and registries that cannot be searched.",
    ],
    capabilities: ["Counterparty diligence", "Dispute monitoring", "Portfolio risk review"],
    status: "available",
    statusNote:
      "Live. Four routes run through the console — party identity, public filings, adverse coverage, claim checks — free or paid behind the gate. Court dockets, judgments and multi-jurisdiction coverage stay unsupported.",
    nextStep:
      "Find a verifiable court-record source before calling this a case ledger.",
    boundaries: [
      "Court dockets, judgments, settlements and sealed matters are unsupported.",
      "Adverse coverage is not a court record; nothing here is legal advice.",
    ],
  },
  {
    slug: "energywatch",
    name: "EnergyWatch",
    domain: "Energy · Infrastructure",
    summary: "Energy assets, production, infrastructure dependencies and the disruptions that affect them.",
    problem:
      "Energy exposure is a chain: an asset, the grid or pipeline it depends on, and the counterparties that operate it. Disruption anywhere in that chain changes the risk.",
    responsibilities: [
      "Assets and production: capacity, output and the reporting period.",
      "Infrastructure dependencies: grid connections, pipelines, terminals and transport.",
      "Disruptions: outages, constraints, maintenance and force majeure notices.",
      "Counterparties: operators, offtakers and the entities exposed.",
    ],
    capabilities: ["Operational diligence", "Continuity planning", "Exposure monitoring"],
    status: "available",
    statusNote:
      "Live. Five routes run through the console — ERCOT grid price, operator identity, storm risk, current temperature, historical weather — free or paid behind the gate. Outages, production volumes and facility telemetry stay unsupported.",
    nextStep:
      "Source outage and production data before claiming operational monitoring.",
    boundaries: [
      "Outage notices, production volumes and facility power/PUE are unsupported.",
      "ERCOT price coverage is not a global energy market view.",
    ],
  },
  {
    slug: "package-watch",
    name: "Package Watch",
    domain: "Digital · Supply chain",
    summary: "Registry facts, OSV vulnerabilities and measurable risk flags for npm and PyPI packages.",
    problem:
      "Dependency decisions are made from vibes and READMEs. Whether a package exists, who maintains it, when it last published and how many known vulnerabilities it carries are registry facts — checkable, and rarely checked.",
    responsibilities: [
      "Registry identity: existence, latest version and ecosystem, read from npm/PyPI directly.",
      "Maintenance shape: maintainer count, last publish, dependency count.",
      "Known vulnerabilities: OSV.dev's set for the package, with ids.",
      "Measurable flags only: single-maintainer and publish-staleness notes.",
    ],
    capabilities: ["Dependency diligence", "Supply-chain review", "Vulnerability exposure"],
    status: "available",
    statusNote:
      "Live at the specialist desk — the pinned miner route /api/miner/package answers free from the npm/PyPI registries and OSV.dev, verified live on 2026-12-03 (left-pad: 1.3.0, no known vulnerabilities).",
    nextStep: "Add typosquat proximity against popular packages and install-script detection.",
    boundaries: [
      "No typosquat proximity, maintainer-takeover or install-script analysis is claimed.",
      "A clear OSV result is not a security audit of the code.",
    ],
    href: "/minds/specialists?s=package",
  },
  {
    slug: "domain-watch",
    name: "Domain Watch",
    domain: "Digital · Infrastructure",
    summary: "RDAP registration facts and live OpenPhish/URLhaus blocklist checks for a domain.",
    problem:
      "Phishing infrastructure is judged on looks. Registration date, registrar and current blocklist membership are public facts that a judgment needs — and they are answerable in seconds, keylessly.",
    responsibilities: [
      "Registration facts: registered_at, registrar and lifecycle status from RDAP.",
      "Blocklist presence: OpenPhish public feed and URLhaus host lookups.",
      "Fresh-domain flag: registration age surfaced when under 30 days.",
    ],
    capabilities: ["Phishing-infrastructure triage", "Brand-protection intake", "Vendor domain checks"],
    status: "available",
    statusNote:
      "Live at the specialist desk — /api/miner/domain answers free from RDAP (rdap.org), the OpenPhish public feed and URLhaus, verified live on 2026-12-03 (openai.com: registered 2007-01-19 via MarkMonitor, no blocklist hit).",
    nextStep: "Add brand-similarity scoring and certificate-transparency age signals.",
    boundaries: [
      "Impersonation is a judgment; the desk returns the facts that judgment needs.",
      "A blocklist miss is not a safety statement.",
    ],
    href: "/minds/specialists?s=domain",
  },
  {
    slug: "wallet-trace",
    name: "Wallet Trace",
    domain: "Digital · Compliance",
    summary: "An OFAC SDN check for an EVM address, stated as one fact about one list at one moment.",
    problem:
      "Sanctions exposure questions get answered loosely. The checkable core is narrow and factual: does this address appear verbatim in OFAC's own SDN list, as of a stated snapshot?",
    responsibilities: [
      "OFAC SDN scan: the official CSV, digital-currency addresses extracted from entry remarks.",
      "Exact-match verdict: ofac_listed true/false with the snapshot time.",
      "Scope statement: the check names the list it consulted and nothing else.",
    ],
    capabilities: ["Sanctions screening", "Counterparty onboarding", "Compliance triage"],
    status: "available",
    statusNote:
      "Live at the specialist desk — /api/miner/wallet scans the OFAC SDN list (19,631 entries parsed in the live check on 2026-12-03) and answers free.",
    nextStep: "Add additional sanctioned lists (EU, UK OFSI) with the same exact-match honesty.",
    boundaries: [
      "A clear result is not a clearance or a legal opinion.",
      "Other jurisdictions' lists are not consulted today.",
    ],
    href: "/minds/specialists?s=wallet",
  },
  {
    slug: "site-watch",
    name: "Site Watch",
    domain: "Physical · Verification",
    summary: "Whether the shared map of the built world knows a site — OSM facts, honestly framed.",
    problem:
      "'Is there actually something built there?' is usually answered with a screenshot. OpenStreetMap's mapped-object facts (class, type, osm id) are checkable in seconds — with the honest caveat that mapped presence is not ground truth.",
    responsibilities: [
      "Feature resolution: Nominatim-first geocoding returning osm_type/osm_id/class/type.",
      "Coordinates and place context: country, admin region, display name.",
      "Honest negatives: no mapped feature is reported as absence from the map, never absence from the world.",
    ],
    capabilities: ["Site diligence intake", "Address verification", "Physical-presence checks"],
    status: "available",
    statusNote:
      "Live at the specialist desk — /api/miner/site answers free from OpenStreetMap via Nominatim (verified live on 2026-12-03: Empire State Building → way 34633854, office).",
    nextStep: "Add satellite-imagery change detection once a credentialed imagery source is configured.",
    boundaries: [
      "Mapped presence is not ground truth and absence is not proof of absence — the response states this itself.",
      "Imagery analysis is out of scope until a keyless imagery source exists.",
    ],
    href: "/minds/specialists?s=site",
  },
  {
    slug: "event-verify",
    name: "Event Verify",
    domain: "Physical · Hazards",
    summary: "Hazard claims checked against the measuring agencies: USGS, Open-Meteo archive, NASA EONET.",
    problem:
      "Parametric payouts and insurance claims rest on 'did a hail/flood/fire/quake actually hit this place on this date'. The agencies measure those events; the measured numbers are the answer.",
    responsibilities: [
      "Earthquakes: USGS event counts and max magnitude within 150 km on the UTC date.",
      "Weather: the day's measured precipitation, gusts and max temperature at the coordinates.",
      "Fire and storms: NASA EONET events within 300 km and the date window.",
      "Scoping: every negative names its radius, window and sources.",
    ],
    capabilities: ["Parametric-claim verification", "Event diligence", "Hazard exposure checks"],
    status: "available",
    statusNote:
      "Live at the specialist desk — /api/miner/event answers free from USGS, Open-Meteo's historical archive and NASA EONET (verified live on 2026-12-03: Tōhoku 2011-03-11 → 26 quakes, max M7.9).",
    nextStep: "Add NOAA storm reports and Copernicus flood markers as further sources.",
    boundaries: [
      "No-hazard-evidence is scoped to the queried sources, radii and window.",
      "A hazard verdict is not an insurance determination.",
    ],
    href: "/minds/specialists?s=event",
  },
  {
    slug: "fleet-trace",
    name: "Fleet Trace",
    domain: "Physical · Movement",
    summary: "Last observed ADS-B position for an aircraft — aircraft-only, stated plainly.",
    problem:
      "Aircraft movement questions deserve a live observation source, and the community ADS-B network is one. Vessels have no keyless equivalent, so this Mind covers aircraft and says so instead of pretending.",
    responsibilities: [
      "Live observation: ICAO hex or callsign to position, altitude, speed, heading, squawk.",
      "Last-seen honesty: observations carry their recency.",
      "Negative framing: not observed by THIS network is never not flying.",
    ],
    capabilities: ["Aircraft movement checks", "Fleet exposure intake", "Route-sanity verification"],
    status: "available",
    statusNote:
      "Live at the specialist desk — /api/miner/fleet reads the adsb.lol community network, free, with the not-currently-observed state rendered honestly.",
    nextStep: "Add registration/ownership lookups and a vessel screen if a keyless AIS source appears.",
    boundaries: [
      "One community network's reception coverage.",
      "Vessel tracking is unsupported until a keyless AIS source exists.",
    ],
    href: "/minds/specialists?s=fleet",
  },
  {
    slug: "filing-diff",
    name: "Filing Diff",
    domain: "Financial · Disclosure",
    summary: "The verified SEC filing timeline a language-diff analysis would be built on.",
    problem:
      "Filing change analysis starts from a timeline nobody shares. EDGAR's own submissions API gives the checkable core: what was filed, when, and in what volume.",
    responsibilities: [
      "Identity: ticker/CIK resolution through EDGAR's company map.",
      "Timeline: latest form and date, filings in the last 90 days, recent-form list.",
      "Shape: per-form counts over the recent history.",
    ],
    capabilities: ["Disclosure monitoring", "Issuer diligence", "Filing-change intake"],
    status: "available",
    statusNote:
      "Live at the specialist desk — /api/miner/filing answers free from SEC EDGAR with the access-policy User-Agent. Language-shift analysis is named as the next dimension, not claimed.",
    nextStep: "Add document parsing and auditor-change detection over the timeline.",
    boundaries: [
      "No risk-language analysis, auditor-change detection or restatement hints are claimed.",
      "A filing timeline is not investment research.",
    ],
    href: "/minds/specialists?s=filing",
  },
  {
    slug: "recall-radar",
    name: "Recall Radar",
    domain: "Financial · Product safety",
    summary: "Recall records from the regulators themselves: openFDA plus CPSC.",
    problem:
      "Supplier risk starts with recalls the regulators already published. Whether a product or brand has enforcement records is a database query, answered in seconds and verifiable at the source.",
    responsibilities: [
      "Regulator records: openFDA drug/device/food enforcement, CPSC as best-effort secondary.",
      "Record detail: product, reason, date, classification and status.",
      "Honest zeros: openFDA's no-match 404 read as zero, scoped to the queried databases.",
    ],
    capabilities: ["Supplier screening", "Product-safety diligence", "Recall monitoring"],
    status: "available",
    statusNote:
      "Live at the specialist desk — /api/miner/recall answers free from openFDA's enforcement databases (verified live on 2026-12-03: 'romaine lettuce' → 10 enforcement records).",
    nextStep: "Add NHTSA and CPSC full coverage once their endpoints are stable from the deployment.",
    boundaries: [
      "No-recalls-found is scoped to the queried databases at this moment.",
      "A recall record is not a legal determination against a supplier.",
    ],
    href: "/minds/specialists?s=recall",
  },
  {
    slug: "review-forensics",
    name: "Review Forensics",
    domain: "Financial · Marketplaces",
    summary: "The platform-published rating facts for an app — and an honest line under them.",
    problem:
      "Review credibility arguments rest on data nobody publishes. The verifiable core is the platform's own aggregates: average rating, rating count, current-version rating.",
    responsibilities: [
      "Rating facts: average, count, current-version count from Apple's public API.",
      "Band framing: the average stated in its honest band.",
      "Unavailable-data honesty: distribution, velocity and reviewer histories are named unavailable.",
    ],
    capabilities: ["App diligence", "Marketplace credibility intake", "Review-signal checks"],
    status: "available",
    statusNote:
      "Live at the specialist desk — /api/miner/review reads Apple's iTunes API free (verified live on 2026-12-03: Spotify → 4.77 average across 43.4M ratings).",
    nextStep: "Add Google Play aggregates and cross-store deltas.",
    boundaries: [
      "Full fake-review forensics needs data the storefront does not publish; nothing is inferred.",
      "A rating average is not a fraud verdict.",
    ],
    href: "/minds/specialists?s=review",
  },
  {
    slug: "patent-landscape",
    name: "Patent Landscape",
    domain: "Financial · IP",
    summary: "US patent status records from PatentsView — with a configured-or-refusing honesty.",
    problem:
      "Patent status is checked from screenshots and memory. PatentsView's API returns the record; it needs a free key, so this Mind either answers from the live source or refuses honestly — never guesses.",
    responsibilities: [
      "Record lookup: title, assignee, grant date, filing date, application number.",
      "Configured-or-refusing: no key on the deployment means an upstream_unconfigured verdict that says why.",
      "Source honesty: every response names the keyed-source reality instead of pretending a keyless patent search exists.",
    ],
    capabilities: ["IP diligence intake", "Patent status verification", "Assignee checks"],
    status: "available",
    statusNote:
      "Live at the specialist desk once PATENTSVIEW_API_KEY (free) is configured on the deployment; until then the desk returns the honest upstream_unconfigured verdict, verified live on 2026-12-03.",
    nextStep: "Set the free PatentsView key on the deployment, then add citation and family coverage.",
    boundaries: [
      "Single-patent status only; freedom-to-operate landscape search is a different product.",
      "No keyless patent-search source exists and none is pretended.",
    ],
    href: "/minds/specialists?s=patent",
  },
];

export function mindBySlug(slug: string): MindDefinition | undefined {
  return MINDS.find((m) => m.slug === slug);
}

export function mindsByStatus(status: MindStatus): MindDefinition[] {
  return MINDS.filter((m) => m.status === status);
}

export const MIND_STATUS_LABEL: Record<MindStatus, string> = {
  available: "Available",
  in_development: "In development",
  planned: "Planned",
};

/** Stable catalogue index (01–NN) for editorial numbering. */
export function mindIndex(slug: string): string {
  const i = MINDS.findIndex((m) => m.slug === slug);
  return String(i + 1).padStart(2, "0");
}
