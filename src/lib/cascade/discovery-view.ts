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
import { extractEntities as extractEntitiesFor } from "@/lib/cascade/engine";
import type { Incident } from "@/lib/cascade/incidents";
import type { CircumstanceBridge, CircumstanceProfile } from "@/lib/cascade/circumstances";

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

/* ------------------------------------------------------------------ */
/* The seven-step brief — the founder brief's experience flow          */
/* ------------------------------------------------------------------ */

export interface NarrativeStep {
  id: "happening" | "affected" | "losses" | "you" | "next" | "obtained" | "watch";
  /** The plain-language question the step answers. */
  title: string;
  /** Plain-language lines, each traceable to a receipted node or the user's own words. */
  lines: NarrativeLine[];
}

export interface NarrativeLine {
  text: string;
  /** fact = receipted already-reported/observed; possible = labelled ripple
   *  or scenario; unknown = declared gap; meta = how the intelligence was made. */
  kind: "fact" | "possible" | "unknown" | "meta";
  /** Receipted node the line came from, for click-through to the evidence. */
  nodeId?: string;
}

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export function narrativeFromRun(
  run: EngineRun,
  bridges: CircumstanceBridge[] = [],
  profile: CircumstanceProfile | null = null,
): NarrativeStep[] {
  const receipted = run.nodes.filter(
    (n) => n.kind === "followup" && (n.status === "confirmed" || n.status === "exposed" || n.status === "estimate"),
  );
  const unknowns = run.nodes.filter((n) => n.kind === "followup" && n.status === "unknown");
  const confirmed = receipted.filter((n) => n.status === "confirmed" || n.status === "exposed");

  const happening: NarrativeLine[] = [
    { text: `You asked about: “${clip(run.seedFinding, 220)}”`, kind: "meta" },
    ...confirmed.map((n) => ({
      text: n.source
        ? `Receipted ${n.date ? n.date.slice(0, 10) : "report"}: “${clip(n.source, 160)}”`
        : `Receipted answer: “${clip(n.answerExcerpt ?? n.question ?? "", 160)}”`,
      kind: "fact" as const,
      nodeId: n.id,
    })),
  ];

  const orgs = new Map<string, { nodeId: string }>();
  for (const n of confirmed) {
    for (const ent of (n.answerExcerpt ? extractEntitiesFor(n.answerExcerpt) : [])) {
      if (ent.kind === "org" && !orgs.has(ent.value.toLowerCase())) orgs.set(ent.value.toLowerCase(), { nodeId: n.id });
    }
  }
  const affected: NarrativeLine[] = [
    ...(profile && (profile.services.length > 0 || profile.products.length > 0)
      ? [{
          text: `You told Cascade you rely on ${profile.services.join(", ") || "—"}${profile.products.length ? `, and you sell ${profile.products.join(", ")}` : ""}. Those are the doors through which network events could reach you.`,
          kind: "meta" as const,
        }]
      : []),
    ...[...orgs.keys()].slice(0, 6).map((k) => ({
      text: `Named inside receipted answers: ${titleCase(k)}`,
      kind: "fact" as const,
      nodeId: orgs.get(k)!.nodeId,
    })),
  ];

  const losses: NarrativeLine[] = [];
  for (const n of receipted) {
    for (const f of n.figures ?? []) {
      losses.push({
        text: `${f.text} — reported in the answer to “${clip(n.question ?? n.label, 90)}”`,
        kind: "fact",
        nodeId: n.id,
      });
    }
  }
  if (losses.length === 0) {
    losses.push({ text: "No receipted answer in this run carried figures — Cascade shows no losses rather than guessing them.", kind: "unknown" });
  }

  const you: NarrativeLine[] = [];
  if (profile) {
    const touched = new Set<string>();
    for (const dep of [...profile.services, ...profile.products]) {
      const depLower = dep.toLowerCase();
      for (const n of receipted) {
        if ((n.answerExcerpt ?? "").toLowerCase().includes(depLower)) {
          you.push({ text: `“${dep}” appears inside a receipted answer — that is a live thread between your dependency and the network today.`, kind: "fact", nodeId: n.id });
          touched.add(depLower);
          break;
        }
      }
    }
    for (const b of bridges) {
      you.push({ text: `Possible ripple (not a measured fact): ${b.from} → ${b.to}. ${b.note}`, kind: "possible", nodeId: b.viaNodeId });
    }
    if (profile.locations.length === 0 && profile.routes.length < 2) {
      you.push({ text: "You did not say where you operate — Cascade cannot place you on the map. Location is pinned as unknown, never guessed.", kind: "unknown" });
    }
  } else {
    you.push({ text: "This run started from an incident, not your situation. Switch to “start with your situation” to connect it to what YOU depend on.", kind: "meta" });
  }

  const obtained: NarrativeLine[] = [
    {
      text: `${run.asks.length} question(s) went to real Telegraph miners: ${run.asks.filter((a) => a.rail === "free").length} on our free fleet, ${run.asks.filter((a) => a.rail === "paid").length} paid peers. Spent $${run.budget.spentUsd.toFixed(2)} of the $${run.budget.capUsd.toFixed(2)} hard cap.`,
      kind: "meta",
    },
    ...receipted.map((n) => ({
      text: `${n.minerSlug ?? n.minerId ?? "miner"} answered “${clip(n.question ?? n.label, 80)}” — verdict ${n.receipt?.verdict ?? "n/a"}, confidence ${n.receipt?.confidence ?? "n/a"}, ${n.receipt?.rail ?? "free"} rail${n.receipt?.costUsd != null ? `, $${n.receipt.costUsd.toFixed(2)}` : ""}.`,
      kind: "meta" as const,
      nodeId: n.id,
    })),
  ];

  const watch: NarrativeLine[] = [
    ...unknowns.slice(0, 4).map((n) => ({
      text: `No receipted answer yet for “${clip(n.question ?? n.label, 120)}” — this stays an open question, not a fact.`,
      kind: "unknown" as const,
      nodeId: n.id,
    })),
    ...receipted.filter((n) => n.status === "estimate").map((n) => ({
      text: `Modelled estimate on the table: “${clip(n.question ?? n.label, 120)}” — watch for a confirmed print to replace it.`,
      kind: "possible" as const,
      nodeId: n.id,
    })),
    ...[...orgs.keys()].slice(0, 3).map((k) => ({
      text: `Watch for new reporting about ${titleCase(k)} — a named actor inside this investigation.`,
      kind: "meta" as const,
      nodeId: orgs.get(k)!.nodeId,
    })),
  ];

  return [
    { id: "happening", title: "1 · What is happening?", lines: happening },
    { id: "affected", title: "2 · Who and what is affected?", lines: affected },
    { id: "losses", title: "3 · Consequences and losses so far", lines: losses },
    { id: "you", title: "4 · How could this reach you?", lines: you },
    {
      id: "next",
      title: "5 · What could happen next?",
      lines: [
        { text: "Three labelled readings — best (receipts only), baseline (receipts + candidate ripples), worst (ripples materialise and keep propagating). Every assumption is listed and yours to switch; the map redraws as you change them.", kind: "possible" },
      ],
    },
    { id: "obtained", title: "6 · How was this obtained and verified?", lines: obtained },
    { id: "watch", title: "7 · What to watch and do next", lines: watch },
  ];
}

