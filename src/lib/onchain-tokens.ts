/**
 * Curated token map for the onchain-state miner — every entry verified LIVE
 * against its chain's keyless publicnode RPC on 2026-12-26 (scripts/
 * verify_onchain_tokens.py): symbol() answered the contract's true symbol and
 * decimals() the listed value. Contracts that refused or answered with a
 * different symbol were DROPPED, not coerced — no guessed addresses ship.
 * Note: Tether's cross-chain rebrands are real — polygon 0xc2132… answers
 * "USDT0", arbitrum 0xFd08… answers "USD₮0"; users type "usdt", so both
 * spellings resolve here, and the route always reports the symbol read from
 * the contract, never the map key.
 */

export interface TokenEntry {
  symbol: string;
  address: string;
  decimals: number;
}

export const TOKENS: Record<string, Record<string, TokenEntry>> = {
  ethereum: {
    usdt: { symbol: "USDT", address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6 },
    usdc: { symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
    weth: { symbol: "WETH", address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", decimals: 18 },
    dai: { symbol: "DAI", address: "0x6B175474E89094C44Da98b954EedeAC495271d0F", decimals: 18 },
    wbtc: { symbol: "WBTC", address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", decimals: 8 },
    uni: { symbol: "UNI", address: "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984", decimals: 18 },
    shib: { symbol: "SHIB", address: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE", decimals: 18 },
  },
  polygon: {
    usdc: { symbol: "USDC", address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", decimals: 6 },
    usdt: { symbol: "USDT0", address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", decimals: 6 },
    usdt0: { symbol: "USDT0", address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", decimals: 6 },
    dai: { symbol: "DAI", address: "0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063", decimals: 18 },
  },
  arbitrum: {
    usdc: { symbol: "USDC", address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6 },
    usdt: { symbol: "USD₮0", address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", decimals: 6 },
    usdt0: { symbol: "USD₮0", address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", decimals: 6 },
    weth: { symbol: "WETH", address: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", decimals: 18 },
    arb: { symbol: "ARB", address: "0x912CE59144191C1204E64559FE8253a0e49E6548", decimals: 18 },
    dai: { symbol: "DAI", address: "0xDA10009cBd5D07dd0CeCc66161FC93D7C9000da1", decimals: 18 },
  },
  base: {
    usdc: { symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
    weth: { symbol: "WETH", address: "0x4200000000000000000000000000000000000006", decimals: 18 },
    dai: { symbol: "DAI", address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", decimals: 18 },
  },
  bsc: {
    usdt: { symbol: "USDT", address: "0x55d398326f99059fF775485246999027B3197955", decimals: 18 },
    usdc: { symbol: "USDC", address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", decimals: 18 },
    wbnb: { symbol: "WBNB", address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c", decimals: 18 },
  },
  optimism: {
    usdc: { symbol: "USDC", address: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", decimals: 6 },
  },
};

/** Lookup a token by user text ("usdt", "USDT0") on one chain; null when the
 *  chain carries no verified entry for it. */
export function lookupToken(chainKey: string, raw: string): TokenEntry | null {
  const key = raw.toLowerCase().replace(/[^a-z0-9₮]/g, "").replace(/₮/g, "t");
  const perChain = TOKENS[chainKey];
  if (!perChain) return null;
  return perChain[key] ?? perChain[`${key}0`] ?? null;
}
