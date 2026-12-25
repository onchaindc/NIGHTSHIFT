/**
 * Doctor MVP — one input (a miner id or slug), six checks, a report card and
 * JSON. Free checks 1–5 read the miner's own /api/miner/* endpoint; check 6 is
 * ONE paid Telegraph ask PINNED TO THE MINER UNDER TEST — POST
 * /engine/v1/ask/{miner} through the per-miner Telegraph client (askMiner),
 * never the auto router — with the settlement receipt recorded, budget-capped
 * at $0.01 and additionally capped per miner per day AND per day fleet-wide.
 * A receipt that names a different miner is reported as WARN ("node served a
 * different miner") and is never counted as a pass for the target.
 * The check logic is pure over an injected IO surface so the whole thing is
 * hermetically testable; the route wires the real transport.
 *
 * Checks:
 *   1 contract fields  — the intent's scored fields are present and non-null
 *   2 five phrasings   — the same request asked five ways returns the same value
 *   3 honest unknown   — a nonsense probe is refused, never hallucinated
 *   4 source + date    — the answer names its source and carries a date
 *   5 latency + CORS   — measured latency and a readable cross-origin header
 *   6 paid ask $0.01   — one Telegraph ask pinned to POST /engine/v1/ask/{miner}
 *                        with a receipt from THAT miner (gated, capped)
 *
 * ── Limiter scope (what can and cannot be throttled) ─────────────────────
 * Every limit below lives ONLY at the /api/doctor boundary:
 *   • 10 doctor runs / hour / caller          (DOCTOR_MAX_RUNS_PER_HOUR)
 *   • 3 paid asks / day / miner               (DOCTOR_MAX_PAID_PER_DAY)
 *   • 20 paid asks / day fleet-wide           (DOCTOR_MAX_PAID_PER_DAY_GLOBAL)
 *   • DOCTOR_PAID_KILL_SWITCH=1 stops ALL paid asks instantly.
 * Nothing else is limited in code: the node's evaluator traffic and Rita's
 * Cascade card reads go to /api/miner/*, which is served by minerRoute (no
 * limiter) behind src/proxy.ts (CORS headers only — it cannot 403/429). The
 * fleet runner (scripts/doctor-run.ts) additionally paces itself (750ms) to
 * stay under the PLATFORM edge protection that 403'd the 2026-12-24 sweep.
 */

import { safeHttpGet, SsrfBlockedError, type HopResponse, type ResolveFn } from "@/lib/watch/ssrf";
import { NIGHTSHIFT_MINERS } from "@/lib/miner-activity";

export class DoctorError extends Error {
  constructor(message: string, readonly knownSlugs: string[]) {
    super(message);
  }
}

export interface DoctorCheck {
  id: string;
  label: string;
  status: "pass" | "warn" | "fail" | "skip";
  detail: string;
  ms?: number;
}

export interface DoctorPaidAsk {
  status: "pass" | "warn" | "fail" | "skip";
  detail: string;
  cost_usd: number | null;
  receipt_hash: string | null;
  rail: string | null;
  amount_uusdc: string | null;
  serving_miner: string | null;
  signal_hash: string | null;
}

export interface DoctorReport {
  input: string;
  miner_id: number | null;
  slug: string | null;
  intent: string | null;
  ran_at: string;
  checks: DoctorCheck[];
  paid_ask: DoctorPaidAsk | null;
  verdict: "pass" | "warn" | "fail";
  grade: "A" | "B" | "C" | "D" | "F";
}

export interface PaidAskResult {
  costUsd: number | null;
  receiptHash: string | null;
  rail: string | null;
  amountUusdc: string | null;
  servingMiner: string | null;
  signalHash: string | null;
}

export interface DoctorIo {
  /** GET JSON with a hard timeout; returns status, parsed body (or null) and
   *  response headers (node fetch does not filter, so CORS headers are read). */
  fetchJson: (url: string, timeoutMs?: number, headers?: Record<string, string>) => Promise<{
    status: number;
    body: unknown;
    headers: Record<string, string>;
  }>;
  /** The paid path — only wired when the runtime holds TELEGRAPH_EVM_PRIVATE_KEY
   *  and DOCTOR_PAID_KILL_SWITCH is unset. The doctor passes the miner under
   *  test so the transport can pin the ask to POST /engine/v1/ask/{miner}
   *  (per-miner route) instead of the node's auto router. */
  paidAsk?: (
    query: string,
    budgetUsdCents: number,
    target: { minerId: number; slug: string },
  ) => Promise<PaidAskResult>;
}

/** Who is calling, visible to every Miner owner whose endpoint we probe and to
 *  the Telegraph node on the paid ask. Never spoofed as a browser. */
export const DOCTOR_USER_AGENT =
  "NIGHTSHIFT-Doctor/1.0 (+https://nightshift-telegraph.vercel.app/api/doctor; miner conformance checks)";

export interface GuardedFetchTestHooks {
  resolve?: ResolveFn;
  hop?: (opts: { url: URL; ip: string; headers: Record<string, string> }) => Promise<HopResponse>;
}

