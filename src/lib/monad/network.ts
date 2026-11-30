/**
 * Monad x402 rail configuration.
 *
 * The x402 settlement rail for the Monad networks (Season II Track B, use
 * cases #13-#15). Verification and settlement go through the Monad-hosted
 * facilitator (x402-facilitator.molandak.org), which per its GET /supported
 * exposes scheme "exact" at x402Version 2 on both networks — verified live
 * 2026-11-30. Payments are EIP-3009 transferWithAuthorization (signature-only
 * for the payer; the facilitator pays settlement gas).
 *
 * USDC contracts and the EIP-712 signing domain were read from the chain
 * itself (name()/version() on the token contracts, 2026-11-30): both rails
 * sign with domain { name: "USDC", version: "2" }.
 */

import { privateKeyToAccount } from "viem/accounts";

import { normalizedEvmPrivateKey } from "@/lib/chain/keys";

/** Canonical CAIP-2 chain names of the two Monad rails. */
export type MonadNetwork = "eip155:10143" | "eip155:143";

const NETWORKS: Record<MonadNetwork, { chainId: number; name: string; rpcUrl: string; usdcAsset: string; explorer?: string }> = {
  "eip155:10143": {
    chainId: 10143,
    name: "monad-testnet",
    rpcUrl: "https://testnet-rpc.monad.xyz",
    usdcAsset: "0x534b2f3A21130d7a60830c2Df862319e593943A3",
    explorer: "https://testnet.monadvision.com",
  },
  "eip155:143": {
    chainId: 143,
    name: "monad-mainnet",
    rpcUrl: "https://rpc.monad.xyz",
    usdcAsset: "0x754704Bc059F8C67012fEd69BC8A327a5aafb603",
  },
};

/** The Monad-hosted facilitator (official fallback rail; no third-party gateway needed). */
export const MONAD_FACILITATOR_URL =
  process.env.MONAD_X402_FACILITATOR_URL || "https://x402-facilitator.molandak.org";

/** Default payable resource price in atomic 6-decimal USDC units: 10000 = $0.01. */
export const MONAD_PAYABLE_PRICE_ATOMIC = "10000";

/** The EIP-712 signing domain of the rail's USDC, read from the token contract. */
export const MONAD_USDC_EIP712_DOMAIN = { name: "USDC", version: "2" } as const;

/** Selects the rail from MONAD_X402_NETWORK ("testnet" | "mainnet", default testnet). */
export function monadX402Network(): MonadNetwork {
  return process.env.MONAD_X402_NETWORK === "mainnet" ? "eip155:143" : "eip155:10143";
}

/** The full config of the active rail (rpc, chain id, USDC asset). */
export function monadRailConfig(network: MonadNetwork = monadX402Network()) {
  return NETWORKS[network];
}

/**
 * The recipient of the payable resource's payments (the seller's address).
 * This is a deliberate deployment value, not a payer value: whoever operates
 * the resource sets it, and every settlement is checked against it.
 */
export function monadPayToAddress(): string | null {
  const v = process.env.MONAD_PAY_TO_ADDRESS;
  return v && /^0x[0-9a-fA-F]{40}$/.test(v) ? v : null;
}

/**
 * The payer key for Monad x402 purchases. MONAD_EVM_PRIVATE_KEY is the
 * rail's own name; TELEGRAPH_EVM_PRIVATE_KEY is accepted as a fallback so a
 * deployment that funds one key for all x402 rails does not need two copies.
 * Both are normalized (0x prefix added when a console pasted the bare hex),
 * because viem refuses unprefixed keys and that read as "not configured".
 */
export function monadPayerPrivateKey(): string | null {
  return (
    normalizedEvmPrivateKey(process.env.MONAD_EVM_PRIVATE_KEY) ??
    normalizedEvmPrivateKey(process.env.TELEGRAPH_EVM_PRIVATE_KEY)
  );
}

/** The payer's address, derived from the configured key (no key material is exposed). */
export function monadPayerAddress(): string | null {
  const key = monadPayerPrivateKey();
  if (!key) return null;
  try {
    return privateKeyToAccount(key as `0x${string}`).address;
  } catch {
    return null;
  }
}
