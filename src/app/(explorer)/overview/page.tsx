import type { Metadata } from "next";

import { HiveDashboard } from "@/components/hive/hive-dashboard";

export const metadata: Metadata = {
  title: "Overview — Hive",
  description:
    "One question. Several miners. One checked answer. Ask a question, watch the miners work in parallel, and read the verified brief.",
};

export const dynamic = "force-dynamic";

/**
 * Overview — the Hive, and only the Hive.
 *
 * The front page of the Explorer is the orchestration view: one question is
 * split into checks, real NIGHTSHIFT miners answer in parallel, and an
 * independent verifier checks the answers. The old task card, playbook chips,
 * spend rail, watchlist and footer directory cards are gone.
 */
export default function OverviewPage() {
  return <HiveDashboard />;
}
