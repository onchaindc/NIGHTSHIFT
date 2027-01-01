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
 *
 * Multi-part questions keep their shared context: when one clause names a
 * place ("in Nigeria") and another clause does not ("what is the
 * temperature?"), the place is carried into the second agent's query. A
 * clause that asks for a judgement from the other answers ("Do you think this
 * temperature will make it rain?") is kept as an assessment for the final
 * brief instead of being dropped or handed to a miner that does not answer it.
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

/** A proper place name introduced by a preposition ("in Nigeria", "for New York"). */
const PLACE_RE = /\b(?:in|for|at|near|over)\s+([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,2})/;

/** Wording that asks for a judgement or a conclusion from the other answers. */
const ASSESSMENT_RE =
  /\b(?:do you think|would you say|will (?:this|that|it|these|those|the)\b|does (?:this|that|it)\b|is (?:this|that|it)\b|why\b|what does (?:this|that) mean|so,? will|should\b|implications?\b)/i;

const FORECAST_TODAY_RE = /\b(?:today|tonight|this (?:morning|afternoon|evening))\b/i;
const RAIN_WORD_RE = /\b(?:rain|rainfall|showers?|precip\w*|weather|forecast)\b/i;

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

/** A shared place named in the question ("in Nigeria"), used for follow-up clauses. */
export function extractSharedPlace(text: string): string | null {
  const m = PLACE_RE.exec(text);
  if (!m) return null;
  const place = m[1].trim().replace(/[.?!,]+$/, "");
  if (place.length < 2) return null;
  if (/^(?:The|A|An|This|That|It)$/i.test(place)) return null;
  return place;
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Build the query an agent actually receives. A follow-up clause with no
 * place of its own inherits the question's place; a "will it rain today"
 * clause for the forecast miner is asked as a forward forecast window (the
 * miner's forward path answers rain probability, the observed path does not).
 */
function buildAgentQuery(clause: string, full: string, intentId: string, sharedPlace: string | null): string {
  let text = (clause.length >= 8 ? clause : full).trim();
  const hasPlace = extractSharedPlace(text) !== null;
  const weatherIntent = /WEATHER/i.test(intentId);
  const weatherClause = RAIN_WORD_RE.test(clause) || /weather|temperature|rain|forecast/i.test(clause);
  // A shared place ("in Nigeria") carries only into clauses that need one,
  // such as weather. Crypto and CVE lookups must not inherit a place.
  if (!hasPlace && sharedPlace && (weatherIntent || weatherClause)) {
    text = `${text.replace(/[?.!]+$/, "")} in ${sharedPlace}`;
  }
  if (
    intentId === "WEATHER_FORECAST_GENERAL" &&
    sharedPlace &&
    FORECAST_TODAY_RE.test(text) &&
    RAIN_WORD_RE.test(text)
  ) {
    text = `What is the weather forecast for ${sharedPlace}? Next 24 hours.`;
  }
  return text;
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

  const sharedPlace = extractSharedPlace(clean);
  const cleanNorm = normalizeText(clean);
  const matches = new Map<string, { intent: NetworkIntent; clause: string }>();
  const assessments: string[] = [];
  const addAssessment = (clause: string) => {
    const text = clause.trim().replace(/\s+/g, " ");
    if (text.length < 8) return;
    if (!assessments.some((a) => a.toLowerCase() === text.toLowerCase())) assessments.push(text);
  };

  for (const clause of questionClauses(clean)) {
    const match = matchQuestionIntent(clause, intents);
    const whole = normalizeText(clause) === cleanNorm;
    const isAssessment = ASSESSMENT_RE.test(clause);
    if (!match) {
      if (!whole && matches.size > 0 && isAssessment) addAssessment(clause);
      continue;
    }
    if (matches.has(match.intent.intent_id)) {
      // A repeat of an already-planned lookup is usually a follow-up
      // judgement ("will this temperature make it rain?"). Keep it for the brief.
      if (!whole && isAssessment) addAssessment(clause);
      continue;
    }
    // A judgement clause ("do you think I can travel?") that follows an
    // already-planned check belongs to the brief, not to a miner — even if
    // the catalog fallback would otherwise hand it to the news monitor.
    if (isAssessment && matches.size > 0) {
      addAssessment(clause);
      continue;
    }
    matches.set(match.intent.intent_id, { intent: match.intent, clause });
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
    assessments.length > 0 ||
    clean.length > 160 ||
    (clean.match(/\?/g) ?? []).length >= 2;
  const complexity: HivePlan["complexity"] = hard ? "hard" : "simple";
  const targetSize = hard ? 4 : 2;

  const eligible = FLEET_REGISTRY.filter((entry) => !EXCLUDED_SLUGS.has(entry.slug));
  const agents: HiveAgentPlan[] = [];
  const used = new Set<string>();
  const uncovered: HiveUncoveredIntent[] = [];

  for (const { intent, clause } of matched) {
    const query = buildAgentQuery(clause, clean, intent.intent_id, sharedPlace);
    const serving = eligible.filter((entry) => fleetServesIntent(entry, intent.intent_id));
    if (serving.length === 0) {
      uncovered.push({
        intent: intent.intent_id,
        label: intent.intent_name || intent.intent_id,
        query,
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
        query,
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
      ...(assessments.length > 0 ? { assessments } : {}),
      unavailable:
        "No NIGHTSHIFT keyless miner serves the matched intent(s); no free agent was planned.",
    };
  }

  const assessmentNote =
    assessments.length > 0
      ? ` ${assessments.length} judgement clause(s) are left to the final brief; no miner is invented for them.`
      : "";
  const rationale = hard
    ? `Harder task (${matched.length} matched intent(s)${hasHardSignal ? ", multi-part wording" : ""}${clean.length > 160 ? ", long question" : ""}) → target ${targetSize} agents; assigned ${agents.length}.${assessmentNote}`
    : `Simple task (1 matched intent) → target ${targetSize} agents; assigned ${agents.length}.`;

  return {
    question: clean,
    complexity,
    teamSize: agents.length,
    targetSize,
    rationale,
    agents,
    uncovered,
    ...(assessments.length > 0 ? { assessments } : {}),
  };
}
