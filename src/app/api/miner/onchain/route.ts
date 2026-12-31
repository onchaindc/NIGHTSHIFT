import { NextRequest, NextResponse } from "next/server";
import { cached, jsonHeaders, param, roundNum, rpc } from "@/lib/minerx";
import { namehash } from "viem";
import { lookupToken, type TokenEntry } from "@/lib/onchain-tokens";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — the on-chain-state cluster, one shared keyless
 * JSON-RPC client over four intents:
 *
 * - ONCHAIN_METRIC_VERIFY_GENERAL: a wallet's native balance or transaction
 *   count on ethereum/polygon/arbitrum, read AT the named block (eth_getBalance
 *   / eth_getTransactionCount with a hex block tag — a historical question is
 *   answered from history, never from HEAD). Scored field balance_gwei; the
 *   whole-unit balance and tx_count ride along.
 * - TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL: totalSupply() + decimals() eth_calls to
 *   the token's own contract; the scored field total_supply is in whole tokens
 *   with decimals applied. Symbols resolve through a token map whose every
 *   entry was live-verified (symbol() + decimals()) before shipping; an
 *   unverified symbol is token_not_identified, never a guessed contract.
 * - ONCHAIN_TX_LOOKUP_GENERAL: eth_getTransactionByHash + receipt → status
 *   (confirmed/reverted/pending/not_found), from, to, scored block_number and
 *   value_eth.
 * - WALLET_BALANCE_CHECK_GENERAL: an address or ENS name's balance in whole units —
 *   native, or balanceOf() on a named token. ENS resolves through the mainnet
 *   registry + resolver (ENS lives on ethereum); a bare 0x address without a
 *   chain is chain_not_identified, never a guessed default.
 *
 * House rules (deployment marker onchain-archive-r3): keyless public RPCs
 * only; failed reads are upstream_error with the scored field null; unknown
 * identifiers are honest negatives; the symbol a token contract reports wins
 * over any map label.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

type RpcFn = (url: string, method: string, params: unknown[], timeoutMs?: number) => Promise<unknown>;

interface ChainDef { rpcs: string[]; label: string; keywords: string[] }

const CHAINS: Record<string, ChainDef> = {
  // RPC order is archive-first: the intent's own example is "the ETH balance
  // of 0xd8dA…6045 at block 23000000" — a HISTORICAL read. publicnode began
  // paywalling archive state (error -32602 "Archive requests require a
  // personal token", verified live 2026-12-28), and arbitrum deep history is
  // refused by arb1.arbitrum.io and most free endpoints ("missing trie node
  // … is not available", verified live 2026-12-29). Arbitrum leads with FOUR
  // independently verified keyless archive endpoints (sentio, nodies,
  // blastapi, thirdweb) — thirdweb alone was throttled from serverless
  // egress, so no single provider carries the read; eth/polygon verified
  // archive reads (flashbots, cloudflare-eth, eth.drpc.org; polygon drpc +
  // thirdweb) lead their lists and publicnode serves as the last-resort
  // fallback.
  ethereum: { rpcs: ["https://rpc.flashbots.net", "https://cloudflare-eth.com", "https://1.rpc.thirdweb.com", "https://eth.drpc.org", "https://ethereum-rpc.publicnode.com"], label: "Ethereum", keywords: ["ethereum", "eth", "mainnet"] },
  polygon: { rpcs: ["https://137.rpc.thirdweb.com", "https://polygon.drpc.org", "https://polygon-bor-rpc.publicnode.com"], label: "Polygon PoS", keywords: ["polygon", "matic", "polygon pos"] },
  arbitrum: { rpcs: ["https://arbitrum-one.rpc.sentio.xyz", "https://arbitrum-one-public.nodies.app", "https://arbitrum-one.public.blastapi.io", "https://42161.rpc.thirdweb.com"], label: "Arbitrum One", keywords: ["arbitrum", "arb"] },
  base: { rpcs: ["https://base.drpc.org", "https://base-rpc.publicnode.com"], label: "Base", keywords: ["base"] },
  bsc: { rpcs: ["https://bsc-rpc.publicnode.com", "https://bsc.drpc.org"], label: "BNB Smart Chain", keywords: ["bsc", "bnb chain", "bnb smart chain", "binance chain"] },
  optimism: { rpcs: ["https://optimism.drpc.org", "https://optimism-rpc.publicnode.com"], label: "OP Mainnet", keywords: ["optimism", "op mainnet"] },
};

