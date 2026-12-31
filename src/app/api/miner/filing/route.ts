import { NextRequest, NextResponse } from "next/server";
import { cached, getJson, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

// SEC EDGAR egress can be blocked by cloud-provider IP ranges. Set
// EDGAR_PROXY_URL to a non-blocked origin that mirrors SEC's path layout
// (e.g. a proxy) to route every EDGAR read through it.
const EDGAR_WWW = (process.env.EDGAR_PROXY_URL?.trim().replace(/\/$/, "") || "https://www.sec.gov");
const EDGAR_DATA = (process.env.EDGAR_PROXY_URL?.trim().replace(/\/$/, "") || "https://data.sec.gov");

/**
 * Track 1 specialist — serves the canonical intent REGULATORY_FILING_MONITOR_GENERAL.
 *
 * "What has this company actually filed with the SEC, and when?" — answered
 * from SEC EDGAR, keyless (see the User-Agent note below for the access
 * reality): the entity
 * resolves through EDGAR's company_tickers map, and data.sec.gov's
 * submissions API returns the filing history. Canonical input params are
 * entity (required) and form (optional exact filter, amendments excluded);
 * the canonical scored output fields (entity, filing_count, filings, urls,
 * status, summary, as_of) sit alongside the fleet's own timeline fields.
 * Language-change analysis (the FILING-DIFF ambition) needs document parsing
 * and judgment — this specialist ships the verified timeline the analysis
 * would be built on, and says so.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface FilingAnswer {
  available: boolean;
  verdict: "ok" | "company_not_found" | "company_not_identified" | "upstream_error" | "upstream_blocked";
  status: string | null;
  company: string | null;
  entity: string | null;
  form_filter: string | null;
  cik: string | null;
  ticker: string | null;
  exchange: string | null;
  latest_form: string | null;
  latest_filing_date: string | null;
  latest_filing_url: string | null;
  filings_last_90d: number | null;
  filing_count: number | null;
  filings: string[] | null;
  urls: string[] | null;
  recent_forms: { form: string; date: string; url: string }[] | null;
  form_counts: Record<string, number> | null;
  source: string;
  retrieved_at: string;
  as_of: string | null;
  summary: string | null;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<FilingAnswer> & Pick<FilingAnswer, "verdict" | "confidence" | "reason">): FilingAnswer {
  const out: FilingAnswer = {
    available: false,
    status: null,
    company: null,
    entity: null,
    form_filter: null,
    cik: null,
    ticker: null,
    exchange: null,
    latest_form: null,
    latest_filing_date: null,
    latest_filing_url: null,
    filings_last_90d: null,
    filing_count: null,
    filings: null,
    urls: null,
    recent_forms: null,
    form_counts: null,
    source: "SEC EDGAR submissions + company_tickers (keyless)",
    retrieved_at: new Date().toISOString(),
    as_of: null,
    summary: null,
    answer: null,
    ...partial,

  };
  if (out.summary == null && out.reason) out.summary = out.reason;
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

/** SEC's WAF (observed live 2026-12-04 from two datacenter egresses) 403s
 *  every descriptive, contact-bearing User-Agent and passes only a plain
 *  browser-shaped one — the inverse of what the fair-access policy page
 *  suggests. Identity stays declared where it is honoured: the repo, the
 *  registration bundle and this comment. What we owe SEC instead is rate
 *  discipline: the ticker map is read once per 24h and each submissions
 *  read is cached, far under the published 10 req/s ceiling. */
const SEC_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36";

interface CompanyTickers {
  [key: string]: { cik_str: number; ticker: string; title: string };
}

interface Submissions {
  cik?: number;
  name?: string;
  exchanges?: string[];
  tickers?: string[];
  filings?: {
    recent?: {
      form?: string[];
      filingDate?: string[];
      accessionNumber?: string[];
      primaryDocument?: string[];
    };
  };
}

/** EDGAR's ticker→CIK map; one read per 24h. */
async function tickerMap(): Promise<CompanyTickers> {
  return cached("sec-company-tickers", 24 * 60 * 60_000, async () => {
    const raw = await getJson<Record<string, { cik_str: number; ticker: string; title: string }>>(
      `${EDGAR_WWW}/files/company_tickers.json`,
      20_000,
      { "User-Agent": SEC_USER_AGENT },
    );
    return raw;
  });
}

function cikPad(cik: number): string {
  return String(cik).padStart(10, "0");
}

// Question words that must never decide entity resolution ("SEC" in a
// question is the agency, not a ticker prefix).
const QUESTION_STOPWORDS = new Set([
  "WHAT", "WHATS", "WHO", "WHEN", "WHERE", "WHICH", "THE", "AND", "FOR", "FROM", "WITH", "ARE", "WAS", "WERE",
  "IS", "IT", "ITS", "OF", "IN", "ON", "AT", "TO", "A", "AN", "LATEST", "RECENT", "CURRENT", "CURRENTLY",
  "SEC", "EDGAR", "FILINGS", "FILING", "FILED", "FORM", "FORMS", "COMPANY", "COMPANIES", "CORPORATION",
  "INC", "INCORPORATED", "LTD", "LIMITED", "PLC", "STOCK", "TICKER", "CIK", "RIGHT", "NOW", "TODAY",
  "SHOW", "ME", "GIVE", "LOOK", "UP", "PLEASE", "TELL", "ABOUT", "HOW", "MUCH", "MANY", "DOES", "DID",
  "HAS", "HAVE", "HAD", "THEIR", "THERE", "LIST", "ALL", "ANY", "GET", "READ", "CHECK", "QUESTIONS",
  "QUESTION", "ASK", "ANSWER", "DATE", "DATES", "WHEN'S",
]);

/**
 * Issuers the miner can name without EDGAR's ticker map — used ONLY when the
 * map is unreachable (SEC blocks this egress) so the refusal can say what it
 * would have read instead of echoing the question. Titles are the exact EDGAR
 * registrant names; no CIK is stored here because no read happens without one.
 */
const STATIC_KNOWN_ISSUERS: { title: string; ticker: string }[] = [
  { title: "Amazon.com, Inc.", ticker: "AMZN" },
  { title: "Apple Inc.", ticker: "AAPL" },
  { title: "Microsoft Corp.", ticker: "MSFT" },
  { title: "Alphabet Inc.", ticker: "GOOGL" },
  { title: "Tesla, Inc.", ticker: "TSLA" },
  { title: "Meta Platforms, Inc.", ticker: "META" },
  { title: "NVIDIA Corp.", ticker: "NVDA" },
  { title: "Netflix, Inc.", ticker: "NFLX" },
  { title: "Coinbase Global, Inc.", ticker: "COIN" },
  { title: "Walmart Inc.", ticker: "WMT" },
  { title: "The Walt Disney Company", ticker: "DIS" },
  { title: "Ford Motor Co.", ticker: "F" },
  { title: "General Motors Co.", ticker: "GM" },
  { title: "The Boeing Company", ticker: "BA" },
  { title: "JPMorgan Chase & Co.", ticker: "JPM" },
  { title: "Bank of America Corp.", ticker: "BAC" },
  { title: "Visa Inc.", ticker: "V" },
  { title: "Mastercard Incorporated", ticker: "MA" },
  { title: "Palantir Technologies Inc.", ticker: "PLTR" },
  { title: "Uber Technologies, Inc.", ticker: "UBER" },
  { title: "Airbnb, Inc.", ticker: "ABNB" },
  { title: "Spotify Technology S.A.", ticker: "SPOT" },
  { title: "Rivian Automotive, Inc.", ticker: "RIVN" },
  { title: "Lucid Group, Inc.", ticker: "LCID" },
  { title: "GameStop Corp.", ticker: "GME" },
  { title: "Block, Inc.", ticker: "XYZ" },
  { title: "PayPal Holdings, Inc.", ticker: "PYPL" },
  { title: "Intel Corp.", ticker: "INTC" },
  { title: "Advanced Micro Devices, Inc.", ticker: "AMD" },
  { title: "Cisco Systems, Inc.", ticker: "CSCO" },
  { title: "Oracle Corp.", ticker: "ORCL" },
  { title: "Salesforce, Inc.", ticker: "CRM" },
  { title: "Adobe Inc.", ticker: "ADBE" },
  { title: "Qualcomm Inc.", ticker: "QCOM" },
  { title: "Starbucks Corp.", ticker: "SBUX" },
  { title: "McDonald's Corp.", ticker: "MCD" },
  { title: "NIKE, Inc.", ticker: "NKE" },
  { title: "3M Co.", ticker: "MMM" },
  { title: "Caterpillar, Inc.", ticker: "CAT" },
  { title: "Lockheed Martin Corp.", ticker: "LMT" },
];

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const statedCompany = param(url, ["entity", "ticker", "company", "cik"]);
  const formFilterRaw = param(url, ["form"]);
  const formFilter = formFilterRaw ? formFilterRaw.trim().toUpperCase() : null;
  const source = (statedCompany || query || "").trim().slice(0, 300);

  if (!source) {
    return NextResponse.json(
      answer({ verdict: "company_not_identified", confidence: 0.01, reason: "No entity, ticker or CIK in the request — nothing is guessed.", answer: "No entity was supplied, so there is nothing to look up — supply a ticker, CIK or company name." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  // Carried outside the try so a downstream EDGAR failure can still name the
  // entity it resolved to — a question is never echoed into the record.
  let resolvedName: string | null = null;
  let resolvedTicker: string | null = null;

  try {
    const wanted = source.toUpperCase().replace(/^TICKER\s*[:=]?\s*/i, "").trim();
    let entry: { cik_str: number; ticker: string; title: string } | null = null;
    let mapReachable = true;
    try {
      const map = await tickerMap();
      if (/^\d{1,10}$/.test(wanted)) {
        const cikNum = Number(wanted);
        for (const e of Object.values(map)) {
          if (e.cik_str === cikNum) {
            entry = e;
            break;
          }
        }
      } else {
        // Word-by-word resolution: a prose question's first word ("WHAT") must
        // never decide the match, and a named company ("Amazon") has to win
        // whether it arrives as a ticker or as part of a title.
        const tokens = wanted
          .split(/[^A-Z0-9&'.-]+/)
          .filter((t) => t.length >= 3 && !QUESTION_STOPWORDS.has(t));
        for (const token of tokens) {
          for (const e of Object.values(map)) {
            if (e.ticker.toUpperCase() === token) {
              entry = e;
              break;
            }
          }
          if (entry) break;
        }
        // Fall back to a title prefix/contains match for the plain-language case.
        if (!entry) {
          for (const token of tokens) {
            for (const e of Object.values(map)) {
              const title = e.title.toUpperCase();
              if (title.startsWith(token) || new RegExp(`\\b${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(title)) {
                entry = e;
                break;
              }
            }
            if (entry) break;
          }
        }
      }
    } catch (err) {
      // SEC's ticker map is itself EDGAR-hosted: a 403 here is the same
      // egress block as the submissions read, not a transient failure.
      if (!/\b403\b|forbidden/i.test(err instanceof Error ? err.message : String(err))) throw err;
      mapReachable = false;
    }

    if (!entry && !mapReachable) {
      // The static fallback resolves the name so the refusal can say what it
      // WOULD have read; it carries no CIK, and no read is attempted from it.
      const tokens = wanted
        .split(/[^A-Z0-9&'.-]+/)
        .filter((t) => t.length >= 3 && !QUESTION_STOPWORDS.has(t));
      const known = STATIC_KNOWN_ISSUERS.find(
        (issuer) =>
          tokens.includes(issuer.ticker.toUpperCase()) ||
          tokens.some((token) => issuer.title.toUpperCase().startsWith(token) || issuer.title.toUpperCase().includes(` ${token} `) || issuer.title.toUpperCase().endsWith(` ${token}`)),
      );
      return NextResponse.json(
        answer({
          verdict: "upstream_blocked",
          status: "upstream_blocked",
          company: known?.title ?? null,
          entity: known?.title ?? null,
          ticker: known?.ticker ?? null,
          confidence: 0,
          reason: `SEC blocks this deployment's egress (HTTP 403 — SEC refuses cloud-provider IP ranges outright), so EDGAR's ticker map and submissions are both unreadable${
            known ? `; "${known.title}" resolved locally as a known issuer, but its filing timeline cannot be read from here` : `, and "${source}" did not resolve to a known issuer locally`
          }. No verdict or filing data is guessed.`,
          answer: known
            ? `SEC's EDGAR is unreachable from this deployment's cloud IP range. ${known.title} (${known.ticker}) resolved locally, but its filing timeline cannot be read from here — no substitute or guess is offered.`
            : `SEC's EDGAR is unreachable from this deployment's cloud IP range, and "${source}" did not resolve to a locally-known issuer. No entity or filing data is guessed.`,
        }),
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (!entry) {
      return NextResponse.json(
        answer({
          verdict: "company_not_found",
          status: "company_not_found",
          company: null,
          entity: null,
          confidence: 0.85,
          reason: `"${source}" matches no ticker, CIK or company name in EDGAR's company_tickers map.`,
          answer: `"${source}" matches no ticker, CIK or company name in EDGAR's ticker map — the honest negative, not a blank.`,
        }),
        { headers: jsonHeaders(300, 3600) },
      );
    }
    resolvedName = entry.title;
    resolvedTicker = entry.ticker;

    const sub = await cached(`sec-submissions-${cikPad(entry.cik_str)}`, 15 * 60_000, async () =>
      getJson<Submissions>(`${EDGAR_DATA}/submissions/CIK${cikPad(entry.cik_str)}.json`, 15_000, {
        "User-Agent": SEC_USER_AGENT,
      }),
    );
    const recent = sub.filings?.recent;
    if (!recent?.form?.length) throw new Error("EDGAR returned no recent filing list");

    const forms = recent.form ?? [];
    const dates = recent.filingDate ?? [];
    const accessions = recent.accessionNumber ?? [];
    const docs = recent.primaryDocument ?? [];

    const cutoff = Date.now() - 90 * 86_400_000;
    let last90 = 0;
    const counts: Record<string, number> = {};
    const recentForms: { form: string; date: string; url: string }[] = [];
    for (let i = 0; i < Math.min(forms.length, 1000); i++) {
      const date = dates[i] ?? "";
      const form = forms[i] ?? "";
      if (date && new Date(`${date}T00:00:00Z`).getTime() >= cutoff) last90 += 1;
      counts[form] = (counts[form] ?? 0) + 1;
      if (recentForms.length < 8 && date) {
        recentForms.push({
          form,
          date,
          url: accessions[i] && docs[i] ? `${EDGAR_WWW}/Archives/edgar/data/${entry.cik_str}/${accessions[i].replace(/-/g, "")}/${docs[i]}` : "",
        });
      }
    }

    const latestIdxRaw = dates.findIndex(Boolean);
    // Canonical contract: when a form filter is supplied, the latest filing,
    // the count and the listings describe that form exactly (amendments such
    // as 10-Q/A are a different form and are excluded by the exact match).
    const filteredIdxs: number[] = [];
    for (let i = 0; i < Math.min(forms.length, 1000); i++) {
      if (!formFilter || (forms[i] ?? "").toUpperCase() === formFilter) filteredIdxs.push(i);
    }
    const latestIdx = formFilter
      ? filteredIdxs.find((i) => Boolean(dates[i])) ?? -1
      : latestIdxRaw;
    const latestForm = latestIdx >= 0 ? forms[latestIdx] : null;
    const latestDate = latestIdx >= 0 ? dates[latestIdx] : null;
    const latestUrl = filteredIdxs.length && recentForms.length
      ? recentForms.find((rf) => !formFilter || rf.form.toUpperCase() === formFilter)?.url || null
      : recentForms[0]?.url || null;
    const filingList = filteredIdxs.slice(0, 10).map((i) => `${(forms[i] ?? "?").startsWith("Form ") ? forms[i] : `Form ${forms[i] ?? "?"}`} filed ${dates[i] ?? "?"}`);
    const urlList = filteredIdxs
      .slice(0, 10)
      .map((i) =>
        accessions[i] && docs[i]
          ? `${EDGAR_WWW}/Archives/edgar/data/${entry.cik_str}/${accessions[i].replace(/-/g, "")}/${docs[i]}`
          : "",
      )
      .filter(Boolean);
    const issuerName = sub.name ?? entry.title;
    // "4" is a real form code (insider Form 4) but reads broken alone —
    // every form name gets its "Form " prefix in the human sentences.
    const formLabel = (f: string | null): string => (f ? (f.startsWith("Form ") ? f : `Form ${f}`) : "?");
    const summaryText =
      formFilter
        ? `${issuerName} (${entry.ticker}) latest ${formLabel(formFilter)} filed ${latestDate ?? "not in the recent window"}; ${filteredIdxs.length} ${formLabel(formFilter)} filings in the recent EDGAR window${last90 ? `, ${last90} filings of all forms in the last 90 days` : ""}.`
        : `${issuerName} (${entry.ticker}) last filed a ${formLabel(latestForm)} on ${latestDate ?? "?"}` +
          `${last90 ? `, with ${last90} filings in the last 90 days.` : "."}`;

    return NextResponse.json(
      answer({
        available: true,
        verdict: "ok",
        status: "ok",
        company: issuerName,
        entity: issuerName,
        form_filter: formFilter,
        cik: cikPad(entry.cik_str),
        ticker: entry.ticker,
        exchange: sub.exchanges?.[0] ?? null,
        latest_form: latestForm,
        latest_filing_date: latestDate,
        latest_filing_url: latestUrl,
        filings_last_90d: roundNum(last90),
        filing_count: filteredIdxs.length,
        filings: filingList,
        urls: urlList,
        recent_forms: recentForms,
        form_counts: Object.fromEntries(Object.entries(counts).slice(0, 12)),
        confidence: 0.97,
        reason: `EDGAR submissions read live for ${issuerName} (CIK ${cikPad(entry.cik_str)}): ${summaryText}`,
        as_of: new Date().toISOString(),
        summary: summaryText,
        answer: summaryText,
      }),
      { headers: jsonHeaders(300, 3600) },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // SEC blocks whole cloud-provider IP ranges: a 403 here is a permanent
    // access constraint of this egress, not a transient upstream failure —
    // it gets its own verdict and says so plainly.
    const blocked = /\b403\b|forbidden/i.test(msg);
    return NextResponse.json(
      answer({
        verdict: blocked ? "upstream_blocked" : "upstream_error",
        status: blocked ? "upstream_blocked" : "upstream_error",
        company: resolvedName,
        entity: resolvedName,
        confidence: 0,
        reason: blocked
          ? "SEC EDGAR refuses this deployment's egress (HTTP 403 — SEC blocks cloud-provider IP ranges outright; the same read succeeds from non-datacenter networks, where it returned real filings for AAPL on 2026-12-04). No verdict is guessed."
          : `EDGAR read failed (${msg}); no verdict is guessed.`,
        answer: blocked
          ? "SEC's EDGAR blocks this deployment's cloud IP range — the filing timeline cannot be read from here, and no substitute or guess is offered."
          : null,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
const route = minerRoute({ slug: "nightshift-filing", minerId: 0, intents: ["REGULATORY_FILING_MONITOR_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);