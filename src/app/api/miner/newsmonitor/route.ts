import { NextRequest, NextResponse } from "next/server";
import { cached } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";
import { parseRssItems, queryTerms, titleMatches, FeedItem } from "@/lib/feedparse";

/**
 * Track 1 miner endpoint — NEWS_MONITORING_GENERAL.
 *
 * Answers "what new reporting exists about <TOPIC>?" with receipted reads of
 * PUBLIC, KEYLESS feeds: a Google News RSS search (cross-outlet, AU edition)
 * and the Australian Cybersecurity Magazine's own feed, filtered by the
 * query's content words. This is the discovery rail for Cascade's open
 * questions: new dated reporting about an incident is receipted when it
 * appears — item presence is evidence a story EXISTS, not that its claims
 * are true; the receipt never states the claim, only the reporting.
 *
 * Honest negatives: a blocked or erroring feed is reported per-feed (status
 * blocked/error) and never silently dropped; when every feed fails the
 * verdict is upstream_error with the per-feed reasons; when feeds succeed
 * but nothing matches, verdict is no_new_items — a valid monitoring result,
 * not an error.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const GOOGLE_NEWS_RSS = "https://news.google.com/rss/search";
const ACSM_FEED = "https://australiancybersecuritymagazine.com.au/feed/";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

export interface NewsMonitorItem extends FeedItem {
  /** Which feed produced the item. */
  feed: string;
}

interface FeedOutcome {
  feed: string;
  label: string;
  status: "ok" | "blocked" | "error";
  items: NewsMonitorItem[];
  note?: string;
}

export interface NewsMonitorAnswer {
  available: boolean;
  verdict: "monitored" | "no_new_items" | "query_too_short" | "upstream_error";
  query: string;
  /** Canonical intent fields (NEWS_HEADLINES_GENERAL grades these): the
   *  topic echoed back, the headline titles and their URLs in order, the
   *  window they were drawn from, and the top headline on its own. */
  topic: string;
  headlines: string[];
  urls: string[];
  window: string;
  top_headline: string | null;
  /** Canonical fields for NEWS_SEARCH_GENERAL: the answer written out,
   *  how many sources it drew on, the source list, and a ≤80-char brief. */
  answer: string | null;
  result_count: number;
  sources: string[];
  brief: string | null;
  count: number;
  items: NewsMonitorItem[];
  feeds: { feed: string; label: string; status: string; items: number; note?: string }[];
  retrieved_at: string;
  confidence: number;
  reason: string;
}

/** One retry for the throttle-class responses (the WMF/Cloudflare edges
 *  403/429 cloud egress in bursts — observed live 2026-12-27); the second
 *  attempt rides the same envelope after a short backoff. Anything else
 *  passes through untouched. */
async function fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (res.status === 403 || res.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    return fetch(url, init);
  }
  return res;
}

