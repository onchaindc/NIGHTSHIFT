import { NextRequest } from "next/server";

import { GET as academicGET } from "@/app/api/miner/academic/route";
import { GET as cveGET } from "@/app/api/miner/cve/route";
import { GET as ipgeoGET } from "@/app/api/miner/ipgeo/route";
import { GET as registryGET } from "@/app/api/miner/registry/route";
import { GET as sportsGET } from "@/app/api/miner/sports/route";
import { GET as tvlGET } from "@/app/api/miner/tvl/route";
import { fetchSignals } from "@/lib/daemon/client";
import type { MinerScore, NetworkIntent, NetworkMiner } from "@/lib/explorer/network";

/**
 * The Answer Board's data layer.
 *
 * The overview is not a dashboard of counters. It shows the network doing its
 * job: questions answered live by this deployment's own miners, the live
 * price of an ask, and the miners leading each intent's latest evaluation.
 * Every read here is live: a failed call resolves to an unavailable card, not
 * to invented content.
 */

export interface AnswerDesk {
  key: "sports" | "crypto" | "companies" | "infrastructure" | "security" | "research";
  label: string;
  intent: string;
  /** Plain question shown on the card. */
  question: string;
  /** Short label for the example chip. */
  chip: string;
  /** Query sent to the miner endpoint. */
  query: string;
  /** Endpoint on this deployment. */
  path: string;
  /** The miner that serves this live sample. */
  minerSlug: string;
}

const minerQuery = (path: string, query: string) => `${path}?query=${encodeURIComponent(query)}`;

export const ANSWER_DESKS: AnswerDesk[] = [
  {
    key: "sports",
    label: "Sports",
    intent: "SPORTS_SCORE_GENERAL",
    question: "Liverpool's last score",
    chip: "Liverpool's last score",
    query: "Liverpool last score",
    path: minerQuery("/api/miner/sports", "Liverpool last score"),
    minerSlug: "nightshift-sports",
  },
  {
    key: "crypto",
    label: "Crypto",
    intent: "TVL_LOOKUP_GENERAL",
    question: "What is the TVL of Aave?",
    chip: "TVL of Aave",
    query: "What is the TVL of Aave?",
    path: minerQuery("/api/miner/tvl", "What is the TVL of Aave?"),
    minerSlug: "nightshift-tvl",
  },
  {
    key: "companies",
    label: "Companies",
    intent: "CORPORATE_REGISTRY_LOOKUP_GENERAL",
    question: "Is Amazon registered with the SEC?",
    chip: "Is Amazon registered with the SEC?",
    query: "Is Amazon registered with the SEC?",
    path: minerQuery("/api/miner/registry", "Is Amazon registered with the SEC?"),
    minerSlug: "nightshift-registry",
  },
  {
    key: "infrastructure",
    label: "Infrastructure",
    intent: "IP_GEOLOCATION_GENERAL",
    question: "Where is 8.8.8.8 located?",
    chip: "Where is 8.8.8.8?",
    query: "Where is 8.8.8.8 located?",
    path: minerQuery("/api/miner/ipgeo", "Where is 8.8.8.8 located?"),
    minerSlug: "nightshift-ipgeo",
  },
  {
    key: "security",
    label: "Security",
    intent: "CVE_LOOKUP_CVSS",
    question: "What is the CVSS score of CVE-2021-44228?",
    chip: "CVSS score of CVE-2021-44228",
    query: "What is the CVSS score of CVE-2021-44228?",
    path: minerQuery("/api/miner/cve", "What is the CVSS score of CVE-2021-44228?"),
    minerSlug: "nightshift-cve",
  },
  {
    key: "research",
    label: "Research",
    intent: "ACADEMIC_SEARCH_GENERAL",
    question: "Find papers on CRISPR gene editing",
    chip: "CRISPR papers",
    query: "Find papers on CRISPR gene editing",
    path: minerQuery("/api/miner/academic", "Find papers on CRISPR gene editing"),
    minerSlug: "nightshift-academic",
  },
];

export type MinerAnswer = Record<string, unknown>;

export interface LiveAnswer {
  desk: AnswerDesk;
  ok: boolean;
  data: MinerAnswer | null;
  error: string | null;
  ms: number;
  checkedAt: string;
}

