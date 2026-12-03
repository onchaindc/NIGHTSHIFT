/**
 * Service Assurance telemetry — the Monitor step of the founder-directed
 * workflow (monitor → detect → investigate → quantify → verify → report),
 * anchored on brief #44 (Service Assurance) with #42 as the intelligence layer.
 *
 * Two data sources, honestly separated:
 *
 *   LIVE — public provider status feeds (statuspage.io `summary.json`) for the
 *   registered payment-infrastructure providers. Verified live 2026-12-03 from
 *   this environment: Cloudflare, Coinbase and Plaid answer with clean JSON;
 *   the other registries use the standard statuspage endpoints and are
 *   expected to answer from datacenter deployments — when a feed is
 *   bot-blocked or unreachable the collector reports `reached: false` with the
 *   reason, NEVER a fabricated state.
 *
 *   SIMULATED — deterministic, seeded telemetry series (latency, error rate,
 *   outage windows) used to demonstrate the detector and the quantifier. Every
 *   function that returns simulated data carries an explicit label, and every
 *   surface that renders it must show that label. Nothing here pretends an
 *   authorised SLA feed is connected: those integrate later through the same
 *   `TelemetrySample` shape without code changes to the analysis layer.
 *
 * SLA terms in the registry are ILLUSTRATIVE example schedules (documented on
 * each record); real claims follow the executed contract with the provider.
 */

export type ProviderKind =
  | "payments_network"
  | "exchange_custody"
  | "cloud_edge"
  | "chain_infra";

export interface SlaSchedule {
  /** Contractual monthly availability target, in percent. */
  uptimeTargetPct: number;
  /** The monthly commitment the credit ladder applies to (example figure). */
  monthlyFeeUsd: number;
  /** Illustrative credit ladder keyed by monthly unavailability minutes. */
  tiers: Array<{ maxUnavailableMinutesPerMonth: number; creditPct: number }>;
  note: string;
}

export interface ProviderRecord {
  id: string;
  name: string;
  kind: ProviderKind;
  statusFeed: string | null;
  statusFeedKind: "statuspage_summary" | "none";
  sla: SlaSchedule;
}

const EXAMPLE_SLA_NOTE =
  "Illustrative example terms for demonstration only — a real claim follows the executed contract with the provider.";

/** The demonstration credit ladder (AWS/GCP-style): 0% inside allowance, then 10/25/50%. */
export const DEMO_CREDIT_TIERS: SlaSchedule["tiers"] = [
  { maxUnavailableMinutesPerMonth: 43.2, creditPct: 0 },
  { maxUnavailableMinutesPerMonth: 120, creditPct: 10 },
  { maxUnavailableMinutesPerMonth: 300, creditPct: 25 },
  { maxUnavailableMinutesPerMonth: Number.POSITIVE_INFINITY, creditPct: 50 },
];

function demoSla(targetPct: number, monthlyFeeUsd: number): SlaSchedule {
  return { uptimeTargetPct: targetPct, monthlyFeeUsd, tiers: DEMO_CREDIT_TIERS, note: EXAMPLE_SLA_NOTE };
}

/**
 * The monitored provider registry. Status feeds are public statuspage.io
 * endpoints; three were verified live from this environment on 2026-12-03 and
 * the rest are expected to answer from datacenter deployments (bot-blocked
 * environments report them honestly as unreachable).
 */
export const PROVIDER_REGISTRY: ProviderRecord[] = [
  { id: "coinbase", name: "Coinbase", kind: "exchange_custody", statusFeed: "https://status.coinbase.com/api/v2/summary.json", statusFeedKind: "statuspage_summary", sla: demoSla(99.9, 2500) },
  { id: "plaid", name: "Plaid", kind: "payments_network", statusFeed: "https://status.plaid.com/api/v2/summary.json", statusFeedKind: "statuspage_summary", sla: demoSla(99.95, 4000) },
  { id: "circle", name: "Circle (USDC)", kind: "payments_network", statusFeed: "https://status.circle.com/api/v2/summary.json", statusFeedKind: "statuspage_summary", sla: demoSla(99.9, 3000) },
  { id: "twilio", name: "Twilio", kind: "payments_network", statusFeed: "https://status.twilio.com/api/v2/summary.json", statusFeedKind: "statuspage_summary", sla: demoSla(99.9, 1200) },
  { id: "cloudflare", name: "Cloudflare", kind: "cloud_edge", statusFeed: "https://www.cloudflarestatus.com/api/v2/summary.json", statusFeedKind: "statuspage_summary", sla: demoSla(99.99, 2000) },
  { id: "infura", name: "Infura (Consensys)", kind: "chain_infra", statusFeed: "https://status.infura.io/api/v2/summary.json", statusFeedKind: "statuspage_summary", sla: demoSla(99.9, 900) },
];

