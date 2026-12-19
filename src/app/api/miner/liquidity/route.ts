import { NextRequest, NextResponse } from "next/server";
import { getAllow404, getJson, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — LIQUIDITY_DEPTH_VERIFY_GENERAL.
 * H2 missions: Exchange, Stablecoin, Institutional Markets, Asset Management,
 * Web3 Native & DeFi.
 *
 * "How much liquidity is in this pool?" — answered from the two public
 * DEX data aggregators, keyless: DexScreener's search (accepts a pool
 * address, a token address or a free-text pair name) first, GeckoTerminal's
 * pool endpoint second when a raw pool address and a known network are both
 * named. The scored field is `liquidity_usd`, mirrored three ways. A pool
 * that cannot be resolved is pool_not_identified / pool_not_found — never a
 * guessed figure.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface DexPair {
  chainId?: string;
  dexId?: string;
  pairAddress?: string;
  baseToken?: { symbol?: string; name?: string };
  quoteToken?: { symbol?: string };
  priceUsd?: string;
  liquidity?: { usd?: number };
  volume?: { h24?: number };
}

interface DexSearch {
  pairs?: DexPair[];
  pair?: DexPair;
}

interface GeckoPoolBody {
  data?: { attributes?: { name?: string; address?: string; reserve_in_usd?: string | number; volume_usd?: { h24?: number | string } } };
}

