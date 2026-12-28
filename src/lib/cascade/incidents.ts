/**
 * Cascade seed intelligence — verified Australian cyber-impact incidents.
 *
 * Every confirmed fact carries a source (name, url, date established).
 * Facts that could not be verified are NOT seeded as facts: they are
 * modelled consequences (explicit assumptions) or open questions
 * (unresolved investigations). This file is the single intelligence
 * substrate for /cascade, /api/cascade/* and the cascade MCP tool —
 * one substrate, every surface sees the same evidence (req 4.11).
 *
 * Sourcing discipline: facts below were verified against the cited URLs
 * on 2026-12-26 (search receipts in scripts/cascade_fact_search.py runs).
 * Dates are first-known / reported dates at day or month precision —
 * month precision ("2026-12") is used where no reliable day is sourced.
 */

export interface SourceRef {
  name: string;
  url: string;
  /** Date the fact was established/reported (ISO day or month). */
  date: string;
}

export type EvidenceKind = "confirmed" | "reported" | "open-question";

export interface EvidenceItem {
  statement: string;
  kind: EvidenceKind;
  source: SourceRef;
}

export type NodeKind = "org" | "infrastructure" | "region" | "industry" | "regulator" | "money";

export interface CascadeNode {
  id: string;
  label: string;
  kind: NodeKind;
  /** Evidence status of the node itself: confirmed facts, modelled
   *  consequence (assumptions attached) or unknown (open question). */
  status: "confirmed" | "modelled" | "unknown";
  /** Consequence order: 0 = the incident organisation itself. */
  order: 0 | 1 | 2 | 3;
  lat: number;
  lng: number;
  /** True when lat/lng is an approximate aggregate anchor, not a verified
   *  place (founder brief: never display a misleading exact position). */
  approx?: boolean;
  evidence: EvidenceItem[];
  metrics?: { label: string; value: string; source: SourceRef }[];
  assumptions?: string[];
  openQuestions?: string[];
  /** Footprint matching tags. */
  dependencies?: string[];
  sectors?: string[];
  regions?: string[];
}

export interface CascadeEdge {
  from: string;
  to: string;
  relation: string;
  /** Why this connection exists (the evidence-discipline gate). */
  basis: string;
  status: "confirmed" | "reported" | "modelled" | "open";
  source?: SourceRef;
}

export type TimelineImpact = "new-finding" | "prediction" | "confirmation" | "correction";

export interface TimelineEvent {
  at: string;
  headline: string;
  detail: string;
  impact: TimelineImpact;
  source?: SourceRef;
}

export interface SimChild {
  id: string;
  label: string;
  kind: NodeKind;
  lat: number;
  lng: number;
  /** 0..1 judged coupling strength for the simulation. */
  sensitivity: number;
  /** Base probability the disruption propagates to this node (analogue-derived). */
  pBase: number;
  /** Why this base rate — the documented analogue. */
  pBasis: string;
  /** Regions this simulated consequence plausibly touches. */
  regions?: string[];
  sectors?: string[];
  dependencies?: string[];
}

export interface Detonatable {
  /** The node the disruption starts from. */
  origin: string;
  originLabel: string;
  children: SimChild[];
}

export interface BacktestPrediction {
  incidentId: string;
  question: string;
  /** Modelled probability issued at issuedAt (analogue-derived). */
  p: number;
  issuedAt: string;
  horizon: string;
  basis: string;
  outcome: "correct" | "incorrect" | "unresolved";
  outcomeSource?: SourceRef;
}

export interface Incident {
  id: string;
  name: string;
  org: string;
  sector: string;
  status: "active" | "resolving" | "contained";
  summary: string;
  /** National/multi-site incidents carry an approximate aggregate anchor
   *  plus approx: true — the map says so instead of implying precision. */
  location: { city: string; state: string; lat: number; lng: number; approx?: boolean };
  startedAt: string;
  /** Statutory / regulatory context, honestly labelled. */
  soci?: string;
  nodes: CascadeNode[];
  edges: CascadeEdge[];
  timeline: TimelineEvent[];
  detonatable?: Detonatable;
  dependencies?: string[];
}

/* ------------------------------------------------------------------ */
/* Sources                                                             */
/* ------------------------------------------------------------------ */

