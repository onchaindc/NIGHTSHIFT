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

import { NextRequest } from "next/server";

import type { NetworkIntent } from "@/lib/explorer/network";
import { verifyOutputWithPraman } from "@/lib/praman";
import { verifyWithLlm, llmVerifierProvider } from "@/lib/hive/llm-verify";
import { persistence } from "@/lib/storage";
import { fleetHandler } from "./fleet-handlers";
import { planHive } from "./plan";
import { buildHiveBrief } from "./brief";
import type {
  HiveAgentPlan,
  HiveAgentResult,
  HivePlan,
  HiveRun,
  HiveVerification,
} from "./types";

export { buildHiveBrief } from "./brief";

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
  /**
   * Call the deployment's own miner route handlers in-process first (the
   * exact handler the network calls, without a round trip through the preview
   * tunnel). Falls back to HTTP at the origin when no handler exists or the
   * handler throws. Tests set this false to use their mock fetchImpl only.
   */
  inProcess: boolean;
  /** Number of extra attempts for a miner call that fails transiently. Default 2. */
  retries?: number;
}

export function defaultHiveDeps(): HiveDeps {
  return {
    fetchImpl: fetch,
    inProcess: true,
    retries: 2,
    verify: async (input) => {
      if (llmVerifierProvider()) {
        return verifyWithLlm(input);
      }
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

interface AgentReply {
  ok: boolean;
  status: number;
  parsed: Record<string, unknown> | null;
  error?: string;
}

/** Call the route handler in-process, with the same timeout bound as HTTP. */
async function inProcessReply(
  agent: HiveAgentPlan,
  origin: string,
  timeoutMs: number,
): Promise<AgentReply | null> {
  const handler = await fleetHandler(agent.dir);
  if (!handler) return null;
  const url = new URL(
    `${agent.endpoint}?query=${encodeURIComponent(agent.query)}`,
    origin || "http://nightshift.internal",
  );
  const req = new NextRequest(url, { headers: { Accept: "application/json" } });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("miner call timed out")), timeoutMs);
    timer.unref?.();
  });
  try {
    const res = await Promise.race([Promise.resolve(handler(req)), timeout]);
    const parsed = res.ok
      ? ((await res.json().catch(() => null)) as Record<string, unknown> | null)
      : null;
    return { ok: res.ok, status: res.status, parsed };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function httpReply(
  agent: HiveAgentPlan,
  origin: string,
  deps: HiveDeps,
): Promise<AgentReply> {
  const url = `${origin.replace(/\/+$/, "")}${agent.endpoint}?query=${encodeURIComponent(agent.query)}`;
  const res = await deps.fetchImpl(url, {
    headers: { Accept: "application/json", "User-Agent": "nightshift-hive/1.0" },
    signal: AbortSignal.timeout(deps.timeoutMs),
    cache: "no-store",
  });
  const parsed = res.ok
    ? ((await res.json().catch(() => null)) as Record<string, unknown> | null)
    : null;
  return { ok: res.ok, status: res.status, parsed };
}

async function askOneAttempt(
  agent: HiveAgentPlan,
  origin: string,
  deps: HiveDeps,
): Promise<HiveAgentResult> {
  const started = deps.now();
  const checkedAt = new Date(deps.now()).toISOString();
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
    let reply: AgentReply | null = null;
    if (deps.inProcess) {
      try {
        reply = await inProcessReply(agent, origin, deps.timeoutMs);
      } catch {
        reply = null; // fall through to the HTTP path
      }
    }
    const finalReply: AgentReply = reply ?? (await httpReply(agent, origin, deps));
    if (!finalReply.ok) return fail(`miner answered HTTP ${finalReply.status}`);
    reply = finalReply;

    const parsed = reply.parsed;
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

function isRetriableAgentResult(result: HiveAgentResult): boolean {
  if (result.status !== "unavailable") return false;
  const err = (result.error ?? "").toLowerCase();
  return /timed out|timeout|network|fetch failed|econn|http 5|http 429| 429 /.test(err) || /http 5\d\d/.test(err);
}

async function askOne(
  agent: HiveAgentPlan,
  origin: string,
  deps: HiveDeps,
): Promise<HiveAgentResult> {
  const maxAttempts = Math.max(1, (deps.retries ?? 2) + 1);
  let result: HiveAgentResult | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    result = await askOneAttempt(agent, origin, deps);
    if (result.status === "answered" || result.status === "refused") return result;
    if (!isRetriableAgentResult(result) || attempt === maxAttempts - 1) return result;
    await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
  }
  return result as HiveAgentResult;
}

function mapVerdict(output: Pick<HiveVerifierOutput, "verdict" | "approved">): HiveVerification["status"] {
  const text = output.verdict.toUpperCase();
  if (/CONTRADICT/.test(text)) return "contradicted";
  if (output.approved || /SUPPORTED|VERIFIED|PASS/.test(text)) return "verified";
  return "hold";
}

export async function verifyAnswers(
  question: string,
  agents: HiveAgentResult[],
  deps: HiveDeps,
): Promise<HiveVerification> {
  const checkedAt = new Date(deps.now()).toISOString();
  const answered = agents.filter((a) => a.status === "answered" && a.answer);
  const provider = llmVerifierProvider();
  const defaultVerifier =
    provider === "groq" ? "Groq verifier" : provider === "gemini" ? "Gemini verifier" : "Praman Desk verifier";
  const blank = {
    verdict: null,
    summary: null,
    reason: null,
    verifier: defaultVerifier,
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
    miner: a.paid ? `telegraph:${a.minerId ?? a.minerSlug}` : a.minerSlug,
    intent: a.intent,
    answer: a.answer,
    ...(a.paid ? { signalHash: a.signalHash ?? null, signalVerified: a.signalVerified ?? null } : {}),
  }));

  try {
    const output = await deps.verify({ question, answer, evidence });
    return {
      status: mapVerdict(output),
      verdict: output.verdict,
      summary: output.summary,
      reason: output.reason,
      verifier:
        output.model?.startsWith("groq:")
          ? "Groq verifier"
          : output.model?.startsWith("gemini:")
            ? "Gemini verifier"
            : output.model
              ? `Praman Desk verifier (${output.model})`
              : defaultVerifier,
      verifierMinerId: output.minerId,
      counts: output.counts,
      checkedAt,
      error: null,
    };
  } catch (err) {
    const errText = err instanceof Error ? err.message : String(err);
    const verifierLabel = /gemini/i.test(errText)
      ? "Gemini verifier"
      : /groq/i.test(errText)
        ? "Groq verifier"
        : defaultVerifier;
    return {
      ...blank,
      verifier: verifierLabel,
      status: "unavailable",
      error: errText.slice(0, 300),
    };
  }
}

