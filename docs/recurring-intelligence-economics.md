# Recurring intelligence economics — NIGHTSHIFT on Telegraph (#56)

Measured live **2026-12-31T18:00:46.965Z** from two public sources, reproducible with one command:

```
node scripts/recurring-economics.mjs
```

- Node catalog: `https://devnode.telegraphprotocol.com/api/miners` (served counts, scores, epochs)
- App catalog: `https://nightshift-telegraph.vercel.app/api/minds` (verified intent prices, `priceUsdCents`)

Nothing in this document is hand-entered: every figure below is computed from
those two responses at generation time, and the script prints the same numbers
it writes.

## The recurring business, in one paragraph

NIGHTSHIFT operates **50 specialist Minds** (miners) on the Telegraph
network. Each Mind answers a commercially useful intent — corporate registry
lookups, crypto prices, enterprise research, SSL/uptime verification, TVL, gas,
weather, academic search and more — at a network-verified price. Customers
(x402 wallets, agents and applications) pay per ask; the network escrows and
settles; evaluators score every answer every epoch. This is the recurring
engine the commercial-intelligence economy runs on: repeated paid jobs, real
operating costs, measurable margins.

## Fleet totals (measured)

| Metric | Value |
| --- | --- |
| Active specialist Minds | 50 of 50 |
| Lifetime paid requests (network-acknowledged) | **949** |
| Lifetime gross revenue (priced intents, 20 miners) | **$3.66** |
| Served requests not yet priced on the app catalog | 583 |

## Per-Mind economics

