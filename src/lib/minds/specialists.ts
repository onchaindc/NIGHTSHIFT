/**
 * The ten specialist desks — data only.
 *
 * Each specialist is a deterministic miner on the NIGHTSHIFT fleet (an
 * /api/miner/<slug> route backed by named keyless upstreams) surfaced here as
 * a free verification desk: one form, one verdict, scored fields, provenance
 * and the honest boundary of what the specialist does NOT claim. The desk
 * never interprets a verdict beyond what the miner itself stated.
 */

export interface SpecialistParam {
  name: string;
  label: string;
  placeholder: string;
  required: boolean;
  /** query-only helper text under the field */
  hint?: string;
}

export interface SpecialistExample {
  label: string;
  fill: Record<string, string>;
}

export interface SpecialistSpec {
  /** URL key and the /api/miner/<slug> slug. */
  key: string;
  slug: string;
  name: string;
  /** Lucide icon name (resolved in the desk component). */
  icon: "package" | "globe" | "wallet" | "building" | "hazard" | "plane" | "filing" | "recall" | "star" | "patent";
  intent: string;
  domain: string;
  tagline: string;
  description: string;
  params: SpecialistParam[];
  examples: SpecialistExample[];
  /** Headline scored fields, rendered first in the result card. */
  scoredFields: string[];
  /** What the specialist does NOT claim — rendered verbatim. */
  boundary: string;
}