interface LiquidityAnswer {
  available: boolean;
  verdict: "ok" | "pool_not_identified" | "pool_not_found" | "upstream_error";
  liquidity_usd: number | null;
  reserve_usd: number | null;
  liquidity: number | null;
  pool_address: string | null;
  chain: string | null;
  dex: string | null;
  pair_label: string | null;
  price_usd: number | null;
  volume_24h_usd: number | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<LiquidityAnswer> & Pick<LiquidityAnswer, "verdict" | "confidence" | "reason">): LiquidityAnswer {
  const out: LiquidityAnswer = {
    available: false,
    liquidity_usd: null,
    reserve_usd: null,
    liquidity: null,
    pool_address: null,
    chain: null,
    dex: null,
    pair_label: null,
    price_usd: null,
    volume_24h_usd: null,
    source: "DexScreener public API (api.dexscreener.com, keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

const GECKO_NETWORKS: Record<string, string> = {
  ethereum: "eth",
  base: "base",
  solana: "solana",
  arbitrum: "arbitrum",
  polygon: "polygon_pos",
  optimism: "optimism",
  bsc: "bsc",
  avalanche: "avax",
  unichain: "unichain",
  sei: "sei",
  sui: "sui",
  aptos: "aptos",
  ton: "ton",
  tron: "tron",
};

/** Chain keywords in specificity order; returns the canonical key or null. */
const CHAIN_WORDS: [RegExp, string][] = [
  [/\bpolygon\s*pos\b|\bmat(ic|e)\b|\bpolygon\b/i, "polygon"],
  [/\boptimism\b|\bop\s*mainnet\b/i, "optimism"],
  [/\barbitrum\b|\barb(one)?\b/i, "arbitrum"],
  [/\bbnb\b|\bbsc\b|\bbinance\s*smart\s*chain\b/i, "bsc"],
  [/\bavalanche\b|\bavax\b/i, "avalanche"],
  [/\bunichain\b/i, "unichain"],
  [/\bsolana\b|\bsol\b/i, "solana"],
  [/\bbase\b/i, "base"],
  [/\bethereum\b|\beth\s*mainnet\b|\berc\s*-?\s*20\b/i, "ethereum"],
];

function detectChain(text: string): string | null {
  for (const [re, key] of CHAIN_WORDS) if (re.test(text)) return key;
  return null;
}

/** A pool or token address inside free text — EVM 0x… first, Solana base58 second. */
function extractPoolAddress(text: string): string | null {
  const evm = /\b0x[a-fA-F0-9]{40}\b/.exec(text);
  if (evm) return evm[0];
  const sol = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/.exec(text);
  return sol ? sol[0] : null;
}

// An explicit ticker pair in the question — "USDC/USDT", "USDC-USDT",
// "USDC vs USDT". Tickers are uppercase and a separator is required, so
// prose capitals ("What is...") never match. A question that names two
// tokens is about a pool holding BOTH tokens — nothing else answers it
// (the BSTONK/USDC-for-USDC/USDT failure this replaces).
function explicitPair(text: string): [string, string] | null {
  const m = /\b([A-Z][A-Z0-9]{1,9})\s*(?:\/|\-|–|—|\bvs\.?\b)\s*([A-Z][A-Z0-9]{1,9})\b/.exec(text);
  if (!m) return null;
  const a = m[1].toUpperCase();
  const b = m[2].toUpperCase();
  return a === b ? null : [a, b];
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const statedPool = param(url, ["pool", "pair", "address", "token"]);
  const statedChain = param(url, ["chain", "network"]).toLowerCase();

  const poolRef = statedPool || extractPoolAddress(query) || query.trim();
  const chainHint = (statedChain && detectChain(statedChain)) || detectChain(query);
  const pair = statedPool ? null : explicitPair(query);
  const searchFor = pair ? `${pair[0]}/${pair[1]}` : poolRef;

  if (!poolRef) {
    return NextResponse.json(
      answer({ verdict: "pool_not_identified", confidence: 0.01, reason: "No pool, pair or token in the request — no liquidity figure is guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    // Primary read: DexScreener's keyless search — it accepts pool addresses,
    // token addresses and free-text pair names, and returns live reserves.
    const search = await getJson<DexSearch>(
      `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(searchFor)}`,
      15_000,
    );
    const pairs = [...(search.pairs ?? []), ...(search.pair ? [search.pair] : [])].filter(
      (p) => typeof p.liquidity?.usd === "number" && (p.liquidity.usd ?? 0) > 0,
    );
    let pool: DexPair | null = null;
    let chainNote = "";
    if (pair) {
      // Pair-pinned: only a live pool holding BOTH named tokens answers;
      // the deepest matching pool wins. Never a pool missing one token.
      const hasTok = (p: DexPair, t: string) =>
        p.baseToken?.symbol?.toUpperCase() === t || p.quoteToken?.symbol?.toUpperCase() === t;
      const scoped = chainHint ? pairs.filter((p) => (p.chainId ?? "").toLowerCase() === chainHint) : pairs;
      pool = scoped.filter((p) => hasTok(p, pair[0]) && hasTok(p, pair[1])).sort((x, y) => (y.liquidity?.usd ?? 0) - (x.liquidity?.usd ?? 0))[0] ?? null;
      if (!pool) {
        return NextResponse.json(
          answer({
            verdict: "pool_not_identified",
            confidence: 0.05,
            reason: `No live ${pair[0]}/${pair[1]} pool${chainHint ? ` on ${chainHint}` : ""} found in DexScreener search — a pool without both named tokens is never the answer.`,
          }),
          { headers: jsonHeaders(60, 600) },
        );
      }
    } else {
      pool = chainHint ? pairs.find((p) => (p.chainId ?? "").toLowerCase() === chainHint) ?? null : null;
      if (!pool && pairs.length) {
        pool = pairs.reduce((a, b) => ((b.liquidity?.usd ?? 0) > (a.liquidity?.usd ?? 0) ? b : a));
        if (chainHint) chainNote = ` (no ${chainHint} pair matched; deepest pool across chains reported)`;
      }
    }
    if (pool) {
      const liq = roundNum(pool.liquidity!.usd!);
      const fmt = `$${Math.round(pool.liquidity!.usd!).toLocaleString("en-US")}`;
      const label = `${pool.baseToken?.symbol ?? "?"}/${pool.quoteToken?.symbol ?? "?"}`;
      const chainName = (pool.chainId ?? chainHint ?? "unknown chain").toLowerCase();
      return NextResponse.json(
        answer({
          available: true,
          verdict: "ok",
          liquidity_usd: liq,
          reserve_usd: liq,
          liquidity: liq,
          pool_address: pool.pairAddress ?? null,
          chain: chainName,
          dex: pool.dexId ?? null,
          pair_label: label,
          price_usd: Number(pool.priceUsd) || null,
          volume_24h_usd: typeof pool.volume?.h24 === "number" ? roundNum(pool.volume.h24) : null,
          confidence: 0.95,
          source: "DexScreener public API (api.dexscreener.com, keyless)",
          reason: `${label} pool on ${chainName} (dex ${pool.dexId ?? "unknown"}) holds ${fmt} of pool liquidity${chainNote}.`,
          answer: `${label} on ${chainName} currently holds ${fmt} in pool liquidity (DexScreener live read).`,
        }),
        { headers: jsonHeaders(30, 300) },
      );
    }

    // Fallback read: GeckoTerminal's pool endpoint, only when a raw pool
    // address and a known network are both available.
    const rawAddress = extractPoolAddress(statedPool || query);
    const net = chainHint ? GECKO_NETWORKS[chainHint] : null;
    if (rawAddress && net) {
      const g = await getAllow404<GeckoPoolBody>(
        `https://api.geckoterminal.com/api/v2/networks/${net}/pools/${rawAddress.toLowerCase()}`,
        15_000,
      );
      const attr = g.body?.data?.attributes;
      const reserve = Number(attr?.reserve_in_usd);
      if (Number.isFinite(reserve) && reserve > 0) {
        const liq = roundNum(reserve);
        const fmt = `$${Math.round(reserve).toLocaleString("en-US")}`;
        return NextResponse.json(
          answer({
            available: true,
            verdict: "ok",
            liquidity_usd: liq,
            reserve_usd: liq,
            liquidity: liq,
            pool_address: attr?.address ?? rawAddress,
            chain: chainHint,
            pair_label: attr?.name ?? null,
            volume_24h_usd: Number(attr?.volume_usd?.h24) || null,
            confidence: 0.93,
            source: "GeckoTerminal public API (api.geckoterminal.com, keyless)",
            reason: `Pool ${rawAddress} on ${chainHint} holds ${fmt} in reserves per GeckoTerminal.`,
            answer: `The pool at ${rawAddress} on ${chainHint} currently holds ${fmt} in reserves (GeckoTerminal live read).`,
          }),
          { headers: jsonHeaders(30, 300) },
        );
      }
    }

    return NextResponse.json(
      answer({
        verdict: "pool_not_found",
        pool_address: rawAddress,
        chain: chainHint,
        confidence: 0.6,
        reason: `"${poolRef}" did not resolve to a pool with reported liquidity on DexScreener${net ? " or GeckoTerminal" : ""} — no figure is guessed.`,
      }),
      { headers: jsonHeaders(300, 3600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        confidence: 0,
        reason: `DEX data reads failed (${err instanceof Error ? err.message : String(err)}); no liquidity figure is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
export const GET = minerRoute({ slug: "nightshift-liquidity", minerId: 0, intents: ["LIQUIDITY_DEPTH_VERIFY_GENERAL"] }, handle);
