import { NextRequest, NextResponse } from "next/server";
import { getText, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — serves the canonical intent SANCTIONS_SCREENING_MATCH_GENERAL.
 *
 * "Is this wallet / name on the sanctions list?" — answered from OFAC's own
 * published lists, keyless: SDN.CSV is fetched and parsed (entry names and the
 * digital-currency addresses embedded in remarks), ALT.CSV adds known aliases,
 * and the request is screened against both. A 0x address in the request takes
 * the verbatim-address path (the highest-confidence check); a person or company
 * name takes the name-screening path with bounded fuzzy matching and is always
 * labelled a candidate for identity review, never a confirmed identity.
 * Canonical output fields (matched, matches, lists, match_score, summary,
 * as_of) sit alongside the fleet's own fields. A clear result states which list
 * was checked and when — never a clearance or a legal opinion.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
const ADDR_IN_TEXT_RE = /0x[a-fA-F0-9]{40}/g;

interface SdnMatch {
  name: string;
  kind: "primary" | "alias" | "digital-currency-address";
  program: string | null;
  similarity: number;
}

interface SanctionsAnswer {
  available: boolean;
  verdict: "clear" | "sanctions_match" | "possible_match" | "address_not_identified" | "invalid_address" | "upstream_error";
  address: string | null;
  name: string | null;
  matched: boolean | null;
  matches: SdnMatch[] | null;
  lists: string[] | null;
  match_score: number | null;
  ofac_listed: boolean | null;
  list_checked_at: string | null;
  list_entries_scanned: number | null;
  list_published_at: string | null;
  sources: string[];
  note: string | null;
  source: string;
  retrieved_at: string;
  as_of: string | null;
  summary: string | null;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<SanctionsAnswer> & Pick<SanctionsAnswer, "verdict" | "confidence" | "reason">): SanctionsAnswer {
  const out: SanctionsAnswer = {
    available: false,
    address: null,
    name: null,
    matched: null,
    matches: null,
    lists: null,
    match_score: null,
    ofac_listed: null,
    list_checked_at: null,
    list_entries_scanned: null,
    list_published_at: null,
    sources: ["OFAC SDN list (SDN.CSV, treasury.gov, keyless)"],
    note: null,
    source: "OFAC SDN list (SDN.CSV + ALT.CSV aliases, treasury.gov, keyless)",
    retrieved_at: new Date().toISOString(),
    as_of: null,
    summary: null,
    answer: null,
    ...partial,

  };
  if (out.summary == null && out.reason) out.summary = out.reason;
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

interface SdnName {
  raw: string;
  kind: "primary" | "alias";
  program: string;
  /** Every screening variant: the name as listed, the comma-reordered
   *  "First Middle LAST" form OFAC implies, and any parenthetical spans. */
  variants: Array<{ tokens: string[]; joined: string }>;
}

interface SdnSnapshot {
  /** Lower-cased hex addresses extracted from SDN entries (remarks carry the
   *  digital-currency identifiers for sanctioned persons and entities). */
  addresses: Set<string>;
  /** Primary entries plus known aliases, pre-tokenized for screening. */
  names: SdnName[];
  entryCount: number;
  checkedAt: number;
}

/** One-per-24h-per-instance snapshot of both OFAC files. A failed refresh
 *  keeps the previous snapshot alive rather than degrading to "clear". */
let sdnSnapshot: SdnSnapshot | null = null;
const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;

/** Tolerant quoted-CSV line splitter (fields never span lines in these files). */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Articles carry no screening weight; keep them out of token sets so
 *  "THE Wagner Group" and "Wagner Group" land on the same tokens. */
const ARTICLES = new Set(["THE", "A", "AN"]);

function tokensOf(value: string): string[] {
  const norm = value
    .replace(/\([^)]*\)/g, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
  return norm ? norm.split(" ").filter((t) => t && !ARTICLES.has(t)) : [];
}

/** Screening variants for one listed name:
 *  - as written ("PUTIN, Vladimir Vladimirovich" → PUTIN VLADIMIR VLADIMIROVICH)
 *  - comma-reordered ("VLADIMIR VLADIMIROVICH PUTIN") — OFAC lists individuals
 *    LAST, First; queries arrive First LAST
 *  - parenthetical spans kept as their own variants (some entries carry a
 *    compound or transliteration form in parentheses) */
function variantsFor(raw: string): SdnName["variants"] {
  const out: SdnName["variants"] = [];
  const push = (value: string) => {
    const tokens = tokensOf(value);
    if (tokens.length && !out.some((v) => v.joined === tokens.join(" "))) {
      out.push({ tokens, joined: tokens.join(" ") });
    }
  };
  push(raw);
  const comma = raw.indexOf(",");
  if (comma > 0 && comma < raw.length - 1) push(`${raw.slice(comma + 1)} ${raw.slice(0, comma)}`);
  for (const m of raw.matchAll(/\(([^)]{3,})\)/g)) push(m[1]);
  return out;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = new Array<number>(b.length + 1);
  let cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    const swap = prev; prev = cur; cur = swap;
  }
  return prev[b.length];
}