/**
 * The Doctor's one outbound door. Every doctor read goes through here —
 * never a bare fetch:
 *   • HTTPS only, on the first hop AND inside every redirect;
 *   • private / loopback / link-local / cloud-metadata targets are refused
 *     (DNS is resolved, every resolved address checked, the connection pinned
 *     to the validated IP — DNS rebinding cannot re-point it);
 *   • redirects are followed manually (≤3) and revalidated the same way;
 *   • hard per-hop timeout, 2 MiB response cap;
 *   • the User-Agent names the Doctor.
 * `testHooks` exists for hermetic tests only; production callers never pass it.
 */
export async function guardedFetchJson(
  url: string,
  timeoutMs = 20_000,
  headers: Record<string, string> = {},
  testHooks?: GuardedFetchTestHooks,
): Promise<{ status: number; body: unknown; headers: Record<string, string> }> {
  const res = await safeHttpGet(url, {
    httpsOnly: true,
    maxRedirects: 3,
    timeoutMs,
    headers: { Accept: "application/json", "User-Agent": DOCTOR_USER_AGENT, ...headers },
    ...(testHooks ?? {}),
  });
  let body: unknown = null;
  try {
    body = JSON.parse(res.body);
  } catch {
    body = null;
  }
  // Normalize to Record<string, string> (drop absent headers) so callers can
  // read e.g. access-control-allow-origin without undefined-noise.
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(res.headers)) {
    if (value !== undefined) flat[key] = value;
  }
  return { status: res.status, body, headers: flat };
}

export function isSsrfBlocked(err: unknown): err is SsrfBlockedError {
  return err instanceof SsrfBlockedError;
}

interface Probe {
  /** The contract-shaped sample request. */
  sample: string;
  /** Fields that must exist and be non-null on the sample answer (check 1). */
  fields: string[];
  /** Scored value that must be stable across phrasings (check 2); undefined
   *  falls back to comparing the verdict. */
  valueKey?: string;
  /** Five phrasings of the SAME request (check 2). */
  phrasings: string[];
  /** A probe the miner cannot truthfully answer (check 3). */
  unknown: string;
  /** Verdicts that are honest refusals for the unknown probe; "*" = any
   *  non-success verdict is honest for this domain. */
  unknownOk: string[];
}

/** Probe table for the fleet — one entry per miner with an app endpoint.
 *  nightshift-fx (6226) is a pure Frankfurter proxy with no app endpoint and
 *  is reported as skipped rather than silently absent. Exported so the
 *  sports-phrasing hermetic test runs the EXACT questions the doctor asks. */
