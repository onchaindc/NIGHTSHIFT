/**
 * Cascade pure logic — projection, detonation, replay, footprint,
 * calibration and the evidence brief. No I/O and no React: everything
 * here is unit-testable headlessly (tests/cascade-intel.test.ts).
 */
import {
  BACKTEST_PREDICTIONS,
  INCIDENTS,
  SIM_TARGETS,
  type CascadeEdge,
  type CascadeNode,
  type Detonatable,
  type Incident,
  type SimChild,
} from "./incidents";

/* ------------------------------------------------------------------ */
/* Map projection (equirectangular, Australia-centred)                 */
/* ------------------------------------------------------------------ */

export const MAP_VIEWBOX = { width: 1000, height: 950 };

/** lng 112..154 → x 0..1000; lat -10.5..-47.5 → y 0..888. */
export function project(lng: number, lat: number): { x: number; y: number } {
  return { x: (lng - 112) * 23.81, y: (-lat - 10.5) * 24 };
}

/** Plain words for where a node sits in the chain. */
export function orderLabel(order: number): string {
  if (order <= 0) return "Starting point";
  if (order === 1) return "One step away";
  if (order === 2) return "Two steps away";
  return "Three steps away";
}

/* ------------------------------------------------------------------ */
/* Detonate — hypothetical disruption propagation                      */
/* ------------------------------------------------------------------ */

export type Scenario = "best" | "baseline" | "worst";
export type HorizonHours = 24 | 168 | 720;

export const HORIZONS: Record<HorizonHours, { label: string; depth: 2 | 3 | 4; exposure: number }> = {
  24: { label: "24 hours", depth: 2, exposure: 1 },
  168: { label: "7 days", depth: 3, exposure: 2.6 },
  720: { label: "30 days", depth: 4, exposure: 4 },
};

/** Probability multiplier per scenario (best case = fewer consequences). */
const P_MULT: Record<Scenario, number> = { best: 0.6, baseline: 1, worst: 1.5 };
/** Scale multiplier for modelled exposure metrics. */
const SCALE_MULT: Record<Scenario, number> = { best: 0.55, baseline: 1, worst: 1.8 };

export interface SimNode extends CascadeNode {
  simulation: true;
  /** Propagation probability, analogue-derived, clamped to [0.02, 0.97]. */
  probability: number;
  pBasis: string;
}

export interface SimEdge {
  from: string;
  to: string;
  relation: string;
  basis: string;
}

export interface Detonation {
  simulation: true;
  disclaimer: string;
  originId: string;
  originLabel: string;
  horizonHours: HorizonHours;
  scenario: Scenario;
  depth: number;
  nodes: SimNode[];
  edges: SimEdge[];
  assumptions: string[];
}

export const DETONATE_DISCLAIMER =
  "SIMULATION — hypothetical disruption, clearly distinguishable from real incidents. Probabilities are analogue-derived modelled estimates with explicit assumptions, not measurements. Method: each probability is a single point estimate — analogue base rate × scenario multiplier (best 0.6 / baseline 1 / worst 1.5) × depth decay (×0.75 from level 2), clamped to [0.02, 0.97] — no sampling, no trials, one point estimate per node. Confirmed historical facts are never altered by a simulation.";

function clampP(p: number): number {
  return Math.min(0.97, Math.max(0.02, Math.round(p * 100) / 100));
}

/** Edge phrase describes the child's relationship to its parent. */
function relationFor(child: SimNode): string {
  const byKind: Record<string, string> = {
    org: "operationally dependent on",
    infrastructure: "hosted on / served by",
    money: "financial exposure via",
    regulator: "regulatory attention on",
    region: "consumer exposure in",
    industry: "sector exposure via",
  };
  return byKind[child.kind] ?? "exposed through";
}

/** Deterministic visual jitter so multiple children sharing one city
 *  (e.g. banking apps and streaming both at Sydney) don't overlap exactly. */
function jitterFor(id: string): { dLng: number; dLat: number } {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  const dLng = ((h % 7) - 3) * 0.42;
  const dLat = ((Math.floor(h / 7) % 7) - 3) * 0.36;
  return { dLng, dLat };
}