function recordOf(value: unknown): MinerAnswer | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as MinerAnswer) : null;
}

function unclaimed(data: MinerAnswer): boolean {
  const verdict = typeof data.verdict === "string" ? data.verdict : null;
  return data.available === false || verdict === "upstream_error" || verdict === "lookup_failed";
}

type MinerRunner = (req: NextRequest) => Response | Promise<Response>;

/** Direct in-process call to the same route handlers the network calls. */
export const MINER_RUNNERS: Record<AnswerDesk["key"], MinerRunner> = {
  sports: sportsGET,
  crypto: tvlGET,
  companies: registryGET,
  infrastructure: ipgeoGET,
  security: cveGET,
  research: academicGET,
};

/**
 * Call the deployment's own miner route handlers in parallel. This runs the
 * exact handler the network calls (with its own caching, logging and honest
 * refusals) without a network round trip back through a preview tunnel. A
 * slow or broken endpoint becomes one honest unavailable card; it never
 * blocks the page past its individual timeout or turns into filler content.
 */
export async function loadLiveAnswers(): Promise<LiveAnswer[]> {
  return Promise.all(
    ANSWER_DESKS.map(async (desk): Promise<LiveAnswer> => {
      const started = Date.now();
      try {
        const req = new NextRequest(new URL(desk.path, "http://nightshift.local"));
        const res = await Promise.race([
          Promise.resolve(MINER_RUNNERS[desk.key](req)),
          new Promise<never>((_, reject) => {
            const timer = setTimeout(() => reject(new Error("miner call timed out")), 9_000);
            timer.unref?.();
          }),
        ]);
        if (!res.ok) {
          return {
            desk,
            ok: false,
            data: null,
            error: `miner answered HTTP ${res.status}`,
            ms: Date.now() - started,
            checkedAt: new Date().toISOString(),
          };
        }
        let data = recordOf(await res.json());
        if (!data) {
          return {
            desk,
            ok: false,
            data: null,
            error: "miner returned no JSON object",
            ms: Date.now() - started,
            checkedAt: new Date().toISOString(),
          };
        }
        // The Freebuff dev sandbox's egress IP is blocked by ESPN (HTTP 403),
        // while the public deployment's same miner answers. In local dev only,
        // retry an unclaimed sample against the public deployment so the
        // preview shows the live worker output instead of a sandbox artefact.
        // Production and preview deployments never take this path.
        if (process.env.NODE_ENV === "development" && unclaimed(data)) {
          try {
            const publicRes = await fetch(`https://nightshift-telegraph.vercel.app${desk.path}`, {
              cache: "no-store",
              headers: { Accept: "application/json" },
              signal: AbortSignal.timeout(9_000),
            });
            const publicData = publicRes.ok ? recordOf(await publicRes.json()) : null;
            if (publicData && !unclaimed(publicData)) data = publicData;
          } catch {
            // keep the local miner's honest unavailable result
          }
        }
        return { desk, ok: true, data, error: null, ms: Date.now() - started, checkedAt: new Date().toISOString() };
      } catch (err) {
        return {
          desk,
          ok: false,
          data: null,
          error: err instanceof Error ? err.message : String(err),
          ms: Date.now() - started,
          checkedAt: new Date().toISOString(),
        };
      }
    }),
  );
}

