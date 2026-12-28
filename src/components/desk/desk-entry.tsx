"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, CircleAlert, LoaderCircle, ShieldCheck } from "lucide-react";

import type { DeskInvestigationSummary } from "@/lib/desk/types";
import { DESK_TYPE_LABEL } from "@/lib/desk/types";
import type { DeskWorkflowSummary } from "@/lib/desk/workflows";
import { friendlyNetworkError } from "@/lib/api/client-errors";
import { WalletSignIn, type SessionState } from "@/components/wallet-sign-in";

const CONFIDENCE_TONE: Record<string, string> = {
  signal_verified: "border-teal/40 bg-teal/10 text-teal",
  partially_verified: "border-amber/40 bg-amber/10 text-amber",
  route_verified_only: "border-edge bg-panel-3 text-ink-faint",
  unverified: "border-edge bg-panel-3 text-ink-faint",
};

const CONFIDENCE_WORD: Record<string, string> = {
  signal_verified: "Signal verified",
  partially_verified: "Partially verified",
  route_verified_only: "Route verified only",
  unverified: "Unverified",
};

const TYPE_ACCENT: Record<string, string> = {
  counterparty_due_diligence: "bg-teal/10 text-teal border-teal/30",
  asset_intelligence: "bg-amber/10 text-amber border-amber/30",
  trade_supplier_intelligence: "bg-[--accent]/10 text-[--accent] border-[--accent]/30",
  listing_underwriter: "bg-teal/10 text-teal border-teal/30",
  stablecoin_treasury: "bg-amber/10 text-amber border-amber/30",
  crosschain_settlement: "bg-teal/10 text-teal border-teal/30",
  validator_incidents: "bg-[--accent]/10 text-[--accent] border-[--accent]/30",
};

function TypeCard({ workflow }: { workflow: DeskWorkflowSummary }) {
  return (
    <div className="group flex h-full flex-col rounded-2xl border border-edge bg-panel p-4 transition-all duration-200 hover:-translate-y-0.5 hover:border-edge-strong hover:shadow-[0_12px_30px_-22px_rgba(22,24,29,0.4)]">
      <div className="flex items-start justify-between gap-2">
        <span className={`rounded-[6px] border px-2.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] ${TYPE_ACCENT[workflow.type] ?? "border-edge bg-panel-2 text-ink-faint"}`}>
          {workflow.kicker}
        </span>
        <span className="tabular text-[10px] text-ink-faint">
          {workflow.capabilityCount} routes · {workflow.gapCount} gaps
        </span>
      </div>
      <h3 className="mt-2.5 text-[15px] font-semibold text-ink">{workflow.name}</h3>
      <p className="mt-1.5 text-[12px] leading-relaxed text-ink-soft line-clamp-2">{workflow.summary}</p>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {workflow.sections.slice(0, 4).map((s) => (
          <span key={s.id} className="rounded-md border border-edge bg-panel-2 px-2 py-0.5 text-[10px] text-ink-faint">
            {s.title}
          </span>
        ))}
      </div>

      <Link
        href={`/desk/new?type=${workflow.type}`}
        className="btn-primary mt-4 inline-flex w-full items-center justify-center !min-h-11 !px-4"
      >
        Start <ArrowRight size={14} aria-hidden className="ml-1.5" />
      </Link>
    </div>
  );
}

