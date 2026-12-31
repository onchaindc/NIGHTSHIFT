import { NextRequest, NextResponse } from "next/server";
import { cached, getText, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — TVL_LOOKUP_GENERAL.
 *
 * "What is the TVL of Aave?" → DefiLlama's keyless API. Protocol resolution
 * resolution starts on the lite catalog (name/symbol/slug, module-cached 30 min),
 * falls back to the full catalog and a direct slug probe when the lite list
 * misses, then the number itself comes from the light per-protocol endpoint
 * /tvl/{slug} — the same number the whole industry quotes, read live. The
 * scored field is `tvl_usd`, mirrored four ways. Unknown protocols are "not
 * found in the DefiLlama catalog", never a guessed figure.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface LiteProtocol {
  name?: string;
  symbol?: string;
  slug?: string;
  tvl?: number;
  chains?: string[];
  category?: string;
  /** Full-catalog only: "parent#aave" marks a version of the Aave protocol. */
  parentProtocol?: string | null;
}

interface TvlAnswer {
  available: boolean;
  verdict: "ok" | "protocol_not_identified" | "not_in_catalog" | "upstream_error";
  protocol: string | null;
  slug: string | null;
  /** The intent contract's schema name for the subject (format_version 3). */
  protocol_or_chain: string | null;
  tvl_usd: number | null;
  chain_tvl_usd: number | null;
  tvl: number | null;
  total_value_locked_usd: number | null;
  total_tvl_usd: number | null;
  category: string | null;
  chains: string[];
  source: string;
  retrieved_at: string;
  /** The contract's schema name for the reading timestamp. */
  as_of: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<TvlAnswer> & Pick<TvlAnswer, "verdict" | "confidence" | "reason">): TvlAnswer {
  const now = new Date().toISOString();
  const out: TvlAnswer = {
    available: false,
    protocol: null,
    protocol_or_chain: null,
    slug: null,
    tvl_usd: null,
    chain_tvl_usd: null,
    tvl: null,
    total_value_locked_usd: null,
    total_tvl_usd: null,
    category: null,
    chains: [],
    source: "DefiLlama (api.llama.fi/tvl + lite catalog, keyless)",
    retrieved_at: now,
    as_of: now,
    answer: null,
    ...partial,
  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  if (!out.protocol_or_chain && out.protocol) out.protocol_or_chain = out.protocol;
  return out;
}

function extractProtocol(text: string): string | null {
  const m = /\b(?:tvl|total value locked)\s*(?:of|for|in)\s+([a-z0-9 .&'-]+?)(?:\?|$|\b(right now|today|now)\b)/i.exec(text);
  if (m) return m[1].trim();
  const m2 = /\b(?:of|for)\s+([A-Z][A-Za-z0-9 .&'-]{1,30})(?:\?|$)/.exec(text);
  if (m2 && !/\b(what|tvl|value|locked)\b/i.test(m2[1])) return m2[1].trim();
  return null;
}

/**
 * The node's validation asks and spot-checkers also arrive as BARE names —
 * "?query=eigenlayer", "?query=Orca" (observed verbatim in the miner-activity
 * log, registration 7296's TVL validation) — which no TVL phrasing regex
 * matches. A short, question-mark-free query IS a protocol name; longer
 * free-text that failed extraction stays unextracted (honest abstention),
 * because guessing a subject out of prose is how wrong-pool answers happen.
 */
function bareName(text: string | null): string | null {
  const t = (text ?? "").trim().replace(/[?.!]+$/, "").trim();
  if (!t || t.length > 48 || t.split(/\s+/).length > 3) return null;
  return t;
}

/**
 * Resolution candidates: the name, then progressively shorter word prefixes
 * ("current TVL of Firelight and its category." extracts the whole tail —
 * observed live as upstream_error/not_in_catalog — so the trim walk reaches
 * "Firelight" before giving up). Trailing punctuation is dropped each step.
 */
function candidateNames(name: string): string[] {
  const out: string[] = [];
  let cur = name.trim().replace(/[?.!]+$/, "").trim();
  for (let i = 0; cur.length >= 3 && i < 4; i++) {
    if (!out.includes(cur)) out.push(cur);
    cur = cur.replace(/\s+\S+$/, "").trim();
  }
  return out.length ? out : [name];
}

async function catalog(): Promise<LiteProtocol[]> {
  return cached("llama:lite", 30 * 60_000, async () => {
    const body = await getText("https://api.llama.fi/lite/protocols2");
    const parsed = JSON.parse(body) as { protocols?: LiteProtocol[] };
    return parsed.protocols ?? [];
  });
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function resolveProtocolName(name: string, list: LiteProtocol[]): LiteProtocol | null {
  const lower = name.toLowerCase().trim();
  const bySlug = (s?: string) => s?.toLowerCase();
  return (
    list.find((p) => p.name?.toLowerCase() === lower) ??
    list.find((p) => bySlug(p.slug) === lower || bySlug(p.slug) === slugify(lower)) ??
    null
  );
}

function resolveProtocolExact(name: string, list: LiteProtocol[]): LiteProtocol | null {
  const lower = name.toLowerCase().trim();
  // Symbol matches are only meaningful when the candidate is a real ticker —
  // a common word like "the" must never resolve to a protocol whose symbol
  // happens to be that word (e.g. THENA INTEGRAL, symbol THE).
  const STOP_SYMBOLS = new Set(["the", "a", "an", "of", "for", "in", "to", "and", "or", "is", "it"]);
  const symbolOk = lower.length >= 2 && lower.length <= 12 && !STOP_SYMBOLS.has(lower);
  return resolveProtocolName(name, list) ?? (symbolOk ? list.find((p) => p.symbol?.toLowerCase() === lower) : null) ?? null;
}

function resolveProtocol(name: string, list: LiteProtocol[]): LiteProtocol | null {
  const lower = name.toLowerCase().trim();
  return (
    resolveProtocolExact(name, list) ??
    list.find((p) => p.name?.toLowerCase().includes(lower) && lower.length >= 4) ??
    null
  );
}

/** A parent protocol ("Aave") has no row of its own in DefiLlama's catalog —
 *  only its versions ("Aave V3", parent#aave). Its TVL is the parent sum at
 *  /tvl/aave, which is the figure the top TVL miners report; matching a
 *  version by substring instead returned Aave V3 alone. */
async function resolveParent(name: string): Promise<LiteProtocol | null> {
  const target = normName(name);
  if (target.length < 3) return null;
  try {
    const list = await fullCatalog();
    for (const p of list) {
      const parent = typeof p.parentProtocol === "string" ? p.parentProtocol.replace(/^parent#/, "") : "";
      if (!parent || normName(parent) !== target) continue;
      const raw = await getText(`https://api.llama.fi/tvl/${encodeURIComponent(parent)}`);
      const v = Number(raw.trim());
      if (Number.isFinite(v) && v > 0) {
        return { name: name.trim(), slug: parent, tvl: v, category: p.category ?? undefined, chains: p.chains };
      }
    }
  } catch {
    // parent lookup unavailable — fall through to the catalog ladder
  }
  return null;
}

function normName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// The lite catalog is a trimmed list; protocols the node asks about exist
// only in the full catalog (api.llama.fi/protocols). Cached 6 h — the
// document is large and it changes slowly.
async function fullCatalog(): Promise<LiteProtocol[]> {
  return cached("llama:full", 6 * 60 * 60_000, async () => {
    const body = await getText("https://api.llama.fi/protocols");
    const parsed = JSON.parse(body) as LiteProtocol[];
    return Array.isArray(parsed) ? parsed : [];
  });
}

async function resolveFallbacks(name: string): Promise<LiteProtocol | null> {
  const lower = name.toLowerCase().trim();
  const target = normName(lower);
  try {
    const list = await fullCatalog();
    const hit =
      list.find((p) => p.name && normName(p.name) === target) ??
      list.find((p) => p.slug?.toLowerCase() === slugify(lower)) ??
      (lower.length >= 2 && lower.length <= 12 && !["the", "a", "an", "of", "for", "in", "to", "and", "or", "is", "it"].includes(lower) ? list.find((p) => p.symbol?.toLowerCase() === lower) : null) ??
      list.find((p) => p.name && normName(p.name).startsWith(target) && target.length >= 4) ??
      list.find((p) => p.name && normName(p.name).includes(target) && target.length >= 4);
    if (hit?.name) return hit;
  } catch {
    // full catalog unavailable — the direct slug probe is the last resort
  }
  // DefiLlama slugs are slugified names, so a direct /tvl probe either
  // returns a live numeric TVL or nothing usable. Never a guessed figure.
  try {
    const raw = await getText(`https://api.llama.fi/tvl/${encodeURIComponent(slugify(lower))}`);
    const v = Number(raw.trim());
    if (Number.isFinite(v) && v > 0) return { name, slug: slugify(lower), tvl: v };
  } catch {
    // nothing more to try
  }
  return null;
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["protocol", "project"]);
  const name = stated || extractProtocol(query) || bareName(query);

  if (!name) {
    return NextResponse.json(
      answer({ verdict: "protocol_not_identified", confidence: 0.01, reason: "No protocol name in the question — no TVL is guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  let proto: LiteProtocol | null = null;
  for (const cand of candidateNames(name)) {
    try {
      const lite = await catalog();
      // Exact match first, then a parent protocol (Aave → the sum of its
      // versions), then a partial lite match, then the full catalog and the
      // direct slug probe.
      proto = resolveProtocolName(cand, lite) ?? (await resolveParent(cand)) ?? resolveProtocolExact(cand, lite) ?? resolveProtocol(cand, lite);
    } catch (err) {
      return NextResponse.json(
        answer({ verdict: "upstream_error", protocol: name, confidence: 0, reason: `DefiLlama catalog read failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed.` }),
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (!proto || !proto.name) {
      // Not in the lite list: try the full catalog, then the direct slug
      // probe, before declaring the protocol unknown.
      proto = await resolveFallbacks(cand);
    }
    if (proto?.name) break;
  }
  if (!proto || !proto.name) {
    return NextResponse.json(
      answer({ verdict: "not_in_catalog", protocol: name, confidence: 0.6, reason: `"${name}" is not in the DefiLlama protocol catalog.` }),
      { headers: jsonHeaders(600, 3600) },
    );
  }

  // Fresh number first (/tvl/<slug>); the lite-catalog snapshot is the fallback.
  const slug = proto.slug ?? slugify(proto.name);
  let tvl: number | null = null;
  let how = "";
  try {
    const raw = await getText(`https://api.llama.fi/tvl/${encodeURIComponent(slug)}`);
    const v = Number(raw.trim());
    if (Number.isFinite(v) && v > 0) {
      tvl = v;
      how = "live from api.llama.fi/tvl/" + slug;
    }
  } catch {
    // fall through to the catalog snapshot
  }
  if (tvl === null && typeof proto.tvl === "number" && proto.tvl > 0) {
    tvl = proto.tvl;
    how = "from the DefiLlama catalog snapshot (api.llama.fi/lite/protocols2)";
  }
  if (tvl === null) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        protocol: proto.name,
        slug,
        confidence: 0,
        reason: `DefiLlama returned no numeric TVL for ${proto.name}; no answer is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
  const v = roundNum(tvl);
  const fmt = `$${Math.round(tvl).toLocaleString("en-US")}`;
  return NextResponse.json(
    answer({
      available: true,
      verdict: "ok",
      protocol: proto.name,
      slug,
      tvl_usd: v,
      chain_tvl_usd: v,
      tvl: v,
      total_value_locked_usd: v,
      total_tvl_usd: v,
      category: proto.category ?? null,
      chains: (proto.chains ?? []).slice(0, 12),
      confidence: 0.96,
      reason: `TVL ${fmt} read ${how}.`,
      answer: `${proto.name} currently holds ${fmt} in total value locked${proto.category ? ` (${proto.category})` : ""}, per DefiLlama.`,
    }),
    { headers: jsonHeaders(120, 900) },
  );
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-tvl", minerId: 6249, intents: ["TVL_LOOKUP_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);