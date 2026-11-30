/**
 * Monad x402 buyer client — the payer side of the Monad rail (#13).
 *
 * Mirrors the Telegraph client's discipline for a rail whose challenge comes
 * from OUR OWN payable resource (or any Monad x402 resource):
 *
 *   1. First attempt is unpaid: the resource answers 402 with the
 *      authoritative PAYMENT-REQUIRED challenge (challenge is authority for
 *      network/asset/amount/payTo — a body summary is never the basis of a
 *      payment).
 *   2. The exact-scheme EVM entry is priced from the challenge and must fit
 *      the caller's ceiling BEFORE anything is signed.
 *   3. @x402/fetch signs EIP-3009 transferWithAuthorization (EIP-712, domain
 *      USDC v2 on the rail's chain) and retries with PAYMENT-SIGNATURE. The
 *      Monad-hosted facilitator verifies and settles on chain.
 *   4. On 200 the PAYMENT-RESPONSE header carries the settlement (tx hash);
 *      the caller can independently confirm it via the public RPC.
 *
 * Requirements: MONAD_EVM_PRIVATE_KEY (or TELEGRAPH_EVM_PRIVATE_KEY) with
 * USDC balance of the rail's asset on the challenge's network. There is no
 * fake or offline path that returns a purchase.
 */

import { privateKeyToAccount } from "viem/accounts";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { decodePaymentResponseHeader } from "@x402/core/http";
import { recordLedgerEntry } from "@/lib/monad/ledger";
import { diagnosePaymentRejection, decodeChallenge, type TelegraphChallenge } from "@/lib/telegraph/client";
import { monadPayerPrivateKey, monadPayerAddress } from "@/lib/monad/network";

/** Every buyer call identifies itself honestly; some edges drop UA-less clients. */
const MONAD_UA = "NIGHTSHIFT/1.0 (Monad x402 buyer)";

/** Every server→resource call is time-bounded (configurable at runtime for ops/tests). */
function monadFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const signal = init?.signal ?? AbortSignal.timeout(Number(process.env.MONAD_CALL_TIMEOUT_MS ?? 30_000));
  if (input instanceof Request) {
    input.headers.set("User-Agent", MONAD_UA);
    return fetch(input, { ...init, signal });
  }
  const headers = new Headers(init?.headers);
  headers.set("User-Agent", MONAD_UA);
  return fetch(input, { ...init, headers, signal });
}

/** Returns the env keys missing for a Monad x402 purchase. */
export function missingMonadPaidCredentials(): string[] {
  return monadPayerPrivateKey() ? [] : ["MONAD_EVM_PRIVATE_KEY"];
}

/** Decoded PAYMENT-RESPONSE settlement (tx hash lives in `transaction`). */
export type MonadSettlement = ReturnType<typeof decodePaymentResponseHeader>;

export interface MonadBuyResult {
  status: number;
  /** The paid resource's JSON body (the product that was purchased). */
  body: unknown;
  /** Decoded PAYMENT-RESPONSE settlement (tx hash lives in `transaction`). */
  settlement: MonadSettlement | null;
}

export interface MonadBuyOptions {
  /** Hard ceiling in USD cents checked against the live challenge before signing. Default 5¢. */
  maxUsdCents?: number;
  /** Fired once with the offer priced from the live 402 challenge. */
  onChallenge?: (info: { amountUsdCents: number; network: string; asset?: string; payTo?: string }) => void;
}

/**
 * Price the exact-scheme EIP-155 entry of a challenge into cents. Atomic
 * 6-decimal units: 10000 uUSDC = $0.01. A challenge without a priceable
 * exact EVM entry is refused, never guessed.
 */
function priceExactEvmEntry(challenge: TelegraphChallenge | null): {
  amountUsdCents: number;
  network: string;
  asset?: string;
  payTo?: string;
} | null {
  const entry = challenge?.accepts?.find(
    (a) => a.scheme === "exact" && typeof a.network === "string" && a.network.startsWith("eip155:"),
  );
  if (!entry?.network) return null;
  const atomic = entry.amount ?? (entry.price ? String(Math.round(parseFloat(entry.price.replace(/[^0-9.]/g, "")) * 1000000)) : null);
  if (!atomic || !/^\d+$/.test(atomic)) return null;
  const cents = Number(atomic) / 10000;
  if (!Number.isFinite(cents) || cents <= 0) return null;
  return { amountUsdCents: Math.round(cents), network: entry.network, asset: entry.asset, payTo: entry.payTo };
}

