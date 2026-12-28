/**
 * Cascade discovery — the dynamic half of the product.
 *
 * The seed (incidents.ts) is the curated substrate: verified history with
 * citations. This module is what asks the founder's question for real: for
 * every incident's OPEN QUESTIONS, fire receipted asks at the fleet's keyless
 * miner specialists, record what comes back as dated findings, and append
 * them to an append-only ledger. The graph a reader sees stays seed + ledger:
 * discovery receipts never rewrite seeded evidence, never upgrade a claim's
 * kind, and never settle an open question by themselves — a report existing
 * is not the report being true. Interpretation stays human.
 *
 * Persistence: the ledger lands in Postgres (migration v3) when the
 * deployment has one, and degrades to a per-process memory store when not —
 * honestly labelled in every response (`persistence`), because a demo-grade
 * store beats a pretended durable one.
 */

import { createHash } from "crypto";
import { bestEffort, dbMigrate, dbSql, isDatabaseConfigured } from "@/lib/db/client";
import { INCIDENTS } from "@/lib/cascade/incidents";

/* ------------------------------------------------------------------ */
/* The ask plan: open questions → intents that can genuinely advance    */
/* them. An intent is in the plan only when a keyless read can move the  */
/* question; questions no keyless intent can touch (e.g. authenticating  */
/* a dark-web dump) stay open and say why — the plan never pretends.     */
/* ------------------------------------------------------------------ */

export interface DiscoveryAsk {
  id: string;
  incidentId: string;
  /** The seed open question (or monitored status) this ask advances. */
  question: string;
  intent: "newsmonitor" | "wikiwatch";
  params: { q?: string; page?: string; limit?: number };
  /** Why this ask can move the question — the same discipline as an edge's basis. */
  why: string;
}

export const DISCOVERY_PLAN: DiscoveryAsk[] = [
  {
    id: "wws-news",
    incidentId: "woolworths-2026",
    question: "Is the advertised 10.3M-record dataset authentic, and does it match the database Woolworths says was accessed? / Were NZ Everyday Rewards records in the accessed database?",
    intent: "newsmonitor",
    params: { q: "Woolworths cyber incident Everyday Rewards" },
    why: "New dated reporting is the only public signal that can authenticate, refute or extend these claims; no keyless intent can verify a dump itself, so the ask monitors reporting and receipts it — it does not settle the question.",
  },
  {
    id: "wws-wiki",
    incidentId: "woolworths-2026",
    question: "Chronology monitoring: new events recorded on the wave's community-maintained timeline.",
    intent: "wikiwatch",
    params: { page: "2026 Australian cyberattacks", limit: 10 },
    why: "The chronology page is community-updated and often records an event before press indexes surface it; each revision is a dated, linked receipt.",
  },
  {
    id: "yotpo-news",
    incidentId: "yotpo-2026",
    question: "Is Bonds actually affected by the Yotpo vendor breach, and on what evidence? Which data sets did the vendor hold per brand, and what was exfiltrated per brand?",
    intent: "newsmonitor",
    params: { q: "Yotpo data breach brands" },
    why: "Brand confirmations arrive through brand statements and press; the monitor receipts each new dated item so the affected-brand list grows from evidence, not from the seed's assumptions.",
  },
  {
    id: "yotpo-wiki",
    incidentId: "yotpo-2026",
    question: "Chronology monitoring: new events recorded on the wave's community-maintained timeline.",
    intent: "wikiwatch",
    params: { page: "2026 Australian cyberattacks", limit: 10 },
    why: "Same chronology rail as the Woolworths incident — the wave page covers the vendor breach too.",
  },
  {
    id: "mb-news",
    incidentId: "medibank-2022",
    question: "Has the Medibank class action or the OAIC civil penalty proceeding settled, resolved, or reached a claims process — the seed's 'no settlement as of 27 Dec 2026' is a monitored status, not a permanent fact.",
    intent: "newsmonitor",
    params: { q: "Medibank class action settlement" },
    why: "The seed states a negative with a date. The pass catches the day that stops being true: a settlement or claims-process announcement gets receipted the moment reporting exists.",
  },
  {
    id: "opt-news",
    incidentId: "optus-2022",
    question: "Outcome of the OAIC civil penalty proceedings commenced August 2025.",
    intent: "newsmonitor",
    params: { q: "Optus OAIC civil penalty" },
    why: "Proceedings are ongoing; court and regulator outcomes surface through dated press and releases the monitor receipts as they appear.",
  },
  {
    id: "dpw-news",
    incidentId: "dpworld-2023",
    question: "Quantify per-retailer delay from the Nov 2023 halt using port throughput data.",
    intent: "newsmonitor",
    params: { q: "DP World Australia cyber incident backlog" },
    why: "No keyless intent can compute port-throughput losses; the ask monitors for quantified reporting (retailer statements, throughput analyses) and receipts any that appears.",
  },
  // mydeal-2022 carries no open questions (contained; fully sourced) — the
  // plan has nothing honest to ask, so it asks nothing.
];

/* ------------------------------------------------------------------ */
/* Findings and receipts                                                */
/* ------------------------------------------------------------------ */

