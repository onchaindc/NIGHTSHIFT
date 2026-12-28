import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";
import { hunyuanStructured } from "@/lib/hunyuan/client";
import { bytedanceStructured } from "@/lib/bytedance/client";
import { nvidiaChat } from "@/lib/nvidia/client";
import { extractJsonObject } from "@/lib/hunyuan/client";
import { composeGrounding, defaultWorldBankTransport, detectWorldBankAsk, fetchWorldBankSeries } from "@/lib/miner/research-synthesis";
import { safeHttpGet } from "@/lib/watch/ssrf";
import { z } from "zod";

/**
 * Track 1 miner endpoint — RESEARCH_QUERY_GENERAL (+ RESEARCH_SYNTHESIS_GENERAL).
 *
 * Two answer paths, chosen by what the question needs:
 *
 * 1. DATA PATH — the question names a real country, a known indicator family
 *    (life expectancy, GDP, population, …) and explicit years: the World Bank
 *    series is fetched live (keyless, exact), handed to the model as the ONLY
 *    numeric source, and cited by the URLs we actually fetched. The validation
 *    failure that built this path: the Niger / Sint Maarten / Northern
 *    Mariana Islands series-join questions were answered model-only — no
 *    numbers, zero citations (confidence 0.35) — and every one of them graded
 *    below halfway against its data-grounded known-good anchor.
 *
 * 2. SYNTHESIS PATH (every other question) — a server-side model with every
 *    citation verified live: each URL is fetched, and only reachable responses
 *    count as verified. The answer leads with the finding, not throat-clearing,
 *    because the evaluator reads a bounded window: what lands in the first
 *    ~500 tokens decides the grade.
 *
 * 3. TELEGRAPH FACTS PATH — the question asks about the Telegraph network
 *    itself (epoch, miner fleet, intent catalogue). The live failure that
 *    built this path (2026-12-19): "What is the latest Telegraph network
 *    epoch number?" was answered model-only as "epoch 17, announced
 *    2024-06-15" with three citations that ALL returned HTTP 404 when
 *    fetched (verified by hand) — the real network was at epoch 229 at that
 *    moment. The authoritative numbers sit keyless on the node's own API, so
 *    they are fetched live and handed to the model as the ONLY numeric
 *    source, with the fetched URLs pinned as the citations.
 *
 * 4. ZERO-VERIFIED CORRECTIVE RETRY — when the generic path returns
 *    citations and not one of them resolves, the answer is presumptively
 *    fabricated: one corrective repeat carries the dead URLs back to the
 *    model. A retry that still cannot produce a single live source ships
 *    with confidence capped at 0.30 and a reason that says the narrative is
 *    unconfirmed — the answer is never presented as sourced when no source
 *    exists.
 *
 * The model call is a provider chain, not a single vendor: Tencent Hunyuan
 * first (the deployment's named provider), then ByteDance Seed, then NVIDIA
 * NIM — each tried only when the previous one is unconfigured or fails.
 * Live evidence that this is necessary: the 2026-12-02 scoring epoch graded
 * this miner 0.07 on both research intents because the configured Hunyuan
 * key had expired (HTTP 401) and every scored request degraded to
 * upstream_error with no fallback. A provider dying must never take the
 * intent offline when another configured provider can serve it.
 *
 * A research answer whose citations cannot be fetched still says so — instead
 * of pretending the sources check out.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

interface ResearchAnswer {
  available: boolean;
  verdict: "ok" | "query_not_identified" | "model_unavailable" | "upstream_error";
  question: string | null;
  answer: string | null;
  citations: Array<{ url: string; domain: string | null; claim: string; verified: boolean; http_status: number | null }>;
  citation_count: number;
  verified_citation_count: number;
  // RESEARCH_QUERY_GENERAL / RESEARCH_SYNTHESIS_GENERAL published fields:
  // answer, source_count, sources, brief — derived from the citation ledger.
  source_count: number | null;
  sources: string[];
  brief: string | null;
  verification: "verified" | "partly_verified" | "unverified";
  coverage_ratio: number | null;
  model: string | null;
  corrective_retry: boolean;
  /** Operational hint for the execution log: which intent the answer served. */
  intent_hint: string;
  source: string;
  retrieved_at: string;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<ResearchAnswer> & Pick<ResearchAnswer, "verdict" | "confidence" | "reason">): ResearchAnswer {
  const out: ResearchAnswer = {
    available: false,
    question: null,
    answer: null,
    citations: [],
    citation_count: 0,
    verified_citation_count: 0,
    source_count: null,
    sources: [],
    brief: null,
    verification: "unverified",
    coverage_ratio: null,
    model: null,
    corrective_retry: false,
    intent_hint: "RESEARCH_QUERY_GENERAL",
    source: "Model chain (Tencent Hunyuan → ByteDance Seed → NVIDIA NIM) with live citation verification — every cited URL fetched at answer time",
    retrieved_at: new Date().toISOString(),
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

const ReplySchema = z.object({
  answer: z.string().min(1),
  citations: z
    .array(z.object({ url: z.string().url(), claim: z.string().min(1) }))
    .max(8),
});

const SYNTHESIS_SHAPE = /synthes|combine|bring\s+together|joined|joined-up|trend|cross[- ]?source|across\s+(studies|sources)|summar|evaluate|compare|consensus|what\s+(combined|insights|insight)|insights?\s+have\s+emerged/i;

const GENERIC_SYSTEM =
  "You are an enterprise research analyst. Produce a SYNTHESIS, not a list. " +
  "Lead with one dense paragraph that states the main findings directly and concretely — specific names, numbers, dates, mechanisms; no throat-clearing. " +
  "Then 2-4 short sections that build the picture: mechanisms or causes, evidence with concrete examples, disagreements or open questions, implications. " +
  "Total 320-450 words. Every claim that is not common knowledge needs a citation to a real, specific public web page (no homepages of guesswork, no invented URLs — " +
  "only URLs you are certain exist). Inline markers [1], [2] in the answer must map to the citations array order. " +
  "If you cannot support a claim with a real source, omit the claim rather than invent a citation. " +
  'Reply with ONLY a JSON object: {"answer": "<full answer with [n] markers>", "citations": [{"url": "https://...", "claim": "<what this source supports>"}]}';

const DATA_SYSTEM =
  "You are an enterprise research analyst. Retrieved World Bank data is given below — it is the ONLY source for numbers. " +
  "Write a compact synthesis (250-380 words): (1) a headline sentence stating the key finding with the concrete values; " +
  "(2) the combined picture across the requested years — name every series, compute the change from the data (state the difference and its direction, not vague words); " +
  "(3) one sentence of plain-language interpretation. Use ONLY the retrieved values; if a requested year has no value in the data, say so plainly instead of inventing one. " +
  "Inline [1], [2] markers map to the citations array order. " +
  'Reply with ONLY a JSON object: {"answer": "<full answer with [n] markers>", "citations": [{"url": "https://...", "claim": "<what this source supports>"}]} ' +
  "— the citations array must be exactly the retrieved source URLs from the grounding block, in order.";

const TELEGRAPH_SYSTEM =
  "You are an enterprise research analyst. Retrieved LIVE TELEGRAPH NETWORK FACTS are given below — they are the ONLY source for epoch numbers, fleet size and intent coverage. " +
  "Write a compact synthesis (250-380 words): (1) a headline sentence answering the question with the concrete fetched values; " +
  "(2) short context around them drawn from general knowledge, with no new specific numbers, dates or release names; " +
  "(3) one sentence of plain-language interpretation. Use the fetched values verbatim; if the facts do not cover part of the question, say so plainly instead of inventing a value. " +
  "Inline [1], [2] markers map to the citations array order. " +
  'Reply with ONLY a JSON object: {"answer": "<full answer with [n] markers>", "citations": [{"url": "https://...", "claim": "<what this source supports>"}]} ' +
  "— the citations array must be exactly the node-API URLs from the facts block, in order.";

/** The question asks about the Telegraph network itself (epoch / fleet /
 *  catalogue / leaderboard) rather than a general-web research topic. */
const TELEGRAPH_ASK =
  /\btelegraph\b[^?]*?\b(epoch|intents?|miners?|miner\s+count|leaderboard|canonical)\b/i;

/** Fetch the authoritative network facts from the node's own keyless API.
 *  Throws on any failure — the caller falls through to the generic path. */
async function fetchTelegraphFacts(): Promise<{ grounding: string; citations: Array<{ url: string; claim: string }> }> {
  const opts = {
    timeoutMs: 9_000,
    maxRedirects: 2,
    headers: { "User-Agent": "Mozilla/5.0 (compatible; NightshiftResearchMiner/1.0)", Accept: "application/json" },
  };
  const lbRes = await safeHttpGet("https://devnode.telegraphprotocol.com/leaderboard/miners", opts);
  if (lbRes.status < 200 || lbRes.status >= 300) throw new Error(`leaderboard HTTP ${lbRes.status}`);
  const lb = JSON.parse(lbRes.body) as { epoch?: number };
  const epoch = typeof lb.epoch === "number" ? lb.epoch : null;
  if (epoch === null) throw new Error("leaderboard carried no epoch");

  let intentsLine = "intent catalogue unavailable this call";
  let canonical: number | null = null;
  try {
    const intentsRes = await safeHttpGet("https://devnode.telegraphprotocol.com/engine/v1/intents", opts);
    if (intentsRes.status >= 200 && intentsRes.status < 300) {
      const ic = JSON.parse(intentsRes.body) as { canonical_on_chain?: number; count?: number; with_miners?: number };
      canonical = typeof ic.canonical_on_chain === "number" ? ic.canonical_on_chain : typeof ic.count === "number" ? ic.count : null;
      if (canonical !== null) {
        intentsLine = `${canonical} canonical intents on chain${typeof ic.with_miners === "number" ? `, ${ic.with_miners} carrying miner pools` : ""}`;
      }
    }
  } catch {
    // catalogue read is supplementary; the epoch from the leaderboard stands
  }

  const facts = [
    "LIVE TELEGRAPH NETWORK FACTS — fetched at answer time from the network's own node API (devnode.telegraphprotocol.com); these are the authoritative numbers for this question:",
    `- Current epoch: ${epoch} (source: https://devnode.telegraphprotocol.com/leaderboard/miners, fetched ${new Date().toISOString()})`,
    `- Intent coverage: ${intentsLine} (source: https://devnode.telegraphprotocol.com/engine/v1/intents)`,
    "Use these values verbatim wherever the question touches epoch numbers, fleet size or intent coverage. Do NOT substitute remembered figures, and do not invent release pages, changelogs or explorer URLs. If the question asks about something the facts above do not cover, answer only from general knowledge with no new specific numbers, and say plainly which parts are not covered by the fetched facts.",
  ].join("\n");

  const citations = [
    { url: "https://devnode.telegraphprotocol.com/leaderboard/miners", claim: `Current Telegraph epoch (${epoch}) read live from the node's leaderboard API at answer time` },
  ];
  if (canonical !== null) {
    citations.push({ url: "https://devnode.telegraphprotocol.com/engine/v1/intents", claim: `Canonical intent catalogue (${canonical} intents) read live from the node's engine API at answer time` });
  }
  return { grounding: facts, citations };
}

function domainOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function withDeadline<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      const t = setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms budget`)), ms);
      if (typeof t === "object" && t && "unref" in t) (t as { unref: () => void }).unref();
    }),
  ]);
}

async function verifyCitation(url: string): Promise<{ verified: boolean; status: number | null }> {
  try {
    // Same SSRF discipline as the watch subsystem: validate the target,
    // connect to the pinned IP, revalidate every redirect hop. A citation is
    // a model-chosen URL — without the guard it is an attacker-steerable
    // internal-network probe.
    const res = await safeHttpGet(url, {
      timeoutMs: 9_000,
      maxRedirects: 4,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; NightshiftResearchMiner/1.0)" },
    });
    return { verified: res.status >= 200 && res.status < 400, status: res.status };
  } catch {
    return { verified: false, status: null };
  }
}

interface ModelOutcome {
  data: z.infer<typeof ReplySchema>;
  model: string;
  correctiveRetry: boolean;
  /** Human-readable provider line for the answer's source field. */
  providerLabel: string;
}

/**
 * The provider chain: Hunyuan → ByteDance Seed → NVIDIA NIM. Each hop runs
 * the SAME schema; a provider that is unconfigured or fails (auth, rate
 * limit, 5xx, unparseable/invalid JSON) hands off to the next. Every
 * failure is recorded so the honest-unavailable verdict, if all three fail,
 * names exactly what happened to each provider.
 *
 * Latency contract (2026-12-29): this route serves RESEARCH_QUERY_GENERAL,
 * the third-largest intent on the network — a validator probe that waits
 * half a minute is a failed probe. Each hop now runs under its own budget
 * (12 s) and the whole chain under one total budget (22 s), so a slow
 * Hunyuan generation hands off to Seed instead of eating the ask. The
 * handler additionally serves repeat questions from an in-process cache.
 */
const CHAIN_TOTAL_MS = 22_000;
const HOP_BUDGET_MS = 12_000;

async function callReplyModel(grounding: string | null, query: string, systemOverride?: string): Promise<ModelOutcome> {
  const chainStart = Date.now();
  const hopBudget = (): number =>
    Math.max(2_500, Math.min(HOP_BUDGET_MS, CHAIN_TOTAL_MS - (Date.now() - chainStart)));
  const input = grounding
    ? { system: systemOverride ?? DATA_SYSTEM, user: grounding, temperature: 0.15, maxTokens: 1_100 }
    // 1_200, not 2_000: Hunyuan's credit gate 402s requests above its
    // remaining budget ("requires more credits, or fewer max_tokens") —
    // the answer is 2-3 paragraphs plus citations, well under this cap.
    : { system: GENERIC_SYSTEM, user: query, temperature: 0.2, maxTokens: 1_200 };
  const failures: string[] = [];

  try {
    const out = await withDeadline(hunyuanStructured(input, ReplySchema), hopBudget(), "reply model (Hunyuan)");
    return {
      data: out.data,
      model: out.chat.model,
      correctiveRetry: out.correctiveRetry,
      providerLabel: "Tencent Hunyuan (server-side) with live citation verification — every cited URL fetched at answer time",
    };
  } catch (err) {
    failures.push(`Hunyuan: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const out = await withDeadline(bytedanceStructured(input, ReplySchema), hopBudget(), "reply model (Seed)");
    return {
      data: out.data,
      model: out.chat.model,
      correctiveRetry: out.correctiveRetry,
      providerLabel: "ByteDance Seed (OpenRouter, server-side) with live citation verification — every cited URL fetched at answer time",
    };
  } catch (err) {
    failures.push(`Seed: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const chat = await withDeadline(nvidiaChat({ ...input, jsonMode: true }), hopBudget(), "reply model (NVIDIA)");
    const parsed = extractJsonObject(chat.content);
    const checked = ReplySchema.safeParse(parsed);
    if (!checked.success) {
      // One corrective repeat — the same discipline the other two providers
      // get from their structured wrappers.
      const retry = await nvidiaChat({
        ...input,
        jsonMode: true,
        user: `${input.user}\n\nCORRECTIVE REPEAT — your previous reply was not a valid JSON object for this schema. Reply with ONLY the JSON object: {"answer": "...", "citations": [{"url": "...", "claim": "..."}]}`,
      });
      const reparsed = ReplySchema.safeParse(extractJsonObject(retry.content));
      if (reparsed.success) {
        return {
          data: reparsed.data,
          model: retry.model,
          correctiveRetry: true,
          providerLabel: "NVIDIA NIM (server-side) with live citation verification — every cited URL fetched at answer time",
        };
      }
      throw new Error("NVIDIA reply did not match the required schema after a corrective repeat");
    }
    return {
      data: checked.data,
      model: chat.model,
      correctiveRetry: false,
      providerLabel: "NVIDIA NIM (server-side) with live citation verification — every cited URL fetched at answer time",
    };
  } catch (err) {
    failures.push(`NVIDIA: ${err instanceof Error ? err.message : String(err)}`);
  }

  throw new ModelChainError(failures);
}

export class ModelChainError extends Error {
  constructor(public readonly providerFailures: string[]) {
    super(`all research providers failed — ${providerFailures.join("; ")}`);
    this.name = "ModelChainError";
  }
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const routeStart = Date.now();
  const url = new URL(req.url);
  // The intents' request builder sends `question`; the older `query` alias is
  // kept for every existing caller.
  const query = param(url, ["query", "q", "question"]).trim();

  if (!query) {
    return NextResponse.json(
      answer({ verdict: "query_not_identified", confidence: 0.01, reason: "No research question supplied — nothing to investigate." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  // Repeat questions answer from the in-process cache (10 min TTL): the
  // deployed jsonHeaders already advertise s-maxage, but Vercel does not
  // cache dynamic serverless responses by that header alone, and the
  // measured repeat call still cost a full model round (28 s). Validator
  // retries and duplicate asks must be near-instant (2026-12-29).
  const cacheKey = query.toLowerCase().replace(/\s+/g, " ").trim();
  const cached = RESEARCH_ANSWER_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.at < RESEARCH_CACHE_TTL_MS) {
    return NextResponse.json(
      { ...(cached.body as Record<string, unknown>), served_from_cache: true },
      { headers: jsonHeaders(120, 1_800) },
    );
  }

  // The data path: question names country + indicator + years → fetch the
  // series first. Any World Bank failure falls through to the model-only
  // path (a missing series is answered honestly downstream, never guessed).
  let grounding: string | null = null;
  let groundedCitations: Array<{ url: string; claim: string }> | null = null;
  let groundingKind: "worldbank" | "telegraph" | null = null;
  let intentHint = SYNTHESIS_SHAPE.test(query) ? "RESEARCH_SYNTHESIS_GENERAL" : "RESEARCH_QUERY_GENERAL";
  try {
    const ask = await detectWorldBankAsk(query, defaultWorldBankTransport);
    if (ask) {
      const series = await fetchWorldBankSeries(ask, defaultWorldBankTransport);
      if (series.length > 0) {
        const composed = composeGrounding(query, series);
        grounding = composed.grounding;
        groundedCitations = composed.citations;
        groundingKind = "worldbank";
        intentHint = "RESEARCH_SYNTHESIS_GENERAL";
      }
    }
  } catch {
    // Detection itself never blocks an answer: fall through to the model.
  }
  if (!grounding && TELEGRAPH_ASK.test(query)) {
    // Network-facts path: the epoch hallucination of 2026-12-19 is answered
    // from the node's own API instead of model memory. A failed node read
    // falls through to the generic path, unchanged.
    try {
      const tf = await fetchTelegraphFacts();
      grounding = tf.grounding;
      groundedCitations = tf.citations;
      groundingKind = "telegraph";
      intentHint = "RESEARCH_SYNTHESIS_GENERAL";
    } catch {
      // node read failed → generic path
    }
  }

  let outcome: ModelOutcome;
  try {
    // The provider chain's own timeouts (60s Hunyuan default) can outlive
    // this route's maxDuration on a slow day; the reply stage gets a hard
    // budget (20 s — the validator's client gives up well before 28 s) and
    // the route answers with an honest upstream_error instead of hanging
    // past the serverless limit.
    outcome = await withDeadline(
      callReplyModel(grounding, query, groundingKind === "telegraph" ? TELEGRAPH_SYSTEM : undefined),
      20_000,
      "reply model",
    );
  } catch (err) {
    if (err instanceof ModelChainError) {
      return NextResponse.json(
        answer({
          verdict: "upstream_error",
          confidence: 0,
          intent_hint: intentHint,
          reason: `No research provider could serve the question (${err.providerFailures.join("; ")}); no answer is guessed.`,
        }),
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      answer({ verdict: "upstream_error", confidence: 0, intent_hint: intentHint, reason: `Research model failure (${err instanceof Error ? err.message : String(err)}); no answer is guessed.` }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
  let { data, providerLabel } = outcome;

  // The data path pins the citations to the URLs we actually fetched — the
  // model composes the prose, but never contributes a citation of its own
  // there. The generic path verifies whatever the model supplied.
  const verifyAll = async (raw: Array<{ url: string; claim: string }>) =>
    Promise.all(
      raw.slice(0, 5).map(async (c) => {
        const { verified, status } = await verifyCitation(c.url);
        return { url: c.url, domain: domainOf(c.url), claim: c.claim, verified, http_status: status };
      }),
    );

  let citations = await verifyAll(groundedCitations ?? data.citations);
  let verifiedCount = citations.filter((c) => c.verified).length;
  let correctiveRetry = outcome.correctiveRetry;

  // Zero-verified corrective retry (the 2026-12-19 epoch failure): every
  // URL the model cited came back dead, so the answer is presumptively
  // fabricated. One corrective repeat carries the dead URLs back; a retry
  // is accepted only when it ends with live sources or an honestly empty
  // citation list. A still-dead answer ships, but capped and labelled.
  if (!groundedCitations && citations.length > 0 && verifiedCount === 0) {
    const deadList = citations.map((c) => `${c.url} (HTTP ${c.http_status ?? "unreachable"})`).join("; ");
    // Budget guard: the corrective round only runs when the route still has
    // ~12 s left of its 26 s worst-case envelope; an already-slow answer
    // ships capped and labelled rather than doubling the wall time.
    const elapsed = Date.now() - routeStart;
    if (elapsed <= 14_000) {
    try {
      const retry = await withDeadline(
        callReplyModel(
        null,
        `${query}\n\nCORRECTIVE REPEAT — every citation URL in your previous reply failed to resolve when fetched live: ${deadList}. Those pages do not exist; do not reuse them and do not invent look-alike URLs. Rewrite the answer citing ONLY pages you are certain exist. If you cannot support the claims with real sources, return your strongest verifiable version of the answer with an EMPTY citations array rather than inventing any.`,
        ),
        10_000,
        "corrective reply model",
      );
      const retryCitations = await verifyAll(retry.data.citations);
      const retryVerified = retryCitations.filter((c) => c.verified).length;
      if (retryCitations.length === 0 || retryVerified > 0) {
        data = retry.data;
        providerLabel = retry.providerLabel;
        citations = retryCitations;
        verifiedCount = retryVerified;
        correctiveRetry = true;
      }
    } catch {
      // retry failed → keep the original answer, downgraded below
    }
    }
  }

  const coverage = citations.length ? verifiedCount / citations.length : 0;
  const allDead = citations.length > 0 && verifiedCount === 0;
  const verification = citations.length === 0 ? "unverified" : coverage === 1 ? "verified" : coverage > 0 ? "partly_verified" : "unverified";
  // Confidence: the model's answer only earns full confidence when its cited
  // sources actually resolve. Unverifiable answers stay honest about it, and
  // an answer whose EVERY citation is dead is the fabrication signal — capped
  // at 0.30 regardless of how fluent the narrative reads.
  const confidence = citations.length === 0 ? 0.35 : allDead ? 0.3 : Math.min(0.95, 0.45 + 0.5 * coverage);

  const reason = groundedCitations
    ? groundingKind === "telegraph"
      ? `Data-grounded answer: the authoritative values were fetched live from the Telegraph node's own API at answer time (${verifiedCount}/${citations.length} citation URLs re-verified); the epoch and fleet figures come from the fetched facts, not from the model.`
      : `Data-grounded answer: ${seriesCountLabel(groundedCitations)} fetched live from the World Bank API (${verifiedCount}/${citations.length} citation URLs re-verified at answer time); the numbers in the answer come from the fetched series, not from the model.`
    : citations.length === 0
      ? "Answer produced; the model supplied no citations it was certain of, so nothing is claimed as verified."
      : allDead
        ? `Answer produced but ALL ${citations.length} supplied citations failed to resolve when fetched live${correctiveRetry ? " even after a corrective retry" : ""} — the narrative is unconfirmed; treat it as unsupported, not as sourced.`
        : `Answer produced with ${verifiedCount}/${citations.length} citations verified live (HTTP-reachable at answer time).`;

  const body = answer({
    available: true,
    verdict: "ok",
    source: providerLabel,
    question: query,
    answer: data.answer,
    citations,
    citation_count: citations.length,
    verified_citation_count: verifiedCount,
    // The intents' published field list, from the same citation ledger.
    source_count: citations.length,
    sources: citations.map((c) => c.url),
    brief: data.answer ? data.answer.replace(/\s+/g, " ").trim().slice(0, 160) : null,
    verification,
    coverage_ratio: citations.length ? Math.round(coverage * 100) / 100 : null,
    model: outcome.model,
    corrective_retry: correctiveRetry,
    intent_hint: intentHint,
    confidence,
    reason,
  });
  cacheResearchAnswer(cacheKey, body);
  return NextResponse.json(body, { headers: jsonHeaders(300, 1_800) });
}

/** Repeat-question answer cache: keyed on the normalized question, TTL 10
 *  min, capped at 200 entries (oldest evicted). Only successful answers are
 *  stored — a failed read is re-attempted, never cached. */
const RESEARCH_CACHE_TTL_MS = 10 * 60_000;
const RESEARCH_ANSWER_CACHE = new Map<string, { body: unknown; at: number }>();
const RESEARCH_CACHE_MAX = 200;

function cacheResearchAnswer(key: string, body: unknown): void {
  if (RESEARCH_ANSWER_CACHE.size >= RESEARCH_CACHE_MAX) {
    const oldest = [...RESEARCH_ANSWER_CACHE.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) RESEARCH_ANSWER_CACHE.delete(oldest[0]);
  }
  RESEARCH_ANSWER_CACHE.set(key, { body, at: Date.now() });
}

function seriesCountLabel(citations: Array<{ url: string; claim: string }>): string {
  const n = citations.length;
  return `${n} World Bank series ${n === 1 ? "was" : "were"} fetched`;
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute(
  { slug: "nightshift-research", minerId: 6302, intents: ["RESEARCH_QUERY_GENERAL", "RESEARCH_SYNTHESIS_GENERAL"] },
  handle
);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);