export interface RunHiveOptions {
  origin: string;
  deps?: Partial<HiveDeps>;
  /** Reuse a caller-chosen run id (the API route persists progress under it). */
  runId?: string;
  /**
   * Called with a snapshot of the run at each state change (planned, each
   * agent running/done, verifying, final). Lets the API store progress so the
   * dashboard can poll a run while it is still in flight.
   */
  onProgress?: (run: HiveRun) => void | Promise<void>;
  /**
   * Precomputed plan (for example free agents plus gated paid agents priced by
   * the live catalog). When omitted the planner builds the free-only plan.
   */
  plan?: HivePlan;
  /**
   * When the plan carries paid agents, park the run here after the free agents
   * answer. Nothing is signed until a human approves the linked task.
   */
  approval?: { taskId: string; ceilingUsdCents: number };
  /**
   * Treasury Mode: the treasury sponsors the paid agents, so they start right
   * away (the engine task is not parked for approval). The engine task runs
   * the paid asks and the report step finishes the run.
   */
  sponsored?: boolean;
  /** Owning caller for privacy scoping of the persisted run. */
  owner?: string | null;
  /** Run the independent verifier (LLM/Praman) over the combined answers. Default false: an answer ships with its receipt and is re-derivable. */
  deepVerify?: boolean;
}

function pendingAgent(agent: HiveAgentPlan, checkedAt: string): HiveAgentResult {
  return {
    agentId: agent.id,
    role: agent.role,
    minerSlug: agent.minerSlug,
    endpoint: agent.endpoint,
    intent: agent.intent,
    query: agent.query,
    status: "pending",
    available: false,
    verdict: null,
    answer: null,
    confidence: null,
    source: null,
    latencyMs: 0,
    checkedAt,
    error: null,
    raw: null,
    ...(agent.paid
      ? {
          paid: true,
          minerId: agent.minerId ?? null,
          costUsdCents: 0,
          signalHash: null,
          receiptHash: null,
          txHash: null,
          signalVerified: null,
          signalNote: null,
        }
      : { paid: false }),
  };
}

