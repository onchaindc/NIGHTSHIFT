import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";
import { hunyuanStructured, HunyuanCredentialsError } from "@/lib/hunyuan/client";
import { z } from "zod";

/**
 * Track 1 miner endpoint — RESEARCH_QUERY_GENERAL (+ RESEARCH_SYNTHESIS_GENERAL).
 *
 * "What do independent sources say about X?" → answered by Tencent Hunyuan
 * running server-side, with every citation the model supplies verified live:
 * each URL is fetched, and only reachable responses count as verified. The
 * scored fields are the answer, the citation list with per-citation
 * verification status, and the verified/total counts. A research answer whose
 * citations cannot be fetched is still an answer — but it says so, instead of
 * pretending the sources check out.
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
  verification: "verified" | "partly_verified" | "unverified";
  coverage_ratio: number | null;
  model: string | null;
  corrective_retry: boolean;
  source: string;
  retrieved_at: string;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<ResearchAnswer> & Pick<ResearchAnswer, "verdict" | "confidence" | "reason">): ResearchAnswer {
  return {
    available: false,
    question: null,
    answer: null,
    citations: [],
    citation_count: 0,
    verified_citation_count: 0,
    verification: "unverified",
    coverage_ratio: null,
    model: null,
    corrective_retry: false,
    source: "Tencent Hunyuan (server-side) with live citation verification — every cited URL fetched at answer time",
    retrieved_at: new Date().toISOString(),
    ...partial,
  };
}

const ReplySchema = z.object({
  answer: z.string().min(1),
  citations: z
    .array(z.object({ url: z.string().url(), claim: z.string().min(1) }))
    .max(8),
});

function domainOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

async function verifyCitation(url: string): Promise<{ verified: boolean; status: number | null }> {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": "Mozilla/5.0 (compatible; NightshiftResearchMiner/1.0)" },
      signal: AbortSignal.timeout(9_000),
    });
    // Drain a small prefix so connection reuse stays sane, then judge on status.
    await res.text().catch(() => "");
    return { verified: res.status >= 200 && res.status < 400, status: res.status };
  } catch {
    return { verified: false, status: null };
  }
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]).trim();

  if (!query) {
    return NextResponse.json(
      answer({ verdict: "query_not_identified", confidence: 0.01, reason: "No research question supplied — nothing to investigate." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  let data, chat, correctiveRetry;
  try {
    ({ data, chat, correctiveRetry } = await hunyuanStructured(
      {
        system:
          "You are an enterprise research analyst. Answer the user's question with only information you are confident is factual. " +
          "Support the answer with 1 to 8 citations to real, specific public web pages (no homepages of guesswork, no invented URLs — " +
          "only URLs you are certain exist). Inline markers [1], [2] in the answer must map to the citations array order. " +
          "If you cannot support a claim with a real source, omit the claim rather than invent a citation. " +
          'Reply with ONLY a JSON object: {"answer": "<full answer with [n] markers>", "citations": [{"url": "https://...", "claim": "<what this source supports>"}]}',
        user: query,
        temperature: 0.2,
        maxTokens: 1_400,
      },
      ReplySchema,
    ));
  } catch (err) {
    if (err instanceof HunyuanCredentialsError) {
      return NextResponse.json(
        answer({ verdict: "model_unavailable", confidence: 0, reason: "Hunyuan credentials are not configured on this deployment; no answer is guessed." }),
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      answer({ verdict: "upstream_error", confidence: 0, reason: `Research model failure (${err instanceof Error ? err.message : String(err)}); no answer is guessed.` }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const citations = await Promise.all(
    data.citations.map(async (c) => {
      const { verified, status } = await verifyCitation(c.url);
      return { url: c.url, domain: domainOf(c.url), claim: c.claim, verified, http_status: status };
    }),
  );

  const verifiedCount = citations.filter((c) => c.verified).length;
  const coverage = citations.length ? verifiedCount / citations.length : 0;
  const verification = citations.length === 0 ? "unverified" : coverage === 1 ? "verified" : coverage > 0 ? "partly_verified" : "unverified";
  // Confidence: the model's answer only earns full confidence when its cited
  // sources actually resolve. Unverifiable answers stay honest about it.
  const confidence = citations.length === 0 ? 0.35 : Math.min(0.95, 0.45 + 0.5 * coverage);

  const reason =
    citations.length === 0
      ? "Answer produced; the model supplied no citations it was certain of, so nothing is claimed as verified."
      : `Answer produced with ${verifiedCount}/${citations.length} citations verified live (HTTP-reachable at answer time).`;

  return NextResponse.json(
    answer({
      available: true,
      verdict: "ok",
      question: query,
      answer: data.answer,
      citations,
      citation_count: citations.length,
      verified_citation_count: verifiedCount,
      verification,
      coverage_ratio: citations.length ? Math.round(coverage * 100) / 100 : null,
      model: chat.model,
      corrective_retry: correctiveRetry,
      confidence,
      reason,
    }),
    { headers: jsonHeaders(300, 1_800) },
  );
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
export const GET = minerRoute(
  { slug: "nightshift-research", minerId: 914016, intents: ["RESEARCH_QUERY_GENERAL", "RESEARCH_SYNTHESIS_GENERAL"] },
  handle,
);
