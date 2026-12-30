"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  CircleAlert,
  Coins,
  Layers,
  RefreshCw,
  Server,
  ShoppingBag,
} from "lucide-react";

import { money, timeOf } from "@/lib/ui/format";
import type { MoneyView } from "@/lib/money-view";

/**
 * The money page: jobs run, what each job costs, what we charge, and the
 * margin between them.
 *
 * The honest version of "show me your money numbers" keeps three kinds of
 * money apart, because blending them is how fake profit gets printed:
 *
 *  - LIST-PRICE money: volume × the network catalog's $0.01 list price.
 *    Real volume, real price, but no invoice is issued on direct calls.
 *  - SETTLED money: what actually moved — commerce receipts, peer buying
 *    that settled, and paid runs that left the payer wallet.
 *  - MODELED money: list-price billing minus costs — the margin the fleet
 *    would book if direct calls settled at list. Never printed as cash.
 */

const CELL = "bg-panel px-5 py-5";

function StatCell({
  label,
  value,
  sub,
  tone,
  icon: Icon,
  featured,
}: {
  label: string;
  value: string;
  sub: string;
  tone: "neutral" | "up" | "down";
  icon: typeof Coins;
  featured?: boolean;
}) {
  const toneClass =
    tone === "up" ? "text-teal" : tone === "down" ? "text-risk" : "text-ink";
  return (
    <div className={`${CELL} ${featured ? "bg-gradient-to-br from-teal/10 via-panel to-amber/5" : ""}`}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">{label}</p>
        <span
          className={`grid size-8 shrink-0 place-items-center rounded-xl border ${
            featured
              ? "border-teal/30 bg-teal/10 text-teal"
              : "border-edge bg-panel-2 text-ink-faint"
          }`}
        >
          <Icon size={14} strokeWidth={1.8} aria-hidden />
        </span>
      </div>
      <p
        className={`tabular mt-2 font-semibold leading-none tracking-tight ${toneClass} ${
          featured ? "text-[42px]" : "text-[30px]"
        }`}
      >
        {value}
      </p>
      <p className="mt-2.5 text-[11.5px] leading-snug text-ink-soft">{sub}</p>
    </div>
  );
}

function Bar({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return (
    <span aria-hidden className="block h-1.5 min-w-16 overflow-hidden rounded-full bg-panel-2">
      <span className="block h-full rounded-full bg-teal" style={{ width: `${pct}%` }} />
    </span>
  );
}

function Skeleton() {
  return (
    <div aria-live="polite" aria-busy="true" className="mt-6 space-y-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-[132px] rounded-xl border border-edge bg-panel motion-safe:animate-pulse" />
        ))}
      </div>
      <div className="h-64 rounded-xl border border-edge bg-panel motion-safe:animate-pulse" />
      <span className="sr-only">Loading the money view…</span>
    </div>
  );
}

