/**
 * Terminal intent search — the pure matching core, extracted so a regression
 * test can pin the behavior testers actually exercise.
 *
 * The round-3 tester report ("crypto price usd" finds nothing, "liquidity
 * depth" same, single words work) came from a whole-query substring match:
 * the phrase had to appear CONTIGUOUSLY in the intent name or description.
 * The matcher now:
 *
 * 1. tokenizes the query on whitespace plus underscore/hyphen (an
 *    underscored intent like CRYPTO_PRICE_USD reads the same as the words),
 * 2. lowercases and matches case-insensitively against the combined
 *    intent+description text (whose own separators are normalized to spaces),
 * 3. requires EVERY token to hit somewhere — the intent still has to be
 *    about everything asked,
 * 4. falls back to ANY-token hits ranked by how many tokens matched, so a
 *    partial phrase still surfaces the closest intents instead of an empty
 *    result for one stray word.
 */

export interface IntentSearchItem {
  intent: string;
  description?: string;
}

/** Normalize a string for matching: lowercase, separators read as spaces. */
function norm(s: string): string {
  return s.toLowerCase().replace(/[_-]+/g, " ");
}

function tokenize(q: string): string[] {
  return norm(q).split(/\s+/).filter(Boolean);
}

/**
 * Match every token, fall back to any-token ranked by match count.
 * Deduplicated tokens; an all-punctuation query yields no tokens and no hits
 * (the caller shows its honest empty state).
 */
export function filterIntents<T extends IntentSearchItem>(intents: T[], query: string): T[] {
  const tokens = Array.from(new Set(tokenize(query)));
  if (tokens.length === 0) return intents;
  const withScores = intents.map((item) => {
    const haystack = norm(`${item.intent} ${item.description ?? ""}`);
    const hits = tokens.filter((t) => haystack.includes(t)).length;
    return { item, hits };
  });
  const every = withScores.filter((s) => s.hits === tokens.length).map((s) => s.item);
  if (every.length > 0) return every;
  return withScores
    .filter((s) => s.hits > 0)
    .sort((a, b) => b.hits - a.hits) // stable sort keeps catalog order on ties
    .map((s) => s.item);
}
