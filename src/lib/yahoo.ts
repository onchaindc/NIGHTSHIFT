/**
 * Shared Yahoo Finance chart-API reader for the miner resolver routes.
 *
 * Yahoo fronts the same keyless endpoint on query1 and query2; bursting one
 * host draws 429s, so requests alternate hosts and retry a bounded number of
 * times before callers degrade to an honest upstream_error. HTTP 404 is
 * rethrown immediately — it is definitive ("no such symbol"), not throttle
 * noise, and routes map it to a not-found verdict.
 */

export const YAHOO_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

const YAHOO_HOSTS = ["https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"];

export async function fetchChartMeta(symbol: string): Promise<Record<string, unknown>> {
  let lastErr = "unknown";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const host = YAHOO_HOSTS[attempt % YAHOO_HOSTS.length];
    try {
      const res = await fetch(`${host}/v8/finance/chart/${encodeURIComponent(symbol)}`, {
        headers: { "User-Agent": YAHOO_UA, Accept: "application/json" },
        signal: AbortSignal.timeout(12_000),
        cache: "no-store",
      });
      if (res.status === 429 || res.status >= 500) {
        lastErr = `Yahoo HTTP ${res.status}`;
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
      if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
      const body = (await res.json()) as { chart?: { result?: Array<{ meta?: Record<string, unknown> }> } };
      const m = body.chart?.result?.[0]?.meta;
      if (!m) throw new Error("empty chart result");
      return m;
    } catch (err) {
      if (err instanceof Error && err.message.includes("HTTP 404")) throw err; // definitive: no such symbol
      lastErr = err instanceof Error ? err.message : String(err);
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  throw new Error(lastErr);
}
