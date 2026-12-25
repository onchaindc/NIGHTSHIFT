"use client";

/**
 * /doctor — one input (a miner id or slug), one run, six checks rendered as a
 * report card with the raw JSON alongside. Free checks by default; the $0.01
 * paid ask (with receipt) is opt-in per run.
 */

import { useState } from "react";

import type { DoctorReport } from "@/lib/doctor";

const STATUS_STYLE: Record<string, string> = {
  pass: "bg-teal-900/40 text-teal border-teal-700",
  warn: "bg-amber-900/30 text-amber-300 border-amber-700",
  fail: "bg-red-900/30 text-red-300 border-red-700",
  skip: "bg-slate-800/60 text-slate-400 border-slate-700",
};

const GRADE_STYLE: Record<string, string> = {
  A: "text-teal",
  B: "text-amber-300",
  C: "text-amber-400",
  D: "text-red-300",
  F: "text-red-400",
};

export default function DoctorPage() {
  const [miner, setMiner] = useState("6227");
  const [paid, setPaid] = useState(false);
  const [report, setReport] = useState<DoctorReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  async function run() {
    setRunning(true);
    setError(null);
    setReport(null);
    try {
      const res = await fetch("/api/doctor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ miner, paid }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(`${res.status}: ${body.error ?? "run failed"}${body.eligible ? ` — try: ${body.eligible.slice(0, 6).join(", ")}` : ""}`);
      } else {
        setReport(body as DoctorReport);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <p className="x-label mb-2">Doctor · MVP</p>
      <h1 className="mb-2 text-2xl font-semibold text-ink">Miner health check</h1>
      <p className="mb-6 text-sm text-slate-400">
        One miner id or slug → six checks: contract fields, five phrasings, honest unknown, source + date,
        latency + CORS, and (opt-in) one $0.01 Telegraph ask with its receipt. Rate-limited and capped.
      </p>

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <input
          value={miner}
          onChange={(e) => setMiner(e.target.value)}
          placeholder="miner id or slug — e.g. 6227"
          className="w-64 rounded border border-edge bg-slate-900/60 px-3 py-2 text-sm text-ink outline-none focus:border-teal-600"
        />
        <label className="flex items-center gap-2 text-sm text-slate-400">
          <input type="checkbox" checked={paid} onChange={(e) => setPaid(e.target.checked)} className="accent-teal-600" />
          include the $0.01 paid ask (capped)
        </label>
        <button
          onClick={run}
          disabled={running || !miner.trim()}
          className="rounded border border-teal-700 bg-teal-900/40 px-4 py-2 text-sm text-teal hover:bg-teal-900/70 disabled:opacity-40"
        >
          {running ? "Running…" : "Run doctor"}
        </button>
      </div>

      {error && <p className="mb-4 rounded border border-red-700 bg-red-900/30 px-3 py-2 text-sm text-red-300">{error}</p>}

      {report && (
        <div>
          <div className="mb-4 flex flex-wrap items-baseline gap-4">
            <span className="text-3xl font-bold">
              <span className={GRADE_STYLE[report.grade] ?? "text-ink"}>{report.grade}</span>
            </span>
            <span className="text-sm text-ink">
              {report.slug ?? report.input} <span className="text-slate-500">#{report.miner_id ?? "?"} · {report.intent ?? "?"}</span>
            </span>
            <span className="text-sm text-slate-500">ran {report.ran_at}</span>
            <span className={`rounded border px-2 py-0.5 text-xs ${STATUS_STYLE[report.verdict]}`}>{report.verdict}</span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {report.checks.map((c) => (
              <div key={c.id} className={`rounded border px-3 py-2 ${STATUS_STYLE[c.status]}`}>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">{c.label}</span>
                  <span className="text-xs uppercase tracking-wide">{c.status}</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed opacity-90">{c.detail}</p>
              </div>
            ))}
            {report.paid_ask && (
              <div className={`rounded border px-3 py-2 ${STATUS_STYLE[report.paid_ask.status]}`}>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">$0.01 Telegraph ask</span>
                  <span className="text-xs uppercase tracking-wide">{report.paid_ask.status}</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed opacity-90">{report.paid_ask.detail}</p>
              </div>
            )}
          </div>

          <details className="mt-6">
            <summary className="cursor-pointer text-sm text-teal">Raw JSON</summary>
            <pre className="mt-2 max-h-96 overflow-auto rounded border border-edge bg-slate-900/60 p-3 text-xs text-slate-300">
              {JSON.stringify(report, null, 2)}
            </pre>
          </details>
        </div>
      )}
    </div>
  );
}