/** Tokens shorter than this must match exactly; longer ones tolerate typos. */
const TOKEN_FUZZY_MIN_LEN = 4;
const TOKEN_FUZZY_THRESHOLD = 0.8;
/** Mean of query→entry and entry→query token coverage needed for a hit. */
const COVER_THRESHOLD = 0.75;
/** A query fully covered by a longer listed name (or the reverse) — the
 *  standard "all name parts appear" screening rule. Scores stay below 1 so
 *  these stay possible_match (review items), never silent exact hits. */
const SUBSET_SCORE_QUERY = 0.9;
const SUBSET_SCORE_SINGLE = 0.8;

function tokenMatches(qt: string, et: string): boolean {
  if (qt === et) return true;
  if (qt.length < TOKEN_FUZZY_MIN_LEN || et.length < TOKEN_FUZZY_MIN_LEN) return false;
  if (Math.abs(qt.length - et.length) > 3) return false;
  return 1 - levenshtein(qt, et) / Math.max(qt.length, et.length) >= TOKEN_FUZZY_THRESHOLD;
}

/** Best similarity between the query tokens and one entry variant, or null. */
function scoreVariant(qTokens: string[], qJoined: string, v: { tokens: string[]; joined: string }): number | null {
  if (qJoined === v.joined) return 1;
  const qSet = new Set(qTokens);
  const vSet = new Set(v.tokens);
  const qCovered = qTokens.every((t) => vSet.has(t) || v.tokens.some((e) => tokenMatches(t, e)));
  if (qCovered) return qTokens.length >= 2 ? SUBSET_SCORE_QUERY : SUBSET_SCORE_SINGLE;
  const vCovered = v.tokens.every((t) => qSet.has(t) || qTokens.some((q) => tokenMatches(q, t)));
  if (vCovered) return v.tokens.length >= 2 ? SUBSET_SCORE_QUERY : SUBSET_SCORE_SINGLE;
  let qHit = 0;
  for (const t of qTokens) {
    if (vSet.has(t) || v.tokens.some((e) => tokenMatches(t, e))) qHit += t.length;
  }
  let vHit = 0;
  for (const t of v.tokens) {
    if (qSet.has(t) || qTokens.some((q) => tokenMatches(q, t))) vHit += t.length;
  }
  const cov = (qHit / Math.max(qJoined.length, 1) + vHit / Math.max(v.joined.length, 1)) / 2;
  if (cov >= COVER_THRESHOLD) return Math.round(cov * 1000) / 1000;
  return null;
}

async function sdnSnapshotRead(): Promise<SdnSnapshot> {
  if (sdnSnapshot && Date.now() - sdnSnapshot.checkedAt < SNAPSHOT_TTL_MS) return sdnSnapshot;
  const text = await getText("https://www.treasury.gov/ofac/downloads/sdn.csv", 25_000);
  const lines = text.split("\n");
  const addresses = new Set<string>();
  const names: SdnName[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    for (const m of line.matchAll(ADDR_IN_TEXT_RE)) {
      addresses.add(m[0].toLowerCase());
    }
    const fields = splitCsvLine(line);
    // SDN.CSV layout: ent_id, SDN_name, SDN_type, SDN_program, …, remarks.
    // The entry name is the SECOND column; column 1 is the record id.
    const entryName = (fields[1] ?? "").trim();
    if (entryName && entryName !== "-0-" && entryName.toLowerCase() !== "sdn_name") {
      names.push({ raw: entryName, kind: "primary", program: (fields[3] ?? "").trim() || "OFAC SDN", variants: variantsFor(entryName) });
    }
  }
  // Aliases are additive: a failed ALT.CSV read still leaves the primary
  // names and every address intact.
  try {
    const alt = await getText("https://www.treasury.gov/ofac/downloads/alt.csv", 25_000);
    for (const line of alt.split("\n")) {
      if (!line.trim()) continue;
      const fields = splitCsvLine(line);
      // ALT.CSV layout: ent_id, alt_id, alt_type, alt_name, … — the alias
      // itself is the FOURTH column (fields[1] is just the alias id).
      const alias = (fields[3] ?? "").trim();
      if (alias && alias !== "-0-" && alias.toLowerCase() !== "alt_name") {
        names.push({ raw: alias, kind: "alias", program: (fields[4] ?? "").trim() || "OFAC alias", variants: variantsFor(alias) });
      }
    }
  } catch {
    // alias enrichment unavailable this cycle
  }
  sdnSnapshot = { addresses, names, entryCount: lines.length, checkedAt: Date.now() };
  return sdnSnapshot;
}

