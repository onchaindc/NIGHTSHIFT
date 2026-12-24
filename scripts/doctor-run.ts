/**
 * Doctor fleet run — bun scripts/doctor-run.ts [--base URL] [--miner slug|id]
 * [--paid] [--json out.json]. Runs the six-check doctor against the fleet
 * (free checks 1–5 by default; --paid adds the one capped $0.01 ask).
 *
 *   bun scripts/doctor-run.ts
 */

import { writeFileSync } from "node:fs";

import { askAuto, paidCredentialsConfigured } from "../src/lib/telegraph/client";
import { NIGHTSHIFT_MINERS } from "../src/lib/miner-activity";
import { runDoctor, type DoctorIo, type DoctorReport } from "../src/lib/doctor";

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const BASE = arg("--base") ?? "https://nightshift-telegraph.vercel.app";
const onlyMiner = arg("--miner");
const paid = argv.includes("--paid");
const jsonOut = arg("--json");
/** Milliseconds between miners — a sweep of 18 miners × 7 reads will trip the
 *  app's burst limiter without pacing (the 2026-12-24 sweep 403'd from miner
 *  12 on). Default 750ms; use --pace 4000 for a full gentle sweep. */
const pace = Number(arg("--pace") ?? 750);
/** --quick: sample + unknown probe only (2 reads/miner) — a full 7-read sweep
 *  of 18 miners trips the app's burst limiter (~80 reads/penalty window). */
const quick = argv.includes("--quick");

const io: DoctorIo = {
  fetchJson: async (url, timeoutMs = 20_000, headers) => {
    const res = await fetch(url, { headers: { Accept: "application/json", ...(headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body, headers: Object.fromEntries(res.headers.entries()) };
  },
  paidAsk: paidCredentialsConfigured() && paid
    ? async (query, budgetUsdCents) => {
        const a = await askAuto({ query, remainingBudgetUsdCents: budgetUsdCents });
        return {
          costUsd: a.costUsd,
          receiptHash: a.receipt?.receipt_hash ?? null,
          rail: a.receipt?.rail ?? null,
          amountUusdc: a.receipt?.amount_uusdc ?? null,
          servingMiner: a.minerId ?? null,
          signalHash: a.signalHash,
        };
      }
    : undefined,
};

const targets = NIGHTSHIFT_MINERS.filter((m) => (onlyMiner ? m.slug === onlyMiner || String(m.minerId) === onlyMiner : true));
const reports: DoctorReport[] = [];


for (const m of targets) {
  if (pace > 0) await new Promise((resolve) => setTimeout(resolve, pace));
  const input = String(m.minerId);
  try {
    const r = await runDoctor(input, io, { base: BASE, paid, quick });
    reports.push(r);
    const line = r.checks.map((c) => `${c.status[0].toUpperCase()}`).join("");
    console.log(`${r.grade}  ${String(r.miner_id).padEnd(5)} ${r.slug?.padEnd(22)} [${line}] ${r.checks.filter((c) => c.status !== "pass").map((c) => `${c.id}:${c.status}`).join(" ") || "all pass"}`);
  } catch (err) {
    console.log(`?  ${input.padEnd(5)} ${m.slug.padEnd(22)} ERROR ${err instanceof Error ? err.message : String(err)}`);
  }
}

if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify(reports, null, 1));
  console.log(`\nwrote ${jsonOut}`);
}
console.log(`\n${reports.length}/${targets.length} miners checked · base ${BASE}${paid ? " · paid ask included" : ""}`);
