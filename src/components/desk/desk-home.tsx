"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CircleAlert,
  Clock,
  Handshake,
  Loader2,
  RefreshCw,
  ShieldCheck,
  ShoppingCart,
  Wallet,
} from "lucide-react";

import type { DeskInvestigationSummary } from "@/lib/desk/types";
import { DESK_TYPE_LABEL } from "@/lib/desk/types";
import type { DeskWorkflowSummary } from "@/lib/desk/workflows";
import type { InvestigationSummary } from "@/lib/assurance/types";
import type { AcpServiceOffering } from "@/lib/acp/types";
import type { BuyerJobView } from "@/lib/acp/buyer";
import { formatUsdc, usdcBaseUnits } from "@/lib/acp/buyer-browser";
import { WalletSignIn, type SessionState } from "@/components/wallet-sign-in";

/**
 * The Desk — the one section where specialist work is commissioned.
 *
 * The Deal Desk (investigation files) and the Buyer Desk (ACP purchases) were
 * two separate sections doing the same job over the same four workflows: the
 * only real difference was who pays — NIGHTSHIFT credit behind an approval
 * gate, or the buyer's own wallet through on-chain escrow. This page makes
 * that the explicit choice:
 *
 *   1 · Brief     — pick the specialist work and name the subject.
 *   2 · Approve   — credit runs park at your approval; wallet runs escrow on Base.
 *   3 · Evidence  — a report with provenance, named gaps and a receipt.
 *
 * The catalog carries both rails per workflow, the "My work" list unifies
 * investigation files, settlement files and purchases, and every empty or
 * failed read says so instead of showing a placeholder. Nothing here is
 * mocked: the lists come from /api/desk, /api/assurance and
 * /api/acp/buyer/jobs, and the prices from the live ACP catalog.
 */

const CONFIDENCE_WORD: Record<string, string> = {
  signal_verified: "Signal verified",
  partially_verified: "Partially verified",
  route_verified_only: "Route verified only",
  unverified: "Unverified",
};

const CONFIDENCE_TONE: Record<string, string> = {
  signal_verified: "border-teal/40 bg-teal/10 text-teal",
  partially_verified: "border-amber/40 bg-amber/10 text-amber",
  route_verified_only: "border-edge bg-panel-3 text-ink-faint",
  unverified: "border-edge bg-panel-3 text-ink-faint",
};

const DECISION_TONE: Record<string, string> = {
  CLEARED: "border-teal/40 bg-teal/10 text-teal",
  HOLD: "border-amber/40 bg-amber/10 text-amber",
  ESCALATE: "border-risk/40 bg-risk/10 text-risk",
};

const KIND_META: Record<WorkRow["kind"], { label: string; tone: string }> = {
  investigation: { label: "Investigation", tone: "border-teal/30 bg-teal/5 text-teal" },
  settlement: { label: "Settlement", tone: "border-amber/30 bg-amber/5 text-amber" },
  purchase: { label: "Purchase", tone: "border-edge bg-panel-2 text-ink-soft" },
};

type WorkRow = {
  key: string;
  kind: "investigation" | "settlement" | "purchase";
  title: string;
  sub: string;
  status: string;
  tone: string;
  when: string | null;
  href: string;
};

type DeskListResponse = {
  investigations?: DeskInvestigationSummary[];
  scope?: string;
  note?: string;
  error?: string;
};

type AssuranceListResponse = {
  investigations?: InvestigationSummary[];
  scope?: string;
  note?: string;
  error?: string;
};

type JobsResponse = { jobs?: BuyerJobView[]; error?: string };

type CatalogResponse = {
  offerings?: AcpServiceOffering[];
  provider?: { live?: boolean; mode?: string; chainId?: number };
  error?: string;
};