const SRC = {
  reutersWws: {
    name: "Reuters",
    url: "https://www.reuters.com/world/asia-pacific/woolworths-says-cyber-incident-exposed-database-14-million-member-records-2026-12-04",
    date: "2026-12-04",
  },
  malloryWws: {
    name: "Mallory.ai incident tracker",
    url: "https://mallory.ai/stories/01a23fa9-54f2-7b04-920b-8cf4fc72ed7d",
    date: "2026-12-04",
  },
  acsmagWws: {
    name: "Australian Cybersecurity Magazine",
    url: "https://australiancybersecuritymagazine.com.au/woolworths-cyber-breach-escalates-as-hackers-advertise-millions-of-customer-records-for-sale",
    date: "2026-12-08",
  },
  watchdogWws: {
    name: "Watchdog Compliance (Woolworths 14 Dec update)",
    url: "https://www.watchdogcompliance.com/updates/woolworths-cyber-incident-retail-sales-impact",
    date: "2026-12-17",
  },
  afpWws: {
    name: "AFP",
    url: "https://www.afp.com/en/australias-woolworths-says-online-shopping-down-until-2027-after-hack",
    date: "2026-12-16",
  },
  guardianWws: {
    name: "The Guardian",
    url: "https://www.theguardian.com/technology/2026/dec/18/woolworths-cyber-attack-hack-coles-supermarkets-online-shopping-update-latest",
    date: "2026-12-17",
  },
  bloombergColes: {
    name: "Bloomberg",
    url: "https://www.bloomberg.com/news/articles/2026-12-22/woolworths-rival-coles-sees-234-million-sales-boost-from-hacks",
    date: "2026-12-22",
  },
  bloombergYotpo: {
    name: "Bloomberg",
    url: "https://www.bloomberg.com/news/articles/2026-12-18/how-one-obscure-hack-compromised-long-list-of-australian-brands",
    date: "2026-12-17",
  },
  abcYotpo: {
    name: "ABC News",
    url: "https://www.abc.net.au/news/2026-12-17/yotpo-data-breach-hits-major-retailers-kathmandu-ripcurl/107511614",
    date: "2026-12-16",
  },
  wikiWave: {
    name: "Wikipedia — 2026 Australian cyberattacks",
    url: "https://en.wikipedia.org/wiki/2026_Australian_cyberattacks",
    date: "2026-12",
  },
  picusWave: {
    name: "Picus Security",
    url: "https://www.picussecurity.com/resource/blog/what-changed-in-australias-cyber-crisis",
    date: "2026-12-25",
  },
  insBusinessWws: {
    name: "Insurance Business Magazine",
    url: "https://www.insurancebusinessmag.com/au/news/breaking-news/giant-woolworths-hack-announced--14-million-customer-records-could-be-affected-599895.aspx",
    date: "2026-12-04",
  },
  reutersMydeal: {
    name: "Reuters",
    url: "https://www.reuters.com/business/retail-consumer/woolworths-says-data-online-units-22-mln-users-breached-2022-10-14",
    date: "2022-10-14",
  },
  bitdefenderMydeal: {
    name: "Bitdefender",
    url: "https://www.bitdefender.com/en-us/blog/hotforsecurity/woolworths-says-info-of-2-2-million-mydeal-customers-was-exposed-in-data-breach",
    date: "2022-10-18",
  },
  oaicMedibank: {
    name: "OAIC (Office of the Australian Information Commissioner)",
    url: "https://www.oaic.gov.au/news/media-centre/oaic-takes-civil-penalty-action-against-medibank",
    date: "2024-06-05",
  },
  oaicMedibankTimeline: {
    name: "OAIC — Medibank data breach alleged timeline",
    url: "https://www.oaic.gov.au/__data/assets/pdf_file/0037/228979/Medibank-data-breach-alleged-timeline-infographic.pdf",
    date: "2022-12-01",
  },
  upguardMedibank: {
    name: "UpGuard",
    url: "https://www.upguard.com/labs/commentary/medibank-data-leak",
    date: "2022-11-07",
  },
  abcMedibank: {
    name: "ABC News",
    url: "https://www.abc.net.au/news/2022-10-26/wall-street-medibank-asx-trading-halt/101577808",
    date: "2022-10-25",
  },
  qldMedibank: {
    name: "Queensland Government case study",
    url: "https://www.qld.gov.au/community/your-home-community/cyber-security/cyber-security-for-queenslanders/case-studies/medibank-private-cyber-incident",
    date: "2022-10",
  },
  asxWwsDec14: {
    name: "Woolworths Group — ASX statement (14 Dec 2026)",
    url: "https://announcements.asx.com.au/asxpdf/20261214/pdf/077t1md67r9rgq.pdf",
    date: "2026-12-14",
  },
  guardianWwsHit: {
    name: "The Guardian",
    url: "https://www.theguardian.com/business/2026/dec/14/woolworths-suffers-180m-hit-after-cyber-attack-as-supermarket-warns-of-further-losses",
    date: "2026-12-14",
  },
  reutersColes: {
    name: "Reuters",
    url: "https://www.reuters.com/markets/asia/australias-coles-sees-higher-first-half-supermarkets-earnings-2026-12-22",
    date: "2026-12-22",
  },
  afrMedibank: {
    name: "Australian Financial Review",
    url: "https://www.afr.com/companies/financial-services/medibank-breach-to-hit-substantially-more-customers-20221026-p5bsxs",
    date: "2022-10-26",
  },
  supremeCourtMedibank: {
    name: "Supreme Court of Victoria — group proceedings (Medibank)",
    url: "https://supremecourt.vic.gov.au/areas/group-proceedings/medibank-private",
    date: "2025-03",
  },
  capitalBriefMedibank: {
    name: "Capital Brief",
    url: "https://capitalbrief.com/briefing/privacy-regulator-takes-medibank-to-court-over-data-breach-c17a1872-fac0-4d76-811f-d02bfc64180d",
    date: "2024-11-18",
  },
  cyberdailyMedibank: {
    name: "Cyber Daily",
    url: "https://cyberdaily.au/security/9253-medibank-hit-with-yet-another-class-action",
    date: "2023-10-03",
  },
  guardianYotpo: {
    name: "The Guardian",
    url: "https://www.theguardian.com/technology/2026/dec/22/yotpo-cyber-attack-email-notice-online-shopping",
    date: "2026-12-22",
  },
  sbsYotpo: {
    name: "SBS News",
    url: "https://www.sbs.com.au/news/article/what-is-yotpo-australia-data-breaches/l9n34vacd",
    date: "2026-12",
  },
  wwGroupMydeal: {
    name: "Woolworths Group media release",
    url: "https://woolworthsgroup.com.au/au/en/our-newsroom/media-releases/latest-news/2022/mydeal-data-breach-notification.html",
    date: "2022-10-14",
  },
  asdActr: {
    name: "ASD Annual Cyber Threat Report 2024–25",
    url: "https://www.cyber.gov.au/publication/annual-cyber-threat-report-2024-2025",
    date: "2025-10-14",
  },
  reutersOptus: {
    name: "Reuters",
    url: "https://www.reuters.com/technology/australia-tells-singtel-owned-optus-pay-cost-replacing-hacked-id-documents-2022-09-29",
    date: "2022-09-28",
  },
  abcOptus: {
    name: "ABC News",
    url: "https://www.abc.net.au/news/2022-09-28/minister-says-optus-to-pay-for-licence-reissues-after-hack/101480564",
    date: "2022-09-27",
  },
  sbsOptus: {
    name: "SBS News",
    url: "https://www.sbs.com.au/news/article/optus-data-breach-what-to-do-about-replacing-your-drivers-licence-and-passport/1ifnlrd2p",
    date: "2022-09-27",
  },
  computerweeklyOptus: {
    name: "Computer Weekly",
    url: "https://www.computerweekly.com/news/252527126/Optus-earmarks-A140m-to-cover-cost-of-data-breach",
    date: "2022-11-10",
  },
  oaicOptus: {
    name: "OAIC",
    url: "https://www.oaic.gov.au/news/media-centre/australian-information-commissioner-takes-civil-penalty-action-against-optus",
    date: "2025-08-08",
  },
  dpworldStatement: {
    name: "DP World Australia media statement",
    url: "https://www.dpworld.com/en/news/releases/australia/media-statement-update-on-cybersecurity-incident",
    date: "2023-11-28",
  },
  asisDpworld: {
    name: "ASIS International",
    url: "https://www.asisonline.org/security-management-magazine/latest-news/today-in-security/2023/november/cyberattack-australian-ports",
    date: "2023-11-13",
  },
  insJournalDpworld: {
    name: "Insurance Journal",
    url: "https://www.insurancejournal.com/news/international/2023/11/13/747872.htm",
    date: "2023-11-13",
  },
  pcaDpworld: {
    name: "Port Cyber Alliance incident review",
    url: "https://portcyberalliance.org/dp-world-australia-november-2023-four-ports-one-incident-response",
    date: "2026-12-03",
  },
  enterprotectDpworld: {
    name: "EnterProtect incident summary",
    url: "https://www.enterprotect.com/resource-center/dp-world-australia-port-cyberattack",
    date: "2023-11-20",
  },
  zdnetAws2016: {
    name: "ZDNet",
    url: "https://www.zdnet.com/article/amazon-web-services-sydney-suffers-outage",
    date: "2016-06-05",
  },
} as const satisfies Record<string, SourceRef>;

/* ------------------------------------------------------------------ */
/* Incidents                                                           */
/* ------------------------------------------------------------------ */