/** ONCHAIN_METRIC_VERIFY_GENERAL's on-chain enum: only these three. */
const METRIC_CHAINS = new Set(["ethereum", "polygon", "arbitrum"]);

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
const TXHASH_RE = /^0x[a-fA-F0-9]{64}$/;
const ENS_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

const ENS_REGISTRY = "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e";
const SEL_RESOLVER = "0x0178b8bf"; // resolver(bytes32)
const SEL_ADDR = "0x3b3b57de"; // addr(bytes32)
const SEL_SYMBOL = "0x95d89b41"; // symbol()
const SEL_DECIMALS = "0x313ce567"; // decimals()
const SEL_TOTAL_SUPPLY = "0x18160ddd"; // totalSupply()
const SEL_BALANCE_OF = "0x70a08231"; // balanceOf(address)

interface OnchainAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "ok" | "chain_not_supported" | "chain_not_identified" | "address_not_identified" | "token_not_identified" | "tx_not_identified" | "upstream_error";
  slug: string;
  intent_served: string | null;
  chain: string | null;
  chain_label: string | null;
  address: string | null;
  ens_name: string | null;
  ens_resolved_address: string | null;
  block: number | null;
  block_tag: string | null;
  balance: number | null;
  balance_gwei: number | null;
  balance_wei: string | null;
  tx_count: number | null;
  token_query: string | null;
  token_symbol: string | null;
  token_address: string | null;
  token_decimals: number | null;
  total_supply: number | null;
  tx_hash: string | null;
  status: "confirmed" | "reverted" | "pending" | "not_found" | null;
  from: string | null;
  to: string | null;
  block_number: number | null;
  value_eth: number | null;
  metric: string | null;
  source: string;
  retrieved_at: string;
  as_of: string | null;
  answer: string | null;
  confidence: number;
  reason: string;
}

function blank(): OnchainAnswer {
  return {
    available: false,
    verified: false,
    label: "chain read",
    verdict: "ok",
    slug: "nightshift-onchain-state",
    intent_served: null,
    chain: null,
    chain_label: null,
    address: null,
    ens_name: null,
    ens_resolved_address: null,
    block: null,
    block_tag: null,
    balance: null,
    balance_gwei: null,
    balance_wei: null,
    tx_count: null,
    token_query: null,
    token_symbol: null,
    token_address: null,
    token_decimals: null,
    total_supply: null,
    tx_hash: null,
    status: null,
    from: null,
    to: null,
    block_number: null,
    value_eth: null,
    metric: null,
    source: "chain JSON-RPC via keyless public endpoints (sentio, nodies, blastapi, thirdweb multichain archive, flashbots, cloudflare-eth, drpc, publicnode)",
    retrieved_at: new Date().toISOString(),
    as_of: null,
    answer: null,
    confidence: 0,
    reason: "",
  };
}

const LABELS: Record<OnchainAnswer["verdict"], string> = {
  ok: "verified chain read",
  chain_not_supported: "chain not supported",
  chain_not_identified: "chain not identified",
  address_not_identified: "address not identified",
  token_not_identified: "token not identified",
  tx_not_identified: "tx hash not identified",
  upstream_error: "upstream error",
};

function finish(partial: Partial<OnchainAnswer>): OnchainAnswer {
  const out = { ...blank(), ...partial };
  if (out.as_of == null) out.as_of = out.retrieved_at;
  if (out.verdict === "ok" && out.status === "not_found") out.label = "not found";
  else out.label = LABELS[out.verdict] ?? out.verdict;
  if (!out.answer && out.reason) out.answer = out.reason;
  return out;
}

/* ---------- hex/ABI helpers (hand-rolled; eth_call returns 0x-hex words) ---------- */

function decodeString(hexdata: string): string | null {
  if (!hexdata || hexdata === "0x" || hexdata.length < 130) return null;
  try {
    const length = parseInt(hexdata.slice(66, 130), 16);
    if (length <= 0 || length > 256) return null;
    return Buffer.from(hexdata.slice(130, 130 + 2 * length), "hex").toString("utf8");
  } catch {
    return null;
  }
}

function decodeUint(hexdata: string): bigint | null {
  if (!hexdata || hexdata === "0x") return null;
  try {
    return BigInt(hexdata);
  } catch {
    return null;
  }
}

