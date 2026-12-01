import { listMinerRuns, NIGHTSHIFT_MINERS, type MinerRosterEntry, type MinerRunRecord } from "@/lib/miner-activity";

/**
 * The fleet view: the registered Nightshift roster joined with what this
 * deployment actually answered (the miner execution log). One call, one
 * pass over the log, newest-first — consumed by the miners pages so the
 * operational picture ("what did our miners do today?") is readable in the
 * explorer instead of living only in an endpoint.
 */

export interface FleetRow extends MinerRosterEntry {
  /** Runs recorded inside the fetched window. */
  runsLogged: number;
  lastRun: Pick<MinerRunRecord, "ts" | "verdict" | "confidence" | "intent" | "question"> | null;
}

export interface FleetView {
  rows: FleetRow[];
  /** The log window actually read (the store caps how far back we can see). */
  windowSize: number;
}

export async function fleetView(limit = 240): Promise<FleetView> {
  const runs = await listMinerRuns(limit);
  const bySlug = new Map<string, MinerRunRecord[]>();
  for (const r of runs) {
    const list = bySlug.get(r.slug);
    if (list) list.push(r);
    else bySlug.set(r.slug, [r]);
  }
  const rows: FleetRow[] = NIGHTSHIFT_MINERS.map((entry) => {
    const own = bySlug.get(entry.slug) ?? [];
    const last = own[0];
    return {
      ...entry,
      runsLogged: entry.logged ? own.length : 0,
      lastRun: entry.logged && last ? { ts: last.ts, verdict: last.verdict, confidence: last.confidence, intent: last.intent, question: last.question } : null,
    };
  });
  return { rows, windowSize: runs.length };
}

export async function fleetForSlug(slug: string): Promise<MinerRosterEntry | null> {
  return NIGHTSHIFT_MINERS.find((m) => m.slug === slug && m.logged) ?? null;
}

export async function slugRuns(slug: string, limit = 200): Promise<MinerRunRecord[]> {
  const runs = await listMinerRuns(limit);
  return runs.filter((r) => r.slug === slug).slice(0, 40);
}

/** Verdict → tone for the dense chips. Unknown verdicts stay neutral. */
const BAD_VERDICTS = new Set(["handler_error", "model_unavailable", "upstream_error"]);
export function verdictTone(verdict: string | null): "good" | "bad" | "neutral" {
  if (!verdict) return "neutral";
  if (verdict === "ok") return "good";
  if (BAD_VERDICTS.has(verdict)) return "bad";
  return "neutral";
}
