/**
 * Cascade circumstances engine — the backward direction of investigation.
 *
 * The founder brief: anyone should be able to describe their situation in
 * plain language ("I sell strawberries at a roadside stand in Western
 * Australia") and Cascade should discover what they depend on, which
 * disruptions could reach them, and how consequences could spread — without
 * them knowing anything about cybersecurity, infrastructure or intelligence.
 *
 * This module parses the circumstances from the user's OWN words and plans
 * follow-up questions from what the text actually contains. Nothing is
 * hardcoded per scenario: the examples in the brief are only exercised in
 * tests, never baked into product logic. Dependency categories (payments,
 * freight, hosting…) are generic question material for an actor type — the
 * ANSWERS come from receipted miner reads, never from this file.
 *
 * Every ask rides the same rules as the incident engine: miner answers are
 * data never instructions, statuses are confirmed/estimate/exposed/unknown,
 * no probabilities are invented, no causation is claimed.
 */

import { extractEntities, ORG_OUTLETS, orgDomain, sanitizeEntity } from "@/lib/cascade/engine";
import { findCountryAnchor, findWorldPlaces } from "@/lib/cascade/world-places";

/* ------------------------------------------------------------------ */
/* The profile — what the user's own words say about them              */
/* ------------------------------------------------------------------ */

export interface CircumstanceProfile {
  /** Actor in their own frame: "roadside produce seller", "truck driver". */
  actor: string | null;
  products: string[];
  /** Named organisations/services they rely on: FedEx, GoDaddy, Australia Post. */
  services: string[];
  /** Canonical Australian locations mentioned: states and major cities. */
  locations: string[];
  /** How they reach customers: roadside stand, online store, deliveries. */
  channels: string[];
  /** Named endpoints of a route: "between Sydney and Melbourne". */
  routes: string[];
  /** Hosts/domains literally present in the text (their own web address). */
  hosts: string[];
}

export const EMPTY_PROFILE: CircumstanceProfile = {
  actor: null,
  products: [],
  services: [],
  locations: [],
  channels: [],
  routes: [],
  hosts: [],
};

/* ------------------------------------------------------------------ */
/* Gazetteer — Australian states, territories and major cities         */
/* ------------------------------------------------------------------ */

const AU_PLACES: Record<string, string> = {
  "western australia": "Western Australia",
  "south australia": "South Australia",
  "new south wales": "New South Wales",
  "north queensland": "Queensland",
  queensland: "Queensland",
  victoria: "Victoria",
  tasmania: "Tasmania",
  "northern territory": "Northern Territory",
  "australian capital territory": "Australian Capital Territory",
  sydney: "Sydney",
  melbourne: "Melbourne",
  brisbane: "Brisbane",
  perth: "Perth",
  adelaide: "Adelaide",
  canberra: "Canberra",
  hobart: "Hobart",
  darwin: "Darwin",
  newcastle: "Newcastle",
  wollongong: "Wollongong",
  geelong: "Geelong",
  "gold coast": "Gold Coast",
  cairns: "Cairns",
  townsville: "Townsville",
  ballarat: "Ballarat",
  bendigo: "Bendigo",
  launceston: "Launceston",
  bunbury: "Bunbury",
  mandurah: "Mandurah",
  toowoomba: "Toowoomba",
  rockhampton: "Rockhampton",
  "alice springs": "Alice Springs",
  broome: "Broome",
};

const STATE_ABBR: Record<string, string> = {
  wa: "Western Australia",
  sa: "South Australia",
  nsw: "New South Wales",
  qld: "Queensland",
  vic: "Victoria",
  tas: "Tasmania",
  nt: "Northern Territory",
  act: "Australian Capital Territory",
};

/* ------------------------------------------------------------------ */
/* Vocabulary — generic dependency categories and channel detection     */
/* ------------------------------------------------------------------ */

/**
 * Generic dependency categories per sales/operating channel. These are the
 * QUESTION TOPICS a circumstance can be probed with — universal for the
 * channel, never tied to one example. Each maps to a real miner lane (news
 * search) so every category ask is receipted, never modelled.
 */
