/**
 * Beehive runner + verifier + run store.
 *
 * Runs the planned agents in parallel against this deployment's keyless miner
 * endpoints, records every outcome verbatim, then asks the independent Praman
 * Desk verifier to check the combined answers. Nothing is paid and no wallet
 * is touched: step 1 is free-only. Verification is never faked — an
 * unreachable verifier is recorded as "unavailable".
 */

import { randomUUID } from "node:crypto";

import type { NetworkIntent } from "@/lib/explorer/network";
import { verifyOutputWithPraman } from "@/lib/praman";
import { persistence } from "@/lib/storage";
import { planHive } from "./plan";
import type {
  HiveAgentPlan,
  HiveAgentResult,
  HiveRun,
  HiveVerification,
} from "./types";

export interface HiveVerifierInput {
  question: string;
  answer: string;
  evidence: unknown[];
}

export interface HiveVerifierOutput {
  verdict: string;
  approved: boolean;
  summary: string | null;
  reason: string | null;
  model: string | null;
  minerId: string | null;
  counts: { verified: number; contradicted: number; missingEvidence: number } | null;
}

export interface HiveDeps {
  fetchImpl: typeof fetch;
  verify: (input: HiveVerifierInput) => Promise<HiveVerifierOutput>;
  now: () => number;
  timeoutMs: number;
}

export function defaultHiveDeps(): HiveDeps {
  return {
    fetchImpl: fetch,
    verify: async (input) => {
      const result = await verifyOutputWithPraman(input);
      return {
        verdict: result.verdict,
        approved: result.approved,
        summary: result.summary,
        reason: result.reason,
        model: result.model,
        minerId: result.provenance.minerId,
        counts: result.counts,
      };
    },
    now: () => Date.now(),
    timeoutMs: 15_000,
  };
}

