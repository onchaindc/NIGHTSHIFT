import { NextRequest, NextResponse } from "next/server";
import { cached, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — CRYPTO_YIELD_RATE_GENERAL.
 *
 * Answers "what is the current APY of <protocol>/<pool>?" with a receipted
 * keyless read of DefiLlama's public yields API — the full pool table is
 * fetched once and cached 10 minutes, then filtered by protocol, symbol and
 * chain (case-insensitive, top TVL first). The APY carries its own
 * decomposition (apyBase vs apyReward) so a reward-inflated headline APY is
 * never presented as base yield, and the TVL rides along so the caller can
 * see how deep the quoted pool actually is.
 *
 * Honest negatives: a protocol/pool with no matching pool is
 * protocol_not_found; a failed read is upstream_error with every scored
 * field null. Every answer carries verified, label, confidence, reason and
 * the source.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const LLAMA_POOLS = "https://yields.llama.fi/pools";
const SOURCE = "DefiLlama yields API (yields.llama.fi, keyless)";

interface LlamaPool {
  project?: string;
  symbol?: string;
  chain?: string;
  apy?: number | null;
  apyBase?: number | null;
  apyReward?: number | null;
  tvlUsd?: number | null;
  pool?: string;
  stablecoin?: boolean;
  ilRisk?: string;
  exposure?: string;
}

export interface YieldAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "quoted" | "protocol_not_found" | "upstream_error";
  protocol: string | null;
  // CRYPTO_YIELD_RATE_GENERAL's published contract: the request builder sends
  // project + symbol + chain, and the evaluator grades `supply_apy` in basis
  // points (1% = 100 bps).
  project: string | null;
  symbol: string | null;
  chain: string | null;
  supply_apy: number | null;
  pools: {
    project: string | null;
    symbol: string | null;
    chain: string | null;
    apy: number | null;
    apy_base: number | null;
    apy_reward: number | null;
    tvl_usd: number | null;
    stablecoin: boolean | null;
  }[];
  best_apy: number | null;
  best_pool: string | null;
  best_tvl_usd: number | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<YieldAnswer> & Pick<YieldAnswer, "verdict" | "confidence" | "reason">): YieldAnswer {
  const out: YieldAnswer = {
    available: false,
    verified: false,
    label: "",
    protocol: null,
    project: null,
    symbol: null,
    chain: null,
    supply_apy: null,
    pools: [],
    best_apy: null,
    best_pool: null,
    best_tvl_usd: null,
    source: SOURCE,
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
  out.label = out.verdict;
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

const KNOWN_PROTOCOLS = [
  "lido", "rocket-pool", "rocketpool", "aave", "compound", "curve", "uniswap",
  "pancakeswap", "convex", "yearn", "maker", "sky", "spark", "morpho", "fluid",
  "ether.fi", "etherfi", "jito", "marinade", "raydium", "venus", "pendle",
  "gmx", "curve-github", "frax", "stakedao", "balancer", "sushi", "bancor",
  "kamino", "tenderize", "stader", "ankr", "binance-staked-eth", "benqi",
  "orca", "solfarm", "tropykus", "aura", "gearbox", "silo", "wombex", "extra",
];

function pickTarget(protocolParam: string, chainParam: string, query: string): { protocol: string | null; chain: string | null } {
  const explicitProto = protocolParam.trim().toLowerCase();
  const explicitChain = chainParam.trim().toLowerCase();
  if (explicitProto || explicitChain) return { protocol: explicitProto || null, chain: explicitChain || null };
  const text = query.toLowerCase();
  for (const p of KNOWN_PROTOCOLS) {
    if (text.includes(p)) return { protocol: p, chain: null };
  }
  const chainWords = ["ethereum", "base", "arbitrum", "polygon", "solana", "optimism", "avalanche", "bsc", "bnb"];
  for (const c of chainWords) {
    if (text.includes(c)) return { protocol: null, chain: c };
  }
  return { protocol: null, chain: null };
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  // The intent's request builder sends project, symbol and chain. The symbol
  // (pool asset, e.g. USDC) picks among the protocol's pools.
  const statedSymbol = (param(url, ["symbol", "asset", "token"]) || "").trim();
  const { protocol, chain } = pickTarget(param(url, ["protocol", "project", "pool"]), param(url, ["chain", "network"]), query);

  if (!protocol && !chain) {
    return NextResponse.json(
      answer({
        verdict: "protocol_not_found",
        confidence: 0.05,
        reason: "No protocol, pool or chain named in the question — a yield is not guessed without a target.",
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  let pools: LlamaPool[] | null = null;
  try {
    const body = await cached("llama-yields-pools", 10 * 60_000, async () => {
      const res = await fetch(LLAMA_POOLS, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`DefiLlama yields HTTP ${res.status}`);
      const json = (await res.json()) as { data?: LlamaPool[] };
      return json.data ?? null;
    });
    pools = body;
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        protocol,
        confidence: 0.1,
        reason: `DefiLlama yields read failed (${err instanceof Error ? err.message : String(err)}); no APY is guessed.`,
      }),
      { headers: jsonHeaders(30, 300) },
    );
  }

  if (!pools || pools.length === 0) {
    return NextResponse.json(
      answer({ verdict: "upstream_error", protocol, confidence: 0.1, reason: "DefiLlama yields returned no pool rows; no APY is guessed." }),
      { headers: jsonHeaders(30, 300) },
    );
  }

  const wantedSymbol = statedSymbol.toLowerCase();
  const matches = pools
    .filter((p) => {
      const proj = (p.project ?? "").toLowerCase();
      const sym = (p.symbol ?? "").toLowerCase();
      const chn = (p.chain ?? "").toLowerCase();
      const protoHit = protocol ? proj.includes(protocol) || sym.includes(protocol.replace("-", "")) || sym.includes(protocol) : true;
      const chainHit = chain ? chn === chain || chn.includes(chain) : true;
      const symbolHit = wantedSymbol ? sym.split(/[-/\s]+/).includes(wantedSymbol) || sym === wantedSymbol : true;
      return protoHit && chainHit && symbolHit && typeof p.apy === "number";
    })
    .sort((a, b) => (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0))
    .slice(0, 3);

  if (matches.length === 0) {
    return NextResponse.json(
      answer({
        verdict: "protocol_not_found",
        protocol,
        confidence: 0.7,
        reason: `No DefiLlama pool matches ${[protocol, chain].filter(Boolean).join(" + ")} — the protocol may not be tracked or the name resolves differently there.`,
      }),
      { headers: jsonHeaders(300, 1800) },
    );
  }

  const shaped = matches.map((p) => ({
    project: p.project ?? null,
    symbol: p.symbol ?? null,
    chain: p.chain ?? null,
    apy: typeof p.apy === "number" ? Math.round(p.apy * 100) / 100 : null,
    apy_base: typeof p.apyBase === "number" ? Math.round(p.apyBase * 100) / 100 : null,
    apy_reward: typeof p.apyReward === "number" ? Math.round(p.apyReward * 100) / 100 : null,
    tvl_usd: typeof p.tvlUsd === "number" ? Math.round(p.tvlUsd) : null,
    stablecoin: p.stablecoin ?? null,
  }));
  const best = shaped[0];
  const tvlBn = best.tvl_usd !== null && best.tvl_usd > 1_000_000_000 ? `${(best.tvl_usd / 1_000_000_000).toFixed(1)}B` : best.tvl_usd !== null ? `${Math.round(best.tvl_usd / 1_000_000)}M` : "?";

  return NextResponse.json(
    answer({
      available: true,
      verified: true,
      verdict: "quoted",
      protocol: best.project,
      project: best.project,
      symbol: best.symbol,
      chain: best.chain,
      // The intent's scored field, in basis points (1% = 100 bps).
      supply_apy: best.apy !== null ? Math.round(best.apy * 100 * 1_000_000) / 1_000_000 : null,
      pools: shaped,
      best_apy: best.apy,
      best_pool: `${best.project ?? "?"} ${best.symbol ?? ""} (${best.chain ?? "?"})`,
      best_tvl_usd: best.tvl_usd,
      confidence: best.tvl_usd !== null && best.tvl_usd > 100_000_000 ? 0.93 : 0.85,
      reason: `DefiLlama yields table (cached 10 min) matched ${matches.length} pool(s) for ${[protocol, chain].filter(Boolean).join(" + ")}, top by TVL.`,
      answer: `${best.project ?? "?"} ${best.symbol ?? ""} on ${best.chain ?? "?"}: APY ${best.apy}% (base ${best.apy_base ?? "n/a"}%${best.apy_reward ? ` + rewards ${best.apy_reward}%` : ""}), TVL US$${tvlBn}. APY carries its own base/reward split — reward-inflated headline APY is not presented as base yield. Source: ${SOURCE}.`,
    }),
    { headers: jsonHeaders(600, 3600) },
  );
}

const route = minerRoute({ slug: "nightshift-yield", minerId: 0, intents: ["CRYPTO_YIELD_RATE_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);