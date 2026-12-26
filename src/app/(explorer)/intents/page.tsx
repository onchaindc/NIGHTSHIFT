import Link from "next/link";
import { Search } from "lucide-react";

import { fetchIntents, intentLifecycleCounts, type NetworkIntent } from "@/lib/explorer/network";

export const metadata = { title: "Intents" };
export const dynamic = "force-dynamic";

type Lifecycle = "all" | "active" | "registered";
type SortKey = "coverage" | "az";

const LIFECYCLES: Array<{ key: Lifecycle; label: string }> = [
  { key: "all", label: "All" },
  { key: "active", label: "Active now" },
  { key: "registered", label: "Registered" },
];

const SORTS: Array<{ key: SortKey; label: string }> = [
  { key: "coverage", label: "Deepest coverage" },
  { key: "az", label: "A–Z" },
];

function lifecycleHref(params: { nextLifecycle: Lifecycle; nextSort: SortKey; q?: string }): string {
  const query = new URLSearchParams();
  if (params.q) query.set("q", params.q);
  if (params.nextLifecycle !== "all") query.set("lifecycle", params.nextLifecycle);
  if (params.nextSort !== "coverage") query.set("sort", params.nextSort);
  const qs = query.toString();
  return `/intents${qs ? `?${qs}` : ""}`;
}

