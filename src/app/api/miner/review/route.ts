import { NextRequest, NextResponse } from "next/server";
import { getAllow404, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — APP_REVIEW_SIGNAL_CHECK.
 *
 * "What do users actually say about this app?" — answered from Apple's
 * public iTunes Search/lookup API, keyless: the platform-published average
 * rating, rating count and current-version rating are the scored fields.
 * Full fake-review forensics needs data the platform does not publish (the
 * distribution beyond the average, review velocity, reviewer histories) —
 * this specialist returns exactly what is verifiable and names the rest as
 * unavailable rather than inferring it.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface ReviewAnswer {
  available: boolean;
  verdict: "ok" | "app_not_found" | "app_not_identified" | "upstream_error";
  app_name: string | null;
  app_id: string | null;
  developer: string | null;
  average_user_rating: number | null;
  rating_count: number | null;
  rating_count_current_version: number | null;
  rating_band: string | null;
  price: string | null;
  content_rating: string | null;
  store_url: string | null;
  note: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<ReviewAnswer> & Pick<ReviewAnswer, "verdict" | "confidence" | "reason">): ReviewAnswer {
  const out: ReviewAnswer = {
    available: false,
    app_name: null,
    app_id: null,
    developer: null,
    average_user_rating: null,
    rating_count: null,
    rating_count_current_version: null,
    rating_band: null,
    price: null,
    content_rating: null,
    store_url: null,
    note: null,
    source: "Apple iTunes Search API (keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

interface ItunesSearch {
  resultCount: number;
  results: {
    trackName?: string;
    trackId?: number;
    artistName?: string;
    averageUserRating?: number;
    userRatingCount?: number;
    userRatingCountForCurrentRelease?: number;
    formattedPrice?: string;
    contentAdvisoryRating?: string;
    trackViewUrl?: string;
  }[];
}

function bandOf(avg: number): string {
  if (avg >= 4.5) return "4.5+ (top band)";
  if (avg >= 4.0) return "4.0–4.4";
  if (avg >= 3.0) return "3.0–3.9";
  if (avg >= 2.0) return "2.0–2.9";
  return "under 2.0";
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["app", "name", "id"]);
  const source = (stated || query || "").trim().slice(0, 200);

  if (!source) {
    return NextResponse.json(
      answer({ verdict: "app_not_identified", confidence: 0.01, reason: "No app name or store id in the request — nothing is checked or guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    const idMatch = source.match(/\bid(\d{6,12})\b/) ?? (/^\d{6,12}$/.test(source) ? [null, source] : null);
    let body: ItunesSearch | null = null;
    if (idMatch?.[1]) {
      body = await getAllow404<ItunesSearch>(`https://itunes.apple.com/lookup?id=${idMatch[1]}`, 15_000).then((r) => r.body);
    }
    let searchedTerm: string | null = null;
    if (!body?.results?.length) {
      const term = source.replace(/^app\s+/i, "").replace(/\bon (the )?(app ?store|ios)\b.*$/i, "").trim();
      searchedTerm = term;
      const search = await getAllow404<ItunesSearch>(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=software&limit=3`, 15_000);
      body = search.body;
    }

    // iTunes search pads ANY term with unrelated apps (a nonsense name once
    // surfaced Apple's own "App Store Connect" as the top hit and the route
    // reported its numbers as an answer). On the search path, the match must
    // actually carry the asked-for tokens; the id path is already exact.
    const STOP = new Set(["the", "app", "for", "and", "ios", "store"]);
    const tokens = ((searchedTerm ?? "").toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((t) => !STOP.has(t));
    const relevant = (r: { trackName?: string; artistName?: string }): boolean => {
      if (!tokens.length) return true;
      const hay = `${r.trackName ?? ""} ${r.artistName ?? ""}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    };
    const app = (body?.results ?? []).find((r) => r.trackId && relevant(r));
    if (!app?.trackId) {
      return NextResponse.json(
        answer({ verdict: "app_not_found", app_name: source, confidence: 0.8, reason: `No App Store entry matches "${source}" (US storefront).` }),
        { headers: jsonHeaders(300, 3600) },
      );
    }

    const avg = typeof app.averageUserRating === "number" ? roundNum(app.averageUserRating) : null;
    const count = typeof app.userRatingCount === "number" ? app.userRatingCount : null;
    return NextResponse.json(
      answer({
        available: true,
        verdict: "ok",
        app_name: app.trackName ?? null,
        app_id: String(app.trackId),
        developer: app.artistName ?? null,
        average_user_rating: avg,
        rating_count: count,
        rating_count_current_version: typeof app.userRatingCountForCurrentRelease === "number" ? app.userRatingCountForCurrentRelease : null,
        rating_band: avg !== null ? bandOf(avg) : null,
        price: app.formattedPrice ?? null,
        content_rating: app.contentAdvisoryRating ?? null,
        store_url: app.trackViewUrl ?? null,
        note: "Only the platform-published aggregates are returned. The per-star distribution, review velocity and reviewer histories that full review forensics needs are not published by the storefront and are not inferred here.",
        confidence: 0.95,
        reason:
          `iTunes lookup read live for "${app.trackName}" (${app.artistName ?? "unknown developer"}): ` +
          (avg !== null ? `${avg} average across ${count ?? "an unknown number of"} ratings.` : "the entry carries no published rating."),
        answer:
          avg !== null
            ? `${app.trackName} holds a ${avg} average from ${count ?? "unknown"} ratings (${bandOf(avg)}).`
            : `${app.trackName} has no published rating yet.`,
      }),
      { headers: jsonHeaders(300, 3600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        app_name: source,
        confidence: 0,
        reason: `iTunes read failed (${err instanceof Error ? err.message : String(err)}); no rating is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
const route = minerRoute({ slug: "nightshift-review", minerId: 0, intents: ["APP_REVIEW_SIGNAL_CHECK"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);