export function shortIntent(intent: string): string {
  return intent.toLowerCase().replace(/_general\b/g, "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
}

export function usdFromMicros(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return `$${(value / 1_000_000).toFixed(2)}`;
}

export interface RankedMiner {
  miner: NetworkMiner;
  score: number | null;
  rank: number | null;
  epoch: number | null;
  scoredAt: string | null;
  served: number;
}

function latestScoreFor(miner: NetworkMiner, intent: string): MinerScore | null {
  const wanted = intent.toUpperCase();
  const rows = (miner.scores ?? []).filter(
    (s) => typeof s.intent_id === "string" && s.intent_id.toUpperCase() === wanted,
  );
  if (rows.length === 0) return null;
  return [...rows].sort((a, b) => {
    const epoch = (b.epoch_id ?? 0) - (a.epoch_id ?? 0);
    if (epoch !== 0) return epoch;
    const score = (b.score ?? -1) - (a.score ?? -1);
    if (score !== 0) return score;
    return Date.parse(b.scored_at ?? "") - Date.parse(a.scored_at ?? "") || 0;
  })[0];
}

/**
 * Miners serving one intent, ordered by their latest evaluator score. A miner
 * without a score for the intent is listed after scored miners by reported
 * volume, never ranked as if it had a score.
 */
export function rankMinersForIntent(miners: NetworkMiner[], intent: string): RankedMiner[] {
  const wanted = intent.toUpperCase();
  const ranked = miners
    .filter((m) => (m.supported_intents ?? []).some((i) => i.toUpperCase() === wanted))
    .map((miner): RankedMiner => {
      const score = latestScoreFor(miner, intent);
      return {
        miner,
        score: typeof score?.score === "number" ? score.score : null,
        rank: typeof score?.rank === "number" ? score.rank : null,
        epoch: typeof score?.epoch_id === "number" ? score.epoch_id : null,
        scoredAt: score?.scored_at ?? null,
        served: typeof miner.total_requests_served === "number" ? miner.total_requests_served : 0,
      };
    });
  return ranked.sort((a, b) => {
    const aScored = a.score !== null;
    const bScored = b.score !== null;
    if (aScored !== bScored) return aScored ? -1 : 1;
    if (aScored && bScored) {
      const score = (b.score as number) - (a.score as number);
      if (score !== 0) return score;
      const rank = (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER);
      if (rank !== 0) return rank;
    }
    return b.served - a.served || a.miner.name.localeCompare(b.miner.name);
  });
}

export function scoreGap(top: RankedMiner | null | undefined, second: RankedMiner | null | undefined): number | null {
  if (typeof top?.score !== "number" || typeof second?.score !== "number") return null;
  return top.score - second.score;
}

const ROUTING_RULES: Array<{ intent: string; pattern: RegExp }> = [
  { intent: "CVE_LOOKUP_CVSS", pattern: /\bcve[-\s]?\d{4}[-\s]?\d{4,7}\b|\bcvss\b|vulnerab|exploit|security flaw/i },
  { intent: "SANCTIONS_SCREENING_MATCH_GENERAL", pattern: /\bsanction|ofac\b|sdn list/i },
  { intent: "CORPORATE_REGISTRY_LOOKUP_GENERAL", pattern: /\bregistered\b|\bincorporat|company (?:number|record|registry)|companies house|\bsec\b.*\b(?:filings?|registrant)\b|\bedgar\b|legal name of/i },
  { intent: "TVL_LOOKUP_GENERAL", pattern: /\btvl\b|total value locked|\bdefi\b protocol/i },
  { intent: "LIQUIDITY_DEPTH_VERIFY_GENERAL", pattern: /\bliquidity\b.*\b(?:depth|pool|pools)\b|\bpool liquidity\b/i },
  { intent: "IP_GEOLOCATION_GENERAL", pattern: /\bip(?: address)?\b|geolocat|\bwhere is\b.*\b\d{1,3}(?:\.\d{1,3}){3}\b|where is 8\.8\.8\.8/i },
  { intent: "DNS_RECORD_LOOKUP_GENERAL", pattern: /\bdns\b|\bmx record|\bnameservers?\b|\ba record\b|\baaaa record\b|\btxt record\b/i },
  { intent: "SPORTS_SCORE_GENERAL", pattern: /\bscore\b|who won|\bbeat\b|\bvs\.?\b|\bgame\b|\bmatch\b|\bleague\b|\bliverpool\b|\barsenal\b|\bchelsea\b|\bchiefs\b|\blakers\b|\byankees\b|\bpremier league\b|\bnba\b|\bnfl\b|\bmlb\b|\bnhl\b/i },
  { intent: "ACADEMIC_SEARCH_GENERAL", pattern: /\bpapers?\b|\bscholarly\b|\bpeer[-\s]?reviewed\b|\bjournal\b|\bdoi\b|\bliterature\b|\bstudy\b|\bstudies\b|\bcitations?\b/i },
  { intent: "WEATHER_FORECAST_GENERAL", pattern: /\bforecast\b|\brain\b.*\b(?:today|tomorrow|week)\b/i },
  { intent: "WEATHER_CHECK_TEMPERATURE", pattern: /\bweather\b|\btemperature\b|\bhow (?:hot|cold)\b/i },
  { intent: "GAS_PRICE_GENERAL", pattern: /\bgas price\b|\bgwei\b|\bgas fee\b/i },
  { intent: "CURRENCY_EXCHANGE_CONVERT", pattern: /\bexchange rate\b|\bconvert\b.*\b(?:to|into)\b|\busd to\b|\beur to\b|\bgbp to\b/i },
  { intent: "STOCK_PRICE_US_EQUITY", pattern: /\bstock price\b|\bshare price\b|\bticker\b|\$[a-z]{1,5}\b|\btrading at\b/i },
  { intent: "CRYPTO_PRICE_USD", pattern: /\bcrypto\b|\bbitcoin\b|\bbtc\b|\bethereum\b|\bether\b|\beth\b|\bsolana\b|\bsol\b|\bxrp\b|\bdogecoin\b|\bdoge\b|\bcardano\b|\bada\b|\bprice of\b.*\b(?:coin|token)\b/i },
];

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "what", "who", "when", "where", "which", "how", "why", "is", "are",
  "was", "were", "does", "did", "can", "could", "you", "me", "my", "please", "tell", "about", "this",
  "that", "from", "into", "onto", "right", "now", "today", "current", "currently", "latest", "give",
  "show", "find", "get", "of", "to", "in", "on", "at", "by", "as", "it", "a", "an", "or", "be", "has",
]);

