/**
 * Telegraph integration module.
 *
 * Implements the OFFICIAL flow documented at anjoman.ai/docs/using/x402-inference
 * ("Pay per Request (x402)", updated 2026-11-01):
 *
 *   1. Discovery is free:   GET /api/miners, GET /engine/v1/intents
 *   2. Inference is paid:   POST /engine/v1/ask  →  HTTP 402 carrying
 *      PAYMENT-REQUIRED (base64 challenge). The CHALLENGE is authoritative for
 *      x402Version, accepts[].{scheme, network, asset, amount (6-decimal USDC
 *      units), payTo, maxTimeoutSeconds, extra {name, version}}. The response
 *      BODY is only a human summary (a bare price, no asset or amount) and must
 *      never be the basis of a payment. Network eip155:11155111 (Ethereum
 *      Sepolia); the asset is the Telegraph test token, which is NOT one of
 *      the x402 library's built-in default assets.
 *      The engine also exposes the per-miner route POST /engine/v1/ask/{miner}
 *      (askMiner): identical x402 flow, but the ask is pinned to ONE miner —
 *      what a caller needs when it must be answered BY that miner (the Doctor).
 *   3. Pay & retry: sign the challenge with the x402 client library
 *      (@x402/fetch + @x402/evm, EIP-712 exact scheme) and retry the identical
 *      request with PAYMENT-SIGNATURE. The node verifies via its facilitator
 *      before calling the miner. The node may also offer scheme "escrow"
 *      (Telegraph escrow balance); the installed @x402/* client has no escrow
 *      scheme network client, so the Terminal implements that rail separately
 *      by signing the challenge's extra.message and sending X-PAYMENT.
 *   4. On 200: the body carries `signal_hash` and cost; the response carries
 *      PAYMENT-RESPONSE (settlement proof) and X-TELEGRAPH-RECEIPT (base64 JSON
 *      receipt; key on `receipt_hash`, NOT `tx_hash`, which may be batched).
 *   5. Verification: GET /engine/v1/signal/{signal_hash} returns the recorded
 *      signal and the result behind it; we compare it against the answer we got.
 *
 * Requirements: Node 20+ (WebCrypto), a wallet private key whose address holds
 * the Telegraph test token ON ETHEREUM SEPOLIA (mint per the documented test
 * token in the node's challenge). A key without that balance produces a bare
 * 402 at verify time: nothing settles and the request is not re-sent. No API
 * key or account exists — the 402 flow IS the authentication. There is
 * deliberately no fake/offline path that returns a purchase, miner answer,
 * ranking, verification or transaction.
 */

import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { privateKeyToAccount } from "viem/accounts";
import type { TelegraphAnswer, TelegraphReceipt } from "@/lib/engine/types";
import { rpcForChainId } from "@/lib/chain/rpc";
import { normalizedEvmPrivateKey } from "@/lib/chain/keys";

export const DEFAULT_NODE_URL = "https://devnode.telegraphprotocol.com";

export class TelegraphBlockedError extends Error {
  readonly missingEnvKeys: string[];
  constructor(message: string, missingEnvKeys: string[] = []) {
    super(message);
    this.name = "TelegraphBlockedError";
    this.missingEnvKeys = missingEnvKeys;
  }
}

/**
 * Thrown when a PAID request delivers 200 but without the signal hash or
 * receipt needed to verify and account it. Payment may have settled, so the
 * engine must never re-send such a request (double-charge protection).
 */
export class TelegraphResponseIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TelegraphResponseIntegrityError";
  }
}

/** Thrown when the challenge price exceeds the task's remaining budget. No payment was signed. */
export class TelegraphBudgetExceededError extends Error {
  readonly requestedUsdCents: number;
  readonly availableUsdCents: number;
  constructor(requestedUsdCents: number, availableUsdCents: number) {
    super(
      `Telegraph asks $${(requestedUsdCents / 100).toFixed(2)} but only $${(
        availableUsdCents / 100
      ).toFixed(2)} remains of this task's spending limit`,
    );
    this.name = "TelegraphBudgetExceededError";
    this.requestedUsdCents = requestedUsdCents;
    this.availableUsdCents = availableUsdCents;
  }
}

export function telegraphNodeUrl(): string {
  return (process.env.TELEGRAPH_NODE_URL || DEFAULT_NODE_URL).replace(/\/+$/, "");
}