export const SPECIALISTS: SpecialistSpec[] = [
  {
    key: "package",
    slug: "package",
    name: "Package Watch",
    icon: "package",
    intent: "PACKAGE_SUPPLY_RISK_CHECK",
    domain: "Digital · Supply chain",
    tagline: "Registry facts + OSV vulnerabilities for an npm or PyPI package.",
    description:
      "Reads the package registries themselves: existence, latest version, maintainers, last publish, dependency count — then OSV.dev for the known-vulnerability set. Measurable risk flags only; it never calls a package malicious.",
    params: [
      { name: "package", label: "Package", placeholder: "left-pad, @scope/pkg or requests", required: true },
      { name: "ecosystem", label: "Ecosystem", placeholder: "npm (default) or pypi", required: false, hint: "detected from the name when omitted" },
    ],
    examples: [
      { label: "left-pad", fill: { package: "left-pad" } },
      { label: "requests", fill: { package: "requests", ecosystem: "pypi" } },
      { label: "express", fill: { package: "express" } },
    ],
    scoredFields: ["latest_version", "known_vulnerabilities", "maintainers"],
    boundary:
      "Registry facts and OSV counts only. Typosquat proximity, maintainer takeover and install-script risk are named as future dimensions, not detected today.",
  },
  {
    key: "domain",
    slug: "domain",
    name: "Domain Watch",
    icon: "globe",
    intent: "DOMAIN_IMPERSONATION_CHECK",
    domain: "Digital · Infrastructure",
    tagline: "RDAP registration facts + live blocklists for a domain.",
    description:
      "RDAP gives who registered the domain and when; the OpenPhish public feed and URLhaus give whether security feeds currently list it. Fresh-registration age is surfaced because it is the standard phishing-infrastructure profile — stated as a fact, never as an accusation.",
    params: [{ name: "domain", label: "Domain", placeholder: "example.com", required: true }],
    examples: [
      { label: "openai.com", fill: { domain: "openai.com" } },
      { label: "vercel.com", fill: { domain: "vercel.com" } },
    ],
    scoredFields: ["registered_at", "registrar", "openphish_listed"],
    boundary:
      "Registration facts and blocklist membership. Brand-impersonation similarity judgment is a human call; this desk hands over the facts that call needs.",
  },
  {
    key: "wallet",
    slug: "wallet",
    name: "Wallet Trace",
    icon: "wallet",
    intent: "WALLET_SANCTIONS_CHECK",
    domain: "Digital · Compliance",
    tagline: "OFAC SDN list check for an EVM address.",
    description:
      "Scans OFAC's own SDN list (the official CSV, refreshed from treasury.gov) and reports whether the address appears verbatim in it. One fact, one list, one moment — stated precisely.",
    params: [{ name: "address", label: "Address", placeholder: "0x…", required: true }],
    examples: [{ label: "a Sepolia-era address", fill: { address: "0xE00Ecb51e1bA79731E78D443A90e3AD200107c4b" } }],
    scoredFields: ["ofac_listed", "list_checked_at"],
    boundary:
      "The OFAC SDN list only, as of the stated snapshot. A clear result is not a clearance, not a legal opinion, and other jurisdictions' lists are not consulted.",
  },
  {
    key: "site",
    slug: "site",
    name: "Site Watch",
    icon: "building",
    intent: "SITE_STRUCTURE_VERIFY",
    domain: "Physical · Verification",
    tagline: "Does the shared map of the built world know this site?",
    description:
      "Resolves the site through OpenStreetMap (Nominatim first, so the mapped-object facts come back): osm_type, osm_id, class and type label, with coordinates. Satellite imagery needs credentials, so 'built' is answered as 'mapped' — honestly.",
    params: [{ name: "site", label: "Site or address", placeholder: "Empire State Building, or a street address", required: true }],
    examples: [
      { label: "Empire State Building", fill: { site: "Empire State Building" } },
      { label: "10 Downing Street", fill: { site: "10 Downing Street, London" } },
    ],
    scoredFields: ["osm_class", "osm_type", "found"],
    boundary:
      "Mapped presence, not ground truth. Absence from OSM is not proof the site does not exist; the response says so itself.",
  },
  {
    key: "event",
    slug: "event",
    name: "Event Verify",
    icon: "hazard",
    intent: "EVENT_HAZARD_VERIFY",
    domain: "Physical · Hazards",
    tagline: "Did a hazard hit this place on this date? The agencies answer.",
    description:
      "USGS for earthquakes within 150 km, Open-Meteo's historical archive for the day's measured precipitation, gusts and temperature, NASA EONET for wildfires and storms within 300 km. Every number is the measured value — the parametric-payout question answered from the measuring agencies.",
    params: [
      { name: "place", label: "Place", placeholder: "Tohoku, Japan", required: true },
      { name: "date", label: "Date", placeholder: "YYYY-MM-DD", required: true },
    ],
    examples: [
      { label: "Tōhoku 2011-03-11", fill: { place: "Tohoku, Japan", date: "2011-03-11" } },
      { label: "Chernivtsi 2026-11-20", fill: { place: "Chernivtsi, Ukraine", date: "2026-11-20" } },
    ],
    scoredFields: ["quake_count", "precipitation_mm", "max_wind_gust_kmh"],
    boundary:
      "Measured values within the stated radius and window. No-hazard-evidence is scoped to the queried sources and radii — it is not a certificate that nothing happened.",
  },
  {
    key: "fleet",
    slug: "fleet",
    name: "Fleet Trace",
    icon: "plane",
    intent: "AIRCRAFT_MOVEMENT_CHECK",
    domain: "Physical · Movement",
    tagline: "Last observed ADS-B position for an aircraft.",
    description:
      "Reads the adsb.lol community receiver network: live position, altitude, ground speed, heading, squawk and last-seen for an ICAO hex or callsign. Aircraft-only, stated plainly: no keyless AIS source exists for vessels.",
    params: [{ name: "icao", label: "ICAO hex or callsign", placeholder: "ae1fa4 or UAL123", required: true }],
    examples: [{ label: "by callsign", fill: { icao: "UAL123" } }],
    scoredFields: ["latitude", "longitude", "altitude_ft"],
    boundary:
      "One community network's reception. Not observed means not seen by THIS network right now — never 'not flying'. Vessel tracking is out of scope until a keyless AIS source exists.",
  },
  {
    key: "filing",
    slug: "filing",
    name: "Filing Timeline",
    icon: "filing",
    intent: "SEC_FILING_TIMELINE_CHECK",
    domain: "Financial · Disclosure",
    tagline: "What has this company actually filed with the SEC, and when?",
    description:
      "Resolves the ticker through EDGAR's own map, then reads the submissions API: latest form and date, filings in the last 90 days, the recent-form list and per-form counts. The verified timeline that language-diff analysis would be built on.",
    params: [{ name: "ticker", label: "Ticker / CIK", placeholder: "MARA, AAPL or 0001507603", required: true }],
    examples: [
      { label: "MARA", fill: { ticker: "MARA" } },
      { label: "AAPL", fill: { ticker: "AAPL" } },
    ],
    scoredFields: ["latest_form", "latest_filing_date", "cik"],
    boundary:
      "The filing timeline only. Risk-language shifts, auditor changes and restatement hints need document parsing and judgment — named as future dimensions, not claimed. Egress reality: SEC's EDGAR blocks cloud-provider IP ranges outright, so on this deployment the read answers upstream_blocked naming the block (the read path itself was verified against real EDGAR filings from a non-datacenter network); the desk never substitutes a guessed timeline.",
  },
  {
    key: "recall",
    slug: "recall",
    name: "Recall Radar",
    icon: "recall",
    intent: "PRODUCT_RECALL_CHECK",
    domain: "Financial · Product safety",
    tagline: "Have the regulators recalled this product?",
    description:
      "Queries openFDA's drug, device and food enforcement databases (their documented no-match 404 is read as zero), with the CPSC consumer-product database as a best-effort secondary. Recall records carry reason, date, classification and status.",
    params: [{ name: "product", label: "Product or brand", placeholder: "romaine lettuce, an infant formula brand…", required: true }],
    examples: [
      { label: "romaine lettuce", fill: { product: "romaine lettuce" } },
      { label: "infant formula", fill: { product: "infant formula" } },
    ],
    scoredFields: ["recall_count", "recalls"],
    boundary:
      "The regulators queried only. No-recalls-found is scoped to those databases at this moment — it is not a general safety clearance.",
  },
  {
    key: "review",
    slug: "review",
    name: "Review Forensics",
    icon: "star",
    intent: "APP_REVIEW_SIGNAL_CHECK",
    domain: "Financial · Marketplaces",
    tagline: "The platform-published rating facts for an app.",
    description:
      "Reads Apple's public iTunes API: average rating, rating count, current-version rating, price and content rating — the verifiable aggregates. What the storefront does not publish (per-star distribution, review velocity, reviewer histories) is named unavailable, not inferred.",
    params: [{ name: "app", label: "App", placeholder: "Spotify, or an App Store id", required: true }],
    examples: [
      { label: "Spotify", fill: { app: "Spotify" } },
      { label: "by store id", fill: { app: "id284882215" } },
    ],
    scoredFields: ["average_user_rating", "rating_count"],
    boundary:
      "Platform-published aggregates only. Fake-review detection needs data the storefront does not publish; this desk returns exactly what is verifiable and says what is missing.",
  },
  {
    key: "patent",
    slug: "patent",
    name: "Patent Status",
    icon: "patent",
    intent: "PATENT_STATUS_VERIFY",
    domain: "Financial · IP",
    tagline: "The live record for a US patent — from PatentsView.",
    description:
      "PatentsView's search API returns title, assignee, grant date, filing date and application number for a US patent number. PatentsView requires a free key: configured, this desk answers live; not configured, it refuses honestly instead of guessing.",
    params: [{ name: "patent", label: "Patent number", placeholder: "US10108581", required: true }],
    examples: [{ label: "US10108581", fill: { patent: "US10108581" } }],
    scoredFields: ["title", "assignee", "grant_date"],
    boundary:
      "Single-patent status lookup. Freedom-to-operate landscape search is a different product; no reliable keyless patent-search source exists and none is pretended.",
  },
];

export function specialistByKey(key: string | null | undefined): SpecialistSpec | null {
  if (!key) return null;
  return SPECIALISTS.find((s) => s.key === key) ?? null;
}