export function isDeepVerifyEnabled(): boolean {
  const raw = (process.env.NIGHTSHIFT_ASK_DEEP_VERIFY ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export async function runHive(
  question: string,
  intents: NetworkIntent[],
  opts: RunHiveOptions,
): Promise<HiveRun> {
  const deps: HiveDeps = { ...defaultHiveDeps(), ...(opts.deps ?? {}) };
  const plan = opts.plan ?? planHive(question, intents);
  const id = opts.runId ?? randomUUID();
  const clean = question.trim();
  const createdAt = new Date(deps.now()).toISOString();
  const snapshot = (run: HiveRun): HiveRun => JSON.parse(JSON.stringify(run)) as HiveRun;
  const emit = async (run: HiveRun): Promise<void> => {
    run.brief = buildHiveBrief(run);
    if (opts.onProgress) await opts.onProgress(snapshot(run));
  };

  if (plan.unavailable || plan.agents.length === 0) {
    const reason = plan.unavailable ?? "No agent was planned.";
    const run: HiveRun = {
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
      owner: opts.owner ?? null,
    };
    await emit(run);
    return run;
  }

  const pending = plan.agents.map((agent) => pendingAgent(agent, createdAt));
  const freeAgents = plan.agents.filter((a) => !a.paid);
  const paidAgents = plan.agents.filter((a) => a.paid);
  const run: HiveRun = {
    id,
    question: clean,
    createdAt,
    completedAt: createdAt,
    status: "running",
    plan,
    agents: pending,
    verification: {
      status: "pending",
      verdict: null,
      summary: null,
      reason: null,
      verifier: null,
      verifierMinerId: null,
      counts: null,
      checkedAt: createdAt,
      error: null,
    },
    answered: 0,
    spendUsdCents: 0,
    note:
      freeAgents.length > 0
        ? `Running ${freeAgents.length} free agent(s) in parallel. Free keyless run; $0 spent.`
        : `${paidAgents.length} paid agent(s) wait for approval at the gate. Nothing was spent.`,
    error: null,
    ...(opts.approval
      ? { approval: { taskId: opts.approval.taskId, ceilingUsdCents: opts.approval.ceilingUsdCents, status: "awaiting_approval" as const }, spendLimitUsdCents: opts.approval.ceilingUsdCents }
      : {}),
    owner: opts.owner ?? null,
  };
  await emit(run);

  await Promise.all(
    freeAgents.map(async (agent) => {
      const index = plan.agents.indexOf(agent);
      run.agents[index] = {
        ...pendingAgent(agent, new Date(deps.now()).toISOString()),
        status: "running",
      };
      await emit(run);
      const result = await askOne(agent, opts.origin, deps);
      run.agents[index] = result;
      run.answered = run.agents.filter((a) => a.status === "answered").length;
      await emit(run);
    }),
  );

  // Paid agents never run on this free path. They wait at the approval gate,
  // linked to the engine task a human must approve before anything is signed.
  // Under Treasury Mode the treasury sponsors them, so they start right away
  // through the linked engine task and that task's report step finishes the run.
  if (paidAgents.length > 0) {
    if (opts.approval && opts.sponsored) {
      run.status = "running";
      run.approval = {
        taskId: opts.approval.taskId,
        ceilingUsdCents: opts.approval.ceilingUsdCents,
        status: "approved",
      };
      run.spendLimitUsdCents = opts.approval.ceilingUsdCents;
      run.note = `${run.answered} of ${freeAgents.length} free agent(s) answered. ${paidAgents.length} paid Telegraph agent(s) are sponsored by the treasury and start now (ceiling $${(opts.approval.ceilingUsdCents / 100).toFixed(2)}). Verification runs when they finish.`;
      await emit(run);
      return run;
    }
    if (opts.approval) {
      run.status = "awaiting_approval";
      run.approval = {
        taskId: opts.approval.taskId,
        ceilingUsdCents: opts.approval.ceilingUsdCents,
        status: "awaiting_approval",
      };
      run.spendLimitUsdCents = opts.approval.ceilingUsdCents;
      run.verification = {
        ...run.verification,
        status: "not_run",
        reason: "Paid agents wait for approval at the gate. Verification runs after the paid answers arrive.",
        checkedAt: new Date(deps.now()).toISOString(),
      };
      run.note = `${run.answered} of ${freeAgents.length} free agent(s) answered. ${paidAgents.length} paid Telegraph agent(s) wait for approval at the gate (up to $${(opts.approval.ceilingUsdCents / 100).toFixed(2)}). Nothing was spent.`;
      await emit(run);
      return run;
    }
    // No gate was provided: the paid agents stay unasked, honestly.
    for (const agent of paidAgents) {
      const index = plan.agents.indexOf(agent);
      run.agents[index] = {
        ...run.agents[index],
        status: "unavailable",
        error: "Paid agent was not approved, so no paid ask ran.",
      };
    }
  }

  run.status = "verifying";
  run.verification = { ...run.verification, checkedAt: new Date(deps.now()).toISOString() };
  run.note =
    freeAgents.length === 0 && paidAgents.length > 0
      ? `No paid agent was approved, so nothing answered. $0 spent.`
      : `${run.answered} of ${freeAgents.length} agent(s) answered. Asking the independent verifier. Free run; $0 spent.`;
  await emit(run);

  const shouldVerify =
    opts.deepVerify === true || isDeepVerifyEnabled();
  const verification = shouldVerify
    ? await verifyAnswers(clean, run.agents, deps)
    : {
        status: "not_run" as const,
        verdict: null,
        summary: null,
        reason:
          "Deep verification is off. Each answer ships with its receipt (signal hash) and can be re-derived; the LLM judge is opt-in.",
        verifier: null,
        verifierMinerId: null,
        counts: null,
        checkedAt: new Date(deps.now()).toISOString(),
        error: null,
      };
  const status: HiveRun["status"] = run.answered > 0 ? "completed" : "unavailable";
  const note =
    run.answered > 0
      ? `${run.answered} of ${freeAgents.length} agent(s) answered. Verification: ${verification.status}.${paidAgents.length > 0 ? ` ${paidAgents.length} paid agent(s) were not approved.` : ""} Free keyless run; $0 spent.`
      : `None of ${freeAgents.length} agent(s) returned an answer. Nothing was guessed. Free run; $0 spent.`;

  run.status = status;
  run.verification = verification;
  run.completedAt = new Date(deps.now()).toISOString();
  run.note = note;
  run.error = run.answered > 0 ? null : "no agent returned an answer";
  await emit(run);
  return run;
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
