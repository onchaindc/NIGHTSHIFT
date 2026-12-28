import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { mindBySlug, MINDS, MIND_STATUS_LABEL } from "@/lib/minds/registry";
import { CAPABILITIES, READINESS_LABEL, readinessFor, type CapabilityDimension } from "@/lib/minds/capabilities";
import { planMindInvestigation } from "@/lib/mind/plan";
import { paidRunGate } from "@/lib/api/userSpend";
import { taskForCaller } from "@/lib/api/public";
import { reapIfStalled, EngineError } from "@/lib/engine/engine";
import { engineKillSwitch, runFromSeed } from "@/lib/cascade/engine";
import type { TaskRecord, PlanStep } from "@/lib/engine/types";
import { callerRequest, defaultMcpDeps, type McpCaller, type McpDeps } from "./deps";
import { defaultVerifyTaskDeps, independentlyVerifyTask } from "./verify-task";
import { INCIDENTS } from "@/lib/cascade/incidents";
import { replayAt } from "@/lib/cascade/cascade-ui";
import { listLedgerFindings, runDiscoveryPass } from "@/lib/cascade/discovery";

export const MCP_SERVER_NAME = "nightshift";
export const MCP_SERVER_VERSION = "1.0.0";

const MAX_INTENTS = 500;
const MAX_MINERS = 60;
const MAX_DIMENSIONS = 120;
const MAX_EVENTS = 40;
const MAX_TEXT = 4000;
const MAX_OBJECTIVE = 2000;

const SPECIALIST_SLUGS: Record<string, string> = {
  weather: "current weather (WEATHER_CHECK_TEMPERATURE)",
  forecast: "weather forecast (WEATHER_FORECAST_VERIFY_GENERAL)",
  crypto: "crypto USD price (CRYPTO_PRICE_USD)",
  stock: "US equity price (STOCK_PRICE_US_EQUITY)",
  fx: "FX rates EUR/CAD/SEK (FX_NOW_*)",
  "fx-convert": "currency conversion (CURRENCY_EXCHANGE_CONVERT)",
  gas: "gas price (GAS_PRICE_GENERAL)",
  grammar: "grammar and spelling check (GRAMMAR_SPELL_CHECK_GENERAL)",
  cve: "CVE, CVSS and dependency-chain scans (CVE_LOOKUP_CVSS)",
  ssl: "TLS certificate check (SSL_VERIFICATION_CERT)",
  dns: "DNS record lookup (DNS_RECORD_LOOKUP_GENERAL)",
  domain: "URL safety check (URL_SAFE_GENERAL)",
  ipgeo: "IP geolocation (IP_GEOLOCATION_GENERAL)",
  fingerprint: "infrastructure fingerprint: DNS + TLS + geo in one receipt (composite of DNS_RECORD_LOOKUP_GENERAL, SSL_VERIFICATION_CERT, IP_GEOLOCATION_GENERAL)",
  rescan: "scheduled CVE re-scan watch with diff and webhook (builds on CVE_LOOKUP_CVSS)",
  verify: "independent claim re-check against the same authoritative source (confirmed/exposed/unknown)",
  asof: "freshness/replay guard for receipt timestamps (confirmed/stale/exposed/unknown)",
  netmonitor: "server uptime probe (SERVER_UPTIME_MONITOR_GENERAL)",
  site: "site structure verification (SITE_STRUCTURE_VERIFY)",
  threat: "threat-intelligence indicator (THREAT_INTELLIGENCE_INDICATOR)",
  vulntriage: "CVE triage: severity, EPSS, known exploitation (VULNERABILITY_TRIAGE_GENERAL)",
  registry: "corporate registry lookup (CORPORATE_REGISTRY_LOOKUP_GENERAL)",
  emailsec: "email spoofing posture: MX/SPF/DKIM/DMARC (EMAIL_SECURITY_GENERAL)",
  tvl: "protocol TVL (TVL_LOOKUP_GENERAL)",
  sports: "sports scores and results (SPORTS_SCORE_GENERAL, GAME_RESULT_GENERAL)",
  academic: "academic search (ACADEMIC_SEARCH_GENERAL)",
  patent: "patent status (PATENT_STATUS_VERIFY)",
  recall: "product recall check (PRODUCT_RECALL_CHECK)",
  filing: "regulatory filing monitor (REGULATORY_FILING_MONITOR_GENERAL)",
  event: "event hazard verification (EVENT_HAZARD_VERIFY)",
  fleet: "aircraft movement check (AIRCRAFT_MOVEMENT_CHECK)",
  hashprice: "mining hashprice (MINING_HASHPRICE_VERIFY_GENERAL)",
  liquidity: "liquidity depth (LIQUIDITY_DEPTH_VERIFY_GENERAL)",
  validator: "validator performance (VALIDATOR_PERFORMANCE_VERIFY_GENERAL)",
  wallet: "sanctions screening (SANCTIONS_SCREENING_MATCH_GENERAL)",
  package: "package supply risk (PACKAGE_SUPPLY_RISK_CHECK)",
  transfer: "on-chain transfer verification (CRYPTO_TRANSFER_VERIFY_GENERAL)",
  lending: "US national reference lending rates (LOAN_INTEREST_RATE_QUOTE_GENERAL)",
  review: "app review signals (APP_REVIEW_SIGNAL_CHECK)",
  research: "research synthesis across the scientific literature (RESEARCH_QUERY_GENERAL, RESEARCH_SYNTHESIS_GENERAL)",
  onchain: "on-chain state: wallet balance/count at a block, token total supply, transaction lookup, ENS or address balance (ONCHAIN_METRIC_VERIFY_GENERAL, TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL, ONCHAIN_TX_LOOKUP_GENERAL, WALLET_BALANCE_CHECK)",
  newsmonitor: "AU news monitoring: receipted keyless reads of public reporting for a topic (NEWS_MONITORING_GENERAL)",
  wikiwatch: "Wikipedia revisions: dated, linked receipts of a page's recent edits (WIKI_REVISIONS_GENERAL)",
  asx: "ASX equity quote in AUD (STOCK_PRICE_ASX_EQUITY)",
  sentiment: "deterministic lexicon sentiment scoring (SENTIMENT_ANALYSIS_GENERAL)",
  yield: "DeFi APY/yield rates (CRYPTO_YIELD_RATE_GENERAL)",
  macro: "macroeconomic indicators, annual World Bank series (MACRO_ECONOMIC_INDICATOR_GENERAL)",
  marketdata: "market cap, volume, 52w range beyond a single price (FINANCIAL_DATA_GENERAL)",
  tgn: "Telegraph network knowledge: live node catalogs + curated facts (TELEGRAPH_KNOWLEDGE_GENERAL)",
  gridpower: "wholesale electricity day-ahead prices — FI/EE/LV/LT/DE/AT (GRID_POWER_PRICE_GENERAL)",
  storm: "US severe-weather alerts (STORM_ALERT_GENERAL)",
  pack: "multi-intent pack dispatcher — pass intent= catalog name (SERVER_UPTIME_MONITOR_GENERAL and 50+ others)",
};

const SPECIALIST_SLUG_LIST = Object.keys(SPECIALIST_SLUGS).join(", ");

// RESTORE_MARKER — remaining body will be reattached from main if truncated
export function createNightshiftMcpServer() {
  throw new Error("server body incomplete — do not merge until restored");
}