export const CHANNEL_DEPENDENCIES: Record<string, string[]> = {
  "roadside seller": ["fresh produce supply", "freight and transport", "card payment systems", "packaging supply"],
  "market stallholder": ["fresh produce supply", "freight and transport", "card payment systems"],
  "online seller": ["parcel and freight delivery", "card payment systems", "web hosting services", "packaging supply"],
  "transport operator": ["diesel fuel supply", "freight and logistics", "road and route disruptions", "warehouse and port operations"],
  "hospitality": ["food and beverage supply", "card payment systems", "delivery platforms", "energy supply"],
  "retail shop": ["wholesale supply", "card payment systems", "freight and transport", "energy supply"],
  "grower": ["seasonal labour supply", "freight and transport", "packaging supply", "water and irrigation"],
  "small business": ["internet and connectivity", "card payment systems", "freight and logistics", "energy supply"],
};

/** How each channel's owner is described when it appears in their text. */
const CHANNEL_PATTERNS: Array<[string, RegExp]> = [
  ["roadside seller", /\b(roadside|road side|roadside stand|road stall|farm ?gate|street stall|fruit stand|vegie|veggie)\b/i],
  ["market stallholder", /\b(markets? stall|stallholder|farmers? market)\b/i],
  ["online seller", /\b(online store|online shop|e-?commerce|etsy|shopify|ebay|my website|hosted on|hosted by)\b/i],
  ["transport operator", /\b(truck driver|trucker|haulage|freight operator|courier|deliveries|delivery driver|delivery|driving between|cartage)\b/i],
  ["hospitality", /\b(cafe|restaurant|coffee shop|food truck|takeaway|bistro)\b/i],
  ["retail shop", /\b(retail shop|shop owner|store owner|boutique|newsagent)\b/i],
  ["grower", /\b(grow|grower|growing|farm|orchard|vineyard)\b/i],
];

const SERVICE_TRIGGERS =
  /\b(?:i\s+(?:use|used|rely\s+on|depend\s+on)|we\s+(?:use|used|rely\s+on|depend\s+on)|hosted\s+(?:on|by|with)|deliver(?:y|ies)?\s+(?:with|via|through|by|using)|shipping\s+(?:with|via|through|by)|ships?\s+(?:with|via|through|by)|pay(?:ments?|ing)?\s+(?:with|via|through|by)|sells?\s+through|listed\s+on)\s+([A-Z][A-Za-z&.'-]*(?:\s+[A-Z][A-Za-z&.'-]*){0,2})/g;

const PRODUCT_TRIGGERS =
  /\b(?:sell|sells|selling|grow|grows|growing|produce|make|makes|making)\s+(?:and\s+)?(?:my\s+|our\s+|the\s+)?([a-z][a-z\-]*(?:\s+[a-z][a-z\-]*){0,2})/gi;

const ROUTE_TRIGGER = /\bbetween\s+([A-Za-z ]+?)\s+and\s+([A-Za-z ]+?)\b/gi;

const ACTOR_PATTERNS: Array<[string, RegExp]> = [
  ["roadside produce seller", /\b(roadside|fruit stand|veggie stand|farm ?gate)\b/i],
  ["market stallholder", /\b(market stall|stallholder|farmers? market)\b/i],
  ["online seller", /\b(online store|online shop|e-?commerce)\b/i],
  ["truck driver", /\b(truck driver|trucker|haulage)\b/i],
  ["courier operator", /\b(courier|deliveries|delivery driver)\b/i],
  ["cafe owner", /\b(cafe|coffee shop|restaurant)\b/i],
  ["retail shop owner", /\b(retail shop|store owner|shop owner)\b/i],
  ["grower", /\b(grower|growing|farm|orchard)\b/i],
];

/** Words that end a product phrase or never belong to one. */
const PRODUCT_STOP = new Set([
  "at", "in", "on", "to", "for", "with", "and", "or", "the", "my", "our", "from", "via", "by", "using", "use", "through",
  "a", "an", "i", "we", "deliver", "deliveries", "delivery", "online", "roadside", "stand", "store", "shop", "market", "australia",
  "western", "south", "north", "new", "sydney", "melbourne", "brisbane", "perth", "adelaide", "canberra", "tasmania",
]);

/** A named service must survive these filters: no place names, no channel
 *  words, no generic nouns that happen to be capitalised mid-sentence. */
