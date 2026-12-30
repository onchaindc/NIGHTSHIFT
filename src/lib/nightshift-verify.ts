/**
 * NIGHTSHIFT-native cross-check for corporate-registry answers.
 *
 * The Counterparty Mind shows a second opinion next to the paid answer. Instead
 * of trusting a single hardcoded external verifier URL, a registry question is
 * re-read live from our own nightshift-registry miner (Telegraph miner #7335)
 * and the claimed activity flag is compared with that fresh reading.
 */

import { createHash } from "node:crypto";

export interface NightshiftVerification {
  ok: boolean;
  intent: string;
  model: string | null;
  generationMode: string | null;
  verdict: string;
  approved: boolean;
  counts: { verified: number; contradicted: number; missingEvidence: number };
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

export const NIGHTSHIFT_REGISTRY_MINER_ID = "7335";
export const NIGHTSHIFT_REGISTRY_MINER_SLUG = "nightshift-registry";

export function isCorporateRegistryQuestion(question: string): boolean {
  return /\b(corporate registry|registry lookup|company registry)\b/i.test(question);
}

/** Parse "Corporate registry lookup — Company (jurisdiction X)" or similar. */
export function corporateLookupParts(question: string): { company: string; jurisdiction?: string } | null {
  if (!isCorporateRegistryQuestion(question)) return null;
  const m = /(?:corporate registry lookup|corporate registry|registry lookup|company registry)\s*[—–:-]\s*(.+)/i.exec(question);
  if (!m) return null;
  let rest = m[1].trim();
  let jurisdiction: string | undefined;
  const j = /\(jurisdiction\s+([^)]+)\)\s*$/i.exec(rest);
  if (j) {
    jurisdiction = j[1].trim();
    rest = rest.slice(0, j.index).trim();
  }
  rest = rest.replace(/[.,;]+$/, "").trim();
  if (!rest) return null;
  return { company: rest, jurisdiction };
}

interface RegistryAnswer {
  available?: boolean;
  verified?: boolean;
  registry_match?: boolean;
  matches_count?: number;
  legal_name?: string | null;
  registry_source?: string | null;
  registry_id?: string | null;
  status?: string | null;
  active?: boolean | null;
  active_basis?: string | null;
  answer?: string | null;
  reason?: string | null;
}

function claimedActive(answer: string): boolean | null {
  const m = /active\s*[:=]\s*(true|false)/i.exec(answer);
  if (m) return m[1].toLowerCase() === "true";
  if (/\b(inactive|dissolved|revoked|struck off)\b/i.test(answer)) return false;
  if (/\b(is active|active in)\b/i.test(answer)) return true;
  return null;
}

/** Re-read the registry live and compare it with the claimed answer. */
export async function verifyCorporateRegistry(input: {
  question: string;
  answer: string;
  origin: string;
  fetchImpl?: typeof fetch;
}): Promise<NightshiftVerification | null> {
  const parts = corporateLookupParts(input.question);
  if (!parts) return null;
  const fetchImpl = input.fetchImpl ?? fetch;
  const started = Date.now();
  const params = new URLSearchParams({ company: parts.company });
  if (parts.jurisdiction) params.set("jurisdiction", parts.jurisdiction);
  const url = `${input.origin.replace(/\/+$/, "")}/api/miner/registry?${params.toString()}`;
  const res = await fetchImpl(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`registry cross-check returned HTTP ${res.status}`);
  const fresh = (await res.json()) as RegistryAnswer;
  if (fresh.available === false) throw new Error(fresh.reason ?? "registry cross-check found no answer");

  const claim = claimedActive(input.answer);
  let verified = 0;
  let contradicted = 0;
  let missingEvidence = 0;

  if (fresh.verified && fresh.registry_match) verified += 1;
  if (claim !== null) {
    if (typeof fresh.active === "boolean") {
      if (claim === fresh.active) verified += 1;
      else contradicted += 1;
    } else {
      missingEvidence += 1;
    }
  } else {
    missingEvidence += 1;
  }
  if (fresh.available && fresh.registry_match === false && (fresh.matches_count ?? 0) === 0) contradicted += 1;

  const verdict =
    contradicted > 0
      ? "CONTRADICTED"
      : verified > 0 && missingEvidence === 0
        ? "SUPPORTED"
        : verified > 0
          ? "PARTLY_VERIFIED"
          : "HOLD_FOR_MISSING_EVIDENCE";
  const approved = verdict === "SUPPORTED";
  const entity = fresh.legal_name || fresh.registry_source || parts.company;
  const activeText =
    typeof fresh.active === "boolean" ? (fresh.active ? "active" : "not active") : "activity not stated in the fresh record";
  const summary =
    `${verdict}: nightshift-registry re-read ${entity}` +
    `${fresh.registry_id ? ` (${fresh.registry_source ?? "registry"} ${fresh.registry_id})` : ""} — ${activeText}` +
    `${claim !== null ? `; claimed active: ${claim}` : ""}.`;
  const reason =
    `${fresh.answer ?? summary} The cross-check read the registry live; it does not confirm facts the registry does not state` +
    `${fresh.active_basis ? ` (activity basis: ${fresh.active_basis})` : ""}.`;
  const seal = createHash("sha256")
    .update(JSON.stringify({ question: input.question, answer: input.answer, registry: fresh }))
    .digest("hex");
  const now = new Date().toISOString();

  return {
    ok: true,
    intent: "CORPORATE_REGISTRY_CROSS_CHECK",
    model: "deterministic live registry lookup",
    generationMode: "live_registry_check",
    verdict,
    approved,
    counts: { verified, contradicted, missingEvidence },
    financialExposurePreventedUsd: null,
    claimMatrix: null,
    omittedOrUnverifiedClaims: null,
    sha256Seal: seal,
    summary,
    reason,
    latencyMs: Date.now() - started,
    timestamp: now,
    provenance: {
      minerId: NIGHTSHIFT_REGISTRY_MINER_ID,
      minerSlug: NIGHTSHIFT_REGISTRY_MINER_SLUG,
      baseUrl: input.origin,
      fetchedAt: now,
    },
  };
}
