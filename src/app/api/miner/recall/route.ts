import { NextRequest, NextResponse } from "next/server";
import { getAllow404, getJson, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — PRODUCT_RECALL_CHECK.
 *
 * "Has this product / brand been recalled?" — answered from the regulators'
 * own enforcement records, keyless: openFDA's drug/device/food enforcement
 * databases (a 404 from openFDA means zero matches, and is read as such), with
 * the CPSC recall database as a best-effort secondary for consumer products.
 * The scored field is recall_count. No matches is no_recalls_found — scoped
 * to the regulators queried, never a general safety clearance.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface RecallRecord {
  database: string;
  product: string | null;
  reason: string | null;
  recall_date: string | null;
  classification: string | null;
  status: string | null;
}

interface RecallAnswer {
  available: boolean;
  verdict: "recalls_found" | "no_recalls_found" | "product_not_identified" | "upstream_error";
  product: string | null;
  recall_count: number | null;
  recalls: RecallRecord[] | null;
  databases_queried: string[] | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<RecallAnswer> & Pick<RecallAnswer, "verdict" | "confidence" | "reason">): RecallAnswer {
  const out: RecallAnswer = {
    available: false,
    product: null,
    recall_count: null,
    recalls: null,
    databases_queried: [],
    source: "openFDA enforcement (drug/device/food) + CPSC saferproducts.gov (keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

interface OpenFdaResponse {
  results?: {
    product_description?: string;
    reason_for_recall?: string;
    recall_initiation_date?: string;
    classification?: string;
    status?: string;
    brand_names?: string[];
  }[];
}

interface CpscResponse {
  Results?: {
    Title?: string;
    RecallDate?: string;
    Description?: string;
    RecallNumber?: string;
  }[];
}

const CLASSIFICATION_LABEL: Record<string, string> = {
  Class_I: "Class I (dangerous)",
  Class_II: "Class II",
  Class_III: "Class III",
};

async function fdaSearch(term: string): Promise<{ count: number; items: RecallRecord[]; databases: string[] }> {
  const all: RecallRecord[] = [];
  const databases: string[] = [];
  let total = 0;
  for (const db of ["drug", "device", "food"] as const) {
    try {
      const { status, body } = await getAllow404<OpenFdaResponse>(
        `https://api.fda.gov/${db}/enforcement.json?search=${encodeURIComponent(`"${term}"`)}&limit=10`,
        15_000,
      );
      databases.push(`openFDA:${db}`);
      if (status === 404) continue; // openFDA's documented "no matches"
      if (status >= 400 || !body) throw new Error(`openFDA ${db} HTTP ${status}`);
      const results = body.results ?? [];
      total += results.length;
      for (const r of results.slice(0, 5)) {
        all.push({
          database: `openFDA ${db}`,
          product: r.product_description ?? r.brand_names?.[0] ?? null,
          reason: r.reason_for_recall ?? null,
          recall_date: r.recall_initiation_date ?? null,
          classification: r.classification ? (CLASSIFICATION_LABEL[r.classification] ?? r.classification) : null,
          status: r.status ?? null,
        });
      }
    } catch {
      databases.push(`openFDA:${db} (unavailable)`);
    }
  }
  return { count: total, items: all.slice(0, 5), databases };
}

async function cpscSearch(term: string): Promise<{ count: number; items: RecallRecord[]; available: boolean }> {
  try {
    const body = await getJson<CpscResponse>(`https://www.saferproducts.gov/RestWebServices/Recall?format=json&recall_date_start=2020-01-01`, 12_000);
    const termLower = term.toLowerCase();
    const matches = (body.Results ?? []).filter((r) =>
      `${r.Title ?? ""} ${r.Description ?? ""}`.toLowerCase().includes(termLower),
    );
    const items = matches.slice(0, 5).map((r) => ({
      database: "CPSC",
      product: r.Title ?? null,
      reason: null,
      recall_date: r.RecallDate ?? null,
      classification: null,
      status: null,
    }));
    return { count: matches.length, items, available: true };
  } catch {
    return { count: 0, items: [], available: false };
  }
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["product", "brand"]);
  const product = (stated || query || "").trim().slice(0, 200);
  // Strip the question wrapper for the plain-language case.
  const term = product
    .replace(/^(has|was|is)\s+/i, "")
    .replace(/\b(recalled|recall(ed)?\s+yet|ever\s+been\s+recalled)\b.*$/i, "")
    .replace(/[?]+$/, "")
    .trim() || product;

  if (!product) {
    return NextResponse.json(
      answer({ verdict: "product_not_identified", confidence: 0.01, reason: "No product or brand in the request — nothing is checked or guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    const [fda, cpsc] = await Promise.all([fdaSearch(term), cpscSearch(term)]);
    const databases = [...fda.databases, ...(cpsc.available ? ["CPSC"] : ["CPSC (unavailable)"])];
    const count = fda.count + cpsc.count;
    const recalls = [...fda.items, ...cpsc.items].slice(0, 5);
    return NextResponse.json(
      answer({
        available: true,
        verdict: count > 0 ? "recalls_found" : "no_recalls_found",
        product,
        recall_count: roundNum(count),
        recalls: recalls,
        databases_queried: databases,
        confidence: fda.count >= 0 && cpsc.available ? 0.9 : 0.75,
        reason:
          count > 0
            ? `${count} enforcement record${count === 1 ? "" : "s"} matching "${term}" across ${databases.filter((d) => !d.includes("unavailable")).join(", ")}.`
            : `No enforcement record matching "${term}" in ${databases.filter((d) => !d.includes("unavailable")).join(", ")}${cpsc.available ? "" : "; the CPSC database was unreachable and only openFDA's answer is covered"}.`,
        answer:
          count > 0
            ? `Yes — ${count} recall record${count === 1 ? "" : "s"} found for "${term}" (latest: ${recalls[0]?.recall_date ?? recalls[0]?.product ?? "see records"}).`
            : `No recall records found for "${term}" in the queried regulators' databases.`,
      }),
      { headers: jsonHeaders(300, 3600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        product,
        confidence: 0,
        reason: `Regulator read failed (${err instanceof Error ? err.message : String(err)}); no verdict is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
const route = minerRoute({ slug: "nightshift-recall", minerId: 0, intents: ["PRODUCT_RECALL_CHECK"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);