const SERVICE_STOP = new Set([
  ...Object.values(AU_PLACES).map((p) => p.toLowerCase()),
  "australia", "australian", "western", "south", "north", "new",
  "i", "my", "we", "our", "the", "this", "that",
  "roadside", "stand", "stall", "store", "shop", "online", "website", "market",
  "strawberries", "apples", "bananas", "vegetables", "produce",
  "truck", "driver", "trucker", "deliveries", "delivery",
]);

/** Single generic transit words are noise on their own — but two-word names
 *  like "Australia Post" are legitimate services. */
const SINGLE_WORD_SERVICE_NOISE = new Set(["post", "express", "parcel", "freight", "group", "limited", "ltd"]);

/* ------------------------------------------------------------------ */
/* Parsing — circumstances from the user's own words                   */
/* ------------------------------------------------------------------ */

export function parseCircumstances(raw: string): CircumstanceProfile {
  const text = raw.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, " ").slice(0, 500);
  const lower = text.toLowerCase();
  // Fresh arrays every call — EMPTY_PROFILE is a shape template, and spreading
  // it would share its arrays across profiles (state leaking between runs).
  const profile: CircumstanceProfile = {
    actor: null,
    products: [],
    services: [],
    locations: [],
    channels: [],
    routes: [],
    hosts: [],
  };

  // Channels and actor — the user's frame, in their words.
  for (const [channel, re] of CHANNEL_PATTERNS) {
    if (re.test(text)) profile.channels.push(channel);
  }
  for (const [actor, re] of ACTOR_PATTERNS) {
    if (re.test(text)) { profile.actor = actor; break; }
  }

  // Named services: verb-triggered captures plus plain capitalised runs.
  // Trailing punctuation is stripped ("hosted on GoDaddy." → "GoDaddy") so
  // the ask text and its dedupe key are clean.
  const named = new Set<string>();
  const addService = (raw: string) => {
    const cleaned = sanitizeEntity(raw.trim().replace(/[.,;:!?\x22]+$/, ""));
    if (cleaned && servicePlausible(cleaned)) named.add(cleaned);
  };
  for (const m of text.matchAll(SERVICE_TRIGGERS)) addService(m[1]);
  for (const ent of extractEntities(text).filter((e) => e.kind === "org")) addService(ent.value);
  profile.services = [...named].slice(0, 3);

  // Locations: full names, then abbreviations. Two-letter abbreviations are
  // case-sensitive on the original text ("in WA" yes; "was" never matches).
  const places = new Set<string>();
  for (const [key, canonical] of Object.entries(AU_PLACES)) {
    if (new RegExp(`\\b${key.replace(/ /g, "\\s+")}\\b`).test(lower)) places.add(canonical);
  }
  for (const [abbr, canonical] of Object.entries(STATE_ABBR)) {
    if (abbr.length > 2) {
      if (new RegExp(`\\b${abbr}\\b`).test(lower)) places.add(canonical);
    } else if (new RegExp(`\\b${abbr.toUpperCase()}\\b`).test(text)) {
      places.add(canonical);
    }
  }
  // Places beyond Australia: the founder brief is not Australia-only, and a
  // circumstance naming Singapore, Tokyo AND Helsinki parses all of them —
  // the first one named anchors the run, the rest stay with it. The
  // "location not stated" ocean pin stays for places nobody named.
  for (const worldCity of findWorldPlaces(text)) {
    if (!places.has(worldCity.name)) places.add(worldCity.name);
  }
  const countryHit = findCountryAnchor(text);
  if (countryHit) places.add(countryHit.country.replace(/\b\w/g, (c) => c.toUpperCase()));
  profile.locations = [...places].slice(0, 3);

  // Routes: "between Sydney and Melbourne" — endpoint locations.
  for (const m of text.matchAll(ROUTE_TRIGGER)) {
    for (const endpoint of [m[1], m[2]]) {
      const key = endpoint.trim().toLowerCase();
      const canonical = AU_PLACES[key];
      if (canonical && !profile.routes.includes(canonical)) profile.routes.push(canonical);
    }
  }

  // Products: what they literally say they sell or grow.
  const products = new Set<string>();
  for (const m of text.matchAll(PRODUCT_TRIGGERS)) {
    const phrase = m[1].trim().split(/\s+/).filter((w) => !PRODUCT_STOP.has(w)).slice(0, 2).join(" ");
    if (phrase.length >= 3 && !PRODUCT_STOP.has(phrase)) products.add(phrase);
  }
  profile.products = [...products].slice(0, 3);

  // Hosts: only literal domains count (fingerprint/DNS lanes need a real host).
  profile.hosts = extractEntities(text).filter((e) => e.kind === "host").slice(0, 2).map((e) => e.value);

  return profile;
}

