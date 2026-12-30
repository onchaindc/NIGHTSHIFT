import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — SENTIMENT_ANALYSIS_GENERAL.
 *
 * Answers "what is the sentiment of this text?" with a fully deterministic
 * lexicon method (AFINN-style word scores, a three-word negation window and
 * intensifier/dampener multipliers) computed in-process — no model, no
 * upstream read, no cost. The method is disclosed in every answer: this is a
 * transparent word-list scorer, not an LLM judgment, and the confidence is
 * scaled by how much of the text the lexicon actually matched. An
 * unmatched text is honestly neutral at low confidence, never invented.
 *
 * Scored fields: score (raw lexicon points), score_normalized (-1..1),
 * label (positive/negative/mixed/neutral), positive_hits, negative_hits,
 * negated_hits, matched_terms.
 */

export const runtime = "nodejs";
export const maxDuration = 15;

const SOURCE = "deterministic AFINN-style lexicon, computed in-process (no network read)";

/** AFINN-style scores: -5..5. Compact working set of the highest-signal words. */
const LEXICON: Record<string, number> = {
  amazing: 4, awesome: 4, excellent: 3, outstanding: 4, fantastic: 4, superb: 4,
  great: 3, good: 2, nice: 2, love: 3, loved: 3, loves: 3, like: 1, liked: 1,
  happy: 2, delighted: 3, pleased: 2, satisfied: 2, recommend: 2, recommended: 2,
  reliable: 2, helpful: 2, friendly: 2, smooth: 1, fast: 1, quick: 1, clean: 1,
  perfect: 3, flawless: 3, best: 3, wins: 2, win: 2, success: 2, successful: 2,
  gain: 2, gains: 2, profit: 2, growth: 2, improve: 1, improved: 2, improving: 1,
  upgrade: 1, boost: 1, opportunity: 1, strong: 2, safer: 1, safe: 1, secure: 1,
  terrible: -4, awful: -4, horrible: -4, worst: -3, bad: -2, poor: -2,
  hate: -3, hated: -3, dislike: -2, broken: -3, break: -3, broke: -3,
  fail: -3, failed: -3, failure: -3, failing: -3, crash: -3, crashed: -3,
  bug: -2, buggy: -2, error: -2, slow: -2, expensive: -2, overpriced: -2,
  useless: -3, waste: -3, wasted: -3, refund: -1, complaint: -2, angry: -2,
  annoyed: -2, frustrated: -3, frustrating: -3, disappointed: -3,
  disappointing: -3, unhappy: -2, dissatisfied: -2, unreliable: -3,
  damaged: -3, defective: -3, faulty: -3, scam: -4, fraud: -4, fake: -3,
  rude: -3, slowest: -2, missing: -2, lost: -2, delayed: -2, delay: -2,
  crisis: -3, risk: -1, risky: -2, loss: -2, losses: -2, decline: -2,
  drop: -1, dropped: -1, falling: -1, weak: -2, worse: -2,
  concern: -1, concerns: -1, warning: -1, problem: -2, problems: -2,
  issue: -1, issues: -1, outage: -3, breach: -3, attack: -3, illegal: -3,
  glad: 2, thrilled: 3, wonderful: 3, brilliant: 3,
  impressive: 2, impressed: 2, pleasant: 2, enjoyable: 2, enjoyed: 2,
  enjoy: 2, efficient: 2, convenient: 2, affordable: 1, worthwhile: 2,
  worth: 1, works: 1, working: 1, responsive: 1, professional: 2,
  comfortable: 2, easy: 1, elegant: 2, polished: 2, standout: 2,
  exceeded: 2, exceeded_expectations: 3, award: 1, praise: 2,
  mediocre: -1, subpar: -2, underwhelming: -2, lacking: -2, flawed: -2,
  inconvenient: -2, inconvenience: -2, unhelpful: -2, unprofessional: -3,
  boring: -1, dull: -1, laggy: -2, glitchy: -2, flimsy: -2,
  uncomfortable: -2, painful: -2, messy: -2, mess: -2, avoid: -2,
  unacceptable: -3, pointless: -2, regret: -2, worthless: -3,
};