/**
 * Every server→node call goes through this fetch. The node's edge (Cloudflare)
 * answers a PAID POST whose HTTP client sends no User-Agent (Node's undici
 * default) with a bare 402 even when the signature is valid — observed live on
 * 2026-11-22: the identical challenge/signature flow settles once a UA is
 * present, while the unpaid probe succeeds either way. The UA here identifies
 * this client honestly; nothing about the request pretends to be a browser.
 */
const TELEGRAPH_UA = "NIGHTSHIFT/1.0 (Telegraph x402 client)";

/**
 * Every server→node call is time-bounded. A node that silently stops
 * answering must fail the step with a clean error — an unbounded fetch would
 * hang until the function's execution window kills it, leaving the task stuck
 * in "executing" forever with no event and no error.
 */
const NODE_CALL_TIMEOUT_MS_DEFAULT = 30_000;

export function telegraphFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  // Read per call so the window stays configurable at runtime (tests, ops).
  const signal = init?.signal ?? AbortSignal.timeout(Number(process.env.TELEGRAPH_CALL_TIMEOUT_MS ?? 30_000));
  if (input instanceof Request) {
    // wrapFetchWithPayment always hands over a Request with the payment header
    // already set on its headers: add ours there (passing init.headers would
    // REPLACE the Request's headers per fetch spec and strip the payment).
    input.headers.set("User-Agent", TELEGRAPH_UA);
    return fetch(input, { ...init, signal });
  }
  const headers = new Headers(init?.headers);
  headers.set("User-Agent", TELEGRAPH_UA);
  return fetch(input, { ...init, headers, signal });
}

/** Returns the env keys missing for PAID inference. Discovery needs none. */
export function missingPaidCredentials(): string[] {
  return process.env.TELEGRAPH_EVM_PRIVATE_KEY ? [] : ["TELEGRAPH_EVM_PRIVATE_KEY"];
}

export function paidCredentialsConfigured(): boolean {
  return missingPaidCredentials().length === 0;
}

/* ------------------------------------------------------------------ */
/* Free discovery endpoints                                            */
/* ------------------------------------------------------------------ */

export interface MinerSummary {
  id: string;
  name: string;
  kind: string;
  capabilities: string[];
  min_price_usdc?: string;
}