async function readFeed(url: string, label: string, feed: string, terms: string[] | null): Promise<FeedOutcome> {
  try {
    const res = await fetchWithRetry(url, {
      headers: { "User-Agent": UA, Accept: "application/rss+xml, application/xml, text/xml, */*" },
      signal: AbortSignal.timeout(8_000),
    });
    if (res.status === 403 || res.status === 401 || res.status === 429 || res.status === 451) {
      return { feed, label, status: "blocked", items: [], note: `HTTP ${res.status} — the feed refused this deployment's egress; receipted as a blocked read, never guessed through` };
    }
    if (!res.ok) {
      return { feed, label, status: "error", items: [], note: `HTTP ${res.status}` };
    }
    const body = await res.text();
    let items = parseRssItems(body, label);
    if (terms) items = items.filter((i) => titleMatches(i.title, terms));
    return { feed, label, status: "ok", items: items.map((i) => ({ ...i, feed })) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { feed, label, status: "error", items: [], note: msg.includes("aborted") ? `timed out after 8s: ${label}` : msg };
  }
}

async function monitorQuery(query: string): Promise<NewsMonitorAnswer> {
  const envelope = (partial: Partial<NewsMonitorAnswer> & Pick<NewsMonitorAnswer, "verdict" | "confidence" | "reason">): NewsMonitorAnswer => ({
    available: false,
    query,
    topic: query,
    headlines: [],
    urls: [],
    window: "public RSS feeds, latest items at ask time",
    top_headline: null,
    answer: null,
    result_count: 0,
    sources: [],
    brief: null,
    count: 0,
    items: [],
    feeds: [],
    retrieved_at: new Date().toISOString(),
    ...partial,
  });

  if (query.trim().length < 3) {
    return envelope({
      verdict: "query_too_short",
      confidence: 0,
      reason: "Query too short to monitor — pass a topic of at least 3 characters (e.g. ?q=Woolworths+cyber).",
    });
  }

  const terms = queryTerms(query);
  // Google News search: the search IS the filter, so no term pass needed.
  // The ACSM feed ignores the query (fixed topical feed), so its items are
  // filtered by the query's content words.
  const outcomes = await Promise.all([
    readFeed(
      `${GOOGLE_NEWS_RSS}?q=${encodeURIComponent(query)}&hl=en-AU&gl=AU&ceid=AU:en`,
      "Google News (AU edition search)",
      "google-news",
      null,
    ),
    readFeed(ACSM_FEED, "Australian Cybersecurity Magazine", "acsm", terms),
  ]);

  const feeds = outcomes.map((o) => ({ feed: o.feed, label: o.label, status: o.status, items: o.items.length, note: o.note }));
  const okFeeds = outcomes.filter((o) => o.status === "ok");
  if (okFeeds.length === 0) {
    return envelope({
      verdict: "upstream_error",
      confidence: 0,
      reason: `All monitoring feeds failed — ${outcomes.map((o) => `${o.label}: ${o.status}${o.note ? ` (${o.note.slice(0, 120)})` : ""}`).join("; ")}. No reporting is invented from a failed read.`,
    });
  }

  const seen = new Set<string>();
  const items: NewsMonitorItem[] = [];
  for (const o of okFeeds) {
    for (const item of o.items) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      items.push(item);
    }
  }

  if (items.length === 0) {
    return envelope({
      verdict: "no_new_items",
      available: true,
      confidence: 0.75,
      reason: `Monitoring ran clean across ${okFeeds.length} feed(s) but no item matched "${query}" right now — a valid zero, receipted as such.`,
      feeds,
    });
  }

  const headlines = items.slice(0, 10).map((i) => i.title);
  const urls = items.slice(0, 10).map((i) => i.url);
  const top = items[0];
  const dated = (ts: string | null) => (ts ? ` (${ts.slice(0, 10)})` : "");
  const answerText = top
    ? `${top.title}${dated(top.publishedAt)}${items.length > 1 ? ` — plus ${items.length - 1} more dated public report(s), latest: ${items.slice(1, 4).map((i) => i.title).join("; ")}.` : ""}`
    : null;
  const brief = top ? `${top.title}`.slice(0, 80) : null;
  return envelope({
    verdict: "monitored",
    available: true,
    count: items.length,
    items: items.slice(0, 20),
    headlines,
    urls,
    top_headline: top ? top.title : null,
    answer: answerText,
    result_count: items.length,
    sources: [...new Set(items.map((i) => i.source))].slice(0, 10),
    brief,
    confidence: 0.9,
    reason: `${items.length} receipted public-reporting item(s) for "${query}" across ${okFeeds.length} reachable feed(s). Items are dated, linked reports — evidence that a story exists, not verification of its claims.`,
    feeds,
  });
}

// Exported for hermetic tests (vitest calls the handler directly with a
// stubbed global fetch); the served route is the minerRoute-wrapped GET.
export async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = (url.searchParams.get("q") ?? url.searchParams.get("query") ?? url.searchParams.get("topic") ?? "").trim().slice(0, 240);
  const body = await cached(`newsmonitor:${query.toLowerCase()}`, 300_000, () => monitorQuery(query));
  return NextResponse.json(body, {
    headers: { "Cache-Control": "public, s-maxage=120, stale-while-revalidate=600" },
  });
}

// minerId 0: the specialist is not yet registered on the Telegraph network —
// registration (network id) follows the same path the other keyless miners
// took once their envelopes stabilise.
const route = minerRoute({ slug: "nightshift-newsmonitor", minerId: 0, intents: ["NEWS_MONITORING_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);