/** Small local helper — the narrative reuses the engine's own entity
 *  extraction so "who is affected" is exactly what receipts named. */
function titleCase(s: string): string {
  return s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/* ------------------------------------------------------------------ */
/* Scenarios on dynamic runs — assumptions you can see and switch      */
/* ------------------------------------------------------------------ */

export type DiscoveryScenario = "best" | "baseline" | "worst";

export interface DiscoveryAssumption {
  /** Stable key = the bridge's from→to pair. */
  id: string;
  text: string;
  /** Whether this ripple is drawn under the active scenario by default. */
  defaultOn: boolean;
  /** Worst-case extension: the plain-language second-order continuation. */
  continuation: string;
}

export interface DiscoveryScenarioView {
  scenario: DiscoveryScenario;
  label: string;
  /** The confirmed substrate never changes with scenarios. */
  note: string;
  assumptions: DiscoveryAssumption[];
}

/** Scenario defaults per bridge: best assumes no ripple materialises;
 *  baseline assumes the receipted co-occurrence ripples through; worst adds
 *  the second-order continuation. Probabilities are never assigned — a
 *  scenario is an assumption set, not a forecast. */
const SCENARIO_DEFAULTS: Record<DiscoveryScenario, boolean> = { best: false, baseline: true, worst: true };

const SCENARIO_META: Record<DiscoveryScenario, { label: string; note: string }> = {
  best: {
    label: "Best — the receipts are the whole story",
    note: "Only receipted facts are shown. No ripple is assumed to materialise.",
  },
  baseline: {
    label: "Baseline — receipted ripples included",
    note: "Receipted facts plus each candidate ripple found in dated reports. Every ripple is an assumption below.",
  },
  worst: {
    label: "Worst — ripples materialise and propagate",
    note: "Baseline assumptions held, plus each ripple's second-order continuation shown as modelled narrative.",
  },
};

export function scenariosFromRun(run: EngineRun, scenario: DiscoveryScenario): DiscoveryScenarioView {
  const bridges = run.bridges ?? [];
  const assumptions: DiscoveryAssumption[] = bridges.map((b) => ({
    id: `${b.from.toLowerCase()}→${b.to.toLowerCase()}`,
    text: b.note,
    defaultOn: SCENARIO_DEFAULTS[scenario],
    continuation:
      b.toKind === "service"
        ? `If the ${b.to} ripple materialises, capacity and delivery times shift next — and whatever depends on ${b.to} (you) absorbs it as delay or cost. Modelled narrative, not a measured fact.`
        : `If the ${b.to} ripple materialises, your supply tightens and prices move before you restock — and your own customers see it later. Modelled narrative, not a measured fact.`,
  }));
  if (scenario === "worst") {
    assumptions.push({
      id: "worst:propagation",
      text: "Consequences keep propagating beyond the receipted chain — each materialised ripple shifts capacity, prices and delivery times one more step out.",
      defaultOn: true,
      continuation: "Propagation is shown as narrative on the ripple edges; no new facts, nodes or probabilities are created.",
    });
  }
  return { scenario, label: SCENARIO_META[scenario].label, note: SCENARIO_META[scenario].note, assumptions };
}

/** Effective per-assumption switch: user override wins over scenario default. */
export function assumptionActive(view: DiscoveryScenarioView, id: string, overrides: Record<string, boolean>): boolean {
  const a = view.assumptions.find((x) => x.id === id);
  if (a == null) return false;
  return overrides[id] ?? a.defaultOn;
}