export async function listMiners(intent?: string): Promise<MinerSummary[]> {
  const qs = intent ? `?intent=${encodeURIComponent(intent)}` : "";
  const res = await telegraphFetch(`${telegraphNodeUrl()}/api/miners${qs}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`miners discovery failed: HTTP ${res.status}`);
  return (await res.json()) as MinerSummary[];
}

export interface IntentSummary {
  intent_id: string;
  intent_name: string;
  miner_count: number;
}

export async function listIntents(): Promise<IntentSummary[]> {
  const res = await telegraphFetch(`${telegraphNodeUrl()}/engine/v1/intents`, { cache: "no-store" });
  if (!res.ok) throw new Error(`intents discovery failed: HTTP ${res.status}`);
  const body = (await res.json()) as { intents: IntentSummary[] };
  return body.intents ?? [];
}

/* ------------------------------------------------------------------ */
/* Paid inference (x402)                                               */
/* ------------------------------------------------------------------ */

/** One accepted payment option from the node's x402 v2 challenge. */
export interface TelegraphChallengeAccept {
  scheme: string;
  network: string;
  asset?: string;
  amount?: string; // 6-decimal USDC units, e.g. "10000" = $0.01
  price?: string; // body summaries only; NOT sufficient to sign
  payTo?: string;
  maxTimeoutSeconds?: number;
  extra?: Record<string, unknown>;
}

/** Decoded PAYMENT-REQUIRED challenge. The header version is the authoritative contract. */
export interface TelegraphChallenge {
  x402Version?: number;
  error?: string;
  resource?: Record<string, unknown>;
  accepts: TelegraphChallengeAccept[];
}

/** The Ethereum Sepolia test token accepted by Telegraph escrow. */
export const TELEGRAPH_ESCROW_ASSET = "0xcc194e1a843B658526D0D5C431f670028582Ae17";

/** One escrow option from the same x402 accepts array. */
export interface TelegraphEscrowOffer {
  scheme: "escrow";
  network: string;
  asset: string;
  payTo: string;
  amount: string; // atomic 6-decimal units, read from extra.message
  message: string; // sign this template verbatim after filling placeholders
}

/** Decode the base64 PAYMENT-REQUIRED header. Returns null when unreadable. */
export function decodeChallenge(headerValue: string | null): TelegraphChallenge | null {
  if (!headerValue) return null;
  try {
    return JSON.parse(Buffer.from(headerValue, "base64").toString("utf8")) as TelegraphChallenge;
  } catch {
    return null;
  }
}

/**
 * Network-name forms: the node's own challenges carry CAIP-2 ("eip155:84532")
 * but x402 v1-style backends and docs also use plain names ("base-sepolia").
 * Everything of ours compares and registers in the canonical CAIP-2 form, and
 * the payment client registers every known alias of the approved chain so a
 * v1-named requirement can never silently fail the scheme lookup.
 */
const NETWORK_ALIASES: Record<string, string> = {
  "base-sepolia": "eip155:84532",
  "sepolia": "eip155:11155111",
  "ethereum-sepolia": "eip155:11155111",
};

/** The canonical CAIP-2 form of a network name (v1 aliases collapse into it). */
export function canonicalNetwork(network: string): string {
  const n = network.trim().toLowerCase();
  return NETWORK_ALIASES[n] ?? n;
}

/** Every name the payment client should register for a canonical network. */
export function networkRegistrationNames(canonical: string): string[] {
  const c = canonicalNetwork(canonical);
  const names = [c];
  for (const [alias, target] of Object.entries(NETWORK_ALIASES)) {
    if (target === c) names.push(alias);
  }
  return names;
}

/**
 * The challenge's signable exact-scheme EVM entries, networks canonicalized.
 * A v1-named entry (e.g. "base-sepolia") counts as EVM and collapses to its
 * CAIP-2 form, so rail selection is identical no matter how the node names it.
 */
export function evmExactEntries(a: TelegraphChallenge | null): Array<{
  scheme: string;
  network: string;
  asset?: string;
  payTo?: string;
  amount?: string;
  price?: string;
  extra?: Record<string, unknown>;
}> {
  return (a?.accepts ?? [])
    .filter(
      (x) =>
        x.scheme === "exact" &&
        !!x.network &&
        (x.network.startsWith("eip155:") || NETWORK_ALIASES[x.network.trim().toLowerCase()] !== undefined),
    )
    .map((x) => ({ ...x, scheme: x.scheme as string, network: canonicalNetwork(x.network as string) }));
}

/**
 * The one priceable, signable EVM offer in a challenge: the exact-scheme
 * EIP-155 entry with an amount we can budget against. Telegraph's second
 * option (scheme "escrow" against its escrow balance on-chain) is NOT
 * supported by the installed @x402/* client, so only exact entries qualify.
 */
export function exactEvmOffer(a:
  | TelegraphChallenge
  | null, preferNetwork?: string): { scheme: string; network: string; asset?: string; payTo?: string; amountCents: number } | null {
  const exactEntries = evmExactEntries(a);
  const wanted = preferNetwork ? canonicalNetwork(preferNetwork) : undefined;
  const evm = (wanted ? exactEntries.find((x) => x.network === wanted) : undefined) ?? exactEntries[0];
  if (!evm) { return null; }
  let amountCents: number | null = null;
  if (evm.amount) {
    amountCents = Number(evm.amount) / 10000; // 6-decimal USDC units: 10000 uUSDC = $0.01 = 1 cent
  } else if (evm.price) {
    const parsed = parseFloat(evm.price.replace(/[^0-9.]/g, ""));
    if (Number.isFinite(parsed)) { amountCents = Math.round(parsed * 100); }
  }
  if (amountCents === null || !Number.isFinite(amountCents)) { return null; }
  return { scheme: evm.scheme, network: evm.network, asset: evm.asset, payTo: evm.payTo, amountCents };
}

/**
 * The escrow entry is the rail that can spend the Ethereum Sepolia test
 * token. Its amount is written into extra.message (the challenge's `price` is
 * only a display string), and its asset is the documented test token rather
 * than a field in the entry.
 */
export function escrowEvmOffer(a: TelegraphChallenge | null): TelegraphEscrowOffer | null {
  const escrow = a?.accepts?.find((x) => x.scheme === "escrow" && x.network?.startsWith("eip155:"));
  if (!escrow?.network || !escrow.payTo) return null;
  const message = typeof escrow.extra?.message === "string" ? escrow.extra.message : null;
  const amount = message?.match(/Amount:\s*(\d+)\s*uUSDC/i)?.[1] ?? escrow.amount;
  if (!message || !amount || !/^\d+$/.test(amount)) return null;
  if (canonicalNetwork(escrow.network) !== "eip155:11155111") return null;
  return {
    scheme: "escrow",
    network: escrow.network,
    asset: TELEGRAPH_ESCROW_ASSET,
    payTo: escrow.payTo,
    amount,
    message,
  };
}

interface AskResultBody {
  miner_id?: string;
  miner_name?: string;
  result?: Record<string, unknown>;
  cost_usd?: number;
  signal_hash?: string;
  error?: string;
}

/** Decode the X-TELEGRAPH-RECEIPT header (base64 JSON). */
export function extractReceipt(headers: Headers): TelegraphReceipt | null {
  const raw = headers.get("x-telegraph-receipt");
  if (!raw) return null;
  try {
    return JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as TelegraphReceipt;
  } catch {
    return null;
  }
}

export interface AskOptions {
  query: string;
  /** The intent to pin on a per-miner ask — the node validates canonical
   *  params against it. */
  intent?: string;
  /** Canonical params for the intent (e.g. { name, record_type } for DNS) —
   *  sent NESTED under the ask body's params key, the shape the node's
   *  per-miner route validates (verified live: flat params are ignored). */
  params?: Record<string, unknown>;
  /** Remaining budget in USD cents. The engine refuses to pay more than this. */
  remainingBudgetUsdCents: number;
  /** Fired once, with the offer the engine itself priced from the live challenge. */
  onChallenge?: (info: {
    amountUsdCents: number;
    scheme: string;
    network: string;
    asset?: string;
    payTo?: string;
  }) => void;
}

/** Options for the per-miner ask: the engine is pinned to THIS miner. */
export interface AskMinerOptions extends AskOptions {
  /** The miner under test — the ask goes to POST /engine/v1/ask/{miner}. */
  minerId: string | number;
}

/**
 * Explicit payment-requirement selector. Telegraph's challenge is the
 * authority for network/asset/payTo, but never for our budget: even after
 * scheme, flow and spendControls filtering, the chosen requirement MUST still
 * be the exact scheme's EIP-155 entry that we ourselves priced, and its amount
 * MUST still fit this task's remaining budget. Unrecognized options (the
 * node's scheme "escrow" offer) are refused here, never signed.
 * (Exported for the Terminal's execute path, which pins the signed
 * requirement to the exact offer the user approved; behavior unchanged.)
 */
export function selectTelegraphRequirement(
  accepts: Array<{ scheme?: string; network?: string; asset?: string; payTo?: string; amount?: string; price?: string; extra?: Record<string, unknown> }>,
  offer: { network: string; asset?: string; payTo?: string; amountCents: number; rails?: Array<{ network: string; asset?: string; payTo?: string; amount?: string; amountCents: number }> },
  remainingBudgetUsdCents: number,
): unknown /* x402 PaymentRequirements entry, returned as selected by the core client */ {
  const supported = accepts.filter(
    (a) =>
      a.scheme === "exact" &&
      typeof a.network === "string" &&
      (a.network.startsWith("eip155:") ||
        ["base-sepolia", "sepolia", "ethereum-sepolia"].includes(a.network.trim().toLowerCase())),
  );
  if (supported.length === 0) {
    // Preserve the structure in the message; never attempt an unsupported option.
    throw new Error(
      `Telegraph offered no signable exact-payment option (schemes: ${accepts.map((a) => a.scheme).join(", ")}); refusing to pay through an unimplemented rail`,
    );
  }
  // A rail matches when EVERY approved field matches: canonical network,
  // asset, recipient and atomic amount. With a rail SET approved (the
  // provider's pool alternates rails per request), any ONE of them authorizes
  // the signature; without the set, the single offer decides as before.
  const approvedSet: Array<{ network: string; asset?: string; payTo?: string; amount?: string; amountCents: number }> =
    offer.rails && offer.rails.length > 0 ? offer.rails : [offer];
  const matches = (a: { network?: string; asset?: string; payTo?: string; amount?: string }) =>
    approvedSet.some(
      (r) =>
        canonicalNetwork(a.network ?? "") === canonicalNetwork(r.network) &&
        (!r.asset || a.asset?.toLowerCase() === r.asset.toLowerCase()) &&
        (!r.payTo || a.payTo?.toLowerCase() === r.payTo.toLowerCase()) &&
        (!r.amount || (a.amount !== undefined && Number(a.amount) === Math.round(r.amountCents * 10000))),
    );
  const chosen = supported.find(matches) ?? supported[0];
  if (!matches(chosen)) {
    throw new Error(
      `Telegraph's live challenge drifted from the offer the engine priced (network ${offer.network}, asset ${offer.asset}); refusing to sign an unvetted requirement`,
    );
  }
  // Budget ceiling, checked against the LIVE challenge amount (the network may
  // have re-priced between our probe and this signature). Suffix "¢", never a
  // dollar rounding, so the refused amount stays exact.
  const atomic = chosen.amount;
  if (!atomic || !/^\d+$/.test(atomic)) {
    throw new Error(`Telegraph's challenge carries no exact amount to sign (no atomic amount in the accepted entry)`);
  }
  const cents = Number(atomic) / 10000; // 6-decimal USDC units; 10000 uUSDC = 1 cent
  if (!Number.isFinite(cents) || cents <= 0) {
    throw new Error(`Telegraph's challenge carries an unusable amount (${atomic} atomic units)`);
  }
  if (Math.round(cents) > remainingBudgetUsdCents) {
    throw new TelegraphBudgetExceededError(Math.round(cents), remainingBudgetUsdCents);
  }
  return chosen;
}

