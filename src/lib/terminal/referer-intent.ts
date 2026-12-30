/**
 * The intent the user already chose, recovered from the page they asked from.
 *
 * The miner page links each "Ask this miner" / "Serves: …" action to
 * `/terminal?miner=…&intent=…`, so the terminal page URL carries the intent.
 * The terminal's free-text compose sends `{query, miner}` without it, and the
 * node refuses that pinned body with `intent_required`. Same-origin fetches
 * keep the full page URL in the Referer, so the ask routes can recover the
 * chosen intent without the client having to resend it.
 *
 * Returns undefined when the Referer carries no intent — the node's own
 * `intent_required` verdict (with the miner's intent list) then stands.
 */
export function refererIntent(req: Request): string | undefined {
  const ref = req.headers.get("referer");
  if (!ref) return undefined;
  try {
    const u = new URL(ref);
    const intent = u.searchParams.get("intent")?.trim().toUpperCase();
    return intent && /^[A-Z][A-Z0-9_]*$/.test(intent) ? intent : undefined;
  } catch {
    return undefined;
  }
}

/** Attach the Referer's intent to a query-only body. The body is returned
 *  unchanged when it already names an intent or carries no query. */
export function withRefererIntent(body: unknown, req: Request): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const b = body as Record<string, unknown>;
  if (typeof b.intent === "string" && b.intent.trim()) return body;
  if (typeof b.query !== "string" || !b.query.trim()) return body;
  const intent = refererIntent(req);
  return intent ? { ...b, intent } : body;
}
