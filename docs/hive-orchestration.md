# Beehive — orchestration layer for parallel agents

The orchestration layer ("beehive") takes one plain question, assigns it to a
small team of real NIGHTSHIFT miners as parallel agents, collects their
answers, and ships each with its receipt. Deep verification (LLM judge) is
opt-in. Every piece is honest: no invented agents, no guessed answers, no
spend without approval.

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
  - Deep verification is opt-in: by default a free run ships each answer with
    its receipt (signal hash) and is re-derivable; the LLM judge (Groq or
    Gemini when a key is set, otherwise the Praman Desk verifier) runs only
    when `NIGHTSHIFT_ASK_DEEP_VERIFY=1` (or `true`/`yes`/`on`) or the
    `deepVerify` option is set, because it adds cost without verifying
    subjective data. Set the variable in the Next.js server environment (not
    Convex); restart or redeploy after changing it.
  - When it runs, it sends the answered results to the independent verifier
    with the agent evidence and maps the verifier's own verdict to `verified`,
    `contradicted`, `hold`, or `unavailable` when the verifier cannot be
    reached. Never faked.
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
- The Overview page now renders the Hive directly (see step 4); `/hive`
  stays as a second route to the same view.

### Step 3 — Paid Telegraph agents (done, behind the approval gate)

- `POST /api/hive { question, paid: true }` (operator or signed-in wallet
  only; free runs stay open) plans paid agents **only** for intents no
  NIGHTSHIFT miner covers. The live miner catalog is ranked by score (same
  scorer as the explorer), our own fleet is excluded, and each top candidate
  gets an **unpaid** probe whose 402 challenge sets the real price. An intent
  that cannot be priced is reported as skipped, never given an invented price.
- The priced plan becomes an engine task (`createHivePaidTask`): one
  `hive_paid_ask` step per agent plus a `hive_report` step, with the spend
  limit equal to the sum of the live offers and `requiresApproval: true`.
  Nothing is signed at planning time. The run parks at
  `awaiting_approval` with the free agents' results and the gate details.
- Approval uses the existing gate: `POST /api/tasks/:id/action`
  (`approve`/`reject`) or the Approvals console. Rejecting marks the run
  `rejected` and spends $0. Approving lets the engine run the paid steps
  (`paid-execute.ts`), which call `executeAsk` pinned to the planned miner
  with the approved offer and rail set (drift-checked against the live
  challenge), book the receipt cost in the task's spend ledger, and call
  `verifySignal` (keccak re-derivation over the node's recorded payload).
- A paid answer counts as a fact only when the signal re-derives. A delivered
  answer whose signal does not match is recorded as `unverified`, kept out of
  the verifier's input, and shown as unverified in the dashboard. The final
  `hive_report` step reconciles the ledger against the approved ceiling and
  runs the independent verifier over the counted answers only when deep
  verification is enabled (opt-in); otherwise it records `not_run`. The task
  completes or fails honestly either way.
- **Treasury Mode works for the Hive too**: `POST /api/hive { paid: true }`
  passes the shared `paidRunGate`. Under Treasury Mode the gate returns a
  treasury grant (no wallet or sign-in needed, counted per caller and against
  the daily cap); `createHivePaidTask` receives the grant, the engine creates
  the task as sponsored (`requiresApproval: false`, `funding: "treasury"`),
  and `runHive` starts it with `sponsored: true` — the paid asks run right away
  in the background and the report step finishes the run. Under user-funded
  payments the same plan still parks at the human approval gate.
- The Hive dashboard has an opt-in checkbox for paid agents, shows the
  approval panel (each ask, its miner, score and live price, total ceiling)
  with Approve / Reject actions calling the existing gate, and renders paid
  agents with signal hash, keccak result, receipt cost and unverified state.

### Step 4 — Hive-only Overview, live flow and answer brief (done)

- **Overview is the Hive only** (`src/app/(explorer)/overview/page.tsx`).
  The old “What do you need done?” task card, playbook chips, plan card,
  spend/watch/needs-attention rail and footer directory links are removed;
  the deleted components are `src/components/overview/work-today.tsx` and
  `src/components/overview/overview-rail.tsx`. `/hive` renders the same view.
- **Copy**: the header is now plain and technical — “One question. Several
  miners. One answer, with receipts.” — with no “team of miners” or “fans out”
  wording.
- **Multi-part planning** (`src/lib/hive/plan.ts`): a shared place named in
  the question (“in Nigeria”) is carried into follow-up clauses that lack a
  place (“what is the temperature?”), a “will it rain today” clause is asked
  of the forecast miner as a forward 24-hour window, and a clause that asks
  for a judgement from the other answers (“Do you think this temperature will
  make it rain?”) is kept as an `assessment` for the brief instead of being
  dropped or given to a miner that does not answer it.
- **Live flow graph** (`src/components/hive/hive-dashboard.tsx`): an SVG
  graph of question → miners → verifier. Active edges show moving dashes and
  travelling packets, active nodes pulse, answered checks turn the edges
  solid, and the verifier node fires last. It is responsive (horizontal on
  wide screens, vertical on narrow ones) and respects reduced motion.
- **Answer brief** (`buildHiveBrief` in `src/lib/hive/brief.ts`, re-exported
  from `run.ts`, stored on each run): one line per check and per judgement
  clause. Claim status comes only from the independent verifier: `agree` when
  it verified the combined answer, `conflict` when it contradicted, `unknown`
  otherwise. A judgement clause is always `unknown` because no miner answered
  it. When the live answers carry a rain probability and a temperature, a
  judgement clause about rain gets a short derived reading of those numbers,
  marked `derived: true` in the brief and labelled “derived · not
  verifier-approved” in the UI. The Praman Desk verifier is reachable live (it
  holds free-text answers with `HOLD_FOR_MISSING_EVIDENCE`), and the UI shows
  that verdict verbatim.
- **Minimal first screen**: the masthead, composer, live flow and brief are
  an open layout without stacked cards; the flow draws the question, miners
  and verifier as circles and lines (not boxes). Recent runs sit in a slim
  rail, and “How it runs” is a collapsed disclosure.

### Step 5 — Hardening

- Concurrency and per-agent timeouts tuned for production; retry policy for
  transient node failures.
- Serverless-safe continuation and progress streaming for paid runs (free
  runs already persist progress snapshots; paid runs update the stored run at
  every paid step inside the engine's background execution).
