import { NextRequest, NextResponse } from "next/server";
import { minerRoute } from "@/lib/miner-activity";
import { postToGet } from "@/lib/minerx";

export const runtime = "nodejs";
export const maxDuration = 30;

export const INTENT_PATH: Record<string, string> = {
  THREAT_INTELLIGENCE_INDICATOR: "/api/miner/threat",
  THREAT_IP_REPUTATION_GENERAL: "/api/miner/threat",
  CVE_LOOKUP_CVSS: "/api/miner/cve",
  VULNERABILITY_TRIAGE_GENERAL: "/api/miner/vulntriage",
  CORPORATE_REGISTRY_LOOKUP_GENERAL: "/api/miner/registry",
  REGULATORY_FILING_MONITOR_GENERAL: "/api/miner/filing",
  NEWS_HEADLINES_GENERAL: "/api/miner/newsmonitor",
  NEWS_SEARCH_GENERAL: "/api/miner/newsmonitor",
  SENTIMENT_ANALYSIS_GENERAL: "/api/miner/sentiment",
  WEATHER_CHECK_TEMPERATURE: "/api/miner/weather",
  WEATHER_FORECAST_GENERAL: "/api/miner/forecast",
  WEATHER_FORECAST_VERIFY_GENERAL: "/api/miner/forecast",
  STORM_ALERT_GENERAL: "/api/miner/storm",
  AIR_QUALITY_INDEX_GENERAL: "/api/miner/weather",
  GRAMMAR_SPELL_CHECK_GENERAL: "/api/miner/grammar",
  ACADEMIC_SEARCH_GENERAL: "/api/miner/academic",
  RESEARCH_QUERY_GENERAL: "/api/miner/research",
  RESEARCH_SYNTHESIS_GENERAL: "/api/miner/research",
  SPORTS_SCORE_GENERAL: "/api/miner/sports",
  PACKAGE_STATUS_GENERAL: "/api/miner/package",
  TELEGRAPH_KNOWLEDGE_GENERAL: "/api/miner/tgn",
};

export const PACK_INTENTS = Object.keys(INTENT_PATH);

function originFrom(req: NextRequest): string {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") || "https";
  if (host) return `${proto}://${host}`;
  return "https://nightshift-telegraph.vercel.app";
}

async function dispatch(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const intent = (
    url.searchParams.get("intent") ||
    url.searchParams.get("supported_intent") ||
    url.searchParams.get("telegraph_intent") ||
    ""
  ).trim().toUpperCase();

  const path = intent ? INTENT_PATH[intent] : undefined;
  if (!path) {
    return NextResponse.json(
      {
        available: false,
        verified: false,
        verdict: "intent_not_mapped",
        intent_served: intent || null,
        supported_intents: PACK_INTENTS,
        pack: "nightshift-intel",
        reason: intent
          ? `Intent ${intent} is not on this pack. Use intent= from supported_intents.`
          : "Missing intent= query param.",
        answer: null,
        confidence: 0,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const target = new URL(path, originFrom(req));
  url.searchParams.forEach((v, k) => {
    if (k === "intent" || k === "supported_intent" || k === "telegraph_intent") return;
    target.searchParams.set(k, v);
  });
  target.searchParams.set("pack_intent", intent);

  try {
    const upstream = await fetch(target.toString(), {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": "nightshift-pack/1.0" },
      cache: "no-store",
    });
    const text = await upstream.text();
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = {
        available: false,
        verified: false,
        verdict: "upstream_non_json",
        reason: `Specialist at ${path} returned non-JSON (HTTP ${upstream.status})`,
        answer: null,
      };
    }
    body.intent_served = intent;
    body.pack = "nightshift-intel";
    body.pack_path = path;
    return NextResponse.json(body, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      {
        available: false,
        verified: false,
        verdict: "pack_dispatch_error",
        intent_served: intent,
        pack_path: path,
        pack: "nightshift-intel",
        reason: `Failed to reach specialist ${path}: ${msg}`,
        answer: null,
        confidence: 0,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

const route = minerRoute(
  { slug: "nightshift-intel", minerId: 0, intents: PACK_INTENTS },
  dispatch,
);

export const GET = route;
export const POST = postToGet(route);