export interface QuestionMatch {
  intent: NetworkIntent;
  how: "job" | "catalog";
}

/**
 * Match a plain question to a canonical intent. A short job-keyword table
 * handles the common day-to-day phrasings; the catalog search is the fallback
 * for everything else and only wins when at least two meaningful words match
 * (or the only word matches) in a live canonical intent.
 */
export function matchQuestionIntent(question: string, intents: NetworkIntent[]): QuestionMatch | null {
  const text = question.trim();
  if (!text || intents.length === 0) return null;
  const active = intents.filter(
    (i) => i.canonical !== false && (i.lifecycle_state ?? "").toLowerCase() !== "registered" && i.miner_count > 0,
  );
  const byName = (name: string) =>
    active.find(
      (i) => (i.intent_name ?? "").toUpperCase() === name.toUpperCase() || i.intent_id.toUpperCase() === name.toUpperCase(),
    ) ?? null;

  for (const rule of ROUTING_RULES) {
    if (!rule.pattern.test(text)) continue;
    const intent = byName(rule.intent);
    if (intent) return { intent, how: "job" };
  }

  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w));
  if (words.length === 0) return null;
  const required = Math.min(2, words.length);
  let best: { intent: NetworkIntent; hits: number } | null = null;
  for (const intent of intents) {
    const hay = `${intent.intent_name ?? intent.intent_id} ${intent.description ?? ""}`
      .toLowerCase()
      .replace(/[_]+/g, " ");
    const hits = words.filter((w) => hay.includes(w)).length;
    if (hits < required) continue;
    if (
      !best ||
      hits > best.hits ||
      (hits === best.hits && intent.miner_count > best.intent.miner_count)
    ) {
      best = { intent, hits };
    }
  }
  return best ? { intent: best.intent, how: "catalog" } : null;
}

export interface RecentAnswer {
  hash: string;
  intent: string | null;
  miner: string | null;
  answer: string;
  kind: "daemon" | "direct";
  at: string;
}

function cleanAnswer(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, 280);
}

/**
 * The latest answers the node has on record with a delivered answer. Links to
 * each stored signal, so the proof is one click away rather than a claim on
 * the card.
 */
export async function loadRecentAnswers(): Promise<
  { status: "ok"; rows: RecentAnswer[] } | { status: "unavailable"; detail: string }
