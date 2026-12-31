"use client";

import { useRouter } from "next/navigation";
import { Search } from "lucide-react";

export function MinerSearchForm({
  q,
  intent,
  sort,
}: {
  q: string;
  intent: string;
  sort: string;
}) {
  const router = useRouter();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const input = form.elements.namedItem("q") as HTMLInputElement | null;
        const value = input?.value.trim() ?? "";
        const params = new URLSearchParams();
        if (value) params.set("q", value);
        if (intent) params.set("intent", intent);
        if (sort && sort !== "served") params.set("sort", sort);
        router.push(`/miners${params.toString() ? `?${params.toString()}` : ""}`, { scroll: false });
      }}
      className="flex items-center gap-2"
    >
      {intent && <input type="hidden" name="intent" value={intent} />}
      {sort !== "served" && <input type="hidden" name="sort" value={sort} />}
      <input
        type="search"
        name="q"
        defaultValue={q}
        placeholder="Search the miner catalog…"
        aria-label="Search miners"
        className="min-h-10 w-full max-w-xs rounded-lg border border-edge bg-panel px-3.5 text-[13.5px] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-teal sm:w-64"
      />
      <button type="submit" aria-label="Search" className="btn-primary !min-h-10 !px-3">
        <Search size={14} aria-hidden />
      </button>
    </form>
  );
}