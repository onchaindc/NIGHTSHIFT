"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowRight, Bookmark, CircleAlert, FlaskConical, Loader2, Play, ShieldCheck } from "lucide-react";

import { DeskForm } from "@/components/desk/desk-form";
import { describeDeskWorkflow } from "@/lib/desk/workflows";
import type { DeskWorkflowSummary } from "@/lib/desk/workflows";

/**
 * Work today — the task-first Overview panel.
 *
 * The page used to open with network readiness and a gallery of live answers.
 * It now opens with the only question that matters to the person at the desk:
 * what do you need done? A task (typed or picked from a playbook) becomes a
 * plan preview — each line names the check, the miner that answers it and the
 * list price — and nothing is paid until the plan is run through the Desk's
 * approval gate. The dry run reads the fleet's own keyless endpoints, so it is
 * a real free check, not a mock; the honest simulation line stays explicit
 * that list price is not earnings.
 */

type PlanRow = {
  check: string;
  miner: string;
  intent: string;
  endpoint: string;
  priceCents: number;
};

type Playbook = {
  key: string;
  label: string;
  hint: string;
  task: string;
  rows: PlanRow[];
};

const PLAYBOOKS: Playbook[] = [
  {
    key: "vendor",
    label: "Vendor check",
    hint: "Domain · DNS · sanctions · registry · package CVE",
    task: "Check Acme Pty Ltd before we pay them",
    rows: [
      { check: "Domain fingerprint", miner: "nightshift-domain", intent: "URL_SAFE_GENERAL", endpoint: "/api/miner/domain", priceCents: 1 },
      { check: "DNS", miner: "nightshift-preflight", intent: "DNS_RECORD_LOOKUP_GENERAL", endpoint: "/api/miner/dns", priceCents: 1 },
      { check: "Sanctions + registry", miner: "nightshift-wallet · nightshift-registry", intent: "SANCTIONS_SCREENING_MATCH_GENERAL · CORPORATE_REGISTRY_LOOKUP_GENERAL", endpoint: "/api/miner/wallet", priceCents: 2 },
      { check: "Package CVE surface", miner: "nightshift-cve", intent: "CVE_LOOKUP_CVSS", endpoint: "/api/miner/cve", priceCents: 1 },
    ],
  },
  {
    key: "package",
    label: "Package pre-flight",
    hint: "Package risk · CVE surface",
    task: "Pre-flight lodash 4.17.0 before we ship it",
    rows: [
      { check: "Package risk", miner: "nightshift-package", intent: "PACKAGE_SUPPLY_RISK_CHECK", endpoint: "/api/miner/package", priceCents: 1 },
      { check: "CVE surface", miner: "nightshift-cve", intent: "CVE_LOOKUP_CVSS", endpoint: "/api/miner/cve", priceCents: 1 },
    ],
  },
  {
    key: "number",
    label: "Number check",
    hint: "Market data · crypto price",
    task: "Check the numbers behind our Aave position",
    rows: [
      { check: "Market data", miner: "nightshift-marketdata", intent: "FINANCIAL_DATA_GENERAL", endpoint: "/api/miner/marketdata", priceCents: 1 },
      { check: "Crypto price", miner: "nightshift-crypto", intent: "CRYPTO_PRICE_USD", endpoint: "/api/miner/crypto", priceCents: 1 },
    ],
  },
];

const PLAYBOOK_TO_WORKFLOW: Record<string, string> = {
  vendor: "counterparty_due_diligence",
  package: "asset_intelligence",
  number: "asset_intelligence",
};

type DryStatus = "confirm" | "conflict" | "unknown";

type DryResult = {
  check: string;
  status: DryStatus;
  note: string;
  miner: string;
};

const STATUS_TONE: Record<DryStatus, string> = {
  confirm: "border-teal/40 bg-teal/10 text-teal",
  conflict: "border-amber/40 bg-amber-soft text-amber-deep",
  unknown: "border-edge bg-panel-2 text-ink-soft",
};

function totalCents(rows: PlanRow[]): number {
  return rows.reduce((sum, row) => sum + row.priceCents, 0);
}

