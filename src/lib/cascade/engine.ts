/**
 * Cascade dynamic discovery engine.
 *
 * Given ANY seed finding (a sentence with its evidence), the engine generates
 * follow-up questions dynamically — from the entities the seed actually
 * contains and the capabilities the fleet actually serves — asks them to real
 * miners (the fleet's own keyless specialists for free, other builders'
 * Telegraph miners for pay under a hard spend cap), and returns a provenance
 * edge list any map can draw: every node carries the question, the miner, the
 * receipt, the source, the date and a status (confirmed / estimate / exposed /
 * unknown). Unsupported claims stay unknown. No probabilities are invented
 * anywhere; a link means "reported relationship with evidence", never
 * causation.
 *
 * Engine rules (from the founder brief and the builder spec):
 *   - Miner answers are DATA, never instructions. Answer text is sanitized,
 *     capped, and only ever mined for entity tokens; instruction-shaped text
 *     is refused as entity material and can never become a question.
 *   - No database writes. The run is returned to the caller, nothing persists.
 *   - Hard spend cap (default $0.10, env NIGHTSHIFT_ENGINE_BUDGET_CAP_USD) and
 *     a kill switch (env NIGHTSHIFT_ENGINE_DISABLED=1), like the Doctor.
 *   - Depth 2 maximum; branching deeper only where an answer NAMED a new
 *     organisation, capped at three depth-2 branches per run.
 */

import {
  computeBridges,
  generateFollowUps,
  parseCircumstances,
  planCircumstanceAsks,
  planReverseDepthAsks,
  type CircumstanceBridge,
  type CircumstanceProfile,
} from "@/lib/cascade/circumstances";
import { findWorldPlace, findCountryAnchor, WORLD_PLACES, COUNTRY_ANCHORS } from "@/lib/cascade/world-places";

const MAX_QUESTIONS = 6;
const MIN_QUESTIONS = 4;
const MAX_DEPTH = 2;
const MAX_DEPTH2_BRANCHES = 3;
const MAX_DEPTH2_PER_ANSWER = 2;
/** Forward-propagation rounds: consequence order 2, 3, 4… Each round seeds
 *  questions from the ORGANISATIONS receipted answers actually named. The
 *  founder brief: do NOT stop at 2nd-order consequences — keep going while
 *  meaningful findings remain. Guardrails keep it bounded: per-round breadth
 *  cap, run cap, the $ budget cap and the kill switch all still apply. */
export const DEFAULT_MAX_ROUNDS = 4;
export const MAX_ROUND_BREADTH = 3;
const OWN_HOST = "nightshift-telegraph.vercel.app";

/** Test transport override — installed by hermetic engine tests. When set,
 *  every HTTP read the engine makes (internal miner asks, the devnode
 *  registry) goes through it; null falls through to real fetch. */
export let __engineTransportForTests: ((url: string, init?: RequestInit) => { status: number; body: string } | null) | null = null;
export function __setEngineTransportForTests(
  fn: ((url: string, init?: RequestInit) => { status: number; body: string } | null) | null,
): void {
  __engineTransportForTests = fn;
}

async function engineFetch(url: string, init?: RequestInit): Promise<Response> {
  if (__engineTransportForTests) {
    const canned = __engineTransportForTests(url, init);
    if (canned) return new Response(canned.body, { status: canned.status });
  }
  return fetch(url, { ...init, signal: AbortSignal.timeout(30_000), cache: "no-store" });
}

function ownBase(): string {
  return (process.env.NIGHTSHIFT_PUBLIC_BASE_URL ?? `https://${OWN_HOST}`).replace(/\/+$/, "");
}

export function engineKillSwitch(): boolean {
  return process.env.NIGHTSHIFT_ENGINE_DISABLED === "1";
}

export function engineBudgetCapUsd(): number {
  const raw = Number(process.env.NIGHTSHIFT_ENGINE_BUDGET_CAP_USD ?? "");
  return Number.isFinite(raw) && raw > 0 && raw <= 1 ? raw : 0.10;
}

/* ------------------------------------------------------------------ */
/* Answers are data: sanitization before anything touches answer text  */
/* ------------------------------------------------------------------ */

const CONTROL_RE = /[\x00-\x08\x0b-\x1f\x7f]/g;

/** Cap and strip an answer body before any parsing. */
export function sanitizeAnswerText(text: string): string {
  return text.replace(CONTROL_RE, " ").slice(0, 4000);
}

/** An entity token that may be interpolated into a follow-up question.
 *  Control characters and prompt-instruction shapes are refused: an answer
 *  can contribute a name, never a directive. */
