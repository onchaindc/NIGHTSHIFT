/** Edge-safe runtime helpers. */
export function isVercelRuntime(): boolean {
  return process.env.VERCEL === "1" || Boolean(process.env.NIGHTSHIFT_ON_VERCEL);
}