const NEGATORS = new Set(["not", "no", "never", "hardly", "barely", "isn't", "wasn't", "don't", "doesn't", "didn't", "won't", "can't", "cannot", "without"]);
const INTENSIFIERS: Record<string, number> = { very: 1.5, extremely: 2, really: 1.5, absolutely: 1.8, incredibly: 1.8, so: 1.3, highly: 1.4, super: 1.5, totally: 1.5, deeply: 1.4 };
const DAMPENERS: Record<string, number> = { slightly: 0.5, somewhat: 0.6, fairly: 0.7, mildly: 0.5, mostly: 0.8, a: 1 };

export interface SentimentAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "analyzed" | "text_missing";
  /** Signed polarity in [-1, 1] — the intent's published `score` field. */
  score: number;
  /** Raw lexicon points (may be outside [-1, 1]); kept for transparency. */
  lexicon_score: number;
  score_normalized: number;
  /** The intent's published `sentiment` enum (Positive/Negative/Neutral/Mixed). */
  sentiment: "Positive" | "Negative" | "Mixed" | "Neutral";
  positive_hits: number;
  negative_hits: number;
  negated_hits: number;
  matched_terms: string[];
  method: string;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function analyze(text: string) {
  const tokens = text.toLowerCase().replace(/[^a-z0-9'\s-]/g, " ").split(/\s+/).filter(Boolean);
  let score = 0;
  let pos = 0;
  let neg = 0;
  let negated = 0;
  const matched: string[] = [];
  // AFINN-style contrast rule: what follows "but"/"however"/"although"
  // carries more weight than what came before it ("good, but the support was
  // terrible" is a negative review).
  const contrastAt = tokens.findIndex((t, i) => i > 0 && ["but", "however", "although", "though", "yet"].includes(t));
  for (let i = 0; i < tokens.length; i++) {
    const raw = LEXICON[tokens[i]];
    if (raw === undefined) continue;
    let word = raw;
    let wasNegated = false;
    let mult = contrastAt > -1 && i > contrastAt ? 1.4 : 1;
    for (let j = Math.max(0, i - 3); j < i; j++) {
      if (NEGATORS.has(tokens[j])) wasNegated = true;
      if (INTENSIFIERS[tokens[j]]) mult *= INTENSIFIERS[tokens[j]];
      if (DAMPENERS[tokens[j]] < 1) mult *= DAMPENERS[tokens[j]];
    }
    if (wasNegated) {
      word = -word * 0.8;
      negated += 1;
    }
    score += word * mult;
    matched.push(wasNegated ? `not ${tokens[i]}` : tokens[i]);
    if (word > 0) pos += 1;
    else if (word < 0) neg += 1;
  }
  const words = Math.max(tokens.length, 1);
  const normalized = Math.max(-1, Math.min(1, score / Math.max(6, Math.sqrt(words) * 2)));
  let label: "positive" | "negative" | "mixed" | "neutral";
  // Both polarities present with near-cancellation is mixed — a review like
  // "great value but arrived broken" (one hit each side) is mixed, not
  // neutral; a dominant score (|score| >= 2) keeps its clear polarity.
  if (pos >= 1 && neg >= 1 && Math.abs(score) < 2) label = "mixed";
  else if (score >= 1) label = "positive";
  else if (score <= -1) label = "negative";
  else label = "neutral";
  const sentiment = ({ positive: "Positive", negative: "Negative", mixed: "Mixed", neutral: "Neutral" } as const)[label];
  const coverage = matched.length / words;
  const confidence = matched.length === 0 ? 0.3 : Math.min(0.9, 0.45 + coverage * 1.6 + Math.min(0.2, Math.abs(normalized) * 0.25));
  return { score, normalized, label, sentiment, pos, neg, negated, matched, coverage, confidence };
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  // The text is the explicit `text` param, the prose after a "sentiment of"
  // preamble, or the last quoted span — never the instruction wrapper itself.
  // Order matters: the "sentiment of" preamble is stripped first, and the
  // quoted-span pass runs last taking the LAST span, because the apostrophe
  // in "What's" otherwise opens a bogus span ("What's the sentiment of this
  // review: '…'" would extract "s the sentiment of this review: " and score
  // the instruction instead of the review).
  const explicit = param(url, ["text", "input", "sentence"]);
  const afterOfRaw = /sentiment (?:of|for)[:\s]+(.+)$/i.exec(query)?.[1] ?? "";
  const afterOf = afterOfRaw
    .replace(/^this\s+(?:review|text|message|post|comment|sentence|statement|tweet|article)\s*[:\-–]?\s*/i, "")
    .replace(/^["“”'](.*)["“”']$/s, "$1")
    .trim();
  const spans = [...query.matchAll(/["“']([^"”']{8,})["”']/g)].map((m) => m[1]);
  const lastSpan = spans.length ? spans[spans.length - 1] : "";
  const spanLooksLikeInstruction = /sentiment of|sentiment for|this review|rate the|what'?s the/i.test(lastSpan);
  const quoted = afterOf || !lastSpan || spanLooksLikeInstruction ? "" : lastSpan;
  // The bare instruction is never the text: an ask must supply the sentence to
  // score (explicit text=, prose following "sentiment of", or a quoted span).
  const bareInstruction = !explicit && !quoted && !afterOf;
  const text = (explicit || afterOf || quoted || (bareInstruction ? "" : query)).trim();

  if (text.length < 8) {
    const empty: SentimentAnswer = {
      available: false, verified: false, label: "text_missing", verdict: "text_missing",
      score: 0, lexicon_score: 0, score_normalized: 0, sentiment: "Neutral", positive_hits: 0, negative_hits: 0,
      negated_hits: 0, matched_terms: [], method: "deterministic AFINN-style lexicon (in-process)",
      source: SOURCE, retrieved_at: new Date().toISOString(), answer: null, confidence: 0.05,
      reason: "No text to score — pass text= or quote the sentence in the question.",
    };
    empty.label = empty.verdict;
    return NextResponse.json(empty, { headers: jsonHeaders(60, 600) });
  }

  const r = analyze(text);
  const out: SentimentAnswer = {
    available: true,
    verified: true,
    label: r.label,
    verdict: "analyzed",
    score: Math.round(r.normalized * 1000) / 1000,
    lexicon_score: Math.round(r.score * 100) / 100,
    score_normalized: Math.round(r.normalized * 1000) / 1000,
    sentiment: r.sentiment,
    positive_hits: r.pos,
    negative_hits: r.neg,
    negated_hits: r.negated,
    matched_terms: r.matched.slice(0, 12),
    method: "deterministic AFINN-style lexicon (in-process)",
    source: SOURCE,
    retrieved_at: new Date().toISOString(),
    answer: null,
    confidence: Math.round(r.confidence * 100) / 100,
    reason: `Lexicon method on ${text.split(/\s+/).length} words: ${r.matched.length} scored term(s) matched (${r.pos} positive, ${r.neg} negative, ${r.negated} negated) — a transparent word-list scorer, not an LLM judgment.`,
  };
  out.answer =
    r.matched.length === 0
      ? `Sentiment: neutral — no lexicon terms matched, so the text carries no scored polarity (deterministic method, low confidence).`
      : `Sentiment: ${r.label} (score ${Math.round(r.normalized * 1000) / 1000}, lexicon points ${Math.round(r.score * 100) / 100}) — matched: ${r.matched.slice(0, 8).join(", ")}. Deterministic lexicon method, not an LLM judgment.`;
  return NextResponse.json(out, { headers: jsonHeaders(60, 600) });
}

const route = minerRoute({ slug: "nightshift-sentiment", minerId: 0, intents: ["SENTIMENT_ANALYSIS_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);