function decodeAddress(hexdata: string): string | null {
  if (!hexdata || hexdata.length < 42) return null;
  const tail = hexdata.slice(-40);
  if (/^0{40}$/.test(tail)) return null; // resolver/addr returning zero = unresolved
  return `0x${tail}`;
}

function padAddress(address: string): string {
  return address.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

function hexBlock(block: number): string {
  return `0x${BigInt(block).toString(16)}`;
}

const WHOLE = (wei: bigint, decimals: number) => roundNum(Number(wei) / 10 ** decimals);

/** First endpoint in the chain's list that ANSWERS wins — a JSON null result
 *  is a valid answer (an honest not_found), not a failure, so it settles the
 *  race. Up to four endpoints race. Deep-history state reads the whole list
 *  refuses produce an archive-flavoured error the catch blocks render
 *  honestly. */
async function any<T>(rpcs: string[], method: string, params: unknown[], call: RpcFn, timeoutMs = 8_000): Promise<T> {
  const attempts = rpcs.slice(0, 4).map(async (url) => ({ value: (await call(url, method, params, timeoutMs)) as T, url }));
  const winner = await Promise.any(attempts).catch((agg: AggregateError) => {
    const msgs = (agg.errors ?? []).map((e) => (e instanceof Error ? e.message : String(e)));
    throw new Error(msgs.join(" | ") || `all ${rpcs.length} keyless endpoints failed ${method}`);
  });
  return winner.value;
}

/** Deep-history reads are paywalled on most public nodes; when every
 *  endpoint refuses with an archive-flavoured error, the answer says exactly
 *  that instead of dressing the failure up as an outage. */
function isArchiveRefusal(message: string): boolean {
  return /archive|pruned|changesets|revert to block|missing trie node|not available/i.test(message);
}

/* ---------- question parsing ---------- */

function detectChain(text: string, stated: string): { key: string; label: string } | null {
  const s = stated.toLowerCase().trim();
  if (s) {
    if (CHAINS[s]) return { key: s, label: CHAINS[s].label };
    const hit = Object.entries(CHAINS).find(
      ([, def]) => def.label.toLowerCase() === s || def.keywords.some((k) => new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(s)),
    );
    if (hit) return { key: hit[0], label: hit[1].label };
  }
  const lower = text.toLowerCase();
  for (const [key, def] of Object.entries(CHAINS)) {
    if (def.keywords.some((kw) => new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower))) return { key, label: def.label };
  }
  return null;
}

const CHAIN_WORDS = new Set(Object.values(CHAINS).flatMap((d) => d.keywords));
const TOKEN_STOPWORDS = new Set([
  "balance", "of", "the", "on", "in", "for", "token", "total", "supply", "what", "is", "how", "much", "many",
  "address", "wallet", "chain", "right", "now", "current", "currently", "please", "show", "me", "at", "block",
  "and", "a", "holds", "holding", "has", "eth", "polygon", "matic", "arbitrum", "arb", "bsc", "bnb", "optimism", "op",
]);

/** Pull a token reference out of the free text: a contract address, or the
 *  first word that could be a symbol (never a chain word or filler). */
function extractTokenText(text: string): string | null {
  const contract = /0x[a-fA-F0-9]{40}/.exec(text);
  if (contract) return contract[0];
  const words = text.toLowerCase().split(/[^a-z0-9₮]+/).filter(Boolean);
  for (const w of words) {
    if (w.length < 2 || TOKEN_STOPWORDS.has(w)) continue;
    return w;
  }
  return null;
}

/* ---------- per-intent readers ---------- */

