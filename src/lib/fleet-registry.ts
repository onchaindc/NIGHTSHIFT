/**
 * The fleet registry: every free specialist endpoint NIGHTSHIFT serves, with
 * the intent it answers and the live probe question the fleet-status
 * cross-check fires at it. One source of truth for /status, the machine
 * JSON at /api/fleet-status and the completeness test — a new specialist
 * without an entry here fails the suite.
 *
 * `dir` is the route directory under /api/miner (the MCP slug differs for
 * fx: the dir is fxconvert, the tool slug is fx-convert). Probe questions
 * are real, keyless reads the same way an external caller would phrase
 * them; a specialist that answers by honestly refusing still counts as
 * alive — the cross-check measures reachability and receipt quality, not
 * whether the world has a storm today.
 */

export interface FleetEntry {
  /** MCP specialist slug (nightshift_ask_specialist accepts these). */
  slug: string;
  /** Route directory under /api/miner. */
  dir: string;
  label: string;
  intent: string;
  probe: Record<string, string>;
}

export const FLEET_REGISTRY: FleetEntry[] = [
  { slug: "weather", dir: "weather", label: "Weather", intent: "WEATHER_CHECK_TEMPERATURE", probe: { query: "What is the current air temperature in London, in degrees Celsius?" } },
  { slug: "forecast", dir: "forecast", label: "Forecast", intent: "WEATHER_FORECAST_VERIFY_GENERAL", probe: { query: "What is the weather forecast for London tomorrow?" } },
  { slug: "crypto", dir: "crypto", label: "Crypto price", intent: "CRYPTO_PRICE_USD", probe: { query: "What is the current price of BTC in US dollars?" } },
  { slug: "stock", dir: "stock", label: "US equity price", intent: "STOCK_PRICE_US_EQUITY", probe: { query: "What is the current price of AAPL in US dollars?" } },
  { slug: "fx", dir: "fx", label: "FX rates", intent: "FX_NOW_EUR_USD", probe: { base: "USD", symbols: "EUR" } },
  { slug: "fx-convert", dir: "fxconvert", label: "Currency conversion", intent: "CURRENCY_EXCHANGE_CONVERT", probe: { query: "How much is 100 US dollars in JPY right now?" } },
  { slug: "gas", dir: "gas", label: "Gas price", intent: "GAS_PRICE_GENERAL", probe: { query: "What is the gas price on Base right now?" } },
  { slug: "grammar", dir: "grammar", label: "Grammar check", intent: "GRAMMAR_SPELL_CHECK_GENERAL", probe: { query: "Inspect only 'critized' for a typo in the quoted input: \"The committee critized the report.\"", text: "The committee critized the report." } },
  { slug: "cve", dir: "cve", label: "CVE / dependency scan", intent: "CVE_LOOKUP_CVSS", probe: { query: "What is the CVSS v3 base score of CVE-2024-3094? Also supply the affected products and a short description." } },
  { slug: "ssl", dir: "ssl", label: "TLS certificate", intent: "SSL_VERIFICATION_CERT", probe: { query: "Is the TLS certificate of github.com currently valid and trusted?" } },
  { slug: "dns", dir: "dns", label: "DNS records", intent: "DNS_RECORD_LOOKUP_GENERAL", probe: { query: "Look up the MX records of kraken.com and give them in priority order." } },
  { slug: "domain", dir: "domain", label: "URL safety", intent: "URL_SAFE_GENERAL", probe: { query: "Is the domain example.com safe to visit?" } },
  { slug: "ipgeo", dir: "ipgeo", label: "IP geolocation", intent: "IP_GEOLOCATION_GENERAL", probe: { query: "What is the geographic location of the IP address 1.1.1.1?" } },
  { slug: "netmonitor", dir: "netmonitor", label: "Uptime probe", intent: "SERVER_UPTIME_MONITOR_GENERAL", probe: { query: "Check whether https://httpd.apache.org/ is reachable." } },
  { slug: "site", dir: "site", label: "Site structure", intent: "SITE_STRUCTURE_VERIFY", probe: { query: "Verify the site structure of the Eiffel Tower in Paris" } },
  { slug: "threat", dir: "threat", label: "Threat intel", intent: "THREAT_INTELLIGENCE_INDICATOR", probe: { query: "Is the IP address 185.220.101.1 a known threat indicator?" } },
  { slug: "vulntriage", dir: "vulntriage", label: "CVE triage", intent: "VULNERABILITY_TRIAGE_GENERAL", probe: { query: "Triage CVE-2021-44228: severity, exploitation, affected products." } },
  { slug: "registry", dir: "registry", label: "Corporate registry", intent: "CORPORATE_REGISTRY_LOOKUP_GENERAL", probe: { query: "Is Apple Inc registered? Give its registry id." } },
  { slug: "emailsec", dir: "emailsec", label: "Email security", intent: "EMAIL_SECURITY_GENERAL", probe: { query: "Is gmail.com protected against email spoofing?" } },
  { slug: "tvl", dir: "tvl", label: "Protocol TVL", intent: "TVL_LOOKUP_GENERAL", probe: { query: "What is the current total value locked in Uniswap V3?" } },
  { slug: "sports", dir: "sports", label: "Sports scores", intent: "SPORTS_SCORE_GENERAL", probe: { query: "What's the current score in the Manchester United vs. Liverpool match" } },
  { slug: "academic", dir: "academic", label: "Academic search", intent: "ACADEMIC_SEARCH_GENERAL", probe: { query: "Find peer-reviewed academic research papers about LLM watermarking" } },
  { slug: "patent", dir: "patent", label: "Patent status", intent: "PATENT_STATUS_VERIFY", probe: { query: "What is the status of US patent 10186070?" } },
  { slug: "recall", dir: "recall", label: "Product recalls", intent: "PRODUCT_RECALL_CHECK", probe: { query: "Are there any current recalls for the Toyota RAV4?" } },
  { slug: "rescan", dir: "rescan", label: "Scheduled re-scan watch", intent: "CVE_LOOKUP_CVSS (scheduled, diffed, webhook-delivered)", probe: { query: "Watch express 4.17.0 for new vulnerabilities" } },
  { slug: "verify", dir: "verify", label: "Claim verifier", intent: "*_VERIFY family (cross-miner claim re-check)", probe: { query: "Verify the claim that BTC trades at 100000 dollars" } },
  { slug: "asof", dir: "asof", label: "As-of guard", intent: "freshness/replay guard (no canonical intent)", probe: { query: "Is this crypto receipt from 2026-12-22T11:59:00Z still fresh" } },
  { slug: "filing", dir: "filing", label: "SEC filings", intent: "REGULATORY_FILING_MONITOR_GENERAL", probe: { query: "What are the latest SEC filings for Amazon?" } },
  { slug: "counterparty", dir: "counterparty", label: "Disclosed counterparties", intent: "B2B_IDENTITY_ENRICHMENT_GENERAL", probe: { query: "Who are Inghams' disclosed counterparties?" } },
  { slug: "dctel", dir: "dctel", label: "Datacenter telemetry", intent: "DATACENTER_TELEMETRY_VERIFY_GENERAL", probe: { query: "What is the current PUE at the Council Bluffs datacenter, and is cooling within the recommended envelope?" } },
  { slug: "portaudit", dir: "portaudit", label: "Passive port audit", intent: "PORT_SCAN_AUDIT_GENERAL", probe: { query: "What services and banners does example.com expose?" } },
  { slug: "event", dir: "event", label: "Event hazards", intent: "EVENT_HAZARD_VERIFY", probe: { query: "Is there any severe weather hazard for a concert in Miami this weekend?" } },
  { slug: "fleet", dir: "fleet", label: "Aircraft movement", intent: "AIRCRAFT_MOVEMENT_CHECK", probe: { query: "Where is the aircraft with ICAO hex 4CA2B6 right now?" } },
  { slug: "fingerprint", dir: "fingerprint", label: "Infrastructure fingerprint", intent: "DNS_RECORD_LOOKUP_GENERAL + SSL_VERIFICATION_CERT + IP_GEOLOCATION_GENERAL (composite)", probe: { query: "Fingerprint the infrastructure behind example.com" } },
  { slug: "hashprice", dir: "hashprice", label: "Mining hashprice", intent: "MINING_HASHPRICE_VERIFY_GENERAL", probe: { query: "What is the current bitcoin mining hashprice?" } },
  { slug: "liquidity", dir: "liquidity", label: "Liquidity depth", intent: "LIQUIDITY_DEPTH_VERIFY_GENERAL", probe: { query: "What is the current liquidity depth of the ETH/USDC pool on Uniswap?" } },
  { slug: "validator", dir: "validator", label: "Validator performance", intent: "VALIDATOR_PERFORMANCE_VERIFY_GENERAL", probe: { query: "What is the effective balance of Ethereum beacon-chain validator index 1527309?" } },
  { slug: "wallet", dir: "wallet", label: "Sanctions screening", intent: "SANCTIONS_SCREENING_MATCH_GENERAL", probe: { query: "Screen the name LAZARUS GROUP against sanctions lists" } },
  { slug: "package", dir: "package", label: "Package supply risk", intent: "PACKAGE_SUPPLY_RISK_CHECK", probe: { query: "What is the supply-chain risk of the npm package left-pad?" } },
  { slug: "review", dir: "review", label: "App review signals", intent: "APP_REVIEW_SIGNAL_CHECK", probe: { query: "What are the current app review signals for Spotify?" } },
  { slug: "research", dir: "research", label: "Research synthesis", intent: "RESEARCH_QUERY_GENERAL, RESEARCH_SYNTHESIS_GENERAL", probe: { query: "What does the scientific literature indicate about the efficacy of intermittent fasting on metabolic health?" } },
  { slug: "onchain", dir: "onchain", label: "On-chain state", intent: "ONCHAIN_METRIC_VERIFY_GENERAL, TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL, ONCHAIN_TX_LOOKUP_GENERAL, WALLET_BALANCE_CHECK", probe: { query: "How much native balance does the address 0xd8da6bf26964af9d7eed9e03e53415d37aa96045 hold on ethereum right now?" } },
  { slug: "transfer", dir: "transfer", label: "Transfer verify", intent: "CRYPTO_TRANSFER_VERIFY_GENERAL", probe: { query: "Verify the ethereum transaction 0xe05eecbcc329ecfb5cca0a25250b5fd4d4f3e32aedbe2c2964a5f257479e0d65: did the transfer confirm and what did it cost?" } },
  { slug: "lending", dir: "lending", label: "Lending rates", intent: "LOAN_INTEREST_RATE_QUOTE_GENERAL", probe: { query: "What is the current US prime rate and the 30-year fixed mortgage average?" } },
  { slug: "newsmonitor", dir: "newsmonitor", label: "AU news monitoring", intent: "NEWS_MONITORING_GENERAL", probe: { query: "What new reporting exists about the Woolworths cyber incident?" } },
  { slug: "wikiwatch", dir: "wikiwatch", label: "Wikipedia revisions", intent: "WIKI_REVISIONS_GENERAL", probe: { query: "What are the latest revisions of the Wikipedia page '2026 Australian cyberattacks'?" } },
  { slug: "asx", dir: "asx", label: "ASX equity price", intent: "STOCK_PRICE_ASX_EQUITY", probe: { query: "What is the current share price of BHP on the ASX in AUD?" } },
  { slug: "sentiment", dir: "sentiment", label: "Sentiment analysis", intent: "SENTIMENT_ANALYSIS_GENERAL", probe: { query: "What is the sentiment of this text?", text: "The product broke after one day, terrible quality and support refused the refund." } },
  { slug: "yield", dir: "yield", label: "DeFi yield rates", intent: "CRYPTO_YIELD_RATE_GENERAL", probe: { query: "What is the current APY of Lido stETH on ethereum?" } },
  { slug: "macro", dir: "macro", label: "Macro indicators", intent: "MACRO_ECONOMIC_INDICATOR_GENERAL", probe: { query: "What was the latest CPI inflation print for Australia?" } },
  { slug: "marketdata", dir: "marketdata", label: "Financial data", intent: "FINANCIAL_DATA_GENERAL", probe: { query: "What is the market cap and volume of AAPL right now?" } },
  { slug: "tgn", dir: "tgn", label: "Telegraph knowledge", intent: "TELEGRAPH_KNOWLEDGE_GENERAL", probe: { query: "How many miners and intents are live on the Telegraph node right now?" } },
  { slug: "gridpower", dir: "gridpower", label: "Grid power price", intent: "GRID_POWER_PRICE_GENERAL", probe: { query: "What is the latest day-ahead electricity price for Finland in EUR?" } },
  { slug: "storm", dir: "storm", label: "Storm alerts", intent: "STORM_ALERT_GENERAL", probe: { query: "Are there any active storm or flood alerts for Florida right now?" } },
  { slug: "chat", dir: "chat", label: "Chat and writing", intent: "CHAT_COMPLETION_GENERAL, LANGUAGE_GENERATION_GENERAL", probe: { query: "Reply with exactly one word: ready" } },
  { slug: "wide-pack", dir: "pack", label: "Wide pack dispatcher (53-intent facade)", intent: "SERVER_UPTIME_MONITOR_GENERAL", probe: { query: "Is example.com up right now?" } },
];
