import { randomUUID } from "node:crypto";

import type { NextRequest, NextResponse } from "next/server";

import { persistence } from "@/lib/storage";
import { BEST_EFFORT_TIMEOUT_MS, boundedQuery, dbBreakerOpen } from "@/lib/db/client";

/**
 * The miner execution log — the deployment's record of what its miner
 * endpoints actually answered.
 *
 * Before this store existed the miner track had no operational memory: the
 * network's evaluators and spot-checkers hit /api/miner/* and nothing kept
 * the question, the intent, the verdict or the latency, so "what did our
 * miners do today?" was unanswerable from the app. Every app-served route
 * now records one row per execution through the `minerRoute` wrapper.
 *
 * Contracts (same culture as the overview sections):
 *  - RECORDING NEVER BREAKS AN ANSWER. recordMinerRun swallows every failure
 *    (store down, deadline) — the miner's response to the network is the
 *    product; the log is bookkeeping.
 *  - DEPLOYMENT-SCOPED, NOT WALLET-SCOPED. Miner traffic is network traffic;
 *    rows carry no caller identity, only the operational facts.
 *  - nightshift-fx (6226) is a pure proxy to Frankfurter and never touches
 *    this app, so it cannot appear in the log; the roster says so explicitly
 *    rather than implying a silent zero.
 */

export interface MinerRunRecord {
  id: string;
  /** Execution time, epoch ms. */
  ts: number;
  slug: string;
  /** On-chain registration id — verified against the node's /engine/v1/miners
   *  registry on 2026-12-02. The retired YAML ids 914001–914018 are not miner
   *  ids (the node rejects them, "retired_miner_id"); they are accepted as pins
   *  and resolved to the slug — see RETIRED_YAML_IDS below. */
  minerId: number;
  intent: string;
  /** The question as received, truncated — operational context, not a transcript. */
  question: string | null;
  verdict: string | null;
  confidence: number | null;
  available: boolean | null;
  /** Wall-clock cost of the whole handler, including upstream reads. */
  latencyMs: number;
  source: string | null;
}

/** The deployment's registered miner roster (CORPTRACE registration home). */
export interface MinerRosterEntry {
  minerId: number;
  slug: string;
  intents: string[];
  endpoint: string | null;
  upstream: string;
  /** True when executions flow through this app and land in the log. */
  logged: boolean;
}

export const NIGHTSHIFT_MINERS: MinerRosterEntry[] = [
  { minerId: 6226, slug: "nightshift-fx", intents: ["FX_NOW_EUR", "FX_NOW_CAD", "FX_NOW_SEK"], endpoint: null, upstream: "Frankfurter (ECB)", logged: false },
  { minerId: 6227, slug: "nightshift-cve", intents: ["CVE_LOOKUP_CVSS"], endpoint: "/api/miner/cve", upstream: "NVD API 2.0", logged: true },
  { minerId: 6228, slug: "nightshift-stock", intents: ["STOCK_PRICE_US_EQUITY"], endpoint: "/api/miner/stock", upstream: "Yahoo → Stooq → Nasdaq", logged: true },
  { minerId: 6236, slug: "nightshift-crypto", intents: ["CRYPTO_PRICE_USD"], endpoint: "/api/miner/crypto", upstream: "Yahoo → Coinbase → Binance.US", logged: true },
  { minerId: 6237, slug: "nightshift-fx-convert", intents: ["CURRENCY_EXCHANGE_CONVERT"], endpoint: "/api/miner/fxconvert", upstream: "Frankfurter (ECB)", logged: true },
  { minerId: 6239, slug: "nightshift-weather", intents: ["WEATHER_CHECK_TEMPERATURE"], endpoint: "/api/miner/weather", upstream: "Open-Meteo", logged: true },
  { minerId: 6241, slug: "nightshift-ssl", intents: ["SSL_VERIFICATION_CERT"], endpoint: "/api/miner/ssl", upstream: "direct TLS handshake", logged: true },
  { minerId: 6243, slug: "nightshift-threat", intents: ["THREAT_INTELLIGENCE_INDICATOR"], endpoint: "/api/miner/threat", upstream: "GreyNoise + DNS + RDAP", logged: true },
  { minerId: 6244, slug: "nightshift-sports", intents: ["SPORTS_SCORE_GENERAL", "GAME_RESULT_GENERAL"], endpoint: "/api/miner/sports", upstream: "ESPN scoreboard", logged: true },
  { minerId: 6246, slug: "nightshift-ipgeo", intents: ["IP_GEOLOCATION_GENERAL"], endpoint: "/api/miner/ipgeo", upstream: "ipwho.is → geojs → ip-api", logged: true },
  { minerId: 6247, slug: "nightshift-grammar", intents: ["GRAMMAR_SPELL_CHECK_GENERAL"], endpoint: "/api/miner/grammar", upstream: "LanguageTool", logged: true },
  { minerId: 6248, slug: "nightshift-academic", intents: ["ACADEMIC_SEARCH_GENERAL"], endpoint: "/api/miner/academic", upstream: "Crossref → DBLP → Europe PMC", logged: true },
  { minerId: 6249, slug: "nightshift-tvl", intents: ["TVL_LOOKUP_GENERAL"], endpoint: "/api/miner/tvl", upstream: "DefiLlama", logged: true },
  { minerId: 6250, slug: "nightshift-gas", intents: ["GAS_PRICE_GENERAL"], endpoint: "/api/miner/gas", upstream: "chain RPCs (publicnode)", logged: true },
  { minerId: 6253, slug: "nightshift-dns", intents: ["DNS_RECORD_LOOKUP_GENERAL"], endpoint: "/api/miner/dns", upstream: "system resolvers (node:dns)", logged: true },
  { minerId: 6302, slug: "nightshift-research", intents: ["RESEARCH_QUERY_GENERAL", "RESEARCH_SYNTHESIS_GENERAL"], endpoint: "/api/miner/research", upstream: "Tencent Hunyuan + live citation verification + World Bank data path", logged: true },
  { minerId: 6272, slug: "nightshift-netmonitor", intents: ["SERVER_UPTIME_MONITOR"], endpoint: "/api/miner/netmonitor", upstream: "timed DNS/TLS/HTTP probes", logged: true },
  { minerId: 6270, slug: "nightshift-validator", intents: ["VALIDATOR_PERFORMANCE_VERIFY_GENERAL"], endpoint: "/api/miner/validator", upstream: "Beacon API via PublicNode", logged: true },
  // minerId 0 = not yet registered; registration pending faucet gas + bond
  // (assigned id replaces the 0 the moment the registration tx lands).
  { minerId: 0, slug: "nightshift-onchain-state", intents: ["ONCHAIN_METRIC_VERIFY_GENERAL", "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL", "ONCHAIN_TX_LOOKUP_GENERAL", "WALLET_BALANCE_CHECK_GENERAL"], endpoint: "/api/miner/onchain", upstream: "chain JSON-RPC via publicnode (keyless)", logged: true },
  { minerId: 0, slug: "nightshift-chat", intents: ["CHAT_COMPLETION_GENERAL", "LANGUAGE_GENERATION_GENERAL"], endpoint: "/api/miner/chat", upstream: "server-side language models (Tencent Hunyuan, ByteDance Seed, NVIDIA NIM)", logged: true },
];

