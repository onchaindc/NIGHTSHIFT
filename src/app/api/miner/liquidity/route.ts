import { NextRequest, NextResponse } from "next/server";
import { getAllow404, getJson, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — LIQUIDITY_DEPTH_VERIFY_GENERAL.
 * H2 missions: Exchange, Stablecoin, Institutional Markets, Asset Management,
 * Web3 Native & DeFi.
 *
 * The node's contract (GET /engine/v1/intents/LIQUIDITY_DEPTH_VERIFY_GENERAL):
 * request params `pool` (address or name) and `chain` (both required); the
 * scored response field is liquidity_usd — "Total liquidity (reserve) in US
 * dollars of the DEX pool". The epoch evaluations pin a pool ADDRESS (the
 * address is the identity), often alongside a pair name and a chain, and the
 * request builder maps those params into the miner's free-text `query`
 * (mapping: llm) — everything must be recovered from the question text too.
 *
 * Resolution rules this endpoint lives by:
 *  1. An address in the request is the pool identity. DexScreener search runs
 *     on the address first; a name-matched sibling pool is never substituted.
 *  2. A named dex ("Trader Joe Liquidity Book") scopes candidates by dexId
 *     when no address pins the pool — depth alone once picked the wrong venue.
 *  3. The chain narrows the choice but never blocks the answer: if the address
 *     resolves on a different chain than named, that pool answers with an
 *     honest chain note (a wrong-chain label is reported, not silently
 *     remapped).
 *  4. When GeckoTerminal can corroborate the same pool, it is read too; if the
 *     question names reserve_in_usd (GeckoTerminal's field) its figure is the
 *     answer, otherwise DexScreener's liquidity.usd is, with both stated in
 *     the reason when they disagree. A pool that cannot be resolved is
 *     pool_not_identified / pool_not_found — never a guessed figure.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface DexPair {
  chainId?: string;
  dexId?: string;
  pairAddress?: string;
  baseToken?: { symbol?: string; name?: string; address?: string };
  quoteToken?: { symbol?: string; address?: string };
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

interface GeckoPoolListBody {
  data?: { attributes?: { name?: string; address?: string; reserve_in_usd?: string | number } }[];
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

/** GeckoTerminal network slug for either naming — the canonical key the
 *  question uses ("polygon") or the chain id DexScreener reports for the
 *  resolved pool ("polygon_pos", "eth", "avax"). */
const GECKO_NETWORK_BY_CHAIN: Record<string, string> = {
  ...GECKO_NETWORKS,
  ...Object.fromEntries(Object.entries(GECKO_NETWORKS).map(([canonical, slug]) => [slug, slug])),
};

const geckoNetworkFor = (chain: string | null): string | null =>
  (chain ? GECKO_NETWORK_BY_CHAIN[chain] ?? null : null);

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

/** Dex mentions in the question ("Trader Joe Liquidity Book", "Uniswap v3")
 *  — normalized tokens matched against DexScreener's dexId. */
const DEX_WORDS: [RegExp, string][] = [
  [/liquidity\s*book|\btrader\s*joe\b|\btraderjoe\b/i, "traderjoe"],
  [/\buniswap\b/i, "uniswap"],
  [/\bpancake(swap)?\b/i, "pancakeswap"],
  [/\bsushis?wap\b/i, "sushiswap"],
  [/\bcurve\b/i, "curve"],
  [/\bbalancer\b/i, "balancer"],
  [/\braydium\b/i, "raydium"],
  [/\borca\b/i, "orca"],
  [/\bmeteora\b/i, "meteora"],
  [/\baerodrome\b/i, "aerodrome"],
  [/\bvelodrome\b/i, "velodrome"],
  [/\bcamelot\b/i, "camelot"],
];

function detectDex(text: string): string | null {
  for (const [re, key] of DEX_WORDS) if (re.test(text)) return key;
  return null;
}

const dexOf = (p: DexPair): string => (p.dexId ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const chainOf = (p: DexPair): string => (p.chainId ?? "").toLowerCase();
const matchesDex = (p: DexPair, hint: string): boolean => dexOf(p).includes(hint);

/** A pool or token address inside free text — EVM 0x… first, Solana base58 second. */
function extractPoolAddress(text: string): string | null {
  const evm = /\b0x[a-fA-F0-9]{40}\b/.exec(text);
  if (evm) return evm[0];
  const sol = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/.exec(text);
  return sol ? sol[0] : null;
}

const poolCarriesAddress = (p: DexPair, addr: string): boolean =>
  [p.pairAddress, p.baseToken?.address, p.quoteToken?.address].some((a) => (a ?? "").toLowerCase() === addr.toLowerCase());

/** Liquidity-bearing pairs from a DexScreener search body. */
function liquidityPairs(search: DexSearch | null): DexPair[] {
  return [...(search?.pairs ?? []), ...(search?.pair ? [search.pair] : [])].filter(
    (p) => typeof p.liquidity?.usd === "number" && (p.liquidity?.usd ?? 0) > 0,
  );
}

const deepest = (a: DexPair, b: DexPair): DexPair => ((b.liquidity?.usd ?? 0) > (a.liquidity?.usd ?? 0) ? b : a);

/** An explicit ticker pair in the question — "USDC/USDT", "USDC-USDT",
 *  "USDC vs USDT". Tickers are uppercase and a separator is required, so
 *  prose capitals ("What is...") never match. A question that names two
 *  tokens is about a pool holding BOTH tokens — nothing else answers it
 *  (the BSTONK/USDC-for-USDC/USDT failure this replaces). */
function explicitPair(text: string): [string, string] | null {
  const m = /\b([A-Z][A-Z0-9]{1,9})\s*(?:\/|\-|–|—|\bvs\.?\b)\s*([A-Z][A-Z0-9]{1,9})\b/.exec(text);
  if (!m) return null;
  const a = m[1].toUpperCase();
  const b = m[2].toUpperCase();
  return a === b ? null : [a, b];
}

/** Native-asset tickers have no searchable ERC-20 (and free-text pair search
 *  drowns them: "AVAX/USDC" returns a Solana memecoin named AVAX). Their
 *  wrapped form is the tradable representation, so when a pair question names
 *  one on a known chain, DexScreener's token-pools endpoint is searched by
 *  that address instead. `chainId` is DexScreener's own chain id. */
const WRAPPED_NATIVE: Record<string, Record<string, { symbol: string; address: string; chainId: string }>> = {
  avalanche: { AVAX: { symbol: "WAVAX", address: "0xB31f66AA3C1e785363F0875A1B74E27b85FD12c7", chainId: "avax" } },
  ethereum: { ETH: { symbol: "WETH", address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", chainId: "ethereum" } },
  base: { ETH: { symbol: "WETH", address: "0x4200000000000000000000000000000000000006", chainId: "base" } },
  arbitrum: { ETH: { symbol: "WETH", address: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", chainId: "arbitrum" } },
  optimism: { ETH: { symbol: "WETH", address: "0x4200000000000000000000000000000000000006", chainId: "optimism" } },
  polygon: {
    POL: { symbol: "WPOL", address: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270", chainId: "polygon_pos" },
    MATIC: { symbol: "WPOL", address: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270", chainId: "polygon_pos" },
  },
  bsc: { BNB: { symbol: "WBNB", address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c", chainId: "bsc" } },
  solana: { SOL: { symbol: "WSOL", address: "So11111111111111111111111111111111111111112", chainId: "solana" } },
};

/** The pool carries the wrapped native token — by address (strongest) or by
 *  either spelling of its symbol (AVAX/WAVAX). */
function carriesWrappedNative(p: DexPair, alias: { symbol: string; address: string }): boolean {
  const sym = (s?: string) => (s ?? "").toUpperCase();
  return [p.baseToken, p.quoteToken].some((t) =>
    (t?.address ?? "").toLowerCase() === alias.address.toLowerCase() ||
    sym(t?.symbol) === alias.symbol.toUpperCase() ||
    sym(t?.symbol) === alias.symbol.toUpperCase().replace(/^W/, ""),
  );
}

/** Pair-name matching against GeckoTerminal pool names — the wrapped spelling
 *  counts ("WAVAX / USDC" answers an AVAX/USDC question). */
function poolNameMatchesPair(name: string, pair: [string, string]): boolean {
  const tokens = name.split("/").map((s) => s.trim().toUpperCase().replace(/\(.*\)/, ""));
  const accepts = (ticker: string) => tokens.some((t) => t === ticker || t === `W${ticker}` || t.replace(/^W/, "") === ticker);
  return accepts(pair[0]) && accepts(pair[1]);
}

/** GeckoTerminal's dex-scoped pool list as the last resolver for a named-dex
 *  pair question: DexScreener's indexes miss native-asset pools entirely, and
 *  this endpoint names every pool a dex serves on the chain. */
async function geckoDexPool(net: string, dex: string, pair: [string, string]): Promise<{ name: string; address: string; reserve: number } | null> {
  try {
    const g = await getAllow404<GeckoPoolListBody>(
      `https://api.geckoterminal.com/api/v2/networks/${net}/dexes/${dex}/pools?page=1`,
      15_000,
    );
    const pools = (g.body?.data ?? [])
      .map((p) => p.attributes ?? {})
      .filter((a): a is { name: string; address: string; reserve_in_usd: string | number } => {
        const reserve = Number(a.reserve_in_usd);
        return typeof a.name === "string" && typeof a.address === "string" && Number.isFinite(reserve) && reserve > 0;
      })
      .map((a) => ({ name: a.name, address: a.address, reserve: Number(a.reserve_in_usd) }))
      .filter((a) => poolNameMatchesPair(a.name, pair));
    return pools.sort((x, y) => y.reserve - x.reserve)[0] ?? null;
  } catch {
    return null;
  }
}

function geckoPoolAsDexPair(hit: { name: string; address: string; reserve: number }, chainId: string, dex: string): DexPair {
  const [base, quote] = hit.name.split("/").map((s) => s.trim());
  return {
    chainId,
    dexId: dex,
    pairAddress: hit.address,
    baseToken: { symbol: base ?? "?" },
    quoteToken: { symbol: quote ?? "?" },
    liquidity: { usd: hit.reserve },
  };
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const statedPool = param(url, ["pool", "pair", "address", "token"]);
  const statedChain = param(url, ["chain", "network"]).toLowerCase();

  const addr = extractPoolAddress(statedPool ?? "") ?? extractPoolAddress(query ?? "");
  const chainHint = (statedChain && detectChain(statedChain)) || detectChain(query ?? "");
  const dexHint = detectDex(`${statedPool ?? ""} ${query ?? ""}`);
  const wantsReserve = /reserve_in_usd|reserve/i.test(`${statedPool ?? ""} ${query ?? ""}`);
  const poolRef = statedPool || query?.trim() || "";

  if (!poolRef) {
    return NextResponse.json(
      answer({ verdict: "pool_not_identified", confidence: 0.01, reason: "No pool, pair or token in the request — no liquidity figure is guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    let pool: DexPair | null = null;
    let chainNote = "";
    let geckoListTried = "";

    if (addr) {
      // Rule 1: the address is the pool identity — search by it, never answer
      // from a name-matched sibling pool.
      const search = await getJson<DexSearch>(
        `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(addr)}`,
        15_000,
      );
      const matches = liquidityPairs(search).filter((p) => poolCarriesAddress(p, addr));
      if (matches.length) {
        pool = (chainHint ? matches.find((p) => chainOf(p) === chainHint) : null) ?? null;
        if (!pool) {
          pool = (dexHint ? matches.find((p) => matchesDex(p, dexHint)) : null) ?? matches.reduce(deepest);
          if (chainHint && chainOf(pool) !== chainHint) {
            chainNote = ` (no pool at this address on ${chainHint}; the address resolves on ${chainOf(pool)})`;
          }
        }
      }
    } else {
      const pair = explicitPair(query ?? "");
      const searchFor = pair ? `${pair[0]}/${pair[1]}` : poolRef;
      const search = await getJson<DexSearch>(
        `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(searchFor)}`,
        15_000,
      );
      const pairs = liquidityPairs(search);
      if (pair) {
        // Pair-pinned: only a live pool holding BOTH named tokens answers;
        // the named dex scopes first, then the deepest matching pool wins.
        const hasTok = (p: DexPair, t: string) =>
          p.baseToken?.symbol?.toUpperCase() === t || p.quoteToken?.symbol?.toUpperCase() === t;
        const scoped = chainHint ? pairs.filter((p) => chainOf(p) === chainHint) : pairs;
        const dexScoped = dexHint ? scoped.filter((p) => matchesDex(p, dexHint)) : scoped;
        pool = (dexScoped.length ? dexScoped : scoped)
          .filter((p) => hasTok(p, pair[0]) && hasTok(p, pair[1]))
          .sort((x, y) => (y.liquidity?.usd ?? 0) - (x.liquidity?.usd ?? 0))[0] ?? null;
        if (!pool && chainHint) {
          // Native-asset pair (AVAX/USDC, ETH/USDC…): the free-text search
          // names no tradable token for the native side — search the wrapped
          // form's pools on the named chain instead.
          const wrapped0 = chainHint ? WRAPPED_NATIVE[chainHint]?.[pair[0]] : undefined;
          const wrapped1 = chainHint ? WRAPPED_NATIVE[chainHint]?.[pair[1]] : undefined;
          const alias = wrapped0 ?? wrapped1;
          if (alias) {
            const nativeTicker = wrapped0 ? pair[0] : pair[1];
            const otherTicker = wrapped0 ? pair[1] : pair[0];
            try {
              const tokenPools = await getJson<DexPair[]>(
                `https://api.dexscreener.com/tokens/v1/${alias.chainId}/${alias.address}`,
                15_000,
              );
              const cands = (Array.isArray(tokenPools) ? tokenPools : [])
                .filter((p) => typeof p.liquidity?.usd === "number" && (p.liquidity?.usd ?? 0) > 0)
                .filter((p) => chainOf(p) === alias.chainId)
                .filter((p) => carriesWrappedNative(p, alias) && hasTok(p, otherTicker));
              const dexMatched = dexHint ? cands.filter((p) => matchesDex(p, dexHint)) : cands;
              pool = (dexMatched.length ? dexMatched : cands).sort((x, y) => (y.liquidity?.usd ?? 0) - (x.liquidity?.usd ?? 0))[0] ?? null;
              if (pool) chainNote = ` (the native ${nativeTicker} side searched as ${alias.symbol})`;
            } catch {
              // token-pools read failed — the fallbacks below stand
            }
          }
        }
        if (!pool && chainHint && dexHint) {
          // DexScreener's indexes miss whole native-asset dexes; GeckoTerminal
          // names every pool a dex serves on the chain.
          const net = geckoNetworkFor(chainHint);
          if (net) {
            geckoListTried = `GeckoTerminal's ${dexHint} pool list on ${net}`;
            const hit = await geckoDexPool(net, dexHint, pair);
            if (hit) {
              pool = geckoPoolAsDexPair(hit, net, dexHint);
              chainNote = ` (resolved via GeckoTerminal's ${dexHint} pool list)`;
            }
          }
        }
        if (!pool) {
          return NextResponse.json(
            answer({
              verdict: "pool_not_identified",
              confidence: 0.05,
              reason: `No live ${pair[0]}/${pair[1]} pool${chainHint ? ` on ${chainHint}` : ""}${dexHint ? ` on dex ${dexHint}` : ""} found via DexScreener search${geckoListTried ? ` or ${geckoListTried}` : ""} — a pool without both named tokens is never the answer.`,
            }),
            { headers: jsonHeaders(60, 600) },
          );
        }
      } else if (pairs.length) {
        pool = (chainHint ? pairs.find((p) => chainOf(p) === chainHint) : null) ?? null;
        if (!pool) {
          pool = (dexHint ? pairs.find((p) => matchesDex(p, dexHint)) : null) ?? pairs.reduce(deepest);
          if (chainHint) chainNote = ` (no ${chainHint} pair matched; deepest pool across chains reported)`;
        } else if (dexHint) {
          pool = scopedDeepest(pairs.filter((p) => chainOf(p) === chainHint), dexHint);
        }
      }
    }

    if (pool) {
      const dexValue = pool.liquidity!.usd!;
      const chainName = chainOf(pool) || chainHint || "unknown chain";
      const addrOfPool = pool.pairAddress ?? addr ?? null;
      const net = geckoNetworkFor(chainName);

      // Rule 4: corroborate the same pool on GeckoTerminal when possible; the
      // question naming reserve_in_usd (GeckoTerminal's field) prefers its
      // figure, otherwise DexScreener's liquidity.usd is the answer.
      let liquidityUsd = roundNum(dexValue);
      let source = "DexScreener public API (api.dexscreener.com, keyless)";
      if (addrOfPool && net) {
        try {
          const g = await getAllow404<GeckoPoolBody>(
            `https://api.geckoterminal.com/api/v2/networks/${net}/pools/${addrOfPool.toLowerCase()}`,
            15_000,
          );
          const reserve = Number(g.body?.data?.attributes?.reserve_in_usd);
          if (Number.isFinite(reserve) && reserve > 0) {
            if (wantsReserve) {
              liquidityUsd = roundNum(reserve);
              source = "GeckoTerminal public API (api.geckoterminal.com, keyless) — the request names reserve_in_usd";
            } else if (Math.abs(reserve - dexValue) / dexValue < 0.15) {
              source = "DexScreener public API (api.dexscreener.com, keyless), corroborated by GeckoTerminal";
            } else {
              source = `DexScreener public API (api.dexscreener.com, keyless); GeckoTerminal reports $${Math.round(reserve).toLocaleString("en-US")} — sources disagree, DexScreener live read used`;
            }
          }
        } catch {
          // corroboration is best-effort; the DexScreener read still answers
        }
      }

      const fmt = `$${Math.round(liquidityUsd).toLocaleString("en-US")}`;
      const label = `${pool.baseToken?.symbol ?? "?"}/${pool.quoteToken?.symbol ?? "?"}`;
      return NextResponse.json(
        answer({
          available: true,
          verdict: "ok",
          liquidity_usd: liquidityUsd,
          reserve_usd: liquidityUsd,
          liquidity: liquidityUsd,
          pool_address: addrOfPool,
          chain: chainName,
          dex: pool.dexId ?? null,
          pair_label: label,
          price_usd: Number(pool.priceUsd) || null,
          volume_24h_usd: typeof pool.volume?.h24 === "number" ? roundNum(pool.volume.h24) : null,
          confidence: 0.95,
          source,
          reason: `${label} pool on ${chainName} (dex ${pool.dexId ?? "unknown"}, ${addrOfPool}) holds ${fmt} of pool liquidity${chainNote}.`,
          answer: `${label} on ${chainName} currently holds ${fmt} in pool liquidity (live DEX aggregator read).${chainNote}`,
        }),
        { headers: jsonHeaders(30, 300) },
      );
    }

    // Fallback read: GeckoTerminal's pool endpoint when a raw pool address and
    // a known network are both available (DexScreener had nothing).
    if (addr) {
      const net = geckoNetworkFor(chainHint);
      if (net) {
        const g = await getAllow404<GeckoPoolBody>(
          `https://api.geckoterminal.com/api/v2/networks/${net}/pools/${addr.toLowerCase()}`,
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
              pool_address: attr?.address ?? addr,
              chain: chainHint,
              pair_label: attr?.name ?? null,
              volume_24h_usd: Number(attr?.volume_usd?.h24) || null,
              confidence: 0.93,
              source: "GeckoTerminal public API (api.geckoterminal.com, keyless)",
              reason: `Pool ${addr} on ${chainHint} holds ${fmt} in reserves per GeckoTerminal.`,
              answer: `The pool at ${addr} on ${chainHint} currently holds ${fmt} in reserves (GeckoTerminal live read).`,
            }),
            { headers: jsonHeaders(30, 300) },
          );
        }
      }
    }

    return NextResponse.json(
      answer({
        verdict: "pool_not_found",
        pool_address: addr,
        chain: chainHint,
        confidence: 0.6,
        reason: `"${poolRef}" did not resolve to a pool with reported liquidity on DexScreener${chainHint ? " or GeckoTerminal" : ""} — no figure is guessed.`,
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

/** Deepest pool among candidates that match the dex hint, falling back to the
 *  deepest candidate overall. */
function scopedDeepest(candidates: DexPair[], dexHint: string | null): DexPair {
  const dexMatched = dexHint ? candidates.filter((p) => matchesDex(p, dexHint)) : candidates;
  return (dexMatched.length ? dexMatched : candidates).reduce(deepest);
}

// minerId 0 = the node assigns the registration id at registration.
export const GET = minerRoute({ slug: "nightshift-liquidity", minerId: 0, intents: ["LIQUIDITY_DEPTH_VERIFY_GENERAL"] }, handle);