> {
  const res = await fetchSignals({ limit: 50 });
  if (res.status !== "ok") return { status: "unavailable", detail: res.detail };
  const seen = new Set<string>();
  const rows: RecentAnswer[] = [];
  for (const s of res.payload.results) {
    if (s.status !== "success" || !s.signal_hash) continue;
    const answer = cleanAnswer(s.execution?.result?.answer ?? s.execution?.result?.brief);
    if (answer.length < 20 || seen.has(s.signal_hash)) continue;
    seen.add(s.signal_hash);
    rows.push({
      hash: s.signal_hash,
      intent: s.routing?.intent ?? null,
      miner: s.routing?.miner_slug ?? s.routing?.subnet_name ?? null,
      answer,
      kind: s.type === "daemon" ? "daemon" : "direct",
      at: s.created_at,
    });
    if (rows.length >= 5) break;
  }
  return { status: "ok", rows };
}

export type ScoreBandKey = "perfect" | "high" | "mid" | "low" | "zero";

export interface ScoreBand {
  key: ScoreBandKey;
  label: string;
  range: string;
  count: number;
}

export interface ScoreTapeEntry {
  intent: string;
  label: string;
  minerName: string;
  minerSlug: string;
  score: number;
  rank: number | null;
  epoch: number | null;
}

export interface MinerScoreSummary {
  totalMiners: number;
  scoredMiners: number;
  unscoredMiners: number;
  scoreRows: number;
  scoredIntents: number;
  perfectRows: number;
  perfectMiners: number;
  latestEpoch: number | null;
  bands: ScoreBand[];
  tape: ScoreTapeEntry[];
  widest: { name: string; slug: string; scored: number; perfect: number } | null;
}

/**
 * Read every miner's score rows, not only the six sample desks. The summary
 * counts exactly what the catalog publishes: scored vs unscored miners, the
 * full band distribution, one top score per question type (the score tape),
 * and the miner with the widest scored coverage. Ties on score prefer the
 * better numeric rank, then the newer epoch, and never invent a winner beyond
 * what the node reported.
 */
export function summarizeMinerScores(miners: NetworkMiner[]): MinerScoreSummary {
  const bandCounts: Record<ScoreBandKey, number> = { perfect: 0, high: 0, mid: 0, low: 0, zero: 0 };
  const scoredSet = new Set<string>();
  const perfectSet = new Set<string>();
  const intentSet = new Set<string>();
  const bestByIntent = new Map<string, ScoreTapeEntry>();
  const perMiner = new Map<string, { name: string; slug: string; scored: number; perfect: number }>();
  let scoreRows = 0;
  let perfectRows = 0;
  let latestEpoch: number | null = null;

  for (const miner of miners) {
    const minerKey = miner.slug || miner.id || miner.name;
    let hadScore = false;
    for (const s of miner.scores ?? []) {
      if (typeof s.score !== "number" || !Number.isFinite(s.score)) continue;
      hadScore = true;
      scoredSet.add(minerKey);
      scoreRows++;
      const band: ScoreBandKey =
        s.score >= 0.9995 ? "perfect" : s.score >= 0.9 ? "high" : s.score >= 0.5 ? "mid" : s.score > 0 ? "low" : "zero";
      bandCounts[band]++;
      const perfect = band === "perfect";
      if (perfect) {
        perfectRows++;
        perfectSet.add(minerKey);
      }
      const stat = perMiner.get(minerKey) ?? { name: miner.name || miner.slug, slug: miner.slug, scored: 0, perfect: 0 };
      stat.scored++;
      if (perfect) stat.perfect++;
      perMiner.set(minerKey, stat);

      const epoch = typeof s.epoch_id === "number" ? s.epoch_id : null;
      if (epoch !== null && (latestEpoch === null || epoch > latestEpoch)) latestEpoch = epoch;
      const intent = typeof s.intent_id === "string" && s.intent_id ? s.intent_id : null;
      if (!intent) continue;
      intentSet.add(intent);
      const candidate: ScoreTapeEntry = {
        intent,
        label: shortIntent(intent),
        minerName: miner.name || miner.slug,
        minerSlug: miner.slug || miner.id,
        score: s.score,
        rank: typeof s.rank === "number" ? s.rank : null,
        epoch,
      };
      const current = bestByIntent.get(intent);
      if (!current) {
        bestByIntent.set(intent, candidate);
        continue;
      }
      const better =
        candidate.score > current.score ||
        (candidate.score === current.score &&
          ((candidate.rank !== null && current.rank === null) ||
            (candidate.rank !== null && current.rank !== null && candidate.rank < current.rank) ||
            ((candidate.rank ?? Number.MAX_SAFE_INTEGER) === (current.rank ?? Number.MAX_SAFE_INTEGER) &&
              (candidate.epoch ?? -1) > (current.epoch ?? -1))));
      if (better) bestByIntent.set(intent, candidate);
    }
    if (hadScore) scoredSet.add(minerKey);
  }

  const tape = Array.from(bestByIntent.values())
    .sort((a, b) => (b.epoch ?? -1) - (a.epoch ?? -1) || b.score - a.score || a.label.localeCompare(b.label) || a.minerName.localeCompare(b.minerName))
    .slice(0, 28);
  const widestRow = Array.from(perMiner.values()).sort(
    (a, b) => b.scored - a.scored || b.perfect - a.perfect || a.name.localeCompare(b.name),
  )[0];

  return {
    totalMiners: miners.length,
    scoredMiners: scoredSet.size,
    unscoredMiners: Math.max(0, miners.length - scoredSet.size),
    scoreRows,
    scoredIntents: intentSet.size,
    perfectRows,
    perfectMiners: perfectSet.size,
    latestEpoch,
    bands: [
      { key: "perfect", label: "1.000", range: "1.000", count: bandCounts.perfect },
      { key: "high", label: "0.900–0.999", range: "0.900 – 0.999", count: bandCounts.high },
      { key: "mid", label: "0.500–0.899", range: "0.500 – 0.899", count: bandCounts.mid },
      { key: "low", label: "0.001–0.499", range: "0.001 – 0.499", count: bandCounts.low },
      { key: "zero", label: "0.000", range: "0.000", count: bandCounts.zero },
    ],
    tape,
    widest: widestRow ? { name: widestRow.name, slug: widestRow.slug, scored: widestRow.scored, perfect: widestRow.perfect } : null,
  };
}