async function askOne(
  agent: HiveAgentPlan,
  origin: string,
  deps: HiveDeps,
): Promise<HiveAgentResult> {
  const started = deps.now();
  const checkedAt = new Date(deps.now()).toISOString();
  const url = `${origin.replace(/\/+$/, "")}${agent.endpoint}?query=${encodeURIComponent(agent.query)}`;
  const base = {
    agentId: agent.id,
    role: agent.role,
    minerSlug: agent.minerSlug,
    endpoint: agent.endpoint,
    intent: agent.intent,
    query: agent.query,
  };
  const fail = (error: string): HiveAgentResult => ({
    ...base,
    status: "unavailable",
    available: false,
    verdict: null,
    answer: null,
    confidence: null,
    source: null,
    latencyMs: deps.now() - started,
    checkedAt,
    error: error.slice(0, 300),
    raw: null,
  });

  try {
    const res = await deps.fetchImpl(url, {
      headers: { Accept: "application/json", "User-Agent": "nightshift-hive/1.0" },
      signal: AbortSignal.timeout(deps.timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) return fail(`miner answered HTTP ${res.status}`);

    const parsed = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return fail("miner returned no JSON object");
    }

    const available = parsed.available === true;
    const answer =
      typeof parsed.answer === "string" && parsed.answer.trim()
        ? parsed.answer.trim()
        : typeof parsed.reason === "string" && parsed.reason.trim()
          ? parsed.reason.trim()
          : null;
    const status: HiveAgentResult["status"] = available
      ? "answered"
      : answer
        ? "refused"
        : "unavailable";

    return {
      ...base,
      status,
      available,
      verdict: typeof parsed.verdict === "string" ? parsed.verdict : null,
      answer,
      confidence: typeof parsed.confidence === "number" ? parsed.confidence : null,
      source: typeof parsed.source === "string" ? parsed.source.slice(0, 200) : null,
      latencyMs: deps.now() - started,
      checkedAt,
      error: status === "unavailable" ? (answer ?? "miner returned no answer or reason") : null,
      raw: parsed,
    };
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

function mapVerdict(output: Pick<HiveVerifierOutput, "verdict" | "approved">): HiveVerification["status"] {
  const text = output.verdict.toUpperCase();
  if (/CONTRADICT/.test(text)) return "contradicted";
  if (output.approved || /SUPPORTED|VERIFIED|PASS/.test(text)) return "verified";
  return "hold";
}

async function verifyAnswers(
  question: string,
  agents: HiveAgentResult[],
  deps: HiveDeps,
): Promise<HiveVerification> {
  const checkedAt = new Date(deps.now()).toISOString();
  const answered = agents.filter((a) => a.status === "answered" && a.answer);
  const blank = {
    verdict: null,
    summary: null,
    reason: null,
    verifier: "Praman Desk verifier",
    verifierMinerId: null,
    counts: null,
    checkedAt,
    error: null,
  };
  if (answered.length === 0) {
    return {
      ...blank,
      status: "not_run",
      verifier: null,
      reason: "No agent answered, so there was nothing to verify.",
    };
  }

  const answer = answered.map((a) => `[${a.role}] ${a.answer}`).join("\n\n");
  const evidence = answered.map((a) => ({
    agent: a.role,
    miner: a.minerSlug,
    intent: a.intent,
    answer: a.answer,
  }));

  try {
    const output = await deps.verify({ question, answer, evidence });
    return {
      status: mapVerdict(output),
      verdict: output.verdict,
      summary: output.summary,
      reason: output.reason,
      verifier: output.model ? `Praman Desk verifier (${output.model})` : "Praman Desk verifier",
      verifierMinerId: output.minerId,
      counts: output.counts,
      checkedAt,
      error: null,
    };
  } catch (err) {
    return {
      ...blank,
      status: "unavailable",
      error: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
    };
  }
}

export async function runHive(
  question: string,
  intents: NetworkIntent[],
  opts: { origin: string; deps?: Partial<HiveDeps> },
): Promise<HiveRun> {
  const deps: HiveDeps = { ...defaultHiveDeps(), ...(opts.deps ?? {}) };
  const plan = planHive(question, intents);
  const id = randomUUID();
  const clean = question.trim();
  const createdAt = new Date(deps.now()).toISOString();

  if (plan.unavailable || plan.agents.length === 0) {
    const reason = plan.unavailable ?? "No agent was planned.";
    return {
      id,
      question: clean,
      createdAt,
      completedAt: new Date(deps.now()).toISOString(),
      status: "unavailable",
      plan,
      agents: [],
      verification: {
        status: "not_run",
        verdict: null,
        summary: null,
        reason,
        verifier: null,
        verifierMinerId: null,
        counts: null,
        checkedAt: createdAt,
        error: null,
      },
      answered: 0,
      spendUsdCents: 0,
      note: reason,
      error: reason,
    };
  }

  const agents = await Promise.all(
    plan.agents.map((agent) => askOne(agent, opts.origin, deps)),
  );
  const answered = agents.filter((a) => a.status === "answered").length;
  const verification = await verifyAnswers(clean, agents, deps);
  const status: HiveRun["status"] = answered > 0 ? "completed" : "unavailable";
  const note =
    answered > 0
      ? `${answered} of ${agents.length} agent(s) answered. Verification: ${verification.status}. Free keyless run; $0 spent.`
      : `None of the ${agents.length} agent(s) returned an answer. Nothing was guessed. Free run; $0 spent.`;

  return {
    id,
    question: clean,
    createdAt,
    completedAt: new Date(deps.now()).toISOString(),
    status,
    plan,
    agents,
    verification,
    answered,
    spendUsdCents: 0,
    note,
    error: answered > 0 ? null : "no agent returned an answer",
  };
}

/* ------------------------------------------------------------------ */
/* Run store                                                           */
/* ------------------------------------------------------------------ */

const HIVE_STORE = "hive-runs";
const HIVE_STORE_LIMIT = 50;

export async function saveHiveRun(run: HiveRun): Promise<void> {
  await persistence().updateNamed<HiveRun[]>(HIVE_STORE, (current) => {
    const rows = Array.isArray(current) ? current : [];
    return [run, ...rows.filter((row) => row.id !== run.id)].slice(0, HIVE_STORE_LIMIT);
  });
}

export async function listHiveRuns(limit = 20): Promise<HiveRun[]> {
  const rows = await persistence().readNamed<HiveRun[]>(HIVE_STORE);
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, Math.max(0, Math.min(HIVE_STORE_LIMIT, limit)));
}

export async function getHiveRun(id: string): Promise<HiveRun | null> {
  const rows = await listHiveRuns(HIVE_STORE_LIMIT);
  return rows.find((row) => row.id === id) ?? null;
}
