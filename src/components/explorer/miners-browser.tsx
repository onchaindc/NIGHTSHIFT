"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Search } from "lucide-react";

import { ParticipantCard } from "@/components/explorer/participant-card";
import type { NetworkMiner, NetworkIntent } from "@/lib/explorer/network";

const PAGE_SIZE = 60;

type MinerSort = "served" | "new" | "recent";

const SORTS: Array<{ key: MinerSort; label: string }> = [
  { key: "served", label: "Most served" },
  { key: "new", label: "Newest" },
  { key: "recent", label: "Recently scored" },
];

function timeValue(value?: string): number {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function match(miner: NetworkMiner, q: string): boolean {
  const needle = q.toLowerCase();
  if (!needle) return true;
  if (miner.name?.toLowerCase().includes(needle)) return true;
  if (miner.slug?.toLowerCase().includes(needle)) return true;
  if (miner.protocol?.toLowerCase().includes(needle)) return true;
  if (miner.description?.toLowerCase().includes(needle)) return true;
  return (miner.supported_intents ?? []).some((i) => i.toLowerCase().includes(needle));
}

function friendly(s: string): string {
  return s.toLowerCase().replaceAll("_general", "").replaceAll(/_/g, " ");
}

export function MinersBrowser({
  miners,
  intents,
  initialQ = "",
  initialIntent = "",
  initialSort = "served",
}: {
  miners: NetworkMiner[];
  intents: NetworkIntent[];
  initialQ?: string;
  initialIntent?: string;
  initialSort?: string;
}) {
  const [q, setQ] = useState(initialQ);
  const [intentSlug, setIntentSlug] = useState(initialIntent);
  const [sortKey, setSortKey] = useState<MinerSort>(
    initialSort === "new" || initialSort === "recent" ? initialSort : "served",
  );
  const [page, setPage] = useState(1);

  const topIntents = useMemo(
    () => [...intents].sort((a, b) => b.miner_count - a.miner_count).slice(0, 12),
    [intents],
  );

  const pool = useMemo(() => {
    let p: NetworkMiner[] = miners;
    if (intentSlug) {
      const named = intents.find((i) => i.intent_name === intentSlug);
      const needles = [intentSlug, named?.intent_id ?? ""].filter(Boolean).map((s) => s.toUpperCase());
      p = p.filter((m) => (m.supported_intents ?? []).some((si) => needles.includes(si.toUpperCase())));
    }
    const qTrim = q.trim();
    if (qTrim) p = p.filter((m) => match(m, qTrim));
    p = [...p].sort((a, b) => {
      if (sortKey === "new") return timeValue(b.registered_at) - timeValue(a.registered_at) || a.name.localeCompare(b.name);
      if (sortKey === "recent") return timeValue(b.last_scored_at) - timeValue(a.last_scored_at) || a.name.localeCompare(b.name);
      return (b.total_requests_served ?? 0) - (a.total_requests_served ?? 0) || a.name.localeCompare(b.name);
    });
    return p;
  }, [miners, intents, intentSlug, q, sortKey]);

  const total = pool.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageN = Math.min(totalPages, Math.max(1, page));
  const startIdx = (pageN - 1) * PAGE_SIZE;
  const slice = pool.slice(startIdx, startIdx + PAGE_SIZE);

  const qTrim = q.trim();

  function resultRange(shown: number, totalN: number, start: number): string {
    if (totalN === 0) return "NO MINERS";
    if (shown === 0) return `0 OF ${totalN.toLocaleString()}`;
    return `SHOWING ${start + 1}–${Math.min(start + shown, totalN)} OF ${totalN.toLocaleString()}`;
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="x-eyebrow">The network — live</p>
          <h1 className="x-display-1 mt-3 text-ink">
            {total.toLocaleString()} specialist{total === 1 ? "" : "s"} answering
          </h1>
          <p className="mt-3 max-w-[60ch] text-[14px] leading-relaxed text-pretty text-ink-soft">
            Independent services with published endpoints and prices; the network routes each question to the best
            available one automatically.{" "}
            {sortKey === "new" ? "Newest registrations first." : sortKey === "recent" ? "Most recently scored first." : "Ordered by reported volume."}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span className="x-label mr-1">Order</span>
            {SORTS.map((option) => (
              <button
                key={option.key}
                type="button"
                onClick={() => { setSortKey(option.key); setPage(1); }}
                aria-current={sortKey === option.key ? "page" : undefined}
                className={`rounded-[6px] border px-3 py-1.5 text-[11.5px] font-medium transition-colors ${
                  sortKey === option.key ? "border-teal bg-teal/5 text-teal" : "border-edge bg-panel text-ink-soft hover:border-teal hover:text-teal"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
        <form
          onSubmit={(e) => e.preventDefault()}
          className="flex items-center gap-2"
        >
          <input
            type="search"
            value={q}
            onChange={(e) => { setQ(e.target.value); setPage(1); }}
            placeholder="Search the miner catalog…"
            aria-label="Search miners"
            className="min-h-10 w-full max-w-xs rounded-lg border border-edge bg-panel px-3.5 text-[13.5px] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-teal sm:w-64"
          />
          <button type="submit" aria-label="Search" className="btn-primary !min-h-10 !px-3">
            <Search size={14} aria-hidden />
          </button>
        </form>
      </div>

      {!intentSlug && (
        <div className="mt-7">
          <span className="x-label block sm:hidden">Filter by intent</span>
          <div className="-mx-4 mt-2 flex snap-x gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:mt-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
            <span className="x-label hidden self-center sm:block">Filter by intent</span>
            {topIntents.map((i) => (
              <button
                key={i.intent_name ?? i.intent_id}
                type="button"
                onClick={() => { setIntentSlug(i.intent_name ?? i.intent_id ?? ""); setPage(1); }}
                className="shrink-0 snap-start rounded-[6px] border border-edge bg-panel px-3 py-1.5 text-[12px] text-ink-soft transition-colors hover:border-teal hover:text-teal"
              >
                {friendly(i.intent_name ?? i.intent_id)} <span className="tabular ml-1.5 text-ink-faint">{i.miner_count}</span>
              </button>
            ))}
          </div>
          <div className="mt-2 sm:mt-1">
            <Link href="/intents" className="text-[12px] text-amber underline decoration-amber/40 underline-offset-4 hover:text-amber-soft">
              All {intents.length} intents, searchable →
            </Link>
          </div>
        </div>
      )}
      {intentSlug && (
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <span className="rounded-[6px] border border-teal bg-teal/5 px-3 py-1.5 text-[12px] font-medium text-teal">
            Intent: {intentSlug}
          </span>
          <button
            type="button"
            onClick={() => { setIntentSlug(""); setPage(1); }}
            className="text-[12px] text-amber underline decoration-amber/40 underline-offset-4 hover:text-amber-soft"
          >
            Clear intent filter
          </button>
        </div>
      )}
      {qTrim && (
        <p className="x-label mt-3">
          SEARCH: “{qTrim}” · {total.toLocaleString()} MATCH{total === 1 ? "" : "ES"}
          <button
            type="button"
            onClick={() => { setQ(""); setPage(1); }}
            className="ml-3 underline decoration-dotted hover:text-amber"
          >
            clear search
          </button>
        </p>
      )}

      <div id="miner-results" className="mt-8 scroll-mt-24">
        <div className="flex flex-wrap items-center justify-between gap-2 border-y border-edge py-2.5">
          <p className="x-label">
            {resultRange(slice.length, total, startIdx)} · {SORTS.find((o) => o.key === sortKey)?.label.toUpperCase()}
          </p>
          <p className="text-[11px] text-ink-faint">
            {sortKey === "served" ? "Ranked by reported requests served" : sortKey === "new" ? "Registration time, newest first" : "Most recent evaluator score first"}
          </p>
        </div>

        {slice.length === 0 ? (
          <div className="mt-6 rounded-lg border border-edge bg-panel p-8">
            <p className="x-tag">NO MATCHES</p>
            <p className="mt-3 text-[14px] text-ink-soft">
              No miner in the registry matches this search. Try a broader query or clear the filters.
            </p>
          </div>
        ) : (
          <ul className="mt-4 grid gap-4 lg:grid-cols-2">
            {slice.map((m) => (
              <li key={m.slug ?? m.id} className="rise-in-item min-w-0">
                <ParticipantCard participant={m} showDates={sortKey !== "served"} />
              </li>
            ))}
          </ul>
        )}

        {total > PAGE_SIZE && (
          <nav aria-label="Pagination" className="mt-10 flex items-center justify-between border-t border-edge pt-6">
            {startIdx > 0 ? (
              <button type="button" onClick={() => setPage(pageN - 1)} className="btn-quiet !min-h-9">
                Previous
              </button>
            ) : (
              <span />
            )}
            <p className="x-label">
              PAGE {pageN} · SHOWING {startIdx + 1}–{Math.min(startIdx + PAGE_SIZE, total)} OF {total.toLocaleString()}
            </p>
            {startIdx + PAGE_SIZE < total ? (
              <button type="button" onClick={() => setPage(pageN + 1)} className="btn-quiet !min-h-9">
                Next
              </button>
            ) : (
              <span />
            )}
          </nav>
        )}
      </div>

      <section aria-label="How the network works" className="mt-14 rounded-2xl border border-edge bg-panel/60 px-5 py-5">
        <p className="x-label">How a question travels</p>
        <ol className="mt-3 grid gap-x-6 gap-y-2 text-[12.5px] leading-relaxed text-ink-soft sm:grid-cols-2 lg:grid-cols-4">
          <li><span className="font-semibold text-ink">1 · Ask.</span> You pick a question; the network routes it. <Link href="/terminal" className="text-teal underline decoration-teal/30 underline-offset-2 hover:decoration-teal">Try the Terminal</Link></li>
          <li><span className="font-semibold text-ink">2 · Answer.</span> Specialists respond; prices are public per ask.</li>
          <li><span className="font-semibold text-ink">3 · Score.</span> Evaluators grade every round. <Link href="/evaluators" className="text-teal underline decoration-teal/30 underline-offset-2 hover:decoration-teal">How scoring works</Link></li>
          <li><span className="font-semibold text-ink">4 · Confirm.</span> Validators finalize settlement. <Link href="/signals" className="text-teal underline decoration-teal/30 underline-offset-2 hover:decoration-teal">Latest answers</Link></li>
        </ol>
      </section>
    </div>
  );
}