export const INCIDENTS: Incident[] = [
  {
    id: "woolworths-2026",
    name: "Woolworths Group — Everyday Rewards customer database breach",
    org: "Woolworths Group",
    sector: "retail",
    status: "active",
    startedAt: "2026-12-04",
    summary:
      "Three distinct events, kept separate: (1) 4 December 2026 — Woolworths disclosed a cyber security incident; ~14 million customer records (including Everyday Rewards members) belong to an EARLIER, separate breach — the two are not the same event and no count of affected people is published (under assessment). (2) 8 December — a second criminal incident took systems offline: online shopping suspended (into 2027), Everyday Rewards restricted. (3) 14 December — the ASX statement: group sales negatively impacted by approximately $180 million across the six days to 13 December, ≈A$140M of it Australian supermarkets. Displaced demand measurably moved to Coles (Coles' own guidance, 22 Dec). The originating vendor is NOT confirmed: a separate Yotpo vendor breach hit a dozen+ other brands in the same window, but no technical link to the Woolworths database has been established — carried as an open question, not an edge.",
    location: { city: "Bella Vista, NSW", state: "NSW", lat: -33.73, lng: 150.95 },
    dependencies: ["supermarket supply chain", "loyalty / Everyday Rewards", "online retail", "marketplace sellers"],
    nodes: [
      {
        id: "ww-origin",
        label: "Woolworths Group",
        kind: "org",
        status: "confirmed",
        order: 0,
        lat: -33.73,
        lng: 150.95,
        sectors: ["retail"],
        regions: ["national"],
        evidence: [
          { statement: "Woolworths disclosed a cyber security incident in a 4 December ASX announcement (\"investigating a cyber security incident\").", kind: "confirmed", source: SRC.reutersWws },
          { statement: "The ~14 million customer records (including Everyday Rewards members) belong to an earlier, separate breach — reporting explicitly separates them from the 8 December criminal incident that took systems offline.", kind: "reported", source: SRC.guardianWwsHit },
        ],
        metrics: [
          { label: "Customer records (earlier, separate breach; incl. Everyday Rewards)", value: "≈14,000,000", source: SRC.guardianWwsHit },
          { label: "People affected", value: "Under assessment — no confirmed count published as of 27 Dec 2026", source: SRC.guardianWwsHit },
        ],
      },
      {
        id: "ww-er-db",
        label: "Everyday Rewards customer database",
        kind: "infrastructure",
        status: "confirmed",
        order: 1,
        lat: -33.8,
        lng: 151.1,
        sectors: ["retail"],
        dependencies: ["loyalty / Everyday Rewards"],
        evidence: [
          { statement: "The accessed database held names, contact details, dates of birth and Everyday Rewards card numbers.", kind: "confirmed", source: SRC.reutersWws },
          { statement: "Data categories independently reported: names, dates of birth, addresses, emails, Everyday Rewards card numbers.", kind: "reported", source: SRC.insBusinessWws },
        ],
      },
      {
        id: "ww-online-down",
        label: "Online shopping suspended (until 2027)",
        kind: "org",
        status: "confirmed",
        order: 1,
        lat: -33.87,
        lng: 151.21,
        regions: ["national"],
        sectors: ["retail"],
        evidence: [
          { statement: "Online shopping suspended; Woolworths said it would stay down until 2027 after the hack.", kind: "confirmed", source: SRC.afpWws },
          { statement: "Woolworths' online shopping was still down in the days after the incident while Coles urged customers to shop early for Christmas.", kind: "reported", source: SRC.guardianWws },
        ],
      },
      {
        id: "ww-sales-loss",
        label: "Group sales impact ≈ A$180M (six days to 13 Dec, ASX 14 Dec)",
        kind: "money",
        status: "confirmed",
        order: 2,
        lat: -33.73,
        lng: 150.95,
        sectors: ["retail"],
        evidence: [
          { statement: "Woolworths' 14 December ASX statement, verbatim: \"Group sales to 13 December have been negatively impacted by approximately $180 million\" — the six trading days 8–13 December, stemming from the 8 December criminal incident.", kind: "confirmed", source: SRC.asxWwsDec14 },
          { statement: "Of that ≈A$180M group impact, approximately A$140 million fell on Australian food supermarkets (same statement).", kind: "confirmed", source: SRC.asxWwsDec14 },
        ],
        metrics: [
          { label: "Group sales reduction, six days to 13 December (ASX 14 Dec)", value: "≈A$180M", source: SRC.asxWwsDec14 },
          { label: "of which Australian supermarkets (same statement)", value: "≈A$140M", source: SRC.asxWwsDec14 },
        ],
      },
      {
        id: "ww-darkweb",
        label: "Records advertised for sale (10.3M claimed — unverified seller claim)",
        kind: "money",
        status: "unknown",
        order: 2,
        lat: -37.0,
        lng: 152.0,
        evidence: [
          { statement: "A seller advertised 10.3 million records for sale and claimed they came from Woolworths; the claim is unverified by Woolworths and the figure appears in no independent source (checked 27 Dec 2026).", kind: "reported", source: SRC.acsmagWws },
          { statement: "Press coverage of data offered for sale in this window centres on Australia Post customer/employee data — not confirmed to be Woolworths' accessed database.", kind: "reported", source: SRC.guardianWwsHit },
        ],
        openQuestions: [
          "Is the advertised 10.3M-record dataset authentic, and does it match the database Woolworths says was accessed?",
        ],
      },
      {
        id: "ww-coles-shift",
        label: "Coles — guided sales uplift ≈ A$360M (8–22 Dec; US$234M)",
        kind: "money",
        status: "confirmed",
        order: 2,
        lat: -37.82,
        lng: 144.95,
        sectors: ["retail"],
        evidence: [
          { statement: "Coles' own guidance (announced 22 December): a supermarket sales revenue jump of nearly A$360 million ($234.07 million) across 8–22 December — the uplift is Coles' own estimate, in Coles' own window (the fortnight), not a measured Woolworths-to-Coles transfer.", kind: "confirmed", source: SRC.reutersColes },
          { statement: "Bloomberg's headline carried the USD conversion of the same single estimate: \"Coles sees $234 million sales boost from hacks\" — one guidance statement, two currencies, not two independent records.", kind: "reported", source: SRC.bloombergColes },
          { statement: "Coles urged customers to shop early for Christmas while Woolworths' online channel was down.", kind: "reported", source: SRC.guardianWws },
        ],
        metrics: [
          { label: "Additional supermarket sales, 8–22 Dec (Coles guidance, 22 Dec 2026)", value: "≈A$360M", source: SRC.reutersColes },
          { label: "Same estimate — Bloomberg headline (USD conversion)", value: "US$234M", source: SRC.bloombergColes },
        ],
      },
      {
        id: "ww-auspost-q",
        label: "Australia Post — data offered for sale (unverified)",
        kind: "org",
        status: "unknown",
        order: 2,
        lat: -37.81,
        lng: 144.96,
        regions: ["national"],
        evidence: [
          { statement: "Reports describe the hacker behind the Woolworths breach offering Australia Post data for sale on a forum; Australia Post exposure is not confirmed.", kind: "reported", source: SRC.picusWave },
        ],
        openQuestions: [
          "Is the Australia Post dataset authentic and does it share the same origin as the Woolworths database?",
        ],
      },
      {
        id: "ww-nz-q",
        label: "New Zealand customers possibly exposed",
        kind: "region",
        status: "unknown",
        order: 2,
        // Offshore context lane: NZ sits outside the map's projection space,
        // so the question is pinned to the labelled offshore band instead of
        // silently projecting off-canvas.
        lat: -48.3,
        lng: 133.5,
        regions: ["national"],
        evidence: [
          { statement: "Whether New Zealand customers' Everyday Rewards data was accessed remains under investigation.", kind: "open-question", source: { name: "Unresolved — monitoring", url: "", date: "2026-12-19" } },
        ],
        openQuestions: [
          "Were NZ Everyday Rewards records in the accessed database?",
        ],
      },
      {
        id: "ww-wave-ctx",
        label: "Nov–Dec 2026 coordinated attack wave (Coles, Woolworths, government)",
        kind: "industry",
        status: "confirmed",
        order: 1,
        lat: -30.0,
        lng: 147.0,
        regions: ["national"],
        evidence: [
          { statement: "A wave of cyberattacks escalated across November–December 2026, impacting large Australian retailers including Coles and Woolworths and government targets.", kind: "reported", source: SRC.wikiWave },
          { statement: "The Woolworths breach sits inside a broader December 2026 Australian cyber crisis.", kind: "reported", source: SRC.picusWave },
        ],
      },
    ],
    edges: [
      { from: "ww-origin", to: "ww-er-db", relation: "database of", basis: "Woolworths' own disclosure of the accessed member database.", status: "confirmed", source: SRC.reutersWws },
      { from: "ww-er-db", to: "ww-online-down", relation: "forced suspension of", basis: "Online channel suspended as a containment/response measure.", status: "confirmed", source: SRC.afpWws },
      { from: "ww-online-down", to: "ww-sales-loss", relation: "sales impact of", basis: "Woolworths' own 14 December trading update.", status: "confirmed", source: SRC.watchdogWws },
      { from: "ww-sales-loss", to: "ww-coles-shift", relation: "demand displaced to", basis: "Measured competitor sales lift during the disruption (Coles guidance; Reuters/Bloomberg). A financial loss for one organisation is not automatically a gain for another — and the two figures use different windows and measures (Woolworths' six days to 13 Dec vs Coles' fortnight 8–22 Dec), so this is not a zero-sum transfer.", status: "confirmed", source: SRC.reutersColes },
      { from: "ww-er-db", to: "ww-darkweb", relation: "claimed sale of", basis: "Seller claims only; authenticity unverified — kept as unknown, never as a confirmed consequence.", status: "open" },
      { from: "ww-er-db", to: "ww-nz-q", relation: "possible exposure of", basis: "Question raised by customer reports; unconfirmed.", status: "open" },
      { from: "ww-wave-ctx", to: "ww-origin", relation: "part of", basis: "Independent chronologies place the breach inside the Nov–Dec 2026 wave.", status: "reported", source: SRC.wikiWave },
      { from: "ww-wave-ctx", to: "ww-auspost-q", relation: "adjacent report about", basis: "Reported forum listing; not confirmed as the same origin.", status: "open" },
    ],
    timeline: [
      { at: "2026-12-04", headline: "Woolworths discloses a cyber security incident (ASX)", detail: "First disclosure. The ~14M customer records reported in the same window belong to an earlier, separate breach — kept separate here.", impact: "new-finding", source: SRC.reutersWws },
      { at: "2026-12-08", headline: "Second incident takes systems offline; 10.3M records advertised for sale", detail: "Seller claims published on a cybercrime forum; authenticity unverified — and mid-December for-sale reports referenced Australia Post, not Woolworths' database.", impact: "new-finding", source: SRC.acsmagWws },
      { at: "2026-12-14", headline: "ASX statement: ≈A$180M group sales impact, six days to 13 December", detail: "Verbatim: \"Group sales to 13 December have been negatively impacted by approximately $180 million\"; ≈A$140M of it Australian supermarkets.", impact: "confirmation", source: SRC.asxWwsDec14 },
      { at: "2026-12-16", headline: "Online shopping down until 2027", detail: "Woolworths says the online channel will remain suspended into 2027.", impact: "confirmation", source: SRC.afpWws },
      { at: "2026-12-17", headline: "Vendor trace reports: a dozen+ brand breaches traced to Yotpo Ltd", detail: "Bloomberg and ABC report a growing brand list (Kathmandu, Rip Curl, Bonds, David Jones) traced to the third-party platform. No technical link to the Woolworths database has been established — open question.", impact: "new-finding", source: SRC.bloombergYotpo },
      { at: "2026-12-22", headline: "Coles guides ≈A$360M (US$234M) uplift for 8–22 Dec", detail: "Coles' own estimate in its own window — Bloomberg's US$234M headline is the USD conversion of the same guidance, not a second record.", impact: "confirmation", source: SRC.reutersColes },
    ],
    detonatable: {
      origin: "ww-origin",
      originLabel: "Woolworths Group fulfilment & loyalty stack",
      children: [
        { id: "sim-ww-online", label: "Online order fulfilment", kind: "org", lat: -33.87, lng: 151.21, sensitivity: 0.85, pBase: 0.8, pBasis: "Documented: online shopping suspended after the December 2026 incident (AFP).", regions: ["national"], sectors: ["retail"] },
        { id: "sim-ww-loyalty", label: "Everyday Rewards loyalty platform", kind: "infrastructure", lat: -33.8, lng: 151.1, sensitivity: 0.8, pBase: 0.75, pBasis: "Documented: loyalty access restricted since disclosure (Mallory/Reuters).", regions: ["national"], sectors: ["retail"] },
        { id: "sim-ww-marketplace", label: "MyDeal marketplace sellers", kind: "org", lat: -37.81, lng: 144.96, sensitivity: 0.55, pBase: 0.5, pBasis: "Precedent: MyDeal credential compromise exposed ~2.2M users (Reuters, Oct 2022).", sectors: ["retail"], dependencies: ["marketplace sellers"] },
        { id: "sim-ww-coles", label: "Competitor demand capture (Coles)", kind: "money", lat: -37.82, lng: 144.95, sensitivity: 0.9, pBase: 0.85, pBasis: "Documented analogue: Coles guided ≈A$360M (US$234M) additional supermarket sales across 8–22 Dec 2026 (Coles guidance per Reuters; Bloomberg headline) — different window and measure from Woolworths' six-day loss, not a zero-sum transfer.", sectors: ["retail"] },
        { id: "sim-ww-produce", label: "Fresh-produce suppliers via group DCs", kind: "org", lat: -36.9, lng: 145.4, sensitivity: 0.5, pBase: 0.45, pBasis: "Modelled: order flows through group distribution centres; sensitivity judgment, not measured coupling.", regions: ["VIC"], sectors: ["retail", "agriculture"], dependencies: ["supermarket supply chain"] },
      ],
    },
  },
  {
    id: "yotpo-2026",
    name: "Yotpo vendor breach — shared third-party platform across a dozen+ brands",
    org: "Yotpo Ltd (shared vendor)",
    sector: "technology",
    status: "active",
    startedAt: "2026-12-16",
    summary:
      "A cyber attack involving the third-party loyalty/marketing platform Yotpo Ltd affected a growing list of Australian brands — Kathmandu, Rip Curl and David Jones confirmed affected via their own alerts; Bonds remains unconfirmed; more than a dozen brands traced to the vendor (Bloomberg, ABC). Vendor timeline (Bazaarvoice notice via the Guardian): unauthorised access 15–22 October 2026, business customers notified 10–11 December, access and extraction confirmed 13 December, contained 14 December; passwords and payment data were not exposed. This is the shared-infrastructure pattern: one vendor, many otherwise unrelated businesses. Each brand's affected status is listed per its own disclosure or the vendor trace; simultaneity is NOT treated as evidence of one shared attack beyond what the trace itself establishes.",
    location: { city: "Multiple brands", state: "national", lat: -31.5, lng: 145.8, approx: true },
    dependencies: ["loyalty marketing platforms", "ecommerce third-party vendors"],
    nodes: [
      {
        id: "yotpo-origin",
        label: "Yotpo Ltd — shared loyalty/marketing vendor",
        kind: "infrastructure",
        status: "confirmed",
        order: 0,
        // National vendor: the brands it reached span the country, so the
        // pin is an approximate inland anchor — flagged approx, never a
        // misleadingly precise (or ocean) position.
        lat: -31.5,
        lng: 145.8,
        approx: true,
        dependencies: ["loyalty marketing platforms"],
        evidence: [
          { statement: "Hacks of more than a dozen Australian businesses traced to third-party service provider Yotpo Ltd.", kind: "reported", source: SRC.bloombergYotpo },
          { statement: "ABC: a cyber attack involving the third-party marketing platform affected a growing list of brands.", kind: "reported", source: SRC.abcYotpo },
          { statement: "Bazaarvoice's notice (via the Guardian): unauthorised access to the Yotpo environment between 15–22 October 2026; business customers notified 10–11 December; access and extraction confirmed 13 December; contained 14 December. Passwords and payment data were not exposed.", kind: "reported", source: SRC.guardianYotpo },
        ],
        openQuestions: [
          "Which specific data sets did the vendor hold per brand, and what was exfiltrated per brand?",
        ],
      },
      {
        id: "yotpo-kathmandu",
        label: "Kathmandu",
        kind: "org",
        status: "confirmed",
        order: 1,
        lat: -37.81,
        lng: 144.96,
        sectors: ["retail"],
        evidence: [
          { statement: "Named by ABC among the brands affected by the Yotpo platform attack; the brand's own statement says card/banking details and shipping/billing addresses were NOT accessed.", kind: "reported", source: SRC.abcYotpo },
        ],
      },
      {
        id: "yotpo-ripcurl",
        label: "Rip Curl",
        kind: "org",
        status: "confirmed",
        order: 1,
        lat: -38.34,
        lng: 144.32,
        sectors: ["retail"],
        evidence: [
          { statement: "Named by ABC among the brands affected by the Yotpo platform attack; the brand's own statement says card/banking details and shipping/billing addresses were NOT accessed.", kind: "reported", source: SRC.abcYotpo },
        ],
      },
      {
        id: "yotpo-bonds",
        label: "Bonds — unconfirmed",
        kind: "org",
        status: "unknown",
        order: 1,
        lat: -33.87,
        lng: 151.21,
        sectors: ["retail"],
        evidence: [
          { statement: "Bonds has been referenced in social-media discussion of the vendor breach, but no reachable outlet, brand statement or vendor notice confirms it is affected as of 27 December 2026.", kind: "open-question", source: { name: "Unresolved — monitoring", url: "", date: "2026-12-27" } },
        ],
        openQuestions: [
          "Is Bonds actually affected by the Yotpo vendor breach, and on what evidence?",
        ],
      },
      {
        id: "yotpo-dj",
        label: "David Jones",
        kind: "org",
        status: "confirmed",
        order: 1,
        lat: -37.81,
        lng: 144.96,
        sectors: ["retail"],
        evidence: [
          { statement: "David Jones is among the Australian retailers that named Yotpo in customer alerts about the breach.", kind: "reported", source: SRC.sbsYotpo },
        ],
      },
    ],
    edges: [
      { from: "yotpo-origin", to: "yotpo-kathmandu", relation: "vendor data of", basis: "Brand named as affected; brand statement on what was not accessed (ABC).", status: "reported", source: SRC.abcYotpo },
      { from: "yotpo-origin", to: "yotpo-ripcurl", relation: "vendor data of", basis: "Brand named as affected; brand statement on what was not accessed (ABC).", status: "reported", source: SRC.abcYotpo },
      { from: "yotpo-origin", to: "yotpo-bonds", relation: "vendor data of?", basis: "Referenced in discussion of the vendor trace; no brand-side or independent confirmation as of 27 Dec 2026 — kept as an open question, not a fact.", status: "open" },
      { from: "yotpo-origin", to: "yotpo-dj", relation: "vendor data of", basis: "Among the retailers naming Yotpo in customer alerts (SBS).", status: "reported", source: SRC.sbsYotpo },
      { from: "yotpo-origin", to: "ww-er-db", relation: "same vendor? UNSHOWN LINK — investigated, not established", basis: "Evidence gate: Woolworths has not named the vendor for its database breach; the vendor trace covers a dozen+ OTHER brands. No technical evidence of a link exists yet — carried as an open question, never as an edge of fact.", status: "open" },
    ],
    timeline: [
      { at: "2026-12-16", headline: "ABC: Yotpo platform attack hits major retailers", detail: "Growing brand list — Kathmandu and Rip Curl confirmed affected; Bonds remains unconfirmed.", impact: "new-finding", source: SRC.abcYotpo },
      { at: "2026-12-22", headline: "Vendor timeline established: access 15–22 October 2026", detail: "Bazaarvoice notice via the Guardian: unauthorised access window, notification 10–11 Dec, extraction confirmed 13 Dec, contained 14 Dec; passwords/payment data not exposed.", impact: "confirmation", source: SRC.guardianYotpo },
      { at: "2026-12-17", headline: "Bloomberg: more than a dozen brands traced to Yotpo Ltd", detail: "Hacks traced to the obscure third-party service provider.", impact: "confirmation", source: SRC.bloombergYotpo },
      { at: "2026-12-25", headline: "Wave retrospectives describe vendor blast radius", detail: "Analyses describe one vendor breach reaching dozens of retailers.", impact: "confirmation", source: SRC.picusWave },
    ],
    detonatable: {
      origin: "yotpo-origin",
      originLabel: "Shared loyalty/marketing vendor (Yotpo)",
      children: [
        { id: "sim-yotpo-brands", label: "Additional brands on the platform", kind: "org", lat: -30.5, lng: 149.0, sensitivity: 0.7, pBase: 0.6, pBasis: "Documented: the same vendor reached more than a dozen brands (Bloomberg).", regions: ["national"], sectors: ["retail"] },
        { id: "sim-yotpo-consumers", label: "Consumers — cross-brand phishing exposure", kind: "region", lat: -33.87, lng: 151.21, sensitivity: 0.6, pBase: 0.55, pBasis: "Modelled: loyalty data enables credible cross-brand phishing; sensitivity judgment.", regions: ["national"] },
      ],
    },
  },
  {
    id: "medibank-2022",
    name: "Medibank ransomware & data theft — 9.7M Australians",
    org: "Medibank Private",
    sector: "health",
    status: "resolving",
    startedAt: "2022-10-12",
    summary:
      "Ransomware attack detected 12 October 2022; sensitive health records of 9.7 million current and former customers stolen and later published in instalments on the dark web after the ransom was refused. Share price fell 18.1% intraday (≈A$1.8B of market value shed on the disclosure per the AFR; ABC measured ≈A$1.6B across the first week). Consequences kept resolving for years: APRA's A$250M additional capital requirement (Oct 2023), OAIC civil penalty proceedings (June 2024), ASD sanctions on the associated bulletproof-hosting operator (2025) — and consolidated class actions remain before the Supreme Court of Victoria with NO settlement as of 27 December 2026.",
    location: { city: "Melbourne, VIC", state: "VIC", lat: -37.84, lng: 144.95 },
    soci: "Regulatory context: the breach drove enforcement under the Privacy Act; SOCI-level obligations for critical data holders are statutory context, not a finding.",
    dependencies: ["health insurance", "customer data trust"],
    nodes: [
      {
        id: "mb-origin",
        label: "Medibank Private",
        kind: "org",
        status: "confirmed",
        order: 0,
        lat: -37.84,
        lng: 144.95,
        sectors: ["health"],
        regions: ["national"],
        evidence: [
          { statement: "Ransomware attack on Medibank Private in October 2022 put 9.7 million people at risk of exploitation and fraud.", kind: "confirmed", source: SRC.qldMedibank },
        ],
      },
      {
        id: "mb-9m7",
        label: "9.7 million Australians' privacy interfered with",
        kind: "industry",
        status: "confirmed",
        order: 1,
        lat: -37.84,
        lng: 144.95,
        sectors: ["health"],
        evidence: [
          { statement: "OAIC: from March 2021 to October 2022 Medibank seriously interfered with the privacy of 9.7 million Australians by failing to take reasonable steps.", kind: "confirmed", source: SRC.oaicMedibank },
        ],
        metrics: [{ label: "Australians affected", value: "9,700,000", source: SRC.oaicMedibank }],
      },
      {
        id: "mb-darkweb",
        label: "Health records published on the dark web",
        kind: "org",
        status: "confirmed",
        order: 2,
        lat: -33.87,
        lng: 151.21,
        sectors: ["health"],
        evidence: [
          { statement: "9 November – 1 December 2022: the threat actor published customer data on dark-web sites in instalments after Medibank refused the ransom.", kind: "confirmed", source: SRC.oaicMedibankTimeline },
          { statement: "9 November: hackers published a segment of customer data on the dark web.", kind: "reported", source: SRC.upguardMedibank },
        ],
      },
      {
        id: "mb-shares",
        label: "Share price −18.1% intraday; ≈A$1.8B shed on the disclosure",
        kind: "money",
        status: "confirmed",
        order: 1,
        lat: -37.84,
        lng: 144.95,
        sectors: ["health"],
        evidence: [
          { statement: "Share price dropped 18.1% on Wednesday afternoon to $2.87, its lowest since April 2021 (26 October 2022).", kind: "confirmed", source: SRC.abcMedibank },
          { statement: "AFR, same day: \"Medibank sheds $1.8b as every member's data accessed\" — the insurer's shares sank more than 18 per cent to close at $2.87.", kind: "reported", source: SRC.afrMedibank },
        ],
        metrics: [
          { label: "Intraday fall (26 Oct 2022)", value: "−18.1%", source: SRC.abcMedibank },
          { label: "Market value shed on the data-access disclosure (AFR)", value: "≈A$1.8B", source: SRC.afrMedibank },
          { label: "Market value drop across the first week (ABC)", value: "≈A$1.6B", source: SRC.abcMedibank },
        ],
      },
      {
        id: "mb-oaic",
        label: "OAIC civil penalty proceedings (Jun 2024)",
        kind: "regulator",
        status: "confirmed",
        order: 2,
        lat: -35.28,
        lng: 149.13,
        evidence: [
          { statement: "5 June 2024: the Australian Information Commissioner commenced civil penalty proceedings in the Federal Court against Medibank.", kind: "confirmed", source: SRC.oaicMedibank },
        ],
      },
      {
        id: "mb-settlement",
        label: "Class actions before the courts — NO settlement as of 27 Dec 2026",
        kind: "money",
        status: "confirmed",
        order: 2,
        lat: -37.84,
        lng: 144.95,
        sectors: ["health"],
        evidence: [
          { statement: "Consolidated shareholder and consumer representative actions against Medibank are before the Supreme Court of Victoria (mediation was ordered, Medibank is defending); no settlement has been reached.", kind: "confirmed", source: SRC.supremeCourtMedibank },
          { statement: "The OAIC civil penalty proceeding continues separately; as of late 2026 there is no settlement and no claims process.", kind: "reported", source: SRC.capitalBriefMedibank },
        ],
        metrics: [
          { label: "Class action settlement", value: "None — before the courts as of 27 Dec 2026", source: SRC.supremeCourtMedibank },
          { label: "APRA additional capital requirement (Oct 2023) — not a settlement", value: "A$250M", source: SRC.cyberdailyMedibank },
        ],
      },
      {
        id: "mb-sanctions",
        label: "ASD sanctions on ZServers (2025)",
        kind: "regulator",
        status: "confirmed",
        order: 3,
        lat: -35.28,
        lng: 149.13,
        evidence: [
          { statement: "Sanctions were imposed for the role in the Medibank breach, making it a criminal offence to provide assets to ZServers.", kind: "reported", source: SRC.asdActr },
        ],
      },
    ],
    edges: [
      { from: "mb-origin", to: "mb-9m7", relation: "privacy impact on", basis: "OAIC pleaded findings.", status: "confirmed", source: SRC.oaicMedibank },
      { from: "mb-origin", to: "mb-darkweb", relation: "data published from", basis: "OAIC timeline; publication followed refused ransom.", status: "confirmed", source: SRC.oaicMedibankTimeline },
      { from: "mb-origin", to: "mb-shares", relation: "market reaction to", basis: "ASX trading in the fortnight after disclosure.", status: "confirmed", source: SRC.abcMedibank },
      { from: "mb-9m7", to: "mb-oaic", relation: "regulatory response to", basis: "OAIC proceedings rest on the alleged privacy interference.", status: "confirmed", source: SRC.oaicMedibank },
      { from: "mb-9m7", to: "mb-settlement", relation: "litigation over", basis: "The consolidated class actions are the private-law consequence of the same privacy interference — still before the courts, no settlement as of 27 Dec 2026.", status: "reported", source: SRC.supremeCourtMedibank },
      { from: "mb-oaic", to: "mb-sanctions", relation: "attribution → sanctions", basis: "Government sanctions target the operator associated with the breach.", status: "reported", source: SRC.asdActr },
    ],
    timeline: [
      { at: "2022-10-12", headline: "Suspicious activity detected", detail: "Suspicious activity detected and reported to Medibank's CEO.", impact: "new-finding", source: SRC.upguardMedibank },
      { at: "2022-10-25", headline: "Shares fall 18.1%; ≈A$1.8B shed on the disclosure", detail: "AFR: market value sheds $1.8b as every member's data accessed; ABC measures ≈A$1.6B across the first week.", impact: "confirmation", source: SRC.afrMedibank },
      { at: "2022-11-09", headline: "Dark-web publication begins", detail: "First segment of customer data published after the ransom was refused.", impact: "new-finding", source: SRC.upguardMedibank },
      { at: "2022-12-01", headline: "Publication window closes", detail: "OAIC timeline: data published on dark-web sites 9 November – 1 December 2022.", impact: "confirmation", source: SRC.oaicMedibankTimeline },
      { at: "2023-10-03", headline: "APRA imposes A$250M additional capital requirement", detail: "Prudential response to the breach — a capital requirement, not a settlement.", impact: "new-finding", source: SRC.cyberdailyMedibank },
      { at: "2024-06-05", headline: "OAIC commences civil penalty proceedings", detail: "Federal Court proceedings alleging serious privacy interference for 9.7M Australians.", impact: "new-finding", source: SRC.oaicMedibank },
      { at: "2025-03", headline: "Consolidated class actions proceed; mediation ordered", detail: "Supreme Court of Victoria group proceedings: mediation ordered by 31 March 2025; Medibank defending. No settlement as of 27 December 2026.", impact: "correction", source: SRC.supremeCourtMedibank },
      { at: "2025-10-14", headline: "Sanctions on ZServers reported", detail: "ASD annual report records sanctions for the role in the breach.", impact: "confirmation", source: SRC.asdActr },
    ],
    detonatable: {
      origin: "mb-origin",
      originLabel: "Health insurer claims & member data stack",
      children: [
        { id: "sim-mb-members", label: "Member trust & retention", kind: "money", lat: -37.84, lng: 144.95, sensitivity: 0.75, pBase: 0.65, pBasis: "Documented analogue: share fall of 18.1% and ≈A$1.8B shed on the disclosure followed (AFR/ABC).", sectors: ["health"] },
        { id: "sim-mb-health-sector", label: "Health-sector data handling review", kind: "regulator", lat: -35.28, lng: 149.13, sensitivity: 0.6, pBase: 0.5, pBasis: "Documented analogue: OAIC penalty proceedings followed (OAIC, Jun 2024).", sectors: ["health"] },
      ],
    },
  },
  {
    id: "optus-2022",
    name: "Optus customer data breach — ~9.5–10M Australians",
    org: "Optus",
    sector: "telecommunications",
    status: "resolving",
    startedAt: "2022-09",
    summary:
      "Data attached to up to 10 million customers was stolen in September 2022 (the regulator later pleaded the figure as about 9.5 million Australians). Governments required licence and passport replacement at Optus' cost; the carrier earmarked A$140M for customer remediation; and in August 2025 the OAIC commenced civil penalty proceedings alleging inadequate risk management.",
    location: { city: "Macquarie Park, NSW", state: "NSW", lat: -33.79, lng: 151.14 },
    dependencies: ["telecommunications", "identity documents", "customer data trust"],
    nodes: [
      {
        id: "opt-origin",
        label: "Optus",
        kind: "org",
        status: "confirmed",
        order: 0,
        lat: -33.79,
        lng: 151.14,
        sectors: ["telecommunications"],
        regions: ["national"],
        evidence: [
          { statement: "The theft of data attached to 10 million customers was reported in September 2022; Optus advised up to 10 million customers were affected.", kind: "confirmed", source: SRC.reutersOptus },
        ],
      },
      {
        id: "opt-9m5",
        label: "≈9.5M Australians (regulator's pleaded figure)",
        kind: "industry",
        status: "confirmed",
        order: 1,
        lat: -33.79,
        lng: 151.14,
        sectors: ["telecommunications"],
        evidence: [
          { statement: "The OAIC's August 2025 proceedings allege Optus seriously interfered with the privacy of about 9.5 million Australians.", kind: "confirmed", source: SRC.oaicOptus },
        ],
        metrics: [{ label: "Australians affected (pleaded)", value: "≈9,500,000", source: SRC.oaicOptus }],
      },
      {
        id: "opt-licences",
        label: "Licence & passport replacements at Optus' cost",
        kind: "regulator",
        status: "confirmed",
        order: 1,
        lat: -35.28,
        lng: 149.13,
        regions: ["national"],
        evidence: [
          { statement: "Australia told Optus to pay the cost of replacing passports and drivers licences of affected customers.", kind: "confirmed", source: SRC.reutersOptus },
          { statement: "NSW: Optus will pay the $29 fee to reissue licences; other states waived or reduced replacement fees.", kind: "confirmed", source: SRC.abcOptus },
        ],
      },
      {
        id: "opt-140m",
        label: "A$140M remediation provision",
        kind: "money",
        status: "confirmed",
        order: 2,
        lat: -33.79,
        lng: 151.14,
        sectors: ["telecommunications"],
        evidence: [
          { statement: "Optus set aside A$140 million as an exceptional expense for a customer remediation programme.", kind: "confirmed", source: SRC.computerweeklyOptus },
        ],
        metrics: [{ label: "Remediation provision", value: "A$140M", source: SRC.computerweeklyOptus }],
      },
      {
        id: "opt-oaic",
        label: "OAIC civil penalty proceedings (Aug 2025)",
        kind: "regulator",
        status: "confirmed",
        order: 2,
        lat: -35.28,
        lng: 149.13,
        evidence: [
          { statement: "8 August 2025: the Australian Information Commissioner commenced civil penalty proceedings against Optus, alleging failure to adequately manage cybersecurity and information-security risk.", kind: "confirmed", source: SRC.oaicOptus },
        ],
      },
    ],
    edges: [
      { from: "opt-origin", to: "opt-9m5", relation: "privacy impact on", basis: "Regulator's pleaded figure; contemporaneous reporting said data attached to 10M customers.", status: "confirmed", source: SRC.oaicOptus },
      { from: "opt-9m5", to: "opt-licences", relation: "ID-document replacement for", basis: "Government directives on licence/passport reissue.", status: "confirmed", source: SRC.reutersOptus },
      { from: "opt-9m5", to: "opt-140m", relation: "remediation provision for", basis: "Carrier's exceptional expense.", status: "confirmed", source: SRC.computerweeklyOptus },
      { from: "opt-9m5", to: "opt-oaic", relation: "regulatory response to", basis: "OAIC proceedings.", status: "confirmed", source: SRC.oaicOptus },
    ],
    timeline: [
      { at: "2022-09", headline: "Breach disclosed (September 2022)", detail: "Data attached to up to 10 million customers reported stolen.", impact: "new-finding", source: SRC.reutersOptus },
      { at: "2022-09-27", headline: "Optus to pay licence reissue costs", detail: "Ministers direct that replacement fees be paid by Optus; states waive the standard fee for affected customers.", impact: "new-finding", source: SRC.abcOptus },
      { at: "2022-11-10", headline: "A$140M remediation provision", detail: "Exceptional expense for the customer remediation programme.", impact: "confirmation", source: SRC.computerweeklyOptus },
      { at: "2025-08-08", headline: "OAIC commences civil penalty proceedings", detail: "Alleged serious privacy interference for ~9.5M Australians.", impact: "new-finding", source: SRC.oaicOptus },
    ],
    detonatable: {
      origin: "opt-origin",
      originLabel: "Telco identity & customer data stack",
      children: [
        { id: "sim-opt-id", label: "National ID-document replacement burden", kind: "regulator", lat: -35.28, lng: 149.13, sensitivity: 0.8, pBase: 0.75, pBasis: "Documented analogue: mass licence/passport reissue ordered at carrier cost (Reuters).", regions: ["national"] },
        { id: "sim-opt-scam", label: "Scam/phishing wave against affected customers", kind: "region", lat: -33.87, lng: 151.21, sensitivity: 0.7, pBase: 0.6, pBasis: "Modelled: leaked contact + identity data is directly scam-usable; sensitivity judgment.", regions: ["national"] },
      ],
    },
  },
  {
    id: "dpworld-2023",
    name: "DP World Australia — four container ports offline",
    org: "DP World Australia",
    sector: "logistics",
    status: "contained",
    startedAt: "2023-11-10",
    summary:
      "A cyber attack disconnected DP World Australia's four container terminals — Sydney (Botany), Melbourne, Brisbane and Fremantle — from the internet on 10–13 November 2023, halting port operations and creating a backlog of 30,137 containers, cleared by 20 November, ten days after detection. Operations resumed 13 November. The incident is the documented analogue used by Cascade's port-disruption simulations.",
    location: { city: "Four ports", state: "multi", lat: -32.83, lng: 141.23, approx: true },
    soci: "Statutory context: maritime ports are critical infrastructure under Australia's Security of Critical Infrastructure Act framework; stated as context, not as a finding about this incident.",
    dependencies: ["container ports", "freight & logistics", "supermarket supply chain"],
    nodes: [
      {
        id: "dpw-origin",
        label: "DP World Australia",
        kind: "org",
        status: "confirmed",
        order: 0,
        // Multi-site operator: the pin is the centroid of the four named
        // terminals, flagged approx — the terminals themselves carry exact
        // positions on their own nodes.
        lat: -32.83,
        lng: 141.23,
        approx: true,
        sectors: ["logistics"],
        evidence: [
          { statement: "DP World Australia disconnected its ports from the internet to prevent ongoing unauthorised access after the attack.", kind: "confirmed", source: SRC.asisDpworld },
        ],
      },
      { id: "dpw-botany", label: "Port Botany (Sydney)", kind: "infrastructure", status: "confirmed", order: 1, lat: -33.97, lng: 151.22, regions: ["NSW"], sectors: ["logistics"], evidence: [{ statement: "One of the four DP World container terminals disconnected after the attack.", kind: "confirmed", source: SRC.asisDpworld }] },
      { id: "dpw-melbourne", label: "Port of Melbourne terminal", kind: "infrastructure", status: "confirmed", order: 1, lat: -37.84, lng: 144.91, regions: ["VIC"], sectors: ["logistics"], evidence: [{ statement: "One of the four DP World container terminals disconnected after the attack.", kind: "confirmed", source: SRC.asisDpworld }] },
      { id: "dpw-brisbane", label: "Brisbane (Fisherman Islands)", kind: "infrastructure", status: "confirmed", order: 1, lat: -27.38, lng: 153.15, regions: ["QLD"], sectors: ["logistics"], evidence: [{ statement: "One of the four DP World container terminals disconnected after the attack.", kind: "confirmed", source: SRC.asisDpworld }] },
      { id: "dpw-fremantle", label: "Fremantle", kind: "infrastructure", status: "confirmed", order: 1, lat: -32.05, lng: 115.75, regions: ["WA"], sectors: ["logistics"], evidence: [{ statement: "One of the four DP World container terminals disconnected after the attack.", kind: "confirmed", source: SRC.asisDpworld }] },
      {
        id: "dpw-backlog",
        label: "30,137-container backlog cleared by 20 Nov",
        kind: "money",
        status: "confirmed",
        order: 2,
        // A backlog spread across four ports: approximate aggregate anchor,
        // flagged approx like the origin.
        lat: -32.83,
        lng: 141.23,
        approx: true,
        sectors: ["logistics"],
        evidence: [
          { statement: "DP World Australia cleared 100% of the backlog, comprising some 30,137 containers, by 20 November — ten days after detection.", kind: "confirmed", source: SRC.dpworldStatement },
          { statement: "Backlog of ~30,000 containers piled up at ports across Australia as operations resumed.", kind: "reported", source: SRC.insJournalDpworld },
        ],
        metrics: [{ label: "Container backlog", value: "30,137", source: SRC.dpworldStatement }],
      },
      {
        id: "dpw-resume",
        label: "Operations resumed 13 November",
        kind: "org",
        status: "confirmed",
        order: 1,
        lat: -32.0,
        lng: 135.0,
        sectors: ["logistics"],
        evidence: [
          { statement: "Operations resumed on Monday 13 November with a backlog the press put at roughly 30,000 containers.", kind: "reported", source: SRC.pcaDpworld },
        ],
      },
      {
        id: "dpw-trucks",
        label: "Trucking & freight paralysis (modelled)",
        kind: "industry",
        status: "modelled",
        order: 2,
        lat: -32.0,
        lng: 135.0,
        regions: ["NSW", "VIC", "QLD", "WA"],
        sectors: ["logistics"],
        evidence: [
          { statement: "Truck movements at the four terminals stopped while systems were offline — modelled here as the mechanism behind the measured backlog, not as an independently quantified loss.", kind: "open-question", source: { name: "Modelled mechanism", url: "", date: "2023-11-13" } },
        ],
        assumptions: ["Modelled mechanism: the truck-movement halt is the physical counterpart of the measured container backlog (30,137); per-truck losses were not sourced, so no per-truck figure is claimed."],
      },
      {
        id: "dpw-retail-q",
        label: "Retailer import-chain exposure — unresolved",
        kind: "industry",
        status: "unknown",
        order: 3,
        lat: -30.0,
        lng: 140.0,
        regions: ["national"],
        sectors: ["retail", "logistics"],
        evidence: [
          { statement: "Which retailers' Christmas import chains absorbed measurable delay from the halt was not quantified in available reporting.", kind: "open-question", source: { name: "Unresolved — monitoring", url: "", date: "2023-11-30" } },
        ],
        openQuestions: ["Quantify per-retailer delay from the Nov 2023 halt using port throughput data."],
      },
    ],
    edges: [
      { from: "dpw-origin", to: "dpw-botany", relation: "operates", basis: "DP World Australia operates four container terminals.", status: "confirmed", source: SRC.asisDpworld },
      { from: "dpw-origin", to: "dpw-melbourne", relation: "operates", basis: "DP World Australia operates four container terminals.", status: "confirmed", source: SRC.asisDpworld },
      { from: "dpw-origin", to: "dpw-brisbane", relation: "operates", basis: "DP World Australia operates four container terminals.", status: "confirmed", source: SRC.asisDpworld },
      { from: "dpw-origin", to: "dpw-fremantle", relation: "operates", basis: "DP World Australia operates four container terminals.", status: "confirmed", source: SRC.asisDpworld },
      { from: "dpw-origin", to: "dpw-resume", relation: "resumed operations", basis: "Reported resumption date.", status: "reported", source: SRC.pcaDpworld },
      { from: "dpw-resume", to: "dpw-backlog", relation: "backlog measured after", basis: "Official statement: 30,137 containers cleared by 20 November.", status: "confirmed", source: SRC.dpworldStatement },
      { from: "dpw-origin", to: "dpw-trucks", relation: "halt propagates to", basis: "Modelled mechanism behind the measured backlog; assumptions attached.", status: "modelled" },
      { from: "dpw-backlog", to: "dpw-retail-q", relation: "downstream exposure — unresolved", basis: "Open question, not an established consequence.", status: "open" },
    ],
    timeline: [
      { at: "2023-11-10", headline: "Attack detected; ports disconnected from the internet", detail: "DP World disconnected its Australian terminals to prevent ongoing unauthorised access.", impact: "new-finding", source: SRC.asisDpworld },
      { at: "2023-11-13", headline: "Operations resumed", detail: "Terminal operations resumed with the backlog building.", impact: "confirmation", source: SRC.pcaDpworld },
      { at: "2023-11-20", headline: "30,137-container backlog cleared", detail: "Full backlog cleared ten days after detection.", impact: "confirmation", source: SRC.dpworldStatement },
      { at: "2023-11-28", headline: "Official statement confirms the clearance", detail: "DP World Australia media statement puts the cleared backlog at some 30,137 containers.", impact: "confirmation", source: SRC.dpworldStatement },
    ],
    detonatable: {
      origin: "dpw-origin",
      originLabel: "DP World four-terminal operations",
      children: [
        { id: "sim-dpw-trucking", label: "Trucking & freight operators", kind: "industry", lat: -33.9, lng: 151.1, sensitivity: 0.85, pBase: 0.75, pBasis: "Documented analogue: terminals offline produced a 30,137-container backlog (DP World).", regions: ["NSW", "VIC", "QLD", "WA"], sectors: ["logistics"] },
        { id: "sim-dpw-retail", label: "Retail replenishment chains", kind: "org", lat: -37.84, lng: 144.91, sensitivity: 0.7, pBase: 0.6, pBasis: "Documented analogue: port halt preceded a measured 30k-container backlog affecting import chains.", regions: ["VIC", "NSW"], sectors: ["retail"], dependencies: ["supermarket supply chain"] },
        { id: "sim-dpw-agri", label: "Agricultural exporters", kind: "org", lat: -32.9, lng: 117.2, sensitivity: 0.5, pBase: 0.45, pBasis: "Modelled: export windows missed during terminal outages; sensitivity judgment.", regions: ["WA"], sectors: ["agriculture"] },
        { id: "sim-dpw-forwarders", label: "Freight forwarders & customs brokers", kind: "industry", lat: -27.38, lng: 153.15, sensitivity: 0.8, pBase: 0.7, pBasis: "Documented analogue: systems offline halted booking/clearance workflows at all four terminals.", regions: ["QLD", "NSW"], sectors: ["logistics"] },
      ],
    },
  },
  {
    id: "mydeal-2022",
    name: "MyDeal (Woolworths marketplace) — compromised credential, ~2.2M users",
    org: "MyDeal.com.au",
    sector: "retail",
    status: "contained",
    startedAt: "2022-10-14",
    summary:
      "Woolworths' marketplace unit MyDeal disclosed in October 2022 that a compromised user credential was used to access its systems, exposing data of nearly 2.2 million users. No payment details, passwords or passport/driver-licence IDs were exposed per the company. The precedent matters to Cascade: a third-party-style credential compromise inside a retailer's marketplace reaches millions of records without touching the parent's core systems.",
    location: { city: "Melbourne, VIC", state: "VIC", lat: -37.81, lng: 144.96 },
    dependencies: ["online retail", "marketplace sellers"],
    nodes: [
      {
        id: "md-origin",
        label: "MyDeal.com.au",
        kind: "org",
        status: "confirmed",
        order: 0,
        lat: -37.81,
        lng: 144.96,
        sectors: ["retail"],
        regions: ["national"],
        dependencies: ["marketplace sellers", "online retail"],
        evidence: [
          { statement: "A compromised user credential was used to access MyDeal systems, exposing data of nearly 2.2 million users.", kind: "confirmed", source: SRC.reutersMydeal },
          { statement: "Woolworths Group's own media release confirms the credential compromise and the exposure scope.", kind: "confirmed", source: SRC.wwGroupMydeal },
          { statement: "No payment details, account passwords, or passport/driver's licence IDs were exposed, according to MyDeal.", kind: "reported", source: SRC.bitdefenderMydeal },
        ],
        metrics: [{ label: "Users exposed", value: "≈2,200,000", source: SRC.reutersMydeal }],
      },
    ],
    edges: [
      { from: "md-origin", to: "ww-origin", relation: "historical precedent for", basis: "Same group, earlier marketplace-side compromise — pattern evidence, not a technical link between the two incidents.", status: "reported", source: SRC.reutersMydeal },
    ],
    timeline: [
      { at: "2022-10-14", headline: "MyDeal discloses ~2.2M users' data exposed", detail: "Compromised user credential used to access systems.", impact: "new-finding", source: SRC.reutersMydeal },
    ],
  },
];