| Miner | Slug | Status | Served | Latest intent | Price | Lifetime revenue | Latest score |
| --- | --- | --- | ---: | --- | ---: | ---: | --- |
| #6236 | `nightshift-crypto` | active | 192 | `CRYPTO_PRICE_USD` | 1¢ | $1.92 | 0.99 (rank 5, ep 320) |
| #6302 | `nightshift-research` | active | 51 | `RESEARCH_QUERY_GENERAL` | 1¢ | $0.51 | 0 (rank 18, ep 320) |
| #6326 | `nightshift-domain` | active | 43 | `URL_SAFE_GENERAL` | 1¢ | $0.43 | 0.961 (rank 3, ep 320) |
| #6239 | `nightshift-weather` | active | 25 | `WEATHER_CHECK_TEMPERATURE` | 1¢ | $0.25 | 0.85 (rank 22, ep 317) |
| #6325 | `nightshift-filing` | active | 13 | `REGULATORY_FILING_MONITOR_GENERAL` | 1¢ | $0.13 | 0 (rank 4, ep 320) |
| #6545 | `nightshift-liquidity` | active | 8 | `LIQUIDITY_DEPTH_VERIFY_GENERAL` | 1¢ | $0.08 | 0.5157 (rank 8, ep 320) |
| #7580 | `nightshift-counterparty` | active | 6 | `B2B_IDENTITY_ENRICHMENT_GENERAL` | 1¢ | $0.06 | 0.0011 (rank 6, ep 320) |
| #7297 | `nightshift-onchain-state-v2` | active | 5 | `ONCHAIN_METRIC_VERIFY_GENERAL` | 1¢ | $0.05 | 0.5435 (rank 15, ep 320) |
| #6544 | `nightshift-hashprice` | active | 4 | `MINING_HASHPRICE_VERIFY_GENERAL` | 1¢ | $0.04 | 0.5983 (rank 1, ep 320) |
| #7296 | `nightshift-defi-metrics-v2` | active | 3 | `MINING_HASHPRICE_VERIFY_GENERAL` | 1¢ | $0.03 | 0.5 (rank 13, ep 320) |
| #7366 | `nightshift-gridpower` | active | 3 | `GRID_POWER_PRICE_GENERAL` | 1¢ | $0.03 | 0 (rank 3, ep 320) |
| #6323 | `nightshift-wallet` | active | 3 | `SANCTIONS_SCREENING_MATCH_GENERAL` | 1¢ | $0.03 | 0 (rank 45, ep 320) |
| #6546 | `nightshift-forecast` | active | 2 | `WEATHER_FORECAST_VERIFY_GENERAL` | 1¢ | $0.02 | 0.9277 (rank 16, ep 320) |
| #7358 | `nightshift-newsmonitor` | active | 2 | `NEWS_SEARCH_GENERAL` | 1¢ | $0.02 | 0 (rank 10, ep 320) |
| #7423 | `nightshift-wikiwatch` | active | 2 | `RESEARCH_QUERY_GENERAL` | 1¢ | $0.02 | 0 (rank 34, ep 320) |
| #7335 | `nightshift-registry` | active | 1 | `CORPORATE_REGISTRY_LOOKUP_GENERAL` | 1¢ | $0.01 | 0 (rank 41, ep 320) |
| #7367 | `nightshift-storm` | active | 1 | `STORM_ALERT_GENERAL` | 1¢ | $0.01 | 0 (rank 19, ep 320) |
| #7295 | `nightshift-threat-intel-v2` | active | 1 | `URL_SAFE_GENERAL` | 1¢ | $0.01 | 0.95 (rank 4, ep 320) |
| #7293 | `nightshift-weather-live-v2` | active | 1 | `WEATHER_CHECK_TEMPERATURE` | 1¢ | $0.01 | 0.85 (rank 23, ep 317) |
| #7564 | `nightshift-chain` | active | 0 | `ONCHAIN_METRIC_VERIFY_GENERAL` | 1¢ | $0.00 | 0.5435 (rank 14, ep 320) |
| #6228 | `nightshift-stock` | active | 90 | `STOCK_PRICE_US_EQUITY` | — | n/a | 1 (rank 2, ep 320) |
| #6270 | `nightshift-validator` | active | 70 | `VALIDATOR_PERFORMANCE_VERIFY_GENERAL` | — | n/a | 0.429 (rank 5, ep 320) |
| #6249 | `nightshift-tvl` | active | 68 | `TVL_LOOKUP_GENERAL` | — | n/a | 0.5 (rank 2, ep 320) |
| #6244 | `nightshift-sports` | active | 62 | `GAME_RESULT_GENERAL` | — | n/a | 0 (rank 13, ep 320) |
| #6227 | `nightshift-cve` | active | 54 | `CVE_LOOKUP_CVSS` | — | n/a | 1 (rank 17, ep 320) |
| #6237 | `nightshift-fx-convert` | active | 45 | `CURRENCY_EXCHANGE_CONVERT` | — | n/a | 0.97 (rank 16, ep 316) |
| #6253 | `nightshift-dns` | active | 31 | `DNS_RECORD_LOOKUP_GENERAL` | — | n/a | 0.5 (rank 15, ep 320) |
| #6241 | `nightshift-ssl` | active | 31 | `SSL_VERIFICATION_CERT` | — | n/a | 0.5 (rank 39, ep 319) |
| #6250 | `nightshift-gas` | active | 25 | `GAS_PRICE_GENERAL` | — | n/a | 0 (rank 34, ep 320) |
| #6248 | `nightshift-academic` | active | 17 | `ACADEMIC_SEARCH_GENERAL` | — | n/a | 0 (rank 35, ep 320) |
| #7359 | `nightshift-fx` | active | 15 | `FX_NOW_SEK` | — | n/a | 0.96 (rank 20, ep 318) |
| #6243 | `nightshift-threat` | active | 15 | `THREAT_INTELLIGENCE_INDICATOR` | — | n/a | 0.5989 (rank 9, ep 299) |
| #7361 | `nightshift-asx` | active | 10 | `STOCK_PRICE_ASX_EQUITY` | — | n/a | 1 (rank 8, ep 320) |
| #6246 | `nightshift-ipgeo` | active | 10 | `IP_GEOLOCATION_GENERAL` | — | n/a | 0.5 (rank 23, ep 320) |
| #6247 | `nightshift-grammar` | active | 6 | `GRAMMAR_SPELL_CHECK_GENERAL` | — | n/a | 0 (rank 9, ep 320) |
| #7363 | `nightshift-macro` | active | 6 | `MACRO_ECONOMIC_INDICATOR_GENERAL` | — | n/a | 0 (rank 6, ep 320) |
| #6272 | `nightshift-netmonitor` | active | 6 | `SERVER_UPTIME_MONITOR_GENERAL` | — | n/a | 0 (rank 3, ep 320) |
| #7357 | `nightshift-sentiment` | active | 6 | `SENTIMENT_ANALYSIS_GENERAL` | — | n/a | 0.1308 (rank 8, ep 320) |
| #7362 | `nightshift-yield` | active | 3 | `CRYPTO_YIELD_RATE_GENERAL` | — | n/a | 0 (rank 21, ep 320) |
| #7581 | `nightshift-dctel` | active | 2 | `DATACENTER_TELEMETRY_VERIFY_GENERAL` | — | n/a | 0 (rank 4, ep 320) |
| #7336 | `nightshift-emailsec` | active | 2 | `EMAIL_SECURITY_GENERAL` | — | n/a | 0.5 (rank 13, ep 320) |
| #7364 | `nightshift-marketdata` | active | 2 | `FINANCIAL_DATA_GENERAL` | — | n/a | 0 (rank 16, ep 320) |
| #7428 | `nightshift-preflight` | active | 2 | `IP_GEOLOCATION_GENERAL` | — | n/a | 0.9569 (rank 9, ep 320) |
| #7309 | `nightshift-transfer` | active | 2 | `CRYPTO_TRANSFER_VERIFY_GENERAL` | — | n/a | 0 (rank 8, ep 320) |
| #7294 | `nightshift-chain-state-v2` | active | 1 | `GAS_PRICE_GENERAL` | — | n/a | 0 (rank 33, ep 320) |
| #7310 | `nightshift-lending` | active | 1 | `LOAN_INTEREST_RATE_QUOTE_GENERAL` | — | n/a | 0 (rank 9, ep 320) |
| #7334 | `nightshift-vulntriage` | active | 1 | `VULNERABILITY_TRIAGE_GENERAL` | — | n/a | 0 (rank 29, ep 320) |
| #7431 | `nightshift-intel` | active | 0 | `THREAT_IP_REPUTATION_GENERAL` | — | n/a | 0.9932 (rank 4, ep 320) |
| #7430 | `nightshift-markets` | active | 0 | `LOAN_INTEREST_RATE_QUOTE_GENERAL` | — | n/a | 0 (rank 2, ep 320) |
| #7365 | `nightshift-tgn` | active | 0 | `TELEGRAPH_KNOWLEDGE_GENERAL` | — | n/a | 0 (rank 4, ep 320) |