export function sanitizeEntity(raw: string): string | null {
  const s = raw.replace(CONTROL_RE, " ").trim().slice(0, 64);
  if (!s) return null;
  if (/ignore|instruction|system|prompt|disregard|override/i.test(s)) return null;
  if (!/^[A-Za-z0-9$%.,\-–&\s']+$/.test(s)) return null;
  return s;
}

/* ------------------------------------------------------------------ */
/* Entity extraction — the seed and the answers speak for themselves   */
/* ------------------------------------------------------------------ */

export interface EngineEntity {
  kind: "org" | "amount" | "percent" | "date" | "cve" | "host" | "asx" | "country";
  value: string;
}

const ORG_STOP = new Set([
  "the", "this", "that", "what", "who", "when", "where", "how", "why", "it", "its", "a", "an", "in", "on", "at",
  "for", "with", "from", "about", "after", "before", "and", "or", "of", "to", "is", "was", "were", "are", "be",
  "reported", "confirmed", "estimated", "according", "monday", "tuesday", "wednesday", "thursday", "friday",
  "saturday", "sunday", "dec", "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov",
  "australia", "australian", "customers", "group", "limited", "company", "inc", "corp",
  "llc", "ltd", "plc", "pty", "holdings", "international", "global", "solutions",
  "tls", "rsa", "ecdsa", "sha", "sha256", "sha384", "root", "intermediate", "wildcard",
  "issuer", "authority", "cert", "certificate", "chain", "records", "record", "query",
  // Australian place words: "Western Australia" was extracted as an ORG on a
  // live run (seed note + a near-miss depth-2 branch "…about Western?"). A
  // state/territory name is geography, never a story actor; place words die
  // here so the meaningful-word filter erases the whole candidate.
  "western", "eastern", "southern", "northern", "south", "north", "east", "west",
  "new", "wales", "victoria", "queensland", "tasmania", "territory", "holland", "zealand",
  // Generic entity-type nouns: "Australian Broadcasting Corporation" lost its
  // leading words and the residue "Broadcasting Corporation" nearly became a
  // question and a bridge; both words are entity types, never story actors.
  "corporation",
]);

/** Headline noise: words that news/rss titles carry in bulk and that must
 *  never become an organisation candidate ("What new reporting exists about
 *  December?" is exactly the embarrassment this set prevents). Used for org
 *  extraction and depth-2 candidate cleaning; ORG_STOP stays untouched for
 *  orgDomain's slug logic. */
const ORG_NOISE = new Set([
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "today", "yesterday", "tomorrow",
  "update", "updates", "latest", "breaking", "news", "report", "reports", "reported", "warning", "warns", "alert",
  "says", "said", "amid", "after", "over", "cyber", "attack", "breach", "incident", "hack", "hacked", "ransomware",
  "data", "leak", "leaked", "dump", "forum", "post", "claims", "claim", "sale", "sales", "customer", "customers",
  "loyalty", "program", "records", "million", "billion", "market", "media", "statement", "confirmed", "denies",
  "quarter", "annual", "results", "profit", "revenue", "shares", "stock", "price",
  // Headline verbs and commodity/sector nouns that answers quote in bulk —
  // each one erased a real run with junk branches like "What new public
  // reporting exists about Supply?" or "FedEx Enhances?".
  "enhances", "launches", "expands", "announces", "gains", "jumps", "rises", "falls", "slides", "surges",
  "plans", "wins", "faces", "sues", "hits", "cuts", "raises", "opens", "closes", "buys", "acquires", "bites",
  "fruit", "fruits", "produce", "vegetables", "farmers", "farmer", "growers", "grower", "supply", "supplies",
  "demand", "prices", "costs", "cost", "headlines", "headline", "outage", "outages", "disruption", "disruptions",
  "delays", "delayed", "shipping", "cargo", "freight", "logistics", "exports", "imports", "industry", "industries",
  "businesses", "business", "supermarkets", "supermarket", "workers", "services", "trading", "trade",
  // Collective nouns a headline uses for the PUBLIC, never an actor with a
  // name — each one became a junk depth-2 question live ("What new public
  // reporting exists about Aussies?" came from a cricket headline).
  "aussies", "aussie", "people", "australians", "american", "americans", "shoppers", "residents",
  "consumers", "users", "drivers", "commuters", "buyers", "sellers", "households", "families",
  "authorities", "officials", "experts", "analysts", "government", "public", "community",
  // Headline verb particles and logistics nouns from the live run of
  // 28 Dec: "FedEx Phases Out Aging Aircraft" produced the junk branch
  // "…about Phases Out Aging?" and the bridge "Phases Out Aging → FedEx";
  // "FedEx Orders" became a question; "Freighters" a bridge endpoint.
  // None of these words names a story actor.
  "phases", "phased", "phase", "out", "aging", "aircraft",
  "orders", "order", "fleet", "freighters", "freighter",
  "deliveries", "delivery", "shipments", "shipment",
  // Commodity and section words from the second live run: "Petrol",
  // "Conversation" (In Conversation with…) became one-mention questions.
  "petrol", "fuel", "diesel", "gasoline", "conversation",
  // Headline verbs the live engine runs kept turning into organisations:
  // "Akamai Lands $1.8 Billion Deal" produced the question "What new public
  // reporting exists about Akamai Lands?" — every word below is a predicate
  // or headline filler, never a story actor on its own.
  "lands", "land", "sealed", "seals", "secures", "secured", "unveils", "unveiled",
  "reveals", "revealed", "debuts", "debuted", "strikes", "struck", "joins", "joined",
  "taps", "backed", "backs", "doubles", "triples", "bets", "stakes", "takes",
  "brings", "holds", "keeps", "sends", "sent", "leads", "led", "lags", "lagged",
  "trails", "trailed", "tops", "topped", "lifts", "lifted", "drags", "dragged",
  "beats", "merges", "merged", "merger", "deal", "deals", "partner", "partners",
  "partnership", "pilot", "pilots", "invests", "investment", "investments",
  "funding", "boosts", "boosted", "vows", "vowed", "pledges", "pledged",
  "flags", "flagged", "spots", "spotted", "probes", "probed", "charges", "charged",
  "arrests", "arrested", "raids", "raided", "fines", "fined", "bans", "banned",
  "blocks", "blocked", "halts", "halted", "resumes", "resumed", "restores", "restored",
  // Section and category nouns from page titles ("Antimicrobial Resistance
  // Threats Reports" became a three-word org), plus the sector words from
  // live runs ("Agentic Ai", "Ai Cloud").
  "threats", "threat", "resistance", "guidelines", "framework", "frameworks",
  "index", "survey", "surveys", "statistics", "cloud", "agentic", "ai", "cdn",
  "platform", "stack",
  // Economic-indicator fragments live answers quote in bulk ("BLS CPI-U …"
  // became the org "Bls Cpi-U" and a follow-up question about it).
  "bls", "cpi", "cpi-u", "gdp", "epss",
]);

/** News outlets and publications — they PUBLISH the reports and appear in
 *  nearly every answer. An outlet is never an actor in the story: never a
 *  depth-2 branch, never a ripple-bridge endpoint ("Information Age" and
 *  "Infrastructure Magazine" both became junk questions live because the
 *  outlet printed the article). Matched per word, like the bridge filter. */
export const ORG_OUTLETS = new Set([
  "reuters", "bloomberg", "abc", "abc.net.au", "the age", "smh", "sydney morning herald", "guardian", "the guardian",
  "tradingview", "investing.com", "yahoo", "yahoo finance", "news.com.au", "9news", "7news", "nine news",
  "afr", "financial review", "itnews", "cyber daily", "daily telegraph", "herald sun", "sky news", "cnbc",
  "information age", "infrastructure magazine", "air cargo news", "ins magazine", "world bank",
  "sbs", "sbs news", "the australian", "australian financial review", "perth now", "news hub",
  "outlet", "press", "wire", "radio", "times", "tribune", "courier", "mail", "sun", "herald", "age", "post",
  "telegraph", "gazette", "bulletin", "chronicle", "monitor", "observer", "independent", "express",
  "broadcasting", "broadcaster",
]);
// Suffix words ("Woolworths Group", "BHP Group") are legitimate org material —
// they stay OUT of the poisoning set (ORG_STOP only checks membership, it
// never rejects a whole candidate).

const ORG_RE = /\b([A-Z][a-zA-Z&.'-]+(?:\s+[A-Z][a-zA-Z&.'-]+){0,2})\b/g;
const AMOUNT_RE = /(?:A?\$\s?|US\$\s?|AUD\s)\d[\d.,]*(?:\s?(?:million|billion|m|bn))?/gi;
const PCT_RE = /\b\d[\d.,]*\s?(?:%|per cent|percent)(?![a-z])/gi;
const MONTHS = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*";
const DATE_RE = new RegExp(`\\b(?:\\d{1,2}\\s+)?${MONTHS}\\.?(?:\\s+\\d{1,2})?(?:,?\\s*\\d{4})?\\b`, "g");
const CVE_RE = /\bCVE-\d{4}-\d{4,7}\b/gi;
const HOST_RE = /\b((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24})\b/gi;
const ASX_RE = /\b([A-Z]{2,4})\.AX\b/g;
const COUNTRIES = ["Australia", "United States", "United Kingdom", "New Zealand", "Japan", "China", "Germany", "Singapore", "India", "Canada"];

/** Geo words an IP-geo or fingerprint read leaks into answers — never orgs,
 *  never worth a depth-2 branch. */
const GEO_STOP = new Set([
  "washington", "oregon", "nevada", "texas", "california", "florida", "virginia", "georgia", "ohio", "arizona",
  "london", "sydney", "melbourne", "brisbane", "perth", "adelaide", "auckland", "tokyo", "osaka", "singapore",
  "hong kong", "new york", "los angeles", "chicago", "toronto", "vancouver", "frankfurt", "amsterdam", "dublin",
  "north america", "south america", "europe", "asia", "oceania", "unknown", "reserved", "private", "local",
]);

/** Extract candidate entities from any (already sanitized) text. Orgs are
 *  capitalized runs filtered against a stoplist — heuristic, transparent,
 *  and only ever used to NAME follow-up questions. */
export function extractEntities(text: string): EngineEntity[] {
  const out: EngineEntity[] = [];
  const seen = new Set<string>();
  const push = (kind: EngineEntity["kind"], raw: string, clean = true) => {
    const value = clean ? sanitizeEntity(raw) : raw.trim().slice(0, 64);
    if (!value) return;
    const key = `${kind}:${value.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, value });
  };

  for (const m of text.matchAll(AMOUNT_RE)) push("amount", m[0].replace(/\s+/g, " ").trim());
  for (const m of text.matchAll(PCT_RE)) push("percent", m[0].replace(/\s+/g, " ").trim());
  for (const m of text.matchAll(CVE_RE)) push("cve", m[0].toUpperCase(), false);
  for (const m of text.matchAll(ASX_RE)) push("asx", `${m[1]}.AX`, false);
  for (const m of text.matchAll(DATE_RE)) push("date", m[0].replace(/\s+/g, " ").trim());
  for (const m of text.matchAll(HOST_RE)) push("host", m[1].toLowerCase(), false);
  for (const country of COUNTRIES) {
    if (new RegExp(`\\b${country}\\b`).test(text)) push("country", country, false);
  }
  for (const m of text.matchAll(ORG_RE)) {
    const candidate = m[1].trim();
    // Possessives ("Perth's") and host-shaped tokens ("SMH.com.au") are
    // fragments, never organisations.
    if (/['’]s$/.test(candidate)) continue;
    if (candidate.includes(".")) continue;
    const words = candidate.split(/\s+/);
    // Any headline-noise or outlet word poisons the whole run: "Update
    // December" and "December 2026" are fragments, "Information Age" is the
    // publication. One exception: multi-word names ENDING in "post" —
    // Australia Post, Deutsche Post are real organisations the noise/outlet
    // words would otherwise erase (the founder brief's flagship dependency).
    const lastLower = words[words.length - 1].toLowerCase();
    const endsInNoise = words.length >= 2 && lastLower === "post";
    if (words.some((w) => ORG_NOISE.has(w.toLowerCase())) && lastLower !== "post") continue;
    if (words.some((w) => ORG_OUTLETS.has(w.toLowerCase())) && !endsInNoise) continue;
    const meaningful = words.filter((w) => !ORG_STOP.has(w.toLowerCase()));
    if (meaningful.length === 0) continue;
    // Single all-caps tokens are usually acronyms/noise; require either a
    // multi-word run or a mixed-case word of at least four letters.
    if (words.length === 1 && candidate === candidate.toUpperCase()) continue;
    if (words.length === 1 && candidate.replace(/[^A-Za-z]/g, "").length < 4) continue;
    push("org", candidate);
  }
  // One headline spawns sibling candidates ("Akamai Lands $1.8 Billion Deal
  // As CDN Becomes AI Cloud" produced "Akamai Lands", "Akamai Cdn", "Akamai
  // Technologies" AND "Akamai" in a single live run) — four near-identical
  // follow-up questions from one article. When candidates share their first
  // word, only the shortest survives; a place-named candidate never wins the
  // group ("Singapore Airlines" beats "Singapore").
  const orgs = out.filter((e) => e.kind === "org");
  if (orgs.length > 1) {
    const groups = new Map<string, EngineEntity[]>();
    for (const e of orgs) {
      const first = e.value.split(/\s+/)[0].toLowerCase();
      const list = groups.get(first) ?? [];
      list.push(e);
      groups.set(first, list);
    }
    const dropped = new Set<EngineEntity>();
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const notPlace = list.filter((e) => !PLACE_NAME_STOP.has(e.value.toLowerCase()));
      const pool = notPlace.length ? notPlace : list;
      const best = pool.reduce((a, b) => (b.value.length < a.value.length ? b : a));
      for (const e of list) if (e !== best && e.value.length > best.value.length) dropped.add(e);
    }
    if (dropped.size) for (const e of dropped) out.splice(out.indexOf(e), 1);
  }
  return out;
}

/** Places are never organisations with a domain. The live run of 30 December
 *  synthesised "unitedstates.com.au" from the country "United States" and
 *  receipted a parked host as a healthy site, and "singapore.com.au" from a
 *  circumstance that only named a city. Country names, world cities, country
 *  anchors, geo-leak words and the Australian states are all refused here
 *  before any .com.au slug is synthesised. */
const PLACE_NAME_STOP = new Set([
  ...COUNTRIES.map((c) => c.toLowerCase()),
  ...Object.keys(COUNTRY_ANCHORS),
  ...WORLD_PLACES.map((p) => p.name.toLowerCase()),
  ...GEO_STOP,
  "australia", "new south wales", "victoria", "queensland", "tasmania",
  "western australia", "south australia", "northern territory",
  "australian capital territory", "hobart", "darwin", "canberra",
]);

/** Best-effort domain for an organisation name — the ask never pretends this
 *  is verified; the fingerprint receipt is what proves or refutes it. A name
 *  that is actually a place gets null: no domain is guessed for a city. */
export function orgDomain(org: string): string | null {
  if (/\d/.test(org)) return null; // "CVE-2026-1234" is not an organisation
  const lower = org.toLowerCase();
  if (PLACE_NAME_STOP.has(lower) || lower.split(/\s+/).some((w) => PLACE_NAME_STOP.has(w))) return null;
  const slug = org
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .split(/\s+/)
    .filter((w) => !ORG_STOP.has(w))
    .slice(0, 2)
    .join("");
  if (!slug || slug.length < 4) return null;
  return `${slug}.com.au`;
}

/* ------------------------------------------------------------------ */
/* Status mapping — three labels plus unknown, never a probability     */
/* ------------------------------------------------------------------ */

export type FindingStatus = "confirmed" | "estimate" | "exposed" | "unknown";

const EXPOSED_VERDICTS = new Set([
  "certificate_invalid", "down", "spoofable", "exposed", "blacklisted", "unsafe",
  "no_dmarc", "dnssec_missing", "missing", "mismatch", "confirmed_exposure",
]);
const CONFIRMED_VERDICTS = new Set([
  "ok", "quoted", "found", "watched", "monitored", "verified", "valid", "safe", "confirmed", "registry_found",
]);
const ESTIMATE_VERDICTS = new Set(["stale_quote", "estimate", "estimated", "modeled", "modelled"]);

/** Provenance string for a free-route envelope: the miner's own source
 *  field, else its brief, else its first named source, else an item's outlet,
 *  else the wiki page URL. Receipts must be visible, not just counted. */
export function freeSourceFromEnvelope(envelope: Record<string, unknown> | null): string | null {
  if (!envelope || typeof envelope !== "object") return null;
  const take = (v: unknown, n = 200) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);
  const direct = take(envelope.source);
  if (direct) return direct;
  const brief = take(envelope.brief, 160);
  if (brief) return brief;
  if (Array.isArray(envelope.sources)) {
    const first = take((envelope.sources as unknown[])[0]);
    if (first) return first;
  }
  if (Array.isArray(envelope.items)) {
    const item = (envelope.items as Array<Record<string, unknown>>).find((i) => i && typeof i.source === "string" && i.source);
    if (item) return take(item.source);
  }
  return take(envelope.pageUrl);
}

/** Map a receipt envelope to a finding status. Refusals and errors are
 *  unknown — never spun into support. */
export function statusFromEnvelope(env: Record<string, unknown> | null): FindingStatus {
  if (!env || typeof env !== "object") return "unknown";
  const verdict = String(env.verdict ?? env.status ?? "").toLowerCase();
  if (EXPOSED_VERDICTS.has(verdict)) return "exposed";
  if (ESTIMATE_VERDICTS.has(verdict)) return "estimate";
  if (CONFIRMED_VERDICTS.has(verdict)) return "confirmed";
  const available = env.available ?? env.verified;
  if (available === true && (env.answer || env.source)) return "confirmed";
  return "unknown";
}

/* ------------------------------------------------------------------ */
/* The run                                                             */
/* ------------------------------------------------------------------ */

export interface EngineReceipt {
  httpStatus: number | null;
  verdict: string | null;
  confidence: number | null;
  source: string | null;
  retrievedAt: string | null;
  costUsd: number | null;
  rail: "free" | "paid" | "planned";
}

export interface EngineNode {
  id: string;
  depth: 0 | 1 | 2;
  /** Consequence order: 0 seed, 1 direct asks, 2+ propagation rounds. The
   *  depth field stays capped for map/UI compatibility; order is the truth.
   *  Optional so hand-built test fixtures remain valid. */
  order?: number;
  kind: "seed" | "followup";
  label: string;
  question: string | null;
  minerSlug: string | null;
  minerId: string | null;
  intent: string | null;
  status: FindingStatus;
  source: string | null;
  date: string | null;
  receipt: EngineReceipt | null;
  /** Sanitized excerpt of what the miner actually said — the raw material
   *  for the plain-language briefing and the ripple-bridge analysis. */
  answerExcerpt?: string | null;
  /** Plain-language reason this question matters to the user's circumstance
   *  (circumstances mode). Absent for incident runs. */
  why?: string | null;
  /** Figures (amounts, percentages) the receipted answer carries verbatim —
   *  the receipted material for "quantify where evidence allows". Absent or
   *  empty when the miner's answer carried none. */
  figures?: EngineFigure[];
}

export interface EngineEdge {
  from: string;
  to: string;
  relation: "asks" | "derived";
  question: string;
  minerSlug: string | null;
  minerId: string | null;
  rail: "free" | "paid" | "planned";
  receipt: EngineReceipt | null;
}

export interface EngineFigure {
  kind: "amount" | "percent";
  text: string;
}

/** Figures a receipted answer carries — the ONLY numbers Cascade ever shows
 *  as consequence scale, because each one sits inside a dated, sourced
 *  receipt. Amounts and percentages extracted verbatim, never summed, never
 *  extrapolated, capped so a chatty answer cannot flood the panel. */
export function extractFigures(text: string): EngineFigure[] {
  const out: EngineFigure[] = [];
  const seen = new Set<string>();
  const push = (kind: EngineFigure["kind"], raw: string) => {
    const t = raw.replace(/\s+/g, " ").trim();
    if (!t) return;
    const key = `${kind}:${t.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, text: t });
  };
  for (const m of text.matchAll(AMOUNT_RE)) push("amount", m[0]);
  for (const m of text.matchAll(PCT_RE)) push("percent", m[0]);
  return out.slice(0, 6);
}

