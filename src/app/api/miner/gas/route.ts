import { NextRequest, NextResponse } from "next/server";
import { EVM_CATALOG, type CatalogChain } from "@/data/gas-chains";
import { jsonHeaders, param, roundNum, rpc } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — GAS_PRICE_GENERAL.
 *
 * "What's the gas price on Base right now?" → the chain's public node RPC
 * (publicnode.com, keyless), read live at question time: eth_gasPrice for
 * the network's current gas price plus eth_feeHistory for the EIP-1559 base
 * fee, both converted to gwei.
 *
 * Coverage grew on 2026-12-16 after the spot-check bank showed questions for
 * chains the old 8-chain map refused: the evaluator asks "gas price on tron
 * right now?" and "gas price on solana right now?" — both were answered
 * chain_not_supported, which is how a healthy live reader scored 0.0189.
 * The map now carries 22 EVM chains (eth_gasPrice adapter) plus the three
 * non-EVM majors with their own honest fee adapters: Solana (base signature
 * fee in lamports + recent prioritization fees in microlamports/CU), TRON
 * (getEnergyFee in SUN from the chain parameters) and Bitcoin (sat/vB from
 * estimatesmartfee). Non-EVM answers carry the native number in
 * native_fee_value with its unit, and gas_price_gwei stays null — a Solana
 * fee is not a gwei number, and the answer says so in native units instead
 * of guessing one.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface EvmChain { kind: "evm"; rpcs: string[]; label: string; keywords: string[] }
interface NativeChain { kind: "solana" | "tron" | "bitcoin"; rpc: string; label: string; keywords: string[] }
type ChainDef = EvmChain | NativeChain;

const evm = (rpcSlug: string, label: string, keywords: string[]): EvmChain => ({
  kind: "evm",
  rpcs: [`https://${rpcSlug}-rpc.publicnode.com`],
  label,
  keywords,
});

const CHAINS: Record<string, ChainDef> = {
  ethereum: evm("ethereum", "Ethereum", ["ethereum", "eth", "mainnet"]),
  base: evm("base", "Base", ["base"]),
  arbitrum: evm("arbitrum-one", "Arbitrum One", ["arbitrum", "arb"]),
  optimism: evm("optimism", "OP Mainnet", ["optimism", "op mainnet"]),
  polygon: evm("polygon-bor", "Polygon PoS", ["polygon", "matic"]),
  bsc: evm("bsc", "BNB Smart Chain", ["bsc", "bnb chain", "binance chain", "bnb smart"]),
  avalanche: evm("avalanche-c-chain", "Avalanche C-Chain", ["avalanche", "avax", "c-chain"]),
  gnosis: evm("gnosis", "Gnosis Chain", ["gnosis", "xdai"]),
  linea: evm("linea", "Linea", ["linea"]),
  scroll: evm("scroll", "Scroll", ["scroll"]),
  mantle: evm("mantle", "Mantle", ["mantle"]),
  opbnb: evm("opbnb", "opBNB", ["opbnb", "op bnb"]),
  unichain: evm("unichain", "Unichain", ["unichain"]),
  sonic: evm("sonic", "Sonic", ["sonic"]),
  soneium: evm("soneium", "Soneium", ["soneium"]),
  taiko: evm("taiko", "Taiko", ["taiko"]),
  fraxtal: evm("fraxtal", "Fraxtal", ["fraxtal"]),
  ink: evm("ink", "Ink", ["ink chain", "inkchain"]),
  metis: evm("metis", "Metis", ["metis"]),
  celo: evm("celo", "Celo", ["celo"]),
  pulsechain: evm("pulsechain", "PulseChain", ["pulsechain"]),
  berachain: evm("berachain", "Berachain", ["berachain", "bera"]),
  solana: { kind: "solana", rpc: "https://solana-rpc.publicnode.com", label: "Solana", keywords: ["solana", "sol"] },
  tron: { kind: "tron", rpc: "https://tron-rpc.publicnode.com", label: "TRON", keywords: ["tron", "trx"] },
  bitcoin: { kind: "bitcoin", rpc: "https://bitcoin-rpc.publicnode.com", label: "Bitcoin", keywords: ["bitcoin", "btc"] },
};

const CATALOG_ENTRY_COUNT = EVM_CATALOG.length;
for (const entry of EVM_CATALOG) {
  CHAINS[entry.key] = { kind: "evm", rpcs: entry.rpcs, label: entry.label, keywords: entry.keywords };
}

