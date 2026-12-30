import { NextRequest, NextResponse } from "next/server";
import { cached } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — WIKI_REVISIONS_GENERAL.
 *
 * Answers "what changed recently on the Wikipedia page <PAGE>?" with a
 * receipted read of the MediaWiki API (public, keyless). This is the
 * chronology rail for Cascade's open questions: community-updated pages
 * (e.g. "2026 Australian cyberattacks") often record a new event before
 * press indexes surface it, and each revision carries its own timestamp and
 * edit summary — a dated, linked receipt, never a conclusion.
 *
 * Honest negatives: a missing page is verdict page_missing (available:false,
 * with the requested title echoed); a failed read is upstream_error with the
 * reason; a page that simply has no revisions within the window is
 * no_new_revisions — a valid zero, receipted as such.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const WIKI_API = "https://en.wikipedia.org/w/api.php";
const UA =
  "NightshiftWikiWatch/1.0 (Telegraph specialist miner; keyless chronology monitoring)";

export interface WikiRevision {
  revid: number;
  timestamp: string;
  /** Edit summary; "(no summary)" when the editor left it empty — never
   *  invented content. */
  comment: string;
  /** Direct permalink to this exact revision. */
  url: string;
}

export interface WikiWatchAnswer {
  available: boolean;
  verdict: "answered" | "watched" | "no_new_revisions" | "page_not_identified" | "page_missing" | "upstream_error";
  page: string | null;
  canonicalPage: string | null;
  revisions: WikiRevision[];
  latestRevision: string | null;
  pageUrl: string | null;
  // RESEARCH_QUERY_GENERAL's published field list (answer, source_count,
  // sources, brief) — the watched Wikipedia page is the source of record.
  source_count: number | null;
  sources: string[];
  brief: string | null;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

/** The page title: the explicit param wins; otherwise the first
 *  single-quoted span of the question ("…page '2026 Australian cyberattacks'")
 *  is read as the title — an ask must name its page, never guess one. */
export function extractPageTitle(query: string, explicit?: string | null): string | null {
  if (explicit && explicit.trim()) return explicit.trim().replace(/^_+|_+$/g, "").slice(0, 200);
  const quoted = /'([^']{2,200})'/.exec(query);
  if (quoted) return quoted[1].trim();
  return null;
}

