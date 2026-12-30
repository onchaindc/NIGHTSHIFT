/**
 * Praman Desk verification layer — the client for the independently developed
 * Praman Desk miner on the Telegraph node (miner #6314,
 * "Praman Desk Sovereign Compliance & Spend Guard Miner",
 * https://praman-desk.vercel.app).
 *
 * What this integration is (the #55 funded-workflow companion):
 *   NIGHTSHIFT forwards an agent answer's claims to Praman's keyless
 *   deterministic verification API (POST /api/agent/verify-output) and shows
 *   the returned verdict next to the paid answer — a second, independent
 *   specialist opining on the same output before anyone acts on it.
 *
 * What it deliberately is NOT:
 *   - No payment, no signature, no wallet: the endpoint is keyless and free
 *     by design (observed live 2026-12-03: HTTP 200 with no auth header).
 *   - No retry loop and no verdict caching: one call, one verdict, shown
 *     exactly as the verifier issued it.
 *
 * Observed response contract (live probes 2026-12-03):
 *   { ok, intent: "AGENT_OUTPUT_CLAIM_VERIFICATION", model, generationMode,
 *     verdict, approved, counts: {verified, contradicted, missingEvidence},
 *     claimMatrix, omittedOrUnverifiedClaims, sha256Seal, summary, reason,
 *     latencyMs, timestamp, financialExposurePreventedUsd }
 *
 * Honest labeling notes (from live probes, not assumptions):
 *   - `sha256Seal` was IDENTICAL across different submitted inputs, so it is
 *     the verifier's bundle/build seal — callers must not present it as a
 *     hash of the submitted answer.
 *   - Evidence-free or unrecognized input comes back
 *     HOLD_FOR_MISSING_EVIDENCE (fails closed), never approved.
 */

/** The node miner that operates the verification endpoint. */
export const PRAMAN_MINER_ID = "6314";
export const PRAMAN_MINER_SLUG = "praman-compliance-miner";
export const PRAMAN_MINER_NAME = "Praman Desk Sovereign Compliance & Spend Guard Miner";

/** The keyless verification endpoint path on the Praman Desk deployment. */
export const PRAMAN_VERIFY_PATH = "/api/agent/verify-output";

const DEFAULT_BASE_URL = "https://praman-desk-live.vercel.app";
const NODE = (process.env.TELEGRAPH_NODE_URL || "https://devnode.telegraphprotocol.com").replace(/\/+$/, "");

let resolvedBase: string | null = null;
let resolvedAt = 0;

/** Base URL of the Praman Desk deployment (override only to repoint it). */
export function pramanDeskBaseUrl(): string {
  const raw = process.env.PRAMAN_DESK_BASE_URL?.trim();
  return raw ? raw.replace(/\/+$/, "") : (resolvedBase ?? DEFAULT_BASE_URL);
}

/** Resolve the live verifier address from the node catalog, so a moved
 *  deployment does not leave a dead hardcoded host behind. */
async function resolvePramanBaseUrl(fetchImpl: typeof fetch): Promise<string> {
  const raw = process.env.PRAMAN_DESK_BASE_URL?.trim();
  if (raw) return raw.replace(/\/+$/, "");
  if (resolvedBase && Date.now() - resolvedAt < 10 * 60_000) return resolvedBase;
  try {
    const res = await fetchImpl(`${NODE}/api/miners`, { signal: AbortSignal.timeout(8_000), cache: "no-store" });
    if (res.ok) {
      const parsed = (await res.json()) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : ((parsed as { miners?: unknown[]; data?: unknown[] })?.miners ?? (parsed as { data?: unknown[] })?.data ?? []);
      const match = (Array.isArray(list) ? list : []).find(
        (m) => typeof m === "object" && m !== null && (m as { slug?: string }).slug === PRAMAN_MINER_SLUG,
      ) as { base_url?: unknown } | undefined;
      if (typeof match?.base_url === "string" && match.base_url.trim()) {
        resolvedBase = match.base_url.trim().replace(/\/+$/, "");
        resolvedAt = Date.now();
        return resolvedBase;
      }
    }
  } catch {
    // catalog unavailable — use the last known live host
  }
  return DEFAULT_BASE_URL;
}