/**
 * The retired YAML ids (914001–914018) from the original registration bundle.
 * They are NOT miner ids — the node rejects them outright ("retired_miner_id",
 * observed live 2026-12-02: "914004 is the YAML id of miner nightshift-crypto,
 * not a miner id: a miner's id is its on-chain registration id. Use 6236").
 * Kept as an alias table only, so a stale numeric pin still routes to the
 * right miner by slug instead of failing at the node.
 */
const RETIRED_YAML_IDS: Record<string, string> = {
  "914001": "nightshift-fx",
  "914002": "nightshift-cve",
  "914003": "nightshift-stock",
  "914004": "nightshift-crypto",
  "914005": "nightshift-fx-convert",
  "914006": "nightshift-weather",
  "914007": "nightshift-ssl",
  "914008": "nightshift-threat",
  "914009": "nightshift-sports",
  "914010": "nightshift-ipgeo",
  "914011": "nightshift-grammar",
  "914012": "nightshift-academic",
  "914013": "nightshift-tvl",
  "914014": "nightshift-gas",
  "914015": "nightshift-dns",
  "914016": "nightshift-research",
  "914017": "nightshift-netmonitor",
  "914018": "nightshift-validator",
};

/**
 * Resolve a pinned miner reference to its canonical slug. Slugs pass
 * through; a numeric pin resolves to the slug when it is either a retired
 * YAML id or a current registration id, and any other number is left
 * untouched so the node's own error stays meaningful.
 */
export function resolveMinerPin(ref: string): string {
  const trimmed = ref.trim();
  if (!/^\d+$/.test(trimmed)) return trimmed;
  const retired = RETIRED_YAML_IDS[trimmed];
  if (retired) return retired;
  const current = NIGHTSHIFT_MINERS.find((m) => String(m.minerId) === trimmed);
  return current ? current.slug : trimmed;
}

/** Storage facade calls. Newest first. */
export async function listMinerRuns(limit = 50): Promise<MinerRunRecord[]> {
  return persistence().listMinerRuns(limit);
}

export async function appendMinerRun(run: MinerRunRecord): Promise<void> {
  await persistence().appendMinerRun(run);
}

const QUESTION_PARAM_ALIASES = ["query", "q", "text", "sentence", "indicator", "ip", "domain", "location", "city", "protocol", "chain", "league", "team", "date", "search", "cve_id", "window_hours"];

