import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param, roundNum, rpc } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — GAS_PRICE_GENERAL.
 *
 * "What's the gas price on Base right now?" → the chain's public node RPC
 * (publicnode.com, keyless), read live at question time: eth_gasPrice for
 * the network's current gas price plus eth_feeHistory for the EIP-1559 base
 * fee, both converted to gwei. Eight chains are mapped; Ethereum is the
 * default only when the question names no chain at all — an unknown chain is
 * "not supported", never a guessed number.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const CHAINS: Record<string, { rpc: string; label: string; keywords: string[] }> = {
  ethereum: { rpc: "https://ethereum-rpc.publicnode.com", label: "Ethereum", keywords: ["ethereum", "eth", "mainnet"] },
  base: { rpc: "https://base-rpc.publicnode.com", label: "Base", keywords: ["base"] },
  arbitrum: { rpc: "https://arbitrum-one-rpc.publicnode.com", label: "Arbitrum One", keywords: ["arbitrum", "arb"] },
  optimism: { rpc: "https://optimism-rpc.publicnode.com", label: "OP Mainnet", keywords: ["optimism", "op mainnet"] },
  polygon: { rpc: "https://polygon-bor-rpc.publicnode.com", label: "Polygon PoS", keywords: ["polygon", "matic"] },
  bsc: { rpc: "https://bsc-rpc.publicnode.com", label: "BNB Smart Chain", keywords: ["bsc", "bnb chain", "binance chain", "bnb smart"] },
  avalanche: { rpc: "https://avalanche-c-chain-rpc.publicnode.com", label: "Avalanche C-Chain", keywords: ["avalanche", "avax", "c-chain"] },
  gnosis: { rpc: "https://gnosis-rpc.publicnode.com", label: "Gnosis Chain", keywords: ["gnosis", "xdai"] },
};

interface GasAnswer {
  available: boolean;
  verdict: "ok" | "chain_not_supported" | "upstream_error";
  chain: string | null;
  gas_price_gwei: number | null;
  gas_gwei: number | null;
  gas_price_wei: string | null;
  base_fee_gwei: number | null;
  base_fee_wei: string | null;
  priority_fee_gwei: number | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<GasAnswer> & Pick<GasAnswer, "verdict" | "confidence" | "reason">): GasAnswer {
  return {
    available: false,
    chain: null,
    gas_price_gwei: null,
    gas_gwei: null,
    gas_price_wei: null,
    base_fee_gwei: null,
    base_fee_wei: null,
    priority_fee_gwei: null,
    source: "chain public RPC via publicnode.com (eth_gasPrice + eth_feeHistory, keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
}

function detectChain(query: string, stated: string): { key: string; label: string } | null {
  const s = stated.toLowerCase().trim();
  if (s && CHAINS[s]) return { key: s, label: CHAINS[s].label };
  if (s) {
    const hit = Object.entries(CHAINS).find(([, def]) => def.keywords.some((k) => s.includes(k) || def.label.toLowerCase() === s));
    if (hit) return { key: hit[0], label: hit[1].label };
  }
  const lower = query.toLowerCase();
  for (const [key, def] of Object.entries(CHAINS)) {
    if (def.keywords.some((kw) => lower.includes(kw))) return { key, label: def.label };
  }
  return null;
}

const weiToGwei = (weiHex: string) => roundNum(Number(BigInt(weiHex)) / 1e9);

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
        reason: `No supported chain named (supported: ${Object.values(CHAINS).map((c) => c.label).join(", ")}) and no default is guessed for an unknown network.`,
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const def = CHAINS[chain.key];
  try {
    const gasWei = await rpc<string>(def.rpc, "eth_gasPrice", []);
    const gasGwei = weiToGwei(gasWei);
    let baseGwei: number | null = null;
    let prioGwei: number | null = null;
    let baseWei: string | null = null;
    try {
      const hist = await rpc<{ baseFeePerGas?: string[]; reward?: string[][] }>(def.rpc, "eth_feeHistory", ["0x1", "latest", [50]]);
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
    return NextResponse.json(
      answer({
        available: true,
        verdict: "ok",
        chain: def.label,
        gas_price_gwei: gasGwei,
        gas_gwei: gasGwei,
        gas_price_wei: gasWei,
        base_fee_gwei: baseGwei,
        base_fee_wei: baseWei,
        priority_fee_gwei: prioGwei,
        confidence: 0.97,
        reason: `eth_gasPrice read live from ${def.label}'s public RPC: ${gasWei} wei = ${gasGwei} gwei${basePart}.`,
        answer: `${def.label} gas price is ${gasGwei} gwei${baseGwei !== null ? ` (base fee ${baseGwei} gwei${prioGwei !== null ? `, priority fee ~${prioGwei} gwei` : ""})` : ""}.`,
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
export const GET = minerRoute({ slug: "nightshift-gas", minerId: 914014, intents: ["GAS_PRICE_GENERAL"] }, handle);