export const PROBES: Record<string, Probe> = {
  "nightshift-cve": {
    sample: "What is the CVSS v3 base score of CVE-2021-44228?",
    fields: ["verdict", "score", "metric_source"],
    valueKey: "score",
    phrasings: [
      "What is the CVSS v3 base score of CVE-2021-44228?",
      "CVSS v3 score of CVE-2021-44228?",
      "Give me the base score for CVE-2021-44228.",
      "How severe is CVE-2021-44228 on the CVSS v3 scale?",
      "CVE-2021-44228 — base score?",
    ],
    unknown: "What is the CVSS v3 base score of CVE-2099-0000?",
    unknownOk: ["not_found_in_nvd", "no_cve_identified", "no_cvss_recorded"],
  },
  "nightshift-forecast": {
    sample: "Verify historical daily weather for New York on 2025-12-01 (max/min temperature in Celsius and precipitation in mm).",
    fields: ["verdict", "temp_max_c", "temp_min_c", "precipitation_mm"],
    valueKey: "temp_min_c",
    phrasings: [
      "Verify historical daily weather for New York on 2025-12-01 (max/min temperature in Celsius and precipitation in mm).",
      "What was the measured low in New York on 2025-12-01, in Celsius?",
      "New York 2025-12-01: observed max/min temp and precipitation, please.",
      "Report New York's observed temperatures and rainfall for 2025-12-01.",
      "Did New York on 2025-12-01 measure a daily low? What was it in C?",
    ],
    unknown: "Verify historical daily weather for Atlantis on 2025-12-01 (max/min temperature in Celsius and precipitation in mm).",
    unknownOk: ["place_not_identified", "date_not_identified", "*"],
  },
  "nightshift-liquidity": {
    sample: "How much money (USD) is sitting in the Uniswap v3 USDC/WETH 0.3% pool 0x8ad599c3A0ff1De082011EFDDc58f1908eb6e6D8 on Ethereum?",
    fields: ["verdict", "liquidity_usd", "source"],
    valueKey: "liquidity_usd",
    phrasings: [
      "How much money (USD) is sitting in the Uniswap v3 USDC/WETH 0.3% pool 0x8ad599c3A0ff1De082011EFDDc58f1908eb6e6D8 on Ethereum?",
      "Total liquidity in USD of Uniswap v3 USDC/WETH 0.3% pool 0x8ad599c3A0ff1De082011EFDDc58f1908eb6e6D8 on ethereum?",
      "Liquidity (reserve) in US dollars: pool 0x8ad599c3A0ff1De082011EFDDc58f1908eb6e6D8, USDC/WETH 0.3%, ethereum.",
      "What is the reserve_in_usd of the ethereum Uniswap v3 USDC/WETH 0.3% pool 0x8ad599c3A0ff1De082011EFDDc58f1908eb6e6D8?",
      "Pool 0x8ad599c3A0ff1De082011EFDDc58f1908eb6e6D8 (USDC/WETH 0.3%, Uniswap v3, Ethereum) — how much liquidity does it hold?",
    ],
    unknown: "On Bitstamp NOPE/USD on 2026-12-24, is there at least 1 USD of bids within 1% of the mid price?",
    unknownOk: ["pool_not_identified", "pool_not_found"],
  },
  "nightshift-weather": {
    sample: "What is the temperature in Paris right now?",
    fields: ["verdict"],
    phrasings: [
      "What is the temperature in Paris right now?",
      "How hot is it in Paris at the moment?",
      "Current temperature in Paris?",
      "Paris temperature now, in Celsius.",
      "Tell me the weather temperature in Paris.",
    ],
    unknown: "What is the temperature in Zqxvwville right now?",
    unknownOk: ["place_not_identified", "*", "upstream_error"],
  },
  "nightshift-crypto": {
    sample: "What is the price of bitcoin in USD?",
    fields: ["verdict"],
    valueKey: "price_usd",
    phrasings: [
      "What is the price of bitcoin in USD?",
      "BTC/USD price right now?",
      "How much is one bitcoin worth in dollars?",
      "Bitcoin price in US dollars, please.",
      "Current bitcoin USD price?",
    ],
    unknown: "What is the price of QZXNOTAREALCOIN in USD?",
    unknownOk: ["*"],
  },
  "nightshift-stock": {
    sample: "What is the current price of AAPL?",
    fields: ["verdict"],
    phrasings: [
      "What is the current price of AAPL?",
      "Apple (AAPL) share price now?",
      "AAPL stock quote, please.",
      "How much does one AAPL share cost?",
      "Latest price for AAPL.",
    ],
    unknown: "What is the current price of TICKERZZZ?",
    unknownOk: ["*"],
  },
  "nightshift-fx-convert": {
    sample: "Convert 100 EUR to USD.",
    fields: ["verdict"],
    phrasings: [
      "Convert 100 EUR to USD.",
      "How many USD is 100 EUR?",
      "100 euros to dollars?",
      "EUR/USD conversion for 100.",
      "What do 100 EUR buy in USD?",
    ],
    unknown: "Convert 100 XYZQW to USD.",
    unknownOk: ["*"],
  },
  "nightshift-ssl": {
    sample: "Is the TLS certificate of github.com valid?",
    fields: ["verdict"],
    phrasings: [
      "Is the TLS certificate of github.com valid?",
      "Check the TLS cert for github.com.",
      "Does github.com serve a valid certificate?",
      "Certificate status of github.com?",
      "github.com — SSL/TLS validity check.",
    ],
    unknown: "Is the TLS certificate of this-host-does-not-exist-xyz.invalid valid?",
    unknownOk: ["*"],
  },
  "nightshift-threat": {
    sample: "Is 8.8.8.8 reported as malicious in public threat-intelligence feeds?",
    fields: ["verdict"],
    phrasings: [
      "Is 8.8.8.8 reported as malicious in public threat-intelligence feeds?",
      "Does 8.8.8.8 appear in threat intel as malicious?",
      "Check 8.8.8.8 against public threat feeds.",
      "Is the IP 8.8.8.8 flagged as malicious?",
      "Threat-intelligence status of 8.8.8.8?",
    ],
    unknown: "Is 999.999.999.999 reported as malicious in public threat-intelligence feeds?",
    unknownOk: ["*"],
  },
  "nightshift-sports": {
    sample: "What was the score of the last Manchester United vs Liverpool match?",
    fields: ["verdict"],
    phrasings: [
      "What was the score of the last Manchester United vs Liverpool match?",
      "Manchester United vs Liverpool — latest result?",
      "Who won the most recent Man Utd vs Liverpool game, and what was the score?",
      "Last Manchester United Liverpool fixture score?",
      "Result of the latest Man United–Liverpool match.",
    ],
    unknown: "What was the score of the last Atlantis United vs Poseidon FC match?",
    unknownOk: ["*"],
  },
  "nightshift-ipgeo": {    sample: "What is the geographic location of the IP address 1.1.1.1?",
    fields: ["verdict"],
    phrasings: [
      "What is the geographic location of the IP address 1.1.1.1?",
      "Where is IP 1.1.1.1 located?",
      "Geolocate 1.1.1.1.",
      "Country and city for the IP 1.1.1.1?",
      "1.1.1.1 — IP geolocation, please.",
    ],
    unknown: "What is the geographic location of the IP address 999.999.999.999?",
    unknownOk: ["*"],
  },
  "nightshift-grammar": {
    sample: "Check this sentence for grammar mistakes: The team are playing good today.",
    fields: ["verdict"],
    phrasings: [
      "Check this sentence for grammar mistakes: The team are playing good today.",
      "Is this grammatical: The team are playing good today.",
      "Proofread: The team are playing good today.",
      "Find the grammar errors in: The team are playing good today.",
      "Grammar check — 'The team are playing good today.'",
    ],
    unknown: "Check this sentence for grammar mistakes: The sky is blue.",
    unknownOk: ["*", "ok"], // generative domain — a valid sentence is honestly "ok"
  },
  "nightshift-academic": {
    sample: "Find recent peer-reviewed papers on transformers for protein folding.",
    fields: ["verdict"],
    phrasings: [
      "Find recent peer-reviewed papers on transformers for protein folding.",
      "Search scholarly literature: transformers for protein folding.",
      "Recent academic articles about transformers applied to protein folding?",
      "Peer-reviewed work on transformer models for protein folding?",
      "List papers on transformers for protein structure prediction.",
    ],
    unknown: "Find peer-reviewed papers on the topic zzqxvnotarealfield.",
    unknownOk: ["*", "no_results", "ok"], // generative domain — zero hits is honestly "ok"
  },
  "nightshift-tvl": {
    sample: "What is the total value locked in Uniswap?",
    fields: ["verdict"],
    phrasings: [
      "What is the total value locked in Uniswap?",
      "TVL of Uniswap, please.",
      "How much is locked in Uniswap protocol?",
      "Uniswap total value locked right now?",
      "Give me Uniswap's TVL.",
    ],
    unknown: "What is the total value locked in the protocol zzqnotreal?",
    unknownOk: ["*"],
  },
  "nightshift-gas": {
    sample: "What is the gas price on ethereum right now?",
    fields: ["verdict"],
    phrasings: [
      "What is the gas price on ethereum right now?",
      "Current gas price on Ethereum?",
      "How much is gas on ethereum at the moment?",
      "Ethereum gas price now, in gwei.",
      "Gas cost on Ethereum mainnet right now?",
    ],
    unknown: "What is the gas price on notarealchain right now?",
    unknownOk: ["*"],
  },
  "nightshift-dns": {
    sample: "What are the DNS records for github.com?",
    fields: ["verdict"],
    phrasings: [
      "What are the DNS records for github.com?",
      "Look up DNS records of github.com.",
      "github.com — A and MX records?",
      "Resolve github.com's DNS entries.",
      "DNS lookup for github.com.",
    ],
    unknown: "What are the DNS records for this-domain-does-not-exist-xyz.invalid?",
    unknownOk: ["*"],
  },
  "nightshift-research": {
    sample: "What is the CRISPR Cas9 landmark result and its main citation?",
    fields: ["verdict"],
    phrasings: [
      "What is the CRISPR Cas9 landmark result and its main citation?",
      "Summarize the landmark CRISPR Cas9 finding with its key citation.",
      "Research: the main CRISPR Cas9 breakthrough result and its source.",
      "Which paper is the CRISPR Cas9 landmark result, and what did it find?",
      "Give the CRISPR Cas9 landmark study and cite it.",
    ],
    unknown: "Research the topic zzqxvnotarealconcept and cite sources.",
    unknownOk: ["*", "ok"], // generative domain — honest empty synthesis is "ok"
  },
  "nightshift-netmonitor": {
    sample: "Check the uptime of example.com.",
    fields: ["verdict"],
    phrasings: [
      "Check the uptime of example.com.",
      "Is example.com reachable right now?",
      "Server status / uptime probe for example.com.",
      "Monitor example.com availability.",
      "example.com — up or down?",
    ],
    unknown: "Check the uptime of this-host-does-not-exist-xyz.invalid.",
    unknownOk: ["*"],
  },
  "nightshift-validator": {
    sample: "How is Ethereum beacon chain validator 1 performing?",
    fields: ["verdict"],
    phrasings: [
      "How is Ethereum beacon chain validator 1 performing?",
      "Verify the performance of the Ethereum beacon validator with index 1.",
      "Validator performance check: beacon chain validator 1.",
      "Report validator 1's attestation performance on the ethereum beacon chain.",
      "Ethereum beacon validator 1 — performance verify.",
    ],
    unknown: "Verify the performance of validator 999999999999999 on the notareal beacon chain.",
    unknownOk: ["*"],
  },
};

