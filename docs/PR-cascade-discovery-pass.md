# PR: Cascade discovery pass — the dynamic half

**Branch:** `feat/cascade-discovery-pass` (pushed, ready to open against `main`)

## The claim, matched to the capability

Claude's audit called Cascade "a strong visual + curated evidence pack — not the continuous, miner-driven discovery product the brief describes." The seed corrections were already shipped in `87a0a74`; what was genuinely missing was the dynamic half. This PR builds it: **open questions now fire receipted asks at registered miners, and what comes back grows an append-only ledger.** The label moves from "sourced evidence demo" to "sourced evidence demo **+ discovery pass**" — the claim follows the capability, never ahead of it.

## What ships

**Two new keyless specialist miners (registered everywhere a miner must be):**
- `nightshift-newsmonitor` (`/api/miner/newsmonitor?q=…`, intent `NEWS_MONITORING_GENERAL`) — receipted reads of Google News RSS (AU edition search) + Australian Cybersecurity Magazine's feed, term-filtered. Item presence is receipted as *a report exists*, never as *the claim is true*.
- `nightshift-wikiwatch` (`/api/miner/wikiwatch?page=…`, intent `WIKI_REVISIONS_GENERAL`) — MediaWiki revisions as dated, linked receipts (`?oldid=` permalinks); empty edit summaries render "(no summary)", never invented.
- Both registered in `FLEET_REGISTRY`, `SPECIALIST_SLUGS` (so `nightshift_ask_specialist` accepts them) and the fleet contract test. `minerId: 0` per the not-yet-network-registered convention.

**The discovery engine** (`src/lib/cascade/discovery.ts`):
- `DISCOVERY_PLAN`: one or more asks per incident, each tied to a seed open question (or monitored status) with a documented `why` — the same discipline as an edge basis. Questions no keyless intent can touch (e.g. authenticating a dark-web dump) say exactly that in their `why`: the ask monitors *reporting* and receipts it; it does not settle the question.
- Append-only ledger: DB migration **v3** (`ns_cascade_findings`), content-addressed (sha256 of URL → self-deduping), with an honest **memory-only fallback** when the database is down (labelled in every response — the DB-down regression discipline).
- `runDiscoveryPass()` receipts every ask outcome: `receipted` / `no_new_items` / `upstream_error` / `failed`. Within one pass, the same URL receipts once.

**Surfaces (one substrate, every surface sees the same evidence):**
- `GET /api/cascade/discover?incidentId=…` — runs a pass, returns asks + new/known findings + persistence label + the honesty note.
- Cascade Evidence tab: **"Run discovery pass"** button + Discovery ledger panel (new-this-pass vs ledger chips, source, date, receipt line). Seeded evidence is never rewritten; nothing auto-upgrades to confirmed.
- MCP: `cascade_run_discovery` (origin param or `NIGHTSHIFT_PUBLIC_BASE_URL`) and `cascade_get_discoveries` (free ledger read).

## Verified

- **1309 tests pass** (13 new in `tests/cascade-discovery.test.ts`, all hermetic), `tsc -b --noEmit` clean. Fleet and MCP contract tests updated deliberately (15 documented tools now).
- **Live smoke on the dev server (2026-12-27):** a real pass for `woolworths-2026` appended **15 receipted findings** — ABC News, Daily Telegraph, Yahoo Finance AU, Mumbrella, and **Woolworths Group's own ASX announcement (16 December 2026) surfaced through the news rail** — exactly the ASX-announcement discovery the dead ASX JSON API could not give.
- **Honest-negative path proven live:** the WMF edge is throttling this sandbox's IP (429, and it survived the throttle-retry), so the wikiwatch ask receipted `upstream_error` and the pass continued with nothing guessed. Production egress may fare better; the receipt is the contract either way.

## Deliberately not claimed

- Findings are *reports with receipts*, not verified facts; open questions stay open until a human closes them.
- No ASX-announcements miner was faked: the ASX JSON API path is dead (404 verified), so announcements discovery rides the news rail + the existing stock miner.
- The ledger is append-only; the pass never rewrites seeded evidence or upgrades evidence kinds.

## Scheduling follow-up (not in this PR)

The pass is idempotent and cheap; wiring it into the daily tick (`/api/watches/scheduler-tick` family) turns it fully continuous — the ledger then accumulates without a human pressing the button.
