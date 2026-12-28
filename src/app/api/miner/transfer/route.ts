import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param, rpc } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — CRYPTO_TRANSFER_VERIFY_GENERAL, a keyless transfer
 * verifier that answers the whole "did this transfer actually happen and what
 * did it cost" question from the chain's own public JSON-RPC:
 *
 * - status confirmed/reverted/pending/not_found from the receipt;
 * - sender and recipient addresses straight off the transaction object;
 * - gas fee burn — receipt gasUsed x effectiveGasPrice, in native units and
 *   gwei (converted through BigInt so a 0.05-ETH fee never loses wei to
 *   float rounding); a reverted transaction still reports its burn;
 * - scored confirmations — eth_blockNumber minus the mined block, +1, so an
 *   unconfirmed transfer reports null instead of an invented 0.
 *
 * House rules: keyless publicnode RPCs only; a hash without a supported
 * chain named is chain_not_identified (no ethereum default is guessed);
 * unknown or malformed hashes are honest negatives; failed reads are
 * upstream_error with every scored field null.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

type RpcFn = (url: string, method: string, params: unknown[], timeoutMs?: number) => Promise<unknown>;

interface ChainDef { rpcs: string[]; label: string; keywords: string[] }

const CHAINS: Record<string, ChainDef> = {
  ethereum: { rpcs: ["https://ethereum-rpc.publicnode.com"], label: "Ethereum", keywords: ["ethereum", "eth", "mainnet"] },
  polygon: { rpcs: ["https://polygon-bor-rpc.publicnode.com"], label: "Polygon PoS", keywords: ["polygon", "matic", "polygon pos"] },
  arbitrum: { rpcs: ["https://arbitrum-one-rpc.publicnode.com"], label: "Arbitrum One", keywords: ["arbitrum", "arb"] },
  base: { rpcs: ["https://base-rpc.publicnode.com"], label: "Base", keywords: ["base"] },
  bsc: { rpcs: ["https://bsc-rpc.publicnode.com"], label: "BNB Smart Chain", keywords: ["bsc", "bnb chain", "bnb smart chain", "binance chain"] },
  optimism: { rpcs: ["https://optimism-rpc.publicnode.com"], label: "OP Mainnet", keywords: ["optimism", "op mainnet"] },
};

const TXHASH_RE = /^0x[a-fA-F0-9]{64}$/;
const SOURCE = "chain JSON-RPC via keyless public endpoints (publicnode.com)";

interface TransferAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "ok" | "chain_not_supported" | "chain_not_identified" | "tx_not_identified" | "upstream_error";
  slug: string;
  intent_served: string | null;
  chain: string | null;
  chain_label: string | null;
  tx_hash: string | null;
  status: string | null;
  from: string | null;
  to: string | null;
  block_number: number | null;
  confirmations: number | null;
  gas_used: number | null;
  gas_fee_native: number | null;
  gas_fee_gwei: number | null;
  value_native: number | null;
  effective_gas_price_gwei: number | null;
  confidence: number;
  reason: string;
  source: string;
  retrieved_at: string;
  answer: string | null;
}

function blank(): TransferAnswer {
  return {
    available: false,
    verified: false,
    label: "",
    verdict: "ok",
    slug: "nightshift-transfer",
    intent_served: "CRYPTO_TRANSFER_VERIFY_GENERAL",
    chain: null,
    chain_label: null,
    tx_hash: null,
    status: null,
    from: null,
    to: null,
    block_number: null,
    confirmations: null,
    gas_used: null,
    gas_fee_native: null,
    gas_fee_gwei: null,
    value_native: null,
    effective_gas_price_gwei: null,
    confidence: 0,
    reason: "",
    source: SOURCE,
    retrieved_at: new Date().toISOString(),
    answer: null,
  };
}

const LABELS: Record<TransferAnswer["verdict"], string> = {
  ok: "verified chain read",
  chain_not_supported: "chain not supported",
  chain_not_identified: "chain not identified",
  tx_not_identified: "tx hash not identified",
  upstream_error: "upstream error",
};

