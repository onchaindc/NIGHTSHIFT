import { NextRequest, NextResponse } from "next/server";
import { getText, jsonHeaders, param } from "@/lib/minerx";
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

interface SdnEntry {
  name: string;
  program: string;
}

interface SdnSnapshot {
  /** Lower-cased hex addresses extracted from SDN entries (remarks carry the
   *  digital-currency identifiers for sanctioned persons and entities). */
  addresses: Set<string>;
  /** Primary entry names plus known aliases, ready for normalized screening. */
  names: SdnEntry[];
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

function normalizeName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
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

const NAME_MATCH_THRESHOLD = 0.92;

async function sdnSnapshotRead(): Promise<SdnSnapshot> {
  if (sdnSnapshot && Date.now() - sdnSnapshot.checkedAt < SNAPSHOT_TTL_MS) return sdnSnapshot;
  const text = await getText("https://www.treasury.gov/ofac/downloads/sdn.csv", 25_000);
  const lines = text.split("\n");
  const addresses = new Set<string>();
  const names: SdnEntry[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    for (const m of line.matchAll(ADDR_IN_TEXT_RE)) {
      addresses.add(m[0].toLowerCase());
    }
    const fields = splitCsvLine(line);
    // SDN.CSV layout: ent_id, SDN_name, SDN_type, SDN_program, …, remarks.
    // The entry name is the SECOND column; column 1 is the record id.
    const entryName = (fields[1] ?? "").trim();
    if (entryName && entryName !== "-0-") {
      names.push({ name: entryName, program: (fields[3] ?? "").trim() || "OFAC SDN" });
    }
  }
  // Aliases are additive: a failed ALT.CSV read still leaves the primary
  // names and every address intact.
  try {
    const alt = await getText("https://www.treasury.gov/ofac/downloads/alt.csv", 25_000);
    for (const line of alt.split("\n")) {
      if (!line.trim()) continue;
      const fields = splitCsvLine(line);
      const alias = (fields[1] ?? "").trim();
      if (alias && alias.toLowerCase() !== "alternate name") {
        names.push({ name: alias, program: (fields[3] ?? "").trim() || "OFAC alias" });
      }
    }
  } catch {
    // alias enrichment unavailable this cycle
  }
  sdnSnapshot = { addresses, names, entryCount: lines.length, checkedAt: Date.now() };
  return sdnSnapshot;
}

/** Best OFAC list matches for a normalized name: exact hit first, then bounded
 *  fuzzy candidates at or above NAME_MATCH_THRESHOLD. */
function screenName(query: string, snap: SdnSnapshot): { matches: SdnMatch[]; bestScore: number } {
  const wanted = normalizeName(query);
  if (!wanted) return { matches: [], bestScore: 0 };
  const matches: SdnMatch[] = [];
  let bestScore = 0;
  for (const entry of snap.names) {
    const candidate = normalizeName(entry.name);
    if (!candidate) continue;
    if (Math.abs(candidate.length - wanted.length) > 8) continue;
    if (candidate === wanted) {
      matches.push({ name: entry.name, kind: "primary", program: entry.program, similarity: 1 });
      bestScore = Math.max(bestScore, 1);
      continue;
    }
    const dist = levenshtein(wanted, candidate);
    const ratio = 1 - dist / Math.max(wanted.length, candidate.length);
    if (ratio >= NAME_MATCH_THRESHOLD) {
      matches.push({ name: entry.name, kind: "alias", program: entry.program, similarity: Math.round(ratio * 1000) / 1000 });
      bestScore = Math.max(bestScore, ratio);
    }
    if (matches.length >= 10) break;
  }
  matches.sort((a, b) => b.similarity - a.similarity);
  return { matches: matches.slice(0, 10), bestScore: Math.round(bestScore * 1000) / 1000 };
}

const REVIEW_NOTE =
  "A match is a list-entry candidate, not proof that the requested person or wallet is the listed individual — identity review is required, and a clear result covers only the list stated, at the stated time.";

/**
 * Extracts the name to screen from a prose question — a quoted span first,
 * then "name X against/on", then "screen/check X against". When none
 * matches, the question is NOT screened as if it were a name: null comes
 * back and the route refuses instead of screening its own sentence.
 */
function nameFromQuestion(q: string | null): string | null {
  const text = (q ?? "").trim();
  if (!text) return null;
  const quoted = text.match(/["'\u201c\u201d\u2018\u2019]([^"'\u201c\u201d\u2018\u2019]{2,120})["'\u201c\u201d\u2018\u2019]/);
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  const afterName = text.match(/\bname\s+(?:is\s+)?([^?!.,;]{2,120}?)(?:\s+(?:against|on|for|in)\b|[?!.]|$)/i);
  if (afterName?.[1]?.trim()) return afterName[1].trim().replace(/[\s,.]+$/, "");
  const afterVerb = text.match(/\b(?:screen|check|vet)\s+(?:the\s+)?(?:name\s+)?([^?!.,;]{2,120}?)(?:\s+(?:against|on|for)\b|[?!.]|$)/i);
  if (afterVerb?.[1]?.trim()) return afterVerb[1].trim().replace(/[\s,.]+$/, "");
  return null;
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
export const GET = minerRoute({ slug: "nightshift-wallet", minerId: 0, intents: ["SANCTIONS_SCREENING_MATCH_GENERAL"] }, handle);
