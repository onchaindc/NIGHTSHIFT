# NIGHTSHIFT Telegraph Miners — Hackathon Season II, Miner Track

Three deterministic, fully-mapped miners for the Telegraph Protocol network.
Each wraps a free, keyless public API and answers its intent from live data at
question time — no model emissions, no invented numbers, honest "not found"
when the source has nothing.

| Miner | Registration id | Intents served | Upstream | Why this intent |
|---|---|---|---|---|
| `nightshift-fx` | 914001 | FX_NOW_EUR, FX_NOW_CAD, FX_NOW_SEK | [Frankfurter (ECB)](https://frankfurter.dev) | Proven ground truth: current top FX miners score 0.997–1.0 mapping exactly this source. One registration, three intents. |
| `nightshift-cve` | 914002 | CVE_LOOKUP_CVSS | [NVD API 2.0](https://services.nvd.nist.gov) | The intent is served badly: 26 registered miners, only 12 ever scored, best canonical score 0.75 (stale epoch), the NVD-based ones sit at 0.17 with broken mappings — while it carries ~14k real requests. A correct, shaped NVD mapping is the edge. |
| `nightshift-stock` | 914003 | STOCK_PRICE_US_EQUITY | [Yahoo Finance chart API](https://query1.finance.yahoo.com) | 29 miners, best score 0.795 from a stale epoch via an Akamai-fragile upstream. Yahoo is keyless, reliable, and the most common ground-truth source for "current price". |

## Architecture

Two patterns, chosen per intent from what actually scores:

1. **Pure proxy** (`nightshift-fx`): `base_url` IS the upstream API. The
   node's request builder calls `api.frankfurter.dev/v1/latest` directly with
   mapped params; the evaluator reads the raw response. This is the exact
   shape of the current rank-1 FX miners — mirrored, not reinvented.

2. **Self-hosted resolver** (`nightshift-cve`, `nightshift-stock`): the miner
   points at OUR endpoints (`/api/miner/cve`, `/api/miner/stock` on the
   NIGHTSHIFT deployment), which take the question verbatim, recover the
   identifier (CVE regex / ticker extraction with company aliases and a
   non-ticker stop-list), fetch the upstream, and return a shaped answer:
   score/price plus aliases, `confidence`, `verdict`, `reason` — the fields
   the node's signal mapping reads. Honest `available: false` answers when
   there is nothing to find. This is the pattern the current top-ranked
   multi-intent miner uses (verified ~1.0 scores at the current epoch), and
   it fixes exactly what makes the NVD proxy miners score 0.17.

## Demand synergy (Track 3 × Track 1)

NIGHTSHIFT is also a Track 3 application consuming the same network. Every
paid intelligence ask the app routes on FX_NOW_*, CVE_LOOKUP_CVSS or
STOCK_PRICE_US_EQUITY intents generates real consumer demand for these same
intents — one product feeding the other, all demand-funded by design.

## Repo layout

```
miner/
  miners/nightshift-fx/miner.yaml      # proxy: 3 FX intents on Frankfurter
  miners/nightshift-cve/miner.yaml     # self-hosted: CVE on NVD via /api/miner/cve
  miners/nightshift-stock/miner.yaml   # self-hosted: stock on Yahoo via /api/miner/stock
  tools/validate_yaml.py               # static V2 closed-set checks (run before any registration)
  tools/verify_upstream.py             # live endpoint checks, saves fixtures/ evidence
  fixtures/                            # saved live responses as submission evidence
  BUILD.md                             # the 10-minute registration runbook
  X_POSTS.md                           # engagement drafts (25 pts of the miner score)
```

The resolver endpoints live in the main application:
`src/app/api/miner/cve/route.ts`, `src/app/api/miner/stock/route.ts`
(tested in `tests/miner-endpoints.test.ts`).

## Pre-flight

```bash
python3 miner/tools/validate_yaml.py miner/miners/*/miner.yaml
python3 miner/tools/verify_upstream.py miner/miners/nightshift-fx/miner.yaml \
         miner/miners/nightshift-cve/miner.yaml miner/miners/nightshift-stock/miner.yaml
```

Every endpoint must answer 200 with the documented output paths resolving —
a field path that resolves empty scores ~0 under deterministic evaluators.

Registration steps, exact ids/slugs/costs and post-registration checks are in
[BUILD.md](BUILD.md).
