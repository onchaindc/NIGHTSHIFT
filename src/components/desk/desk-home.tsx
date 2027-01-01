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
 * two sections over the same four workflows, split only by who pays: NIGHTSHIFT
 * credit behind an approval gate, or the buyer's wallet through on-chain
 * escrow. This page makes that the choice, carries both rails per workflow,
 * and lists every open file and purchase in one place. All data is real:
 * /api/desk, /api/assurance, /api/acp/buyer/jobs and the live ACP catalog.
 */

const CONFIDENCE_WORD: Record<string, string> = {
  signal_verified: "Verified",
  partially_verified: "Partial",
  route_verified_only: "Route only",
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
    else setDesk({ error: deskRes ? `Investigations unavailable (HTTP ${deskRes.status}).` : "Investigations unavailable." });
    if (assuranceRes?.ok) setAssurance((await assuranceRes.json().catch(() => ({}))) as AssuranceListResponse);
    else setAssurance({ error: assuranceRes ? `Settlement files unavailable (HTTP ${assuranceRes.status}).` : "Settlement files unavailable." });
    if (jobsRes?.ok) setJobs((await jobsRes.json().catch(() => ({}))) as JobsResponse);
    // 401 only means "signed out" — the sign-in control covers it.
    else setJobs(jobsRes?.status === 401 ? { jobs: [] } : { error: jobsRes ? `Requests unavailable (HTTP ${jobsRes.status}).` : "Requests unavailable." });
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
        sub: `${formatUsdc(usdcBaseUnits(Math.round(file.amountUsdc * 100)))} USDC`,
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
        sub: job.buyer.jobId,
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
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="max-w-[58ch]">
          <p className="x-eyebrow">Desk</p>
          <h1 className="x-display-1 mt-2 text-balance text-ink">Specialist work, two ways to pay.</h1>
          <p className="mt-2 text-[13.5px] leading-relaxed text-ink-soft">
            Investigate a company, asset, payment or validator — on NIGHTSHIFT credit, or from your wallet on Base.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
              providerLive ? "border-teal/40 bg-teal/10 text-teal" : "border-amber/40 bg-amber/10 text-amber"
            }`}
          >
            <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${providerLive ? "bg-teal" : "bg-amber"}`} />
            {catalogPending ? "Checking catalog…" : catalogUnavailable ? "Catalog unavailable" : providerLive ? "Provider live" : "Provider offline"}
          </span>
          <WalletSignIn onSession={setSession} compact />
        </div>
      </header>

      <div className="mt-6 grid gap-2 sm:grid-cols-2">
        <div className="flex items-center gap-3 rounded-xl border border-edge bg-panel px-4 py-3">
          <Handshake size={15} aria-hidden className="shrink-0 text-teal" />
          <div className="min-w-0">
            <p className="text-[12.5px] font-semibold text-ink">Credit</p>
            <p className="text-[11.5px] text-ink-faint">Free pre-flight. Paid runs need your approval.</p>
          </div>
        </div>
        <div className="flex items-center gap-3 rounded-xl border border-edge bg-panel px-4 py-3">
          <Wallet size={15} aria-hidden className="shrink-0 text-teal" />
          <div className="min-w-0">
            <p className="text-[12.5px] font-semibold text-ink">Wallet</p>
            <p className="text-[11.5px] text-ink-faint">$0.01 on Base. Escrow releases when you accept delivery.</p>
          </div>
        </div>
      </div>

      <section className="mt-9" aria-label="Specialist work">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="text-[15px] font-semibold text-ink">Specialist work</h2>
          <p className="text-[11.5px] text-ink-faint">Same investigation either way — only who pays changes.</p>
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {workflows.map((workflow) => {
            const offering = offeringByType.get(workflow.type);
            const price = offering ? formatUsdc(usdcBaseUnits(offering.priceUsdCents)) : null;
            return (
              <article key={workflow.type} className="flex flex-col rounded-xl border border-edge bg-panel p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-teal">{workflow.kicker}</span>
                  <span className="tabular text-[10px] text-ink-faint">{workflow.capabilityCount} routes</span>
                </div>
                <h3 className="mt-1.5 text-[14.5px] font-semibold text-ink">{workflow.name}</h3>
                <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-ink-soft">{workflow.summary}</p>
                <div className="mt-3 grid grid-cols-2 gap-2 border-t border-edge pt-3">
                  <Link
                    href={`/desk/new?type=${workflow.type}`}
                    className="btn-primary !min-h-9 !justify-center !px-2 !text-[12px]"
                  >
                    Run on credit
                  </Link>
                  {offering ? (
                    <Link
                      href={`/buyer?offering=${encodeURIComponent(offering.id)}`}
                      className="inline-flex min-h-9 items-center justify-center gap-1 rounded-lg border border-edge bg-panel-2 px-2 text-[12px] font-medium text-ink-soft transition-colors hover:border-edge-strong hover:text-ink"
                    >
                      <ShoppingCart size={12} aria-hidden />
                      Wallet · {price}
                    </Link>
                  ) : catalogPending ? (
                    <span className="inline-flex min-h-9 items-center justify-center gap-1 rounded-lg border border-dashed border-edge px-2 text-[11.5px] text-ink-faint">
                      <Loader2 size={12} className="animate-spin" aria-hidden /> Checking…
                    </span>
                  ) : (
                    <span className="inline-flex min-h-9 items-center justify-center gap-1 rounded-lg border border-dashed border-edge px-2 text-[11.5px] text-ink-faint">
                      <ShoppingCart size={12} aria-hidden /> Credit only
                    </span>
                  )}
                </div>
              </article>
            );
          })}

          <article className="flex flex-col rounded-xl border border-amber/30 bg-panel p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-amber">Assurance</span>
              <span className="tabular text-[10px] text-ink-faint">settlement</span>
            </div>
            <h3 className="mt-1.5 text-[14.5px] font-semibold text-ink">Assure a payment</h3>
            <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-ink-soft">
              Counterparties, ownership, sanctions and documents before you settle. One CLEARED, HOLD or ESCALATE decision.
            </p>
            <div className="mt-3 border-t border-edge pt-3">
              <Link href="/assurance" className="btn-primary !min-h-9 w-full !justify-center !text-[12px]">
                Open a file
              </Link>
            </div>
          </article>
        </div>
      </section>

      <section className="mt-9" aria-label="My work">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[15px] font-semibold text-ink">My work</h2>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 text-[11px] text-ink-faint transition-colors hover:text-ink disabled:opacity-60"
          >
            <RefreshCw size={12} aria-hidden className={loading ? "animate-spin" : ""} /> Refresh
          </button>
        </div>

        {loading && !desk && !assurance && !jobs ? (
          <p className="mt-3 flex items-center gap-2 text-[12px] text-ink-faint">
            <Loader2 size={13} className="animate-spin" aria-hidden /> Loading…
          </p>
        ) : empty ? (
          <div className="mt-3 rounded-xl border border-dashed border-edge px-4 py-5 text-[12.5px] leading-relaxed text-ink-soft">
            No files yet. Pick a workflow — the free pre-flight opens the file.
            {!signedIn && " Sign in to keep files and purchases on this device."}
          </div>
        ) : (
          <ul className="mt-3 divide-y divide-edge overflow-hidden rounded-xl border border-edge bg-panel">
            {rows.map((row) => {
              const kind = KIND_META[row.kind];
              return (
                <li key={row.key}>
                  <Link
                    href={row.href}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 transition-colors hover:bg-panel-2"
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <span className={`shrink-0 rounded-[5px] border px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wide ${kind.tone}`}>
                        {kind.label}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-medium text-ink">{row.title}</span>
                        <span className="block truncate text-[11px] text-ink-faint">{row.sub}</span>
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-3">
                      <span className={`rounded-[5px] border px-1.5 py-0.5 text-[10px] font-semibold ${row.tone}`}>{row.status}</span>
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
          <p className="mt-2 flex items-start gap-2 text-[11px] leading-relaxed text-ink-faint">
            <CircleAlert size={12} className="mt-0.5 shrink-0 text-amber" aria-hidden />
            <span>{[desk?.error, assurance?.error, jobs?.error].filter(Boolean).join(" · ")}</span>
          </p>
        )}
      </section>
    </div>
  );
}
