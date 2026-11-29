// Round-2 scoring runs for NIGHTSHIFT's Telegraph leaderboard — ready to
// execute the moment the payment wallet is back in the environment.
//
// What it does, in order, and what it refuses to do:
//   0. Reads the node's ledger account for the payment wallet (available /
//      balance / unbilled — the exact breakdown the client now renders after
//      the escrow fix). If the key is missing or available escrow is 0 it
//      STOPS with the real reason instead of looping "add funds" failures
//      at the node — the exact anti-pattern Task B removed from the UI.
//   1. Runs the stock ask at 100x the 3-cent base budget (override: argv).
//   2. Runs the crypto ask the same way.
//   3. Rate-limit probe: 6 rapid UNPAID posts to /engine/v1/ask — no payment
//      is ever completed, so this documents the node's rate limiting with
//      zero escrow spent.
//   4. Verifies every paid answer independently via lookupSignal.
//   5. Writes round2-results.json and prints leaderboard-ready rows.
//
// Scores are only ever computed from the node's own receipts and recorded
// verification — nothing here invents a number.
//
// Run: npx tsx scripts/run-round2.ts ["stock query"] ["crypto query"] [budget_cents]
import { privateKeyToAccount } from "viem/accounts";

import { askAuto, lookupSignal, telegraphNodeUrl } from "@/lib/telegraph/client";
import { fetchEscrowAccount, formatMicroUsd } from "@/lib/telegraph/ledger";

const BASE_BUDGET_CENTS = 3; // the node-priced base this run multiplies
const MULT = 100;
const budgetCents = Number(process.argv[4] ?? BASE_BUDGET_CENTS * MULT);

const stockQuery = process.argv[2] ?? "What is the current stock price of Apple (AAPL) in USD?";
const cryptoQuery = process.argv[3] ?? "What is the current USD price of Bitcoin (BTC)?";

console.log(`budget ceiling: ${budgetCents} cents (base ${BASE_BUDGET_CENTS}c x ${MULT}); actual spend is node-priced per challenge`);

// --- Step 0: wallet readiness, straight from the node -----------------------
const key = process.env.TELEGRAPH_EVM_PRIVATE_KEY as `0x${string}` | undefined;
if (!key) {
  console.log("STOP: TELEGRAPH_EVM_PRIVATE_KEY is not set — put it in .env.local (server-side only, never committed) and re-run.");
  process.exit(2);
}
const address = privateKeyToAccount(key).address;
const ledger = await fetchEscrowAccount(telegraphNodeUrl(), address);
console.log("ledger for", address, ":", JSON.stringify({
  available_usd: formatMicroUsd(ledger?.available ?? null),
  balance_usd: formatMicroUsd(ledger?.balance ?? null),
  unbilled_hold_usd: formatMicroUsd(ledger?.unbilled ?? null),
}));
if (!ledger || ledger.available === null || ledger.available <= 0n) {
  console.log("STOP: available escrow is 0 (or the node is unreachable). Delivered-but-unsettled answers sit in the unbilled hold until the node settles them; top up or wait for settlement, then re-run. No ask will be attempted.");
  process.exit(3);
}

type Row = {
  run: string; query: string; signal_hash: string | null; miner: string | null;
  cost_usd: number | null; receipted: boolean; node_verified: boolean | null;
  answer_excerpt: string; status: string;
};
const rows: Row[] = [];

// --- Steps 1-2: the paid asks -----------------------------------------------
for (const [name, query] of [["stock-100x", stockQuery], ["crypto-100x", cryptoQuery]] as const) {
  try {
    const ask = await askAuto({ query, remainingBudgetUsdCents: budgetCents });
    let verified: boolean | null = null;
    try {
      const signal = await lookupSignal(ask.signalHash ?? "");
      verified = (signal.verification as { verified?: boolean } | undefined)?.verified ?? null;
    } catch { verified = null; }
    rows.push({
      run: name, query, signal_hash: ask.signalHash ?? null,
      miner: ask.minerName ?? ask.minerId ?? null, cost_usd: ask.costUsd ?? null,
      receipted: Boolean(ask.receipt), node_verified: verified,
      answer_excerpt: JSON.stringify(ask.answer).slice(0, 160), status: "answered",
    });
  } catch (err) {
    rows.push({ run: name, query, signal_hash: null, miner: null, cost_usd: null,
      receipted: false, node_verified: null, answer_excerpt: "",
      status: `failed: ${(err as Error).message.slice(0, 120)}` });
  }
}

// --- Step 3: unpaid rate-limit probe (never pays) ----------------------------
const probeStatuses: number[] = [];
for (let i = 0; i < 6; i++) {
  try {
    const res = await fetch(`${telegraphNodeUrl()}/engine/v1/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "rate-limit probe", remaining_budget_usd_cents: 1 }),
      signal: AbortSignal.timeout(15_000),
    });
    probeStatuses.push(res.status);
    if (res.status === 429) break; // rate-limited: probe done
  } catch { probeStatuses.push(0); }
}
console.log("rate-limit probe (unpaid) statuses:", probeStatuses.join(" -> "));

// --- Step 4: persist ----------------------------------------------------------
const out = {
  generated_at: new Date().toISOString(),
  budget_ceiling_usd_cents: budgetCents,
  wallet_address: address,
  ledger_at_start: ledger
    ? { available: ledger.available?.toString() ?? null, balance: ledger.balance?.toString() ?? null, unbilled: ledger.unbilled?.toString() ?? null }
    : null,
  runs: rows,
  rate_limit_probe_statuses: probeStatuses,
  scoring_rule: "answered + receipted + node-verified only; no invented numeric scores",
};
const outPath = "/home/z/my-project/download/round2-results.json";
const { writeFileSync } = await import("node:fs");
writeFileSync(outPath, JSON.stringify(out, null, 2));
console.log("results written:", outPath);
for (const r of rows) console.log(`${r.run}: ${r.status} | miner=${r.miner} | cost=${r.cost_usd} | receipted=${r.receipted} | verified=${r.node_verified}`);