export interface PramanVerifyInput {
  question?: string;
  answer?: string;
  evidence?: unknown[];
}

export interface PramanCounts {
  verified: number;
  contradicted: number;
  missingEvidence: number;
}

export interface PramanVerification {
  ok: boolean;
  intent: string;
  model: string | null;
  generationMode: string | null;
  verdict: string;
  approved: boolean;
  counts: PramanCounts;
  financialExposurePreventedUsd: number | null;
  claimMatrix: unknown[] | null;
  omittedOrUnverifiedClaims: unknown[] | null;
  sha256Seal: string;
  summary: string | null;
  reason: string | null;
  latencyMs: number | null;
  timestamp: string | null;
  provenance: {
    minerId: string;
    minerSlug: string;
    baseUrl: string;
    fetchedAt: string;
  };
}

export class PramanVerifyError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "PramanVerifyError";
    this.status = status;
  }
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * Send one verification request and return the parsed verdict with provenance.
 * Never throws anything but PramanVerifyError; never edits the verdict.
 */
export async function verifyOutputWithPraman(
  input: PramanVerifyInput,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 15_000,
): Promise<PramanVerification> {
  const baseUrl = await resolvePramanBaseUrl(fetchImpl);
  const payload: Record<string, unknown> = {};
  if (typeof input.question === "string" && input.question.trim()) payload.question = input.question;
  if (typeof input.answer === "string" && input.answer.trim()) payload.answer = input.answer;
  if (Array.isArray(input.evidence) && input.evidence.length > 0) payload.evidence = input.evidence;

  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}${PRAMAN_VERIFY_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new PramanVerifyError(`Verifier unreachable at ${baseUrl}: ${msg.slice(0, 200)}`);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new PramanVerifyError(`Verifier returned HTTP ${res.status}: ${text.slice(0, 200)}`, res.status);
  }

  let raw: Record<string, unknown>;
  try {
    raw = (await res.json()) as Record<string, unknown>;
  } catch {
    throw new PramanVerifyError(`Verifier response was not JSON (HTTP ${res.status}).`, res.status);
  }

  // Structural validation against the observed contract. Anything outside it
  // is a hard error — a verdict we cannot parse must never be shown as one.
  const counts = raw.counts as Record<string, unknown> | undefined;
  if (
    typeof raw.ok !== "boolean" ||
    typeof raw.verdict !== "string" ||
    typeof raw.approved !== "boolean" ||
    typeof raw.sha256Seal !== "string" ||
    !counts ||
    !isFiniteNumber(counts.verified) ||
    !isFiniteNumber(counts.contradicted) ||
    !isFiniteNumber(counts.missingEvidence)
  ) {
    throw new PramanVerifyError("Verifier response does not match the observed verdict contract.", res.status);
  }

  const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
  const num = (v: unknown): number | null => (isFiniteNumber(v) ? v : null);

  return {
    ok: raw.ok,
    intent: raw.intent as string,
    model: str(raw.model),
    generationMode: str(raw.generationMode),
    verdict: raw.verdict,
    approved: raw.approved,
    counts: { verified: counts.verified, contradicted: counts.contradicted, missingEvidence: counts.missingEvidence },
    financialExposurePreventedUsd: num(raw.financialExposurePreventedUsd),
    claimMatrix: Array.isArray(raw.claimMatrix) ? raw.claimMatrix : null,
    omittedOrUnverifiedClaims: Array.isArray(raw.omittedOrUnverifiedClaims) ? raw.omittedOrUnverifiedClaims : null,
    sha256Seal: raw.sha256Seal,
    summary: str(raw.summary),
    reason: str(raw.reason),
    latencyMs: num(raw.latencyMs),
    timestamp: str(raw.timestamp),
    provenance: {
      minerId: PRAMAN_MINER_ID,
      minerSlug: PRAMAN_MINER_SLUG,
      baseUrl,
      fetchedAt: new Date().toISOString(),
    },
  };
}