function whenText(value: string | null | undefined): string | null {
  if (!value) return null;
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function DeskHome({ workflows }: { workflows: DeskWorkflowSummary[] }) {
  const [session, setSession] = useState<SessionState>({ mode: "loading" });
  const [desk, setDesk] = useState<DeskListResponse | null>(null);
  const [assurance, setAssurance] = useState<AssuranceListResponse | null>(null);
  const [jobs, setJobs] = useState<JobsResponse | null>(null);
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const signedIn = session.mode === "user" || session.mode === "operator";

  const refresh = useCallback(async () => {
    setLoading(true);
    const [deskRes, assuranceRes, jobsRes, catalogRes] = await Promise.all([
      fetch("/api/desk", { cache: "no-store" }).catch(() => null),
      fetch("/api/assurance", { cache: "no-store" }).catch(() => null),
      fetch("/api/acp/buyer/jobs", { cache: "no-store" }).catch(() => null),
      fetch("/api/acp/buyer/catalog", { cache: "no-store" }).catch(() => null),
    ]);
    if (deskRes?.ok) setDesk((await deskRes.json().catch(() => ({}))) as DeskListResponse);
    else setDesk({ error: deskRes ? `The investigation list could not be read (HTTP ${deskRes.status}).` : "The investigation list could not be reached." });
    if (assuranceRes?.ok) setAssurance((await assuranceRes.json().catch(() => ({}))) as AssuranceListResponse);
    else setAssurance({ error: assuranceRes ? `The settlement list could not be read (HTTP ${assuranceRes.status}).` : "The settlement list could not be reached." });
    if (jobsRes?.ok) setJobs((await jobsRes.json().catch(() => ({}))) as JobsResponse);
    // 401 only means "signed out" — the empty state's sign-in note covers it.
    // A real failure (5xx, malformed) is reported instead of hidden.
    else setJobs(jobsRes?.status === 401 ? { jobs: [] } : { error: jobsRes ? `The requests list could not be read (HTTP ${jobsRes.status}).` : "The requests list could not be reached." });
    if (catalogRes?.ok) setCatalog((await catalogRes.json().catch(() => ({}))) as CatalogResponse);
    else setCatalog({ error: catalogRes ? `HTTP ${catalogRes.status}` : "unreachable" });
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const offerings = catalog?.offerings ?? [];
  const offeringByType = useMemo(() => new Map(offerings.map((o) => [o.investigationType, o])), [offerings]);
  const providerLive = catalog?.provider?.live === true;

  const rows = useMemo<WorkRow[]>(() => {
    const out: WorkRow[] = [];
    for (const inv of desk?.investigations ?? []) {
      const confidence = inv.confidence ?? "unverified";
      out.push({
        key: `desk-${inv.id}`,
        kind: "investigation",
        title: inv.subject || inv.reference || "Investigation file",
        sub: DESK_TYPE_LABEL[inv.type] ?? inv.type,
        status: CONFIDENCE_WORD[confidence] ?? inv.status,
        tone: CONFIDENCE_TONE[confidence] ?? "border-edge bg-panel-3 text-ink-faint",
        when: whenText(inv.createdAt),
        href: `/desk/${inv.id}`,
      });
    }
    for (const file of assurance?.investigations ?? []) {
      out.push({
        key: `assurance-${file.id}`,
        kind: "settlement",
        title: file.counterparty || file.reference || "Settlement file",
        sub: `Settlement · ${formatUsdc(usdcBaseUnits(Math.round(file.amountUsdc * 100)))} USDC`,
        status: file.decision ?? (file.status === "draft" ? "Draft" : "In progress"),
        tone: DECISION_TONE[file.decision ?? ""] ?? "border-edge bg-panel-3 text-ink-faint",
        when: whenText(file.createdAt),
        href: `/assurance/${file.id}`,
      });
    }
    for (const job of jobs?.jobs ?? []) {
      const offering = offerings.find((o) => o.id === job.buyer.offering);
      out.push({
        key: `job-${job.buyer.key}`,
        kind: "purchase",
        title: offering?.name ?? job.buyer.offering,
        sub: `Purchase · ${job.buyer.jobId}`,
        status: job.phaseLabel,
        tone: "border-edge bg-panel-2 text-ink-soft",
        when: whenText(job.buyer.updatedAt ?? job.buyer.createdAt),
        href: "/buyer",
      });
    }
    return out.sort((a, b) => {
      const ta = a.when ? Date.parse(a.when) : 0;
      const tb = b.when ? Date.parse(b.when) : 0;
      return tb - ta;
    });
  }, [desk, assurance, jobs, offerings]);

  const empty = rows.length === 0;
  const catalogPending = loading && !catalog;
  const catalogUnavailable = !!catalog && catalog.error !== undefined;

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      {/* ------------------------------------------------ header */}
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="max-w-[64ch]">
          <p className="x-eyebrow">The Desk</p>
          <h1 className="x-display-1 mt-3 text-balance text-ink">Commission specialist work. Two ways to pay.</h1>
          <p className="mt-3 text-[14px] leading-relaxed text-pretty text-ink-soft">
            Pick the work and name the subject. Run it on NIGHTSHIFT credit behind your approval, or pay from your own
            wallet through escrow on Base. Every job ends with an evidence-backed report and a receipt.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
              providerLive ? "border-teal/40 bg-teal/10 text-teal" : "border-amber/40 bg-amber/10 text-amber"
            }`}
          >
            <span aria-hidden className={`x-live-dot h-1.5 w-1.5 rounded-full ${providerLive ? "bg-teal" : "bg-amber"}`} />
            {catalogPending
              ? "Checking catalog…"
              : catalogUnavailable
                ? "Catalog unavailable"
                : providerLive
                  ? "Provider live"
                  : "Provider offline"}
          </span>
          <WalletSignIn onSession={setSession} compact />
        </div>
      </header>

      {/* ------------------------------------------------ how it works */}
      <ol className="mt-8 grid gap-3 sm:grid-cols-3" aria-label="How the Desk works">
        {[
          {
            n: "1",
            title: "Brief",
            body: "Pick the specialist work and name the subject. The free pre-flight opens the file before anything is paid.",
            icon: Handshake,
          },
          {
            n: "2",
            title: "Approve or pay",
            body: "Credit runs park at your approval gate. Wallet runs escrow the exact price on Base — nothing is signed silently.",
            icon: Wallet,
          },
          {
            n: "3",
            title: "Evidence",
            body: "A report with provenance per record, named gaps and a receipt. Missing evidence stays missing.",
            icon: ShieldCheck,
          },
        ].map((step) => (
          <li key={step.n} className="x-card p-4">
            <p className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
              <step.icon size={13} aria-hidden className="text-teal" /> {step.n} · {step.title}
            </p>
            <p className="mt-1.5 text-[12px] leading-relaxed text-ink-soft">{step.body}</p>
          </li>
        ))}
      </ol>

      {/* ------------------------------------------------ catalog */}
      <section className="mt-10" aria-label="Specialist work">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="text-[17px] font-semibold text-ink">Specialist work</h2>
          <p className="text-[11.5px] text-ink-faint">
            Each workflow runs the same investigation either way — only who pays changes.
          </p>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {workflows.map((workflow) => {
            const offering = offeringByType.get(workflow.type);
            const price = offering ? formatUsdc(usdcBaseUnits(offering.priceUsdCents)) : null;
            return (
              <article key={workflow.type} className="flex flex-col rounded-2xl border border-edge bg-panel p-5">
                <div className="flex items-start justify-between gap-2">
                  <span className="rounded-[6px] border border-teal/30 bg-teal/10 px-2.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-teal">
                    {workflow.kicker}
                  </span>
                  <span className="tabular text-[10px] text-ink-faint">
                    {workflow.capabilityCount} routes · {workflow.gapCount} gaps
                  </span>
                </div>
                <h3 className="mt-2.5 text-[15.5px] font-semibold text-ink">{workflow.name}</h3>
                <p className="mt-1.5 line-clamp-3 text-[12px] leading-relaxed text-ink-soft">{workflow.summary}</p>
                <p className="mt-1 text-[11px] leading-relaxed text-ink-faint">Scope: {workflow.scope}</p>

                <div className="mt-4 grid gap-2 border-t border-edge pt-3.5">
                  <Link
                    href={`/desk/new?type=${workflow.type}`}
                    className="btn-primary !min-h-10 w-full !justify-center !text-[12.5px]"
                  >
                    Run on credit <ArrowRight size={13} aria-hidden />
                  </Link>
                  {offering ? (
                    <Link
                      href={`/buyer?offering=${encodeURIComponent(offering.id)}`}
                      className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-edge bg-panel-2 px-3 py-2 text-[12.5px] font-medium text-ink-soft transition-colors hover:border-edge-strong hover:text-ink"
                    >
                      <ShoppingCart size={13} aria-hidden />
                      Pay from wallet{price ? ` · ${price} USDC` : ""}
                    </Link>
                  ) : catalogPending ? (
                    <p className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-edge px-3 py-2 text-[11.5px] text-ink-faint">
                      <Loader2 size={12} className="animate-spin" aria-hidden /> Checking ACP availability…
                    </p>
                  ) : (
                    <p className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-edge px-3 py-2 text-[11.5px] text-ink-faint">
                      <ShoppingCart size={12} aria-hidden /> Not published on ACP — run it on credit
                    </p>
                  )}
                  <p className="text-[10.5px] leading-relaxed text-ink-faint">
                    Credit: free pre-flight, paid runs need approval.
                    {offering ? " Wallet: escrow on Base, you release on delivery." : " Wallet rail not offered for this workflow."}
                  </p>
                </div>
              </article>
            );
          })}

          {/* Settlement files — the third job family on the same bench. */}
          <article className="flex flex-col rounded-2xl border border-amber/30 bg-panel p-5">
            <div className="flex items-start justify-between gap-2">
              <span className="rounded-[6px] border border-amber/30 bg-amber/10 px-2.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-amber">
                Assurance
              </span>
              <span className="tabular text-[10px] text-ink-faint">settlement-grade</span>
            </div>
            <h3 className="mt-2.5 text-[15.5px] font-semibold text-ink">Assure a payment</h3>
            <p className="mt-1.5 line-clamp-3 text-[12px] leading-relaxed text-ink-soft">
              Open a file on a high-value payment before you settle it: counterparties, ownership, sanctions exposure,
              documents and obligations — one CLEARED / HOLD / ESCALATE decision, every finding cited.
            </p>
            <div className="mt-4 grid gap-2 border-t border-edge pt-3.5">
              <Link href="/assurance" className="btn-primary !min-h-10 w-full !justify-center !text-[12.5px]">
                Open a settlement file <ArrowRight size={13} aria-hidden />
              </Link>
              <p className="text-[10.5px] leading-relaxed text-ink-faint">
                Free to open and read; paid checks stay behind the same approval gate.
              </p>
            </div>
          </article>
        </div>
      </section>

      {/* ------------------------------------------------ my work */}
      <section className="mt-10" aria-label="My work">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="text-[17px] font-semibold text-ink">My work</h2>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-faint transition-colors hover:text-ink disabled:opacity-60"
          >
            <RefreshCw size={12} aria-hidden className={loading ? "animate-spin" : ""} /> Refresh
          </button>
        </div>

        {loading && !desk && !assurance && !jobs ? (
          <p className="mt-4 flex items-center gap-2 text-[12.5px] text-ink-faint">
            <Loader2 size={13} className="animate-spin" aria-hidden /> Reading your files and requests…
          </p>
        ) : empty ? (
          <div className="mt-4 rounded-2xl border border-dashed border-edge bg-panel-2 p-6 text-[13px] leading-relaxed text-ink-soft">
            <p className="font-medium text-ink">Nothing open yet.</p>
            <p className="mt-1">
              Pick a workflow above — the free pre-flight opens the file and shows what the checks can answer before
              anything is paid. Purchases need a wallet sign-in; the catalog and the free pre-flights stay open to
              everyone.
            </p>
            {!signedIn && (
              <p className="mt-2 text-[12px] text-ink-faint">
                Sign in with your wallet to keep investigation files, settlement files and purchases on this device.
              </p>
            )}
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-edge overflow-hidden rounded-2xl border border-edge bg-panel">
            {rows.map((row) => {
              const kind = KIND_META[row.kind];
              return (
                <li key={row.key}>
                  <Link
                    href={row.href}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3.5 transition-colors hover:bg-panel-2"
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <span className={`shrink-0 rounded-[6px] border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${kind.tone}`}>
                        {kind.label}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-medium text-ink">{row.title}</span>
                        <span className="block truncate text-[11px] text-ink-faint">{row.sub}</span>
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-3">
                      <span className={`rounded-[6px] border px-2 py-0.5 text-[10.5px] font-semibold ${row.tone}`}>
                        {row.status}
                      </span>
                      {row.when && (
                        <span className="tabular inline-flex items-center gap-1 text-[10.5px] text-ink-faint">
                          <Clock size={10} aria-hidden /> {row.when}
                        </span>
                      )}
                      <ArrowRight size={13} aria-hidden className="text-ink-faint" />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}

        {(desk?.error || assurance?.error || jobs?.error) && (
          <p className="mt-3 flex items-start gap-2 text-[11.5px] leading-relaxed text-ink-faint">
            <CircleAlert size={12} className="mt-0.5 shrink-0 text-amber" aria-hidden />
            <span>
              {[desk?.error, assurance?.error, jobs?.error].filter(Boolean).join(" · ")}
            </span>
          </p>
        )}
      </section>
    </div>
  );
}