/*
 * Best-effort payer funding diagnostic for the documented bare-402 case:
 * a payload that does not verify gets a bare 402 "indistinguishable from
 * having sent no payment at all". The most common verify failure is a payer
 * with no balance of the challenge's token on that chain, so we read the
 * PUBLIC chain (eth_call balanceOf, no keys, no credentials) and name the
 * gap instead of leaving a bare 402 for the operator to decode.
 */
let balanceProbeForTests: ((payer: string, asset: string, network: string) => Promise<string | null>) | null = null;

/** Test hook; production always uses the public JSON-RPC read below. */
export function setTelegraphBalanceProbeForTests(fn: ((payer: string, asset: string, network: string) => Promise<string | null>) | null): void {
  balanceProbeForTests = fn;
}

export async function diagnosePaymentRejection(payer: string, challenge: TelegraphChallenge | null): Promise<string> {
  const exact = challenge?.accepts?.find((a) => a.scheme === "exact" && a.network?.startsWith("eip155:") && a.asset);
  if (!exact?.asset || !exact.network) {
    return "The fresh challenge carries no exact EVM entry to diagnose against.";
  }
  try {
    const balance = balanceProbeForTests
      ? await balanceProbeForTests(payer, exact.asset, exact.network)
      : await tokenBalanceViaPublicRpc(payer, exact.asset, exact.network);
    if (balance === null) {
      return "A public chain read could not confirm the payer balance; the funding of the paid-research wallet for this token and chain is the first thing to verify (the challenge asset is NOT one of the x402 library's built-in default tokens).";
    }
    return `Public chain read: payer ${payer} holds ${balance} of the challenge asset ${exact.asset} on ${exact.network}, which must cover the signed transfer.`;
  } catch {
    return "A public chain read of the payer balance failed; verify the paid-research wallet holds the challenge asset on that chain.";
  }
}