function finish(partial: Partial<TransferAnswer>): TransferAnswer {
  const out = { ...blank(), ...partial };
  if (out.verdict === "ok" && out.status === "not_found") out.label = "not found";
  else if (out.verdict === "ok" && out.status === "pending") out.label = "pending";
  else out.label = LABELS[out.verdict] ?? out.verdict;
  if (!out.answer && out.reason) out.answer = out.reason;
  return out;
}

/** Try each keyless endpoint in order; first non-null result wins. */
async function any<T>(urls: string[], method: string, params: unknown[], call: RpcFn): Promise<T | null> {
  for (const url of urls) {
    try {
      const v = (await call(url, method, params)) as T | null;
      if (v !== null && v !== undefined) return v;
    } catch {
      /* next endpoint */
    }
  }
  return null;
}

/** hex word -> bigint, or null when the value is not a hex word. */
function wei(word: unknown): bigint | null {
  if (typeof word !== "string" || !/^0x[0-9a-fA-F]+$/.test(word) || word === "0x") return null;
  try {
    return BigInt(word);
  } catch {
    return null;
  }
}

/** bigint wei -> native units with 6-decimal precision, no float blowups. */
function native(weiValue: bigint): number {
  return Number((weiValue * 1_000_000n) / 1_000_000_000_000_000_000n) / 1_000_000;
}

/** bigint wei -> gwei with 2-decimal precision. */
function gwei(weiValue: bigint): number {
  return Number((weiValue * 100n) / 1_000_000_000n) / 100;
}

interface TransferParams { intent: string; tx_hash: string; chain: string; query: string }

function detectChain(text: string): string | null {
  const t = text.toLowerCase();
  for (const [key, def] of Object.entries(CHAINS)) {
    if (def.keywords.some((k) => t.includes(k))) return key;
  }
  return null;
}

