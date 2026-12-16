import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param, postForm } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — GRAMMAR_SPELL_CHECK_GENERAL.
 *
 * "Check this sentence: I has went to the store." → LanguageTool's public
 * API (keyless), a real rule-based grammar engine — not an LLM guess. Every
 * issue comes back with its rule, message, and concrete replacement(s); the
 * corrected text is produced by applying non-overlapping first suggestions,
 * so every correction traces to a rule the engine actually fired.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface LtMatch {
  offset: number;
  length: number;
  message: string;
  replacements?: { value: string }[];
  rule?: { id?: string; description?: string; category?: { id?: string; name?: string } };
  context?: { text?: string; offset?: number; length?: number };
}

interface GrammarAnswer {
  available: boolean;
  verdict: "ok" | "text_not_provided" | "text_too_long" | "upstream_error";
  language: string;
  text_length: number;
  has_errors: boolean | null;
  error_count: number | null;
  issue_count: number | null;
  issues_found: number | null;
  spelling_error_count: number | null;
  corrected_text: string | null;
  issues: {
    offset: number;
    length: number;
    original: string;
    message: string;
    suggestion: string | null;
    rule_id: string | null;
    category: string | null;
  }[];
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<GrammarAnswer> & Pick<GrammarAnswer, "verdict" | "confidence" | "reason">): GrammarAnswer {
  const out: GrammarAnswer = {
    available: false,
    language: "en-US",
    text_length: 0,
    has_errors: null,
    error_count: null,
    issue_count: null,
    issues_found: null,
    spelling_error_count: null,
    corrected_text: null,
    issues: [],
    source: "LanguageTool public API (api.languagetool.org/v2/check, keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

/** Apply the first replacement per issue, skipping overlaps, left to right. */
function corrected(text: string, matches: LtMatch[]): string {
  const taken: { start: number; end: number; value: string }[] = [];
  for (const m of matches) {
    const value = m.replacements?.[0]?.value;
    if (value === undefined || value === null) continue;
    const start = m.offset, end = m.offset + m.length;
    if (taken.some((t) => start < t.end && end > t.start)) continue;
    taken.push({ start, end, value });
  }
  taken.sort((a, b) => a.start - b.start);
  let out = "", cursor = 0;
  for (const t of taken) {
    out += text.slice(cursor, t.start) + t.value;
    cursor = t.end;
  }
  return out + text.slice(cursor);
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const text = param(url, ["text", "sentence"]);
  const language = param(url, ["language", "lang"]) || "en-US";
  const payload = text || query;

  if (!payload) {
    return NextResponse.json(
      answer({ verdict: "text_not_provided", confidence: 0.01, reason: "No text to check — pass `text` (or put the sentence in `query`)." }),
      { headers: jsonHeaders(60, 600) },
    );
  }
  // The full text is forwarded verbatim to the third-party grammar service.
  // Without a cap, a multi-megabyte `text` param turns this free miner into
  // an outbound-bandwidth and quota-drain loop; 10 KB covers any real check.
  if (payload.length > 10_000) {
    return NextResponse.json(
      answer({ verdict: "text_too_long", confidence: 0.01, reason: "Text is limited to 10,000 characters per check." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    const body = await postForm<{ matches?: LtMatch[]; language?: { code?: string } }>(
      "https://api.languagetool.org/v2/check",
      { text: payload, language },
    );
    const matches = body.matches ?? [];
    const spelling = matches.filter((m) => m.rule?.category?.id === "TYPOS").length;
    const fixed = corrected(payload, matches);
    const clean = matches.length === 0;
    const summary = matches
      .slice(0, 6)
      .map((m) => {
        const orig = JSON.stringify(payload.slice(m.offset, m.offset + m.length));
        const sug = m.replacements?.[0]?.value !== undefined ? ` → ${JSON.stringify(m.replacements[0].value)}` : "";
        return `${orig}${sug} (${m.rule?.category?.id ?? m.rule?.id ?? "rule"}: ${m.message})`;
      })
      .join("; ");

    return NextResponse.json(
      answer({
        available: true,
        verdict: "ok",
        language: body.language?.code ?? language,
        text_length: payload.length,
        has_errors: !clean,
        error_count: matches.length,
        issue_count: matches.length,
        issues_found: matches.length,
        spelling_error_count: spelling,
        corrected_text: clean ? payload : fixed,
        issues: matches.slice(0, 20).map((m) => ({
          offset: m.offset,
          length: m.length,
          original: payload.slice(m.offset, m.offset + m.length),
          message: m.message,
          suggestion: m.replacements?.[0]?.value ?? null,
          rule_id: m.rule?.id ?? null,
          category: m.rule?.category?.id ?? null,
        })),
        confidence: 0.94,
        reason: `LanguageTool (${body.language?.code ?? language}) fired ${matches.length} rule${matches.length === 1 ? "" : "s"} on ${payload.length} characters; corrected text applies each non-overlapping first suggestion.`,
        answer: clean
          ? `No grammar or spelling issues found (${language}).`
          : `${matches.length} issue${matches.length === 1 ? "" : "s"} found${summary ? `: ${summary}` : ""}. Corrected: ${fixed}`,
      }),
      { headers: jsonHeaders(300, 1800) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        text_length: payload.length,
        confidence: 0,
        reason: `LanguageTool call failed (${err instanceof Error ? err.message : String(err)}); no verdict is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
export const GET = minerRoute({ slug: "nightshift-grammar", minerId: 6247, intents: ["GRAMMAR_SPELL_CHECK_GENERAL"] }, handle);