function questionOf(url: URL): string | null {
  for (const name of QUESTION_PARAM_ALIASES) {
    const v = url.searchParams.get(name);
    if (v && v.trim()) return v.trim().slice(0, 300);
  }
  return null;
}

/**
 * Deterministic [0,1) sample for a run id: stable across restarts and
 * workers, so any given execution is always either kept or skipped — the
 * activity page stays a consistent sample instead of an arbitrary one.
 */
function sampleOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100_000) / 100_000;
}

/**
 * Fraction of successful runs recorded (0–1). Failures are ALWAYS recorded:
 * the log exists so "what did our miners do today?" stays answerable, and
 * what did not work is the part that cannot be reconstructed later. Every
 * recorded row is a DB write, and on metered compute (Neon free plan) each
 * write against a suspended compute can cost a multi-minute wake-up —
 * successes are sampled, default 1 in 2. Set NIGHTSHIFT_MINER_LOG_SAMPLE=1
 * to record everything again; 0 records failures only.
 */
export function minerLogSampleRate(): number {
  const text = (process.env.NIGHTSHIFT_MINER_LOG_SAMPLE ?? "").trim();
  if (!text) return 0.5; // unset/blank: the documented default
  const raw = Number(text);
  if (!Number.isFinite(raw) || raw < 0) return 0.5;
  return Math.min(1, raw);
}

/** Whether this run should be recorded under the current sampling policy. */
export function minerLogShouldRecord(run: Pick<MinerRunRecord, "id" | "available" | "verdict">): boolean {
  const rate = minerLogSampleRate();
  if (rate >= 1) return true;
  if (run.available === false || run.verdict === "handler_error") return true;
  return sampleOf(run.id) < rate;
}

/** Persist one execution; every failure is swallowed (logged to stderr). */
async function recordMinerRun(run: MinerRunRecord): Promise<void> {
  if (!minerLogShouldRecord(run)) return;
  // An open breaker means the store is already known to be failing: another
  // connection attempt per miner call is pure latency spent on a row that
  // will probably not land anyway. Skip entirely until the cooldown passes.
  if (dbBreakerOpen()) return;
  try {
    // Best-effort at the QUERY level, not only at the await: the write itself
    // is bounded to BEST_EFFORT_TIMEOUT_MS (~1.5s) so a hanging store neither
    // delays the answer nor holds the shared chain slot for the full bound.
    await boundedQuery(appendMinerRun(run), BEST_EFFORT_TIMEOUT_MS, "miner run log write timeout");
  } catch (err) {
    console.error("miner activity: recording failed (answer unaffected)", err instanceof Error ? err.message : err);
  }
}

interface MinerRouteConfig {
  slug: string;
  minerId: number;
  /** Declared intents; when the response carries intent_hint (sports), it wins. */
  intents: string[];
}

/**
 * Wrap a miner GET handler so every execution is recorded. The response the
 * network sees is byte-identical whether or not recording succeeds; the
 * record await is bounded by a deadline so a sick store adds at most ~1.5s
 * and never an error.
 */
export function minerRoute(
  config: MinerRouteConfig,
  handler: (req: NextRequest) => Promise<NextResponse>,
): (req: NextRequest) => Promise<NextResponse> {
  return async (req) => {
    const startedAt = Date.now();
    let res: NextResponse;
    try {
      res = await handler(req);
    } catch (err) {
      // Handler crashed before a response existed: record the failure, then
      // rethrow so the framework's own error page applies. Awaiting here is
      // free (the response is already lost) and recordMinerRun never throws.
      await recordMinerRun({
        id: randomUUID(),
        ts: startedAt,
        slug: config.slug,
        minerId: config.minerId,
        intent: config.intents[0] ?? "UNKNOWN",
        question: questionOf(new URL(req.url)),
        verdict: "handler_error",
        confidence: 0,
        available: false,
        latencyMs: Date.now() - startedAt,
        source: null,
      });
      throw err;
    }
    const latencyMs = Date.now() - startedAt;
    const url = new URL(req.url);
    // Clone before the framework streams the original away.
    const payload = await res
      .clone()
      .json()
      .catch(() => null);
    const intent =
      typeof payload?.intent_hint === "string" && payload.intent_hint
        ? payload.intent_hint
        : (config.intents[0] ?? "UNKNOWN");
    const run: MinerRunRecord = {
      id: randomUUID(),
      ts: startedAt,
      slug: config.slug,
      minerId: config.minerId,
      intent: intent ?? "UNKNOWN",
      question: questionOf(url),
      verdict: typeof payload?.verdict === "string" ? payload.verdict : null,
      confidence: typeof payload?.confidence === "number" ? payload.confidence : null,
      available: typeof payload?.available === "boolean" ? payload.available : null,
      latencyMs,
      source: typeof payload?.source === "string" ? payload.source.slice(0, 160) : null,
    };
    await Promise.race([
      recordMinerRun(run),
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ]);
    return res;
  };
}
