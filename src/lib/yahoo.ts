/**
 * Shared Yahoo Finance chart-API reader for the miner resolver routes.
 *
 * Yahoo fronts the same keyless endpoint on query1 and query2; bursting one
 * host draws 429s, so requests alternate hosts and retry a bounded number
 * of times before callers degrade to an honest upstream_error. HTTP 404 is
 * rethrown immediately — it is definitive ("no such symbol"), not throttle
 * noise, and routes map it to a not-found verdict.
 *
 * Circuit breaker (2026-12-29): Yahoo 429s Vercel egress CHRONICALLY (the
 * round-4 finding). Retrying four times with growing backoff on every read
 * cost ~4 s per call before the keyless fallback ladder even started, which
 * is exactly the latency profile that fails validator probes. The breaker
 * below remembers throttle failures for five minutes: while open, calls
 * throw instantly and callers fall through to their keyless rungs with no
 * stall; one real attempt after the open window closes it again. A 404
 * never opens the breaker — it is a per-symbol definitive answer, not an
 * outage.
 */

export const YAHOO_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

const YAHOO_HOSTS = ["https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"];

/** One probe after the open window; 5 min of instant-skip after throttle noise. */
const BREAKER_OPEN_MS = 5 * 60_000;
const MAX_ATTEMPTS = 2;
const ATTEMPT_TIMEOUT_MS = 6_000;
const BACKOFF_MS = 150;

let openUntil = 0;

/** Test hook: expose breaker state without reaching into module internals. */
export function yahooBreakerOpen(): boolean {
  return Date.now() < openUntil;
}

export async function fetchChartMeta(symbol: string): Promise<Record<string, unknown>> {
  if (Date.now() < openUntil) {
    throw new Error(`Yahoo circuit open (throttled recently; retrying after ${new Date(openUntil).toISOString()})`);
  }
  let lastErr = "unknown";
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const host = YAHOO_HOSTS[attempt % YAHOO_HOSTS.length];
    try {
      const res = await fetch(`${host}/v8/finance/chart/${encodeURIComponent(symbol)}`, {
        headers: { "User-Agent": YAHOO_UA, Accept: "application/json" },
        signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
        cache: "no-store",
      });
      if (res.status === 429 || res.status >= 500) {
        lastErr = `Yahoo HTTP ${res.status}`;
        await new Promise((r) => setTimeout(r, BACKOFF_MS * (attempt + 1)));
        continue;
      }
      if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
      const body = (await res.json()) as { chart?: { result?: Array<{ meta?: Record<string, unknown> }> } };
      const m = body.chart?.result?.[0]?.meta;
      if (!m) throw new Error("empty chart result");
      openUntil = 0; // a healthy read closes the breaker
      return m;
    } catch (err) {
      if (err instanceof Error && err.message.includes("HTTP 404")) throw err; // definitive: no such symbol
      lastErr = err instanceof Error ? err.message : String(err);
      await new Promise((r) => setTimeout(r, BACKOFF_MS * (attempt + 1)));
    }
  }
  // Throttle/timeout noise opens the breaker so every caller in this window
  // skips the stall; a healthy read later closes it again.
  openUntil = Date.now() + BREAKER_OPEN_MS;
  throw new Error(lastErr);
}