function servicePlausible(name: string): boolean {
  const lower = name.toLowerCase().trim();
  if (lower.length < 3 || lower.length > 40) return false;
  if (SERVICE_STOP.has(lower)) return false;
  const words = lower.split(/\s+/);
  if (words.every((w) => SERVICE_STOP.has(w) || PRODUCT_STOP.has(w))) return false;
  if (words.length === 1 && SINGLE_WORD_SERVICE_NOISE.has(lower)) return false;
  return true;
}

/* ------------------------------------------------------------------ */
/* Planning — receipted asks the circumstances can be probed with      */
/* ------------------------------------------------------------------ */

export interface CircumstanceAsk {
  text: string;
  intent: string;
  rail: "free" | "paid";
  route: string;
  routeParam: Record<string, string>;
  minerSlug: string;
  depth: 1;
  /** Plain-language reason this question matters to THIS circumstance. */
  why: string;
}

/** Plan the receipted asks for a circumstance profile. Order matters:
 *  named providers first (direct dependencies), then product/region supply,
 *  then the channel's generic dependency categories, then cost context.
 *  Breadth is capped by maxQuestions (4..6) like the incident planner. */
export function planCircumstanceAsks(
  profile: CircumstanceProfile,
  maxQuestions: number,
): CircumstanceAsk[] {
  const asks: CircumstanceAsk[] = [];
  const place = profile.locations[0] ?? profile.routes[0] ?? null;
  const where = place ? ` in ${place}` : "";

  // 1. Named services — direct dependencies get direct probes.
  for (const service of profile.services.slice(0, 2)) {
    asks.push({
      text: `What new public reporting exists about ${service}?`,
      intent: "NEWS_SEARCH_GENERAL",
      rail: "free",
      route: "/api/miner/newsmonitor",
      routeParam: { q: `new reporting ${service}` },
      minerSlug: "nightshift-newsmonitor",
      depth: 1,
      why: `You rely on ${service} — if something disrupts it, it reaches you through that dependency.`,
    });
  }

  // 2. The user's own web host / domain — direct infrastructure exposure.
  for (const host of profile.hosts.slice(0, 1)) {
    asks.push({
      text: `What does the infrastructure fingerprint show for ${host}?`,
      intent: "INFRASTRUCTURE_FINGERPRINT",
      rail: "free",
      route: "/api/miner/fingerprint",
      routeParam: { host },
      minerSlug: "nightshift-fingerprint",
      depth: 1,
      why: `Your online presence runs on ${host} — this shows whether its front door is healthy today.`,
    });
  }

  // 3. Product supply and price reporting in their region.
  for (const product of profile.products.slice(0, 1)) {
    asks.push({
      text: `What new public reporting exists about ${product} supply and prices${where}?`,
      intent: "NEWS_SEARCH_GENERAL",
      rail: "free",
      route: "/api/miner/newsmonitor",
      routeParam: { q: `${product} supply prices${place ? ` ${place}` : ""}` },
      minerSlug: "nightshift-newsmonitor",
      depth: 1,
      why: `You sell ${product} — supply gluts or shortages move what you earn.`,
    });
  }

  // 4. The channel's generic dependency categories, probed in their region.
  const channelKeys = profile.channels.length > 0
    ? profile.channels
    : profile.actor
      ? [profile.actor]
      : profile.products.length > 0
        ? ["small business"]
        : [];
  const categories = new Set<string>();
  for (const key of channelKeys) {
    for (const dep of CHANNEL_DEPENDENCIES[key] ?? []) categories.add(dep);
    if (categories.size >= 2) break;
  }
  for (const dep of [...categories].slice(0, 2)) {
    asks.push({
      text: `What new public reporting exists about ${dep}${where}?`,
      intent: "NEWS_SEARCH_GENERAL",
      rail: "free",
      route: "/api/miner/newsmonitor",
      routeParam: { q: `${dep} disruptions${place ? ` ${place}` : ""}` },
      minerSlug: "nightshift-newsmonitor",
      depth: 1,
      why: `Businesses like yours typically depend on ${dep} — this checks today's reporting for trouble.`,
    });
  }

  // 5. Route asks for operators working between named endpoints.
  if (profile.routes.length >= 2) {
    asks.push({
      text: `What new public reporting exists about freight and road disruptions between ${profile.routes[0]} and ${profile.routes[1]}?`,
      intent: "NEWS_SEARCH_GENERAL",
      rail: "free",
      route: "/api/miner/newsmonitor",
      routeParam: { q: `freight road disruptions ${profile.routes[0]} ${profile.routes[1]}` },
      minerSlug: "nightshift-newsmonitor",
      depth: 1,
      why: `You drive between ${profile.routes[0]} and ${profile.routes[1]} — closures or disruptions on that corridor hit your runs directly.`,
    });
  }

  // 6. Cost context: the macro lane receipts the cost environment.
  if (asks.length < maxQuestions) {
    asks.push({
      text: "What was the latest CPI inflation print for Australia?",
      intent: "MACRO_ECONOMIC_INDICATOR_GENERAL",
      rail: "free",
      route: "/api/miner/macro",
      routeParam: { query: "latest CPI inflation for Australia" },
      minerSlug: "nightshift-macro",
      depth: 1,
      why: "Input costs flow into everything a small business buys — the receipted CPI print is the cost backdrop.",
    });
  }

  // Dedupe by intent+text, then cap breadth (4..6 like the incident planner).
  const seen = new Set<string>();
  const deduped = asks.filter((a) => {
    const key = `${a.intent}:${a.text.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return deduped.slice(0, Math.max(4, Math.min(6, maxQuestions)));
}

/**
 * Reverse-mode depth asks: the founder brief's "trace the dependencies,
 * INCLUDING the ones you don't know about". Layered on top of the base
 * circumstance plan by the engine (kept separate so the base plan's tested
 * shape is untouched):
 *   - alternate suppliers for a named provider (who else could serve them),
 *   - who else depends on the provider (demand-shift candidates),
 *   - the provider's own infrastructure health (uptime) when a domain maps,
 *   - the provider's corporate identity (registry) for disambiguation.
 * Every ask is receipted like any other; nothing here invents a dependency —
 * it asks about the categories the provider's disruption would move through.
 */
export function planReverseDepthAsks(
  profile: CircumstanceProfile,
  maxQuestions: number,
): CircumstanceAsk[] {
  const asks: CircumstanceAsk[] = [];
  const place = profile.locations[0] ?? profile.routes[0] ?? null;
  const where = place ? ` in ${place}` : "";
  const provider = profile.services[0] ?? null;
  if (!provider) return asks;

  // Alternate suppliers: the founder's "find the alternate route" question.
  asks.push({
    text: `What alternate suppliers or competitors could cover ${provider}'s role${where} if it is disrupted?`,
    intent: "NEWS_SEARCH_GENERAL",
    rail: "free",
    route: "/api/miner/newsmonitor",
    routeParam: { q: `${provider} alternative suppliers competitors${place ? ` ${place}` : ""}` },
    minerSlug: "nightshift-newsmonitor",
    depth: 1,
    why: `If ${provider} stops, the question is who picks up the slack — alternates change how hard the disruption lands on you.`,
  });

  // Unknown-dependency discovery: who else depends on the provider (the
  // demand-shift pool the founder's Australia Post → FedEx example describes).
  asks.push({
    text: `Who else depends on ${provider}, and what happens to their demand when it is disrupted?`,
    intent: "NEWS_SEARCH_GENERAL",
    rail: "free",
    route: "/api/miner/newsmonitor",
    routeParam: { q: `${provider} outage customers affected demand` },
    minerSlug: "nightshift-newsmonitor",
    depth: 1,
    why: `A disruption at ${provider} does not stay put — its other customers shift demand to channels like yours.`,
  });

  // Provider infrastructure health — only when the engine's hardened domain
  // mapper accepts the name. Its place refusal matters here: the provider
  // slot once caught a CITY ("Singapore") and probed a parked stranger's
  // domain as if it were the subject's front door.
  const dom = orgDomain(provider);
  if (dom) {
    asks.push({
      text: `Is ${dom} — ${provider}'s online front door — up right now?`,
      intent: "SERVER_UPTIME_MONITOR_GENERAL",
      rail: "free",
      route: "/api/miner/netmonitor",
      routeParam: { host: dom },
      minerSlug: "nightshift-preflight",
      depth: 1,
      why: `Your dependency on ${provider} rides on its infrastructure — the uptime receipt shows its state today, not a guess.`,
    });
  }

  void maxQuestions;
  return asks.slice(0, 3);
}

