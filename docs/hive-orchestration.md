# Beehive — orchestration layer for parallel agents

The orchestration layer ("beehive") takes one plain question, assigns it to a
small team of real NIGHTSHIFT miners as parallel agents, collects their
answers, then has an independent verifier check the combined output. Every
piece is honest: no invented agents, no guessed answers, no spend without
approval.

## Steps

### Step 1 — Core orchestration (this step, built)

- **Planner** (`src/lib/hive/plan.ts`)
  - Reads the live intent registry and matches the question (and its clauses)
    to canonical intents using the same matcher the overview uses.
  - Assigns **only** NIGHTSHIFT fleet miners that declare a matched intent.
  - Team size target: **1–2 agents for a simple task**, **3–4 for a harder
    task** (multi-intent, comparison/analysis wording, long question, or
    several questions).
  - The target is a ceiling. If fewer real miners serve the intents, the team
    is smaller; intents with no free NIGHTSHIFT miner are listed as
    `uncovered` (they would need a paid Telegraph ask).
  - No live intent match → an honest `unavailable` plan. No agent is invented.
- **Runner** (`src/lib/hive/run.ts`)
  - Calls every planned agent in parallel against its `/api/miner/*` endpoint
    (free, keyless, $0).
  - Records each outcome as `answered`, `refused` or `unavailable` with the
    miner's own verdict, answer, latency and raw JSON.
- **Verifier** (`src/lib/hive/run.ts`)
  - Sends the answered results to the independent, keyless Praman Desk
    verifier (`verifyOutputWithPraman`) with the agent evidence.
  - Maps the verifier's own verdict to `verified`, `contradicted`, `hold`,
    or `unavailable` when the verifier cannot be reached. Never faked.
- **Store** (`src/lib/hive/run.ts`)
  - Persists runs in the app's named-document store (newest first, bounded to
    50).
- **API** (`src/app/api/hive/route.ts`)
  - `POST { question }` → plan, run, verify, store, return the run.
  - `GET` → recent runs; `GET ?id=` → one run.
  - Free only: `spendUsdCents` is always 0.

### Step 2 — Live dashboard view (done)

- `/hive` page (`src/app/(explorer)/hive/page.tsx`) with the client view
  `src/components/hive/hive-dashboard.tsx`.
- Ask a question, then watch the run live: planned agents, each agent moving
  through pending → running → answered / refused / unavailable, then the
  verifier result. Recent runs are listed and can be re-opened.
- Live progress is real: `runHive` emits a snapshot at every state change and
  `POST /api/hive` stores each one, so `GET /api/hive` (polled every second)
  returns in-flight runs with current agent states.
- Linked from the Overview footer “OPEN” cards (`/hive`).

### Step 3 — Paid Telegraph agents (gated)

- For intents no NIGHTSHIFT miner serves, plan external Telegraph miners from
  the live catalog (ranked by score) as a **paid** team.
- Must go through the existing approval gate and spend ledger; never spends
  without explicit approval.
- Verify paid answers against the node signal (keccak re-derivation) before
  they count as facts.

### Step 4 — Hardening

- Concurrency and per-agent timeouts tuned for production; retry policy for
  transient node failures.
- Persist/stream progress events so a run stays visible after the request
  returns (serverless-safe continuation, like the engine's `after()` pattern).