function buildSimTree(
  originId: string,
  originLabel: string,
  children: SimChild[],
  horizon: HorizonHours,
  scenario: Scenario,
  depth: number,
): { nodes: SimNode[]; edges: SimEdge[]; assumptions: string[] } {
  const hz = HORIZONS[horizon];
  const pMult = P_MULT[scenario];
  const scaleMult = SCALE_MULT[scenario];
  const nodes: SimNode[] = [];
  const edges: SimEdge[] = [];
  const assumptions: string[] = [
    `Horizon: ${hz.label} — consequence depth limited to ${hz.depth} propagation levels; exposure scale ×${hz.exposure}.`,
    `Scenario: ${scenario} — probability multiplier ×${pMult}, scale multiplier ×${scaleMult} (explicit model choices, not evidence).`,
  ];

  interface Level { parentId: string; items: SimChild[]; level: number }
  let frontier: Level[] = [{ parentId: originId, items: children, level: 1 }];
  const used = new Set<string>([originId]);

  while (frontier.length) {
    const next: Level[] = [];
    for (const lvl of frontier) {
      if (lvl.level > depth) continue;
      for (const child of lvl.items) {
        if (used.has(child.id)) continue;
        used.add(child.id);
        const p = clampP(child.pBase * pMult * (lvl.level >= 2 ? 0.75 : 1));
        const j = jitterFor(child.id);
        const node: SimNode = {
          id: child.id,
          label: child.label,
          kind: child.kind,
          status: "modelled",
          order: (Math.min(lvl.level, 3)) as 0 | 1 | 2 | 3,
          lat: child.lat + j.dLat,
          lng: child.lng + j.dLng,
          simulation: true,
          probability: p,
          pBasis: child.pBasis,
          evidence: [
            { statement: `SIMULATED consequence (${scenario} scenario, ${hz.label} horizon): "${originLabel}" disruption propagating to ${child.label}.`, kind: "open-question", source: { name: "Cascade simulation — no source; modelled, never presented as fact", url: "", date: "" } },
          ],
          assumptions: [
            `Propagation probability ${p}: ${child.pBasis}`,
            `Sensitivity ${child.sensitivity} is a judgment, not a measured coupling.`,
          ],
          dependencies: child.dependencies,
          sectors: child.sectors,
          regions: child.regions,
        };
        nodes.push(node);
        assumptions.push(`${child.label}: probability base ${child.pBase} × scenario ${pMult}${lvl.level >= 2 ? " × 0.75 depth decay" : ""} → ${p}.`);
        edges.push({
          from: lvl.parentId,
          to: child.id,
          relation: relationFor(node),
          basis: child.pBasis,
        });
        // Second-level propagation: generic knock-on hops keep the cascade
        // expanding without inventing named entities; spread wider than one
        // city block so zoomed views stay legible.
        if (lvl.level < depth) {
          const spread = 1.15 * lvl.level;
          const knockOn: SimChild[] = [
            { id: `${child.id}-cap`, label: `${child.label} — capacity/demand knock-on`, kind: "industry", lat: child.lat + (child.lng > 133 ? -0.9 : 0.9) * spread * 0.6, lng: child.lng + (child.id.length % 2 === 0 ? spread : -spread) * 0.8, sensitivity: child.sensitivity * 0.7, pBase: child.pBase * 0.7, pBasis: `Second-order propagation of the ${child.label} disruption (decayed base rate).` },
          ];
          next.push({ parentId: child.id, items: knockOn, level: lvl.level + 1 });
        }
      }
    }
    frontier = next;
  }
  return { nodes, edges, assumptions };
}

export function detonate(
  incident: Incident | undefined,
  detonatable: Detonatable,
  horizonHours: HorizonHours,
  scenario: Scenario,
): Detonation {
  const hz = HORIZONS[horizonHours];
  const tree = buildSimTree(detonatable.origin, detonatable.originLabel, detonatable.children, horizonHours, scenario, hz.depth);
  return {
    simulation: true,
    disclaimer: DETONATE_DISCLAIMER,
    originId: detonatable.origin,
    originLabel: detonatable.originLabel,
    horizonHours,
    scenario,
    depth: hz.depth,
    nodes: tree.nodes,
    edges: tree.edges,
    assumptions: tree.assumptions,
  };
}

/* ------------------------------------------------------------------ */
/* Replay — knowledge at time T                                        */
/* ------------------------------------------------------------------ */

export interface ReplayView {
  at: string;
  nodes: CascadeNode[];
  edges: CascadeEdge[];
  timeline: Incident["timeline"];
  knownSummary: string;
  /** Evidence items inside nodes, filtered the same way. */
}

function evidenceKnown(e: { date: string }, iso: string): boolean {
  const d = e.date || "";
  if (!d) return true; // undated modelled/unknown markers always visible
  return d <= iso;
}

export function replayAt(incident: Incident, iso: string): ReplayView {
  const nodes = incident.nodes
    .map((n) => {
      const ev = n.evidence.filter((e) => evidenceKnown(e.source, iso));
      if (ev.length === 0) return null;
      return { ...n, evidence: ev };
    })
    .filter((n): n is CascadeNode => n !== null);
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges = incident.edges.filter((e) => {
    if (e.status === "open") return false; // open questions are raised, not known
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to)) return false;
    return e.source ? evidenceKnown(e.source, iso) : true;
  });
  const timeline = incident.timeline.filter((t) => t.at <= iso);
  const last = timeline[timeline.length - 1];
  const knownSummary = last
    ? `Known by ${iso}: ${nodes.length} node(s), ${edges.length} edge(s). Latest development: ${last.headline}.`
    : `Nothing on record by ${iso}.`;
  return { at: iso, nodes, edges, timeline, knownSummary };
}