async function readMetric(
  key: string,
  def: ChainDef,
  address: string,
  block: number | null,
  metric: "balance" | "tx_count",
  call: RpcFn,
): Promise<Partial<OnchainAnswer>> {
  const tag = block !== null ? hexBlock(block) : "latest";
  const weiHex = (await any<string>(def.rpcs, "eth_getBalance", [address, tag], call)) as string;
  const wei = decodeUint(weiHex ?? "");
  if (wei === null) throw new Error(`eth_getBalance returned no numeric balance (${String(weiHex).slice(0, 40)})`);
  const txCountHex = (await any<string>(def.rpcs, "eth_getTransactionCount", [address, tag], call)) as string;
  const txCount = decodeUint(txCountHex ?? "");
  const gwei = roundNum(Number(wei) / 1e9);
  const whole = WHOLE(wei, 18);
  const atText = block !== null ? `block ${block}` : "the latest block";
  if (metric === "tx_count") {
    const n = txCount !== null ? Number(txCount) : null;
    return {
      available: true, verified: n !== null, verdict: "ok", intent_served: "ONCHAIN_METRIC_VERIFY_GENERAL",
      chain: key, chain_label: def.label, address, block, block_tag: tag === "latest" ? "latest" : tag,
      balance: whole, balance_gwei: gwei, balance_wei: wei.toString(), tx_count: n, metric,
      confidence: n !== null ? 0.97 : 0.9,
      reason: `eth_getTransactionCount for ${address} on ${def.label} at ${atText} read live from the public RPC: ${n ?? "no value"} outgoing transaction(s)${n !== null ? `. Balance at the same block: ${whole} (native units), ${gwei} gwei.` : ""}`,
      answer: `${address} on ${def.label} has ${n ?? "an unreadable count of"} outgoing transaction(s) at ${atText}.`,
    };
  }
  return {
    available: true, verified: true, verdict: "ok", intent_served: "ONCHAIN_METRIC_VERIFY_GENERAL",
    chain: key, chain_label: def.label, address, block, block_tag: tag === "latest" ? "latest" : tag,
    balance: whole, balance_gwei: gwei, balance_wei: wei.toString(), tx_count: txCount !== null ? Number(txCount) : null, metric,
    confidence: 0.97,
    reason: `eth_getBalance for ${address} on ${def.label} at ${atText} read live from the public RPC: ${wei.toString()} wei = ${whole} (native units) = ${gwei} gwei${txCount !== null ? `; ${Number(txCount)} outgoing transaction(s) at the same block` : ""}.`,
    answer: `${address} holds ${whole} native units (${gwei} gwei) on ${def.label} at ${atText}.`,
  };
}

async function readSupply(key: string, def: ChainDef, token: TokenEntry, call: RpcFn): Promise<Partial<OnchainAnswer>> {
  const supplyRaw = decodeUint((await any<string>(def.rpcs, "eth_call", [{ to: token.address, data: SEL_TOTAL_SUPPLY }, "latest"], call)) as string);
  const decRaw = decodeUint((await any<string>(def.rpcs, "eth_call", [{ to: token.address, data: SEL_DECIMALS }, "latest"], call)) as string);
  const symRaw = decodeString((await any<string>(def.rpcs, "eth_call", [{ to: token.address, data: SEL_SYMBOL }, "latest"], call)) as string);
  if (supplyRaw === null || decRaw === null) throw new Error("totalSupply() or decimals() returned no value");
  const decimals = Number(decRaw);
  const supply = roundNum(Number(supplyRaw) / 10 ** decimals);
  // The contract's own symbol() wins over the map label.
  const symbol = symRaw ?? token.symbol;
  return {
    available: true, verified: true, verdict: "ok", intent_served: "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL",
    chain: key, chain_label: def.label, token_query: token.symbol, token_symbol: symbol,
    token_address: token.address, token_decimals: decimals, total_supply: supply, confidence: 0.97,
    reason: `totalSupply() and decimals() read live from ${symbol} (${token.address}) on ${def.label}: ${supplyRaw.toString()} raw units / 10^${decimals} = ${supply} whole tokens.`,
    answer: `${symbol} on ${def.label} has a total supply of ${supply} whole tokens (decimals ${decimals}, read live from the token contract).`,
  };
}

