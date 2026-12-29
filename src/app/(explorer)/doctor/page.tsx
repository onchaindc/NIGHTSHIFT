"use client";

/**
 * /doctor — one input (a miner id or slug), one run, six checks rendered as a
 * report card with the raw JSON alongside. Free checks by default; the $0.01
 * paid ask (with receipt) is opt-in per run.
 */

import { useRef, useState } from "react";
import { ArrowRight, Braces, CircleAlert, LoaderCircle, Stethoscope } from "lucide-react";

import type { DoctorReport } from "@/lib/doctor";
import { isValidDoctorMinerRef, MAX_DOCTOR_MINER_CHARS } from "@/lib/input-guard";

/* Status tones use the design system's shared tag classes (defined in
 * globals.css) so warn/fail stay theme-aware and readable in both themes. */
const STATUS_TAG: Record<string, string> = {
  pass: "x-tag x-tag-teal",
  warn: "x-tag x-tag-amber",
  fail: "x-tag x-tag-risk",
  skip: "x-tag x-tag-muted",
};

const STATUS_BAR: Record<string, string> = {
  pass: "bg-teal",
  warn: "bg-amber",
  fail: "bg-risk",
  skip: "bg-edge-strong",
};

const GRADE_STYLE: Record<string, string> = {
  A: "text-teal",
  B: "text-warn-ink",
  C: "text-warn-ink",
  D: "text-risk",
  F: "text-risk",
};

type CheckRow = { id: string; label: string; status: string; detail: string };