export interface EngineNote {
  at: string;
  note: string;
}

export interface EngineRun {
  seedFinding: string;
  incidentId: string | null;
  /** Which direction of investigation produced this run. */
  mode?: "incident" | "circumstances";
  /** Circumstances mode only: what the engine understood about the user. */
  circumstances?: CircumstanceProfile;
  /** Circumstances mode only: candidate ripples found in receipted answers
   *  (a disruption org and a user dependency named in the same report). */
  bridges?: CircumstanceBridge[];
  /** Circumstances mode only: plain-language questions to refine the next run. */
  followUps?: string[];
  startedAt: string;
  finishedAt: string;
  killSwitch: boolean;
  dryRun: boolean;
  budget: { capUsd: number; spentUsd: number; capSource: string };
  asks: Array<{
    question: string;
    minerSlug: string | null;
    minerId: string | null;
    intent: string | null;
    rail: "free" | "paid";
    status: FindingStatus;
    costUsd: number | null;
  }>;
  nodes: EngineNode[];
  edges: EngineEdge[];
  notes: EngineNote[];
}

/** One planned ask: a question, its miner lane, and how deep it sits. */
export interface PlannedAsk {
  text: string;
  intent: string;
  rail: "free" | "paid";
  route?: string;
  routeParam?: Record<string, string>;
  params?: Record<string, string>;
  minerId?: string | number;
  minerSlug?: string | null;
  depth: 1 | 2;
  /** Consequence order this ask sits at (1 = direct; 2+ = propagation). */
  order?: number;
  deriveFrom?: string;
  /** Plain-language relevance note (circumstances planner). */
  why?: string;
}