async function readTx(key: string, def: ChainDef, hash: string, call: RpcFn): Promise<Partial<OnchainAnswer>> {
  const tx = (await any<Record<string, unknown> | null>(def.rpcs, "eth_getTransactionByHash", [hash], call)) as Record<string, unknown> | null;
  if (!tx) {
    return {
      available: true, verified: false, verdict: "ok", intent_served: "ONCHAIN_TX_LOOKUP_GENERAL",
      chain: key, chain_label: def.label, tx_hash: hash, status: "not_found", confidence: 0.85,
      reason: `eth_getTransactionByHash returned null on ${def.label}'s public RPC: no transaction exists at ${hash} (or it has not propagated).`,
      answer: `No transaction found at ${hash} on ${def.label}.`,
    };
  }
  const receipt = (await any<Record<string, unknown> | null>(def.rpcs, "eth_getTransactionReceipt", [hash], call)) as Record<string, unknown> | null;
  let status: "confirmed" | "reverted" | "pending";
  if (!receipt) status = "pending";
  else if (String(receipt.status ?? "").toLowerCase() === "0x1") status = "confirmed";
  else if (String(receipt.status ?? "").toLowerCase() === "0x0") status = "reverted";
  else status = "pending";
  const blockHex = typeof tx.blockNumber === "string" ? tx.blockNumber : null;
  const valueHex = typeof tx.value === "string" ? tx.value : null;
  const blockNumber = blockHex && decodeUint(blockHex) !== null ? Number(decodeUint(blockHex as string)) : null;
  const valueEth = valueHex && decodeUint(valueHex) !== null ? roundNum(Number(decodeUint(valueHex as string)) / 1e18) : null;
  return {
    available: true, verified: blockNumber !== null, verdict: "ok", intent_served: "ONCHAIN_TX_LOOKUP_GENERAL",
    chain: key, chain_label: def.label, tx_hash: hash, status, from: (tx.from as string) ?? null,
    to: (tx.to as string) ?? null, block_number: blockNumber, value_eth: valueEth,
    confidence: status === "pending" ? 0.8 : 0.97,
    reason: `Transaction ${hash} read live from ${def.label}'s public RPC: status ${status}${blockNumber !== null ? `, mined in block ${blockNumber}` : ""}${valueEth !== null ? `, value ${valueEth} (native units)` : ""}, from ${String(tx.from ?? "unknown")} to ${String(tx.to ?? "contract creation")}.`,
    answer: `Transaction ${hash} on ${def.label}: ${status}${blockNumber !== null ? ` in block ${blockNumber}` : ""}${valueEth !== null ? `, value ${valueEth}` : ""}.`,
  };
}

async function resolveEns(name: string, call: RpcFn): Promise<string | null> {
  const eth = CHAINS.ethereum;
  const node = namehash(name.toLowerCase().trim());
  const resolverHex = decodeAddress((await any<string>(eth.rpcs, "eth_call", [{ to: ENS_REGISTRY, data: SEL_RESOLVER + node.slice(2) }, "latest"], call)) as string);
  if (!resolverHex) return null;
  return decodeAddress((await any<string>(eth.rpcs, "eth_call", [{ to: resolverHex, data: SEL_ADDR + node.slice(2) }, "latest"], call)) as string);
}

/* ---------- dispatch ---------- */

const INTENT_ALIASES: Record<string, string> = {
  onchain_metric_verify: "metric",
  onchain_metric_verify_general: "metric",
  token_total_supply_verify: "supply",
  token_total_supply_verify_general: "supply",
  onchain_tx_lookup: "tx",
  onchain_tx_lookup_general: "tx",
  wallet_balance_check: "wallet",
};

export type OnchainParams = {
  intent: string;
  address: string;
  block: string;
  chain: string;
  metric: string;
  token: string;
  tx_hash: string;
  query: string;
};

