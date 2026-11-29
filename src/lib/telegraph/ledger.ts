/**
 * The Telegraph node's escrow ledger for one address, parsed defensively.
 *
 * The node holds deposits in an escrow contract but decides spendability on
 * its OWN ledger: a delivery's price lands in `unbilled` the moment results
 * are delivered and only leaves when the node's billing settles it. The old
 * client read only `available`, so "insufficient escrow" looked like "you
 * have no money" when the truth was "your deposit is held against unbilled
 * deliveries" — a different problem with a different remedy. Every field here
 * is one the node actually returns (verified against
 * GET /v1/ledger/account/{address}); nothing is derived or invented.
 */

export interface EscrowAccount {
  /** What the node lets the next ask spend. */
  available: bigint | null;
  /** Total deposits the node has joined into the ledger. */
  balance: bigint | null;
  /** Delivered but not yet billed — a hold against the balance. */
  unbilled: bigint | null;
  /** Cumulative deposits seen on-chain. */
  deposited: bigint | null;
  /** Cumulative withdrawals. */
  withdrawn: bigint | null;
}

const MICRO = 1_000_000;

const parseAmount = (value: unknown): bigint | null =>
  typeof value === "string" && /^\d+$/.test(value)
    ? BigInt(value)
    : // A drifted non-integer count is NOT a µUSDC amount — reject it rather
      // than silently truncating into an invented number.
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? BigInt(value)
      : null;

export function parseEscrowAccount(body: unknown): EscrowAccount {
  const rec = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  return {
    available: parseAmount(rec.available),
    balance: parseAmount(rec.balance),
    unbilled: parseAmount(rec.unbilled),
    deposited: parseAmount(rec.deposited),
    withdrawn: parseAmount(rec.withdrawn),
  };
}

/** µUSDC → a plain dollar string; null stays null (never "0" by fiat). */
export function formatMicroUsd(value: bigint | null): string | null {
  if (value === null) return null;
  const sign = value < 0n ? "-" : "";
  const abs = value < 0n ? -value : value;
  const whole = abs / BigInt(MICRO);
  const frac = (abs % BigInt(MICRO)).toString().padStart(6, "0").slice(0, 2);
  return `${sign}${whole}.${frac}`;
}

/**
 * Fetch one account's ledger straight from the node. Returns null when the
 * node is unreachable or answers non-OK — unavailable is never rendered as 0.
 */
export async function fetchEscrowAccount(nodeUrl: string, address: string, timeoutMs = 8_000): Promise<EscrowAccount | null> {
  try {
    const res = await fetch(`${nodeUrl}/v1/ledger/account/${encodeURIComponent(address)}`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    return parseEscrowAccount(await res.json());
  } catch {
    return null;
  }
}