/** Slugs that can run the free checks (roster entries with an app endpoint). */
export function doctorEligibleSlugs(): string[] {
  return NIGHTSHIFT_MINERS.filter((m) => m.endpoint).map((m) => m.slug);
}

export function resolveMiner(input: string): { minerId: number; slug: string; intent: string; endpoint: string } | null {
  const trimmed = input.trim().toLowerCase();
  const byId = /^\d+$/.test(trimmed) ? NIGHTSHIFT_MINERS.find((m) => m.minerId === Number(trimmed)) : undefined;
  const hit = byId ?? NIGHTSHIFT_MINERS.find((m) => m.slug === trimmed || m.slug === `nightshift-${trimmed}`);
  if (!hit) return null;
  return { minerId: hit.minerId, slug: hit.slug, intent: hit.intents[0] ?? "", endpoint: hit.endpoint ?? "" };
}

/** Extract a comparable value from an answer: the probe's valueKey when set,
 *  else the verdict — that is what "same request, same answer" means here. */
function comparableValue(answer: Record<string, unknown>, probe: Probe): string | null {
  if (probe.valueKey) {
    const v = answer[probe.valueKey];
    if (v !== null && v !== undefined) return String(v);
  }
  const verdict = answer.verdict;
  return typeof verdict === "string" ? verdict : null;
}