export default async function IntentsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; lifecycle?: string; sort?: string }>;
}) {
  const { q = "", lifecycle = "all", sort = "coverage" } = await searchParams;
  const lifecycleKey: Lifecycle = lifecycle === "active" || lifecycle === "registered" ? lifecycle : "all";
  const sortKey: SortKey = sort === "az" ? "az" : "coverage";
  const fetched = await fetchIntents();

  if (fetched.status !== "ok") {
    return (
      <div className="mx-auto max-w-3xl px-4 py-24 sm:px-6">
        <p className="x-eyebrow">Intents</p>
        <h1 className="x-display-1 mt-4 text-ink">Intent registry unavailable</h1>
        <p className="mt-4 max-w-[60ch] text-[14px] leading-relaxed text-ink-soft">
          The canonical intent list could not be fetched: <span className="tabular text-[12px]">{fetched.detail}</span>{" "}
          Nothing is shown rather than a cached or invented list.
        </p>
        <Link href="/" className="btn-quiet mt-6 !min-h-9">Back to overview</Link>
      </div>
    );
  }

  const counts = intentLifecycleCounts(fetched.payload);
  const qTrim = q.trim().toLowerCase();
  const matched = qTrim
    ? fetched.payload.filter(
        (i) =>
          i.intent_name?.toLowerCase().includes(qTrim) ||
          i.intent_id?.toLowerCase().includes(qTrim) ||
          i.description?.toLowerCase().includes(qTrim),
      )
    : fetched.payload;

  // The lifecycle filter uses the node's own states — a `registered` intent is
  // canonical on chain but not yet actively served, so filtering by `active`
  // would hide it. Unspecified states (the node changed shape) live only under
  // "All", never silently merged into `active`.
  const pool = [...matched].filter((i) =>
    lifecycleKey === "all" ? true : (i.lifecycle_state ?? "").toLowerCase() === lifecycleKey,
  );
  pool.sort((a, b) =>
    sortKey === "az"
      ? (a.intent_name ?? a.intent_id).localeCompare(b.intent_name ?? b.intent_id)
      : b.miner_count - a.miner_count ||
        (a.intent_name ?? a.intent_id).localeCompare(b.intent_name ?? b.intent_id),
  );

  const canonicalCount = fetched.payload.filter((i) => i.canonical).length;
  const chip = (activeState: boolean) =>
    `rounded-[6px] border px-3 py-1.5 text-[12px] font-medium transition-colors ${
      activeState
        ? "border-teal bg-teal/5 text-teal"
        : "border-edge bg-panel text-ink-soft hover:border-teal hover:text-teal"
    }`;

  return (
    <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="x-eyebrow">{canonicalCount} canonical intents</p>
          <h1 className="x-display-1 mt-3 text-ink">{pool.length.toLocaleString()} named kinds of question</h1>
          <p className="mt-3 max-w-[64ch] text-[14px] leading-relaxed text-ink-soft">
            Intents are the network&apos;s shared vocabulary. Miners declare the intents they serve, and evaluation
            scores them per intent each epoch, so the catalog is the right lens for browsing capability.{" "}
            {counts.registered > 0 && (
              <>
                {counts.registered} more {counts.registered === 1 ? "is" : "are"} registered on chain and not yet
                actively served — the network&apos;s visible growth edge.
              </>
            )}
          </p>
        </div>
        <form action="/intents" method="GET" className="flex items-center gap-2">
          {lifecycleKey !== "all" && <input type="hidden" name="lifecycle" value={lifecycleKey} />}
          {sortKey !== "coverage" && <input type="hidden" name="sort" value={sortKey} />}
          <input
            type="search"
            name="q"
            defaultValue={q.trim()}
            placeholder="Search intents…"
            aria-label="Search intents"
            className="min-h-10 w-full max-w-xs rounded-lg border border-edge bg-panel px-3.5 text-[13.5px] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-teal sm:w-64"
          />
          <button type="submit" aria-label="Search" className="btn-primary !min-h-10 !px-3">
            <Search size={14} aria-hidden />
          </button>
        </form>
      </div>

      {/* Lifecycle and order, as real navigation: server-filtered, server-sorted */}
      <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="x-label mr-1">Lifecycle</span>
          {LIFECYCLES.map((option) => (
            <Link
              key={option.key}
              href={lifecycleHref({ nextLifecycle: option.key, nextSort: sortKey, q: q.trim() })}
              aria-current={lifecycleKey === option.key ? "page" : undefined}
              className={chip(lifecycleKey === option.key)}
            >
              {option.label}
              <span className="tabular ml-1.5 text-ink-faint">
                {option.key === "all"
                  ? fetched.payload.length
                  : option.key === "active"
                    ? counts.active
                    : counts.registered}
              </span>
            </Link>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="x-label mr-1">Order</span>
          {SORTS.map((option) => (
            <Link
              key={option.key}
              href={lifecycleHref({ nextLifecycle: lifecycleKey, nextSort: option.key, q: q.trim() })}
              aria-current={sortKey === option.key ? "page" : undefined}
              className={chip(sortKey === option.key)}
            >
              {option.label}
            </Link>
          ))}
        </div>
      </div>
      {qTrim && (
        <p className="x-label mt-3">
          SEARCH: “{q.trim()}” · {matched.length.toLocaleString()} MATCH{matched.length === 1 ? "" : "ES"}
          <Link href={lifecycleHref({ nextLifecycle: lifecycleKey, nextSort: sortKey })} className="ml-3 underline decoration-dotted hover:text-amber">
            clear search
          </Link>
        </p>
      )}

      {pool.length === 0 ? (
        <div className="mt-12 rounded-lg border border-edge bg-panel p-8">
          <p className="text-[13px] font-semibold text-ink">No matches</p>
          <p className="mt-3 text-[14px] text-ink-soft">
            No intent in the registry matches this search and filter. Clear the filters and try again.
          </p>
        </div>
      ) : (
        <ul className="mt-10 divide-y divide-edge border-y border-edge">
          {pool.map((i) => {
            const name = i.intent_name ?? i.intent_id;
            const state = (i.lifecycle_state ?? "").toLowerCase();
            return (
              <li key={name}>
                <Link
                  href={`/intents/${encodeURIComponent(name)}`}
                  className="group flex flex-wrap items-baseline gap-x-4 gap-y-1 px-2 py-4 transition-colors hover:bg-panel"
                >
                  <span className="tabular w-full shrink-0 text-[12px] font-medium text-ink group-hover:text-teal sm:w-44">
                    {name.toLowerCase().replaceAll("_", " ")}
                  </span>
                  <span className="min-w-0 flex-1 text-[12.5px] leading-relaxed text-ink-soft line-clamp-2">
                    {i.description ?? "No description published."}
                  </span>
                  <span className="flex shrink-0 items-baseline gap-2">
                    {i.class && (
                      <span className="rounded border border-edge bg-panel px-1.5 py-0.5 text-[10.5px] text-ink-faint">
                        {i.class}
                      </span>
                    )}
                    {state === "registered" && (
                      <span className="rounded border border-amber/40 bg-amber-soft/40 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-deep">
                        coming online
                      </span>
                    )}
                    <span className="tabular text-[11.5px] text-ink-faint">{i.miner_count} miners →</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