/** Best OFAC list matches for a name: exact normalized hit first, then
 *  subset/fuzzy candidates via token coverage. */
function screenName(query: string, snap: SdnSnapshot): { matches: SdnMatch[]; bestScore: number } {
  const qTokens = tokensOf(query);
  const qJoined = qTokens.join(" ");
  if (!qJoined) return { matches: [], bestScore: 0 };
  const matches: SdnMatch[] = [];
  let bestScore = 0;
  for (const entry of snap.names) {
    let best: { similarity: number; joined: string } | null = null;
    for (const v of entry.variants) {
      const s = scoreVariant(qTokens, qJoined, v);
      if (s !== null && (best === null || s > best.similarity)) best = { similarity: s, joined: v.joined };
    }
    if (best === null) continue;
    matches.push({
      name: entry.raw,
      kind: entry.kind,
      program: entry.program,
      similarity: best.similarity,
    });
    bestScore = Math.max(bestScore, best.similarity);
    if (matches.length >= 10) break;
  }
  matches.sort((a, b) => b.similarity - a.similarity);
  return { matches: matches.slice(0, 10), bestScore: Math.round(bestScore * 1000) / 1000 };
}

const REVIEW_NOTE =
  "A match is a list-entry candidate, not proof that the requested person or wallet is the listed individual — identity review is required, and a clear result covers only the list stated, at the stated time.";

/**
 * Extracts the name to screen from a prose question — a quoted span first,
 * then "is X sanctioned/listed/on the list", then "name X against/on", then
 * "screen/check X against". When none matches AND the query is short enough
 * to plausibly be a name, the query itself is screened (bare-name probes like
 * ?query=Vladimir%20Putin are the expected caller form); long or interrogative
 * prose without a recognized cue is NOT screened as if it were a name: null
 * comes back and the route refuses instead of screening its own sentence.
 */
