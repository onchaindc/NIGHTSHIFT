import type { Metadata } from "next";

import { HiveDashboard } from "@/components/hive/hive-dashboard";

export const metadata: Metadata = {
  title: "Ask — NightShift",
  description:
    "One question. Several miners. One checked answer. Ask a question, watch the miners work in parallel, and read the answer brief with its receipts.",
};

export const dynamic = "force-dynamic";

/**
 * Ask — one question, several miners, one checked answer.
 */
export default function OverviewPage() {
  return <HiveDashboard />;
}