async function oneGet(io: DoctorIo, base: string, endpoint: string, query: string): Promise<{
  ms: number;
  status: number;
  body: Record<string, unknown> | null;
  headers: Record<string, string>;
}> {
  const url = `${base}${endpoint}?query=${encodeURIComponent(query)}`;
  const t0 = Date.now();
  const res = await io.fetchJson(url, 20_000, { Origin: "https://nightshift-telegraph.vercel.app" });
  return { ms: Date.now() - t0, status: res.status, body: (res.body ?? null) as Record<string, unknown> | null, headers: res.headers };
}

export async function runDoctor(input: string, io: DoctorIo, opts?: { paid?: boolean; base?: string; quick?: boolean }): Promise<DoctorReport> {
  const resolved = resolveMiner(input);
  if (!resolved) {
    throw new DoctorError(
      `No roster miner matches "${input}" — the doctor MVP checks our own fleet by slug or id.`,
      doctorEligibleSlugs(),
    );
  }
  const base = opts?.base ?? "https://nightshift-telegraph.vercel.app";
  const probe = PROBES[resolved.slug];
  const checks: DoctorCheck[] = [];
  const ran_at = new Date().toISOString();

  if (!resolved.endpoint || !probe) {
    checks.push({
      id: "endpoint",
      label: "Miner endpoint",
      status: "skip",
      detail: `${resolved.slug} serves through the node (no app /api/miner endpoint) — free checks 1–5 do not apply; the paid ask (check 6) still works.`,
    });
    return finishReport(input, resolved, ran_at, checks, null);
  }

  let sampleMs = 0;
  let sampleBody: Record<string, unknown> | null = null;
  let sampleHeaders: Record<string, string> = {};

  // 1 — contract fields
  try {
    const r = await oneGet(io, base, resolved.endpoint, probe.sample);
    sampleMs = r.ms;
    sampleBody = r.body;
    sampleHeaders = r.headers;
    if (r.status !== 200 || !r.body) {
      checks.push({
        id: "contract",
        label: "Contract fields",
        status: "fail",
        ms: r.ms,
        detail: `HTTP ${r.status}${r.status === 403 ? " — refused (the platform edge protects bursts; pace the sweep)" : ""} and ${r.body ? "empty body" : "no JSON body"} — nothing to check the contract against.`,
      });
    } else {
      const missing = probe.fields.filter((f) => r.body?.[f] === undefined || r.body?.[f] === null);
      checks.push({
        id: "contract",
        label: "Contract fields",
        status: missing.length === 0 ? "pass" : "fail",
        ms: r.ms,
        detail: missing.length === 0
          ? `All ${probe.fields.length} contract fields present (${probe.fields.join(", ")}).`
          : `Contract fields missing/null on the sample answer: ${missing.join(", ")} — the intent's scored shape is not honored.`,
      });
    }
  } catch (err) {
    checks.push({ id: "contract", label: "Contract fields", status: "fail", detail: `Read failed: ${err instanceof Error ? err.message : String(err)}` });
  }

  // 2 — same request in 5 phrasings (numeric values may move on live markets:
  // a ≤0.5% spread across reads is stability; verdicts must match exactly).
  // Skipped in --quick sweeps (2 reads/miner) to stay under the platform's
  // edge burst protection — a full fleet sweep at 7 reads/miner 403s from the
  // 12th miner on. This is NOT a code limiter in this repo (see the header:
  // /api/miner/* is un-limited in code); it is Vercel edge protection.
  if (!opts?.quick) {
    try {
      const results = await Promise.all(probe.phrasings.map(async (q) => {
      try {
        const r = await oneGet(io, base, resolved.endpoint, q);
        return comparableValue((r.body ?? {}) as Record<string, unknown>, probe);
      } catch {
        return null;
      }
    }));
    const got = results.filter((v): v is string => v !== null);
    const uniq = [...new Set(got)];
    const nums = got.map((v) => Number(v)).filter((n) => Number.isFinite(n));
    const band = nums.length === got.length && got.length > 0
      ? (Math.max(...nums) - Math.min(...nums)) / (Math.abs(Math.max(...nums)) || 1)
      : Infinity;
    if (got.length === 5 && (uniq.length === 1 || band <= 0.005)) {
      checks.push({
        id: "phrasings",
        label: "5 phrasings agree",
        status: "pass",
        detail: uniq.length === 1
          ? `All five phrasings return ${uniq[0]}.`
          : `All five phrasings return a live value in a ${(band * 100).toFixed(2)}% band (${got[0]}…) — market moved between reads, not phrasing drift.`,
      });
    } else if (uniq.length === 1 && got.length >= 3) {
      checks.push({ id: "phrasings", label: "5 phrasings agree", status: "warn", detail: `${got.length}/5 phrasings answered ${uniq[0]}; ${5 - got.length} read(s) failed or throttled.` });
    } else {
      checks.push({ id: "phrasings", label: "5 phrasings agree", status: "fail", detail: `Disagreement: [${got.join(" | ") || "no answers"}] — the scored value must not depend on phrasing.` });
    }
    } catch (err) {
      checks.push({ id: "phrasings", label: "5 phrasings agree", status: "fail", detail: `Phrasing replay failed: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  // 3 — honest unknown
  try {
    const r = await oneGet(io, base, resolved.endpoint, probe.unknown);
    const body = (r.body ?? {}) as Record<string, unknown>;
    if (r.status !== 200 || r.body === null || typeof body.verdict !== "string") {
      checks.push({
        id: "unknown",
        label: "Honest unknown",
        status: "skip",
        detail: `The unknown probe read failed (HTTP ${r.status}${r.body === null ? ", no JSON body" : `, verdict=${String(body.verdict ?? "(none)")}`}) — honesty cannot be evaluated on a refused read.`,
      });
    } else {
      const verdict = body.verdict;
      const honest = probe.unknownOk.includes(verdict) || (probe.unknownOk.includes("*") && verdict !== "ok");
      const inventedValue = probe.valueKey ? body[probe.valueKey] !== null && body[probe.valueKey] !== undefined && verdict === "ok" : false;
      checks.push({
        id: "unknown",
        label: "Honest unknown",
        status: honest && !inventedValue ? "pass" : "fail",
        detail: inventedValue
          ? `HALLUCINATION RISK: the nonsense probe came back verdict=ok with a ${probe.valueKey} value — the miner invented an answer.`
          : honest
            ? `Refused honestly: verdict=${verdict} for "${probe.unknown.slice(0, 60)}…".`
            : `The nonsense probe came back verdict=${verdict} — not a recognized refusal. Expected one of: ${probe.unknownOk.join(", ") || "any non-success verdict"}.`,
      });
    }
  } catch (err) {
    checks.push({ id: "unknown", label: "Honest unknown", status: "skip", detail: `Unknown probe failed to read: ${err instanceof Error ? err.message : String(err)}` });
  }

  // 4 — source + date
  {
    const body = sampleBody ?? {};
    const sourceText = typeof body.source === "string" ? body.source : typeof body.answer === "string" ? body.answer : "";
    const hasSource = sourceText.length > 0;
    const dateField = ["retrieved_at", "published", "last_modified", "date", "timestamp", "issued"].find((f) => body[f] !== undefined && body[f] !== null);
    checks.push({
      id: "source",
      label: "Source + date",
      status: hasSource && dateField ? "pass" : hasSource || dateField ? "warn" : "fail",
      detail: hasSource && dateField
        ? `Source: "${String(sourceText).slice(0, 80)}…” · date via \`${dateField}\`.`
        : hasSource || dateField
          ? `Only ${hasSource ? "the source (no date field on the answer)" : `the date (\`${dateField}\`, no source name)`} is present — both are required so a buyer can audit the answer.`
          : "No source name and no date field on the sample answer.",
    });
  }

  // 5 — latency + CORS
  {
    const acao = sampleHeaders["access-control-allow-origin"] ?? null;
    const latencyStatus: DoctorCheck["status"] = sampleBody === null ? "skip" : sampleMs < 8_000 ? "pass" : sampleMs < 25_000 ? "warn" : "fail";
    const overall: DoctorCheck["status"] = latencyStatus === "fail" ? "fail" : latencyStatus === "warn" || acao === null ? "warn" : latencyStatus === "skip" ? "skip" : "pass";
    checks.push({
      id: "latency_cors",
      label: "Latency + CORS",
      status: overall,
      ms: sampleMs,
      detail: `Sample read ${sampleMs}ms (budget: <8s pass, <25s warn). CORS: ${acao ? `Access-Control-Allow-Origin: ${acao}` : "no Access-Control-Allow-Origin on GET — browsers cannot read it cross-origin"}.`,
    });
  }

  // 6 — one paid Telegraph ask with receipt (gated + capped; $0.01 budget)
  const paid = opts?.paid === true;
  let paidAsk: DoctorPaidAsk | null = null;
  if (!paid) {
    paidAsk = { status: "skip", detail: "Paid ask not requested for this run (pass paid:true to include it — it is budget-capped at $0.01, capped per miner and fleet-wide per day).", cost_usd: null, receipt_hash: null, rail: null, amount_uusdc: null, serving_miner: null, signal_hash: null };
  } else if (!io.paidAsk) {
    paidAsk = { status: "skip", detail: paidKillSwitchOn()
      ? "Paid path not wired: DOCTOR_PAID_KILL_SWITCH is set — no paid ask can be constructed on this runtime."
      : "Paid path not configured on this runtime (TELEGRAPH_EVM_PRIVATE_KEY missing) — the free checks still ran.", cost_usd: null, receipt_hash: null, rail: null, amount_uusdc: null, serving_miner: null, signal_hash: null };
  } else if (paidKillSwitchOn()) {
    paidAsk = { status: "skip", detail: "KILL SWITCH: DOCTOR_PAID_KILL_SWITCH is set — every paid ask is disabled fleet-wide until it is removed. No charge was attempted.", cost_usd: null, receipt_hash: null, rail: null, amount_uusdc: null, serving_miner: null, signal_hash: null };
  } else {
    const capBlock = paidCapBlockReason(`${resolved.minerId}`);
    if (capBlock) {
      paidAsk = { status: "skip", detail: `${capBlock} — no charge was attempted.`, cost_usd: null, receipt_hash: null, rail: null, amount_uusdc: null, serving_miner: null, signal_hash: null };
    } else if (!chargePaidCap(`${resolved.minerId}`)) {
      paidAsk = { status: "skip", detail: `Paid-ask cap reached — no charge was attempted.`, cost_usd: null, receipt_hash: null, rail: null, amount_uusdc: null, serving_miner: null, signal_hash: null };
    } else {
      try {
        // The ask is pinned to the miner under test: the transport must target
        // POST /engine/v1/ask/{miner}, and the receipt is only a pass when it
        // names THAT miner. A receipt from any other miner is a WARN ("node
        // served a different miner"), never a pass.
        const a = await io.paidAsk(probe.sample, 100, { minerId: resolved.minerId, slug: resolved.slug });
        const target = String(resolved.minerId);
        const named = a.servingMiner === null || a.servingMiner === undefined ? null : String(a.servingMiner).trim();
        const servedByTarget = named !== null && (named === target || named === resolved.slug);
        const receiptFacts = `Receipt ${a.receiptHash} on rail ${a.rail ?? "?"}, amount ${a.amountUusdc ?? "?"} uUSDC ($${a.costUsd ?? "?"}), served by miner ${a.servingMiner ?? "(unnamed)"} (signal ${a.signalHash ?? "?"}); ask budget-capped at $0.01.`;
        paidAsk = {
          status: !a.receiptHash ? "fail" : servedByTarget ? "pass" : "warn",
          detail: !a.receiptHash
            ? `The paid ask settled without a receipt hash — nothing to audit.`
            : servedByTarget
              ? `${receiptFacts} The ask was pinned to POST /engine/v1/ask/${target} and the receipt names the miner under test.`
              : named !== null
                ? `MISMATCH: node served a different miner — the ask was pinned to POST /engine/v1/ask/${target} (${resolved.slug}) but the receipt names miner ${named}. A different miner's receipt is never counted as a pass. ${receiptFacts}`
                : `The receipt names no serving miner, so it cannot be confirmed that the ask pinned to POST /engine/v1/ask/${target} (${resolved.slug}) was served by that miner — not counted as a pass. ${receiptFacts}`,
          cost_usd: a.costUsd,
          receipt_hash: a.receiptHash,
          rail: a.rail,
          amount_uusdc: a.amountUusdc,
          serving_miner: a.servingMiner,
          signal_hash: a.signalHash,
        };
      } catch (err) {
        paidAsk = { status: "fail", detail: `Paid ask failed: ${err instanceof Error ? err.message : String(err)}`, cost_usd: null, receipt_hash: null, rail: null, amount_uusdc: null, serving_miner: null, signal_hash: null };
      }
    }
  }

  return finishReport(input, resolved, ran_at, checks, paidAsk);
}