async function serve(p: OnchainParams, call: RpcFn = (url, method, params, timeoutMs) => rpc(url, method, params, timeoutMs)): Promise<OnchainAnswer> {
  const text = `${p.query} ${p.token} ${p.chain} ${p.address} ${p.tx_hash}`.trim();

  const intentRaw = p.intent ? INTENT_ALIASES[p.intent.toLowerCase().replace(/\s+/g, "_")] : "";
  // ||, not ??: an absent p.intent yields intentRaw === "" and ?? would keep
  // it, shadowing the param-based dispatch (a structured tx_hash could never
  // reach the tx branch — live-observed 2026-12-26).
  const intent =
    intentRaw ||
    (p.tx_hash ? "tx" : p.address && p.block !== "" ? "metric" : p.token && !p.address ? "supply" : p.address ? "wallet" : p.token ? "supply" : "");

  const chain = detectChain(text, p.chain);

  if (intent === "tx") {
    const hash = p.tx_hash.trim();
    if (!TXHASH_RE.test(hash)) {
      return finish({ verdict: "tx_not_identified", intent_served: "ONCHAIN_TX_LOOKUP_GENERAL", confidence: 0.01, chain: chain?.key ?? null, chain_label: chain?.label ?? null, tx_hash: hash || null, reason: `The question carries no 0x-prefixed 64-hex transaction hash${hash ? ` (got "${hash.slice(0, 66)}")` : ""}; nothing is guessed.` });
    }
    if (!chain) {
      return finish({ verdict: "chain_not_identified", intent_served: "ONCHAIN_TX_LOOKUP_GENERAL", confidence: 0.01, tx_hash: hash, reason: `A transaction hash was given but no chain the miner supports (ethereum, polygon, arbitrum, base, bsc, optimism) is named; a hash cannot be looked up without its chain, and no default is guessed.` });
    }
    try {
      return finish(await readTx(chain.key, CHAINS[chain.key], hash, call));
    } catch (err) {
      return finish({ verdict: "upstream_error", intent_served: "ONCHAIN_TX_LOOKUP_GENERAL", chain: chain.key, chain_label: chain.label, tx_hash: hash, confidence: 0, reason: isArchiveRefusal(err instanceof Error ? err.message : String(err))
        ? `Deep-history state read refused by every keyless endpoint (archive access is paywalled on public nodes); latest reads stay served, and no historical value is guessed.`
        : `RPC read failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed from a failed read.` });
    }
  }

  if (intent === "metric") {
    if (!chain || !METRIC_CHAINS.has(chain.key)) {
      return finish({ verdict: "chain_not_supported", intent_served: "ONCHAIN_METRIC_VERIFY_GENERAL", confidence: 0.01, chain: chain?.key ?? null, chain_label: chain?.label ?? null, address: ADDRESS_RE.test(p.address) ? p.address.toLowerCase() : null, block: p.block ? Number(p.block) : null, metric: p.metric || "balance", reason: `ONCHAIN_METRIC_VERIFY's on-chain enum covers ethereum, polygon and arbitrum only${chain ? `; "${chain.label}" is outside it` : "; no chain named"}; the question is not answered with a guess.` });
    }
    const address = p.address.trim().toLowerCase();
    if (!ADDRESS_RE.test(address)) {
      return finish({ verdict: "address_not_identified", intent_served: "ONCHAIN_METRIC_VERIFY_GENERAL", confidence: 0.01, chain: chain.key, chain_label: chain.label, address: address || null, block: p.block ? Number(p.block) : null, reason: `No 0x-prefixed 20-byte wallet address in the question${address ? ` ("${address.slice(0, 40)}" is not one)` : ""}; nothing is guessed.` });
    }
    let block: number | null = null;
    if (p.block.trim()) {
      const n = Number(p.block);
      block = Number.isInteger(n) && n >= 0 && n <= 1_000_000_000_000 ? n : null;
    }
    const metric = p.metric.toLowerCase() === "tx_count" ? "tx_count" : "balance";
    try {
      return finish(await readMetric(chain.key, CHAINS[chain.key], address, block, metric, call));
    } catch (err) {
      return finish({ verdict: "upstream_error", intent_served: "ONCHAIN_METRIC_VERIFY_GENERAL", chain: chain.key, chain_label: chain.label, address, block, metric, confidence: 0, reason: isArchiveRefusal(err instanceof Error ? err.message : String(err))
        ? `Deep-history state read refused by every keyless endpoint (archive access is paywalled on public nodes); latest reads stay served, and no historical value is guessed.`
        : `RPC read failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed from a failed read.` });
    }
  }

  if (intent === "supply") {
    if (!chain) {
      return finish({ verdict: "chain_not_identified", intent_served: "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL", confidence: 0.01, token_query: p.token || null, reason: `A token was named but no chain the miner supports (ethereum, polygon, arbitrum, base, bsc, optimism) is named with it; the same symbol is different contracts on different chains, so no chain means no read.` });
    }
    const ref = (p.token || extractTokenText(text) || "").trim();
    if (!ref) {
      return finish({ verdict: "token_not_identified", intent_served: "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL", confidence: 0.01, chain: chain.key, chain_label: chain.label, reason: `No token symbol or contract address in the question; nothing is guessed.` });
    }
    const contract = /0x[a-fA-F0-9]{40}/i.exec(ref);
    const entry = contract ? { symbol: "(contract)", address: contract[0], decimals: 18 } : lookupToken(chain.key, ref);
    if (!entry) {
      return finish({ verdict: "token_not_identified", intent_served: "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL", confidence: 0.01, chain: chain.key, chain_label: chain.label, token_query: ref, reason: `"${ref.slice(0, 40)}" does not resolve to a contract address or to a verified token on ${chain.label} (the map only carries contracts whose symbol() and decimals() answered live); a supply is never read from a guessed address.` });
    }
    try {
      return finish(await readSupply(chain.key, CHAINS[chain.key], entry, call));
    } catch (err) {
      return finish({ verdict: "upstream_error", intent_served: "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL", chain: chain.key, chain_label: chain.label, token_query: ref, token_address: entry.address, confidence: 0, reason: isArchiveRefusal(err instanceof Error ? err.message : String(err))
        ? `Deep-history state read refused by every keyless endpoint (archive access is paywalled on public nodes); latest reads stay served, and no historical value is guessed.`
        : `RPC read failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed from a failed read.` });
    }
  }

  // wallet
  if (!chain) {
    return finish({ verdict: "chain_not_identified", intent_served: "WALLET_BALANCE_CHECK_GENERAL", confidence: 0.01, address: p.address || null, reason: `A wallet balance was asked for but no supported chain is named; a bare 0x address exists on many chains with different balances on each, so no chain means no balance — no default is guessed.` });
  }
  const def = CHAINS[chain.key];
  const rawAddress = p.address.trim();
  const ensName = rawAddress && ENS_RE.test(rawAddress) && !ADDRESS_RE.test(rawAddress) ? rawAddress.toLowerCase() : null;
  let address = ADDRESS_RE.test(rawAddress) ? rawAddress.toLowerCase() : null;
  if (!address && ensName) {
    try {
      const resolved = await resolveEns(ensName, call);
      if (resolved) address = resolved;
    } catch {
      // honest fall-through: unresolved ENS below
    }
  }
  if (!address) {
    return finish({ verdict: "address_not_identified", intent_served: "WALLET_BALANCE_CHECK_GENERAL", confidence: 0.01, chain: chain.key, chain_label: chain.label, ens_name: ensName, ens_resolved_address: null, address: rawAddress || null, reason: ensName ? `ENS name "${ensName}" does not resolve through the mainnet registry/resolver (read live); no balance is guessed for an unresolved name.` : `No 0x-prefixed 20-byte wallet address in the question${rawAddress ? ` ("${rawAddress.slice(0, 40)}" is not one)` : ""}; nothing is guessed.` });
  }
  // Token detection runs on the question MINUS the holder address and ENS
  // name — otherwise the holder's own hex leaks in as a "token contract" and
  // a native-balance read becomes a balanceOf() on an address, or an ENS name
  // becomes a fake symbol.
  const textNoHolder = text.toLowerCase().replace(rawAddress.toLowerCase(), "");
  const tokenRef = (p.token || extractTokenText(textNoHolder) || "").trim();
  const wantsToken = tokenRef && !CHAIN_WORDS.has(tokenRef.toLowerCase()) && tokenRef.toLowerCase() !== "native";
  if (wantsToken) {
    const contract = /0x[a-fA-F0-9]{40}/i.exec(tokenRef);
    const entry = contract ? { symbol: "(contract)", address: contract[0], decimals: 18 } : lookupToken(chain.key, tokenRef);
    if (!entry) {
      return finish({ verdict: "token_not_identified", intent_served: "WALLET_BALANCE_CHECK_GENERAL", confidence: 0.01, chain: chain.key, chain_label: chain.label, address, ens_name: ensName, ens_resolved_address: address !== rawAddress.toLowerCase() ? address : null, token_query: tokenRef, reason: `"${tokenRef.slice(0, 40)}" does not resolve to a contract address or a verified token on ${chain.label}; no balance is read from a guessed contract.` });
    }
    try {
      const raw = await cached(`onchain:tokbal:${chain.key}:${entry.address}:${address}`, 60_000, async () => decodeUint((await any<string>(def.rpcs, "eth_call", [{ to: entry.address, data: SEL_BALANCE_OF + padAddress(address) }, "latest"], call)) as string));
      if (raw === null) throw new Error("balanceOf() returned no value");
      const decRaw = await cached(`onchain:dec:${chain.key}:${entry.address}`, 300_000, async () => decodeUint((await any<string>(def.rpcs, "eth_call", [{ to: entry.address, data: SEL_DECIMALS }, "latest"], call)) as string));
      const decimals = decRaw !== null ? Number(decRaw) : entry.decimals;
      const balance = WHOLE(raw, decimals);
      const symRaw = await cached(`onchain:sym:${chain.key}:${entry.address}`, 300_000, async () => decodeString((await any<string>(def.rpcs, "eth_call", [{ to: entry.address, data: SEL_SYMBOL }, "latest"], call)) as string));
      const symbol = symRaw ?? entry.symbol;
      return finish({ available: true, verified: true, verdict: "ok", intent_served: "WALLET_BALANCE_CHECK_GENERAL", chain: chain.key, chain_label: chain.label, address, ens_name: ensName, ens_resolved_address: address !== rawAddress.toLowerCase() ? address : null, token_query: tokenRef, token_symbol: symbol, token_address: entry.address, token_decimals: decimals, balance, confidence: 0.97, reason: `balanceOf(${address}) on ${symbol} (${entry.address}) on ${def.label} read live: ${raw.toString()} raw / 10^${decimals} = ${balance} ${symbol}.`, answer: `${address}${ensName ? ` (${ensName})` : ""} holds ${balance} ${symbol} on ${def.label}.` });
    } catch (err) {
      return finish({ verdict: "upstream_error", intent_served: "WALLET_BALANCE_CHECK_GENERAL", chain: chain.key, chain_label: chain.label, address, token_query: tokenRef, confidence: 0, reason: isArchiveRefusal(err instanceof Error ? err.message : String(err))
        ? `Deep-history state read refused by every keyless endpoint (archive access is paywalled on public nodes); latest reads stay served, and no historical value is guessed.`
        : `RPC read failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed from a failed read.` });
    }
  }
  try {
    const weiHex = await cached(`onchain:bal:${chain.key}:${address}:latest`, 60_000, async () => (await any<string>(def.rpcs, "eth_getBalance", [address, "latest"], call)) as string);
    const wei = decodeUint(weiHex ?? "");
    if (wei === null) throw new Error("eth_getBalance returned no numeric balance");
    const whole = WHOLE(wei, 18);
    const gwei = roundNum(Number(wei) / 1e9);
    return finish({ available: true, verified: true, verdict: "ok", intent_served: "WALLET_BALANCE_CHECK_GENERAL", chain: chain.key, chain_label: chain.label, address, ens_name: ensName, ens_resolved_address: ensName && address !== rawAddress.toLowerCase() ? address : null, balance: whole, balance_gwei: gwei, balance_wei: wei.toString(), block_tag: "latest", confidence: 0.97, reason: `eth_getBalance for ${address}${ensName ? ` (ENS "${ensName}" resolved live through the mainnet registry)` : ""} on ${def.label}: ${wei.toString()} wei = ${whole} (native units) = ${gwei} gwei.`, answer: `${address}${ensName ? ` (${ensName})` : ""} holds ${whole} native units (${gwei} gwei) on ${def.label}.` });
  } catch (err) {
    return finish({ verdict: "upstream_error", intent_served: "WALLET_BALANCE_CHECK_GENERAL", chain: chain.key, chain_label: chain.label, address, ens_name: ensName, confidence: 0, reason: isArchiveRefusal(err instanceof Error ? err.message : String(err))
        ? `Deep-history state read refused by every keyless endpoint (archive access is paywalled on public nodes); latest reads stay served, and no historical value is guessed.`
        : `RPC read failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed from a failed read.` });
  }
}

