import { NextRequest, NextResponse } from "next/server";
import { cached, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — GRID_POWER_PRICE_GENERAL.
 *
 * Wholesale day-ahead electricity prices for one European bidding zone,
 * answered from receipted keyless reads of the operators' own public APIs —
 * sources verified to carry CURRENT data on 2026-12-27:
 *   • Elering NPS (dashboard.elering.ee, the Estonian TSO's own Nord Pool
 *     publication): FI, EE, LV, LT — 15-minute rows, EUR/MWh.
 *   • aWATTar (api.awattar.de / api.awattar.at): DE, AT — hourly rows,
 *     EUR/MWh, today + tomorrow.
 *
 * (Energinet's Elspotprices dataset was probed first and DROPPED: its demo
 * copy carries no rows past late 2025, so a DK1 ask was being answered with
 * a year-old hour — stale data is worse than a declared coverage gap.)
 *
 * The answer carries the latest price, the previous price and the day
 * average, with the hour stamped. Coverage honesty: zones outside the six
 * served ones (including Australian AEMO/NEM) are answered coverage_gap with
 * the served list, never a proxy; a failed read is upstream_error with every
 * scored field null. Every answer carries verified, label, confidence,
 * reason and the source.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface Zone { code: string; label: string; source: "elering" | "awattar-de" | "awattar-at" }

const ZONES: Zone[] = [
  { code: "FI", label: "FI — Finland (Helsinki)", source: "elering" },
  { code: "EE", label: "EE — Estonia (Tallinn)", source: "elering" },
  { code: "LV", label: "LV — Latvia (Riga)", source: "elering" },
  { code: "LT", label: "LT — Lithuania (Vilnius)", source: "elering" },
  { code: "DE", label: "DE — Germany (aWATTar DE market)", source: "awattar-de" },
  { code: "AT", label: "AT — Austria (aWATTar AT market)", source: "awattar-at" },
];

const ALIASES: { code: string; words: string[] }[] = [
  { code: "FI", words: ["fi", "finland", "finnish", "helsinki"] },
  { code: "EE", words: ["estonia", "estonian", "tallinn"] },
  { code: "LV", words: ["latvia", "latvian", "riga"] },
  { code: "LT", words: ["lithuania", "lithuanian", "vilnius"] },
  { code: "DE", words: ["germany", "german", "deutschland", "berlin", "munich"] },
  { code: "AT", words: ["austria", "austrian", "vienna"] },
];

export interface GridAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "quoted" | "area_not_resolved" | "coverage_gap" | "upstream_error";
  area: string | null;
  area_label: string | null;
  price_eur_mwh: number | null;
  // GRID_POWER_PRICE_GENERAL's published contract: the request builder sends
  // node_or_zone + interval_start and the response carries
  // lmp_usd_per_mwh / node_or_zone / market / interval_start / currency.
  node_or_zone: string | null;
  market: string | null;
  interval_start: string | null;
  currency: string | null;
  lmp_usd_per_mwh: number | null;
  hour_utc: string | null;
  previous_price_eur_mwh: number | null;
  day_average_eur: number | null;
  currency_note: string;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<GridAnswer> & Pick<GridAnswer, "verdict" | "confidence" | "reason">): GridAnswer {
  const out: GridAnswer = {
    available: false,
    verified: false,
    label: "",
    area: null,
    area_label: null,
    price_eur_mwh: null,
    node_or_zone: null,
    market: null,
    interval_start: null,
    currency: null,
    lmp_usd_per_mwh: null,
    hour_utc: null,
    previous_price_eur_mwh: null,
    day_average_eur: null,
    currency_note: "EUR/MWh wholesale day-ahead spot",
    source: "Elering NPS (dashboard.elering.ee) + aWATTar (api.awattar.de/.at), all keyless",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
  out.label = out.verdict;
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

function resolveZone(areaParam: string, query: string): Zone | null {
  const stated = areaParam.trim().toUpperCase();
  const exact = ZONES.find((z) => z.code === stated);
  if (exact) return exact;
  const text = `${areaParam} ${query}`.toLowerCase();
  for (const a of ALIASES) {
    if (a.words.some((w) => text.includes(w))) return ZONES.find((z) => z.code === a.code) ?? null;
  }
  return null;
}

interface PricePoint { tsMs: number; price: number }

/** Elering NPS: one call returns every Baltic/Nordic zone it publishes. */
async function readElering(): Promise<Record<string, PricePoint[]>> {
  return cached("elering-nps", 10 * 60_000, async () => {
    const res = await fetch(
      `https://dashboard.elering.ee/api/nps/price?params=${encodeURIComponent('[{"name":"ee"},{"name":"fi"},{"name":"lv"},{"name":"lt"}]')}`,
      { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) },
    );
    if (!res.ok) throw new Error(`Elering HTTP ${res.status}`);
    const body = (await res.json()) as { data?: Record<string, { timestamp: number; price: number }[]> };
    const data = body.data ?? {};
    const out: Record<string, PricePoint[]> = {};
    for (const zone of ["ee", "fi", "lv", "lt"]) {
      const rows = (data[zone] ?? []).filter((r) => Number.isFinite(r.price) && Number.isFinite(r.timestamp));
      out[zone] = rows.map((r) => ({ tsMs: r.timestamp * 1000, price: r.price })).sort((a, b) => b.tsMs - a.tsMs);
    }
    return out;
  });
}

/** aWATTar: today + tomorrow, hourly. */
async function readAwattar(host: "api.awattar.de" | "api.awattar.at"): Promise<PricePoint[]> {
  return cached(`awattar-${host}`, 10 * 60_000, async () => {
    const res = await fetch(`https://${host}/v1/marketdata`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`aWATTar ${host} HTTP ${res.status}`);
    const body = (await res.json()) as { data?: { start_timestamp: number; marketprice: number }[] };
    return (body.data ?? [])
      .filter((r) => Number.isFinite(r.marketprice) && Number.isFinite(r.start_timestamp))
      .map((r) => ({ tsMs: r.start_timestamp, price: r.marketprice }))
      .sort((a, b) => b.tsMs - a.tsMs);
  });
}

/** USD per EUR, read from the ECB reference table via Frankfurter (keyless,
 *  cached 1 h) — the disclosed conversion behind lmp_usd_per_mwh. Null when
 *  the FX read fails: no converted price is guessed. */
async function usdPerEur(): Promise<number | null> {
  return cached("fx-ecb-usd-eur", 60 * 60_000, async () => {
    try {
      const res = await fetch("https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD", {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { rates?: { USD?: number } };
      const v = Number(body.rates?.USD);
      return Number.isFinite(v) && v > 0 ? v : null;
    } catch {
      return null;
    }
  });
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  // The intent's request builder sends node_or_zone (+ interval_start, the
  // settlement interval to quote; latest when absent).
  const areaParam = param(url, ["area", "zone", "region", "hub", "node_or_zone"]);
  const intervalStartParam = param(url, ["interval_start", "interval", "from"]);
  const text = `${areaParam} ${query}`.toLowerCase();

  if (/australia|\bnem\b|aemo|sydney|melbourne|\bnsw\b|victoria|\bqld\b|denmark|\bdk1\b|\bdk2\b|copenhagen|jutland|sweden|\bse3\b|\bse4\b|stockholm|norway|\bno2\b|oslo|netherlands|belgium|france/.test(text)) {
    return NextResponse.json(
      answer({
        verdict: "coverage_gap",
        area: null,
        confidence: 0.85,
        reason: `The named grid is not covered by this deployment's keyless sources — served zones: ${ZONES.map((z) => z.code).join(", ")} (Elering NPS + aWATTar, verified current 2026-12-27). Energinet's Elspotprices copy was probed and dropped for carrying no rows past late 2025.`,
        answer: `That grid is outside this miner's served zones (${ZONES.map((z) => z.code).join(", ")}). The keyless operator sources this deployment reads — Elering's own Nord Pool publication and aWATTar's German/Austrian market feed — cover only those zones, and Energinet's public dataset copy was verified stale (no rows past late 2025). Australian AEMO/NEM would need a different operator source; nothing is proxied or guessed.`,
      }),
      { headers: jsonHeaders(300, 1800) },
    );
  }

  const zone = resolveZone(areaParam, query);
  if (!zone) {
    return NextResponse.json(
      answer({
        verdict: "area_not_resolved",
        area: null,
        confidence: 0.05,
        reason: `No bidding zone resolved from the question — served zones: ${ZONES.map((z) => z.code).join(", ")} (Elering NPS + aWATTar coverage).`,
      }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  let points: PricePoint[];
  try {
    if (zone.source === "elering") {
      const byZone = await readElering();
      points = byZone[zone.code.toLowerCase()] ?? [];
    } else {
      points = await readAwattar(zone.source === "awattar-at" ? "api.awattar.at" : "api.awattar.de");
    }
  } catch (err) {
    return NextResponse.json(
      answer({ verdict: "upstream_error", area: zone.code, area_label: zone.label, confidence: 0.1, reason: `Read failed (${err instanceof Error ? err.message : String(err)}); no price is guessed.` }),
      { headers: jsonHeaders(30, 300) },
    );
  }

  const nowMs = Date.now();
  const priced = points.filter((p) => p.tsMs <= nowMs);
  if (priced.length === 0) {
    return NextResponse.json(
      answer({ verdict: "upstream_error", area: zone.code, area_label: zone.label, confidence: 0.4, reason: `${zone.source} returned no priced rows for ${zone.code} up to now; nothing is guessed.` }),
      { headers: jsonHeaders(120, 900) },
    );
  }

  // The settlement interval to quote: the builder's interval_start when it
  // names one, otherwise the latest priced hour.
  const wantedMs = intervalStartParam ? Date.parse(intervalStartParam) : NaN;
  const latest = Number.isFinite(wantedMs)
    ? [...priced].sort((a, b) => Math.abs(a.tsMs - wantedMs) - Math.abs(b.tsMs - wantedMs))[0]
    : priced[0];
  const prev = priced[1] ?? null;
  const dayKey = new Date(latest.tsMs).toISOString().slice(0, 10);
  const dayRows = priced.filter((p) => new Date(p.tsMs).toISOString().slice(0, 10) === dayKey);
  const dayAvg = dayRows.length ? dayRows.reduce((s, p) => s + p.price, 0) / dayRows.length : null;
  const hourUtc = new Date(latest.tsMs).toISOString();
  const usdPerEurValue = await usdPerEur();

  return NextResponse.json(
    answer({
      available: true,
      verified: true,
      verdict: "quoted",
      area: zone.code,
      area_label: zone.label,
      price_eur_mwh: Math.round(latest.price * 100) / 100,
      // The intent's published field list. The served feed quotes EUR/MWh;
      // lmp_usd_per_mwh is the same reading converted at the ECB reference
      // rate (source and rate disclosed below) — null when that FX read fails,
      // never a guess.
      node_or_zone: zone.code,
      market: "day-ahead",
      interval_start: hourUtc,
      currency: "EUR",
      lmp_usd_per_mwh: usdPerEurValue !== null ? Math.round(latest.price * usdPerEurValue * 100) / 100 : null,
      hour_utc: hourUtc,
      previous_price_eur_mwh: prev ? Math.round(prev.price * 100) / 100 : null,
      day_average_eur: dayAvg !== null ? Math.round(dayAvg * 100) / 100 : null,
      confidence: 0.93,
      reason: `${zone.source === "elering" ? "Elering's own Nord Pool publication" : zone.source === "awattar-at" ? "aWATTar's Austrian market feed" : "aWATTar's German market feed"} returned ${priced.length} priced row(s) for ${zone.code}, latest hour ${hourUtc} (source verified to carry current data, cached 10 min).${usdPerEurValue !== null ? ` lmp_usd_per_mwh converted at the ECB reference rate (1 EUR = ${usdPerEurValue} USD, Frankfurter).` : " The EUR→USD conversion read failed; lmp_usd_per_mwh stays null rather than guessed."}`,
      answer: `${zone.label}: latest wholesale price ${Math.round(latest.price * 100) / 100} EUR/MWh for hour ${hourUtc}${prev ? `, previous ${Math.round(prev.price * 100) / 100} EUR/MWh` : ""}${dayAvg !== null ? `, ${dayKey} day average ${Math.round(dayAvg * 100) / 100} EUR/MWh` : ""}. Source: ${zone.source === "elering" ? "Elering NPS (Estonian TSO Nord Pool publication)" : `aWATTar (${zone.code})`} — keyless, read live. Zones served: ${ZONES.map((z) => z.code).join(", ")}.`,
    }),
    { headers: jsonHeaders(600, 3600) },
  );
}

const route = minerRoute({ slug: "nightshift-gridpower", minerId: 0, intents: ["GRID_POWER_PRICE_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);