import { NextRequest, NextResponse } from "next/server";
import { cached, getJson, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — SEC_FILING_TIMELINE_CHECK.
 *
 * "What has this company actually filed with the SEC, and when?" — answered
 * from SEC EDGAR, keyless (with the SEC's required User-Agent): the ticker
 * resolves through EDGAR's company_tickers map, and data.sec.gov's
 * submissions API returns the filing history. The scored fields are cik,
 * latest_form and latest_filing_date. Language-change analysis (the
 * FILING-DIFF ambition) needs document parsing and judgment — this specialist
 * ships the verified timeline the analysis would be built on, and says so.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface FilingAnswer {
  available: boolean;
  verdict: "ok" | "company_not_found" | "company_not_identified" | "upstream_error";
  company: string | null;
  cik: string | null;
  ticker: string | null;
  exchange: string | null;
  latest_form: string | null;
  latest_filing_date: string | null;
  latest_filing_url: string | null;
  filings_last_90d: number | null;
  recent_forms: { form: string; date: string; url: string }[] | null;
  form_counts: Record<string, number> | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<FilingAnswer> & Pick<FilingAnswer, "verdict" | "confidence" | "reason">): FilingAnswer {
  return {
    available: false,
    company: null,
    cik: null,
    ticker: null,
    exchange: null,
    latest_form: null,
    latest_filing_date: null,
    latest_filing_url: null,
    filings_last_90d: null,
    recent_forms: null,
    form_counts: null,
    source: "SEC EDGAR submissions + company_tickers (keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
}

/** SEC EDGAR's declared-access policy: a contact-bearing User-Agent is
 *  required and the generic browser UA gets a 403. */
const SEC_USER_AGENT =
  "NIGHTSHIFT-MinerFleet/1.0 (https://github.com/onchaindc/NIGHTSHIFT; operator contact: onchaindc@users.noreply.github.com)";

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
      "https://www.sec.gov/files/company_tickers.json",
      20_000,
      { "User-Agent": SEC_USER_AGENT },
    );
    return raw;
  });
}

function cikPad(cik: number): string {
  return String(cik).padStart(10, "0");
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const statedCompany = param(url, ["ticker", "company", "cik"]);
  const source = (statedCompany || query || "").trim().slice(0, 300);

  if (!source) {
    return NextResponse.json(
      answer({ verdict: "company_not_identified", confidence: 0.01, reason: "No company, ticker or CIK in the request — nothing is guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  try {
    const map = await tickerMap();
    const wanted = source.toUpperCase().replace(/^TICKER\s*[:=]?\s*/i, "").trim();
    let entry: { cik_str: number; ticker: string; title: string } | null = null;
    if (/^\d{1,10}$/.test(wanted)) {
      const cikNum = Number(wanted);
      for (const e of Object.values(map)) {
        if (e.cik_str === cikNum) {
          entry = e;
          break;
        }
      }
    } else {
      const symbol = wanted.split(/\s+/)[0];
      for (const e of Object.values(map)) {
        if (e.ticker.toUpperCase() === symbol) {
          entry = e;
          break;
        }
      }
      // Fall back to a title prefix match for the plain-language case.
      if (!entry) {
        for (const e of Object.values(map)) {
          if (e.title.toUpperCase().startsWith(symbol)) {
            entry = e;
            break;
          }
        }
      }
    }
    if (!entry) {
      return NextResponse.json(
        answer({ verdict: "company_not_found", company: source, confidence: 0.85, reason: `"${source}" matches no ticker, CIK or company name in EDGAR's company_tickers map.` }),
        { headers: jsonHeaders(300, 3600) },
      );
    }

    const sub = await getJson<Submissions>(`https://data.sec.gov/submissions/CIK${cikPad(entry.cik_str)}.json`, 15_000, {
      "User-Agent": SEC_USER_AGENT,
    });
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
          url: accessions[i] && docs[i] ? `https://www.sec.gov/Archives/edgar/data/${entry.cik_str}/${accessions[i].replace(/-/g, "")}/${docs[i]}` : "",
        });
      }
    }

    const latestIdx = dates.findIndex(Boolean);
    const latestForm = latestIdx >= 0 ? forms[latestIdx] : null;
    const latestDate = latestIdx >= 0 ? dates[latestIdx] : null;
    const latestUrl = recentForms[0]?.url || null;

    return NextResponse.json(
      answer({
        available: true,
        verdict: "ok",
        company: sub.name ?? entry.title,
        cik: cikPad(entry.cik_str),
        ticker: entry.ticker,
        exchange: sub.exchanges?.[0] ?? null,
        latest_form: latestForm,
        latest_filing_date: latestDate,
        latest_filing_url: latestUrl,
        filings_last_90d: roundNum(last90),
        recent_forms: recentForms,
        form_counts: Object.fromEntries(Object.entries(counts).slice(0, 12)),
        confidence: 0.97,
        reason: `EDGAR submissions read live for ${sub.name ?? entry.title} (CIK ${cikPad(entry.cik_str)}): latest filing ${latestForm ?? "?"} on ${latestDate ?? "?"}, ${last90} filings in the last 90 days.`,
        answer:
          `${sub.name ?? entry.title} (${entry.ticker}) last filed a ${latestForm ?? "?"} on ${latestDate ?? "?"}` +
          `${last90 ? `, with ${last90} filings in the last 90 days.` : "."}`,
      }),
      { headers: jsonHeaders(300, 3600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        company: source,
        confidence: 0,
        reason: `EDGAR read failed (${err instanceof Error ? err.message : String(err)}); no verdict is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
export const GET = minerRoute({ slug: "nightshift-filing", minerId: 0, intents: ["SEC_FILING_TIMELINE_CHECK"] }, handle);
