import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — PATENT_STATUS_VERIFY.
 *
 * "What is the live status of this US patent?" — answered from PatentsView's
 * search API. PatentsView requires a free API key, so this specialist follows
 * the house pattern for keyed upstreams (like GreyNoise in the threat miner):
 * with PATENTSVIEW_API_KEY configured it returns the live record (title,
 * assignee, grant date, status); without one it returns upstream_unconfigured
 * — the honest no-go, never a guessed record. Keyless patent search does not
 * exist among the reliable public sources (Google Patents blocks datacenter
 * reads, PED is unreachable, EPO/WIPO/PATENTSCOPE all require keys), which is
 * itself stated in the response.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface PatentAnswer {
  available: boolean;
  verdict: "ok" | "patent_not_found" | "patent_not_identified" | "upstream_unconfigured" | "upstream_error";
  patent_number: string | null;
  title: string | null;
  assignee: string | null;
  grant_date: string | null;
  filing_date: string | null;
  application_number: string | null;
  patent_type: string | null;
  note: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<PatentAnswer> & Pick<PatentAnswer, "verdict" | "confidence" | "reason">): PatentAnswer {
  const out: PatentAnswer = {
    available: false,
    patent_number: null,
    title: null,
    assignee: null,
    grant_date: null,
    filing_date: null,
    application_number: null,
    patent_type: null,
    note: null,
    source: "PatentsView search API (free key; PATENTSVIEW_API_KEY)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

interface PatentsViewResponse {
  patents?: {
    patent_id?: string;
    patent_title?: string;
    patent_date?: string;
    patent_type?: string;
    assignees?: { assignee_organization?: string[] | string }[];
    application_number?: string;
    filing_date?: string;
  }[];
}

const PATENT_RE = /\bUS[\s-]*(?:patent[\s-]*)?(\d{7,9})\b/i;
const BARE_RE = /^\d{7,9}$/;

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["patent", "number"]);
  const source = `${stated || ""} ${query || ""}`.trim().slice(0, 200);

  if (!source) {
    return NextResponse.json(
      answer({ verdict: "patent_not_identified", confidence: 0.01, reason: "No patent number in the request — nothing is checked or guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }
  const m = source.match(PATENT_RE);
  const bare = source.match(BARE_RE);
  const patentNumber = (m ? m[1] : bare ? `US${bare[0]}` : "").replace(/\s+/g, "").toUpperCase();
  if (!patentNumber) {
    return NextResponse.json(
      answer({ verdict: "patent_not_identified", confidence: 0.01, reason: `No US patent number (US + 7–9 digits) could be recovered from "${source}".` }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const key = process.env.PATENTSVIEW_API_KEY;
  if (!key) {
    return NextResponse.json(
      answer({
        verdict: "upstream_unconfigured",
        patent_number: patentNumber,
        confidence: 0.9,
        reason:
          "PATENTSVIEW_API_KEY is not configured on this deployment, and no reliable keyless patent source exists (Google Patents rejects datacenter reads; PED is unreachable; EPO, WIPO and PATENTSCOPE all require keys). The specialist refuses rather than guessing a record.",
        note: "Set the free PatentsView API key (search.patentsview.org) as PATENTSVIEW_API_KEY to bring this specialist live.",
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    const q = { equals: { patent_id: patentNumber.replace(/^US/, "") } };
    const f = ["patent_id", "patent_title", "patent_date", "patent_type", "application_number", "filing_date"];
    // PatentsView v1 is a documented POST API with the key in the X-Api-Key header.
    const res = await fetch("https://search.patentsview.org/api/v1/patent/", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Api-Key": key },
      body: JSON.stringify({ q, f }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`PatentsView HTTP ${res.status}`);
    const pv = (await res.json()) as PatentsViewResponse;

    const p = pv.patents?.[0];
    if (!p?.patent_id) {
      return NextResponse.json(
        answer({ verdict: "patent_not_found", patent_number: patentNumber, confidence: 0.85, reason: `PatentsView has no record for ${patentNumber}.` }),
        { headers: jsonHeaders(300, 3600) },
      );
    }
    const assignee = p.assignees?.[0]?.assignee_organization;
    return NextResponse.json(
      answer({
        available: true,
        verdict: "ok",
        patent_number: `US${p.patent_id}`,
        title: p.patent_title ?? null,
        assignee: Array.isArray(assignee) ? (assignee[0] ?? null) : (assignee ?? null),
        grant_date: p.patent_date ?? null,
        filing_date: p.filing_date ?? null,
        application_number: p.application_number ?? null,
        patent_type: p.patent_type ?? null,
        confidence: 0.95,
        reason: `PatentsView read live for US${p.patent_id}: "${p.patent_title ?? "?"}" granted ${p.patent_date ?? "?"}.`,
        answer: `${p.patent_title ?? `US${p.patent_id}`} was granted ${p.patent_date ?? "on an unknown date"}${assignee ? ` to ${Array.isArray(assignee) ? assignee[0] : assignee}` : ""}.`,
      }),
      { headers: jsonHeaders(300, 3600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        patent_number: patentNumber,
        confidence: 0,
        reason: `PatentsView read failed (${err instanceof Error ? err.message : String(err)}); no record is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
const route = minerRoute({ slug: "nightshift-patent", minerId: 0, intents: ["PATENT_STATUS_VERIFY"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);