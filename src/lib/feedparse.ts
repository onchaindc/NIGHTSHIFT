/**
 * Shared RSS/Atom feed parsing for the keyless monitoring miners.
 *
 * Regex-based on purpose: feeds are small, XML libraries are heavy, and the
 * watch subsystem's fetcher (src/lib/watch/sources.ts) already proved this
 * shape survives production feeds. Every helper returns plain data — a feed
 * that fails to parse is the caller's honest negative, never an exception
 * that invents content.
 */

export interface FeedItem {
  title: string;
  url: string;
  /** Outlet or feed name as the feed itself states it (source tag for Google
   *  News items, feed title otherwise). Never guessed. */
  source: string;
  /** ISO timestamp when the feed publishes one; null when absent/invalid. */
  publishedAt: string | null;
}

function decodeEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

/** First capture of a tag inside one entry block (case-insensitive). */
function tag(entry: string, name: string): string {
  const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(entry);
  return m ? decodeEntities(m[1]) : "";
}

function attr(entry: string, name: string, attrName: string): string {
  const m = new RegExp(`<${name}[^>]*\\s${attrName}="([^"]*)"`, "i").exec(entry);
  return m ? decodeEntities(m[1]) : "";
}

/** Parses one RSS 2.0 or Atom feed body into items (newest-first as served).
 *  Empty array = valid feed with no entries; throw never happens. */
export function parseRssItems(body: string, fallbackSource: string, cap = 20): FeedItem[] {
  const entries = body.match(/<(?:item|entry)[\s\S]*?<\/(?:item|entry)>/g) ?? [];
  const items: FeedItem[] = [];
  for (const entry of entries) {
    if (items.length >= cap) break;
    const title = tag(entry, "title");
    // RSS link is element text; Atom link is an href attribute.
    const url = tag(entry, "link") || attr(entry, "link", "href") || tag(entry, "guid");
    const sourceTag = tag(entry, "source");
    const publishedRaw = tag(entry, "pubDate") || tag(entry, "updated") || tag(entry, "published");
    const published = publishedRaw ? new Date(publishedRaw) : null;
    if (!title || !url) continue;
    items.push({
      title,
      url,
      source: sourceTag || fallbackSource,
      publishedAt: published && !Number.isNaN(published.getTime()) ? published.toISOString() : null,
    });
  }
  // Same URL can appear twice across feeds or inside one feed (Google News
  // occasionally duplicates); first occurrence wins.
  const seen = new Set<string>();
  return items.filter((i) => (seen.has(i.url) ? false : (seen.add(i.url), true)));
}

/** Content words of a query used for matching curated feeds that ignore the
 *  query parameter (fixed topical feeds). Words shorter than 4 characters are
 *  dropped so "OF"/"the"/"A$" noise never matches. */
export function queryTerms(q: string): string[] {
  return Array.from(
    new Set(
      q
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 4),
    ),
  );
}

/** True when any query term appears in the title (case-insensitive). */
export function titleMatches(title: string, terms: string[]): boolean {
  const lower = title.toLowerCase();
  return terms.some((t) => lower.includes(t));
}
