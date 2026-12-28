import type { Metadata } from "next";

import { CascadeClient } from "@/components/cascade/cascade-client";
import { INCIDENTS, SIM_TARGETS } from "@/lib/cascade/incidents";

export const metadata: Metadata = {
  title: "Telegraph Cascade — see what an outage could do to you",
  description:
    "When an Australian company is hacked or goes offline, Cascade shows who else is affected and how it could reach you. Plain-language answers, a map of the consequences, and a source for every fact.",
};

export const dynamic = "force-dynamic";

export default function CascadePage() {
  const seed = { incidents: INCIDENTS, simTargets: SIM_TARGETS, generatedAt: new Date().toISOString() };
  return <CascadeClient seed={seed} />;
}