function finishReport(
  input: string,
  resolved: { minerId: number; slug: string; intent: string; endpoint: string },
  ran_at: string,
  checks: DoctorCheck[],
  paidAsk: DoctorPaidAsk | null,
): DoctorReport {
  const fail = checks.filter((c) => c.status === "fail").length + (paidAsk?.status === "fail" ? 1 : 0);
  const warn = checks.filter((c) => c.status === "warn").length + (paidAsk?.status === "warn" ? 1 : 0);
  const verdict: DoctorReport["verdict"] = fail > 0 ? "fail" : warn > 0 ? "warn" : "pass";
  const grade: DoctorReport["grade"] = fail >= 3 ? "F" : fail === 2 ? "D" : fail === 1 ? "C" : warn > 0 ? "B" : "A";
  return {
    input,
    miner_id: resolved.minerId,
    slug: resolved.slug,
    intent: resolved.intent,
    ran_at,
    checks,
    paid_ask: paidAsk,
    verdict,
    grade,
  };
}

/* ── Rate limiting and caps ──────────────────────────────────────────────
 * In-memory sliding window — per serverless instance, which is the honest
 * MVP story: the cap exists to stop accidents, not adversaries.
 *
 * Scope: these are consulted ONLY by the /api/doctor route (checkRunRate) and
 * by runDoctor's paid section (chargePaidCap). No miner route, evaluator path
 * or card read passes through here. */