export default function MoneyPage() {
  const [view, setView] = useState<MoneyView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [showAllMiners, setShowAllMiners] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/money", { cache: "no-store" });
      if (!res.ok) {
        let reason = `The money API answered HTTP ${res.status}.`;
        try {
          const body = (await res.json()) as { error?: string };
          if (body.error) reason = body.error;
        } catch {
          /* keep the status line */
        }
        setError(reason);
        return;
      }
      const mv = (await res.json()) as MoneyView;
      setView(mv);
      setError(null);
      setUpdatedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the money view.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), 60_000);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(poll);
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  const serving = view?.serving;
  const margin = view?.margin;
  const allRows = serving?.rows ?? [];
  const visibleRows = showAllMiners ? allRows : allRows.slice(0, 12);
  const maxRequests = Math.max(1, ...allRows.map((r) => r.requests));
  const modeled = margin?.modeledUsdCents ?? 0;
  const settledNet = margin?.settledNetUsdCents ?? 0;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
      {/* Hero */}
      <header className="relative overflow-hidden rounded-3xl border border-edge bg-panel px-6 py-8 sm:px-8 sm:py-10">
        <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full bg-teal/10 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-20 -left-16 size-64 rounded-full bg-amber/10 blur-3xl" />
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal/40 to-transparent" />
        <div className="relative flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="max-w-[58ch]">
            <p className="x-tag !mt-0 border border-edge bg-panel-2">MONEY</p>
            <h1 className="x-display-1 mt-3 text-ink">The money numbers.</h1>
            <p className="mt-3 max-w-[54ch] text-[13.5px] leading-relaxed text-ink-soft">
              Jobs run, what each job costs, what we charge, and the margin between them. Settled money and
              volume × list price stay apart on purpose — blending them is how fake profit gets printed.
            </p>
          </div>
          <div className="flex flex-col items-start gap-2 sm:items-end">
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="btn-quiet !min-h-9 !px-3.5 !text-[12px] disabled:opacity-60"
            >
              <RefreshCw size={12} aria-hidden className={loading ? "motion-safe:animate-spin" : ""} />
              {loading ? "Refreshing…" : "Refresh"}
            </button>
            <p className="tabular text-[11px] text-ink-faint" aria-live="polite">
              {updatedAt ? `Updated ${timeOf(updatedAt)} · auto-refreshes every minute` : "Reading the live ledgers…"}
            </p>
          </div>
        </div>
      </header>

      {error ? (
        <div
          role="alert"
          className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-risk/30 bg-risk/5 px-4 py-3"
        >
          <p className="flex items-start gap-2 text-[12.5px] leading-relaxed text-risk">
            <CircleAlert size={14} aria-hidden className="mt-0.5 shrink-0" />
            {error}
          </p>
          <button type="button" onClick={() => void load()} className="btn-quiet !min-h-8 !px-3 !text-[12px]">
            Retry
          </button>
        </div>
      ) : null}

      {!view ? (
        loading ? <Skeleton /> : <p className="mt-6 text-[13px] text-ink-faint" role="status">No money view could be loaded.</p>
      ) : (
        <>
          {/* Headline numbers: one strip, four cells, the modeled margin featured. */}
          <section aria-label="Money summary" className="mt-6">
            <h2 className="x-label">AT A GLANCE</h2>
            <div className="x-card relative mt-3 overflow-hidden">
              <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal/40 to-transparent" />
              <div className="grid grid-cols-1 gap-px bg-edge sm:grid-cols-2 lg:grid-cols-4">
                <StatCell
                  icon={Server}
                  label="Serving · billed at list"
                  value={money(serving?.billedAtListUsdCents ?? 0)}
                  sub={`${serving?.totalRequests ?? 0} network-observed jobs × ${money(1)} list price`}
                  tone="up"
                />
                <StatCell
                  icon={ShoppingBag}
                  label="Peer buying · at list"
                  value={money(view.buying.listedCostUsdCents)}
                  sub={`${view.buying.purchases} purchases · ${money(view.buying.settledCostUsdCents)} settled`}
                  tone="down"
                />
                <StatCell
                  icon={Coins}
                  label="Paid-run spend · settled"
                  value={money(view.paidRuns.totalUsdCents)}
                  sub={`${view.paidRuns.entries} Telegraph-source entries · ${money(view.paidRuns.last24hUsdCents)} in the last 24h`}
                  tone="down"
                />
                <StatCell
                  icon={modeled >= 0 ? ArrowUpRight : ArrowDownRight}
                  label="Modeled margin"
                  value={money(modeled)}
                  sub="List-price billing minus costs. Modeled, not cash."
                  tone={modeled >= 0 ? "up" : "down"}
                  featured
                />
              </div>
            </div>
          </section>

          {/* Serving table */}
          <section aria-label="Serving" className="mt-8">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h2 className="x-label">SERVING · THE FLEET AS THE NETWORK SEES IT</h2>
              <span className="text-[11px] text-ink-faint">upstream data cost {money(serving?.upstreamUsdCents ?? 0)}</span>
            </div>
            <p className="mt-1.5 max-w-[80ch] text-[12px] leading-relaxed text-ink-soft">
              Request counts come from the devnode catalog (15-minute cache). The whole fleet reads keyless
              public sources, so upstream data cost is zero. This deployment answered {serving?.runsLogged ?? 0} of
              those inside its local execution-log window ({serving?.logWindow ?? 0} rows).
            </p>
            <div className="x-card mt-3 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-left text-[12.5px]">
                  <thead>
                    <tr className="border-b border-edge text-ink-faint">
                      <th className="px-4 py-2.5 font-medium sm:px-5">Miner</th>
                      <th className="px-4 py-2.5 text-right font-medium sm:px-5">Intents</th>
                      <th className="px-4 py-2.5 font-medium sm:px-5">Jobs run</th>
                      <th className="px-4 py-2.5 text-right font-medium sm:px-5">Billed at list</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map((r) => (
                      <tr key={r.slug} className="border-b border-edge/60 transition-colors hover:bg-panel-3">
                        <td className="px-4 py-3 font-medium text-ink sm:px-5">{r.slug}</td>
                        <td className="tabular px-4 py-3 text-right text-ink-soft sm:px-5">{r.intentCount}</td>
                        <td className="px-4 py-3 sm:px-5">
                          <span className="flex items-center gap-3">
                            <span className="tabular w-12 text-ink">{r.requests}</span>
                            <Bar value={r.requests} max={maxRequests} />
                          </span>
                        </td>
                        <td className="tabular px-4 py-3 text-right text-ink sm:px-5">{money(r.requests * 1)}</td>
                      </tr>
                    ))}
                    {allRows.length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-4 py-5 text-[12px] text-ink-faint sm:px-5">
                          No fleet rows were returned. The network catalog may be unreachable.
                        </td>
                      </tr>
                    )}
                    <tr className="bg-panel-2/50">
                      <td className="px-4 py-3 font-semibold text-ink sm:px-5">Fleet total</td>
                      <td className="px-4 py-3 sm:px-5" />
                      <td className="tabular px-4 py-3 font-semibold text-ink sm:px-5">{serving?.totalRequests ?? 0}</td>
                      <td className="tabular px-4 py-3 text-right font-semibold text-ink sm:px-5">
                        {money(serving?.billedAtListUsdCents ?? 0)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              {allRows.length > 12 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-edge px-4 py-2.5 sm:px-5">
                  <span className="text-[11.5px] text-ink-faint">
                    {showAllMiners ? `All ${allRows.length} miners` : `Top 12 of ${allRows.length} miners by jobs run`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAllMiners((v) => !v)}
                    className="text-[11.5px] font-medium text-teal underline decoration-teal/30 underline-offset-2 hover:no-underline"
                  >
                    {showAllMiners ? "Show top 12" : "Show all miners"}
                  </button>
                </div>
              ) : null}
              {!serving?.networkCatalogAvailable ? (
                <p className="border-t border-edge px-4 py-2.5 text-[12px] text-amber sm:px-5">
                  The network catalog was unreachable at load; the table may be stale or empty.
                </p>
              ) : null}
            </div>
          </section>

          {/* Spend + margin split */}
          <div className="mt-8 grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
            <section aria-label="What we spend">
              <h2 className="x-label">WHAT WE SPEND</h2>
              <div className="mt-3 space-y-3">
                <div className="x-card overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
                    <div>
                      <p className="text-[12.5px] font-medium text-ink">Peer buying</p>
                      <p className="mt-0.5 text-[11.5px] text-ink-faint">
                        Calls we bought from other teams&apos; miners. The full catalog and ledger live on the{" "}
                        <a href="/buyer" className="text-teal underline decoration-teal/30 underline-offset-2 hover:no-underline">
                          Buyer Desk
                        </a>
                        .
                      </p>
                    </div>
                    <div className="flex gap-4">
                      <span className="text-right">
                        <span className="tabular block text-[11.5px] font-semibold text-ink">{money(view.buying.listedCostUsdCents)}</span>
                        <span className="block text-[10px] uppercase tracking-wider text-ink-faint">at list</span>
                      </span>
                      <span className="text-right">
                        <span className="tabular block text-[11.5px] font-semibold text-ink">{money(view.buying.settledCostUsdCents)}</span>
                        <span className="block text-[10px] uppercase tracking-wider text-ink-faint">settled</span>
                      </span>
                    </div>
                  </div>
                  {view.buying.rows.length > 0 ? (
                    <ul className="divide-y divide-edge border-t border-edge">
                      {view.buying.rows.slice(0, 8).map((r, i) => (
                        <li key={`${r.ts}:${i}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2.5 text-[12px] sm:px-5">
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-ink">{r.peerName}</span>
                            <span className="block truncate text-[11px] text-ink-faint">
                              {r.intent} · {r.request}
                            </span>
                          </span>
                          <span
                            className={`shrink-0 rounded px-1.5 py-px text-[10px] font-medium ${
                              r.status === "ok"
                                ? "border border-teal/30 bg-teal/10 text-teal"
                                : r.status === "error"
                                  ? "border border-risk/30 bg-risk/5 text-risk"
                                  : "border border-edge bg-panel-2 text-ink-faint"
                            }`}
                          >
                            {r.status}
                          </span>
                          <span className="tabular shrink-0 text-[11.5px] text-ink-soft">{money(r.listedCostUsdCents)}</span>
                          <span className="tabular w-24 shrink-0 text-right text-[10.5px] text-ink-faint">{timeOf(r.ts)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="border-t border-edge px-4 py-4 text-[12px] text-ink-faint sm:px-5">
                      No peer purchases are on record yet.
                    </p>
                  )}
                </div>

                <div className="x-card px-4 py-3.5 sm:px-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <p className="text-[12.5px] font-medium text-ink">Paid-run spend · settled money</p>
                    <span className="tabular text-[13px] font-semibold text-ink">{money(view.paidRuns.totalUsdCents)}</span>
                  </div>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">
                    Left the payer wallet through Telegraph-source task spend entries — {view.paidRuns.entries}{" "}
                    {view.paidRuns.entries === 1 ? "entry" : "entries"} on record, {money(view.paidRuns.last24hUsdCents)} in
                    the last 24 hours.
                  </p>
                </div>
              </div>
            </section>

            <section aria-label="Margin">
              <h2 className="x-label">MARGIN</h2>
              <div className="mt-3 space-y-3">
                <div className="x-card relative overflow-hidden px-5 py-4">
                  <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal/40 to-transparent" />
                  <p className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">Modeled margin</p>
                  <p className={`tabular mt-1.5 text-[32px] font-semibold leading-none tracking-tight ${modeled >= 0 ? "text-teal" : "text-risk"}`}>
                    {money(modeled)}
                  </p>
                  <p className="mt-2 text-[11.5px] leading-relaxed text-ink-soft">
                    Serving billing − peer buying at list − paid-run spend. This is volume × list price, not cash.
                  </p>
                  <div className="mt-3 border-t border-edge pt-2.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">Settled net</span>
                      <span className={`tabular text-[15px] font-semibold ${settledNet >= 0 ? "text-teal" : "text-risk"}`}>
                        {money(settledNet)}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-ink-faint">
                      Commerce receipts − settled peer cost − paid-run spend. Only money that actually moved.
                    </p>
                  </div>
                </div>

                <details className="x-card px-4 py-3">
                  <summary className="cursor-pointer select-none text-[12px] font-medium text-ink-soft transition-colors hover:text-ink">
                    How these numbers are built
                  </summary>
                  <ul className="mt-2.5 space-y-2 border-t border-edge pt-2.5">
                    {view.notes.map((n) => (
                      <li key={n} className="flex gap-2 text-[11.5px] leading-relaxed text-ink-soft">
                        <span aria-hidden className="mt-[6px] size-1 shrink-0 rounded-full bg-ink-faint" />
                        {n}
                      </li>
                    ))}
                  </ul>
                </details>
              </div>
            </section>
          </div>

          {/* Commerce rails */}
          <section aria-label="Commerce rails" className="mt-8">
            <h2 className="x-label">COMMERCE RAILS</h2>
            <div className="x-card mt-3 overflow-hidden">
              <div className="grid grid-cols-1 gap-px bg-edge sm:grid-cols-3">
                <div className={CELL}>
                  <p className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                    <Layers size={12} aria-hidden /> Transactions agreed
                  </p>
                  <p className="tabular mt-2 text-[24px] font-semibold leading-none text-ink">{money(view.commerce.agreedUsdCents)}</p>
                  <p className="mt-1.5 text-[11.5px] leading-snug text-ink-faint">
                    Across {view.commerce.transactions} {view.commerce.transactions === 1 ? "transaction" : "transactions"} — indicative until settled.
                  </p>
                </div>
                <div className={CELL}>
                  <p className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                    <Coins size={12} aria-hidden /> Settled
                  </p>
                  <p className="tabular mt-2 text-[24px] font-semibold leading-none text-teal">{money(view.commerce.settledUsdCents)}</p>
                  <p className="mt-1.5 text-[11.5px] leading-snug text-ink-faint">
                    {view.commerce.settledCount} {view.commerce.settledCount === 1 ? "transaction carries" : "transactions carry"} a settlement receipt.
                  </p>
                </div>
                <div className={CELL}>
                  <p className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                    <ShoppingBag size={12} aria-hidden /> Reseller packages listed
                  </p>
                  <p className="tabular mt-2 text-[24px] font-semibold leading-none text-ink">{view.commerce.packagesListed}</p>
                  <p className="mt-1.5 text-[11.5px] leading-snug text-ink-faint">
                    Positive-margin packages on the marketplace.
                  </p>
                </div>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
