import type { Metadata } from "next";

import { HiveDashboard } from "@/components/hive/hive-dashboard";

export const metadata: Metadata = {
  title: "Hive — parallel agents",
  description:
    "Ask one question. A team of NIGHTSHIFT miners answers in parallel, then an independent verifier checks the combined answers — live, free and keyless.",
};

export const dynamic = "force-dynamic";

export default function HivePage() {
  return <HiveDashboard />;
}
