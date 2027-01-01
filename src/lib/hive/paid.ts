/**
 * Beehive paid planning — external Telegraph agents for uncovered intents.
 *
 * For every intent no free NIGHTSHIFT miner serves, the live miner catalog is
 * ranked (same scorer as the explorer) and the top external miner is probed
 * with an UNPAID ask. The node's 402 challenge is the real price and the real
 * payment contract; nothing is signed here. The priced plan is then turned
 * into an engine task that parks at the human approval gate, so no money moves
 * until a person approves that exact plan.
 */

import type { NetworkMiner } from "@/lib/explorer/network";
import { rankMinersForIntent } from "@/lib/overview/answer-board";
import { FLEET_REGISTRY } from "@/lib/fleet-registry";
import {
  probeAsk,
  type AskRequestSpec,
  type ProbeOutcome,
} from "@/lib/terminal/ask";
import { createTask, type CreateTaskInput } from "@/lib/engine/engine";
import type { PlanStep, TaskRecord, VerificationCriteria } from "@/lib/engine/types";
import type { TreasuryGrant } from "@/lib/payments/treasury";
import type { HiveAgentPlan, HivePlan, HiveUncoveredIntent } from "./types";

/** Never plan more paid asks than this for one question. */
export const MAX_PAID_AGENTS = 1;

const OWN_FLEET_SLUGS = new Set(
  FLEET_REGISTRY.flatMap((entry) => [entry.slug.toLowerCase(), entry.dir.toLowerCase()]),
);

/** True when a catalog miner is part of this deployment's own free fleet. */
export function isOwnFleetMiner(miner: Pick<NetworkMiner, "slug" | "name">): boolean {
  const slug = (miner.slug ?? "").toLowerCase();
  const name = (miner.name ?? "").toLowerCase();
  if (slug.includes("nightshift") || name.includes("nightshift")) return true;
  return OWN_FLEET_SLUGS.has(slug);
}

export interface PaidPlannerDeps {
  /** Unpaid probe: returns the live 402 challenge (price + contract) or a refusal. */
  probe: (spec: AskRequestSpec) => Promise<ProbeOutcome>;
  now: () => number;
}

export function defaultPaidPlannerDeps(): PaidPlannerDeps {
  return { probe: probeAsk, now: () => Date.now() };
}

export interface PaidPlanResult {
  agents: HiveAgentPlan[];
  /** Uncovered intents that could not be priced, with the honest reason. */
  skipped: Array<{ intent: string; miner: string | null; reason: string }>;
}

interface PricedCandidate {
  uncovered: HiveUncoveredIntent;
  miner: NetworkMiner;
  query: string;
  priceUsdCents: number;
  score: number | null;
  approvedOffer: NonNullable<HiveAgentPlan["approvedOffer"]>;
  approvedRails: NonNullable<HiveAgentPlan["approvedRails"]>;
}

/**
 * Plan paid Telegraph agents for uncovered intents. Ranks the live external
 * catalog by evaluator score, probes each top-ranked miner for free, and keeps
 * only offers the node actually priced. A miner that cannot be priced is
 * reported as skipped, never given an invented price.
 */