export interface ConcurrentAnswer {
  desk: AnswerDesk;
  primary: LiveAnswer;
  secondary: LiveAnswer;
}

function recordOf2(value: unknown): MinerAnswer | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as MinerAnswer) : null;
}

function unclaimed2(data: MinerAnswer): boolean {
  const verdict = typeof data.verdict === "string" ? data.verdict : null;
  return data.available === false || verdict === "upstream_error" || verdict === "lookup_failed";
}

export async function runLiveMiner(desk: AnswerDesk): Promise<LiveAnswer> {
  const started = Date.now();
  try {
    const req = new NextRequest(new URL(desk.path, "http://nightshift.local"));
    const res = await Promise.race([
      Promise.resolve(MINER_RUNNERS[desk.key](req)),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error("miner call timed out")), 9_000);
        timer.unref?.();
      }),
    ]);
    if (!res.ok) {
      return { desk, ok: false, data: null, error: `miner answered HTTP ${res.status}`, ms: Date.now() - started, checkedAt: new Date().toISOString() };
    }
    let data = recordOf2(await res.json());
    if (!data) {
      return { desk, ok: false, data: null, error: "miner returned no JSON object", ms: Date.now() - started, checkedAt: new Date().toISOString() };
    }
    if (process.env.NODE_ENV === "development" && unclaimed2(data)) {
      try {
        const publicRes = await fetch(`https://nightshift-telegraph.vercel.app${desk.path}`, { cache: "no-store", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(9_000) });
        const publicData = publicRes.ok ? recordOf2(await publicRes.json()) : null;
        if (publicData && !unclaimed2(publicData)) data = publicData;
      } catch {
        // keep
      }
    }
    return { desk, ok: true, data, error: null, ms: Date.now() - started, checkedAt: new Date().toISOString() };
  } catch (err) {
    return { desk, ok: false, data: null, error: err instanceof Error ? err.message : String(err), ms: Date.now() - started, checkedAt: new Date().toISOString() };
  }
}

export async function loadConcurrentAnswers(): Promise<ConcurrentAnswer[]> {
  return Promise.all(
    ANSWER_DESKS.map(async (desk): Promise<ConcurrentAnswer> => {
      const [primary, secondary] = await Promise.all([runLiveMiner(desk), runLiveMiner(desk)]);
      return { desk, primary, secondary };
    }),
  );
}