export function providerById(id: string): ProviderRecord | null {
  return PROVIDER_REGISTRY.find((p) => p.id === id) ?? null;
}

/**
 * Look up the credit tier a number of unavailability minutes lands in, walking
 * the ladder in order. The label states the tier AND the bound it was read
 * against, so a report reader can re-derive the choice.
 */
export function creditTierFromLadder(
  unavailableMinutes: number,
  tiers: SlaSchedule["tiers"],
): { creditPct: number; label: string } {
  for (const tier of tiers) {
    if (unavailableMinutes <= tier.maxUnavailableMinutesPerMonth) {
      const bound = tier.maxUnavailableMinutesPerMonth === Number.POSITIVE_INFINITY ? "top of ladder" : `≤ ${tier.maxUnavailableMinutesPerMonth} min monthly unavailability`;
      return { creditPct: tier.creditPct, label: `${tier.creditPct}% tier (${bound})` };
    }
  }
  const last = tiers[tiers.length - 1]!;
  return { creditPct: last.creditPct, label: `${last.creditPct}% tier (top of ladder)` };
}

/* ------------------------------------------------------------------ */
/* LIVE status collection                                              */
/* ------------------------------------------------------------------ */

export interface ProviderLiveStatus {
  providerId: string;
  name: string;
  kind: ProviderKind;
  reached: boolean;
  feedKind: "statuspage_summary" | "none";
  pageName: string | null;
  indicator: "none" | "minor" | "major" | "critical" | "maintenance" | null;
  updatedAt: string | null;
  components: Array<{ name: string; status: string }>;
  openIncidents: Array<{ title: string; status: string; impact: string; createdAt: string | null; updatedAt: string | null; shortlink: string | null }>;
  /** Round-trip latency of THIS status-feed fetch (our probe, not their network). */
  probeLatencyMs: number | null;
  source: string | null;
  fetchedAt: string;
  error: string | null;
  sla: SlaSchedule;
}

const FEED_INDICATORS = new Set(["none", "minor", "major", "critical", "maintenance"]);

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/**
 * Collect one provider's LIVE status. A failed or malformed feed answers
 * `reached: false` with the reason — never a guessed indicator, never a
 * fabricated component list.
 */
export async function collectProviderStatus(
  provider: ProviderRecord,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 8_000,
): Promise<ProviderLiveStatus> {
  const base: ProviderLiveStatus = {
    providerId: provider.id,
    name: provider.name,
    kind: provider.kind,
    reached: false,
    feedKind: provider.statusFeedKind,
    pageName: null,
    indicator: null,
    updatedAt: null,
    components: [],
    openIncidents: [],
    probeLatencyMs: null,
    source: provider.statusFeed,
    fetchedAt: new Date().toISOString(),
    error: null,
    sla: provider.sla,
  };
  if (!provider.statusFeed) return base;

  const started = Date.now();
  let res: Response;
  try {
    res = await fetchImpl(provider.statusFeed, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ...base, error: `status feed unreachable: ${msg.slice(0, 160)}` };
  }
  const probeLatencyMs = Date.now() - started;
  if (!res.ok) {
    return { ...base, probeLatencyMs, error: `status feed answered HTTP ${res.status}` };
  }
  let raw: Record<string, unknown>;
  try {
    raw = (await res.json()) as Record<string, unknown>;
  } catch {
    return { ...base, probeLatencyMs, error: "status feed response was not JSON" };
  }

  const page = (raw.page ?? {}) as Record<string, unknown>;
  const status = (raw.status ?? {}) as Record<string, unknown>;
  const rawIndicator = str(status.indicator);
  const rawComponents = Array.isArray(raw.components) ? raw.components : [];
  const rawIncidents = Array.isArray(raw.incidents) ? raw.incidents : [];

  return {
    ...base,
    reached: true,
    pageName: str(page.name),
    indicator: rawIndicator && FEED_INDICATORS.has(rawIndicator) ? (rawIndicator as ProviderLiveStatus["indicator"]) : null,
    updatedAt: str(page.updated_at),
    components: rawComponents
      .filter((c): c is Record<string, unknown> => typeof c === "object" && c !== null)
      .slice(0, 24)
      .map((c) => ({ name: str(c.name) ?? "component", status: str(c.status) ?? "unknown" })),
    openIncidents: rawIncidents
      .filter((i): i is Record<string, unknown> => typeof i === "object" && i !== null)
      .slice(0, 10)
      .map((i) => ({
        title: str(i.name) ?? str(i.title) ?? "incident",
        status: str(i.status) ?? "unknown",
        impact: str(i.impact) ?? "unknown",
        createdAt: str(i.created_at),
        updatedAt: str(i.updated_at),
        shortlink: str(i.shortlink),
      })),
    probeLatencyMs,
    error: null,
  };
}