export async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const p: OnchainParams = {
    intent: param(url, ["intent"]),
    address: (param(url, ["address", "wallet", "account"]) || "").trim() || (param(url, ["query", "q"])?.match(/0x[a-fA-F0-9]{40}/)?.[0] ?? ""),
    block: param(url, ["block", "block_number"]),
    chain: param(url, ["chain", "network"]),
    metric: param(url, ["metric"]),
    token: param(url, ["token", "symbol"]),
    tx_hash: (param(url, ["tx_hash", "txhash", "hash", "tx"]) || "").trim() || (param(url, ["query", "q"])?.match(/0x[a-fA-F0-9]{64}/)?.[0] ?? ""),
    query: param(url, ["query", "q"]),
  };
  const out = await serve(p);
  return NextResponse.json(out, { headers: jsonHeaders(10, 60) });
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute(
  {
    slug: "nightshift-onchain-state",
    minerId: 0, // assigned at registration (registration pending faucet gas)
    intents: ["ONCHAIN_METRIC_VERIFY_GENERAL", "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL", "ONCHAIN_TX_LOOKUP_GENERAL", "WALLET_BALANCE_CHECK_GENERAL"],
  },
  handle
);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);
/** Hermetic test seam: the dispatch plus the injectable-RPC serve(). */
export const __onchainInternalsForTests = { serve, decodeString, decodeUint, decodeAddress, INTENT_ALIASES };