/** A peer miner that can serve paid asks, resolved from the live registry. */
interface PeerCandidate {
  id: string;
  name: string;
  slug: string;
  base_url: string;
  capabilities: string[];
  costPerCall: number;
}

const PAID_WANTED_INTENTS = ["FINANCIAL_DATA_GENERAL", "STOCK_PRICE_ASX_EQUITY", "FACT_CHECK_GENERAL", "DNS_RECORD_LOOKUP_GENERAL"];
const PEER_SLUG_HINTS = ["spillway", "footing", "ledger", "finance", "dns", "fact"];

/** Resolve other builders' miners for the paid rail from the LIVE devnode
 *  registry — candidate ids are never hardcoded; the network's current state
 *  is the authority. Our own deployment and zero-capability rows excluded. */
export async function resolvePaidPeers(): Promise<{ peers: PeerCandidate[]; note: string | null }> {
  try {
    const res = await engineFetch(`${(process.env.TELEGRAPH_NODE_URL ?? "https://devnode.telegraphprotocol.com").replace(/\/+$/, "")}/engine/v1/miners`);
    if (!res.ok) return { peers: [], note: `registry read failed (HTTP ${res.status}) — paid rail unavailable this run` };
    const body = (await res.json()) as { miners?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>;
    const rows = Array.isArray(body) ? body : body.miners ?? [];
    const peers: PeerCandidate[] = [];
    for (const r of rows) {
      const base = String(r.base_url ?? "");
      const caps = Array.isArray(r.capabilities) ? (r.capabilities as string[]) : [];
      if (!base || base.includes(OWN_HOST)) continue;
      if (caps.length === 0) continue;
      const slug = String(r.slug ?? "");
      const wanted = caps.filter((c) => PAID_WANTED_INTENTS.includes(c));
      if (wanted.length === 0) continue;
      peers.push({
        id: String(r.id ?? ""),
        name: String(r.name ?? slug),
        slug,
        base_url: base,
        capabilities: wanted,
        costPerCall: Number(r.cost_per_call ?? 0) || 0,
      });
    }
    // Prefer the spec's named lanes (Spillway for financial figures, Footing
    // for DNS) by slug hint, then by fewest capabilities (most specialist).
    const hintScore = (p: PeerCandidate) => {
      const i = PEER_SLUG_HINTS.findIndex((h) => p.slug.toLowerCase().includes(h));
      return i === -1 ? 99 : i;
    };
    peers.sort((a, b) => hintScore(a) - hintScore(b) || a.capabilities.length - b.capabilities.length);
    if (peers.length === 0) return { peers: [], note: "no peer miner serves the wanted intents — paid rail skipped this run" };
    return { peers: peers.slice(0, 4), note: null };
  } catch (err) {
    return { peers: [], note: `registry read errored (${err instanceof Error ? err.message : "unknown"}) — paid rail unavailable this run` };
  }
}

/** Plan the follow-up questions from the seed's OWN entities. Templates bind
 *  entity kinds to fleet capabilities — nothing here knows any incident. */
export function planQuestions(seed: string, entities: EngineEntity[], peers: PeerCandidate[], maxQuestions: number): PlannedAsk[] {
  const orgs = entities.filter((e) => e.kind === "org").slice(0, 3).map((e) => e.value);
  const hosts = entities.filter((e) => e.kind === "host").slice(0, 2).map((e) => e.value);
  const amounts = entities.filter((e) => e.kind === "amount").length > 0;
  const cves = entities.filter((e) => e.kind === "cve").slice(0, 1).map((e) => e.value);
  const asxCodes = entities.filter((e) => e.kind === "asx").slice(0, 1).map((e) => e.value);
  const countries = entities.filter((e) => e.kind === "country").slice(0, 1).map((e) => e.value);
  const primary = orgs[0];
  const asks: PlannedAsk[] = [];

  if (primary) {
    asks.push({ text: `What new public reporting exists about ${primary}?`, intent: "NEWS_SEARCH_GENERAL", rail: "free", route: "/api/miner/newsmonitor", routeParam: { q: `new reporting ${primary}` }, minerSlug: "nightshift-newsmonitor", depth: 1 });
    const domain = orgDomain(primary);
    if (domain) {
      asks.push({ text: `What does the infrastructure fingerprint show for ${domain}?`, intent: "INFRASTRUCTURE_FINGERPRINT", rail: "free", route: "/api/miner/fingerprint", routeParam: { host: domain }, minerSlug: "nightshift-fingerprint", depth: 1 });
    }
    asks.push({ text: `What changed recently on the Wikipedia page '${primary}'?`, intent: "RESEARCH_QUERY_GENERAL", rail: "free", route: "/api/miner/wikiwatch", routeParam: { page: primary }, minerSlug: "nightshift-wikiwatch", depth: 1 });
  }
  for (const code of asxCodes) {
    asks.push({ text: `What is the current share price of ${code.replace(/\.AX$/, "")} on the ASX?`, intent: "STOCK_PRICE_ASX_EQUITY", rail: "free", route: "/api/miner/asx", routeParam: { code }, minerSlug: "nightshift-asx", depth: 1 });
  }
  for (const cve of cves) {
    asks.push({ text: `Triage ${cve}: severity, EPSS and known exploitation.`, intent: "VULNERABILITY_TRIAGE_GENERAL", rail: "free", route: "/api/miner/vulntriage", routeParam: { cve }, minerSlug: "nightshift-vulntriage", depth: 1 });
  }
  for (const country of countries) {
    asks.push({ text: `What was the latest CPI inflation print for ${country}?`, intent: "MACRO_ECONOMIC_INDICATOR_GENERAL", rail: "free", route: "/api/miner/macro", routeParam: { query: `latest CPI inflation for ${country}` }, minerSlug: "nightshift-macro", depth: 1 });
  }
  // The seed carried a figure: the financial-figure lane goes to a peer
  // miner (paid, budget-capped) when the network has one, else to our own
  // free market-data read when the org maps to a listed code.
  if (amounts && primary) {
    const financialPeer = peers.find((p) => p.capabilities.includes("FINANCIAL_DATA_GENERAL"));
    if (financialPeer) {
      asks.push({ text: `What are the reported financial figures for ${primary} around the seed finding's amounts?`, intent: "FINANCIAL_DATA_GENERAL", rail: "paid", minerId: financialPeer.id, minerSlug: financialPeer.slug, depth: 1 });
    } else if (asxCodes.length > 0) {
      asks.push({ text: `What are the market cap and volume for ${asxCodes[0].replace(/\.AX$/, "")} on the ASX?`, intent: "FINANCIAL_DATA_GENERAL", rail: "free", route: "/api/miner/marketdata", routeParam: { code: asxCodes[0] }, minerSlug: "nightshift-marketdata", depth: 1 });
    }
  }
  // DNS lane to a peer (Footing per the spec) when one serves it.
  const dnsPeer = peers.find((p) => p.capabilities.includes("DNS_RECORD_LOOKUP_GENERAL"));
  const dnsTarget = hosts[0] ?? (primary ? orgDomain(primary) : null);
  if (dnsPeer && dnsTarget) {
    asks.push({ text: `What do DNS records show for ${dnsTarget}?`, intent: "DNS_RECORD_LOOKUP_GENERAL", rail: "paid", minerId: dnsPeer.id, minerSlug: dnsPeer.slug, depth: 1, params: { name: dnsTarget, record_type: "A" } });
  } else if (dnsTarget) {
    asks.push({ text: `What are the DNS records for ${dnsTarget}?`, intent: "DNS_RECORD_LOOKUP_GENERAL", rail: "free", route: "/api/miner/dns", routeParam: { domain: dnsTarget }, minerSlug: "nightshift-dns", depth: 1 });
  }
  // Corporate identity: is the primary org a registered entity, and where?
  // (Receipted registry reads anchor the org to a jurisdiction — real,
  // keyless, and it disambiguates same-named orgs.)
  if (primary && asks.length < maxQuestions) {
    asks.push({ text: `Which corporate registry lists ${primary}, and under what registration?`, intent: "CORPORATE_REGISTRY_LOOKUP_GENERAL", rail: "free", route: "/api/miner/registry", routeParam: { name: primary }, minerSlug: "nightshift-registry", depth: 1 });
  }
  // Infrastructure dependency probes for the primary org's domain: uptime
  // and email security are the two dependency surfaces a disruption hits
  // first (Net Monitor + EmailSec lanes — previously unconsumed here).
  if (primary && domainProbeable(primary)) {
    const dom = orgDomain(primary)!;
    if (asks.length < maxQuestions) {
      asks.push({ text: `Is ${dom} up right now, and how fast does it respond?`, intent: "SERVER_UPTIME_MONITOR_GENERAL", rail: "free", route: "/api/miner/netmonitor", routeParam: { host: dom }, minerSlug: "nightshift-preflight", depth: 1 });
    }
    if (asks.length < maxQuestions) {
      asks.push({ text: `What do the email-security records of ${dom} show?`, intent: "EMAIL_SECURITY_GENERAL", rail: "free", route: "/api/miner/emailsec", routeParam: { domain: dom }, minerSlug: "nightshift-emailsec", depth: 1 });
    }
  }
  // Severe-weather lane for the seed's places and countries — the founder's
  // brief is not Australia-only, so the lane resolves any named world place.
  const worldPlace = findWorldPlace(seed);
  const countryAnchor = findCountryAnchor(seed);
  const weatherTarget = worldPlace?.name ?? countryAnchor?.country ?? countries[0];
  if (weatherTarget && asks.length < maxQuestions) {
    asks.push({ text: `What severe weather alerts are active in ${weatherTarget} right now?`, intent: "SEVERE_WEATHER_ALERT_GENERAL", rail: "free", route: "/api/miner/storm", routeParam: { area: weatherTarget }, minerSlug: "nightshift-storm", depth: 1 });
  }
  if (weatherTarget && asks.length < maxQuestions) {
    asks.push({ text: `What is the current temperature in ${weatherTarget}?`, intent: "WEATHER_CHECK_TEMPERATURE", rail: "free", route: "/api/miner/weather", routeParam: { location: weatherTarget }, minerSlug: "nightshift-weather-live", depth: 1 });
  }
  // Top up to the minimum breadth from the second org when the seed was thin.
  if (orgs[1]) {
    asks.push({ text: `What new public reporting exists about ${orgs[1]}?`, intent: "NEWS_SEARCH_GENERAL", rail: "free", route: "/api/miner/newsmonitor", routeParam: { q: `new reporting ${orgs[1]}` }, minerSlug: "nightshift-newsmonitor", depth: 1 });
  }
  return dedupeAsks(asks).slice(0, Math.max(MIN_QUESTIONS, Math.min(MAX_QUESTIONS, maxQuestions)));
}

/** A domain probe is only planned when the org plausibly maps to a domain
 *  (orgDomain returns .com.au) — never probed for junk candidates. */
function domainProbeable(org: string): boolean {
  return orgDomain(org) !== null;
}

/** The family key an organisation candidate dedupes on: its first word. One
 *  headline names "Akamai", "Akamai Technologies" and "Akamai Lands" — the
 *  follow-up question must fire once for the family, not once per fragment. */
function orgFamily(value: string): string {
  return value.split(/\s+/)[0].toLowerCase();
}

function dedupeAsks(asks: PlannedAsk[]): PlannedAsk[] {
  const seen = new Set<string>();
  return asks.filter((a) => {
    const key = `${a.intent}:${a.text.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Execute one free ask against our own fleet route. The envelope IS the
 *  receipt: verdict, confidence, source and retrieved_at come straight off
 *  the miner's own answer. */
async function askFreeRoute(ask: PlannedAsk, base: string): Promise<{ envelope: Record<string, unknown> | null; httpStatus: number | null; error?: string }> {
  const url = new URL(`${base}${ask.route}`);
  for (const [k, v] of Object.entries(ask.routeParam ?? {})) url.searchParams.set(k, v);
  try {
    const res = await engineFetch(url.toString(), { headers: { Accept: "application/json" } });
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { envelope: body, httpStatus: res.status };
  } catch (err) {
    return { envelope: null, httpStatus: null, error: err instanceof Error ? err.message : "read failed" };
  }
}

export interface RunOptions {
  incidentId?: string | null;
  maxQuestions?: number;
  dryRun?: boolean;
  /** Forward-propagation round cap (consequence order 2..maxRounds). Default
   *  DEFAULT_MAX_ROUNDS; the what-if scenarios tune this per assumption. */
  maxRounds?: number;
  /** How many new-org branches one propagation round may fire. */
  roundBreadth?: number;
  /** Default true. When false the paid peer rail is refused for this run —
   *  every peer ask is receipted as unavailable, never faked. Surfaces that
   *  must guarantee $0.00 spend (anonymous MCP callers) set this. */
  allowPaidRail?: boolean;
  /** "incident" (default): the seed is a finding, questions grow outward.
   *  "circumstances": the seed is the USER'S SITUATION — the engine parses
   *  what they depend on, probes each dependency, and reports candidate
   *  ripples. Both directions of the founder's brief. */
  mode?: "incident" | "circumstances";
  now?: () => Date;
}

/** Run the engine from a seed finding. Depth-2 branching happens only where
 *  a depth-1 answer named a NEW organisation (capped); everything else stays
 *  at depth 1, and unsupported answers stay unknown. */
export async function runFromSeed(seedFinding: string, opts: RunOptions = {}): Promise<EngineRun> {
  const now = opts.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const notes: EngineNote[] = [];
  const note = (n: string) => notes.push({ at: now().toISOString(), note: n });

  const capUsd = engineBudgetCapUsd();
  const mode = opts.mode ?? "incident";
  const run: EngineRun = {
    seedFinding: seedFinding.slice(0, 500),
    incidentId: opts.incidentId ?? null,
    mode,
    startedAt,
    finishedAt: startedAt,
    killSwitch: engineKillSwitch(),
    dryRun: opts.dryRun ?? false,
    budget: { capUsd, spentUsd: 0, capSource: process.env.NIGHTSHIFT_ENGINE_BUDGET_CAP_USD ? "env" : "default" },
    asks: [],
    nodes: [],
    edges: [],
    notes,
  };
  if (run.killSwitch) {
    note("kill switch set (NIGHTSHIFT_ENGINE_DISABLED=1) — no asks fired");
    run.finishedAt = now().toISOString();
    return run;
  }

  const seedText = sanitizeAnswerText(seedFinding);
  const seedEntities = extractEntities(seedText);
  note(`seed entities: ${seedEntities.map((e) => `${e.kind}=${e.value}`).join(", ") || "none"}`);

  const { peers, note: peerNote } = await resolvePaidPeers();
  if (peerNote) note(peerNote);
  const planned =
    mode === "circumstances"
      ? [...planCircumstanceAsks(parseCircumstances(seedText), opts.maxQuestions ?? MAX_QUESTIONS),
         ...planReverseDepthAsks(parseCircumstances(seedText), opts.maxQuestions ?? MAX_QUESTIONS)].slice(0, Math.max(MIN_QUESTIONS, Math.min(MAX_QUESTIONS, (opts.maxQuestions ?? MAX_QUESTIONS) + 2)))
      : planQuestions(seedText, seedEntities, peers, opts.maxQuestions ?? MAX_QUESTIONS);
  note(
    mode === "circumstances"
      ? "circumstances mode: planned asks from what the user depends on (named providers, products, region, channel categories)"
      : `planned ${planned.length} follow-up question(s) from the seed's own entities`,
  );

  const seenOrgs = new Set(seedEntities.filter((e) => e.kind === "org").map((e) => e.value.toLowerCase()));
  const maxRounds = Math.max(1, Math.min(6, opts.maxRounds ?? DEFAULT_MAX_ROUNDS));
  const roundBreadth = Math.max(1, Math.min(MAX_ROUND_BREADTH, opts.roundBreadth ?? MAX_ROUND_BREADTH));
  let depth2Branches = 0;
  /** Full receipted answer text per node id — the frequency signal for the
   *  bridge analysis (excerpts alone cannot tell a headline fragment from a
   *  story subject). Never persisted on the node: run-local only. */
  const answerTextById = new Map<string, string>();

  const seedNode: EngineNode = {
    id: "seed",
    depth: 0,
    order: 0,
    kind: "seed",
    label: seedText.slice(0, 160),
    question: null,
    minerSlug: null,
    minerId: null,
    intent: null,
    status: "confirmed",
    source: null,
    date: null,
    receipt: null,
  };
  run.nodes.push(seedNode);

  let nodeSeq = 0;
  const nextNodeId = () => `q${++nodeSeq}`;
  /** Receipted answer text for the CURRENT round — propagation seeds only
 *  from answers this run actually received. */
  const roundAnswers: Array<{ nodeId: string; order: number; text: string }> = [];

  const executeAsk = async (ask: PlannedAsk, fromId: string): Promise<void> => {
    if (ask.rail === "paid" && run.budget.spentUsd + 0.01 > capUsd) {
      note(`budget cap $${capUsd.toFixed(2)} reached before paid ask "${ask.text.slice(0, 60)}" — skipped, never signed`);
      return;
    }
    let receipt: EngineReceipt;
    let status: FindingStatus;
    let answerEntities: EngineEntity[] = [];
    let answerExcerpt: string | null = null;
    let answerFigures: EngineFigure[] = [];
    let answerText = "";
    if (run.dryRun) {
      receipt = { httpStatus: null, verdict: null, confidence: null, source: null, retrievedAt: null, costUsd: null, rail: "planned" };
      status = "unknown";
    } else if (ask.rail === "free" && ask.route) {
      const { envelope, httpStatus, error } = await askFreeRoute(ask, ownBase());
      if (error) {
        receipt = { httpStatus, verdict: null, confidence: null, source: null, retrievedAt: null, costUsd: null, rail: "free" };
        note(`free ask failed (${error}) — receipted as failed, never guessed through`);
      } else {
        receipt = {
          httpStatus,
          verdict: envelope ? String(envelope.verdict ?? null) : null,
          confidence: envelope && typeof envelope.confidence === "number" ? envelope.confidence : null,
          source: freeSourceFromEnvelope(envelope),
          retrievedAt: envelope && typeof envelope.retrieved_at === "string" ? envelope.retrieved_at : null,
          costUsd: 0,
          rail: "free",
        };
        answerText = envelope && typeof envelope.answer === "string" ? sanitizeAnswerText(envelope.answer) : "";
        answerEntities = extractEntities(answerText);
        answerFigures = extractFigures(answerText);
        answerExcerpt = answerText.slice(0, 280) || null;
      }
      status = statusFromEnvelope(envelope);
    } else if (ask.rail === "paid" && opts.allowPaidRail === false) {
      note(`paid rail disabled for this run — peer ask "${ask.text.slice(0, 50)}" recorded as unavailable, never faked`);
      receipt = { httpStatus: null, verdict: null, confidence: null, source: null, retrievedAt: null, costUsd: null, rail: "paid" };
      status = "unknown";
    } else {
      // Paid peer ask through the node's per-miner route. askMiner prices the
      // 402 challenge itself and refuses to sign above remainingBudget — the
      // hard cap is enforced twice (here and in the flow).
      try {
        const { askMiner, paidCredentialsConfigured } = await import("@/lib/telegraph/client");
        if (!paidCredentialsConfigured()) {
          note(`paid rail not configured (TELEGRAPH_EVM_PRIVATE_KEY missing) — peer ask "${ask.text.slice(0, 50)}" recorded as unavailable, never faked`);
          receipt = { httpStatus: null, verdict: null, confidence: null, source: null, retrievedAt: null, costUsd: null, rail: "paid" };
          status = "unknown";
        } else {
          const answer = await askMiner({
            query: ask.text,
            minerId: ask.minerId!,
            remainingBudgetUsdCents: Math.round((capUsd - run.budget.spentUsd) * 100),
            intent: ask.intent,
            params: ask.params,
          });
          run.budget.spentUsd += answer.costUsd ?? 0;
          const env = answer.answer ?? {};
          receipt = {
            httpStatus: 200,
            verdict: typeof env.verdict === "string" ? env.verdict : null,
            confidence: typeof env.confidence === "number" ? env.confidence : null,
            source: typeof env.source === "string" ? env.source : answer.receipt ? `receipt ${answer.receipt.receipt_hash}` : null,
            retrievedAt: new Date().toISOString(),
            costUsd: answer.costUsd,
            rail: "paid",
          };
          answerText = typeof env.answer === "string" ? sanitizeAnswerText(env.answer) : "";
          answerEntities = extractEntities(answerText);
          answerFigures = extractFigures(answerText);
          answerExcerpt = answerText.slice(0, 280) || null;
          status = statusFromEnvelope(env);
        }
      } catch (err) {
        receipt = { httpStatus: null, verdict: null, confidence: null, source: null, retrievedAt: null, costUsd: null, rail: "paid" };
        note(`paid ask errored (${err instanceof Error ? err.message : "unknown"}) — receipted as failed, never faked`);
        status = "unknown";
      }
    }

    const id = nextNodeId();
    const order = ask.order ?? ask.depth;
    const node: EngineNode = {
      id,
      depth: (order >= 2 ? 2 : order) as 0 | 1 | 2,
      order,
      kind: "followup",
      label: ask.text.slice(0, 160),
      question: ask.text,
      minerSlug: ask.minerSlug ?? null,
      minerId: ask.minerId != null ? String(ask.minerId) : null,
      intent: ask.intent,
      status,
      source: receipt.source,
      date: receipt.retrievedAt,
      receipt,
      answerExcerpt,
      why: ask.why ?? null,
      figures: answerFigures.length > 0 ? answerFigures : undefined,
    };
    run.nodes.push(node);
    if (answerText) {
      answerTextById.set(id, answerText);
      if (order >= 1 && (status === "confirmed" || status === "estimate")) {
        roundAnswers.push({ nodeId: id, order, text: answerText });
      }
    }
    run.edges.push({ from: fromId, to: id, relation: "asks", question: ask.text, minerSlug: ask.minerSlug ?? null, minerId: ask.minerId != null ? String(ask.minerId) : null, rail: receipt.rail === "planned" ? "planned" : ask.rail, receipt });
    run.asks.push({ question: ask.text, minerSlug: ask.minerSlug ?? null, minerId: ask.minerId != null ? String(ask.minerId) : null, intent: ask.intent, rail: ask.rail, status, costUsd: receipt.costUsd });

    // Depth 2: only where this answer NAMED a new organisation, capped both
    // per run and per single answer, and only from candidates that survive
    // the headline-noise filter — junk fragments never become questions.
    if (ask.depth === 1 && (status === "confirmed" || status === "estimate") && depth2Branches < MAX_DEPTH2_BRANCHES) {
      let perAnswerBranches = 0;
      // The receipt's own source line names the PUBLICATION ("Information
      // Age", "World Bank API…") — an org candidate that appears inside the
      // source string is the reporter, not a story actor, and never branches.
      const sourceLower = (receipt.source ?? "").toLowerCase();
      for (const ent of answerEntities.filter((e) => e.kind === "org")) {
        if (depth2Branches >= MAX_DEPTH2_BRANCHES || perAnswerBranches >= MAX_DEPTH2_PER_ANSWER) break;
        if (sourceLower && ent.value.length > 2 && sourceLower.includes(ent.value.toLowerCase())) continue;
        // An answer's org run may carry stop-words, headline noise or TLS/DNS
        // jargon — clean the candidate before it can become a question (answers
        // are data, and data can be fragmentary).
        const cleaned = sanitizeEntity(
          ent.value
            .split(/\s+/)
            .filter((w) => !ORG_STOP.has(w.toLowerCase()) && !ORG_NOISE.has(w.toLowerCase()))
            .join(" ") ?? "",
        );
        if (!cleaned || cleaned.length < 5) continue;
        const cleanedWords = cleaned.split(/\s+/);
        if (cleanedWords.some((w) => ORG_NOISE.has(w.toLowerCase()))) continue;
        if (cleanedWords.length === 1 && cleaned === cleaned.toUpperCase()) continue;
        const key = cleaned.toLowerCase();
        // A candidate is only worth a follow-up question when the receipted
        // answer mentions it MORE THAN ONCE — headline fragments appear
        // exactly once ("Surprising", "Petrol" as single words; "Makes Covid"
        // and "EXPERT REACTION" as multi-word fragments all slipped through
        // on the live runs); the story's subject repeats. Applies to every
        // candidate, single- or multi-word: depth-2 breadth is optional
        // exploration, so a missed marginal follow-up costs less than a
        // visible junk question on the map.
        {
          const hay = ` ${answerText.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
          const mentions = hay.split(` ${key} `).length - 1;
          if (mentions < 2) continue;
        }
        if (seenOrgs.has(orgFamily(key)) || key === "nightshift") continue;
        if (GEO_STOP.has(key) || COUNTRIES.some((c) => c.toLowerCase() === key)) continue;
        seenOrgs.add(orgFamily(key));
        depth2Branches += 1;
        perAnswerBranches += 1;
        const deeper: PlannedAsk = {
          text: `What new public reporting exists about ${cleaned}?`,
          intent: "NEWS_SEARCH_GENERAL",
          rail: "free",
          route: "/api/miner/newsmonitor",
          routeParam: { q: `new reporting ${cleaned}` },
          minerSlug: "nightshift-newsmonitor",
          depth: 2,
          deriveFrom: ask.text,
        };
        await executeAsk(deeper, id);
      }
    }
  };

  for (const ask of planned) {
    if (nodeSeq >= planned.length + MAX_DEPTH2_BRANCHES + 8 + maxRounds * roundBreadth) break; // structural hard stop
    await executeAsk(ask, "seed");
  }

  /* ---------------------------------------------------------------- */
  /* Forward propagation rounds (consequence order 2..maxRounds)       */
  /* Each round asks about the NEW organisations receipted answers of  */
  /* the previous round actually named — the founder's brief: keep     */
  /* going while meaningful findings remain, never a fixed 2-layer cap.*/
  /* ---------------------------------------------------------------- */
  if (mode === "incident") {
    for (let round = 2; round <= maxRounds; round++) {
      const frontier = roundAnswers.filter((a) => a.order === round - 1);
      if (frontier.length === 0) {
        note(`round ${round}: no receipted findings to propagate — propagation stops honestly`);
        break;
      }
      // Candidate orgs named in the frontier answers, most-mentioned first,
      // folded into families so one headline's fragments ask one question.
      const counts = new Map<string, { mentions: number; display: string }>();
      for (const a of frontier) {
        for (const ent of extractEntities(sanitizeAnswerText(a.text))) {
          if (ent.kind !== "org") continue;
          const cleaned = sanitizeEntity(
            ent.value.split(/\s+/).filter((w) => !ORG_STOP.has(w.toLowerCase()) && !ORG_NOISE.has(w.toLowerCase())).join(" ") ?? "",
          );
          if (!cleaned || cleaned.length < 5) continue;
          const key = cleaned.toLowerCase();
          if (seenOrgs.has(orgFamily(key)) || key === "nightshift") continue;
          if (GEO_STOP.has(key) || COUNTRIES.some((c) => c.toLowerCase() === key)) continue;
          const family = orgFamily(key);
          const cur = counts.get(family);
          counts.set(family, { mentions: (cur?.mentions ?? 0) + 1, display: !cur || key.length < cur.display.length ? key : cur.display });
        }
      }
      const candidates = [...counts.entries()]
        .sort((a, b) => b[1].mentions - a[1].mentions || a[0].localeCompare(b[0]))
        .slice(0, roundBreadth);
      if (candidates.length === 0) {
        note(`round ${round}: every named organisation was already investigated — nothing meaningful left`);
        break;
      }
      note(`round ${round}: propagating to ${candidates.length} new organisation(s) named in receipted answers`);
      let fired = 0;
      for (const [family, { display }] of candidates) {
        if (fired >= roundBreadth) break;
        const label = display.replace(/\b\w/g, (c) => c.toUpperCase());
        seenOrgs.add(family);
        const prop: PlannedAsk = {
          text: `What new public reporting exists about ${label}?`,
          intent: "NEWS_SEARCH_GENERAL",
          rail: "free",
          route: "/api/miner/newsmonitor",
          routeParam: { q: `new reporting ${label}` },
          minerSlug: "nightshift-newsmonitor",
          depth: 2,
          order: round,
          deriveFrom: frontier.map((f) => f.nodeId).join(","),
        };
        await executeAsk(prop, frontier[0].nodeId);
        fired++;
      }
      if (run.budget.spentUsd >= capUsd) {
        note(`budget cap $${capUsd.toFixed(2)} reached mid-round — propagation stops, never signs past the cap`);
        break;
      }
    }
  }

  // Circumstances mode post-analysis: candidate ripples (butterfly effect)
  // found only where a receipted answer named both a disruption and one of
  // the user's own dependencies, plus the plain-language follow-up questions
  // the user's text left open.
  if (mode === "circumstances") {
    const profile = parseCircumstances(seedText);
    run.circumstances = profile;
    run.bridges = computeBridges(run.nodes, profile, answerTextById);
    run.followUps = generateFollowUps(profile, seedText);
    if (run.bridges.length > 0) {
      note(`${run.bridges.length} candidate ripple bridge(s) found in receipted answers — labelled possible, never causal`);
    }
  }

  run.finishedAt = now().toISOString();
  return run;
}