/**
 * Buy one access of a Monad x402 resource with the configured payer key.
 * Throws (never fabricates) when the rail is unconfigured, the challenge is
 * unpriceable, the ceiling is exceeded, or the resource rejects the payment.
 */
export async function monadX402Buy(url: string, opts: MonadBuyOptions = {}): Promise<MonadBuyResult> {
  const key = monadPayerPrivateKey();
  if (!key) {
    throw new Error(
      "Monad x402 purchase is not configured: set MONAD_EVM_PRIVATE_KEY (or TELEGRAPH_EVM_PRIVATE_KEY) to a wallet holding the rail's USDC on the challenge's chain.",
    );
  }
  const account = privateKeyToAccount(key as `0x${string}`);
  const maxUsdCents = opts.maxUsdCents ?? 5;

  // Step 1: unpaid probe — obtain the authoritative challenge, price it, check the ceiling.
  const probe = await monadFetch(url, { cache: "no-store" });
  if (probe.status !== 402) {
    if (probe.ok) {
      throw new Error(`Resource answered ${probe.status} without a payment challenge; refusing to buy an unpaid-for resource`);
    }
    throw new Error(`Resource probe failed: HTTP ${probe.status} ${(await probe.text().catch(() => "")).slice(0, 200)}`);
  }
  const challenge = decodeChallenge(probe.headers.get("payment-required"));
  if (!challenge) {
    throw new Error("Monad 402 challenge could not be read (PAYMENT-REQUIRED header missing or not base64 JSON).");
  }
  const offer = priceExactEvmEntry(challenge);
  if (!offer) {
    throw new Error(
      `Monad 402 challenge contains no priceable exact-scheme EVM option (accepted schemes: ${challenge.accepts?.map((a) => a.scheme).join(", ")})`,
    );
  }
  if (offer.amountUsdCents > maxUsdCents) {
    throw new Error(
      `Monad resource asks $${(offer.amountUsdCents / 100).toFixed(2)} which exceeds the $${(maxUsdCents / 100).toFixed(2)} ceiling — refusing to sign`,
    );
  }
  opts.onChallenge?.({ amountUsdCents: offer.amountUsdCents, network: offer.network, asset: offer.asset, payTo: offer.payTo });

  // Step 2: paid attempt — sign exactly what the challenge priced, retry via the x402 client.
  const client = x402Client.fromConfig({
    schemes: [{ network: offer.network as `${string}:${string}`, client: new ExactEvmScheme(account) }],
    spendControls: { allowedAssets: [{ network: offer.network as `${string}:${string}`, asset: offer.asset! }] },
  });
  const fetchWithPayment = wrapFetchWithPayment(monadFetch, client);

  const res = await fetchWithPayment(url, { cache: "no-store" });

  if (res.status === 402) {
    // The signed payload did not verify: x402 verify strictly precedes settle,
    // so nothing moved on chain. Do not re-send (a fresh signature would
    // authorize the same payment again); name the funding gap instead.
    const fresh = decodeChallenge(res.headers.get("payment-required"));
    const diagnostic = await diagnosePaymentRejection(account.address, fresh);
    throw new Error(
      `Monad resource returned a bare 402 to the signed payment (the payload did not verify). Nothing settled and the request was not re-sent to avoid duplicate authorization. ${diagnostic}`,
    );
  }
  if (!res.ok) {
    throw new Error(`Monad paid request failed: HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
  }

  const settleHeader = res.headers.get("payment-response");
  const settlement = settleHeader ? decodePaymentResponseHeader(settleHeader) : null;
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = await res.text().catch(() => "");
  }
  // Ledger the SPEND (#15): the business just bought intelligence, anchored
  // to the settlement tx. Bookkeeping never breaks the purchase it describes.
  void recordLedgerEntry({
    kind: "spend",
    rail: "monad-x402",
    network: offer.network,
    amountUsdCents: offer.amountUsdCents,
    txHash: typeof (settlement as Record<string, unknown> | null)?.transaction === "string"
      ? ((settlement as Record<string, unknown>).transaction as string)
      : null,
    blockNumber: null,
    counterparty: offer.payTo ?? null,
    what: "Monad x402 purchase",
    at: new Date().toISOString(),
    source: "settlement-header",
  }).catch(() => { /* ledger write failing must not fail the purchase */ });
  return { status: res.status, body, settlement };
}

/** Convenience: the address whose funds a Monad purchase spends. */
export function monadBuyerAddress(): string | null {
  return monadPayerAddress();
}
