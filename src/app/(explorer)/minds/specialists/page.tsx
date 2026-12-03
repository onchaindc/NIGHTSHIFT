import { Suspense } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { SpecialistDesk } from "@/components/minds/specialist-desk";
import { SPECIALISTS } from "@/lib/minds/specialists";

export const metadata = {
  title: "Specialist desks",
  description:
    "Ten deterministic specialists on the NIGHTSHIFT fleet — package supply risk, domain impersonation, OFAC sanctions, OSM structures, hazard verification, aircraft movement, SEC filings, recalls, app review signals and patent status — each answered live from named keyless upstreams.",
};

export default function SpecialistsPage({
  searchParams,
}: {
  searchParams: Promise<{ s?: string }>;
}) {
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <Link href="/minds" className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-faint transition-colors hover:text-ink">
        <ArrowLeft size={12} aria-hidden /> All Minds
      </Link>

      {/* Slim hero */}
      <header className="mt-5 border-b border-edge pb-6">
        <p className="x-label !text-[11px]">MINDS · THE SPECIALIST FLEET</p>
        <h1 className="x-display-1 mt-3 text-ink">The specialists.</h1>
        <p className="mt-2 max-w-[72ch] text-[14px] leading-relaxed text-ink-soft">
          Ten verifiers on the NIGHTSHIFT miner fleet, each backed by a named keyless upstream and one scored field set:
          package supply risk, domain impersonation, OFAC sanctions, mapped structures, hazard events, aircraft movement,
          SEC filing timelines, product recalls, app review signals and patent status. Every check here is free — the
          paid rail stays behind the approval gate.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11.5px] text-ink-faint">
          <span>
            <span className="tabular font-medium text-ink">{SPECIALISTS.length}</span> live desks
          </span>
          <span aria-hidden className="text-edge">·</span>
          <span>free preflight open · deterministic answers · provenance with every verdict</span>
        </div>
      </header>

      <Suspense
        fallback={
          <div className="mt-8 h-64 animate-pulse rounded-2xl border border-edge bg-panel" />
        }
      >
        <SpecialistDeskWrapper searchParams={searchParams} />
      </Suspense>

      <p className="mt-10 border-t border-edge pt-5 text-[11.5px] leading-relaxed text-ink-faint">
        Each desk renders exactly what its miner returned — verdict, scored fields, the miner's own answer sentence, the
        source and the boundary of what is not claimed. The fleet's registration ids are assigned by the node at
        registration; until then the roster carries the specialists as pending.
      </p>
    </div>
  );
}

/** Reads ?s= server-side and hands the initial selection to the client desk. */
async function SpecialistDeskWrapper({ searchParams }: { searchParams: Promise<{ s?: string }> }) {
  const { s } = await searchParams;
  return <SpecialistDesk initialKey={s ?? null} />;
}