export interface DiscoveredFinding {
  /** Content address: sha256(url), so the ledger dedupes itself. */
  id: string;
  incidentId: string;
  askId: string;
  question: string;
  kind: "news" | "wiki-revision";
  headline: string;
  url: string;
  /** The outlet/page the item itself names. */
  source: string;
  /** ISO when the item is dated; null when the feed carries no date. */
  publishedAt: string | null;
  firstSeenAt: string;
  receipt: {
    intent: string;
    provider: string;
    endpoint: string;
    fetchedAt: string;
    askWhy: string;
  };
}

export interface DiscoveryPassAsk {
  id: string;
  intent: string;
  question: string;
  why: string;
  target: string;
  outcome: "receipted" | "no_new_items" | "upstream_error" | "failed";
  detail: string;
}

export interface DiscoveryPass {
  passId: string;
  ranAt: string;
  incidentIds: string[];
  asks: DiscoveryPassAsk[];
  newFindings: DiscoveredFinding[];
  knownFindings: DiscoveredFinding[];
  persistence: "db" | "memory-only";
  note: string;
}

const PROVIDER = "nightshift-newsmonitor / nightshift-wikiwatch (Telegraph specialist miners, keyless)";

function findingId(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 24);
}

/* ------------------------------------------------------------------ */
/* Ledger: Postgres when configured, per-process memory otherwise       */
/* ------------------------------------------------------------------ */

interface LedgerGlobal {
  __cascadeMemoryLedger?: DiscoveredFinding[];
}
const g = globalThis as typeof globalThis & LedgerGlobal;
function memoryLedger(): DiscoveredFinding[] {
  return (g.__cascadeMemoryLedger ??= []);
}

const MEM_CAP = 400;

/** Test hook: a hermetic test must not inherit a previous test's ledger. */
export function __resetDiscoveryLedgerForTests(): void {
  g.__cascadeMemoryLedger = undefined;
}

async function ensureTable(): Promise<boolean> {
  if (!isDatabaseConfigured()) return false;
  // Sentinel fallback: bestEffort returning null means the migration attempt
  // failed (an empty applied-list is a legitimate success), so the ledger
  // must not pretend the table exists.
  const applied = await bestEffort(dbMigrate(), null as Array<{ version: number; name: string }> | null, 4_000);
  return applied !== null;
}

async function loadLedger(incidentIds: string[]): Promise<{ findings: DiscoveredFinding[]; persistence: "db" | "memory-only" }> {
  const set = new Set(incidentIds);
  if (await ensureTable()) {
    // Same sentinel discipline: null = the read failed and the honest store
    // for this response is the process memory, labelled as such.
    const rows = await bestEffort(
      dbSql()`select data from ns_cascade_findings order by first_seen_at desc limit 200` as Promise<Array<{ data: DiscoveredFinding }>>,
      null as Array<{ data: DiscoveredFinding }> | null,
      6_000,
    );
    if (rows !== null) {
      return { findings: rows.map((r) => r.data).filter((f) => set.has(f.incidentId)), persistence: "db" };
    }
  }
  return { findings: memoryLedger().filter((f) => set.has(f.incidentId)), persistence: "memory-only" };
}

async function persistFindings(findings: DiscoveredFinding[]): Promise<"db" | "memory-only"> {
  if (findings.length === 0) {
    return (await ensureTable()) ? "db" : "memory-only";
  }
  if (await ensureTable()) {
    const written = await bestEffort(
      Promise.all(
        findings.map(
          (f) =>
            dbSql()`insert into ns_cascade_findings (id, incident_id, first_seen_at, data)
                   values (${f.id}, ${f.incidentId}, ${new Date(f.firstSeenAt).getTime()}, ${JSON.stringify(f)}::jsonb)
                   on conflict (id) do nothing`,
        ),
      ),
      null as Array<unknown> | null,
      6_000,
    );
    if (written !== null) return "db";
  }
  const mem = memoryLedger();
  const seen = new Set(mem.map((f) => f.id));
  for (const f of findings) {
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    mem.unshift(f);
  }
  if (mem.length > MEM_CAP) mem.length = MEM_CAP;
  return "memory-only";
}

/** Ledger read side (MCP + API surfaces that only want what was found). */
export async function listLedgerFindings(incidentId?: string): Promise<DiscoveredFinding[]> {
  const ids = incidentId ? [incidentId] : INCIDENTS.map((i) => i.id);
  const { findings } = await loadLedger(ids);
  return findings;
}

/* ------------------------------------------------------------------ */
/* The pass                                                             */
/* ------------------------------------------------------------------ */

interface NewsEnvelope {
  available?: boolean;
  verdict?: string;
  items?: Array<{ title?: string; url?: string; source?: string; publishedAt?: string | null }>;
  reason?: string;
}
interface WikiEnvelope {
  available?: boolean;
  verdict?: string;
  page?: string | null;
  canonicalPage?: string | null;
  pageUrl?: string | null;
  revisions?: Array<{ revid?: number; timestamp?: string; comment?: string; url?: string }>;
  reason?: string;
}