export async function tokenBalanceViaPublicRpc(payer: string, asset: string, network: string): Promise<string | null> {
  // balanceOf(address) — public reads only; no key material is read or logged.
  const data = `0x70a08231${payer.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;
  const rpcUrl = process.env.TELEGRAPH_PUBLIC_RPC_URL || rpcForChainId(network);
  if (!rpcUrl) return null; // only chains Telegraph rails actually name are mapped
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: asset, data }, "latest"] }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) { return null; }
  const body = (await res.json()) as { result?: string };
  if (!body.result || body.result === "0x") { return null; }
  const raw = BigInt(body.result);
  return `${raw / 1000000n} whole units (6 decimals; ${raw} atomic)`;
}

/** The address whose funds every autonomous Minds payment actually spends (the deployment payer key). */
export function telegraphPayerAddress(): string | null {
  const key = normalizedEvmPrivateKey(process.env.TELEGRAPH_EVM_PRIVATE_KEY);
  if (!key) return null;
  try {
    return privateKeyToAccount(key).address;
  } catch {
    return null;
  }
}

/** The engine route that routes one ask to a SPECIFIC miner. */
export function askMinerEndpoint(minerId: string | number): string {
  return `/engine/v1/ask/${encodeURIComponent(String(minerId))}`;
}

/**
 * Ask ONE named miner through the engine's per-miner route
 * (POST /engine/v1/ask/{miner}). Use this whenever the caller must be
 * answered BY that miner — the Doctor's paid check, a task pinned to a
 * miner — instead of by whatever the node's auto router picks. The receipt
 * still names the miner that actually served, so a node-side reroute is
 * detectable and must be reported, never counted as a pass for the target.
 */
export async function askMiner(opts: AskMinerOptions): Promise<TelegraphAnswer> {
  return paidAskFlow(askMinerEndpoint(opts.minerId), opts);
}

/**
 * Ask the network through the Engine's auto route. Never charges without going
 * through the `remainingBudgetUsdCents` guard, which checks the amount in the
 * 402 challenge BEFORE signing anything.
 */
export async function askAuto(opts: AskOptions): Promise<TelegraphAnswer> {
  return paidAskFlow("/engine/v1/ask", opts);
}

/** The one paid-ask flow (probe → 402 challenge → sign → retry → verify
 *  response integrity) behind both askAuto and askMiner; only the endpoint
 *  path differs. The challenge remains the sole authority for what is signed. */
async function paidAskFlow(path: string, opts: AskOptions): Promise<TelegraphAnswer> {
  const node = telegraphNodeUrl();
  const url = `${node}${path}`;
  const body = JSON.stringify({
    query: opts.query,
    ...(opts.intent ? { intent: opts.intent } : {}),
    ...(opts.params ? { params: opts.params } : {}),
  });
  // The offer we priced ourselves anchors the paying client: its spend
  // allowlist is exactly this asset, and every live requirement must still
  // fit this budget before a signature exists.
  let probedOffer: { network: string; asset?: string; payTo?: string; amountCents: number } | null = null;

  // Step 1: free attempt. Receipt shows the challenge; nothing is charged.
  const probe = await telegraphFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });

  if (probe.status === 402) {
    const challenge = decodeChallenge(probe.headers.get("payment-required"));
    if (!challenge) {
      throw new Error(`Telegraph 402 challenge could not be read (PAYMENT-REQUIRED header missing or not base64 JSON). The response body's accepts summary is a bare price and carries no asset or amount, so it cannot be paid on.`);
    }
    const offer = exactEvmOffer(challenge);
    if (!offer) {
      throw new Error(`Telegraph 402 challenge contains no priceable exact-scheme EVM option (accepted schemes: ${challenge.accepts?.map((a) => a.scheme).join(", ")})`);
    }
    if (!offer.asset || !offer.payTo) {
      throw new Error(`Telegraph 402 challenge is incomplete: the accepted exact entry must carry an asset to sign against and a payTo recipient (this deliberately fails rather than guessing)`);
    }
    if (offer.amountCents > opts.remainingBudgetUsdCents) {
      throw new TelegraphBudgetExceededError(offer.amountCents, opts.remainingBudgetUsdCents);
    }
    opts.onChallenge?.({ amountUsdCents: offer.amountCents, scheme: offer.scheme, network: offer.network, asset: offer.asset, payTo: offer.payTo });
    probedOffer = offer;
  } else if (!probe.ok) {
    throw new Error(`Telegraph ask failed: HTTP ${probe.status} ${(await probe.text()).slice(0, 300)}`);
  }

  // Step 2: paid attempt — the SDK handles the 402 challenge/signature/retry.
  if (!paidCredentialsConfigured()) {
    throw new TelegraphBlockedError(
      "Telegraph paid inference is not configured: the task would require an X402 payment. Set TELEGRAPH_EVM_PRIVATE_KEY to a wallet on the challenge's chain (Ethereum Sepolia, eip155:11155111 on the current network) holding the network's test token, to enable real purchases.",
      missingPaidCredentials(),
    );
  }

  // Build the x402 client lazily so a missing/malformed key only fails when a
  // purchase is actually required. It is registered for the exact network
  // string the challenge used, so nothing else can be selected.
  const account = privateKeyToAccount(process.env.TELEGRAPH_EVM_PRIVATE_KEY as `0x${string}`);
  const offer = probedOffer!;
  const paymentNetwork = offer.network as `${string}:${string}`;
  const client = x402Client.fromConfig({
    schemes: [{ network: paymentNetwork, client: new ExactEvmScheme(account) }],
    // Allow exactly the asset the challenge priced. The node's token is not a
    // built-in default of the payer's library, so without this entry every
    // requirement is rejected by spendControls before any signature exists.
    // Arbitrary assets stay refused: the allowlist mirrors our priced offer.
    spendControls: { allowedAssets: [{ network: paymentNetwork, asset: offer.asset! }] },
    paymentRequirementsSelector: (_version, accepts) =>
      selectTelegraphRequirement(accepts as never, offer, opts.remainingBudgetUsdCents) as never,
  });
  const fetchWithPayment = wrapFetchWithPayment(telegraphFetch, client);

  let res: Response;
  try {
    res = await fetchWithPayment(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
  } catch (err) {
    // Challenge-level refusals (budget, drift, unvetted requirement) and
    // build-level failures are distinguished here; nothing was signed when the
    // selector itself refused.
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("Failed to create payment payload")) {
      // Restore the typed budget error so the engine's budget handling (and
      // any /exceed/i classification) still routes it as a spend refusal.
      const wrapped = msg.match(/Telegraph asks \$([\d.]+) but only \$([\d.]+)/);
      if (wrapped) {
        throw new TelegraphBudgetExceededError(Math.round(parseFloat(wrapped[1]) * 100), Math.round(parseFloat(wrapped[2]) * 100));
      }
      throw new Error(`Telegraph refused the payment itself before anything was signed: ${msg}`);
    }
    throw err;
  }

  if (res.status === 402) {
    // The signed payload did not verify. This is NOT an ambiguous settlement:
    // x402 verify strictly precedes settle, so nothing moved on chain. Do NOT
    // re-send: a fresh signature would authorize the same payment again.
    const fresh = decodeChallenge(res.headers.get("payment-required"));
    const diagnostic = await diagnosePaymentRejection(account.address, fresh);
    throw new Error(
      `Telegraph returned a bare 402 to the signed payment (the payload did not verify). Nothing settled on chain and the request was not re-sent to avoid duplicate authorization. ${diagnostic}`,
    );
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Telegraph paid ask failed: HTTP ${res.status} ${text.slice(0, 300)}`);
  }

  const parsed = (await res.json()) as AskResultBody;
  const receipt = extractReceipt(res.headers);
  if (!parsed.signal_hash) {
    // A 200 without a signal hash cannot be verified against the network and
    // must not be treated as a confirmed answer.
    throw new TelegraphResponseIntegrityError(
      "Telegraph returned 200 without a signal_hash; impossible to verify or account the spend",
    );
  }
  if (!receipt) {
    throw new TelegraphResponseIntegrityError(
      "Telegraph returned 200 without an X-TELEGRAPH-RECEIPT header; impossible to account the spend",
    );
  }

  return {
    answer: parsed.result ?? {},
    minerId: String(parsed.miner_id ?? receipt.miner ?? "unknown"),
    minerName: parsed.miner_name ?? receipt.miner,
    costUsd: parsed.cost_usd ?? (receipt.amount_uusdc ? Number(receipt.amount_uusdc) / 1e6 : null),
    signalHash: parsed.signal_hash,
    receipt,
  };
}

/* ------------------------------------------------------------------ */
/* Verification                                                        */
/* ------------------------------------------------------------------ */

export interface SignalRecord {
  signal_hash?: string;
  kind?: string;
  signal?: unknown;
  result?: unknown;
  payload?: unknown;
  verification?: { algorithm?: string; commitment?: string; verified?: boolean };
}

/**
 * Look up the signal recorded on the node for a previously purchased answer.
 * The docs define verification as fetching the signal and re-deriving the hash
 * over the returned signal/result/payload; the exact hash recipe is not
 * published client-side, so we validate what IS checkable: the signal exists
 * and the recorded result matches the answer we accepted (structurally,
 * independent of key ordering).
 */
export async function lookupSignal(signalHash: string): Promise<SignalRecord> {
  const res = await telegraphFetch(`${telegraphNodeUrl()}/engine/v1/signal/${encodeURIComponent(signalHash)}`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`signal lookup failed: HTTP ${res.status}`);
  return (await res.json()) as SignalRecord;
}