/** Hypothetical disruption targets from the prototype (simulation-only —
 *  never presented as real incidents). */
export const SIM_TARGETS: Detonatable[] = [
  {
    origin: "sim-target-aws-sydney",
    originLabel: "AWS Sydney (ap-southeast-2) — HYPOTHETICAL",
    children: [
      { id: "sim-aws-banks", label: "Banking & payments apps", kind: "org", lat: -33.87, lng: 151.21, sensitivity: 0.75, pBase: 0.65, pBasis: "Analogue: a 2016 AWS Sydney power event degraded EC2/EBS across the region for hours (ZDNet).", regions: ["national"], sectors: ["finance"] },
      { id: "sim-aws-gov", label: "Government digital services", kind: "regulator", lat: -35.28, lng: 149.13, sensitivity: 0.6, pBase: 0.5, pBasis: "Modelled: state/federal services host in ap-southeast-2; sensitivity judgment.", regions: ["national"] },
      { id: "sim-aws-retail", label: "Online retail & logistics platforms", kind: "org", lat: -37.81, lng: 144.96, sensitivity: 0.7, pBase: 0.6, pBasis: "Modelled on documented cloud-outage coupling; sensitivity judgment.", regions: ["national"], sectors: ["retail", "logistics"] },
      { id: "sim-aws-media", label: "Media & streaming", kind: "industry", lat: -33.87, lng: 151.21, sensitivity: 0.5, pBase: 0.4, pBasis: "Modelled: CDN origin coupling; sensitivity judgment.", regions: ["national"] },
      { id: "sim-aws-saas", label: "Enterprise SaaS hosting", kind: "infrastructure", lat: -37.81, lng: 144.96, sensitivity: 0.65, pBase: 0.55, pBasis: "Modelled: regional tenancy concentration; sensitivity judgment.", regions: ["national"], sectors: ["technology"] },
      { id: "sim-aws-isp", label: "ISP/CDN transit customers", kind: "infrastructure", lat: -27.47, lng: 153.03, sensitivity: 0.4, pBase: 0.35, pBasis: "Modelled: partial-route coupling; sensitivity judgment.", regions: ["QLD", "NSW"] },
    ],
  },
  {
    origin: "sim-target-port-melbourne",
    originLabel: "Port of Melbourne — HYPOTHETICAL",
    children: [
      { id: "sim-pom-retail", label: "Supermarket replenishment (VIC)", kind: "org", lat: -37.81, lng: 144.96, sensitivity: 0.65, pBase: 0.55, pBasis: "Analogue: DP World 2023 halt produced a 30,137-container backlog (DP World statement).", regions: ["VIC"], sectors: ["retail"], dependencies: ["supermarket supply chain"] },
      { id: "sim-pom-construction", label: "Construction & building materials", kind: "industry", lat: -37.9, lng: 144.7, sensitivity: 0.6, pBase: 0.5, pBasis: "Modelled: bulk import dependence; sensitivity judgment.", regions: ["VIC"] },
      { id: "sim-pom-auto", label: "Automotive & machinery imports", kind: "industry", lat: -38.1, lng: 144.5, sensitivity: 0.5, pBase: 0.4, pBasis: "Modelled: ro-ro terminal dependence; sensitivity judgment.", regions: ["VIC"] },
      { id: "sim-pom-agri", label: "Agricultural exports", kind: "org", lat: -38.34, lng: 143.6, sensitivity: 0.45, pBase: 0.4, pBasis: "Modelled: export-window risk; sensitivity judgment.", regions: ["VIC"], sectors: ["agriculture"] },
      { id: "sim-pom-empty", label: "Empty-container repositioning", kind: "infrastructure", lat: -37.84, lng: 144.91, sensitivity: 0.5, pBase: 0.45, pBasis: "Modelled: equipment-availability cascade; sensitivity judgment.", regions: ["VIC"], sectors: ["logistics"] },
    ],
  },
];

