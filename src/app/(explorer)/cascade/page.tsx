import type { Metadata } from "next";

import { CascadeClient } from "@/components/cascade/cascade-client";
import { INCIDENTS, SIM_TARGETS } from "@/lib/cascade/incidents";

export const metadata: Metadata = {
  title: "Telegraph Cascade — Australian cyber-impact intelligence",
  description:
    "An interactive intelligence map of Australia: incidents, multi-order consequences, shared-infrastructure exposure, scenarios, Detonate simulations, historical replay and My Footprint enterprise exposure — every node carrying its evidence, provenance and open questions.",
};

export const dynamic = "force-dynamic";

export default function CascadePage() {
  const seed = { incidents: INCIDENTS, simTargets: SIM_TARGETS, generatedAt: new Date().toISOString() };
  return <CascadeClient seed={seed} />;
}