/** Slider steps: the distinct dates at which knowledge changed. */
export function replaySteps(incident: Incident): { iso: string; headline: string }[] {
  return incident.timeline.map((t) => ({ iso: t.at, headline: t.headline }));
}

/* ------------------------------------------------------------------ */
/* My Footprint — enterprise exposure                                  */
/* ------------------------------------------------------------------ */

export interface FootprintProfile {
  name: string;
  sectors?: string[];
  dependencies?: string[];
  regions?: string[];
  orgs?: string[];
}

export interface FootprintExposure {
  incidentId: string;
  incidentName: string;
  level: "direct" | "indirect";
  /** Why: the matched path with hops. */
  via: string[];
  why: string;
  whatChanged: string;
  needsInvestigation: string[];
}

export interface FootprintResult {
  profile: FootprintProfile;
  exposures: FootprintExposure[];
  matchedNodeIds: string[];
}

export const FOOTPRINT_PRESETS: FootprintProfile[] = [
  {
    name: "Retail enterprise (supermarket supply chain)",
    sectors: ["retail"],
    dependencies: ["supermarket supply chain", "loyalty marketing platforms", "container ports"],
    regions: ["VIC", "NSW"],
  },
  {
    name: "Government department",
    sectors: ["government"],
    dependencies: ["identity documents", "cloud retail"],
    regions: ["ACT"],
  },
  {
    name: "Logistics operator",
    sectors: ["logistics"],
    dependencies: ["container ports", "freight & logistics"],
    regions: ["WA", "QLD"],
  },
  {
    name: "Health insurer",
    sectors: ["health"],
    dependencies: ["health insurance", "customer data trust"],
    regions: ["national"],
  },
];

export function footprintExposure(profile: FootprintProfile, incidents: Incident[] = INCIDENTS): FootprintResult {
  const exposures: FootprintExposure[] = [];
  const matchedNodeIds: string[] = [];
  const sectors = new Set((profile.sectors ?? []).map((s) => s.toLowerCase()));
  const deps = new Set((profile.dependencies ?? []).map((d) => d.toLowerCase()));
  const regions = new Set((profile.regions ?? []).map((r) => r.toLowerCase()));
  const orgs = new Set((profile.orgs ?? []).map((o) => o.toLowerCase()));

  for (const incident of incidents) {
    const via: string[] = [];
    let why = "";
    let level: "direct" | "indirect" = "indirect";

    const orgHit = orgs.has(incident.org.toLowerCase()) || [...orgs].some((o) => incident.org.toLowerCase().includes(o) || o.includes(incident.org.toLowerCase()));
    if (orgHit) {
      level = "direct";
      via.push(`organisation match: ${incident.org}`);
      why = `Your profile names ${incident.org} directly.`;
    }

    const depHit = (incident.dependencies ?? []).find((d) => deps.has(d.toLowerCase()));
    if (depHit) {
      via.push(`shared dependency: ${depHit}`);
      why = why || `You depend on "${depHit}", which this incident's graph touches.`;
    }

    const sectorHit = sectors.has(incident.sector.toLowerCase());
    if (sectorHit) {
      via.push(`sector overlap: ${incident.sector}`);
      why = why || `Your sector (${incident.sector}) overlaps the incident's sector.`;
    }

    const nodeRegionHit = incident.nodes.some(
      (n) => (n.regions ?? []).some((r) => regions.has(r.toLowerCase())),
    );
    if (nodeRegionHit && (regions.size > 0)) {
      const hitRegions = [...regions].filter((r) => incident.nodes.some((n) => (n.regions ?? []).some((nr) => nr.toLowerCase() === r)));
      if (hitRegions.length) {
        via.push(`region overlap: ${hitRegions.join(", ")}`);
        why = why || `Incident nodes touch your region(s): ${hitRegions.join(", ")}.`;
      }
    }

    if (via.length === 0) continue;

    const last = incident.timeline[incident.timeline.length - 1];
    const openNodes = incident.nodes.filter((n) => n.openQuestions?.length);
    exposures.push({
      incidentId: incident.id,
      incidentName: incident.name,
      level,
      via,
      why,
      whatChanged: last ? `${last.at}: ${last.headline}` : "No dated developments yet.",
      needsInvestigation: openNodes.flatMap((n) => (n.openQuestions ?? []).map((q) => `${n.label}: ${q}`)),
    });
    for (const n of incident.nodes) {
      if ((n.regions ?? []).some((r) => regions.has(r.toLowerCase())) || (n.sectors ?? []).some((s) => sectors.has(s.toLowerCase()))) {
        matchedNodeIds.push(n.id);
      }
    }
  }
  exposures.sort((a, b) => (a.level === b.level ? a.incidentName.localeCompare(b.incidentName) : a.level === "direct" ? -1 : 1));
  return { profile, exposures, matchedNodeIds: [...new Set(matchedNodeIds)] };
}