export async function planPaidAgents(args: {
  uncovered: HiveUncoveredIntent[];
  miners: NetworkMiner[];
  /** The caller's wallet address, when signed in: their own miners rank first. */
  preferWallet?: string | null;
  deps?: Partial<PaidPlannerDeps>;
}): Promise<PaidPlanResult> {
  if (args.uncovered.length === 0 || args.miners.length === 0) {
    return { agents: [], skipped: [] };
  }
  const deps = { ...defaultPaidPlannerDeps(), ...(args.deps ?? {}) };
  // Paid paths may route to our own miners too (when they are published as
  // paid Telegraph agents for an uncovered intent), not only external ones.
  const candidates = args.miners;
  const targets = args.uncovered.slice(0, MAX_PAID_AGENTS);
  const skipped: PaidPlanResult["skipped"] = [];

  const priced = await Promise.all(
    targets.map(async (uncovered): Promise<PricedCandidate | null> => {
      // The dollar follows the rank: a signed-in wallet does not jump ahead of a
      // higher-scored miner on the paid path.
      const ranked = rankMinersForIntent(candidates, uncovered.intent);
      if (ranked.length === 0) {
        skipped.push({
          intent: uncovered.intent,
          miner: null,
          reason: "no Telegraph miner in the live catalog serves this intent",
        });
        return null;
      }
      const query = (uncovered.query ?? "").trim() || uncovered.label || uncovered.intent;
      // One best-ranked miner per intent: probe only the top candidate. A
      // refused or unpriceable miner is reported as skipped instead of
      // fanning out to the next candidate, so the paid cost stays to one ask.
      const ATTEMPTS = Math.min(1, ranked.length);
      const tried: string[] = [];
      for (let i = 0; i < ATTEMPTS; i += 1) {
        const entry = ranked[i];
        const miner = entry.miner;
        const minerLabel = miner.name || miner.slug || miner.id;
        const spec: AskRequestSpec = { query, minerId: miner.id };
        let probed: ProbeOutcome;
        try {
          probed = await deps.probe(spec);
        } catch (err) {
          tried.push(`${minerLabel}: probe failed (${err instanceof Error ? err.message : String(err)})`);
          continue;
        }
        if (probed.kind !== "challenge") {
          tried.push(
            `${minerLabel}: ${
              probed.kind === "rejected" ? `node refused (HTTP ${probed.status})` : probed.detail
            }`,
          );
          continue;
        }
        const priceUsdCents = Math.round(probed.pricedOffer.amountCents);
        if (!Number.isFinite(priceUsdCents) || priceUsdCents <= 0) {
          tried.push(`${minerLabel}: no usable price`);
          continue;
        }
        const offeredRails =
          probed.rails && probed.rails.length > 0
            ? probed.rails
            : [
                {
                  network: probed.approvedOffer.network,
                  asset: probed.approvedOffer.asset,
                  payTo: probed.approvedOffer.payTo,
                  amount: probed.approvedOffer.amount,
                  amountCents: probed.pricedOffer.amountCents,
                },
              ];
        return {
          uncovered,
          miner,
          query,
          priceUsdCents,
          score: entry.score,
          approvedOffer: {
            scheme: probed.approvedOffer.scheme,
            network: probed.approvedOffer.network,
            asset: probed.approvedOffer.asset,
            payTo: probed.approvedOffer.payTo,
            amount: probed.approvedOffer.amount,
          },
          approvedRails: offeredRails.map((r) => ({
            network: r.network,
            asset: r.asset,
            payTo: r.payTo,
            amount: r.amount,
            amountCents: r.amountCents,
          })),
        };
      }
      skipped.push({
        intent: uncovered.intent,
        miner: tried.length > 0 ? tried[0].split(":")[0] : null,
        reason: tried.length > 0 ? tried.join("; ") : "no candidate priced",
      });
      return null;
    }),
  );

  const agents: HiveAgentPlan[] = [];
  for (const candidate of priced) {
    if (!candidate) continue;
    const { uncovered, miner } = candidate;
    agents.push({
      id: `paid-${agents.length + 1}`,
      role: `${uncovered.label || uncovered.intent} · paid Telegraph`,
      label: uncovered.label || uncovered.intent,
      minerSlug: miner.slug || miner.id,
      dir: "",
      endpoint: `/engine/v1/ask/${encodeURIComponent(String(miner.id))}`,
      intent: uncovered.intent,
      query: candidate.query,
      paid: true,
      minerId: String(miner.id),
      priceUsdCents: candidate.priceUsdCents,
      score: candidate.score,
      approvedOffer: candidate.approvedOffer,
      approvedRails: candidate.approvedRails,
    });
  }
  // Later uncovered intents are named and left unpaid: one paid ask per
  // question, so they are not charged and do not vanish from the plan.
  for (const uncovered of args.uncovered.slice(MAX_PAID_AGENTS)) {
    skipped.push({
      intent: uncovered.intent,
      miner: null,
      reason: "left unpaid: one paid ask per question",
    });
  }
  return { agents, skipped };
}

/** Total live price of the paid agents, in USD cents. */
export function paidCeilingCents(agents: HiveAgentPlan[]): number {
  return agents.reduce((sum, agent) => sum + Math.round(agent.priceUsdCents ?? 0), 0);
}

