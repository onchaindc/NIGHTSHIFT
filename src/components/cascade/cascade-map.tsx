"use client";

/**
 * The Cascade map — a fixed-dark, hand-rolled inline SVG (the repo's map
 * idiom: no d3, no external tiles). It renders the Australia landmass, the
 * incident graph (confirmed amber / modelled teal-dashed / open dotted /
 * simulated teal-ringed) and stays fully visible while the evidence panels
 * dock beside it — the map tells the story, the panels substantiate it.
 */
import { MAP_VIEWBOX, project } from "@/lib/cascade/cascade-ui";
import type { CascadeEdge, CascadeNode } from "@/lib/cascade/incidents";
import type { Detonation } from "@/lib/cascade/cascade-ui";

/* Simplified Australia outline (lng, lat), stylised — sufficient for the
   dark relationship map; not a survey-grade shape. */
const LAND: [number, number][] = [
  [113.16, -26.64], [113.5, -25.9], [113.4, -24.6], [113.8, -22.6], [114.15, -21.8],
  [114.9, -21.0], [116.7, -20.6], [118.5, -20.3], [120.9, -19.8], [122.2, -18.0],
  [123.5, -17.3], [123.0, -16.4], [124.5, -16.4], [126.0, -14.5], [126.9, -13.8],
  [128.2, -15.1], [129.6, -15.1], [130.2, -13.4], [130.85, -12.45], [131.8, -12.3],
  [132.3, -11.3], [133.2, -11.7], [134.2, -12.0], [135.9, -12.3], [136.7, -12.3],
  [135.9, -13.8], [135.9, -15.1], [136.4, -15.6], [137.0, -16.2], [138.6, -16.4],
  [139.4, -17.3], [140.9, -17.5], [141.5, -15.6], [142.5, -10.7], [143.2, -11.1],
  [143.5, -14.0], [144.5, -14.2], [145.3, -14.9], [145.8, -16.9], [146.3, -18.8],
  [146.8, -19.3], [147.6, -19.5], [148.8, -20.3], [149.2, -21.2], [150.0, -22.5],
  [150.8, -23.4], [151.9, -24.7], [153.0, -25.3], [153.2, -26.3], [153.6, -28.6],
  [153.1, -30.9], [152.5, -32.5], [151.3, -33.9], [150.7, -35.2], [150.0, -36.0],
  [149.98, -37.5], [149.2, -37.9], [147.0, -38.7], [146.4, -39.0], [145.5, -38.8],
  [144.9, -38.4], [144.6, -38.1], [143.6, -38.8], [141.4, -38.35], [140.5, -38.0],
  [139.75, -37.15], [139.7, -36.1], [138.5, -35.6], [138.1, -34.4], [137.6, -35.1],
  [137.0, -34.5], [136.8, -33.8], [135.9, -34.9], [134.8, -33.0], [133.5, -32.2],
  [131.0, -31.5], [128.2, -32.0], [125.0, -32.3], [122.0, -33.8], [119.5, -34.4],
  [116.0, -34.8], [115.1, -34.37], [115.0, -33.5], [115.7, -31.95], [114.9, -30.5],
  [114.1, -28.8], [113.16, -26.64],
];
const TASMANIA: [number, number][] = [
  [144.65, -40.7], [146.3, -40.85], [148.25, -40.9], [148.3, -42.1], [147.9, -43.3],
  [146.5, -43.6], [145.2, -42.9], [144.65, -41.9], [144.65, -40.7],
];
const STATE_BORDERS: [number, number][][] = [
  [[129, -14.9], [129, -26], [129, -31.5]],
  [[129, -26], [138, -26]],
  [[141, -26], [141, -35.8]],
  [[141, -29], [150.8, -29]],
  [[141, -35.8], [149.98, -35.8]],
];
const CITIES: { name: string; lng: number; lat: number; label?: boolean }[] = [
  { name: "Sydney", lng: 151.21, lat: -33.87, label: true },
  { name: "Melbourne", lng: 144.96, lat: -37.81, label: true },
  { name: "Brisbane", lng: 153.03, lat: -27.47, label: true },
  { name: "Perth", lng: 115.86, lat: -31.95, label: true },
  { name: "Adelaide", lng: 138.6, lat: -34.93 },
  { name: "Canberra", lng: 149.13, lat: -35.28 },
  { name: "Darwin", lng: 130.84, lat: -12.46 },
  { name: "Hobart", lng: 147.33, lat: -42.88 },
];