function nameFromQuestion(q: string | null): string | null {
  const text = (q ?? "").trim();
  if (!text) return null;
  const quoted = text.match(/["'\u201c\u201d\u2018\u2019]([^"'\u201c\u201d\u2018\u2019]{2,120})["'\u201c\u201d\u2018\u2019]/);
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  const isListed = text.match(/\bis\s+(?:the\s+)?([^?!.,;]{2,120}?)\s+(?:still\s+)?(?:sanctioned|listed|designated|on\s+(?:the\s+)?(?:ofac\s+|sanctions?\s+)?list)/i);
  if (isListed?.[1]?.trim()) return isListed[1].trim().replace(/[\s,.]+$/, "");
  const afterName = text.match(/\bname\s+(?:is\s+)?([^?!.,;]{2,120}?)(?:\s+(?:against|on|for|in)\b|[?!.]|$)/i);
  if (afterName?.[1]?.trim()) return afterName[1].trim().replace(/[\s,.]+$/, "");
  const afterVerb = text.match(/\b(?:screen|check|vet)\s+(?:the\s+)?(?:name\s+)?([^?!.,;]{2,120}?)(?:\s+(?:against|on|for)\b|[?!.]|$)/i);
  if (afterVerb?.[1]?.trim()) return afterVerb[1].trim().replace(/[\s,.]+$/, "");
  // Bare-name fallback: a short query with no interrogative or screening verbs
  // is treated as the name itself ("Vladimir Putin", "Wagner Group").
  const looksLikeBareName =
    text.length <= 60 &&
    text.split(/\s+/).length <= 4 &&
    !/\b(?:is|are|was|were|do|does|did|can|could|should|would|will|what|who|where|when|why|how|screen|check|vet|list|sanctioned|designated|match|of)\b/i.test(text);
  return looksLikeBareName ? text : null;
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["address", "wallet"]);
  const statedName = param(url, ["name"]);
  const source = `${stated || ""} ${statedName || ""} ${query || ""}`.trim().slice(0, 300);
  const found = source.match(ADDR_IN_TEXT_RE);
  const address = found?.[0] ?? null;
  const nameQuery = address ? null : (statedName || nameFromQuestion(query) || "").trim().slice(0, 256) || null;

  if (!address && !nameQuery) {
    return NextResponse.json(
      answer({ verdict: "address_not_identified", confidence: 0.01, reason: "No wallet address or name to screen in the request — nothing is checked or guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }
  if (address && !ADDRESS_RE.test(address)) {
    return NextResponse.json(
      answer({ verdict: "invalid_address", address, confidence: 0.9, reason: `"${address}" is not a well-formed EVM address.` }),
      { headers: jsonHeaders(300, 3600) },
    );
  }

  try {
    const snap = await sdnSnapshotRead();

    // --- Address path: verbatim membership in the SDN digital-currency set. ---
    if (address) {
      const listed = snap.addresses.has(address.toLowerCase());
      const asOf = new Date(snap.checkedAt).toISOString();
      return NextResponse.json(
        answer({
          available: true,
          verdict: listed ? "sanctions_match" : "clear",
          address,
          name: statedName || null,
          matched: listed,
          matches: listed
            ? [{ name: address, kind: "digital-currency-address", program: "OFAC SDN (remarks)", similarity: 1 }]
            : [],
          lists: listed ? ["OFAC SDN"] : [],
          match_score: listed ? 1 : 0,
          ofac_listed: listed,
          list_checked_at: asOf,
          list_entries_scanned: snap.entryCount,
          note: REVIEW_NOTE,
          confidence: 0.97,
          reason:
            listed
              ? `The address appears verbatim in OFAC's SDN list (snapshot read ${asOf}).`
              : `The address does not appear in OFAC's SDN list (${snap.addresses.size} digital-currency addresses extracted from ${snap.entryCount} entries, snapshot read ${asOf}).`,
          as_of: asOf,
          summary: listed
            ? "SANCTIONED: this address matches an entry on OFAC's SDN list."
            : "Not on the OFAC SDN list as of the stated snapshot time.",
          answer: listed
            ? "SANCTIONED: this address matches an entry on OFAC's SDN list."
            : "Not on the OFAC SDN list as of the stated snapshot time.",
        }),
        { headers: jsonHeaders(300, 3600) },
      );
    }

    // --- Name path: normalized screening of primary entries and aliases. ---
    const { matches, bestScore } = screenName(nameQuery as string, snap);
    const asOf = new Date(snap.checkedAt).toISOString();
    const exact = matches.some((m) => m.similarity === 1);
    const listed = matches.length > 0;
    const verdict: SanctionsAnswer["verdict"] = exact ? "sanctions_match" : listed ? "possible_match" : "clear";
    const confidence = exact ? 0.95 : listed ? 0.75 : 0.85;
    const topText = matches.length
      ? matches
          .slice(0, 3)
          .map((m) => `"${m.name}" (${m.kind}, similarity ${m.similarity}${m.program ? `, ${m.program}` : ""})`)
          .join("; ")
      : "";
    const summary = exact
      ? `OFAC SDN contains an exact normalized name match for "${nameQuery}": ${topText}. Identity review required.`
      : listed
        ? `Possible OFAC SDN match for "${nameQuery}": ${topText}. Fuzzy candidate only — identity review required.`
        : `No exact or near match for "${nameQuery}" on the OFAC SDN list (primary entries and aliases, snapshot read ${asOf}).`;
    return NextResponse.json(
      answer({
        available: true,
        verdict,
        name: nameQuery,
        matched: listed,
        matches,
        lists: listed ? ["OFAC SDN"] : [],
        match_score: bestScore,
        ofac_listed: null,
        list_checked_at: asOf,
        list_entries_scanned: snap.entryCount,
        note: REVIEW_NOTE,
        confidence,
        reason: summary,
        as_of: asOf,
        summary,
        answer: summary,
      }),
      { headers: jsonHeaders(300, 3600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        address,
        name: nameQuery,
        matched: null,
        confidence: 0,
        reason: `OFAC list read failed (${err instanceof Error ? err.message : String(err)}); no verdict is guessed — absence of a read is never a clearance.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
const route = minerRoute({ slug: "nightshift-wallet", minerId: 0, intents: ["SANCTIONS_SCREENING_MATCH_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);