/**
 * Merge priced paid agents into the free plan: the uncovered intents they
 * cover leave the uncovered list, and the plan is no longer "unavailable"
 * just because no free miner served the question.
 */
export function mergePaidPlan(freePlan: HivePlan, paidAgents: HiveAgentPlan[]): HivePlan {
  if (paidAgents.length === 0) return freePlan;
  const agents = [...freePlan.agents, ...paidAgents];
  const ceiling = paidCeilingCents(paidAgents);
  const covered = new Set(paidAgents.map((a) => a.intent));
  return {
    ...freePlan,
    agents,
    teamSize: agents.length,
    uncovered: freePlan.uncovered.filter((u) => !covered.has(u.intent)),
    unavailable: undefined,
    rationale: `${freePlan.rationale} ${paidAgents.length} uncovered intent(s) priced with external Telegraph miner(s) at $${(ceiling / 100).toFixed(2)} total — paid agents start only after human approval.`,
  };
}

export interface CreateHivePaidTaskInput {
  runId: string;
  question: string;
  paidAgents: HiveAgentPlan[];
  /** Wallet owner of the plan (omitted for the operator). */
  owner?: string;
  origin?: CreateTaskInput["origin"];
  /** Treasury Mode grant: the treasury sponsors the asks, so they start right away. */
  treasury?: TreasuryGrant;
}

/**
 * Create the engine task that carries the paid plan to the human approval
 * gate. The task starts in `awaiting_approval`; only a human approval can
 * start the paid asks, and the task's spend limit is the exact sum of the
 * live offers shown on the plan.
 */
export async function createHivePaidTask(input: CreateHivePaidTaskInput): Promise<TaskRecord> {
  const ceiling = paidCeilingCents(input.paidAgents);
  if (ceiling <= 0) {
    throw new Error("The paid plan has no usable price, so no approval task was created.");
  }
  const steps: PlanStep[] = input.paidAgents.map((agent) => ({
    id: `hive-ask-${agent.id}`,
    kind: "hive_paid_ask",
    description: `PAID Telegraph ask — ${agent.label} via miner ${agent.minerSlug} (intent ${agent.intent}${
      agent.score != null ? `, score ${agent.score}` : ", unscored"
    }): “${agent.query}” — at most $${((agent.priceUsdCents ?? 0) / 100).toFixed(2)}; re-checked against the approved live offer before signing`,
    target: JSON.stringify({ runId: input.runId, agentId: agent.id }),
    maxCostUsdCents: Math.round(agent.priceUsdCents ?? 0),
  }));
  steps.push({
    id: "hive-report",
    kind: "hive_report",
    description:
      "Verify every paid signal against the node (keccak re-derivation), run the independent verifier over the combined answers, reconcile the spend ledger and record the hive result",
    target: JSON.stringify({ runId: input.runId }),
  });
  const criteria: VerificationCriteria = {
    primaryVerifiedAgainstNodeSignal: true,
    answerSane: true,
    answerMaxAgeSeconds: 0,
    ownPaymentSettledOnChain: false,
    reconcileLedgerEntries: true,
    primarySource: "telegraph",
    goalIntent: "information",
  };
  return createTask({
    goal: input.question,
    spendLimitUsdCents: ceiling,
    requiresApproval: true,
    origin: input.origin ?? { source: "web" },
    ...(input.owner ? { owner: input.owner } : {}),
    ...(input.treasury ? { treasury: input.treasury } : {}),
    plan: steps,
    criteria,
    assumptions: [
      `Paid Telegraph agents: ${input.paidAgents.length} pinned ask(s) with a hard ceiling of $${(ceiling / 100).toFixed(2)}. ${input.treasury ? "Sponsored by the NIGHTSHIFT treasury: asks start right away, each inside the run's per-run limit." : "Pays automatically from the deployment wallet once the plan is approved; each ask is re-checked against the live offer before signing."}`,
      "A paid answer counts as a fact only after its node signal re-derives (keccak); a paid answer that cannot be re-derived is recorded as unverified and kept out of verification.",
    ],
  });
}