export default function DoctorPage() {
  const [miner, setMiner] = useState("6227");
  const [paid, setPaid] = useState(false);
  const [report, setReport] = useState<DoctorReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);

  async function run() {
    if (runningRef.current) return;
    const value = miner.trim();
    if (!value) return;
    if (value.length > MAX_DOCTOR_MINER_CHARS) {
      setError(`That miner id or slug is too long (${value.length} characters). Keep it to ${MAX_DOCTOR_MINER_CHARS} characters or fewer.`);
      return;
    }
    if (!isValidDoctorMinerRef(value)) {
      setError("Use a miner id (numbers) or slug (letters, numbers, hyphens), e.g. 6227 or nightshift-cve.");
      return;
    }
    runningRef.current = true;
    setRunning(true);
    setError(null);
    setReport(null);
    try {
      const res = await fetch("/api/doctor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ miner: value, paid }),
      });
      const body = (await res.json().catch(() => null)) as (DoctorReport & { error?: string; eligible?: string[] }) | null;
      if (!res.ok) {
        setError(`${res.status}: ${body?.error ?? "run failed"}${body?.eligible ? ` — try: ${body.eligible.slice(0, 6).join(", ")}` : ""}`);
      } else if (!body) {
        setError("The doctor service returned an answer that could not be read. Try again.");
      } else {
        setReport(body as DoctorReport);
      }
    } catch {
      setError("Could not reach the doctor service. Check your connection and try again.");
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }

  const checks: CheckRow[] = report
    ? [
        ...report.checks,
        ...(report.paid_ask
          ? [
              {
                id: "paid_ask",
                label: "$0.01 Telegraph ask",
                status: report.paid_ask.status,
                detail: report.paid_ask.detail,
              },
            ]
          : []),
      ]
    : [];

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
      <header className="max-w-[62ch]">
        <p className="x-eyebrow">Doctor</p>
        <h1 className="x-display-1 mt-3 text-ink">Miner health check.</h1>
        <p className="mt-4 text-[14px] leading-relaxed text-ink-soft">
          One miner id or slug → six checks: contract fields, five phrasings, honest unknown, source + date,
          latency + CORS, and (opt-in) one $0.01 Telegraph ask with its receipt. Rate-limited and capped.
        </p>
      </header>

      {/* Run panel: one field, one opt-in, one action. */}
      <section aria-label="Run the doctor" className="x-card mt-8 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge px-4 py-3 sm:px-5">
          <p className="flex items-center gap-2 text-[12px] font-semibold text-ink">
            <Stethoscope size={14} aria-hidden className="text-teal" />
            Run a check
          </p>
          <span className="x-tag x-tag-muted">free by default · paid capped</span>
        </div>

        <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:px-5">
          <label className="min-w-0 flex-1">
            <span className="sr-only">Miner id or slug</span>
            <input
              value={miner}
              onChange={(e) => setMiner(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !running && miner.trim()) void run();
              }}
              placeholder="miner id or slug — e.g. 6227"
              className="x-input w-full tabular"
            />
          </label>

          <label className="inline-flex cursor-pointer select-none items-center gap-2.5 text-[12.5px] text-ink-soft">
            <input
              type="checkbox"
              checked={paid}
              onChange={(e) => setPaid(e.target.checked)}
              className="size-4 rounded-[4px] border-edge accent-teal"
            />
            <span>
              include the $0.01 paid ask <span className="text-ink-faint">(capped)</span>
            </span>
          </label>

          <button
            onClick={run}
            disabled={running || !miner.trim()}
            className="btn-primary shrink-0 disabled:cursor-not-allowed"
          >
            {running ? (
              <>
                <LoaderCircle size={14} aria-hidden className="motion-safe:animate-spin" />
                Running…
              </>
            ) : (
              <>
                Run doctor
                <ArrowRight size={14} aria-hidden />
              </>
            )}
          </button>
        </div>
      </section>

      {error && (
        <p
          role="alert"
          className="mt-4 flex items-start gap-2 rounded-[10px] border border-risk/35 bg-risk/5 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-risk"
        >
          <CircleAlert size={14} aria-hidden className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      )}

      {report && (
        <section aria-label="Report card" className="x-settle mt-8">
          {/* Report header: the grade, the subject, the verdict. */}
          <div className="x-card overflow-hidden">
            <div className="grid gap-5 px-5 py-5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center sm:gap-6 sm:px-6">
              <div className="flex items-center gap-4">
                <span
                  className={`x-serif grid size-[68px] shrink-0 place-items-center rounded-[14px] border border-edge bg-panel-2 text-[42px] leading-none ${
                    GRADE_STYLE[report.grade] ?? "text-ink"
                  }`}
                  aria-label={`Grade ${report.grade}`}
                >
                  {report.grade}
                </span>
                <div className="sm:hidden">
                  <p className="x-label">Grade</p>
                  <p className="mt-0.5 text-[13px] font-medium text-ink">Miner check</p>
                </div>
              </div>

              <div className="min-w-0">
                <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="text-[19px] font-semibold leading-tight tracking-[-0.01em] text-ink">
                    {report.slug ?? report.input}
                  </span>
                  <span className="tabular text-[12px] text-ink-faint">
                    #{report.miner_id ?? "?"} · {report.intent ?? "?"}
                  </span>
                </p>
                <p className="tabular mt-1 text-[11.5px] text-ink-faint">ran {report.ran_at}</p>
              </div>

              <span className={`justify-self-start sm:justify-self-end ${STATUS_TAG[report.verdict] ?? "x-tag"}`}>
                <span aria-hidden className={`x-dot ${STATUS_BAR[report.verdict] ?? "bg-edge-strong"}`} />
                {report.verdict}
              </span>
            </div>

            {/* Checks: one clean list inside the card, status on a hairline rail. */}
            <ul className="border-t border-edge">
              {checks.map((c) => (
                <li
                  key={c.id}
                  className="relative grid gap-1.5 border-b border-edge px-5 py-3.5 last:border-b-0 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)_auto] sm:items-baseline sm:gap-4 sm:px-6"
                >
                  <span
                    aria-hidden
                    className={`absolute inset-y-0 left-0 w-[2px] ${STATUS_BAR[c.status] ?? "bg-edge"}`}
                  />
                  <span className="text-[13.5px] font-medium text-ink">{c.label}</span>
                  <span className="text-[12px] leading-relaxed text-ink-soft">{c.detail}</span>
                  <span className={`justify-self-start sm:justify-self-end ${STATUS_TAG[c.status] ?? "x-tag"}`}>
                    <span aria-hidden className={`x-dot ${STATUS_BAR[c.status] ?? "bg-edge-strong"}`} />
                    {c.status}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {/* Raw evidence, collapsed. */}
          <details className="group mt-4 overflow-hidden rounded-[12px] border border-edge bg-panel">
            <summary className="flex cursor-pointer items-center justify-between gap-2 px-4 py-3 text-[12.5px] text-ink-soft transition-colors hover:text-ink sm:px-5">
              <span className="inline-flex items-center gap-2">
                <Braces size={13} aria-hidden className="text-ink-faint" />
                Raw JSON
              </span>
              <span aria-hidden className="x-chev" />
            </summary>
            <pre className="max-h-96 overflow-auto border-t border-edge bg-panel-2 p-4 text-[11.5px] leading-relaxed text-ink-soft">
              {JSON.stringify(report, null, 2)}
            </pre>
          </details>
        </section>
      )}
    </div>
  );
}