function toPath(points: [number, number][], close = true): string {
  const d = points
    .map(([lng, lat], i) => {
      const { x, y } = project(lng, lat);
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return close ? `${d} Z` : d;
}

const LAND_D = toPath(LAND);
const TAS_D = toPath(TASMANIA);

export interface CascadeMapProps {
  nodes: CascadeNode[];
  edges: CascadeEdge[];
  sim: Detonation | null;
  selectedNodeId: string | null;
  onSelectNode: (id: string) => void;
  highlightNodeIds: string[];
  originId?: string;
  originActive?: boolean;
}

const STATUS_COLORS: Record<string, string> = {
  confirmed: "var(--cg-amber)",
  modelled: "var(--cg-teal)",
  unknown: "var(--cg-ink-faint)",
};

function edgePath(x1: number, y1: number, x2: number, y2: number): string {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.max(1, Math.hypot(dx, dy));
  const k = 0.14 * len;
  const cx = mx + (-dy / len) * k;
  const cy = my + (dx / len) * k;
  return `M${x1.toFixed(1)},${y1.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
}

export function CascadeMap({ nodes, edges, sim, selectedNodeId, onSelectNode, highlightNodeIds, originId, originActive }: CascadeMapProps) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const highlighted = new Set(highlightNodeIds);

  const nodePoint = (n: { lat: number; lng: number }) => project(n.lng, n.lat);

  const renderNode = (n: CascadeNode, isSim: boolean, probability?: number) => {
    const { x, y } = nodePoint(n);
    const color = isSim ? "var(--cg-teal)" : STATUS_COLORS[n.status] ?? "var(--cg-ink-faint)";
    const selected = n.id === selectedNodeId;
    const isMoney = n.kind === "money";
    const isOrigin = n.id === originId;
    const r = isOrigin ? 9 : n.order === 0 ? 8 : 5.5;
    return (
      <g key={`${isSim ? "sim" : "seed"}-${n.id}`} onClick={() => onSelectNode(n.id)} style={{ cursor: "pointer" }}>
        {isOrigin && originActive && (
          <circle cx={x} cy={y} r={r + 5} fill="none" stroke={color} strokeWidth={1.5} opacity={0.6}>
            <animate attributeName="r" values={`${r + 3};${r + 9};${r + 3}`} dur="2.6s" repeatCount="indefinite" />
            <animate attributeName="opacity" values="0.7;0.1;0.7" dur="2.6s" repeatCount="indefinite" />
          </circle>
        )}
        {isSim && (
          <circle cx={x} cy={y} r={r + 4} fill="none" stroke="var(--cg-teal)" strokeWidth={1} strokeDasharray="3 3" opacity={0.9} />
        )}
        {highlighted.has(n.id) && !isSim && (
          <circle cx={x} cy={y} r={r + 6} fill="none" stroke="var(--cg-violet)" strokeWidth={1.5} opacity={0.85} />
        )}
        {isMoney ? (
          <rect x={x - r} y={y - r} width={r * 2} height={r * 2} fill="transparent" stroke={color} strokeWidth={1.8} transform={`rotate(45 ${x} ${y})`} />
        ) : (
          <circle
            cx={x}
            cy={y}
            r={r}
            fill={n.status === "unknown" && !isSim ? "transparent" : color}
            stroke={color}
            strokeWidth={1.5}
            strokeDasharray={n.status === "unknown" && !isSim ? "2 2" : undefined}
            opacity={n.status === "unknown" && !isSim ? 0.9 : 0.95}
          />
        )}
        {selected && <circle cx={x} cy={y} r={r + 2.5} fill="none" stroke="var(--cg-ink)" strokeWidth={1.2} />}
        <text
          x={x + r + 4}
          y={y - 2}
          fontSize={11}
          fill="var(--cg-ink)"
          stroke="var(--cg-ocean)"
          strokeWidth={2.5}
          paintOrder="stroke"
          style={{ pointerEvents: "none", fontWeight: n.order === 0 ? 700 : 500 }}
        >
          {n.label.length > 34 ? `${n.label.slice(0, 33)}…` : n.label}
        </text>
        {isSim && probability !== undefined && (
          <text x={x + r + 4} y={y + 10} fontSize={10} fill="var(--cg-teal)" stroke="var(--cg-ocean)" strokeWidth={2.5} paintOrder="stroke" style={{ pointerEvents: "none" }}>
            {`SIM p=${probability.toFixed(2)}`}
          </text>
        )}
        {!isSim && n.status === "modelled" && (
          <text x={x + r + 4} y={y + 10} fontSize={10} fill="var(--cg-teal)" stroke="var(--cg-ocean)" strokeWidth={2.5} paintOrder="stroke" style={{ pointerEvents: "none" }}>
            modelled
          </text>
        )}
        <title>{`${n.label} — ${isSim ? "simulated" : n.status}`}</title>
      </g>
    );
  };

  const renderEdge = (e: { from: string; to: string; status?: string; relation?: string; basis?: string }, isSim: boolean) => {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) return null;
    const p1 = nodePoint(a);
    const p2 = nodePoint(b);
    const stroke = isSim
      ? "var(--cg-teal)"
      : e.status === "confirmed"
        ? "var(--cg-amber)"
        : e.status === "modelled"
          ? "var(--cg-teal)"
          : e.status === "open"
            ? "var(--cg-ink-faint)"
            : "var(--cg-amber)";
    return (
      <path
        key={`${isSim ? "sim-" : ""}${e.from}->${e.to}`}
        d={edgePath(p1.x, p1.y, p2.x, p2.y)}
        fill="none"
        stroke={stroke}
        strokeWidth={isSim ? 1.2 : e.status === "confirmed" ? 1.6 : 1.1}
        strokeDasharray={isSim ? "4 4" : e.status === "open" ? "2 4" : e.status === "modelled" ? "6 3" : undefined}
        opacity={isSim ? 0.55 : 0.75}
      >
        <title>{`${e.relation ?? ""} — ${e.basis ?? ""}`}</title>
      </path>
    );
  };

  return (
    <svg
      viewBox={`0 0 ${MAP_VIEWBOX.width} ${MAP_VIEWBOX.height}`}
      className="h-auto w-full"
      role="img"
      aria-label="Interactive map of Australia showing incidents and their cascading consequences"
      style={{ background: "var(--cg-ocean)", display: "block" }}
    >
      {/* ocean grid */}
      <g opacity={0.35}>
        {Array.from({ length: 8 }, (_, i) => (
          <line key={`gx${i}`} x1={(i + 1) * 111} y1={0} x2={(i + 1) * 111} y2={MAP_VIEWBOX.height} stroke="var(--cg-state-border)" strokeWidth={0.5} />
        ))}
        {Array.from({ length: 8 }, (_, i) => (
          <line key={`gy${i}`} x1={0} y1={(i + 1) * 105} x2={MAP_VIEWBOX.width} y2={(i + 1) * 105} stroke="var(--cg-state-border)" strokeWidth={0.5} />
        ))}
      </g>

      <path d={LAND_D} fill="var(--cg-land)" stroke="var(--cg-land-edge)" strokeWidth={1.2} />
      <path d={TAS_D} fill="var(--cg-land)" stroke="var(--cg-land-edge)" strokeWidth={1.2} />
      {STATE_BORDERS.map((b, i) => (
        <path key={`sb${i}`} d={toPath(b, false)} fill="none" stroke="var(--cg-state-border)" strokeWidth={0.8} strokeDasharray="3 3" />
      ))}
      {CITIES.map((c) => {
        const { x, y } = project(c.lng, c.lat);
        return (
          <g key={c.name}>
            <circle cx={x} cy={y} r={1.6} fill="var(--cg-ink-faint)" opacity={0.8} />
            {c.label && (
              <text x={x + 4} y={y + 3} fontSize={8.5} fill="var(--cg-ink-faint)" style={{ pointerEvents: "none" }}>
                {c.name}
              </text>
            )}
          </g>
        );
      })}

      {/* real graph first, simulation overlay above */}
      {edges.map((e) => renderEdge(e, false))}
      {nodes.map((n) => renderNode(n, false))}

      {sim && (
        <g>
          {sim.edges.map((e) => renderEdge(e, true))}
          {sim.nodes.map((n) => renderNode(n as unknown as CascadeNode, true, n.probability))}
        </g>
      )}
    </svg>
  );
}