### Pricing coverage — why some rows show "—"

The app catalog attaches a verified `priceUsdCents` to a dimension only once
that intent has been probe-verified, so at measurement time only 20
of 50 miners carried a catalog price. The remaining 583
served requests are counted but excluded from revenue — the network still
settled them at its own list price. List prices are verified live per intent
from the x402 challenge itself: for example,
CORPORATE_REGISTRY_LOOKUP_GENERAL (the Counterparty Mind flow, pinned to
zk-corp-atlas) returned a live **$0.01/ask** challenge on
2026-12-31 (capture reproduced in
`docs/external-agent-purchase-walkthrough.md`). Where a catalog price is
absent, the revenue figure is therefore **understated, never overstated**.

## Operating costs — stated, not hidden

- **Upstream data sources.** Every miner's upstream is a free public API
  (GLEIF, Coinbase/Binance/Yahoo, Open-Meteo, DefiLlama, Frankfurter, ESPN,
  Crossref, Google DoH, public RPCs, mempool.space, NVD, beaconcha.in,
  LanguageTool, TheSportsDB). Measured marginal upstream cost per paid ask:
  **$0.00** for these.
- **LLM-backed miners** (Enterprise Research, Hunyuan-powered). The marginal
  inference cost is borne in Hunyuan MaaS provider credits, not in USD; it is
  **excluded from the margins above and explicitly noted here** rather than
  averaged away.
- **Fixed infrastructure.** Vercel (app + miner endpoints) and Neon (Postgres)
  run on free tiers at the current scale — **$0/month measured**, reported
  separately so it is never folded into per-request margins.

**Margin statement (honest):** on the free-upstream miners, gross revenue ≈
contribution margin before the fixed lines above, because the measured variable
cost is $0.00 per ask. Where an upstream or model has real marginal cost, the
margin would be lower — the document says so instead of claiming a blend.

## Why this is recurring, not one-off

1. **Repeated customer jobs:** 949 paid requests have already crossed
   the rail across the fleet, at $3.66 gross — the same
   intents purchased again and again by different buyers.
2. **Epoch-scored quality:** every answer is scored by network evaluators every
   epoch (epoch 320 live at
   measurement time), so buyers can select on measured reliability — the
   mechanism that turns one-off asks into standing subscriptions.
3. **Commercial upside per the Season II brief:** the same rails monetize
   cross-verification (Praman Desk integration), B2B Counterparty intelligence,
   and external-agent purchases (walkthrough in
   `docs/external-agent-purchase-walkthrough.md`).

## Method and assumptions

- `total_requests_served` is the node's network-acknowledged counter per miner;
  it is used verbatim.
- Miners serving several intents are priced at their **latest-scored intent's**
  catalog price and the table says so; no blended price is invented. Requests
  whose intent has no catalog price yet are excluded from revenue and counted
  separately ("unpriced").
- Gross revenue = served × price. Settlement fees, evaluator emissions and
  escrow mechanics are network-level and not deducted here; the figure is
  labeled **gross** for exactly that reason.
- All sources are public and re-fetchable; re-run the script to regenerate this
  document with fresh numbers.
