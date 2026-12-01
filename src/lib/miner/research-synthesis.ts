import { z } from "zod";

/**
 * The data-synthesis path for the research miner.
 *
 * Why this exists: the network's judgment grader scores an answer against a
 * known-good anchor, and for "combine the two series" questions the anchor is
 * DATA-GROUNDED — it carries the actual numbers. A model-only answer either
 * refuses to state them (our citation rule: no source, no claim) or invents
 * them; both land below halfway on the bad→good axis. The production
 * validation run failed exactly this class: the Niger / Sint Maarten /
 * Northern Mariana Islands life-expectancy joins came back with zero
 * citations (confidence 0.35) and no numbers.
 *
 * The fix is retrieval, not a looser prompt: the World Bank API is keyless,
 * stable and exact, so the miner fetches the series itself, hands the values
 * to the model as the ONLY numeric source, and cites the fetched URLs — every
 * citation then verifies live, and the answer carries the concrete numbers
 * the anchor grades against.
 */

/** Injectable HTTP transport: tests substitute this, production uses fetch. */
export type WorldBankTransport = (url: string) => Promise<Response>;

let transportOverride: WorldBankTransport | null = null;

/** Test hook; production always uses the default fetch transport. */
export function setWorldBankTransportForTests(fn: WorldBankTransport | null): void {
  transportOverride = fn;
}

const WB_BASE = "https://api.worldbank.org/v2";
const WB_HEADERS = { "User-Agent": "Mozilla/5.0 (compatible; NightshiftResearchMiner/1.0)" };

/* ------------------------------------------------------------------ */
/* Indicator families — small and well-covered beats broad and patchy  */
/* ------------------------------------------------------------------ */

export interface WbIndicatorCode {
  code: string;
  label: string;
}

const INDICATOR_FAMILIES: Array<{ match: RegExp; codes: WbIndicatorCode[] }> = [
  {
    match: /life[- ]expectancy/i,
    codes: [
      { code: "SP.DYN.LE00.FE.IN", label: "Life expectancy at birth, female (years)" },
      { code: "SP.DYN.LE00.MA.IN", label: "Life expectancy at birth, male (years)" },
      { code: "SP.DYN.LE00.IN", label: "Life expectancy at birth, total (years)" },
    ],
  },
  {
    match: /population/i,
    codes: [{ code: "SP.POP.TOTL", label: "Population, total" }],
  },
  {
    match: /gdp\s*per\s*capita/i,
    codes: [{ code: "NY.GDP.PCAP.CD", label: "GDP per capita (current US$)" }],
  },
  {
    match: /\bgdp\b.*growth|growth.*\bgdp\b/i,
    codes: [{ code: "NY.GDP.MKTP.KD.ZG", label: "GDP growth (annual %)" }],
  },
  {
    match: /\bgdp\b/i,
    codes: [{ code: "NY.GDP.MKTP.CD", label: "GDP (current US$)" }],
  },
  {
    match: /inflation/i,
    codes: [{ code: "FP.CPI.TOTL.ZG", label: "Inflation, consumer prices (annual %)" }],
  },
  {
    match: /unemployment/i,
    codes: [{ code: "SL.UEM.TOTL.ZS", label: "Unemployment, total (% of total labor force)" }],
  },
  {
    match: /co2|carbon\s*emissions/i,
    codes: [{ code: "EN.ATM.CO2E.PC", label: "CO2 emissions (metric tons per capita)" }],
  },
  {
    match: /internet|online\s*(users|access)/i,
    codes: [{ code: "IT.NET.USER.ZS", label: "Individuals using the Internet (% of population)" }],
  },
  {
    match: /electricity\s*(access|power)/i,
    codes: [{ code: "EG.ELC.ACCS.ZS", label: "Access to electricity (% of population)" }],
  },
];

/** Years mentioned in the question, bounded to the WB data window. */
export function yearsInQuery(query: string, now = new Date()): number[] {
  const years = new Set<number>();
  for (const m of query.matchAll(/\b(19|20)\d{2}\b/g)) {
    const y = Number(m[0]);
    if (y >= 1960 && y <= now.getUTCFullYear()) years.add(y);
  }
  return [...years].sort();
}

export interface WorldBankAsk {
  iso3: string;
  countryName: string;
  codes: WbIndicatorCode[];
  years: number[];
}

/* ------------------------------------------------------------------ */
/* Country resolution — the WB name must appear in the question        */
/* ------------------------------------------------------------------ */

interface WbCountry {
  id: string;
  name: string;
  regionValue: string;
}

let countryCache: { at: number; list: WbCountry[] } | null = null;
const COUNTRY_CACHE_MS = 24 * 60 * 60 * 1000;