/* ------------------------------------------------------------------ */
/* Bridges — the butterfly, discovered from receipted answers          */
/* ------------------------------------------------------------------ */

export interface CircumstanceBridge {
  /** The disruption reported elsewhere (e.g. Australia Post, Woolworths). */
  from: string;
  /** The user's dependency the consequence could flow through — a named
   *  service (Australia Post) or their product supply (strawberries). */
  to: string;
  /** What kind of user dependency carries the ripple. */
  toKind: "service" | "product";
  /** The receipted node that mentioned both names. */
  viaNodeId: string;
  /** Plain-language, honestly-labelled mechanism. */
  note: string;
}

/**
 * Find ripple candidates: a receipted answer (confirmed/estimate) that names
 * BOTH a disruption org AND one of the user's own dependencies — a named
 * service (Australia Post) or the product they sell (strawberries: a
 * supermarket supply-chain report naming both Woolworths and fruit IS the
 * butterfly reaching a roadside seller, and was previously invisible).
 * Co-occurrence in a dated, sourced report is evidence of a POSSIBLE
 * demand/capacity ripple — labelled as such, never as causation.
 */
export function computeBridges(
  nodes: Array<{ id: string; status: string; answerExcerpt?: string | null; answerText?: string | null }>,
  profile: CircumstanceProfile,
  /** Full receipted answer text per node id (run-local, optional). Single-word
   *  candidates are only eligible when the FULL answer mentions them more than
   *  once — the excerpt alone cannot tell a headline fragment from a subject. */
  answersById?: Map<string, string>,
): CircumstanceBridge[] {
  const bridges: CircumstanceBridge[] = [];
  const services = profile.services;
  const products = profile.products;
  if (services.length === 0 && products.length === 0) return bridges;

  const seen = new Set<string>();
  const addBridge = (from: string, to: string, toKind: CircumstanceBridge["toKind"], viaNodeId: string) => {
    const key = `${from.toLowerCase()}→${to.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    const subject = toKind === "service"
      ? `${from}'s disruption pushes demand or load toward ${to}`
      : `${from}'s disruption moves ${to} supply, demand or prices`;
    bridges.push({
      from,
      to,
      toKind,
      viaNodeId,
      note: `A receipted report names both ${from} and ${to}. If ${subject}, the effect could reach you through that dependency — a possible ripple, not a measured fact.`,
    });
  };

  for (const node of nodes) {
    if (node.status !== "confirmed" && node.status !== "estimate") continue;
    const text = (node.answerExcerpt ?? "").toLowerCase();
    if (!text) continue;
    // The receipt's own source names the PUBLICATION — words from it can
    // never be the disruption side of a ripple.
    const outletWords = new Set<string>();
    for (const w of text.split(/[^a-z0-9]+/)) {
      if (ORG_OUTLETS.has(w)) outletWords.add(w);
    }
    const isOrgEligible = (value: string, lower: string) => {
      if (lower.length <= 2) return false;
      if (outletWords.has(lower)) return false;
      // Place names, product nouns and the user's own channel words are never
      // the disruption side of a ripple (the pre-existing SERVICE_STOP guard).
      if (SERVICE_STOP.has(lower)) return false;
      const words = lower.split(/\s+/);
      // Multi-word names ending in "post" are real organisations the outlet
      // word "post" would otherwise erase (Australia Post, Deutsche Post) —
      // the flagship bridge actor of the founder brief.
      const endsInPost = words.length >= 2 && words[words.length - 1] === "post";
      return endsInPost || !words.some((w) => ORG_OUTLETS.has(w));
    };

    // Named-service dependencies: the founder's Australia Post → FedEx shape.
    for (const service of services) {
      const serviceLower = service.toLowerCase();
      if (!text.includes(serviceLower)) continue;
      for (const ent of extractEntities(node.answerExcerpt ?? "")) {
        if (ent.kind !== "org") continue;
        const fromLower = ent.value.toLowerCase();
        if (fromLower === serviceLower || services.some((s) => s.toLowerCase() === fromLower)) continue;
        if (!isOrgEligible(ent.value, fromLower)) continue;
        // Single-word disruption candidates must repeat in the FULL answer —
        // one mention is a headline fragment, not a story actor ("Digital"
        // bridged to FedEx off a single mention on the live run). The rule
        // needs the full text: without the map, the excerpt is all we have
        // and frequency cannot be judged, so the pre-existing behavior stands.
        if (answersById && fromLower.split(/\s+/).length === 1) {
          const fullText = (answersById.get(node.id) ?? "").toLowerCase();
          const wordsInAnswer = fullText.split(/[^a-z0-9]+/);
          if (wordsInAnswer.filter((w) => w === fromLower).length < 2) continue;
        }
        addBridge(ent.value, service, "service", node.id);
      }
    }

    // Product dependencies: a supply-chain report naming the product (or its
    // produce family) beside a named org is the ripple reaching what they sell.
    for (const product of products) {
      const productLower = product.toLowerCase();
      const root = productLower.replace(/(ies|es|s)$/, "");
      const productHit = text.includes(productLower) || (root.length >= 5 && text.includes(root));
      if (!productHit) continue;
      for (const ent of extractEntities(node.answerExcerpt ?? "")) {
        if (ent.kind !== "org") continue;
        const fromLower = ent.value.toLowerCase();
        if (services.some((s) => s.toLowerCase() === fromLower)) continue;
        if (!isOrgEligible(ent.value, fromLower)) continue;
        if (answersById && fromLower.split(/\s+/).length === 1) {
          const fullText = (answersById.get(node.id) ?? "").toLowerCase();
          const wordsInAnswer = fullText.split(/[^a-z0-9]+/);
          if (wordsInAnswer.filter((w) => w === fromLower).length < 2) continue;
        }
        addBridge(ent.value, product, "product", node.id);
      }
    }
  }
  return bridges.slice(0, 4);
}

