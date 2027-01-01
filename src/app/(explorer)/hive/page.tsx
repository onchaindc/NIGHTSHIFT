import type { Metadata } from "next";

import { HiveDashboard } from "@/components/hive/hive-dashboard";

export const metadata: Metadata = {
  title: "Hive — parallel miners, answers with receipts",
  description:
    "Ask one question. Real NIGHTSHIFT miners answer in parallel. Each answer ships with its receipt; deep verification is opt-in — live, free and keyless.",
};

export const dynamic = "force-dynamic";

export default function HivePage() {
  return <HiveDashboard />;
}