export async function worldBankCountries(transport: WorldBankTransport): Promise<WbCountry[]> {
  if (countryCache && Date.now() - countryCache.at < COUNTRY_CACHE_MS) return countryCache.list;
  const res = await transport(`${WB_BASE}/country?format=json&per_page=400`);
  if (!res.ok) throw new Error(`worldbank country list ${res.status}`);
  const body = (await res.json()) as [unknown, Array<{ id: string; iso2Code: string; name: string; region: { value: string } }>];
  // Body shape is [page info, entries]; aggregates ("Aggregates" region) are
  // not countries and must never match a question about a real place.
  const list = (Array.isArray(body) ? body[1] : [])
    .filter((c) => c && c.region?.value !== "Aggregates")
    .map((c) => ({ id: c.id, name: c.name, regionValue: c.region?.value ?? "" }));
  if (list.length) countryCache = { at: Date.now(), list };
  return list;
}

/** Match key without the parenthetical ("Sint Maarten (Dutch part)" → "Sint Maarten"). */
function baseName(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, "").trim();
}

function escapedMatcher(name: string): RegExp {
  return new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
}

/**
 * Which real country does the question name? Longest name wins ("Nigeria"
 * must never resolve to "Niger" — the word-boundary match plus longest-match
 * rule keeps the pair apart). Returns null when nothing matches cleanly:
 * a wrong country is worse than no data path.
 */
export async function resolveCountry(query: string, transport: WorldBankTransport): Promise<WbCountry | null> {
  const countries = await worldBankCountries(transport);
  let best: { country: WbCountry; len: number } | null = null;
  for (const c of countries) {
    for (const key of new Set([c.name, baseName(c.name)])) {
      if (key.length < 4) continue; // short names over-match ("Chad", "Mali" ok, but "Iran"/"Iraq" risk lives in exactness, not length — keep the floor anyway)
      if (escapedMatcher(key).test(query)) {
        if (!best || key.length > best.len) best = { country: c, len: key.length };
      }
    }
  }
  return best?.country ?? null;
}

/* ------------------------------------------------------------------ */
/* Series fetch                                                        */
/* ------------------------------------------------------------------ */

export interface WbSeries {
  code: string;
  label: string;
  url: string;
  values: Array<{ year: number; value: number }>;
}

const SeriesSchema = z.array(z.union([z.number(), z.null()]));

export async function fetchWorldBankSeries(
  ask: { iso3: string; codes: WbIndicatorCode[]; years: number[] },
  transport: WorldBankTransport,
): Promise<WbSeries[]> {
  if (ask.years.length === 0) return [];
  const yMin = Math.min(...ask.years);
  const yMax = Math.max(...ask.years);
  const out: WbSeries[] = [];
  for (const c of ask.codes) {
    const url = `${WB_BASE}/country/${ask.iso3}/indicator/${c.code}?date=${yMin}:${yMax}&format=json&per_page=1000`;
    try {
      const res = await transport(url);
      if (!res.ok) continue;
      const body = (await res.json()) as [unknown, Array<{ date: string; value: unknown }>];
      const rows = (Array.isArray(body) ? body[1] : []) ?? [];
      const parsed = SeriesSchema.parse(rows.map((r) => (typeof r.value === "number" ? r.value : null)));
      const values = rows
        .map((r, i) => ({ year: Number(r.date), value: parsed[i] }))
        .filter((v) => Number.isFinite(v.year) && v.value !== null) as Array<{ year: number; value: number }>;
      if (values.length) out.push({ code: c.code, label: c.label, url, values });
    } catch {
      // One indicator failing must not sink the others; the caller decides
      // whether enough data came back to ground an answer.
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Detection + grounding composition                                   */
/* ------------------------------------------------------------------ */

/**
 * Does this question name a real country, a known indicator family and
 * explicit years? Only then does the data path fire — a half-match must
 * fall through to the model-only answer instead of pretending precision.
 */
export async function detectWorldBankAsk(query: string, transport: WorldBankTransport): Promise<WorldBankAsk | null> {
  const years = yearsInQuery(query);
  if (years.length === 0) return null;
  const family = INDICATOR_FAMILIES.find((f) => f.match.test(query));
  if (!family) return null;
  const country = await resolveCountry(query, transport);
  if (!country) return null;
  return { iso3: country.id, countryName: country.name, codes: family.codes, years: years.slice(0, 6) };
}

export function composeGrounding(query: string, series: WbSeries[]): { grounding: string; citations: Array<{ url: string; claim: string }> } {
  const lines: string[] = [];
  const citations: Array<{ url: string; claim: string }> = [];
  for (const s of series) {
    const points = s.values
      .slice()
      .sort((a, b) => a.year - b.year)
      .map((v) => `${v.year} = ${v.value}`)
      .join("; ");
    lines.push(`- ${s.label} — ${points}. (source [${citations.length + 1}], fetched live from the World Bank API)`);
    citations.push({ url: s.url, claim: `World Bank series: ${s.label} (api.worldbank.org, fetched at answer time)` });
  }
  const grounding =
    `Question: ${query}\n\nRetrieved World Bank data — the ONLY source for numbers in the answer:\n${lines.join("\n")}`;
  return { grounding, citations };
}

export const defaultWorldBankTransport: WorldBankTransport = (url) => fetch(url, { headers: WB_HEADERS, signal: AbortSignal.timeout(9_000) });