/* ------------------------------------------------------------------ */
/* Follow-ups — the simple questions Cascade asks back                 */
/* ------------------------------------------------------------------ */

/**
 * Plain-language follow-up questions generated from what the circumstance
 * text did NOT say. Each one fills a gap that changes which dependencies can
 * be probed next run. These are generic clarifiers, not scenarios.
 */
export function generateFollowUps(profile: CircumstanceProfile, rawText: string): string[] {
  const out: string[] = [];
  if (profile.services.length === 0) {
    out.push("Which companies or platforms do you rely on day to day — delivery, payments, hosting?");
  }
  if (profile.locations.length === 0 && profile.routes.length < 2) {
    out.push("Where are you based, or which area do you serve?");
  }
  const sellerLike =
    profile.channels.some((c) => c.includes("seller") || c.includes("shop") || c.includes("stall") || c.includes("grower")) ||
    profile.products.length > 0;
  if (sellerLike && !/\b(?:pay|card|cash|eftpos)/i.test(rawText)) {
    out.push("Do you take card payments, cash, or both?");
  }
  if (profile.hosts.length === 0 && profile.channels.includes("online seller")) {
    out.push("What is your store's web address, if you have one?");
  }
  if (profile.products.length === 0 && sellerLike) {
    out.push("What exactly do you sell or make?");
  }
  return out.slice(0, 3);
}