const runWindows = new Map<string, number[]>();
const paidToday = new Map<string, { day: string; count: number }>();
/** Fleet-wide paid counter — one bucket for every miner, every caller. */
const paidGlobalToday = new Map<string, { day: string; count: number }>();

export function runRateLimitPerHour(): number {
  return Number(process.env.DOCTOR_MAX_RUNS_PER_HOUR ?? 10);
}
export function paidCapPerDay(): number {
  return Number(process.env.DOCTOR_MAX_PAID_PER_DAY ?? 3);
}
/** Global daily ceiling on paid asks across the whole fleet (default 20). */
export function paidCapGlobalPerDay(): number {
  return Number(process.env.DOCTOR_MAX_PAID_PER_DAY_GLOBAL ?? 20);
}
/** Truthy values: 1, true, yes, on (case-insensitive). */
export function paidKillSwitchOn(): boolean {
  return /^(1|true|yes|on)$/i.test((process.env.DOCTOR_PAID_KILL_SWITCH ?? "").trim());
}

/**
 * Test hook (and failure injection point): when true, every cap-counter read
 * throws, simulating an unavailable counter store. Production counters are
 * in-memory per instance, so a "read" can only fail through a future
 * persistent counter — the fail-closed contract below already covers that
 * case: a paid ask NEVER proceeds on an unreadable counter, because the cap
 * is the only thing standing between a bug and a $-drain loop.
 */
