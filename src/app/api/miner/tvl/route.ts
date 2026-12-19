import { NextRequest, NextResponse } from "next/server";
import { cached, getText, jsonHeaders, param, roundNum } from "@/lib/minerx";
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
}

interface TvlAnswer {
  available: boolean;
  verdict: "ok" | "protocol_not_identified" | "not_in_catalog" | "upstream_error";
  protocol: string | null;
  slug: string | null;
  tvl_usd: number | null;
  tvl: number | null;
  total_value_locked_usd: number | null;
  total_tvl_usd: number | null;
  category: string | null;
  chains: string[];
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<TvlAnswer> & Pick<TvlAnswer, "verdict" | "confidence" | "reason">): TvlAnswer {
  const out: TvlAnswer = {
    available: false,
    protocol: null,
    slug: null,
    tvl_usd: null,
    tvl: null,
    total_value_locked_usd: null,
    total_tvl_usd: null,
    category: null,
    chains: [],
    source: "DefiLlama (api.llama.fi/tvl + lite catalog, keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

function extractProtocol(text: string): string | null {
  const m = /\b(?:tvl|total value locked)\s*(?:of|for|in)\s+([a-z0-9 .&'-]+?)(?:\?|$|\b(right now|today|now)\b)/i.exec(text);
  if (m) return m[1].trim();
  const m2 = /\b(?:of|for)\s+([A-Z][A-Za-z0-9 .&'-]{1,30})(?:\?|$)/.exec(text);
  if (m2 && !/\b(what|tvl|value|locked)\b/i.test(m2[1])) return m2[1].trim();
  return null;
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

function resolveProtocol(name: string, list: LiteProtocol[]): LiteProtocol | null {
  const lower = name.toLowerCase().trim();
  const bySlug = (s?: string) => s?.toLowerCase();
  return (
    list.find((p) => p.name?.toLowerCase() === lower) ??
    list.find((p) => bySlug(p.slug) === lower || bySlug(p.slug) === slugify(lower)) ??
    list.find((p) => p.symbol?.toLowerCase() === lower) ??
    list.find((p) => p.name?.toLowerCase().includes(lower) && lower.length >= 4) ??
    null
  );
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
      list.find((p) => p.symbol?.toLowerCase() === lower) ??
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
  const name = stated || extractProtocol(query);

  if (!name) {
    return NextResponse.json(
      answer({ verdict: "protocol_not_identified", confidence: 0.01, reason: "No protocol name in the question — no TVL is guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  let proto: LiteProtocol | null = null;
  try {
    proto = resolveProtocol(name, await catalog());
  } catch (err) {
    return NextResponse.json(
      answer({ verdict: "upstream_error", protocol: name, confidence: 0, reason: `DefiLlama catalog read failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed.` }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!proto || !proto.name) {
    // Not in the lite list: try the full catalog, then the direct slug probe,
    // before declaring the protocol unknown.
    proto = await resolveFallbacks(name);
  }
  if (!proto || !proto.name) {
    return NextResponse.json(
      answer({ verdict: "not_in_catalog", protocol: name, confidence: 0.6, reason: `"${name}" is not in the DefiLlama protocol catalog.` }),
      { headers: jsonHeaders(600, 3600) },
    );
  }

  // Fresh number first (/tvl/<slug>); the lite-catalog snapshot is the fallback.
  const slug = slugify(proto.name);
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
export const GET = minerRoute({ slug: "nightshift-tvl", minerId: 6249, intents: ["TVL_LOOKUP_GENERAL"] }, handle);