/** Collect the whole registry in parallel; every provider answers honestly. */
export async function collectFleet(
  providers: ProviderRecord[] = PROVIDER_REGISTRY,
  fetchImpl: typeof fetch = fetch,
): Promise<{ collectedAt: string; providers: ProviderLiveStatus[] }> {
  const statuses = await Promise.all(providers.map((p) => collectProviderStatus(p, fetchImpl)));
  return { collectedAt: new Date().toISOString(), providers: statuses };
}

/* ------------------------------------------------------------------ */
/* SIMULATED telemetry (deterministic, labeled)                        */
/* ------------------------------------------------------------------ */

export interface TelemetrySample {
  /** Minutes since the window start. */
  tMinutes: number;
  latencyMs: number;
  ok: boolean;
  errorRatePct: number;
}

export interface SimulatedSeries {
  providerId: string;
  label: string;
  windowMinutes: number;
  stepMinutes: number;
  samples: TelemetrySample[];
}

export const SIMULATED_SERIES_LABEL =
  "SIMULATED TELEMETRY — deterministic demonstration series. No authorised provider feed is connected; authorised data replaces this through the same TelemetrySample shape without analysis changes.";

function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic 48-hour demonstration series for one provider: a stable
 * baseline, a degradation arc in the final stretch (latency drift + climbing
 * error rate) and one short outage window — so the detector has something
 * true to find and the quantifier has a real incident to price. Same inputs,
 * same series, every time.
 */
export function simulatedTelemetrySeries(
  providerId: string,
  opts: { windowMinutes?: number; stepMinutes?: number } = {},
): SimulatedSeries {
  const windowMinutes = opts.windowMinutes ?? 2_880; // 48h
  const stepMinutes = opts.stepMinutes ?? 5;
  const rng = mulberry32(hashSeed(`reliability:${providerId}`));
  const baseLatency = 90 + Math.floor(rng() * 170); // 90–260 ms baseline
  const degradationStart = windowMinutes * 0.55;
  const outageStart = windowMinutes * (0.86 + rng() * 0.06);
  const outageMinutes = 12 + Math.floor(rng() * 14); // 12–25 min

  const samples: TelemetrySample[] = [];
  for (let t = 0; t < windowMinutes; t += stepMinutes) {
    const wobble = (rng() - 0.5) * baseLatency * 0.16;
    const inOutage = t >= outageStart && t < outageStart + outageMinutes;
    let latency = baseLatency + wobble;
    let errorRatePct = Math.max(0, rng() * 0.5 - 0.1);
    if (t >= degradationStart) {
      const progress = (t - degradationStart) / (windowMinutes - degradationStart);
      latency += baseLatency * progress * (0.9 + rng() * 0.25);
      errorRatePct += progress * progress * (2.5 + rng() * 3.5);
    }
    if (inOutage) {
      latency = 0;
      errorRatePct = 100;
    }
    samples.push({ tMinutes: t, latencyMs: Math.round(latency * 100) / 100, ok: !inOutage, errorRatePct: Math.round(errorRatePct * 100) / 100 });
  }
  return { providerId, label: SIMULATED_SERIES_LABEL, windowMinutes, stepMinutes, samples };
}