async function watchPage(page: string, limit: number): Promise<WikiWatchAnswer> {
  const envelope = (partial: Partial<WikiWatchAnswer> & Pick<WikiWatchAnswer, "verdict" | "confidence" | "reason">): WikiWatchAnswer => {
    const out: WikiWatchAnswer = {
      available: false,
      page,
      canonicalPage: null,
      revisions: [],
      latestRevision: null,
      pageUrl: null,
      source_count: null,
      sources: [],
      brief: null,
      retrieved_at: new Date().toISOString(),
      answer: null,
      ...partial,
    };
    // The intent's published fields, derived from the same page read. The
    // canonical Wikipedia page (and its revision permalinks once read) are
    // the sources; the brief is the answer in one line.
    if (out.pageUrl) {
      out.sources = [out.pageUrl, ...out.revisions.slice(0, 3).map((r) => r.url)];
      out.source_count = out.sources.length;
    }
    if (out.answer && out.brief == null) out.brief = out.answer.replace(/\s+/g, " ").trim().slice(0, 160);
    return out;
  };

  const apiUrl =
    `${WIKI_API}?action=query&prop=revisions&titles=${encodeURIComponent(page)}` +
    `&rvlimit=${limit}&rvprop=timestamp%7Ccomment%7Cids&format=json&formatversion=2`;
  try {
    // One retry for the throttle class (the WMF edge 403/429s cloud egress
    // in bursts — observed live 2026-12-27); the receipt labels the outcome
    // either way, never guessing through a failed read.
    let res = await fetch(apiUrl, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (res.status === 403 || res.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      res = await fetch(apiUrl, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    }
    if (!res.ok) {
      return envelope({ verdict: "upstream_error", confidence: 0, reason: `MediaWiki API returned HTTP ${res.status} — no revisions are invented from a failed read.` });
    }
    const body = (await res.json()) as {
      query?: { pages?: Array<{ title?: string; missing?: boolean; revisions?: Array<{ revid?: number; timestamp?: string; comment?: string }> }> };
    };
    const result = body.query?.pages?.[0];
    if (!result) {
      return envelope({ verdict: "upstream_error", confidence: 0, reason: "MediaWiki API response carried no page payload." });
    }
    if (result.missing) {
      return envelope({
        verdict: "page_missing",
        confidence: 0.9,
        reason: `Wikipedia has no page titled "${page}" — receipted as missing, not silently dropped.`,
      });
    }
    const canonical = result.title ?? page;
    const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(canonical.replace(/\s/g, "_"))}`;
    const revisions: WikiRevision[] = (result.revisions ?? [])
      .filter((r) => typeof r.revid === "number" && typeof r.timestamp === "string")
      .map((r) => ({
        revid: r.revid as number,
        timestamp: r.timestamp as string,
        comment: r.comment?.trim() ? r.comment.trim() : "(no summary)",
        url: `${pageUrl}?oldid=${r.revid}`,
      }));
    if (revisions.length === 0) {
      return envelope({
        verdict: "no_new_revisions",
        available: true,
        canonicalPage: canonical,
        pageUrl,
        confidence: 0.8,
        reason: `"${canonical}" is watched and reachable, but carried no revisions in the requested window — a valid zero, receipted as such.`,
        answer: `"${canonical}" has no revisions in the window.`,
      });
    }
    return envelope({
      verdict: "watched",
      available: true,
      canonicalPage: canonical,
      pageUrl,
      revisions,
      latestRevision: revisions[0].timestamp,
      confidence: 0.92,
      reason: `${revisions.length} revision(s) of "${canonical}" in the window — dated, linked receipts of chronology changes, not conclusions about the events themselves.`,
      answer: `"${canonical}" latest revision ${revisions[0].timestamp}: ${revisions[0].comment}.`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return envelope({ verdict: "upstream_error", confidence: 0, reason: msg.includes("aborted") ? "MediaWiki read timed out after 10s" : msg });
  }
}

/** RESEARCH_QUERY_GENERAL's canonical ask: a `question` param with no page
 *  named. Finds the best-matching Wikipedia article and answers from its
 *  lead section, returning the intent's published fields (answer, sources,
 *  source_count, brief) with the article as the source of record. The
 *  question is never answered from memory: if Wikipedia has no matching page
 *  the verdict says so. */
async function researchQuestion(question: string): Promise<WikiWatchAnswer> {
  const envelope = (partial: Partial<WikiWatchAnswer> & Pick<WikiWatchAnswer, "verdict" | "confidence" | "reason">): WikiWatchAnswer => {
    const out: WikiWatchAnswer = {
      available: false,
      page: null,
      canonicalPage: null,
      revisions: [],
      latestRevision: null,
      pageUrl: null,
      source_count: null,
      sources: [],
      brief: null,
      retrieved_at: new Date().toISOString(),
      answer: null,
      ...partial,
    };
    if (out.pageUrl) {
      out.sources = [out.pageUrl];
      out.source_count = out.sources.length;
    }
    if (out.answer && out.brief == null) {
      const firstSentence = /^(.{1,160}?[.!?])(\s|$)/.exec(out.answer.replace(/\s+/g, " ").trim());
      out.brief = firstSentence ? firstSentence[1] : out.answer.replace(/\s+/g, " ").trim().slice(0, 160);
    }
    return out;
  };
  try {
    const searchUrl = `${WIKI_API}?action=query&list=search&srsearch=${encodeURIComponent(question)}&srlimit=1&format=json&formatversion=2`;
    let sres = await fetch(searchUrl, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (sres.status === 403 || sres.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      sres = await fetch(searchUrl, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    }
    if (!sres.ok) {
      return envelope({ verdict: "upstream_error", confidence: 0, reason: `MediaWiki search returned HTTP ${sres.status} — no answer is invented from a failed read.` });
    }
    const sbody = (await sres.json()) as { query?: { search?: Array<{ title?: string }> } };
    const title = sbody.query?.search?.[0]?.title;
    if (!title) {
      return envelope({ verdict: "page_not_identified", confidence: 0.4, reason: `Wikipedia has no article matching the question — nothing is guessed.` });
    }
    const extractUrl = `${WIKI_API}?action=query&prop=extracts&exintro=1&explaintext=1&redirects=1&titles=${encodeURIComponent(title)}&format=json&formatversion=2`;
    let eres = await fetch(extractUrl, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (eres.status === 403 || eres.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      eres = await fetch(extractUrl, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    }
    if (!eres.ok) {
      return envelope({ verdict: "upstream_error", confidence: 0, reason: `MediaWiki extract read returned HTTP ${eres.status} — no answer is invented from a failed read.` });
    }
    const ebody = (await eres.json()) as { query?: { pages?: Array<{ title?: string; extract?: string; missing?: boolean }> } };
    const result = ebody.query?.pages?.[0];
    if (!result || result.missing) {
      return envelope({ verdict: "page_missing", confidence: 0.6, reason: `Wikipedia article "${title}" could not be read — nothing is guessed.` });
    }
    const canonical = result.title ?? title;
    const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(canonical.replace(/\s/g, "_"))}`;
    const extract = (result.extract ?? "").replace(/\s+/g, " ").trim();
    if (!extract) {
      return envelope({ verdict: "page_missing", confidence: 0.5, page: title, canonicalPage: canonical, pageUrl, reason: `Wikipedia article "${canonical}" has no readable lead section.` });
    }
    const answer = extract.length > 900 ? `${extract.slice(0, 900).replace(/\s+\S*$/, "")}…` : extract;
    return envelope({
      verdict: "answered",
      available: true,
      page: title,
      canonicalPage: canonical,
      pageUrl,
      confidence: 0.72,
      reason: `Answered from the lead section of the English Wikipedia article "${canonical}" (read live from the MediaWiki API); the article URL is the source.`,
      answer,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return envelope({ verdict: "upstream_error", confidence: 0, reason: msg.includes("aborted") ? "MediaWiki read timed out after 10s" : msg });
  }
}

// Exported for hermetic tests (vitest calls the handler directly with a
// stubbed global fetch); the served route is the minerRoute-wrapped GET.
export async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  // RESEARCH_QUERY_GENERAL's request builder sends `question`; the `query`
  // alias is kept for existing callers.
  const question = (url.searchParams.get("question") ?? "").trim();
  const query = (url.searchParams.get("query") ?? question ?? url.searchParams.get("q") ?? "").trim();
  const explicit = url.searchParams.get("page");
  const limitRaw = Number(url.searchParams.get("limit") ?? "10");
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 25) : 10;
  const page = extractPageTitle(query, explicit);
  if (!page) {
    // Canonical research ask: answer the question from Wikipedia's best
    // matching article. A plain `query` with no page keeps the strict
    // chronology contract (never guesses a page).
    if (question) {
      const body = await cached(`wikiwatch:q:${question.toLowerCase()}:${limit}`, 300_000, () => researchQuestion(question));
      return NextResponse.json(body, { headers: { "Cache-Control": "public, s-maxage=120, stale-while-revalidate=600" } });
    }
    return NextResponse.json(
      {
        available: false,
        verdict: "page_not_identified",
        page: null,
        canonicalPage: null,
        revisions: [],
        latestRevision: null,
        pageUrl: null,
        source_count: null,
        sources: [],
        brief: null,
        retrieved_at: new Date().toISOString(),
        answer: null,
        confidence: 0,
        reason: "No page named — pass ?page=<title> or quote the title in the question ('…page \"X\"'); no page is guessed.",
      } satisfies WikiWatchAnswer,
      { headers: { "Cache-Control": "public, s-maxage=60" } },
    );
  }
  const body = await cached(`wikiwatch:${page.toLowerCase()}:${limit}`, 300_000, () => watchPage(page, limit));
  return NextResponse.json(body, {
    headers: { "Cache-Control": "public, s-maxage=120, stale-while-revalidate=600" },
  });
}

// minerId 0: not yet registered on the Telegraph network — same staged
// registration path as the other keyless specialists.
const route = minerRoute({ slug: "nightshift-wikiwatch", minerId: 0, intents: ["RESEARCH_QUERY_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);