function usd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/** One free read of the fleet's own keyless endpoint for a plan row. */
async function dryRunRow(row: PlanRow, task: string): Promise<DryResult> {
  try {
    const res = await fetch(`${row.endpoint}?query=${encodeURIComponent(task)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return { check: row.check, status: "unknown", note: `HTTP ${res.status}`, miner: row.miner };
    const body = (await res.json()) as Record<string, unknown>;
    const conflicts = Array.isArray(body.conflicts) ? body.conflicts.length : 0;
    const disagreements = Array.isArray(body.disagreements) ? body.disagreements.length : 0;
    if (conflicts > 0 || disagreements > 0) {
      return { check: row.check, status: "conflict", note: `${conflicts + disagreements} disagreement(s)`, miner: row.miner };
    }
    const available = body.available === true;
    const verdict = typeof body.verdict === "string" ? body.verdict : "";
    if (available || verdict === "ok" || verdict === "quoted" || verdict === "answered") {
      return { check: row.check, status: "confirm", note: verdict || "answered", miner: row.miner };
    }
    return { check: row.check, status: "unknown", note: verdict || "no answer", miner: row.miner };
  } catch {
    return { check: row.check, status: "unknown", note: "no answer", miner: row.miner };
  }
}

export function WorkToday() {
  const [task, setTask] = useState(PLAYBOOKS[0].task);
  const [playbookKey, setPlaybookKey] = useState(PLAYBOOKS[0].key);
  const [dryResults, setDryResults] = useState<DryResult[] | null>(null);
  const [dryRunning, setDryRunning] = useState(false);
  const [saved, setSaved] = useState(false);
  const [killOn, setKillOn] = useState(false);
  const [spend, setSpend] = useState<{ spentCents?: number; capCents?: number | null; remainingCents?: number | null } | null>(null);
  const [runOpen, setRunOpen] = useState(false);
  const [runLoading, setRunLoading] = useState(false);

  const playbook = useMemo(() => PLAYBOOKS.find((p) => p.key === playbookKey) ?? PLAYBOOKS[0], [playbookKey]);
  const total = totalCents(playbook.rows);
  const monthly = total * 30;

  // The right rail's kill switch is device-local for v1; paid runs stay
  // blocked here until it is turned off.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const read = () => setKillOn(window.localStorage.getItem("nightshift.kill") === "1");
    read();
    window.addEventListener("nightshift:kill", read);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener("nightshift:kill", read);
      window.removeEventListener("storage", read);
    };
  }, []);

  // Shareable plan URLs: read plan + task from the query string on mount.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const plan = params.get("plan");
    const taskParam = params.get("task");
    if (plan && PLAYBOOKS.some((p) => p.key === plan)) {
      setPlaybookKey(plan);
      const pb = PLAYBOOKS.find((p) => p.key === plan);
      if (pb) setTask(taskParam ?? pb.task);
    } else if (taskParam) {
      setTask(taskParam);
    }
  }, []);

  // Budget impact: pull the standing spend so the plan preview can show the
  // remaining cap before anything is paid.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/spend/standing", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (!cancelled && body) setSpend(body as { spentCents?: number; capCents?: number | null; remainingCents?: number | null });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Keyboard shortcut: "/" focuses the task box.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (e.key === "/") {
        e.preventDefault();
        const el = document.querySelector<HTMLTextAreaElement>("textarea[aria-label='task-input']");
        el?.focus();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const pickPlaybook = useCallback((p: Playbook) => {
    setPlaybookKey(p.key);
    setTask(p.task);
    setDryResults(null);
    setSaved(false);
  }, []);

  const runDry = useCallback(async () => {
    if (dryRunning) return;
    setDryRunning(true);
    try {
      const results = await Promise.all(playbook.rows.map((row) => dryRunRow(row, task)));
      setDryResults(results);
    } finally {
      setDryRunning(false);
    }
  }, [dryRunning, playbook, task]);

  const saveWatch = useCallback(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem("nightshift.watchlist");
      const list = raw ? (JSON.parse(raw) as Array<Record<string, unknown>>) : [];
      list.unshift({ name: playbook.label, target: task, at: new Date().toISOString() });
      window.localStorage.setItem("nightshift.watchlist", JSON.stringify(list.slice(0, 12)));
      window.dispatchEvent(new Event("nightshift:watchlist"));
      setSaved(true);
    } catch {
      /* storage unavailable — the save is simply not confirmed */
    }
  }, [playbook.label, task]);

  const brief = useMemo(() => {
    if (!dryResults) return null;
    const confirm = dryResults.filter((r) => r.status === "confirm").length;
    const conflict = dryResults.filter((r) => r.status === "conflict").length;
    const unknown = dryResults.filter((r) => r.status === "unknown").length;
    return { confirm, conflict, unknown };
  }, [dryResults]);

  const runHref = `/desk/new?plan=${encodeURIComponent(playbook.key)}&task=${encodeURIComponent(task)}`;

  return (
    <section className="x-card min-w-0 p-5 sm:p-6">
      <p className="x-eyebrow">Work today</p>
      <h1 className="x-serif mt-2 text-[30px] leading-[1.05] tracking-[-0.02em] text-ink sm:text-[38px]">
        What do you need done?
      </h1>
      <p className="mt-2 max-w-[60ch] text-[13.5px] leading-relaxed text-ink-soft">
        Type a task. See the plan and the price before anything is paid — the preview is free, and the paid run stops
        at the Desk&apos;s approval gate.
      </p>

      <label className="mt-5 block">
        <span className="x-label">Task</span>
        <textarea
          value={task}
          onChange={(e) => {
            setTask(e.target.value);
            setDryResults(null);
            setSaved(false);
          }}
          rows={2}
          aria-label="task-input"
          placeholder="What do you need done?"
          className="mt-1.5 w-full rounded-lg border border-edge bg-panel-2 px-3 py-2 text-[14px] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-teal"
        />
      </label>

      <div className="mt-3 flex flex-wrap gap-2">
        {PLAYBOOKS.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => pickPlaybook(p)}
            className={`rounded-full border px-3 py-1.5 text-[11.5px] font-medium transition-colors ${
              playbookKey === p.key
                ? "border-amber/60 bg-amber-soft text-amber-deep"
                : "border-edge bg-panel-2 text-ink-soft hover:border-edge-strong hover:text-ink"
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-[11.5px] text-ink-faint">{playbook.hint}</p>

      {/* Plan preview — the free dry run */}
      <div className="mt-5 rounded-xl border border-edge bg-panel-2 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="x-label">Plan preview · dry run · nothing paid</p>
          <span className="tabular text-[10.5px] text-ink-faint">{playbook.rows.length} checks</span>
        </div>
        <ol className="mt-3 space-y-2">
          {playbook.rows.map((row, index) => (
            <li key={`${row.check}-${index}`} className="flex items-baseline justify-between gap-3 text-[12.5px]">
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="tabular w-4 shrink-0 text-[11px] text-ink-faint">{index + 1}</span>
                <span className="min-w-0">
                  <span className="font-medium text-ink">{row.check}</span>
                  <span className="block truncate text-[11px] text-ink-faint">
                    {row.miner} · {row.intent}
                  </span>
                </span>
              </span>
              <span className="tabular shrink-0 text-[12px] text-ink">{usd(row.priceCents)}</span>
            </li>
          ))}
        </ol>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-edge pt-3">
          <p className="text-[12px] text-ink-soft">
            Total cap <span className="tabular font-semibold text-ink">{usd(total)}</span>
            {spend && spend.remainingCents !== null && spend.remainingCents !== undefined ? (
              <span className="ml-2 text-ink-faint">
                · {usd(spend.remainingCents)} of your cap left
              </span>
            ) : null}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void runDry()}
              disabled={dryRunning}
              className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel px-3 py-1.5 text-[11.5px] font-medium text-ink-soft transition-colors hover:border-edge-strong hover:text-ink disabled:opacity-60"
            >
              {dryRunning ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <FlaskConical size={12} aria-hidden />}
              {dryRunning ? "Reading…" : "Dry run (free)"}
            </button>
            <button
              type="button"
              onClick={saveWatch}
              className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel px-3 py-1.5 text-[11.5px] font-medium text-ink-soft transition-colors hover:border-edge-strong hover:text-ink"
            >
              <Bookmark size={12} aria-hidden />
              {saved ? "Saved" : "Save as watch"}
            </button>
            {killOn ? (
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-[11.5px] font-semibold text-paper">
                <CircleAlert size={12} aria-hidden /> Kill switch on
              </span>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setRunLoading(true);
                  setRunOpen(true);
                  window.setTimeout(() => setRunLoading(false), 700);
                }}
                className="btn-primary !min-h-0 !px-3 !py-1.5 !text-[11.5px]"
              >
                Run plan <ArrowRight size={12} aria-hidden />
              </button>
            )}
            {!killOn ? (
              <Link
                href={runHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel px-3 py-1.5 text-[11.5px] font-medium text-ink-soft transition-colors hover:border-edge-strong hover:text-ink"
              >
                Open in Desk tab <ArrowRight size={12} aria-hidden />
              </Link>
            ) : null}
          </div>
        </div>
        <p className="mt-2.5 text-[11px] leading-relaxed text-ink-faint">
          Dry run: {usd(total)} this run · ~{usd(monthly)}/mo if daily at $0.01/ask · Modelled at list price — not earnings.
        </p>
      </div>

      {/* Inline run panel — the paid run happens here, not in another tab */}
      {runOpen && (
        <div className="mt-5 rounded-xl border border-edge bg-panel-2 p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="x-label">Run plan · inline</p>
            <button
              type="button"
              onClick={() => setRunOpen(false)}
              className="text-[11px] text-ink-faint hover:text-ink"
            >
              Close
            </button>
          </div>
          {runLoading ? (
            <div className="mt-3 flex items-center gap-2 text-[12.5px] text-ink-soft">
              <Loader2 size={14} className="animate-spin" aria-hidden />
              Preparing the plan and opening the file…
            </div>
          ) : (
            <div className="mt-3">
              <DeskForm
                workflow={
                  describeDeskWorkflow(
                    (PLAYBOOK_TO_WORKFLOW[playbookKey] ?? "counterparty_due_diligence") as Parameters<typeof describeDeskWorkflow>[0]
                  )
                }
              />
            </div>
          )}
        </div>
      )}

      {/* Results after the dry run */}
      {dryResults && (
        <div className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="x-label">Results · dry run · free</p>
            {brief && (
              <p className="tabular text-[11px] text-ink-faint">
                {brief.confirm} confirmed · {brief.conflict} conflict · {brief.unknown} unknown
              </p>
            )}
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {dryResults.map((result) => (
              <div key={result.check} className={`rounded-xl border p-3.5 ${STATUS_TONE[result.status]}`}>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[12.5px] font-semibold text-ink">{result.check}</p>
                  <span className="rounded-[6px] border border-current/30 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                    {result.status}
                  </span>
                </div>
                <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-relaxed opacity-80">{result.note}</p>
                <p className="mt-1.5 truncate text-[10.5px] opacity-70">{result.miner} · no receipt (free read)</p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-[12px] leading-relaxed text-ink-soft">
            Brief: <span className="font-medium text-ink">confirmed</span> ·{" "}
            <span className="font-medium text-ink">conflict</span> ·{" "}
            <span className="font-medium text-ink">unknown</span> — unknown is a first-class state, not a failure.
            Paid runs add the receipt and the committed answer.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link href={runHref} className="btn-primary !min-h-0 !px-3 !py-1.5 !text-[11.5px]">
              <Play size={12} aria-hidden /> Run the paid plan (approval required)
            </Link>
            {brief && (brief.conflict > 0 || brief.unknown > 0) ? (
              <Link
                href={runHref}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber/40 bg-amber-soft px-3 py-1.5 text-[11.5px] font-medium text-amber-deep transition-colors hover:border-amber"
              >
                <CircleAlert size={12} aria-hidden /> Investigate a conflict
              </Link>
            ) : null}
            <Link
              href="/investigations"
              className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel px-3 py-1.5 text-[11.5px] font-medium text-ink-soft transition-colors hover:border-edge-strong hover:text-ink"
            >
              <ShieldCheck size={12} aria-hidden /> Open Investigations
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}
