/**
 * EVM private-key normalization for deployment-provided payer keys.
 *
 * Keys pasted into deployment consoles very frequently arrive without the
 * 0x prefix — viem's privateKeyToAccount refuses them outright, and every
 * caller until now swallowed the throw and reported "not configured", which
 * reads as a missing deployment secret when the secret was in fact present.
 * One honest normalizer instead: a 64-hex-char string (with or without the
 * 0x prefix, surrounding whitespace tolerated) is accepted and returned
 * 0x-prefixed; anything else is null so callers report the truth ("the key
 * is not usable") rather than throwing deep inside a signer.
 */
export function normalizedEvmPrivateKey(value: string | undefined | null): `0x${string}` | null {
  if (!value) return null;
  const hex = value.trim().replace(/^0x/i, "");
  return /^[0-9a-fA-F]{64}$/.test(hex) ? (`0x${hex}` as `0x${string}`) : null;
}
