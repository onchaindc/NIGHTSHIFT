/**
 * Discovery-view — the rendering bridge between the Cascade dynamic discovery
 * engine (engine.ts) and its surfaces: the Cascade UI's Discovery tab and any
 * map that wants to draw a run's edge list. Pure functions, no I/O, no state.
 *
 * Everything here is a faithful projection of the run: statuses pass through
 * unchanged (confirmed / estimate / exposed / unknown), unsupported nodes stay
 * unknown, and no probability, causation or fabricated coordinate is ever
 * introduced. The overlay simply fans the run's question nodes around the
 * seed's anchor point on the map — layout geometry, not evidence.
 */

import type { EngineNode, EngineRun, FindingStatus } from "@/lib/cascade/engine";
import type { Incident } from "@/lib/cascade/incidents";

export interface DiscoveryMapNode {
  id: string;
  x: number;
  y: number;
  depth: 0 | 1 | 2;
  label: string;
  question: string | null;
  minerSlug: string | null;
  minerId: string | null;
  intent: string | null;
  status: FindingStatus;
  source: string | null;
  date: string | null;
  rail: "free" | "paid" | "planned";
  costUsd: number | null;
}

export interface DiscoveryMapEdge {
  from: string;
  to: string;
  rail: "free" | "paid" | "planned";
  status: FindingStatus;
}

export interface DiscoverySummary {
  asks: number;
  confirmed: number;
  estimate: number;
  exposed: number;
  unknown: number;
  freeAsks: number;
  paidAsks: number;
  depth2: number;
  spentUsd: number;
  capUsd: number;
}

export interface DiscoveryView {
  nodes: DiscoveryMapNode[];
  edges: DiscoveryMapEdge[];
  summary: DiscoverySummary;
}

/** Fan radius (map units) for depth-1 question nodes around the anchor. */
const FAN_R1 = 74;
/** Fan radius for depth-2 branches around their depth-1 parent. */
const FAN_R2 = 52;

const TAU = Math.PI * 2;

/** Project one engine run onto map coordinates around an anchor point.
 *  Depth-1 nodes sit on a full circle around the seed; depth-2 nodes fan
 *  outward from their depth-1 parent (below it, readable order). The seed
 *  node itself collapses onto the anchor. */
export function discoveryViewFromRun(
  run: EngineRun,
  anchor: { x: number; y: number },
): DiscoveryView {
  const positions = new Map<string, { x: number; y: number }>();
  positions.set("seed", anchor);

  const depth1 = run.nodes.filter((n) => n.depth === 1);
  depth1.forEach((n, i) => {
    // Even circle starting at the top, avoiding the exact 0° overlap with
    // any base-graph node sitting right on the anchor.
    const angle = -Math.PI / 2 + (depth1.length > 1 ? (i * TAU) / depth1.length : 0);
    positions.set(n.id, { x: anchor.x + FAN_R1 * Math.cos(angle), y: anchor.y + FAN_R1 * Math.sin(angle) });
  });

  const depth2 = run.nodes.filter((n) => n.depth === 2);
  const perParent = new Map<string, EngineNode[]>();
  for (const n of depth2) {
    const parentEdge = run.edges.find((e) => e.to === n.id);
    const parentId = parentEdge?.from ?? "seed";
    const list = perParent.get(parentId) ?? [];
    list.push(n);
    perParent.set(parentId, list);
  }
  for (const [parentId, children] of perParent) {
    const origin = positions.get(parentId) ?? anchor;
    children.forEach((n, i) => {
      const angle = Math.PI / 2 + (children.length > 1 ? ((i - (children.length - 1) / 2) * TAU) / (children.length * 2) : 0);
      positions.set(n.id, { x: origin.x + FAN_R2 * Math.cos(angle), y: origin.y + FAN_R2 * Math.sin(angle) });
    });
  }

  const nodes: DiscoveryMapNode[] = run.nodes.map((n) => {
    const pos = positions.get(n.id) ?? anchor;
    return {
      id: n.id,
      x: pos.x,
      y: pos.y,
      depth: n.depth,
      label: n.label,
      question: n.question,
      minerSlug: n.minerSlug,
      minerId: n.minerId,
      intent: n.intent,
      status: n.status,
      source: n.source,
      date: n.date,
      rail: n.receipt?.rail ?? "free",
      costUsd: n.receipt?.costUsd ?? null,
    };
  });

  const nodeStatus = new Map(run.nodes.map((n) => [n.id, n.status] as const));
  const edges: DiscoveryMapEdge[] = run.edges.map((e) => ({
    from: e.from,
    to: e.to,
    rail: e.rail,
    status: nodeStatus.get(e.to) ?? "unknown",
  }));

  const statusCount = (s: FindingStatus) => run.nodes.filter((n) => n.kind === "followup" && n.status === s).length;
  const summary: DiscoverySummary = {
    asks: run.asks.length,
    confirmed: statusCount("confirmed"),
    estimate: statusCount("estimate"),
    exposed: statusCount("exposed"),
    unknown: statusCount("unknown"),
    freeAsks: run.asks.filter((a) => a.rail === "free").length,
    paidAsks: run.asks.filter((a) => a.rail === "paid").length,
    depth2: run.nodes.filter((n) => n.depth === 2).length,
    spentUsd: run.budget.spentUsd,
    capUsd: run.budget.capUsd,
  };

  return { nodes, edges, summary };
}

/** The edge-list JSON the engine contract promises: input seed, budget,
 *  nodes (question, miner, receipt, source, date, status) and edges — the
 *  artifact any map can draw, exported verbatim. */
export function engineRunJson(run: EngineRun): string {
  const nodeStatus = new Map(run.nodes.map((n) => [n.id, n.status] as const));
  return JSON.stringify(
    {
      seedFinding: run.seedFinding,
      incidentId: run.incidentId,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      dryRun: run.dryRun,
      budget: run.budget,
      notes: run.notes,
      nodes: run.nodes.map((n) => ({
        id: n.id,
        depth: n.depth,
        kind: n.kind,
        label: n.label,
        question: n.question,
        miner: n.minerSlug ?? n.minerId,
        intent: n.intent,
        status: n.status,
        rail: n.receipt?.rail ?? "free",
        source: n.source,
        date: n.date,
        receipt: n.receipt,
      })),
      edges: run.edges.map((e) => ({
        from: e.from,
        to: e.to,
        relation: e.relation,
        question: e.question,
        miner: e.minerSlug ?? e.minerId,
        rail: e.rail,
        status: nodeStatus.get(e.to) ?? "unknown",
        receipt: e.receipt,
      })),
    },
    null,
    2,
  );
}

/** A one-line seed sentence built from an incident's OWN verified substrate —
 *  the org node's label plus its confirmed metrics. The UI prefills the seed
 *  box with this; the visitor can edit or replace every word of it. */
export function seedFromIncident(incident: Incident): string {
  const origin = incident.nodes.find((n) => n.order === 0);
  const metrics = origin?.metrics ?? [];
  const clip = (s: string, n: number) => {
    const t = s.replace(/\s+/g, " ").trim();
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
  };
  const facts = metrics
    .slice(0, 2)
    .map((m) => `${clip(m.label, 60)}: ${clip(m.value, 40)}`);
  const base = origin ? clip(origin.label, 120) : clip(incident.name, 120);
  const sentence = facts.length
    ? `${base} — ${facts.join("; ")}`
    : `${base} — ${clip(incident.summary, 220)}`;
  return sentence.slice(0, 500);
}