/** Runs one discovery pass: fires every planned ask for the selected
 *  incidents at the miner endpoints, receipts each outcome, appends new
 *  findings to the ledger, and returns the pass with honest persistence
 *  labelling. */
export async function runDiscoveryPass(
  origin: string,
  opts: { incidentId?: string; now?: Date } = {},
): Promise<DiscoveryPass> {
  const now = (opts.now ?? new Date()).toISOString();
  const asks = DISCOVERY_PLAN.filter((a) => !opts.incidentId || a.incidentId === opts.incidentId);
  const incidentIds = Array.from(new Set(asks.map((a) => a.incidentId)));

  const prior = await loadLedger(incidentIds);
  const priorIds = new Set(prior.findings.map((f) => f.id));

  const outcomes = await Promise.all(
    asks.map(async (ask): Promise<{ ask: DiscoveryPassAsk; findings: DiscoveredFinding[] }> => {
      const endpoint =
        ask.intent === "newsmonitor"
          ? `/api/miner/newsmonitor?q=${encodeURIComponent(ask.params.q ?? "")}`
          : `/api/miner/wikiwatch?page=${encodeURIComponent(ask.params.page ?? "")}&limit=${ask.params.limit ?? 10}`;
      const target = `${origin}${endpoint}`;
      try {
        const res = await fetch(target, { signal: AbortSignal.timeout(20_000) });
        const body = (await res.json()) as NewsEnvelope & WikiEnvelope;
        if (!res.ok || body.available === false) {
          return {
            ask: {
              id: ask.id, intent: ask.intent, question: ask.question, why: ask.why, target,
              outcome: "upstream_error",
              detail: String(body.reason ?? `HTTP ${res.status}`).slice(0, 300),
            },
            findings: [],
          };
        }
        const fetchedAt = new Date().toISOString();
        const findings: DiscoveredFinding[] = [];
        if (ask.intent === "newsmonitor" && Array.isArray(body.items)) {
          for (const item of body.items.slice(0, 15)) {
            if (!item.url || !item.title) continue;
            const id = findingId(item.url);
            if (priorIds.has(id)) continue;
            priorIds.add(id);
            findings.push({
              id,
              incidentId: ask.incidentId,
              askId: ask.id,
              question: ask.question,
              kind: "news",
              headline: item.title,
              url: item.url,
              source: item.source ?? "unattributed feed item",
              publishedAt: item.publishedAt ?? null,
              firstSeenAt: now,
              receipt: { intent: "NEWS_MONITORING_GENERAL", provider: PROVIDER, endpoint, fetchedAt, askWhy: ask.why },
            });
          }
        }
        if (ask.intent === "wikiwatch" && Array.isArray(body.revisions)) {
          const pageUrl = body.pageUrl ?? "";
          for (const rev of body.revisions.slice(0, 10)) {
            if (typeof rev.revid !== "number" || typeof rev.timestamp !== "string") continue;
            const url = rev.url ?? `${pageUrl}?oldid=${rev.revid}`;
            const id = findingId(`${body.canonicalPage ?? ask.params.page}#${rev.revid}`);
            if (priorIds.has(id)) continue;
            priorIds.add(id);
            findings.push({
              id,
              incidentId: ask.incidentId,
              askId: ask.id,
              question: ask.question,
              kind: "wiki-revision",
              headline: `Wikipedia revision: ${rev.comment?.trim() || "(no summary)"}`,
              url,
              source: `Wikipedia — ${body.canonicalPage ?? ask.params.page}`,
              publishedAt: rev.timestamp,
              firstSeenAt: now,
              receipt: { intent: "WIKI_REVISIONS_GENERAL", provider: PROVIDER, endpoint, fetchedAt, askWhy: ask.why },
            });
          }
        }
        const noNew = findings.length === 0;
        return {
          ask: {
            id: ask.id, intent: ask.intent, question: ask.question, why: ask.why, target,
            outcome: noNew ? "no_new_items" : "receipted",
            detail: noNew
              ? "Ask ran clean; nothing new since the last receipt (or everything already in the ledger)."
              : `${findings.length} new finding(s) appended to the ledger.`,
          },
          findings,
        };
      } catch (err) {
        return {
          ask: {
            id: ask.id, intent: ask.intent, question: ask.question, why: ask.why, target,
            outcome: "failed",
            detail: (err instanceof Error ? err.message : String(err)).slice(0, 300),
          },
          findings: [],
        };
      }
    }),
  );

  const newFindings = outcomes.flatMap((o) => o.findings);
  const persistence = await persistFindings(newFindings);
  const knownFindings = prior.findings;

  return {
    passId: findingId(`${now}:${incidentIds.join(",")}:${newFindings.length}`),
    ranAt: now,
    incidentIds,
    asks: outcomes.map((o) => o.ask),
    newFindings,
    knownFindings,
    persistence,
    note:
      "Discovery pass: receipted keyless reads of public reporting and chronology sources. A finding is a dated, linked report with its receipt — evidence that reporting exists, never a verified claim. Seeded evidence is never rewritten by a pass; questions stay open until a human closes them.",
  };
}
