# Demo evidence package — verification and judging window (Dec 2–8)

Everything below is verifiable **right now, without credentials**, plus a 3-minute
operator runbook for the in-product paid investigation record. Written against the
Season II rules' verification flow (run it → check it → inspect it → break it →
reproduce it) and Section 8 evidence requirements.

## 1. What judges can verify immediately (no credentials)

| Check | How |
| --- | --- |
| Production is live | `https://nightshift-telegraph.vercel.app` (homepage HTTP 200; measured 1.9–2.6 s on Dec 2) |
| MCP server identity | `POST /api/mcp` with JSON-RPC `initialize` → HTTP 200, `serverInfo: nightshift 1.0.0` |
| Full tool surface | `POST /api/mcp` with `tools/list` → all 9 tools discoverable unauthenticated: `telegraph_list_intents`, `telegraph_list_miners`, `nightshift_list_minds`, `nightshift_get_mind_coverage`, `nightshift_create_free_investigation`, `nightshift_request_intelligence`, `nightshift_get_task`, `nightshift_get_task_evidence`, `nightshift_verify_task` |
| Telegram surface | `https://nightshift-telegraph.vercel.app/telegram` → Mini App bootstrap HTTP 200 (Phase 1: initData HMAC validation, wallet linking + roles, discovery commands, buyer notifications; payments stay on Base ACP escrow, not Stars) |

Free investigation creation (`nightshift_create_free_investigation`) runs the
pre-flight path: it checks the live Telegraph route and offer without paying —
availability and price, with explicit gaps. That alone demonstrates the
network integration before any spend.

## 2. Cross-track evidence chain (all committed Dec 2, publicly re-derivable)

The three entries form one verifiable loop: **miners serve → evaluator measures →
app consumes**, with receipts at every hop.

- **CORPTRACE (Miners track)** — 18 miners registered on-chain (ids 6226–6302).
  Measured score receipts published from the node registry (epochs 100–102):
  [`onchaindc/CORPTRACE` commit `b368127`](https://github.com/onchaindc/CORPTRACE/commit/b368127)
  — `scores/SCORE_RECEIPTS.md` + raw per-intent registry snapshots. Strong lanes
  published next to weak lanes (fx-convert 1.0 rank 5/28; ssl 1.0; academic 0.97
  rank 2/21; weather 0.94; cve 0.13; tvl 0.04 …). Nothing self-reported.
- **TALLYMARK (Evaluators track)** — independent paid benchmark of the three
  top-ranked incumbents on `CORPORATE_REGISTRY_LOOKUP_GENERAL` (epoch-102 ranks
  1–3): 53 successful x402 asks, $0.53 spend, every request outcome retained with
  response hashes and payment receipts:
  [`onchaindc/tallymark` commit `36fe8d1`](https://github.com/onchaindc/tallymark/commit/36fe8d1)
  — `reports/runs/LEADERBOARD-2026-12-02.md`. Measured accuracy 0.17–0.22 /
  overall 0.15–0.19 under independent reference data vs the incumbents' own epoch
  scores of 0.88–0.93 — the divergence is published with its input-mode caveat,
  not hidden.
- **NIGHTSHIFT (Apps & Agents track)** — the workspace that consumes the network:
  Deal Desk (4 workflows), Explorer, Terminal (approve → x402 execute → receipt),
  Enterprise Intelligence, Agent Commerce / ACP Buyer Desk, Minds, Activity with
  access levels. 965 tests / 89 files green; all commits on `main` and pushed.

## 3. Operator runbook: the in-product paid investigation record (~3 minutes)

Produces the one artifact judges cannot generate themselves: a real paid run
inside the product, with its receipts and verdict. Requires the operator API
token (`NIGHTSHIFT_API_TOKEN`) and the funded wallet already wired in production.

1. **Create + pre-flight (free):**
   `POST /api/mcp` → `nightshift_create_free_investigation` with a real subject
   (e.g., a UK company by registration number). Record: the investigation id,
   the discovered intents, the live offer and price.
2. **Approve + execute (paid):** approve the run (the desk records the approved
   offer and spend ceiling before the wallet signs), then run the paid ask via
   `nightshift_request_intelligence`. The task id persists.
3. **Inspect:** `nightshift_get_task` → status and cost;
   `nightshift_get_task_evidence` → evidence items with provenance classes;
   `nightshift_verify_task` → the verification outcome.
4. **Record:** screen-record steps 1–3 (2–5 min, per the submission's demo
   format): problem → Telegraph request → intelligence + provider evidence →
   observed cost → completed result. Keep the JSON outputs of steps 2–3 as the
   receipt evidence.
5. **Break it (reviewers' failure case):** repeat step 2 with an unreachable
   subject — the desk must show the refusal reason and the remedy card, never a
   bare error.

## 4. Known issues, stated plainly (rules Section 5.5: accurate claims)

- One recurring buyer-facing report: a verification succeeds, then the same
  error reappears. Evidence from the Dec 2 measurement below points at
  **facilitator-side settlement flakiness**, not signature/session failure:
  the node itself answered "payment was verified but could not be settled —
  this is usually the facilitator, not your signature … unexpected_settle_error"
  during TALLYMARK's supplementary probe (6/6 while the main run had settled
  53/57 minutes earlier). The desk's remedy cards and surfaced refusal reasons
  are already the right UX for this; the remaining work is retry-with-backoff
  telemetry so these events are countable in-product.
- Buyer Desk first-load latency: improved in the performance sweep
  (`d51e99e`: one round-trip fewer on overview, 30 s staleTimes cache, loading
  shells); further profiling pending.
- Telegram Phase 2 (beyond discovery + notifications) not started.

## 5. Submission checklist gaps (fix before the form is finalized)

- Confirm `github.com/onchaindc` has starred
  [`telegraphprotocol/bounties`](https://github.com/telegraphprotocol/bounties) —
  required for every track (rules Section 5.6). Verification from the sandbox
  was rate-limited (HTTP 403), so this needs a manual look.
- Section 6 growth points (20/100): three original updates on separate dates,
  one tutorial/walkthrough explaining Telegraph's role, and evidence of an
  independent developer reproducing a request. The TALLYMARK leaderboard and
  CORPTRACE receipts are citable as technical content; a short walkthrough
  post tying the three tracks together is the missing piece.
