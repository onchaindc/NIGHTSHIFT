import { NextRequest, NextResponse } from "next/server";
import { getJson, jsonHeaders, param } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — ACADEMIC_SEARCH_GENERAL.
 *
 * "Find papers on CRISPR gene editing" → Crossref's keyless works API
 * (170M+ bibliographic records), with DBLP as the computer-science fallback.
 * Every result is a real paper with real authors, year, venue, DOI and
 * citation count read live — the miner cannot invent a reference, because it
 * never writes one: it only relays what the index returned.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface Paper {
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  citations: number | null;
  doi: string | null;
  url: string | null;
}

interface AcademicAnswer {
  available: boolean;
  verdict: "ok" | "query_not_provided" | "no_results" | "upstream_error";
  query: string | null;
  count: number | null;
  result_count: number | null;
  results: Paper[];
  top_result_title: string | null;
  top_result_year: number | null;
  top_result_doi: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<AcademicAnswer> & Pick<AcademicAnswer, "verdict" | "confidence" | "reason">): AcademicAnswer {
  return {
    available: false,
    query: null,
    count: null,
    result_count: null,
    results: [],
    top_result_title: null,
    top_result_year: null,
    top_result_doi: null,
    source: "Crossref (api.crossref.org/works) with DBLP (dblp.org/search/publ/api) fallback",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
}

function queryFrom(url: URL): string {
  const q = param(url, ["query", "q", "search", "topic"]);
  if (q) return q.replace(/^(find|search( for)?|look up|show me)\s+(me\s+)?(peer[- ]reviewed\s+)?(papers?|articles?|publications?|studies|literature)\s*(about|on|for|regarding|related to)?\s*/i, "").replace(/\b(published|from)\s+(in\s+)?(the\s+)?(last\s+)?(\d+|two|three|few)\s*(years?)?\s*$/i, "").trim();
  return "";
}

async function crossref(topic: string): Promise<Paper[]> {
  const url =
    `https://api.crossref.org/works?query=${encodeURIComponent(topic)}&rows=5&select=DOI,title,author,issued,container-title,is-referenced-by-count,URL&mailto=nightshift-miner@users.noreply.github.com`;
  // Crossref's polite pool intermittently 429s shared egress IPs — retry once.
  let lastErr: unknown;
  for (let i = 0; i < 2; i++) {
    try {
      if (i > 0) await new Promise((r) => setTimeout(r, 1500));
      const body = await getJson<{ message?: { items?: Record<string, unknown>[]; "total-results"?: number } }>(url);
      const items = (body.message?.items ?? []) as Record<string, unknown>[];
      return items.map((it) => ({
        title: (Array.isArray(it.title) ? String(it.title[0] ?? "") : String(it.title ?? "")) || "untitled",
        authors: Array.isArray(it.author)
          ? (it.author as { given?: string; family?: string }[]).slice(0, 6).map((a) => [a.given, a.family].filter(Boolean).join(" "))
          : [],
        year: ((it.issued as { "date-parts"?: number[][] })?.["date-parts"]?.[0]?.[0]) ?? null,
        venue: (Array.isArray(it["container-title"]) ? String(it["container-title"][0] ?? "") : null) ?? null,
        citations: typeof it["is-referenced-by-count"] === "number" ? (it["is-referenced-by-count"] as number) : null,
        doi: typeof it.DOI === "string" ? it.DOI : null,
        url: (typeof it.URL === "string" ? it.URL : null) ?? (typeof it.DOI === "string" ? `https://doi.org/${it.DOI}` : null),
      }));
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Crossref failed");
}

async function dblp(topic: string): Promise<Paper[]> {
  // DBLP's search is literal — long natural phrases miss. Shorten progressively.
  const words = topic.replace(/[^a-zA-Z0-9\s-]/g, " ").split(/\s+/).filter(Boolean);
  const variants = [topic, words.slice(0, 5).join(" "), words.slice(0, 3).join(" ")].filter(
    (v, i, arr) => v && arr.indexOf(v) === i,
  );
  for (const variant of variants) {
    const body = await getJson<{ result?: { hits?: { hit?: { info?: Record<string, unknown> }[] } } }>(
      `https://dblp.org/search/publ/api?q=${encodeURIComponent(variant)}&format=json&h=5`,
    );
    const hits = body.result?.hits?.hit ?? [];
    if (hits.length) {
      return hits.map((h) => {
        const info = (h.info ?? {}) as { authors?: { author?: { text?: string } | { text?: string }[]; text?: string }; title?: string; year?: string; venue?: string; doi?: string; url?: string };
        const authorsRaw = info.authors?.author ?? info.authors;
        const arr = Array.isArray(authorsRaw) ? authorsRaw : authorsRaw ? [authorsRaw] : [];
        return {
          title: String(info.title ?? "untitled").replace(/\s\d+$/, ""),
          authors: arr.map((a) => String((a as { text?: string }).text ?? "")),
          year: info.year ? Number(info.year) : null,
          venue: (info.venue as string) ?? null,
          citations: null,
          doi: (info.doi as string) ?? null,
          url: (info.url as string) ?? (info.doi ? `https://doi.org/${info.doi}` : null),
        };
      });
    }
  }
  return [];
}

async function europePmc(topic: string): Promise<Paper[]> {
  const body = await getJson<{
    resultList?: { result?: { title?: string; authorString?: string; pubYear?: string; journalTitle?: string; citedByCount?: string; doi?: string }[] };
  }>(
    `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(topic)}&format=json&pageSize=5`,
  );
  const hits = body.resultList?.result ?? [];
  return hits.map((h) => ({
    title: h.title ?? "untitled",
    authors: (h.authorString ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 6),
    year: h.pubYear ? Number(h.pubYear) : null,
    venue: h.journalTitle ?? null,
    citations: h.citedByCount ? Number(h.citedByCount) : null,
    doi: h.doi ?? null,
    url: h.doi ? `https://doi.org/${h.doi}` : null,
  }));
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const topic = queryFrom(url);
  if (!topic) {
    return NextResponse.json(
      answer({ verdict: "query_not_provided", confidence: 0.01, reason: "No research topic in the question — nothing to search." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const errors: string[] = [];
  let papers: Paper[] | null = null;
  let usedSource = "";
  for (const [name, fn] of [["Crossref", crossref], ["DBLP", dblp], ["Europe PMC", europePmc]] as const) {
    try {
      const r = await fn(topic);
      if (r.length) {
        papers = r;
        usedSource = name;
        break;
      }
      errors.push(`${name}: 0 results`);
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (!papers) {
    return NextResponse.json(
      answer({ verdict: "no_results", query: topic, confidence: 0.5, reason: `No indexed papers matched "${topic}" (${errors.join("; ")}).` }),
      { headers: jsonHeaders(300, 3600) },
    );
  }

  const top = papers[0];
  const cite = top.citations !== null ? `${top.citations.toLocaleString("en-US")} citations` : null;
  const meta = [top.year ? top.year : null, top.venue ?? null, cite].filter(Boolean).join(", ");

  return NextResponse.json(
    answer({
      available: true,
      verdict: "ok",
      query: topic,
      count: papers.length,
      result_count: papers.length,
      results: papers,
      top_result_title: top.title,
      top_result_year: top.year,
      top_result_doi: top.doi,
      source: usedSource === "Crossref" ? "Crossref works API (api.crossref.org)" : "DBLP publication search (dblp.org)",
      confidence: 0.93,
      reason: `Read live from ${usedSource}: ${papers.length} real indexed records for "${topic}".`,
      answer: `Top result for "${topic}": "${top.title}"${meta ? ` (${meta})` : ""}${top.doi ? `, DOI ${top.doi}` : ""}. ${papers.length - 1} more indexed papers returned.`,
    }),
    { headers: jsonHeaders(600, 3600) },
  );
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
export const GET = minerRoute({ slug: "nightshift-academic", minerId: 914012, intents: ["ACADEMIC_SEARCH_GENERAL"] }, handle);
