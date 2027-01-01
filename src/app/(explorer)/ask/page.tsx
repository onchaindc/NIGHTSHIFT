import type { Metadata } from "next";

import { HiveDashboard } from "@/components/hive/hive-dashboard";

export const metadata: Metadata = {
  title: "Ask — NightShift",
  description:
    "One question. Several miners. Each answer ships with its receipt. Ask a question, watch the miners work in parallel, and read the answer brief. Deep verification is opt-in.",
};

export const dynamic = "force-dynamic";

/**
 * Ask — one question, several miners, answers with receipts.
 */
export default function OverviewPage() {
  return <HiveDashboard />;
}
