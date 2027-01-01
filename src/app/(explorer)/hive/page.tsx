import type { Metadata } from "next";

import { HiveDashboard } from "@/components/hive/hive-dashboard";

export const metadata: Metadata = {
  title: "Hive — parallel miners, one checked answer",
  description:
    "Ask one question. Real NIGHTSHIFT miners answer in parallel, then an independent verifier checks their answers — live, free and keyless.",
};

export const dynamic = "force-dynamic";

export default function HivePage() {
  return <HiveDashboard />;
}