/** Calibration backtest — analogue-derived probabilities scored against
 *  documented outcomes. Labelled as backtest, NOT as predictions the live
 *  system issued (nothing here is fabricated provenance). */
export const BACKTEST_PREDICTIONS: BacktestPrediction[] = [
  {
    incidentId: "medibank-2022",
    question: "Will the Medibank class action settle by end-2026?",
    p: 0.6,
    issuedAt: "2023-06-01",
    horizon: "3.5 years",
    basis: "Analogue base rate: large Australian data-breach class actions have historically settled rather than run to judgment.",
    outcome: "incorrect",
    outcomeSource: SRC.supremeCourtMedibank,
  },
  {
    incidentId: "optus-2022",
    question: "Will the regulator commence civil penalty proceedings over the Optus breach?",
    p: 0.7,
    issuedAt: "2024-06-01",
    horizon: "14 months",
    basis: "Enforcement posture after the Medibank proceedings (June 2024) made regulatory action the base case.",
    outcome: "correct",
    outcomeSource: SRC.oaicOptus,
  },
  {
    incidentId: "dpworld-2023",
    question: "Will the container backlog clear within 14 days of operations resuming?",
    p: 0.55,
    issuedAt: "2023-11-13",
    horizon: "14 days",
    basis: "Analogue: comparable single-operator port outages have cleared inside a fortnight; uncertain throughput ramp.",
    outcome: "correct",
    outcomeSource: SRC.dpworldStatement,
  },
];