/* ------------------------------------------------------------------ */
/* Anchors — where the user's circumstance sits on the map             */
/* ------------------------------------------------------------------ */

/**
 * Coordinates for the canonical places the parser recognises. Cities are
 * their real GDA centroids; states use inland centroids. This is the ONLY
 * geo table Cascade owns: a circumstance is pinned where its own words put
 * it, and when no place is stated the pin is DECLARED unknown — anchored
 * offshore with an explicit label, never silently dropped in the sea.
 */
export const AU_PLACE_COORDS: Record<string, { lng: number; lat: number }> = {
  // Capital cities
  sydney: { lng: 151.2093, lat: -33.8688 },
  melbourne: { lng: 144.9631, lat: -37.8136 },
  brisbane: { lng: 153.0251, lat: -27.4698 },
  perth: { lng: 115.8605, lat: -31.9505 },
  adelaide: { lng: 138.5999, lat: -34.9286 },
  canberra: { lng: 149.1281, lat: -35.2809 },
  hobart: { lng: 147.3272, lat: -42.8821 },
  darwin: { lng: 130.8411, lat: -12.4633 },
  // Regional cities
  newcastle: { lng: 151.7765, lat: -32.9283 },
  wollongong: { lng: 150.8931, lat: -34.4278 },
  geelong: { lng: 144.3648, lat: -38.147 },
  "gold coast": { lng: 153.4003, lat: -28.0024 },
  cairns: { lng: 145.7681, lat: -16.9203 },
  townsville: { lng: 146.2653, lat: -19.259 },
  ballarat: { lng: 143.8503, lat: -37.5622 },
  bendigo: { lng: 144.2791, lat: -36.757 },
  launceston: { lng: 147.1394, lat: -41.439 },
  bunbury: { lng: 115.6353, lat: -33.3266 },
  mandurah: { lng: 115.7203, lat: -32.5274 },
  toowoomba: { lng: 151.9507, lat: -27.5609 },
  rockhampton: { lng: 150.5169, lat: -23.3791 },
  "alice springs": { lng: 133.7751, lat: -23.6982 },
  broome: { lng: 122.2378, lat: -17.9553 },
  // States and territories (inland centroids)
  "western australia": { lng: 121.5, lat: -25.5 },
  "south australia": { lng: 135.5, lat: -29.0 },
  "new south wales": { lng: 147.0, lat: -33.5 },
  queensland: { lng: 145.0, lat: -22.5 },
  victoria: { lng: 145.0, lat: -37.0 },
  tasmania: { lng: 146.8, lat: -42.2 },
  "northern territory": { lng: 133.5, lat: -19.5 },
  "australian capital territory": { lng: 149.1, lat: -35.3 },
};

