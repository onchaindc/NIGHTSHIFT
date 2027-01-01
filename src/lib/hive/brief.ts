/**
 * Final answer brief for a Hive run.
 *
 * One line per planned check plus one line per judgement clause. Claim status
 * comes from the independent verifier only: agree when it verified the
 * combined answer, conflict when it contradicted, unknown otherwise. Nothing
 * is marked agree without the verifier.
 *
 * A judgement clause (for example "Do you think this temperature will make it
 * rain?") has no miner behind it. When the live answers carry a rain
 * probability and a temperature, the brief adds a short derived reading of
 * those numbers, clearly marked `derived: true` — it is never verifier
 * approved and its status stays unknown.
 */

import type { HiveAgentResult, HiveBriefItem, HiveClaimStatus, HivePlan, HiveVerification } from "./types";

const RAIN_ASSESSMENT_RE = /\b(?:rain|rainfall|showers?|precip\w*|umbrella)\b/i;

const RAIN_PROB_PATTERNS: RegExp[] = [
  /(\d{1,3}(?:\.\d+)?)\s*%\s*(?:peak\s+|max\s+|maximum\s+)?(?:chance\s+of\s+|probability\s+of\s+)?(?:precipitation|rain|showers?)/i,
  /(?:precipitation|rain|shower)[^.%]{0,40}?(\d{1,3}(?:\.\d+)?)\s*%/i,
];

const TEMP_PATTERN = /(-?\d+(?:\.\d+)?)\s*(?:°\s*C|°C|degrees?\s*C\b)/;

function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function fmtNumber(value: number): string {
  return (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, "");
}

interface LiveWeatherReading {
  rainProbabilityPct: number | null;
  temperatureC: number | null;
}

/** Read the structured miner fields first, then fall back to the answer text. */
function readLiveWeather(agents: HiveAgentResult[]): LiveWeatherReading {
  let rainProbabilityPct: number | null = null;
  let temperatureC: number | null = null;
  for (const agent of agents) {
    if (agent.status !== "answered" && agent.status !== "unverified") continue;
    const raw = agent.raw ?? {};
    const answer = agent.answer ?? "";
    if (rainProbabilityPct === null) {
      const structured =
        numeric(raw.precipitation_probability_pct) ??
        numeric(raw.rain_probability_pct) ??
        numeric(raw.precipitation_probability);
      if (structured !== null) rainProbabilityPct = Math.max(0, Math.min(100, structured));
      else {
        for (const pattern of RAIN_PROB_PATTERNS) {
          const match = pattern.exec(answer);
          if (!match) continue;
          const value = Number(match[1]);
          if (Number.isFinite(value)) {
            rainProbabilityPct = Math.max(0, Math.min(100, value));
            break;
          }
        }
      }
    }
    if (temperatureC === null) {
      const structured =
        numeric(raw.temperature_c) ??
        numeric(raw.current_temperature_c) ??
        numeric(raw.temp_c) ??
        numeric(raw.temperature) ??
        numeric(raw.temp_max_c);
      if (structured !== null) temperatureC = structured;
      else {
        const match = TEMP_PATTERN.exec(answer);
        if (match) {
          const value = Number(match[1]);
          if (Number.isFinite(value)) temperatureC = value;
        }
      }
    }
  }
  return { rainProbabilityPct, temperatureC };
}

/** Short derived reading for a judgement clause, or null when nothing applies. */
export function deriveJudgementNote(clause: string, agents: HiveAgentResult[]): string | null {
  if (!RAIN_ASSESSMENT_RE.test(clause)) return null;
  const { rainProbabilityPct, temperatureC } = readLiveWeather(agents);
  if (rainProbabilityPct === null && temperatureC === null) return null;
  const facts: string[] = [];
  if (temperatureC !== null) facts.push(`temperature ${fmtNumber(temperatureC)}°C`);
  if (rainProbabilityPct !== null) facts.push(`peak rain probability ${fmtNumber(rainProbabilityPct)}%`);
  let reading: string;
  if (rainProbabilityPct === null) {
    reading = "No live rain probability was returned, so no rain conclusion is derived.";
  } else if (rainProbabilityPct < 20) {
    reading = "Rain is unlikely from that probability.";
  } else if (rainProbabilityPct < 50) {
    reading = "Rain is possible from that probability, but not likely.";
  } else if (rainProbabilityPct < 80) {
    reading = "Rain is likely from that probability.";
  } else {
    reading = "Rain is very likely from that probability.";
  }
  return `Derived from the live answers (${facts.join(", ")}). ${reading} This is a reading of the live numbers, not a verifier-approved claim.`;
}

export type HiveBriefInput = {
  plan: Pick<HivePlan, "agents" | "assessments">;
  agents: HiveAgentResult[];
  verification: Pick<HiveVerification, "status">;
};

export function buildHiveBrief(run: HiveBriefInput): HiveBriefItem[] {
  const verification = run.verification;
  const claimStatus: HiveClaimStatus =
    verification.status === "verified" ? "agree" : verification.status === "contradicted" ? "conflict" : "unknown";
  const resultById = new Map(run.agents.map((a) => [a.agentId, a]));
  const items: HiveBriefItem[] = [];
  for (const planAgent of run.plan.agents) {
    const agent = resultById.get(planAgent.id);
    if (!agent) continue;
    let text: string;
    if (agent.status === "answered" || agent.status === "unverified") {
      text = agent.answer ?? "No answer text was returned.";
    } else if (agent.status === "refused") {
      text = agent.error ?? agent.answer ?? "The miner refused this ask.";
    } else if (agent.status === "unavailable") {
      text = agent.error ?? "The miner did not answer.";
    } else if (agent.status === "pending") {
      text = agent.paid ? "Waiting for approval at the gate." : "Not started yet.";
    } else {
      text = "Running.";
    }
    items.push({
      label: agent.role,
      status: agent.status === "answered" ? claimStatus : "unknown",
      text,
      source: agent.paid ? `Telegraph · ${agent.role}` : `${agent.role} · ${planAgent.minerSlug}`,
    });
  }
  for (const clause of run.plan.assessments ?? []) {
    const derived = deriveJudgementNote(clause, run.agents);
    if (derived) {
      items.push({
        label: clause,
        status: "unknown",
        text: derived,
        source: "hive · derived from live answers",
        derived: true,
      });
    } else {
      items.push({
        label: clause,
        status: "unknown",
        text: "No miner answers judgement questions directly. The live answers above are the inputs; deep verification is opt-in.",
        source: "hive",
      });
    }
  }
  return items;
}