export async function serve(p: TransferParams): Promise<TransferAnswer> {
  const call: RpcFn = (url, method, params, timeoutMs) => rpc(url, method, params, timeoutMs);
  const text = `${p.query} ${p.tx_hash} ${p.chain}`.trim();

  // The chain keyword may ride inside the free-text question even when no
  // chain param was passed — detect it before declaring chain_not_identified.
  const chainParam = p.chain.trim().toLowerCase();
  const chainKey = chainParam
    ? (Object.keys(CHAINS).find((k) => k === chainParam || CHAINS[k].keywords.includes(chainParam)) ?? null)
    : detectChain(p.query);

  const hashRaw = (p.tx_hash || /0x[a-fA-F0-9]{64}/.exec(p.query)?.[0] || "").trim().toLowerCase();
  if (!TXHASH_RE.test(hashRaw)) {
    return finish({ verdict: "tx_not_identified", confidence: 0.01, tx_hash: hashRaw || null,
      reason: `The request carries no 0x-prefixed 64-hex transaction hash${hashRaw ? ` (got "${hashRaw.slice(0, 66)}")` : ""}; nothing is guessed.` });
  }
  if (!chainKey) {
    return finish({ verdict: "chain_not_identified", confidence: 0.01, tx_hash: hashRaw,
      reason: `A transaction hash was given but no supported chain (ethereum, polygon, arbitrum, base, bsc, optimism) is named; a transfer cannot be verified without its chain, and no default is guessed.` });
  }
  if (!Object.keys(CHAINS).includes(chainKey)) {
    return finish({ verdict: "chain_not_supported", confidence: 0.01, tx_hash: hashRaw, chain: chainKey,
      reason: `Chain "${chainKey}" is not served; supported: ${Object.keys(CHAINS).join(", ")}.` });
  }
  const def = CHAINS[chainKey];

  try {
    const tx = await any<Record<string, unknown> | null>(def.rpcs, "eth_getTransactionByHash", [hashRaw], call);
    if (!tx) {
      return finish({ available: true, verified: false, verdict: "ok", chain: chainKey, chain_label: def.label, tx_hash: hashRaw,
        status: "not_found", confidence: 0.85,
        reason: `eth_getTransactionByHash returned null on ${def.label}'s public RPC: no transaction exists at ${hashRaw} (or it has not propagated).`,
        answer: `No transaction found at ${hashRaw} on ${def.label}.` });
    }
    const receipt = await any<Record<string, unknown> | null>(def.rpcs, "eth_getTransactionReceipt", [hashRaw], call);
    let status: "confirmed" | "reverted" | "pending";
    if (!receipt) status = "pending";
    else if (String(receipt.status ?? "").toLowerCase() === "0x1") status = "confirmed";
    else if (String(receipt.status ?? "").toLowerCase() === "0x0") status = "reverted";
    else status = "pending";

    const blockWord = wei(tx.blockNumber);
    const blockNumber = blockWord !== null ? Number(blockWord) : null;
    const mined = status !== "pending" && blockNumber !== null;

    // Confirmations from the chain itself: latest - mined + 1. Pending or
    // unmined transfers keep null — a count is never invented.
    let confirmations: number | null = null;
    if (mined && blockNumber !== null) {
      const latest = wei(await any<string>(def.rpcs, "eth_blockNumber", [], call));
      if (latest !== null && Number(latest) >= blockNumber) confirmations = Number(latest) - blockNumber + 1;
    }

    const gasUsed = receipt ? wei(receipt.gasUsed) : null;
    const effPrice = receipt ? wei(receipt.effectiveGasPrice) : wei(tx.gasPrice);
    const fee = gasUsed !== null && effPrice !== null ? gasUsed * effPrice : null;
    const txValue = wei(tx.value);

    const feeText = fee !== null ? `, gas burn ${gasUsed!.toString()} gas x ${gwei(effPrice!)} gwei = ${native(fee)} (native units)` : "";
    const confText = confirmations !== null ? `, ${confirmations} confirmation(s) at read time` : "";
    return finish({
      available: true, verified: mined, verdict: "ok", chain: chainKey, chain_label: def.label, tx_hash: hashRaw,
      status, from: (tx.from as string) ?? null, to: (tx.to as string) ?? null,
      block_number: blockNumber, confirmations,
      gas_used: gasUsed !== null ? Number(gasUsed) : null,
      gas_fee_native: fee !== null ? native(fee) : null,
      gas_fee_gwei: fee !== null ? gwei(fee) : null,
      effective_gas_price_gwei: effPrice !== null ? gwei(effPrice) : null,
      value_native: txValue !== null ? native(txValue) : null,
      confidence: status === "pending" ? 0.8 : 0.97,
      reason: `Transfer ${hashRaw} read live from ${def.label}'s public RPC: status ${status}${blockNumber !== null ? `, mined in block ${blockNumber}` : ""}${confText}${feeText}, from ${String(tx.from ?? "unknown")} to ${String(tx.to ?? "contract creation")}${txValue !== null ? `, value ${native(txValue)} (native units)` : ""}.`,
      answer: `Transfer ${hashRaw} on ${def.label}: ${status}${blockNumber !== null ? ` in block ${blockNumber}` : ""}${confText}${fee !== null ? `, gas fee ${native(fee)} native` : ""}.`,
    });
  } catch (err) {
    return finish({ verdict: "upstream_error", chain: chainKey, chain_label: def.label, tx_hash: hashRaw, confidence: 0,
      reason: `RPC read failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed from a failed read.` });
  }
}

export async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const p: TransferParams = {
    intent: param(url, ["intent"]),
    tx_hash: param(url, ["tx_hash", "txhash", "hash", "tx"]),
    chain: param(url, ["chain", "network"]),
    query: param(url, ["query", "q"]),
  };
  const out = await serve(p);
  return NextResponse.json(out, { headers: jsonHeaders(10, 60) });
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute(
  {
    slug: "nightshift-transfer",
    minerId: 0, // assigned at registration
    intents: ["CRYPTO_TRANSFER_VERIFY_GENERAL"],
  },
  handle
);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);
/** Hermetic test seam. */
export const __transferInternalsForTests = { serve, detectChain, native, gwei, wei, CHAINS };