export function incidentById(id: string): Incident | undefined {
  return INCIDENTS.find((i) => i.id === id);
}

/** The live-read enrichment targets: which organisation domains the API
 *  probes with the fleet's own registered miners (DNS + TLS) when live=1. */
export const LIVE_READ_TARGETS: { incidentId: string; nodeId: string; domain: string; reason: string }[] = [
  { incidentId: "woolworths-2026", nodeId: "ww-origin", domain: "woolworths.com.au", reason: "Is the organisation's own storefront/rewards surface reachable and correctly certificated while the outage continues?" },
  { incidentId: "yotpo-2026", nodeId: "yotpo-origin", domain: "yotpo.com", reason: "Is the shared vendor's platform reachable from Australia during the incident window?" },
  { incidentId: "medibank-2022", nodeId: "mb-origin", domain: "medibank.com.au", reason: "Post-incident infrastructure health of the affected organisation." },
  { incidentId: "optus-2022", nodeId: "opt-origin", domain: "optus.com.au", reason: "Post-incident infrastructure health of the affected organisation." },
  { incidentId: "dpworld-2023", nodeId: "dpw-origin", domain: "dpworld.com.au", reason: "Post-incident infrastructure health of the affected operator." },
];

/** The live share-reaction targets: ASX-listed organisations whose ticker
 *  the Evidence tab quotes live through the stock specialist (keyless Yahoo
 *  chart read, exchange-suffixed symbols). Only certain listings — WOW.AX
 *  and MPL.AX verified live on Yahoo (currency AUD, exchange ASX) on
 *  2026-12-27; DP World Australia is delisted and Yotpo is private, so no
 *  ticker is invented for them. */
export const STOCK_READ_TARGETS: { incidentId: string; nodeId: string; ticker: string; reason: string }[] = [
  { incidentId: "woolworths-2026", nodeId: "ww-origin", ticker: "WOW.AX", reason: "Group share reaction while the outage and recovery continue." },
  { incidentId: "medibank-2022", nodeId: "mb-origin", ticker: "MPL.AX", reason: "Share reaction around the breach disclosure and since." },
];
