import { cached } from "@/lib/minerx";
import { FLEET_REGISTRY, type FleetEntry } from "@/lib/fleet-registry";

/**
 * The fleet cross-check: fires every specialist's probe question — the same
 * keyless read an external caller makes — and grades what came back.
 *
 * A specialist is `alive` when it returned a receipt: either a real answer
 * (available=true) or an honest refusal that still carries its own sentence
 * in `answer`. A dead endpoint, a 5xx or a null answer with no sentence is
 * `failed`. Nothing is retried into flattery: what the page and the JSON
 * show is exactly what the wire returned, so /status is a public trust
 * artifact, not a marketing figure.
 *
 * The whole snapshot is cached for 15 minutes, so the page, the JSON feed
 * and the daily cron warm all share one coherent cross-check per window
 * (per lambda instance).
 */

export const FLEET_TOTAL = FLEET_REGISTRY.length;
const PROBE_TIMEOUT_MS = 25_000;
const CACHE_TTL_MS = 15 * 60_000;

export interface FleetProbeResult {
  slug: string;
  dir: string;
  label: string;
  intent: string;
  alive: boolean;
  answered: boolean; // available=true — a real read, not just an honest refusal
  verdict: string | null;
  latencyMs: number;
  excerpt: string | null;
}

export interface FleetStatus {
  checkedAt: string;
  origin: string;
  durationMs: number;
  aliveCount: number;
  answeredCount: number;
  total: number;
  results: FleetProbeResult[];
}

async function probe(entry: FleetEntry, origin: string): Promise<FleetProbeResult> {
  const qs = new URLSearchParams(entry.probe).toString();
  const url = `${origin}/api/miner/${entry.dir}?${qs}`;
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "nightshift-fleet-status/1.0" },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      cache: "no-store",
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      return { ...base(entry), alive: false, answered: false, verdict: null, latencyMs, excerpt: `HTTP ${res.status}` };
    }
    const body = (await res.json()) as { available?: boolean; verdict?: string; answer?: string | null };
    const answered = body.available === true;
    const sentence = typeof body.answer === "string" && body.answer.trim().length > 0 ? body.answer.trim() : null;
    return {
      ...base(entry),
      alive: answered || sentence !== null,
      answered,
      verdict: typeof body.verdict === "string" ? body.verdict : null,
      latencyMs,
      excerpt: sentence ? sentence.slice(0, 160) : null,
    };
  } catch (err) {
    return {
      ...base(entry),
      alive: false,
      answered: false,
      verdict: null,
      latencyMs: Date.now() - t0,
      excerpt: err instanceof Error ? err.message.slice(0, 120) : "probe failed",
    };
  }
}

function base(entry: FleetEntry): Pick<FleetProbeResult, "slug" | "dir" | "label" | "intent"> {
  return { slug: entry.slug, dir: entry.dir, label: entry.label, intent: entry.intent };
}

export function runFleetStatus(origin: string): Promise<FleetStatus> {
  return cached("fleet:status", CACHE_TTL_MS, async () => {
    const t0 = Date.now();
    const results = await Promise.all(FLEET_REGISTRY.map((e) => probe(e, origin)));
    return {
      checkedAt: new Date().toISOString(),
      origin,
      durationMs: Date.now() - t0,
      aliveCount: results.filter((r) => r.alive).length,
      answeredCount: results.filter((r) => r.answered).length,
      total: FLEET_TOTAL,
      results,
    };
  });
}

/** Resolves the deployment origin a server-side caller should probe itself at. */
export function originFromHeaders(h: Headers): string {
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "nightshift-telegraph.vercel.app";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}