export function DeskEntry({ workflows }: { workflows: DeskWorkflowSummary[] }) {
  const [rows, setRows] = useState<DeskInvestigationSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [session, setSession] = useState<SessionState>({ mode: "loading" });

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/desk", { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { investigations?: DeskInvestigationSummary[]; error?: string };
      if (!res.ok) {
        setListError(body.error ?? `The list could not be read (status ${res.status}).`);
        return;
      }
      setRows(body.investigations ?? []);
      setListError(null);
    } catch (err) {
      setListError(friendlyNetworkError(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(refresh, 15_000);
    return () => clearInterval(id);
  }, [refresh]);

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
      <header className="relative overflow-hidden rounded-3xl border border-edge bg-panel px-6 py-8 sm:px-8 sm:py-10">
        <div aria-hidden className="pointer-events-none absolute -right-20 -top-20 size-64 rounded-full bg-teal/10 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-16 -left-12 size-56 rounded-full bg-amber/10 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-5">
          <div className="max-w-[56ch]">
            <p className="x-eyebrow">Deal Desk</p>
            <h1 className="mt-2 text-[34px] font-semibold leading-[1.1] tracking-tight text-ink sm:text-[42px]">
              Know who you are dealing with.
            </h1>
            <p className="mt-3 text-[14px] leading-relaxed text-pretty text-ink-soft">
              Four investigation workflows on one evidence engine. Every verified fact carries its source. Every gap is
              named. Nothing is presented as data the network did not answer.
            </p>
          </div>
          <WalletSignIn onSession={setSession} compact />
        </div>
      </header>

              <div className="mt-5 grid gap-3 sm:grid-cols-3">
        {[
          { n: "1", t: "Pick a workflow", d: "Choose the investigation that fits your deal." },
          { n: "2", t: "Run the pre-flight", d: "Free probes of every route, no spend." },
          { n: "3", t: "Read the dossier", d: "Verified facts, named gaps, cited sources." },
        ].map((s) => (
          <div key={s.n} className="flex items-start gap-3 rounded-2xl border border-edge bg-panel px-4 py-3">
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-teal/10 text-[12px] font-semibold text-teal">{s.n}</span>
            <span className="min-w-0">
              <span className="block text-[12.5px] font-medium text-ink">{s.t}</span>
              <span className="mt-0.5 block text-[11px] leading-snug text-ink-faint">{s.d}</span>
            </span>
          </div>
        ))}
      </div>

      <section aria-label="Investigation types" className="mt-8">
        <h2 className="x-label">Start a specialised investigation</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {workflows.map((w) => (
            <TypeCard key={w.type} workflow={w} />
          ))}
        </div>
      </section>

      <section aria-label="Specialised investigation files" className="mt-12">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="x-label">Investigation files</h2>
                      <button type="button" onClick={() => void refresh()} className="min-h-11 text-[11px] text-ink-faint transition-colors hover:text-ink">
            Refresh
          </button>
        </div>

        {listError && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber/40 bg-amber/5 px-4 py-3">
            <p className="text-[12.5px] text-amber">{listError}</p>
            <button type="button" onClick={() => void refresh()} className="btn-quiet !min-h-9 !px-3">
              Retry
            </button>
          </div>
        )}

        {rows === null && !listError ? (
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {[0, 1].map((i) => (
              <div key={i} className="h-24 rounded-2xl bg-panel-2 motion-safe:animate-pulse" />
            ))}
          </div>
        ) : rows !== null && rows.length === 0 && !listError ? (
          <div className="mt-4 rounded-2xl border border-dashed border-edge bg-panel/40 px-6 py-10 text-center">
            <ShieldCheck size={20} aria-hidden className="mx-auto text-ink-faint" />
            <p className="mt-3 text-[13.5px] font-medium text-ink">No specialised investigation files yet.</p>
            <p className="mx-auto mt-1.5 max-w-md text-[12.5px] leading-relaxed text-ink-faint">
              Pick a workflow above. The free pre-flight probes every route without spending anything.
            </p>
          </div>
        ) : rows !== null && rows.length > 0 ? (
            <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {rows.map((row) => (
                <li key={row.id}>
                  <Link
                    href={`/desk/${row.id}`}
                    className="group flex h-full flex-col rounded-2xl border border-edge bg-panel p-5 transition-all duration-200 hover:-translate-y-0.5 hover:border-edge-strong hover:shadow-[0_12px_30px_-22px_rgba(22,24,29,0.4)]"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="tabular text-[12.5px] font-semibold text-ink group-hover:text-teal">{row.reference}</span>
                      {row.confidence ? (
                        <span className={`rounded-[6px] border px-2.5 py-0.5 text-[10.5px] font-semibold tracking-wide ${CONFIDENCE_TONE[row.confidence] ?? "border-edge bg-panel-3 text-ink-faint"}`}>
                          {CONFIDENCE_WORD[row.confidence] ?? row.confidence}
                        </span>
                      ) : (
                        <span className="rounded-[6px] border border-edge bg-panel-3 px-2.5 py-0.5 text-[10.5px] font-semibold text-ink-faint">Draft</span>
                      )}
                    </div>
                    <p className="mt-2.5 truncate text-[14px] font-medium text-ink">{row.subject}</p>
                    <p className="mt-0.5 text-[11.5px] text-ink-soft">{DESK_TYPE_LABEL[row.type]}</p>
                    <p className="mt-1 text-[12px] text-ink-soft">
                      <span className="tabular">{row.verifiedCount}</span> verified · <span className="tabular">{row.missingCount}</span> missing ·{" "}
                      <span className="tabular">{row.findingCount}</span> findings · <span className="tabular">{row.runs}</span> run(s)
                    </p>
                    <p className="mt-auto flex items-center pt-3 text-[11px] text-ink-faint">
                      {new Date(row.createdAt).toLocaleDateString([], { month: "short", day: "numeric" })}
                      <ArrowRight size={12} aria-hidden className="ml-auto transition-transform group-hover:translate-x-0.5 group-hover:text-teal" />
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
        ) : null}
        {session.mode === "anonymous" && (
          <p className="mt-3 flex items-start gap-1.5 text-[11.5px] leading-relaxed text-ink-soft">
            <CircleAlert size={13} aria-hidden className="mt-0.5 shrink-0 text-amber" />
            Files belong to your wallet. Sign in above to open and read yours.
          </p>
        )}
      </section>

      <p className="mt-10 text-[11px] leading-relaxed text-ink-faint">
        One engine behind every workflow: the same approval gate, spend ledger, drift checks and signal verification as
        every Mind on this deployment. Missing evidence stays missing — it is never inferred.
      </p>

      <div className="mt-6 flex items-center gap-2 text-[11px] text-ink-faint">
        <LoaderCircle size={12} aria-hidden className={rows === null ? "motion-safe:animate-spin" : "hidden"} />
        <span className="sr-only">Loading</span>
      </div>
    </div>
  );
}
