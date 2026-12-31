import { NextRequest, NextResponse } from "next/server";
import { param, postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";
import { hunyuanChat } from "@/lib/hunyuan/client";
import { bytedanceChat } from "@/lib/bytedance/client";
import { nvidiaChat } from "@/lib/nvidia/client";

/**
 * Track 1 miner endpoint — CHAT_COMPLETION_GENERAL and LANGUAGE_GENERATION_GENERAL.
 *
 * "Reply with minified JSON only: {"needs": [...]}" → the model's reply, verbatim.
 *
 * The whole question goes to a server-side model and its text comes back
 * unchanged in `answer`. No research, no sources, no reformatting: a caller that
 * has composed its own instruction (another app's structured prompt, a writing
 * task) gets exactly what the model wrote, the way a general chat model answers.
 * The research miner is the wrong tool for that: it wraps the model in a
 * citation-verified synthesis and answers in its own shape.
 *
 * The model call is the research miner's provider chain (Tencent Hunyuan, then
 * ByteDance Seed, then NVIDIA NIM): the first provider that answers wins, each
 * under its own time budget so a slow one hands off instead of stalling the ask.
 * An empty question is refused, and when no provider answers the miner says so
 * (model_unavailable) rather than inventing text.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

/** Each model's budget, and the whole chain's, chosen so a run ends inside a caller's 30 s ask. A model that fails
 *  fast uses little of its budget, so in practice the last model in the chain gets most of the chain's budget: on the
 *  deployed site the last model answered in 3 to 11 seconds and was cut off at 12 twice in ten asks (31 December
 *  2026), so it is given more. The per-model budget can be set with NIGHTSHIFT_CHAT_HOP_MS (2,500 to 26,000). */
const DEFAULT_HOP_BUDGET_MS = 20_000;
const CHAIN_TOTAL_MS = 28_000;
/** Read at each ask, so a deployment can change it without a restart of the code path. */
function hopBudgetMs(): number {
  const setting = Number(process.env.NIGHTSHIFT_CHAT_HOP_MS);
  return Number.isFinite(setting) && setting >= 2_500 && setting <= 26_000 ? setting : DEFAULT_HOP_BUDGET_MS;
}
/** A question past this is not a question; it is a document. */
const MAX_QUESTION_CHARS = 12_000;
const MAX_OUTPUT_TOKENS = 1_200;
const SYSTEM =
  "You are a direct assistant. Carry out the request you are given exactly as written. " +
  "If it asks for JSON, reply with only the JSON and nothing else. " +
  "Finish every list you start: never cut your reply short, and do not add an introduction, a note or a code fence. " +
  "Where the request itself names a fixed reply for a case, use exactly that reply in that case and nothing else: " +
  "for example, if it says to reply with a given object when the words it quotes are random letters or say nothing about anyone's work, home, study or place, then that is the whole of your reply whenever that is so.";

type ModelInput = { system: string; user: string; temperature?: number; maxTokens?: number; jsonMode?: boolean };
type ModelOutput = { content: string; model: string; finishReason: string | null };
const CHAIN: { provider: string; run: (input: ModelInput) => Promise<ModelOutput> }[] = [
  { provider: "Tencent Hunyuan (server-side)", run: hunyuanChat },
  { provider: "ByteDance Seed (OpenRouter, server-side)", run: bytedanceChat },
  { provider: "NVIDIA NIM (server-side)", run: nvidiaChat },
];

export interface ChatAnswer {
  available: boolean;
  verdict: "answered" | "question_not_provided" | "question_too_long" | "model_unavailable";
  /** The question that was asked, as the miner received it. */
  question: string | null;
  /** The model's reply, verbatim. Null when no model answered. */
  answer: string | null;
  /** The same text, under the name the Telegraph chat intent uses. */
  reply: string | null;
  /** The opening of the reply, for a reader that shows one line. */
  brief: string | null;
  model: string | null;
  provider: string | null;
  /** "length" when the model stopped at its length limit, so the reply may be incomplete. */
  finish_reason: string | null;
  confidence: number;
  reason: string;
  /** A chat reply is general knowledge with no source. Always empty. */
  sources: string[];
  retrieved_at: string;
}

function answer(partial: Partial<ChatAnswer> & Pick<ChatAnswer, "verdict" | "confidence" | "reason">): ChatAnswer {
  const out: ChatAnswer = {
    available: false,
    question: null,
    answer: null,
    reply: null,
    brief: null,
    model: null,
    provider: null,
    finish_reason: null,
    sources: [],
    retrieved_at: new Date().toISOString(),
    ...partial,
  };
  if (out.answer != null && out.reply == null) out.reply = out.answer;
  return out;
}

const NO_STORE = { "Cache-Control": "no-store" };

function withDeadline<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      const t = setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms budget`)), ms);
      if (typeof t === "object" && t && "unref" in t) (t as { unref: () => void }).unref();
    }),
  ]);
}

/** Asks each provider in turn until one gives text. */
type Reply = Pick<ChatAnswer, "verdict" | "answer" | "brief" | "model" | "provider" | "finish_reason" | "confidence" | "reason">;

async function reply(question: string, jsonMode: boolean): Promise<{ out: Reply } | { failures: string[] }> {
  const chainStart = Date.now();
  const hopBudget = (): number => Math.max(2_500, Math.min(hopBudgetMs(), CHAIN_TOTAL_MS - (Date.now() - chainStart)));
  const input: ModelInput = { system: SYSTEM, user: question, temperature: 0.2, maxTokens: MAX_OUTPUT_TOKENS, jsonMode };
  const failures: string[] = [];
  for (const { provider, run } of CHAIN) {
    try {
      const res = await withDeadline(run(input), hopBudget(), provider);
      const content = String(res.content ?? "").trim();
      if (!content) {
        failures.push(`${provider}: empty reply`);
        continue;
      }
      return {
        out: {
          verdict: "answered",
          answer: content,
          brief: content.length > 200 ? `${content.slice(0, 200)}…` : content,
          model: res.model || provider,
          provider,
          finish_reason: res.finishReason ?? null,
          confidence: res.finishReason === "length" ? 0.5 : 0.8,
          reason: res.finishReason === "length" ? "The model stopped at its length limit, so the reply may be incomplete" : "Answered by a server-side language model from general knowledge; nothing was looked up",
        },
      };
    } catch (err) {
      failures.push(`${provider}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { failures };
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const question = param(url, ["question", "query", "prompt", "message", "q"]);
  if (!question) {
    return NextResponse.json(answer({ verdict: "question_not_provided", confidence: 0, reason: "No question was given. Pass the whole request as question (or query, prompt, message)." }), { status: 400, headers: NO_STORE });
  }
  if (question.length > MAX_QUESTION_CHARS) {
    return NextResponse.json(
      answer({ verdict: "question_too_long", question: null, confidence: 0, reason: `The question is ${question.length} characters; this miner takes at most ${MAX_QUESTION_CHARS}.` }),
      { status: 413, headers: NO_STORE },
    );
  }
  // The model is asked for strict JSON output when the caller says so, or when the request itself asks for a JSON
  // reply: a small model otherwise hands back JSON with a stray quote or a note after it. The question is sent
  // unchanged either way.
  const jsonMode =
    /^(1|true|yes|on)$/i.test(url.searchParams.get("json") ?? url.searchParams.get("json_mode") ?? "") ||
    (/\bjson\b/i.test(question) && /\b(reply|respond|answer|return|output|give)\b/i.test(question));
  const got = await reply(question, jsonMode);
  if ("failures" in got) {
    console.error("nightshift-chat: no provider answered", got.failures.join(" | "));
    return NextResponse.json(
      answer({ verdict: "model_unavailable", question, confidence: 0, reason: "No language model answered just now, so this miner has no reply. Try again in a minute." }),
      { status: 503, headers: NO_STORE },
    );
  }
  return NextResponse.json(answer({ available: true, question, ...got.out }), { status: 200, headers: NO_STORE });
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-chat", minerId: 0, intents: ["CHAT_COMPLETION_GENERAL", "LANGUAGE_GENERATION_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same answer with the body read as parameters. */
export const GET = route;
export const POST = postToGet(route);
