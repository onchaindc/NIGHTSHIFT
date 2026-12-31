import Link from "next/link";

import { fetchIntents, fetchMiners } from "@/lib/explorer/network";
import { MinersBrowser } from "@/components/explorer/miners-browser";

export const metadata = { title: "Network" };
export const dynamic = "force-dynamic";

export default async function MinersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; intent?: string; page?: string; sort?: string }>;
}) {
  const { q = "", intent = "", page = "1", sort = "served" } = await searchParams;
  const sortKey = sort === "new" || sort === "recent" ? sort : "served";
  const [fetched, intents] = await Promise.all([fetchMiners(), fetchIntents()]);

  if (fetched.status !== "ok") {
    return (
      <div className="mx-auto max-w-3xl px-4 py-24 sm:px-6">
        <p className="x-eyebrow">The network</p>
        <h1 className="x-display-1 mt-4 text-ink">Miner catalog unavailable</h1>
        <p className="mt-4 max-w-[60ch] text-[14px] leading-relaxed text-ink-soft">
          The public node at devnode.telegraphprotocol.com could not be reached, so no miners are listed rather than a
          cached or invented list. Detail: <span className="tabular text-[12px]">{fetched.detail}</span>
        </p>
        <Link href="/" className="btn-quiet mt-6 !min-h-9">
          Back to overview
        </Link>
      </div>
    );
  }

  if (intents.status !== "ok") {
    return (
      <div className="mx-auto max-w-3xl px-4 py-24 sm:px-6">
        <p className="x-eyebrow">The network</p>
        <h1 className="x-display-1 mt-4 text-ink">Intents registry unavailable</h1>
        <p className="mt-4 max-w-[60ch] text-[14px] leading-relaxed text-ink-soft">
          The intent list could not be fetched, so miners cannot be grouped by intent right now. Retry shortly.
        </p>
        <Link href="/" className="btn-quiet mt-6 !min-h-9">
          Back to overview
        </Link>
      </div>
    );
  }

  return (
    <MinersBrowser
      miners={fetched.payload}
      intents={intents.payload}
      initialQ={q}
      initialIntent={intent}
      initialSort={sortKey}
    />
  );
}
