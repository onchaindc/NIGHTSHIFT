"use client";

import { useCallback, useEffect, useState } from "react";
import { Coins, ArrowUpRight, ArrowDownRight } from "lucide-react";

import { money } from "@/lib/ui/format";
import type { MoneyView } from "@/lib/money-view";

/**
 * The money page (#56): jobs run, what each job costs, what we charge, and
 * the margin — with the settled vs at-list distinction kept on the page,
 * because that is the line between real profit and volume × price.
 *
 * The interactive buying (catalog + purchase ledger) lives on the Buyer Desk
 * where the buying happens; this page keeps the cost side of that ledger in
 * the numbers.
 */

const CARD = "rounded-xl border border-edge bg-panel p-4 sm:p-5";
const LABEL = "text-[11px] font-medium uppercase tracking-wider text-ink-faint";

function StatCard({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub: string;
  tone: "neutral" | "up" | "down";
}) {
  const toneClass = tone === "up" ? "text-teal" : tone === "down" ? "text-risk" : "text-ink";
  const Icon = tone === "up" ? ArrowUpRight : tone === "down" ? ArrowDownRight : Coins;
  return (
    <div className={CARD}>
      <div className="flex items-center gap-2">
        <Icon size={14} className="text-ink-faint" aria-hidden />
        <span className={LABEL}>{label}</span>
      </div>
      <p className={`mt-2 text-2xl font-semibold tabular-nums ${toneClass}`}>{value}</p>
      <p className="mt-1 text-[12px] leading-snug text-ink-soft">{sub}</p>
    </div>
  );
}

export default function MoneyPage() {
  const [view, setView] = useState<MoneyView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const m = await fetch("/api/money", { cache: "no-store" });
      const mv = (await m.json()) as MoneyView;
      setView(mv);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "could not load the money view");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const serving = view?.serving;
  const margin = view?.margin;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
      <h1 className="text-xl font-semibold text-ink">Money</h1>
      <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-ink-soft">
        Jobs run, what each job costs, what we charge, and the margin between them. Settled money and volume × list price are kept apart on
        purpose — conflating them is how fake profit gets printed.
      </p>

      {error ? <p className="mt-4 rounded-lg border border-edge bg-panel p-3 text-[12.5px] text-risk">{error}</p> : null}

      {!view ? (
        <p className="mt-6 text-[13px] text-ink-faint" role="status">
          Loading the money view…
        </p>
      ) : (
        <>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Serving · billed at list"
              value={money(serving?.billedAtListUsdCents ?? 0)}
              sub={`${serving?.totalRequests ?? 0} network-observed jobs × ${money(1)} list price`}
              tone="up"
            />
            <StatCard
              label="Peer buying · at list"
              value={money(view.buying.listedCostUsdCents)}
              sub={`${view.buying.purchases} purchases from other teams' miners (settled ${money(view.buying.settledCostUsdCents)}) — the catalog and ledger live on the Buyer Desk`}
              tone="down"
            />
            <StatCard
              label="Paid-run spend · settled"
              value={money(view.paidRuns.totalUsdCents)}
              sub={`${view.paidRuns.entries} Telegraph-source entries · ${money(view.paidRuns.last24hUsdCents)} in the last 24h`}
              tone="down"
            />
            <StatCard
              label="Modeled margin"
              value={money(margin?.modeledUsdCents ?? 0)}
              sub="Serving billing − peer buying − paid-run spend. Volume × list price, not cash."
              tone={(margin?.modeledUsdCents ?? 0) >= 0 ? "up" : "down"}
            />
          </div>

          <section className="mt-6">
            <h2 className="text-[15px] font-semibold text-ink">Serving — the fleet as the network sees it</h2>
            <p className="mt-1 text-[12.5px] text-ink-soft">
              Request counts from the devnode catalog (15-minute cache). Upstream data cost is {money(serving?.upstreamUsdCents ?? 0)}: the
              whole fleet reads keyless public sources. This deployment answered {serving?.runsLogged ?? 0} of those inside its local
              execution-log window ({serving?.logWindow ?? 0} rows).
            </p>
            <div className={`${CARD} mt-3 overflow-x-auto`}>
              <table className="w-full text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-edge text-ink-faint">
                    <th className="py-1.5 pr-3 font-medium">Miner</th>
                    <th className="py-1.5 pr-3 font-medium">Intents</th>
                    <th className="py-1.5 pr-3 font-medium">Jobs run</th>
                    <th className="py-1.5 pr-3 font-medium">Billed at list</th>
                  </tr>
                </thead>
                <tbody>
                  {(serving?.rows ?? []).map((r) => (
                    <tr key={r.slug} className="border-b border-edge/60">
                      <td className="py-1.5 pr-3 text-ink">{r.slug}</td>
                      <td className="py-1.5 pr-3 text-ink-soft tabular-nums">{r.intentCount}</td>
                      <td className="py-1.5 pr-3 text-ink tabular-nums">{r.requests}</td>
                      <td className="py-1.5 pr-3 text-ink tabular-nums">{money(r.requests * 1)}</td>
                    </tr>
                  ))}
                  <tr>
                    <td className="py-1.5 pr-3 font-semibold text-ink">Fleet total</td>
                    <td className="py-1.5 pr-3" />
                    <td className="py-1.5 pr-3 font-semibold text-ink tabular-nums">{serving?.totalRequests ?? 0}</td>
                    <td className="py-1.5 pr-3 font-semibold text-ink tabular-nums">{money(serving?.billedAtListUsdCents ?? 0)}</td>
                  </tr>
                </tbody>
              </table>
              {!serving?.networkCatalogAvailable ? (
                <p className="mt-2 text-[12px] text-amber">The network catalog was unreachable at load; the table may be stale or empty.</p>
              ) : null}
            </div>
          </section>

          <section className="mt-6">
            <h2 className="text-[15px] font-semibold text-ink">Commerce rails</h2>
            <div className={`${CARD} mt-3 grid gap-3 text-[12.5px] text-ink-soft sm:grid-cols-3`}>
              <p>
                <span className="block text-[11px] uppercase tracking-wider text-ink-faint">Transactions agreed</span>
                <span className="mt-1 block text-lg font-semibold tabular-nums text-ink">{money(view.commerce.agreedUsdCents)}</span>
                across {view.commerce.transactions} transactions — indicative until settled.
              </p>
              <p>
                <span className="block text-[11px] uppercase tracking-wider text-ink-faint">Settled</span>
                <span className="mt-1 block text-lg font-semibold tabular-nums text-teal">{money(view.commerce.settledUsdCents)}</span>
                {view.commerce.settledCount} transactions carry a settlement receipt.
              </p>
              <p>
                <span className="block text-[11px] uppercase tracking-wider text-ink-faint">Reseller packages listed</span>
                <span className="mt-1 block text-lg font-semibold tabular-nums text-ink">{view.commerce.packagesListed}</span>
                positive-margin packages on the marketplace.
              </p>
            </div>
          </section>

          <section className="mt-6">
            <h2 className="text-[15px] font-semibold text-ink">How these numbers are built</h2>
            <ul className="mt-2 space-y-1.5">
              {view.notes.map((n) => (
                <li key={n} className="flex gap-2 text-[12.5px] leading-relaxed text-ink-soft">
                  <span aria-hidden className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-ink-faint" />
                  {n}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