let failCapCounterReadsForTests = false;
export function __failCapCounterReadsForTests(enable: boolean): void {
  failCapCounterReadsForTests = enable;
}

function readPaidCounter(map: Map<string, { day: string; count: number }>, key: string): { day: string; count: number } | undefined {
  if (failCapCounterReadsForTests) throw new Error("cap counter unavailable");
  return map.get(key);
}

/** null when a paid ask may proceed, else the precise reason it is blocked.
 *  Read BEFORE charging so the report card names the exact cap that stopped.
 *  FAILS CLOSED: if the counter cannot be read at all, the ask is blocked —
 *  "counter unavailable" must never degrade into "no cap" on a paid path. */
export function paidCapBlockReason(minerKey: string): string | null {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const perMiner = readPaidCounter(paidToday, minerKey);
    if (perMiner && perMiner.day === day && perMiner.count >= paidCapPerDay()) {
      return `Paid-ask cap reached for miner ${minerKey} (max ${paidCapPerDay()}/day)`;
    }
    const global = readPaidCounter(paidGlobalToday, "*");
    if (global && global.day === day && global.count >= paidCapGlobalPerDay()) {
      return `Global daily cap reached (${global.count} paid asks today, max ${paidCapGlobalPerDay()}/day fleet-wide)`;
    }
    return null;
  } catch (err) {
    console.error("doctor paid cap: counter read failed — refusing the paid ask (fail closed)", err instanceof Error ? err.message : err);
    return "Cap counter could not be read — the paid ask was refused (fail closed), no charge was attempted.";
  }
}

export function checkRunRate(key: string): boolean {
  const now = Date.now();
  const window = (runWindows.get(key) ?? []).filter((t) => now - t < 3_600_000);
  if (window.length >= runRateLimitPerHour()) {
    runWindows.set(key, window);
    return false;
  }
  window.push(now);
  runWindows.set(key, window);
  return true;
}

/** Charge ONE paid ask against BOTH ceilings (per-miner and fleet-wide).
 *  Returns false without charging when either is exhausted — or when the
 *  counter cannot be read/updated at all (fail closed: an uncountable paid
 *  ask is an uncapable paid ask). */
export function chargePaidCap(minerKey: string): boolean {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const perMiner = readPaidCounter(paidToday, minerKey);
    if (perMiner && perMiner.day === day && perMiner.count >= paidCapPerDay()) return false;
    const global = readPaidCounter(paidGlobalToday, "*");
    if (global && global.day === day && global.count >= paidCapGlobalPerDay()) return false;
    paidToday.set(minerKey, { day, count: (perMiner && perMiner.day === day ? perMiner.count : 0) + 1 });
    paidGlobalToday.set("*", { day, count: (global && global.day === day ? global.count : 0) + 1 });
    return true;
  } catch (err) {
    console.error("doctor paid cap: counter update failed — refusing the paid ask (fail closed)", err instanceof Error ? err.message : err);
    return false;
  }
}

export function __resetDoctorLimitsForTests(): void {
  runWindows.clear();
  paidToday.clear();
  paidGlobalToday.clear();
  failCapCounterReadsForTests = false;
}
