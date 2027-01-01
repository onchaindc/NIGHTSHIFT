/**
 * Beehive planner — turn a plain question into a team of real agents.
 *
 * The planner reads the live intent registry, matches the question (and its
 * clauses) to canonical intents, then assigns only NIGHTSHIFT fleet miners
 * that actually serve those intents. Team size targets:
 *   simple task → 1-2 agents
 *   harder task → 3-4 agents
 * The target is a ceiling, never a quota: if only two real miners serve the
 * matched intents, the team is two, and the uncovered intents are named.
 */

import type { NetworkIntent } from "@/lib/explorer/network";
import { FLEET_REGISTRY, type FleetEntry } from "@/lib/fleet-registry";
import { matchQuestionIntent } from "@/lib/overview/answer-board";
import type { HiveAgentPlan, HivePlan, HiveUncoveredIntent } from "./types";

/** Meta/facade endpoints that are not single-purpose workers for one intent. */
const EXCLUDED_SLUGS = new Set(["verify", "asof", "wide-pack", "rescan", "fingerprint"]);

/** Wording that marks a task as harder than a single lookup. */
const HARD_SIGNAL =
  /\b(compare|comparison|versus|vs\.?|difference|differences|analyse|analyze|evaluate|evaluation|assessment|comprehensive|investigate|breakdown|correlate|relationship|implications?|why|both|risks?|across)\b/i;

/** Normalize an intent id so `_GENERAL` / `_VERIFY` suffixes do not block a match. */
function normalizeIntent(id: string): string {
  return id
    .toUpperCase()
    .trim()
    .replace(/[^A-Z0-9_]/g, "")
    .replace(/_GENERAL$/, "")
    .replace(/_VERIFY$/, "");
}

function fleetIntentTokens(entry: FleetEntry): string[] {
  return (entry.intent.match(/[A-Z][A-Z0-9_]{2,}/g) ?? []).map(normalizeIntent);
}

export function fleetServesIntent(entry: FleetEntry, intentId: string): boolean {
  const want = normalizeIntent(intentId);
  return fleetIntentTokens(entry).some((token) => token === want);
}

/**
 * Split a question into clause-sized questions so a multi-part task can map
 * to several intents. Short connectors ("and", "then", "plus") count as
 * clause breaks; fragments shorter than 8 characters are dropped.
 */
export function questionClauses(question: string): string[] {
  const raw = question.trim();
  if (!raw) return [];
  const parts = raw
    .split(/[?;\n]|\.\s+|\s+(?:and also|as well as|and|plus|then)\s+/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of [...parts, raw]) {
    const key = part.toLowerCase().replace(/\s+/g, " ").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(part);
  }
  return out;
}

function unavailablePlan(question: string, reason: string): HivePlan {
  return {
    question,
    complexity: "simple",
    teamSize: 0,
    targetSize: 0,
    rationale: reason,
    agents: [],
    uncovered: [],
    unavailable: reason,
  };
}

export function planHive(question: string, intents: NetworkIntent[]): HivePlan {
  const clean = question.trim();
  if (!clean) return unavailablePlan(clean, "The question is empty; no agent was planned.");
  if (intents.length === 0) {
    return unavailablePlan(
      clean,
      "The live intent catalog could not be read; no agent plan was made.",
    );
  }

  const matches = new Map<string, { intent: NetworkIntent; clause: string }>();
  for (const clause of questionClauses(clean)) {
    const match = matchQuestionIntent(clause, intents);
    if (match && !matches.has(match.intent.intent_id)) {
      matches.set(match.intent.intent_id, { intent: match.intent, clause });
    }
  }
  const matched = Array.from(matches.values());
  if (matched.length === 0) {
    return unavailablePlan(
      clean,
      "No live intent matched this question, so no miner was assigned. No agent was invented.",
    );
  }

  const hasHardSignal = HARD_SIGNAL.test(clean);
  const hard =
    matched.length >= 2 ||
    hasHardSignal ||
    clean.length > 160 ||
    (clean.match(/\?/g) ?? []).length >= 2;
  const complexity: HivePlan["complexity"] = hard ? "hard" : "simple";
  const targetSize = hard ? 4 : 2;

  const eligible = FLEET_REGISTRY.filter((entry) => !EXCLUDED_SLUGS.has(entry.slug));
  const agents: HiveAgentPlan[] = [];
  const used = new Set<string>();
  const uncovered: HiveUncoveredIntent[] = [];

  for (const { intent, clause } of matched) {
    const serving = eligible.filter((entry) => fleetServesIntent(entry, intent.intent_id));
    if (serving.length === 0) {
      uncovered.push({
        intent: intent.intent_id,
        label: intent.intent_name || intent.intent_id,
        query: clause.length >= 8 ? clause : clean,
        reason: `No NIGHTSHIFT keyless miner serves ${intent.intent_id}; answering it needs a paid Telegraph ask, which a free run does not make.`,
      });
      continue;
    }
    for (const entry of serving) {
      if (agents.length >= targetSize) break;
      if (used.has(entry.slug)) continue;
      used.add(entry.slug);
      agents.push({
        id: `agent-${agents.length + 1}`,
        role: entry.label,
        label: entry.label,
        minerSlug: entry.slug,
        dir: entry.dir,
        endpoint: `/api/miner/${entry.dir}`,
        intent: intent.intent_id,
        query: clause.length >= 8 ? clause : clean,
      });
    }
    if (agents.length >= targetSize) break;
  }

  if (agents.length === 0) {
    const names = matched.map((m) => m.intent.intent_id).join(", ");
    return {
      question: clean,
      complexity,
      teamSize: 0,
      targetSize,
      rationale: `Matched ${names}, but no NIGHTSHIFT keyless miner serves them; a paid Telegraph ask would be needed, and no spend was made.`,
      agents: [],
      uncovered,
      unavailable:
        "No NIGHTSHIFT keyless miner serves the matched intent(s); no free agent was planned.",
    };
  }

  const rationale = hard
    ? `Harder task (${matched.length} matched intent(s)${hasHardSignal ? ", multi-part wording" : ""}${clean.length > 160 ? ", long question" : ""}) → target ${targetSize} agents; assigned ${agents.length}.`
    : `Simple task (1 matched intent) → target ${targetSize} agents; assigned ${agents.length}.`;

  return {
    question: clean,
    complexity,
    teamSize: agents.length,
    targetSize,
    rationale,
    agents,
    uncovered,
  };
}
