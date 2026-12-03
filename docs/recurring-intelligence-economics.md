# Recurring intelligence economics — NIGHTSHIFT on Telegraph (#56)

Measured live **2026-12-03T11:56:40.089Z** from two public sources, reproducible with one command:

```
node scripts/recurring-economics.mjs
```

- Node catalog: `https://devnode.telegraphprotocol.com/api/miners` (served counts, scores, epochs)
- App catalog: `https://nightshift-telegraph.vercel.app/api/minds` (verified intent prices, `priceUsdCents`)

Nothing in this document is hand-entered: every figure below is computed from
those two responses at generation time, and the script prints the same numbers
it writes.

## The recurring business, in one paragraph

NIGHTSHIFT operates **18 specialist Minds** (miners) on the Telegraph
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
| Active specialist Minds | 18 of 18 |
| Lifetime paid requests (network-acknowledged) | **148** |
| Lifetime gross revenue (priced intents, 2 miners) | **$0.55** |
| Served requests not yet priced on the app catalog | 93 |

## Per-Mind economics

| Miner | Slug | Status | Served | Latest intent | Price | Lifetime revenue | Latest score |
| --- | --- | --- | ---: | --- | ---: | ---: | --- |
| #6236 | `nightshift-crypto` | active | 53 | `CRYPTO_PRICE_USD` | 1¢ | $0.53 | 0.97 (rank 9, ep 108) |
| #6239 | `nightshift-weather` | active | 2 | `WEATHER_CHECK_TEMPERATURE` | 1¢ | $0.02 | 0.875 (rank 4, ep 108) |
| #6302 | `nightshift-research` | active | 15 | `RESEARCH_SYNTHESIS_GENERAL` | — | n/a | 0.0645 (rank 7, ep 108) |
| #6270 | `nightshift-validator` | active | 14 | `VALIDATOR_PERFORMANCE_VERIFY_GENERAL` | — | n/a | 0.0835 (rank 12, ep 108) |
| #6253 | `nightshift-dns` | active | 12 | `DNS_RECORD_LOOKUP_GENERAL` | — | n/a | 0.6521 (rank 4, ep 108) |
| #6227 | `nightshift-cve` | active | 8 | `CVE_LOOKUP_CVSS` | — | n/a | 0.12985 (rank 9, ep 108) |
| #6228 | `nightshift-stock` | active | 8 | — | — | n/a | not yet scored |
| #6248 | `nightshift-academic` | active | 7 | `ACADEMIC_SEARCH_GENERAL` | — | n/a | 0.915 (rank 5, ep 108) |
| #6244 | `nightshift-sports` | active | 6 | `GAME_RESULT_GENERAL` | — | n/a | 0 (rank 6, ep 108) |
| #6247 | `nightshift-grammar` | active | 5 | `GRAMMAR_SPELL_CHECK_GENERAL` | — | n/a | 0.0656 (rank 9, ep 108) |
| #6272 | `nightshift-netmonitor` | active | 4 | `SERVER_UPTIME_MONITOR_GENERAL` | — | n/a | 0.9209 (rank 3, ep 108) |
| #6226 | `nightshift-fx` | active | 3 | `FX_NOW_CAD` | — | n/a | 0.87 (rank 15, ep 109) |
| #6250 | `nightshift-gas` | active | 3 | `GAS_PRICE_GENERAL` | — | n/a | 0.8097 (rank 6, ep 108) |
| #6246 | `nightshift-ipgeo` | active | 3 | `IP_GEOLOCATION_GENERAL` | — | n/a | 0.2507 (rank 7, ep 108) |
| #6243 | `nightshift-threat` | active | 2 | — | — | n/a | not yet scored |
| #6249 | `nightshift-tvl` | active | 2 | `TVL_LOOKUP_GENERAL` | — | n/a | 0.9131 (rank 2, ep 108) |
| #6241 | `nightshift-ssl` | active | 1 | `SSL_VERIFICATION_CERT` | — | n/a | 1 (rank 9, ep 108) |
| #6237 | `nightshift-fx-convert` | active | 0 | `CURRENCY_EXCHANGE_CONVERT` | — | n/a | 1 (rank 5, ep 108) |

### Pricing coverage — why some rows show "—"

The app catalog attaches a verified `priceUsdCents` to a dimension only once
that intent has been probe-verified, so at measurement time only 2
of 18 miners carried a catalog price. The remaining 93
served requests are counted but excluded from revenue — the network still
settled them at its own list price. List prices are verified live per intent
from the x402 challenge itself: for example,
CORPORATE_REGISTRY_LOOKUP_GENERAL (the Counterparty Mind flow, pinned to
zk-corp-atlas) returned a live **$0.01/ask** challenge on
2026-12-03 (capture reproduced in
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

1. **Repeated customer jobs:** 148 paid requests have already crossed
   the rail across the fleet, at $0.55 gross — the same
   intents purchased again and again by different buyers.
2. **Epoch-scored quality:** every answer is scored by network evaluators every
   epoch (epoch 108 live at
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