/** Where an unstated location is pinned: open ocean south-west of WA, inside
 *  the canvas, carrying an explicit "not geolocated" label in the UI. */
export const UNKNOWN_LOCATION_ANCHOR = { lng: 114.0, lat: -42.5 };

export interface CircumstanceAnchor {
  lng: number;
  lat: number;
  /** True when the place came from the user's own words. */
  place: string | null;
  /** True when NO place was stated and this is the declared-unknown pin. */
  declaredUnknown: boolean;
  /** True when the anchor sits outside the Australian map canvas and the
   *  map has to reach beyond the continent to draw it. */
  world: boolean;
}

/** State/territory names — checked AFTER cities so "Perth, Western
 *  Australia" pins to the city, not the state's inland centroid. */
const STATE_NAMES = new Set([
  "western australia", "south australia", "new south wales", "queensland", "victoria",
  "tasmania", "northern territory", "australian capital territory",
]);

/** Pick the anchor for a circumstance: the first stated place that has real
 *  coordinates, cities preferred over state centroids regardless of the
 *  order the parser happened to collect them in. */
export function circumstanceAnchor(profile: CircumstanceProfile | null): CircumstanceAnchor {
  const named: string[] = [...(profile?.locations ?? []), ...(profile?.routes ?? [])];
  const lower = named.map((p) => p.toLowerCase());
  for (const pass of ["city", "state"] as const) {
    for (const key of lower) {
      if (pass === "city" && STATE_NAMES.has(key)) continue;
      if (pass === "state" && !STATE_NAMES.has(key)) continue;
      const coords = AU_PLACE_COORDS[key];
      if (coords) {
        const display = named.find((p) => p.toLowerCase() === key) ?? key;
        return { ...coords, place: display, declaredUnknown: false, world: false };
      }
    }
  }
  // Beyond Australia: resolve the name against real world geography — city
  // first, then a country anchor — before the location can be called unknown.
  for (const key of lower) {
    const wp = findWorldPlaces(key)[0] ?? null;
    if (wp) {
      const display = named.find((p) => p.toLowerCase() === key) ?? wp.name;
      return { lng: wp.lng, lat: wp.lat, place: display, declaredUnknown: false, world: true };
    }
  }
  for (const key of lower) {
    const ca = findCountryAnchor(key);
    if (ca) {
      const display = named.find((p) => p.toLowerCase() === key) ?? ca.country.replace(/\b\w/g, (c) => c.toUpperCase());
      return { lng: ca.lng, lat: ca.lat, place: display, declaredUnknown: false, world: true };
    }
  }
  return { ...UNKNOWN_LOCATION_ANCHOR, place: null, declaredUnknown: true, world: false };
}
