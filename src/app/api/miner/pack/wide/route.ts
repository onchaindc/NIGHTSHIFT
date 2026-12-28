import { NextRequest, NextResponse } from "next/server";
import { minerRoute } from "@/lib/miner-activity";
import { postToGet } from "@/lib/minerx";

/**
 * Mega pack façade — one miner ID, many catalog intents.
 * Dispatches to existing specialist routes on this same origin.
 * No new upstream logic: only routing + intent stamp.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

/** Catalog intent → existing specialist path (must stay in sync with live routes). */
export const INTENT_PATH: Record<string, string> = {
  // Preflight / infra
  SERVER_UPTIME_MONITOR_GENERAL: "/api/miner/netmonitor",
  API_HEALTH_CHECK_GENERAL: "/api/miner/netmonitor",
  SSL_VERIFICATION_CERT: "/api/miner/ssl",
  DNS_RECORD_LOOKUP_GENERAL: "/api/miner/dns",
  EMAIL_SECURITY_GENERAL: "/api/miner/emailsec",
  URL_SAFE_GENERAL: "/api/miner/domain",
  URL_SCAN_VERDICT: "/api/miner/domain",
  IP_GEOLOCATION_GENERAL: "/api/miner/ipgeo",
  // Threat / vuln
  THREAT_INTELLIGENCE_INDICATOR: "/api/miner/threat",
  THREAT_IP_REPUTATION_GENERAL: "/api/miner/threat",
  CVE_LOOKUP_CVSS: "/api/miner/cve",
  VULNERABILITY_TRIAGE_GENERAL: "/api/miner/vulntriage",
  // On-chain
  ONCHAIN_METRIC_VERIFY_GENERAL: "/api/miner/onchain",
  ONCHAIN_TX_LOOKUP_GENERAL: "/api/miner/onchain",
  // Wallet balance is a chain-state read (native/ERC-20 balance via /api/miner/onchain).
  // /api/miner/wallet is the OFAC sanctions screener and answers a different intent.
  WALLET_BALANCE_CHECK_GENERAL: "/api/miner/onchain",
  TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL: "/api/miner/onchain",
  TOKEN_HOLDER_COUNT_GENERAL: "/api/miner/onchain",
  CRYPTO_TRANSFER_VERIFY_GENERAL: "/api/miner/transfer",
  GAS_PRICE_GENERAL: "/api/miner/gas",
  CROSS_CHAIN_STATE_VERIFY_GENERAL: "/api/miner/onchain",
  VALIDATOR_PERFORMANCE_VERIFY_GENERAL: "/api/miner/validator",
  // Markets
  CRYPTO_PRICE_USD: "/api/miner/crypto",
  CRYPTO_YIELD_RATE_GENERAL: "/api/miner/yield",
  TVL_LOOKUP_GENERAL: "/api/miner/tvl",
  LIQUIDITY_DEPTH_VERIFY_GENERAL: "/api/miner/liquidity",
  LOAN_INTEREST_RATE_QUOTE_GENERAL: "/api/miner/lending",
  STOCK_PRICE_US_EQUITY: "/api/miner/stock",
  STOCK_PRICE_ASX_EQUITY: "/api/miner/asx",
  FX_NOW_EUR: "/api/miner/fx",
  FX_NOW_CAD: "/api/miner/fx",
  FX_NOW_SEK: "/api/miner/fx",
  CURRENCY_EXCHANGE_CONVERT: "/api/miner/fxconvert",
  MACRO_ECONOMIC_INDICATOR_GENERAL: "/api/miner/macro",
  GRID_POWER_PRICE_GENERAL: "/api/miner/gridpower",
  MINING_HASHPRICE_VERIFY_GENERAL: "/api/miner/hashprice",
  FINANCIAL_DATA_GENERAL: "/api/miner/marketdata",
  // Weather / physical
  WEATHER_CHECK_TEMPERATURE: "/api/miner/weather",
  WEATHER_FORECAST_GENERAL: "/api/miner/forecast",
  WEATHER_FORECAST_VERIFY_GENERAL: "/api/miner/forecast",
  STORM_ALERT_GENERAL: "/api/miner/storm",
  AIR_QUALITY_INDEX_GENERAL: "/api/miner/weather",
  // News / text / research
  NEWS_HEADLINES_GENERAL: "/api/miner/newsmonitor",
  NEWS_SEARCH_GENERAL: "/api/miner/newsmonitor",
  SENTIMENT_ANALYSIS_GENERAL: "/api/miner/sentiment",
  GRAMMAR_SPELL_CHECK_GENERAL: "/api/miner/grammar",
  ACADEMIC_SEARCH_GENERAL: "/api/miner/academic",
  RESEARCH_QUERY_GENERAL: "/api/miner/research",
  RESEARCH_SYNTHESIS_GENERAL: "/api/miner/research",
  // Registry / filings / misc specialists
  CORPORATE_REGISTRY_LOOKUP_GENERAL: "/api/miner/registry",
  REGULATORY_FILING_MONITOR_GENERAL: "/api/miner/filing",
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
  const intent =
    (url.searchParams.get("intent") ||
      url.searchParams.get("supported_intent") ||
      url.searchParams.get("telegraph_intent") ||
      "")
      .trim()
      .toUpperCase();

  const path = intent ? INTENT_PATH[intent] : undefined;
  if (!path) {
    return NextResponse.json(
      {
        available: false,
        verified: false,
        verdict: "intent_not_mapped",
        intent_served: intent || null,
        supported_intents: PACK_INTENTS,
        reason: intent
          ? `Intent ${intent} is not mapped on this pack miner. Pass intent= from the supported list.`
          : "Missing intent= query param. This is a multi-intent pack; callers must name the catalog intent.",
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
    body.pack = "nightshift-wide";
    body.pack_path = path;
    return NextResponse.json(body, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      {
        available: false,
        verified: false,
        verdict: "pack_dispatch_error",
        intent_served: intent,
        pack_path: path,
        reason: `Failed to reach specialist ${path}: ${msg}`,
        answer: null,
        confidence: 0,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

const route = minerRoute(
  {
    slug: "nightshift-wide",
    minerId: 0,
    intents: PACK_INTENTS,
  },
  dispatch,
);

export const GET = route;
export const POST = postToGet(route);