/* ------------------------------------------------------------------ */
/* Calibration (req 4.9) — Brier scoring over the backtest set         */
/* ------------------------------------------------------------------ */

export interface CalibrationEntry {
  incidentId: string;
  question: string;
  p: number;
  outcome: "correct" | "incorrect" | "unresolved";
  brier: number | null;
  basis: string;
  issuedAt: string;
  outcomeSource?: { name: string; url: string; date: string };
}

export function calibrationSet(entries = BACKTEST_PREDICTIONS): { items: CalibrationEntry[]; meanBrier: number | null; note: string } {
  const items: CalibrationEntry[] = entries.map((e) => ({
    incidentId: e.incidentId,
    question: e.question,
    p: e.p,
    outcome: e.outcome,
    // Brier score: (p − outcome)² with outcome ∈ {0,1}; unresolved stays null.
    brier: e.outcome === "unresolved" ? null : Number(((e.p - (e.outcome === "correct" ? 1 : 0)) ** 2).toFixed(4)),
    basis: e.basis,
    issuedAt: e.issuedAt,
    outcomeSource: e.outcomeSource,
  }));
  const resolved = items.filter((i) => i.brier !== null) as (CalibrationEntry & { brier: number })[];
  const meanBrier = resolved.length ? Number((resolved.reduce((a, b) => a + b.brier, 0) / resolved.length).toFixed(4)) : null;
  return {
    items,
    meanBrier,
    note: "Backtest calibration against documented outcomes (analogue-derived probabilities, issued dates and outcome sources shown). These are NOT predictions the live system issued — they demonstrate the calibration method the platform applies to real predictions, which remain unresolved until evidence arrives.",
  };
}

/* ------------------------------------------------------------------ */
/* Exported evidence brief (dated, provenance-carrying)                */
/* ------------------------------------------------------------------ */

export function exportBrief(incident: Incident, opts?: { mode?: string; atIso?: string; sim?: Detonation }): string {
  const lines: string[] = [];
  const stamp = new Date().toISOString();
  lines.push(`# Cascade — Dated Evidence Brief`);
  lines.push("");
  lines.push(`- Incident: ${incident.name}`);
  lines.push(`- Status: ${incident.status}`);
  lines.push(`- Generated: ${stamp}`);
  lines.push(`- Mode: ${opts?.mode ?? "live"}${opts?.atIso ? ` (knowledge at ${opts.atIso})` : ""}`);
  if (opts?.sim) lines.push(`- Simulation: ${opts.sim.originLabel} — ${opts.sim.scenario} scenario, ${HORIZONS[opts.sim.horizonHours].label} horizon`);
  lines.push("");
  lines.push(`## Summary`);
  lines.push(incident.summary);
  lines.push("");
  lines.push(`## Confirmed & reported findings`);
  for (const node of incident.nodes) {
    for (const ev of node.evidence) {
      if (ev.kind === "open-question") continue;
      lines.push(`- [${ev.kind}] ${node.label}: ${ev.statement} — ${ev.source.name}${ev.source.date ? ` (${ev.source.date})` : ""}${ev.source.url ? ` ${ev.source.url}` : ""}`);
    }
  }
  lines.push("");
  lines.push(`## Open questions (not intelligence — investigations)`);
  for (const node of incident.nodes) {
    for (const q of node.openQuestions ?? []) lines.push(`- ${node.label}: ${q}`);
  }
  lines.push("");
  lines.push(`## Timeline`);
  const tl = incident.timeline.filter((t) => !opts?.atIso || t.at <= opts.atIso);
  for (const t of tl) lines.push(`- ${t.at} (${t.impact}): ${t.headline} — ${t.detail}${t.source ? ` [${t.source.name}]` : ""}`);
  if (opts?.sim) {
    lines.push("");
    lines.push(`## Simulation overlay`);
    lines.push(opts.sim.disclaimer);
    for (const n of opts.sim.nodes) lines.push(`- SIM p=${n.probability}: ${n.label} — ${(n.assumptions ?? []).join(" ")}`);
  }
  lines.push("");
  lines.push(`## Quality rules applied`);
  lines.push(`No fabricated sources, evidence, dependencies, verification results or runtime metadata. Confirmed facts, estimates, projections, simulations and unknowns are distinguished. Failures and uncertainty are visible.`);
  return lines.join("\n");
}
