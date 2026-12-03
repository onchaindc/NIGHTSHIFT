import ReliabilityClient from "@/components/reliability/reliability-client";

export const metadata = { title: "Service assurance" };
export const dynamic = "force-dynamic";

/**
 * Reliability · Payment Infrastructure Reliability & Service Assurance — the
 * founder-directed workflow anchored on Season II brief #44 (measure SLA
 * breaches and recoverable credits) with #42 as the intelligence layer
 * (degradation trending before outage). Monitor → detect → investigate →
 * quantify → verify → report, built on the app's proven paid-ask rails and the
 * Praman Desk cross-verification; live public status feeds plus clearly
 * labeled simulated telemetry and example SLA terms.
 */
export default function ReliabilityPage() {
  return <ReliabilityClient />;
}