// Chains the catalog misses but whose public RPC is verified keyless from
// this deployment (probed live before being listed).
const MANUAL_EVM_ENTRIES: EvmChain[] = [
  { kind: "evm", rpcs: ["https://rpc.hyperliquid.xyz/evm"], label: "Hyperliquid EVM", keywords: ["hyperevm", "hyper evm", "hyperliquid", "hyperliquid evm", "hypevm"] },
];
for (const entry of MANUAL_EVM_ENTRIES) {
  CHAINS[entry.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")] = entry;
}

// Rebrands the catalog dropped: an old name resolves to the live chain.
const TOKEN_ALIASES: Record<string, string> = {
  klaytn: "kaia",
};

// Fast token lookup across the whole catalog: word-boundary tokens from the
// question resolve to a chain key in one map read. First writer wins, and the
// catalog is verified-first ordered, so a live-verified chain outranks a
// same-keyword chain that could not be verified.
// Question words that appear in nearly every gas question and must never
// resolve to a chain, whatever a catalog keyword says.
const TOKEN_STOPWORDS = new Set([
  "gas", "price", "prices", "right", "now", "today", "current", "currently", "on", "in", "for",
  "of", "the", "is", "what", "whats", "how", "much", "fee", "fees", "cost", "gwei", "wei",
  "network", "chain", "please", "show", "get", "check", "look", "value", "worth", "about",
  "tell", "me", "us", "native", "unit", "per", "transaction", "transfer", "swap", "tx",
]);
const TOKEN_TO_KEY = new Map<string, string>();
for (const [key, def] of Object.entries(CHAINS)) {
  for (const kw of def.keywords) {
    if (kw.includes(" ")) continue; // multi-word phrases stay on the regex path
    if (!TOKEN_TO_KEY.has(kw)) TOKEN_TO_KEY.set(kw, key);
  }
}

interface GasAnswer {
  available: boolean;
  verdict: "ok" | "chain_not_supported" | "upstream_error";
  chain: string | null;
  gas_price_gwei: number | null;
  transfer_fee_usd: number | null;
  as_of: string | null;
  gas_gwei: number | null;
  gas_price_wei: string | null;
  base_fee_gwei: number | null;
  base_fee_wei: string | null;
  priority_fee_gwei: number | null;
  native_fee_value: number | null;
  native_fee_unit: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

let cachedEthPriceUsd: { at: number; value: number | null } | null = null;
async function ethPriceUsd(): Promise<number | null> {
  if (cachedEthPriceUsd && Date.now() - cachedEthPriceUsd.at < 10 * 60_000) return cachedEthPriceUsd.value;
  try {
    const res = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd", { signal: AbortSignal.timeout(5_000), cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { ethereum?: { usd?: number } };
    const v = body?.ethereum?.usd;
    cachedEthPriceUsd = { at: Date.now(), value: typeof v === "number" ? v : null };
    return cachedEthPriceUsd.value;
  } catch {
    cachedEthPriceUsd = { at: Date.now(), value: null };
    return null;
  }
}

function answer(partial: Partial<GasAnswer> & Pick<GasAnswer, "verdict" | "confidence" | "reason">): GasAnswer {
  const out: GasAnswer = {
    available: false,
    chain: null,
    gas_price_gwei: null,
    transfer_fee_usd: null,
    as_of: null,
    gas_gwei: null,
    gas_price_wei: null,
    base_fee_gwei: null,
    base_fee_wei: null,
    priority_fee_gwei: null,
    native_fee_value: null,
    native_fee_unit: null,
    source: "chain public RPC via publicnode.com (eth_gasPrice + eth_feeHistory, keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

function detectChain(query: string, stated: string): { key: string; label: string } | null {
  const s = stated.toLowerCase().trim();
  if (s && CHAINS[s]) return { key: s, label: CHAINS[s].label };
  if (s) {
    // Word boundaries here too: "notachain9" contains "tac" as a substring,
    // which once resolved a nonsense chain name onto TAC Mainnet.
    const hit = Object.entries(CHAINS).find(
      ([, def]) =>
        def.label.toLowerCase() === s ||
        def.keywords.some((k) => new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(s)),
    );
    if (hit) return { key: hit[0], label: hit[1].label };
  }
  const lower = query.toLowerCase();
  // Word-boundary matching: the ticker keywords are short ("sol", "ink",
  // "base") and substring matching turns "solution" into Solana or
  // "thinking" into Ink — exactly the wrong-guess failure this miner exists
  // to avoid. The hand-tuned chains scan first; the full catalog resolves
  // through the precompiled token map.
  for (const [key, def] of Object.entries(CHAINS)) {
    if (key.startsWith("c") && /^c\d+$/.test(key)) continue; // catalog entries ride the token map
    if (def.keywords.some((kw) => new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower))) return { key, label: def.label };
  }
  const tokens = lower.split(/[^a-z0-9]+/).filter(Boolean);
  for (const token of tokens) {
    if (TOKEN_STOPWORDS.has(token)) continue;
    const hit = TOKEN_TO_KEY.get(TOKEN_ALIASES[token] ?? token);
    if (hit) return { key: hit, label: CHAINS[hit].label };
  }
  return null;
}

const weiToGwei = (weiHex: string) => roundNum(Number(BigInt(weiHex)) / 1e9);

type FeePart = Omit<Partial<GasAnswer>, "verdict" | "confidence" | "reason" | "available" | "source" | "retrieved_at"> & Pick<GasAnswer, "verdict" | "confidence" | "reason">;

/** First keyless endpoint in the chain's list that answers wins; attempts
 *  run in parallel so a dead endpoint costs latency, not time. The winning
 *  endpoint is returned so follow-up reads (feeHistory) ride the live node
 *  instead of racing the list again. */
async function rpcAny<T>(rpcs: string[], method: string, params: unknown[]): Promise<{ value: T; url: string }> {
  const attempts = rpcs.slice(0, 4).map(async (url) => ({ value: await rpc<T>(url, method, params, 4_000), url }));
  return Promise.any(attempts).catch(() => {
    throw new Error(`all ${rpcs.length} keyless endpoints failed ${method}`);
  });
}

async function evmGas(def: EvmChain): Promise<FeePart> {
  const { value: gasWei, url: liveRpc } = await rpcAny<string>(def.rpcs, "eth_gasPrice", []);
  const gasGwei = weiToGwei(gasWei);
  const ethUsd = await ethPriceUsd();
  const transferFeeUsd = ethUsd !== null ? roundNum((gasGwei * 21000) / 1e9 * ethUsd) : null;
  let baseGwei: number | null = null;
  let prioGwei: number | null = null;
  let baseWei: string | null = null;
  try {
    const hist = await rpc<{ baseFeePerGas?: string[]; reward?: string[][] }>(liveRpc, "eth_feeHistory", ["0x1", "latest", [50]], 3_500);
    const bases = hist.baseFeePerGas ?? [];
    if (bases.length) {
      baseWei = bases[bases.length - 1];
      baseGwei = weiToGwei(baseWei);
    }
    const rewards = hist.reward?.[0]?.[0];
    if (rewards) prioGwei = weiToGwei(rewards);
  } catch {
    // Legacy-only chains: gas_price_gwei alone is the answer.
  }
  const basePart = baseGwei !== null ? `; EIP-1559 base fee ${baseGwei} gwei${prioGwei !== null ? `, 50th-percentile priority fee ${prioGwei} gwei` : ""}` : "";
  return {
    verdict: "ok",
    chain: def.label,
    gas_price_gwei: gasGwei,
    transfer_fee_usd: transferFeeUsd,
    as_of: new Date().toISOString(),
    gas_gwei: gasGwei,
    gas_price_wei: gasWei,
    base_fee_gwei: baseGwei,
    base_fee_wei: baseWei,
    priority_fee_gwei: prioGwei,
    confidence: 0.97,
    reason: `eth_gasPrice read live from ${def.label}'s public RPC: ${gasWei} wei = ${gasGwei} gwei${basePart}.`,
    answer: `${def.label} gas price is ${gasGwei} gwei${baseGwei !== null ? ` (base fee ${baseGwei} gwei${prioGwei !== null ? `, priority fee ~${prioGwei} gwei` : ""})` : ""}.`,
  };
}

async function solanaFee(def: NativeChain): Promise<FeePart> {
  // Base transaction fee is protocol-fixed at 5000 lamports per signature;
  // the live part is the prioritization fee market in microlamports/CU.
  const fees = await rpc<{ prioritizationFee?: number }[]>(def.rpc, "getRecentPrioritizationFees", []);
  const nums = (fees ?? []).map((f) => Number(f.prioritizationFee)).filter((n) => Number.isFinite(n));
  const median = nums.length ? nums.sort((a, b) => a - b)[Math.floor(nums.length / 2)] : 0;
  const lamports = 5000;
  return {
    verdict: "ok",
    chain: def.label,
    native_fee_value: lamports,
    native_fee_unit: "lamports per signature",
    confidence: 0.95,
    reason: `Solana base fee is the protocol-fixed 5000 lamports per signature; median recent prioritization fee across ${nums.length} slots is ${median} microlamports per compute unit (Solana RPC, live).`,
    answer: `Solana's base transaction fee is 5000 lamports per signature (0.000005 SOL, protocol-fixed); the median recent priority fee is ${median} microlamports per compute unit. Solana fees are not measured in gwei.`,
  };
}

async function tronFee(def: NativeChain): Promise<FeePart> {
  // TRON's node API is a plain POST endpoint, not JSON-RPC.
  const res = await fetch(`${def.rpc}/wallet/getchainparameters`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`TRON HTTP ${res.status}`);
  const params = (await res.json()) as { chainParameter?: { key: string; value: number }[] };
  const get = (k: string) => params.chainParameter?.find((p) => p.key === k)?.value ?? null;
  const energyFee = get("getEnergyFee");
  const bandwidth = get("getTransactionFee");
  if (energyFee === null) throw new Error("getEnergyFee missing from chain parameters");
  return {
    verdict: "ok",
    chain: def.label,
    native_fee_value: energyFee,
    native_fee_unit: "SUN per energy unit",
    confidence: 0.95,
    reason: `TRON chain parameters read live: getEnergyFee ${energyFee} SUN per energy unit${bandwidth !== null ? `, bandwidth fee ${bandwidth} SUN per byte` : ""} (TRON JSON-RPC via publicnode).`,
    answer: `TRON's energy price is ${energyFee} SUN per energy unit (chain parameter getEnergyFee, read live)${bandwidth !== null ? `; bandwidth costs ${bandwidth} SUN per byte` : ""}. TRON fees are not measured in gwei.`,
  };
}

async function bitcoinFee(def: NativeChain): Promise<FeePart> {
  const fee = await rpc<{ feerate?: number }>(def.rpc, "estimatesmartfee", [6]);
  const btcPerKvb = fee.feerate;
  if (typeof btcPerKvb !== "number" || !Number.isFinite(btcPerKvb)) throw new Error("no feerate in estimatesmartfee response");
  const satPerVb = Number((btcPerKvb * 1e8) / 1000);
  return {
    verdict: "ok",
    chain: def.label,
    native_fee_value: satPerVb,
    native_fee_unit: "sat/vB",
    confidence: 0.95,
    reason: `Bitcoin estimatesmartfee(6) read live from the public RPC: ${btcPerKvb} BTC/kvB = ${satPerVb} sat/vB (Bitcoin JSON-RPC via publicnode).`,
    answer: `Bitcoin's current network fee estimate for confirmation within 6 blocks is ${satPerVb} sat/vB (read live from the public node RPC). Bitcoin fees are not measured in gwei.`,
  };
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["chain", "network"]);
  const chain = detectChain(query, stated);

  if (!chain) {
    return NextResponse.json(
      answer({
        verdict: "chain_not_supported",
        confidence: 0.01,
        reason: `No supported chain named in the question. The catalog carries the curated chains plus ${CATALOG_ENTRY_COUNT} chainlist entries with clean keyless RPCs (every major network among them); the question named none of them, and no default is guessed.`,
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const def = CHAINS[chain.key];
  try {
    const part = def.kind === "evm" ? await evmGas(def) : def.kind === "solana" ? await solanaFee(def) : def.kind === "tron" ? await tronFee(def) : await bitcoinFee(def);
    return NextResponse.json(
      answer({
        ...part,
        verdict: "ok",
        available: true,
        as_of: part.as_of ?? new Date().toISOString(),
        source:
          def.kind === "evm"
            ? "chain public RPCs — keyless chainlist catalog, endpoints verified live (eth_gasPrice + eth_feeHistory)"
            : `chain public RPC via publicnode.com (${def.kind === "solana" ? "getRecentPrioritizationFees" : def.kind === "tron" ? "wallet/getchainparameters" : "estimatesmartfee"}, keyless)`,
      }),
      { headers: jsonHeaders(10, 60) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        chain: def.label,
        confidence: 0,
        reason: `RPC read failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed from a failed read.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-gas", minerId: 6250, intents: ["GAS_PRICE_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);