"use client";

/**
 * The Cascade map — a fixed-dark, hand-rolled inline SVG (the repo's map
 * idiom: no d3, no external tiles) on REAL Australia state geometry
 * (generated, Douglas–Peucker-simplified — see scripts/build-au-geo.mjs).
 *
 * Interaction model (modern map behaviour, desktop + touch):
 *   - wheel / trackpad: zoom at cursor (clamped, cursor-anchored)
 *   - drag: pan
 *   - two-finger pinch: zoom around the pinch midpoint
 *   - double-click / double-tap: zoom in a step
 *   - +/−/fit controls, keyboard (+, -, 0, arrows), fly-to on focus
 *
 * Honest geography: a dashed ring marks an approximate location, and a node
 * outside Australia's bounds (e.g. New Zealand) is drawn as a labelled
 * "off the map" note instead of a fake pinpoint in the ocean.
 *
 * The map carries its own key and caption, so it explains itself anywhere.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";

import { AU_STATES, OCEAN_VIEWBOX } from "@/lib/cascade/australia-geo";
import { project } from "@/lib/cascade/cascade-ui";
import type { CascadeEdge, CascadeNode } from "@/lib/cascade/incidents";
import type { Detonation } from "@/lib/cascade/cascade-ui";
import type { DiscoveryMapEdge, DiscoveryMapNode } from "@/lib/cascade/discovery-view";

interface ViewBox { x: number; y: number; width: number; height: number }

const RATIO = OCEAN_VIEWBOX.height / OCEAN_VIEWBOX.width; // 0.95
const MIN_W = OCEAN_VIEWBOX.width / 8;
const MAX_W = OCEAN_VIEWBOX.width;
const FLY_MS = 520;

function clampW(w: number): number {
  return Math.min(MAX_W, Math.max(MIN_W, w));
}

/** Keep the box inside the ocean space, preserving the ocean aspect. */
function clampVb(vb: ViewBox): ViewBox {
  const w = clampW(vb.width);
  const h = w * RATIO;
  return {
    width: w,
    height: h,
    x: Math.min(OCEAN_VIEWBOX.width - w, Math.max(0, vb.x)),
    y: Math.min(OCEAN_VIEWBOX.height - h, Math.max(0, vb.y)),
  };
}

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

export interface CascadeMapProps {
  nodes: CascadeNode[];
  edges: CascadeEdge[];
  sim: Detonation | null;
  selectedNodeId: string | null;
  onSelectNode: (id: string) => void;
  highlightNodeIds: string[];
  originId?: string;
  originActive?: boolean;
  /** BBox to fly to (map coordinates); re-flies whenever focusNonce changes. */
  focusBBox?: { minX: number; minY: number; maxX: number; maxY: number } | null;
  focusNonce?: number;
  /** Height class for the wrapper (mobile: fixed-ish, desktop: taller). */
  wrapClassName?: string;
  /** Small caption pill at the top-left of the map. */
  caption?: string;
  /** Discovery-engine overlay: the live asks a run receipted, fanned around
   *  the seed's anchor. Dashed rails, diamond question markers, status-coloured. */
  discoveryNodes?: DiscoveryMapNode[];
  discoveryEdges?: DiscoveryMapEdge[];
  selectedDiscoveryId?: string | null;
  onSelectDiscoveryNode?: (id: string) => void;
  /** Candidate ripples (scenario assumptions switched on): dashed violet
   *  threads from the receipt that carries each to the anchor. Drawn only
   *  for assumptions toggled ON — the map is the scenario's canvas. */
  rippleEdges?: Array<{ x1: number; y1: number; x2: number; y2: number; label: string }>;
  /** Declared-anchor honesty line under the seed pin — e.g.
   *  "location not stated — pinned here, not geolocated". */
  anchorNote?: string | null;
}

const STATUS_COLORS: Record<string, string> = {
  confirmed: "var(--cg-amber)",
  reported: "var(--cg-amber)",
  modelled: "var(--cg-teal)",
  unknown: "var(--cg-ink-faint)",
};

const DISCOVERY_COLORS: Record<string, string> = {
  confirmed: "var(--cg-amber)",
  estimate: "var(--cg-teal)",
  exposed: "var(--cg-risk)",
  unknown: "var(--cg-ink-faint)",
};

const PLAIN_STATUS: Record<string, string> = {
  confirmed: "Confirmed",
  reported: "Reported",
  modelled: "Estimated",
  estimate: "Estimated",
  exposed: "Possible exposure",
  unknown: "Unknown",
};

function edgePath(x1: number, y1: number, x2: number, y2: number): string {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.max(1, Math.hypot(dx, dy));
  const k = 0.16 * len;
  const cx = mx + (-dy / len) * k;
  const cy = my + (dx / len) * k;
  return `M${x1.toFixed(1)},${y1.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
}

interface HoverTip { label: string; sub: string; x: number; y: number }

export function CascadeMap({
  nodes,
  edges,
  sim,
  selectedNodeId,
  onSelectNode,
  highlightNodeIds,
  originId,
  originActive,
  focusBBox,
  focusNonce,
  wrapClassName,
  caption,
  discoveryNodes,
  discoveryEdges,
  selectedDiscoveryId,
  onSelectDiscoveryNode,
  rippleEdges,
  anchorNote,
}: CascadeMapProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [vb, setVb] = useState<ViewBox>({ ...OCEAN_VIEWBOX });
  const [grabbing, setGrabbing] = useState(false);
  const [tip, setTip] = useState<HoverTip | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  /* Pinned tip (founder brief): hover tooltips open and close as the cursor
   * moves; a CLICKED node pins its info open — the user's choice, not the
   * pointer's — until background click, Escape, or picking another node. */
  const [pinnedTip, setPinnedTip] = useState<HoverTip | null>(null);
  const vbRef = useRef(vb);
  vbRef.current = vb;
  const rafRef = useRef<number | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number; t: string }>());
  const panRef = useRef<{ px: number; py: number; vb: ViewBox } | null>(null);
  const pinchRef = useRef<{ dist: number; vb: ViewBox } | null>(null);
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const simNodeById = useMemo(() => new Set((sim?.nodes ?? []).map((n) => n.id)), [sim]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const highlighted = useMemo(() => new Set(highlightNodeIds), [highlightNodeIds]);
  const hasApprox = useMemo(() => nodes.some((n) => n.approx || n.lat < -44), [nodes]);

  const stopFly = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const flyTo = useCallback((target: ViewBox, ms = FLY_MS) => {
    stopFly();
    const from = { ...vbRef.current };
    const to = clampVb(target);
    const t0 = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      const e = easeInOut(p);
      setVb({
        x: from.x + (to.x - from.x) * e,
        y: from.y + (to.y - from.y) * e,
        width: from.width + (to.width - from.width) * e,
        height: from.height + (to.height - from.height) * e,
      });
      rafRef.current = p < 1 ? requestAnimationFrame(step) : null;
    };
    rafRef.current = requestAnimationFrame(step);
  }, [stopFly]);

  /** Client (px) → SVG user units, letterboxing-aware. */
  const toSvg = useCallback((clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const pt = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
    return { x: pt.x, y: pt.y };
  }, []);

  const zoomAt = useCallback((p: { x: number; y: number }, factor: number, animate = false) => {
    const cur = vbRef.current;
    const w = clampW(cur.width * factor);
    const next = clampVb({
      width: w,
      height: w * RATIO,
      x: p.x - (p.x - cur.x) * (w / cur.width),
      y: p.y - (p.y - cur.y) * ((w * RATIO) / cur.height),
    });
    if (animate) flyTo(next, 260);
    else { stopFly(); setVb(next); }
  }, [flyTo, stopFly]);

  /* Wheel zoom at cursor — non-passive so preventDefault sticks. */
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      stopFly();
      const p = toSvg(e.clientX, e.clientY);
      zoomAt(p, Math.exp(e.deltaY * 0.0016));
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [stopFly, toSvg, zoomAt]);

  /* Fly to a focus bbox whenever requested. */
  useEffect(() => {
    if (!focusBBox || !focusNonce) return;
    const padX = Math.max(60, (focusBBox.maxX - focusBBox.minX) * 0.18);
    const padY = Math.max(60, (focusBBox.maxY - focusBBox.minY) * 0.18);
    const w = Math.min(MAX_W, Math.max(MIN_W, focusBBox.maxX - focusBBox.minX + padX * 2));
    flyTo(clampVb({
      x: (focusBBox.minX + focusBBox.maxX) / 2 - w / 2,
      y: (focusBBox.minY + focusBBox.maxY) / 2 - (w * RATIO) / 2,
      width: w,
      height: w * RATIO,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNonce]);

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    stopFly();
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.pointerType });
    if (pointers.current.size === 1) {
      if (e.pointerType !== "mouse") {
        // One-finger touch belongs to the page (touch-action: pan-y — vertical
        // swipe scrolls the site). No capture, no pan; the map pans lazily on
        // a genuinely horizontal move, and a quick second tap dives in.
        const now = performance.now();
        const prev = lastTap.current;
        if (prev && now - prev.t < 300 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 24) {
          zoomAt(toSvg(e.clientX, e.clientY), 0.55, true);
          lastTap.current = null;
        } else {
          lastTap.current = { t: now, x: e.clientX, y: e.clientY };
        }
        return;
      }
      (e.target as Element).setPointerCapture?.(e.pointerId);
      panRef.current = { px: e.clientX, py: e.clientY, vb: { ...vbRef.current } };
      setGrabbing(true);
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinchRef.current = { dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), vb: { ...vbRef.current } };
      panRef.current = null;
      lastTap.current = null;
      (e.target as Element).setPointerCapture?.(e.pointerId);
    }
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.pointerType });
    if (pointers.current.size === 2 && pinchRef.current) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const start = pinchRef.current;
      const mid = toSvg((a.x + b.x) / 2, (a.y + b.y) / 2);
      const w = clampW(start.vb.width * (start.dist / dist));
      setVb(clampVb({
        width: w,
        height: w * RATIO,
        x: mid.x - (mid.x - start.vb.x) * (w / start.vb.width),
        y: mid.y - (mid.y - start.vb.y) * ((w * RATIO) / start.vb.height),
      }));
      return;
    }
    if (panRef.current) {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const unitsPerPx = vbRef.current.width / rect.width;
      const dx = (e.clientX - panRef.current.px) * unitsPerPx;
      const dy = (e.clientY - panRef.current.py) * unitsPerPx;
      setVb(clampVb({ ...panRef.current.vb, x: panRef.current.vb.x - dx, y: panRef.current.vb.y - dy }));
    } else if (pointers.current.size === 1 && e.pointerType !== "mouse") {
      panRef.current = { px: e.clientX, py: e.clientY, vb: { ...vbRef.current } };
    }
  };

  const endPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchRef.current = null;
    if (pointers.current.size === 1) {
      const [p] = [...pointers.current.values()];
      panRef.current = p.t === "mouse" ? { px: p.x, py: p.y, vb: { ...vbRef.current } } : null;
    } else if (pointers.current.size === 0) {
      panRef.current = null;
      setGrabbing(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    const cur = vbRef.current;
    const pan = 90 * (cur.width / MAX_W);
    if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomAt({ x: cur.x + cur.width / 2, y: cur.y + cur.height / 2 }, 0.7, true); }
    else if (e.key === "-" || e.key === "_") { e.preventDefault(); zoomAt({ x: cur.x + cur.width / 2, y: cur.y + cur.height / 2 }, 1.4, true); }
    else if (e.key === "0") { e.preventDefault(); flyTo({ ...OCEAN_VIEWBOX }); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); setVb(clampVb({ ...cur, x: cur.x - pan })); }
    else if (e.key === "ArrowRight") { e.preventDefault(); setVb(clampVb({ ...cur, x: cur.x + pan })); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setVb(clampVb({ ...cur, y: cur.y - pan })); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setVb(clampVb({ ...cur, y: cur.y + pan })); }
  };

  const nodePoint = (n: { lat: number; lng: number }) => project(n.lng, n.lat);

  /** Label discipline: origin + selected + hovered labels always render;
   *  other labels appear as the user zooms in. */
  const zoomPctCalc = Math.round((MAX_W / vb.width) * 100);
  const labelShown = (n: CascadeNode, isSim: boolean, isOrigin: boolean, selected: boolean) =>
    isOrigin || selected || hoverId === n.id || zoomPctCalc >= (isSim ? 150 : 190);
  const maxLabelLen = zoomPctCalc >= 150 ? 40 : 26;

  const showTip = (e: React.PointerEvent, label: string, sub: string) => {
    if (e.pointerType === "touch") return;
    const rect = svgRef.current?.getBoundingClientRect();
    setTip({ label, sub, x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) });
  };

  const renderNode = (n: CascadeNode, isSim: boolean, probability?: number) => {
    const { x, y } = nodePoint(n);
    const isOffshore = !isSim && n.lat < -44;
    if (isOffshore) {
      // Outside Australia: an honest "off the map" note, not a fake coordinate.
      const shortName = n.label.replace(/^New Zealand customers.*$/i, "New Zealand");
      const text = `Off the map · ${shortName.length > 28 ? `${shortName.slice(0, 27)}…` : shortName}`;
      const w = Math.min(300, text.length * 6.9 + 30);
      const selected = n.id === selectedNodeId;
      return (
        <g
          key={`seed-${n.id}`}
          className="cg-node-g"
          onClick={(e) => {
            e.stopPropagation();
            onSelectNode(n.id);
            const rect = svgRef.current?.getBoundingClientRect();
            setPinnedTip({
              label: n.label,
              sub: "Outside Australia — shown for context, not a map location · pinned — click the map to release",
              x: e.clientX - (rect?.left ?? 0),
              y: e.clientY - (rect?.top ?? 0),
            });
          }}
          onPointerEnter={(e) => { setHoverId(n.id); showTip(e, n.label, "Outside Australia — shown for context, not a map location"); }}
          onPointerLeave={() => { setHoverId(n.id === hoverId ? null : hoverId); setTip(null); }}
        >
          <rect
            className="cg-pop"
            x={x - w / 2} y={y - 15} width={w} height={30} rx={15}
            fill="rgba(7,12,22,0.82)" stroke={selected ? "var(--cg-ink)" : "var(--cg-ink-faint)"} strokeWidth={1.2}
            strokeDasharray="4 4" vectorEffect="non-scaling-stroke"
          />
          <text x={x} y={y + 4} textAnchor="middle" fontSize={11.5} fontWeight={600} fill="var(--cg-ink-soft)" style={{ pointerEvents: "none" }}>
            {text}
          </text>
          <title>{`${n.label} — outside Australia, shown for context`}</title>
        </g>
      );
    }
    const color = isSim ? "var(--cg-teal)" : STATUS_COLORS[n.status] ?? "var(--cg-ink-faint)";
    const selected = n.id === selectedNodeId;
    const isMoney = n.kind === "money";
    const isOrigin = n.id === originId;
    const r = isOrigin ? 7.5 : n.order === 0 ? 6.5 : 4.5;
    const dashed = !isSim && n.status === "unknown";
    return (
      <g
        key={`${isSim ? "sim" : "seed"}-${n.id}`}
        className="cg-node-g"
        onClick={(e) => {
          e.stopPropagation();
          onSelectNode(n.id);
          const rect = svgRef.current?.getBoundingClientRect();
          setPinnedTip({
            label: n.label,
            sub: `${isSim ? `Simulated · ${Math.round((probability ?? 0) * 100)}% likely` : PLAIN_STATUS[n.status] ?? n.status} · ${n.kind}${n.approx ? " · approximate location" : ""} · pinned — click the map to release`,
            x: e.clientX - (rect?.left ?? 0),
            y: e.clientY - (rect?.top ?? 0),
          });
        }}
        onPointerEnter={(e) => {
          setHoverId(n.id);
          showTip(
            e,
            n.label,
            `${isSim ? `Simulated · ${Math.round((probability ?? 0) * 100)}% likely` : PLAIN_STATUS[n.status] ?? n.status}${n.approx ? " · approximate location" : ""}`,
          );
        }}
        onPointerLeave={() => { setHoverId((h) => (h === n.id ? null : h)); setTip(null); }}
      >
        {(isOrigin || isSim) && (
          <circle className="cg-node-halo" cx={x} cy={y} r={r + 7} fill={color} opacity={isOrigin && originActive ? 0.18 : 0.1}>
            {isOrigin && originActive && (
              <>
                <animate attributeName="r" values={`${r + 6};${r + 16};${r + 6}`} dur="2.8s" repeatCount="indefinite" />
                <animate attributeName="opacity" values="0.24;0.05;0.24" dur="2.8s" repeatCount="indefinite" />
              </>
            )}
          </circle>
        )}
        {highlighted.has(n.id) && !isSim && (
          <circle cx={x} cy={y} r={r + 5.5} fill="none" stroke="var(--cg-violet)" strokeWidth={1.5} opacity={0.95} vectorEffect="non-scaling-stroke" />
        )}
        {isSim && (
          <circle cx={x} cy={y} r={r + 4} fill="none" stroke="var(--cg-teal)" strokeWidth={1.1} strokeDasharray="3 3" opacity={0.85} vectorEffect="non-scaling-stroke" />
        )}
        {n.approx && (
          // Honest geography: a dashed neutral ring marks an approximate
          // anchor, so nobody reads it as a verified pinpoint.
          <circle cx={x} cy={y} r={r + 7.5} fill="none" stroke="var(--cg-ink-soft)" strokeWidth={1} strokeDasharray="2 3.5" opacity={0.75} vectorEffect="non-scaling-stroke" />
        )}
        {selected && <circle cx={x} cy={y} r={r + 4} fill="none" stroke="var(--cg-ink)" strokeWidth={1.4} vectorEffect="non-scaling-stroke" />}
        {isMoney ? (
          <rect
            className="cg-pop"
            x={x - r} y={y - r} width={r * 2} height={r * 2}
            fill={dashed ? "transparent" : color} fillOpacity={dashed ? 0 : 0.28}
            stroke={color} strokeWidth={1.7} transform={`rotate(45 ${x} ${y})`}
            strokeDasharray={dashed ? "2 2" : undefined} vectorEffect="non-scaling-stroke"
          />
        ) : (
          <circle
            className="cg-pop"
            cx={x} cy={y} r={r}
            fill={dashed ? "transparent" : color} fillOpacity={dashed ? 0 : 0.92}
            stroke={color} strokeWidth={1.6}
            strokeDasharray={dashed ? "2 2" : undefined} vectorEffect="non-scaling-stroke"
          />
        )}
        {!isSim && n.status === "modelled" && <circle cx={x} cy={y} r={1.9} fill="var(--cg-ocean-1)" opacity={0.9} />}
        {labelShown(n, isSim, isOrigin, selected) ? (
          <text
            className="cg-node-label"
            x={x + r + 6} y={y - 1}
            fontSize={12} fontWeight={isOrigin ? 700 : 550}
            fill="var(--cg-ink)" stroke="rgba(5,9,17,0.9)" strokeWidth={3.2} paintOrder="stroke"
            style={{ pointerEvents: "none", transition: "fill 140ms ease" }}
          >
            {n.label.length > maxLabelLen ? `${n.label.slice(0, maxLabelLen - 1)}…` : n.label}
            {n.approx ? " (approx.)" : ""}
          </text>
        ) : null}
        {isSim && probability !== undefined && (
          <text x={x + r + 6} y={y + 11} fontSize={10} fontWeight={600} fill="var(--cg-teal)" stroke="rgba(5,9,17,0.9)" strokeWidth={3} paintOrder="stroke" style={{ pointerEvents: "none" }}>
            {`Simulated · ${Math.round(probability * 100)}% likely`}
          </text>
        )}
        <title>{`${n.label} — ${isSim ? "simulated" : PLAIN_STATUS[n.status] ?? n.status}${n.approx ? " (location approximate)" : ""}`}</title>
      </g>
    );
  };

  const renderEdge = (e: { from: string; to: string; status?: string; relation?: string; basis?: string }, isSim: boolean) => {
    const a = byId.get(e.from) ?? (simNodeById.has(e.from) ? sim!.nodes.find((n) => n.id === e.from) : undefined);
    const b = byId.get(e.to) ?? (simNodeById.has(e.to) ? sim!.nodes.find((n) => n.id === e.to) : undefined);
    if (!a || !b) return null;
    const p1 = nodePoint(a);
    const p2 = nodePoint(b);
    const stroke = isSim
      ? "var(--cg-teal)"
      : e.status === "modelled"
        ? "var(--cg-teal)"
        : e.status === "open"
          ? "var(--cg-ink-faint)"
          : "var(--cg-amber)";
    const flowing = isSim || e.status === "confirmed";
    return (
      <path
        key={`${isSim ? "sim-" : ""}${e.from}->${e.to}`}
        d={edgePath(p1.x, p1.y, p2.x, p2.y)}
        fill="none"
        stroke={stroke}
        strokeWidth={isSim ? 1.3 : e.status === "confirmed" ? 1.7 : 1.1}
        strokeDasharray={isSim ? "7 7" : e.status === "open" ? "2 5" : e.status === "modelled" ? "6 4" : flowing ? "9 7" : undefined}
        strokeLinecap="round"
        opacity={isSim ? 0.55 : e.status === "open" ? 0.6 : 0.85}
        className={flowing ? "cg-edge-flow" : undefined}
        vectorEffect="non-scaling-stroke"
      >
        <title>{`${e.relation ?? ""} — ${e.basis ?? ""}`}</title>
      </path>
    );
  };

  const zoomPct = zoomPctCalc;
  const alive = nodes.length + (sim?.nodes.length ?? 0);

  return (
    <div className={`cg-mapwrap ${wrapClassName ?? ""}`}>
      <svg
        ref={svgRef}
        viewBox={`${vb.x.toFixed(2)} ${vb.y.toFixed(2)} ${vb.width.toFixed(2)} ${vb.height.toFixed(2)}`}
        className={grabbing ? "cg-grabbing" : undefined}
        role="application"
        aria-label="Interactive map of Australia showing an incident and how its consequences spread. Zoom with the mouse wheel, pinch or the plus and minus controls; drag to pan."
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onDoubleClick={(e) => zoomAt(toSvg(e.clientX, e.clientY), 0.55, true)}
        onClick={() => setPinnedTip(null)}
        onKeyDown={(e) => {
          // Escape releases a pinned tip (the user's choice, not the cursor's);
          // every other key drives the original zoom/pan behaviour.
          if (e.key === "Escape") { setPinnedTip(null); return; }
          onKeyDown(e);
        }}
        preserveAspectRatio="xMidYMid meet"
      >
        <defs>
          <radialGradient id="cg-ocean" cx="58%" cy="28%" r="88%">
            <stop offset="0%" stopColor="var(--cg-ocean-0)" />
            <stop offset="100%" stopColor="var(--cg-ocean-1)" />
          </radialGradient>
          <linearGradient id="cg-land" x1="0" y1="0" x2="0.35" y2="1">
            <stop offset="0%" stopColor="var(--cg-land-0)" />
            <stop offset="100%" stopColor="var(--cg-land-1)" />
          </linearGradient>
          <radialGradient id="cg-vignette" cx="50%" cy="44%" r="78%">
            <stop offset="62%" stopColor="rgba(0,0,0,0)" />
            <stop offset="100%" stopColor="rgba(0,0,0,0.45)" />
          </radialGradient>
        </defs>

        <rect x={0} y={0} width={OCEAN_VIEWBOX.width} height={OCEAN_VIEWBOX.height} fill="url(#cg-ocean)" />
        {/* graticule */}
        <g opacity={0.4}>
          {Array.from({ length: 9 }, (_, i) => (
            <line key={`gx${i}`} x1={(i + 1) * 100} y1={0} x2={(i + 1) * 100} y2={OCEAN_VIEWBOX.height} stroke="var(--cg-grid)" strokeWidth={0.6} vectorEffect="non-scaling-stroke" />
          ))}
          {Array.from({ length: 9 }, (_, i) => (
            <line key={`gy${i}`} x1={0} y1={(i + 1) * 100} x2={OCEAN_VIEWBOX.width} y2={(i + 1) * 100} stroke="var(--cg-grid)" strokeWidth={0.6} vectorEffect="non-scaling-stroke" />
          ))}
        </g>

        {/* coast glow + landmass (real geometry) */}
        <g fill="none" stroke="var(--cg-coast)" strokeWidth={6} opacity={0.16} filter="blur(8px)">
          {AU_STATES.map((s) => <path key={`glow-${s.code}`} d={s.path} />)}
        </g>
        <g>
          {AU_STATES.map((s) => (
            <path key={s.code} d={s.path} fill="url(#cg-land)" stroke="var(--cg-coast)" strokeOpacity={0.38} strokeWidth={0.9} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          ))}
        </g>
        {AU_STATES.map((s) => (
          <text
            key={`lbl-${s.code}`}
            x={s.labelAt.x} y={s.labelAt.y}
            textAnchor="middle" fontSize={14} letterSpacing={6} fontWeight={600}
            fill="rgba(226,220,205,0.17)"
            style={{ pointerEvents: "none", fontFamily: "var(--font-sans), system-ui, sans-serif" }}
          >
            {s.code}
          </text>
        ))}

        {/* graph, then simulation overlay, then the discovery overlay */}
        {edges.map((e) => renderEdge(e, false))}
        {nodes.map((n) => renderNode(n, false))}
        {sim && (
          <g className="cg-simbadge">
            {sim.edges.map((e) => renderEdge(e, true))}
            {sim.nodes.map((n) => renderNode(n as unknown as CascadeNode, true, n.probability))}
          </g>
        )}
        {discoveryNodes && discoveryNodes.length > 0 && (
          <g className="cg-discovery" opacity={0.96}>
            {(rippleEdges ?? []).map((r, i) => (
              <g key={`ripple-${i}`}>
                <path
                  d={edgePath(r.x1, r.y1, r.x2, r.y2)}
                  fill="none"
                  stroke="var(--cg-violet)"
                  strokeWidth={1.7}
                  strokeDasharray="1 5"
                  strokeLinecap="round"
                  opacity={0.92}
                  vectorEffect="non-scaling-stroke"
                >
                  <title>{r.label}</title>
                </path>
                <circle cx={r.x2} cy={r.y2} r={3} fill="var(--cg-violet)" fillOpacity={0.9} pointerEvents="none" />
              </g>
            ))}
            {(discoveryEdges ?? []).map((e) => {
              const a = discoveryNodes.find((n) => n.id === e.from);
              const b = discoveryNodes.find((n) => n.id === e.to);
              if (!a || !b) return null;
              const stroke = DISCOVERY_COLORS[e.status] ?? "var(--cg-ink-faint)";
              return (
                <path
                  key={`disc-${e.from}->${e.to}`}
                  d={edgePath(a.x, a.y, b.x, b.y)}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.4}
                  strokeDasharray={e.rail === "paid" ? "2 4" : "5 5"}
                  opacity={e.rail === "planned" ? 0.4 : 0.85}
                  vectorEffect="non-scaling-stroke"
                >
                  <title>{`${e.rail} ask — answered ${e.status}`}</title>
                </path>
              );
            })}
            {discoveryNodes.map((n) => {
              const color = DISCOVERY_COLORS[n.status] ?? "var(--cg-ink-faint)";
              const selected = n.id === selectedDiscoveryId;
              const r = n.depth === 0 ? 7 : n.depth === 2 ? 4 : 5.5;
              const isSeed = n.depth === 0;
              const label = n.depth === 0 ? n.label : n.question ?? n.label;
              const short = label.length > 44 ? `${label.slice(0, 43)}…` : label;
              return (
                <g
                  key={`disc-${n.id}`}
                  className="cg-node-g"
                  style={{ cursor: onSelectDiscoveryNode ? "pointer" : "default" }}
                  onClick={(e) => {
                    if (onSelectDiscoveryNode) {
                      e.stopPropagation();
                      onSelectDiscoveryNode(n.id);
                      const rect = svgRef.current?.getBoundingClientRect();
                      setPinnedTip({
                        label: isSeed ? "Your starting point" : n.minerSlug ?? n.minerId ?? "Specialist",
                        sub: `${PLAIN_STATUS[n.status] ?? n.status}${n.costUsd ? ` · $${n.costUsd.toFixed(2)}` : ""} — ${(n.question ?? n.label).slice(0, 90)} · pinned — click the map to release`,
                        x: e.clientX - (rect?.left ?? 0),
                        y: e.clientY - (rect?.top ?? 0),
                      });
                    }
                  }}
                  onPointerEnter={(e) => {
                    showTip(
                      e,
                      isSeed ? "Your starting point" : n.minerSlug ?? n.minerId ?? "Specialist",
                      `${PLAIN_STATUS[n.status] ?? n.status}${n.costUsd ? ` · $${n.costUsd.toFixed(2)}` : ""} — ${(n.question ?? n.label).slice(0, 90)}`,
                    );
                  }}
                  onPointerLeave={() => setTip(null)}
                >
                  {selected && <circle cx={n.x} cy={n.y} r={r + 5} fill="none" stroke="var(--cg-ink)" strokeWidth={1.4} vectorEffect="non-scaling-stroke" />}
                  {isSeed ? (
                    <circle cx={n.x} cy={n.y} r={r} fill="none" stroke={color} strokeWidth={2} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
                  ) : (
                    <rect
                      x={n.x - r} y={n.y - r} width={r * 2} height={r * 2}
                      fill={color} fillOpacity={n.status === "unknown" ? 0.14 : 0.34}
                      stroke={n.rail === "paid" ? "var(--cg-violet)" : color}
                      strokeWidth={1.6}
                      transform={`rotate(45 ${n.x} ${n.y})`}
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                  <text
                    x={isSeed ? n.x - r - 5 : n.x + r + 5}
                    y={n.y + 3.5}
                    fontSize={10.5}
                    fontWeight={isSeed ? 700 : 550}
                    textAnchor={isSeed ? "end" : "start"}
                    fill={isSeed ? "var(--cg-ink)" : "var(--cg-ink-soft)"}
                    stroke="rgba(5,9,17,0.9)" strokeWidth={3.2} paintOrder="stroke"
                    style={{ pointerEvents: "none" }}
                  >
                    {short}
                  </text>
                  <title>{`${PLAIN_STATUS[n.status] ?? n.status} — ${n.question ?? n.label}`}</title>
                </g>
              );
            })}
            {anchorNote && (() => {
              const seedNode = discoveryNodes.find((n) => n.depth === 0);
              if (!seedNode) return null;
              return (
                <text
                  x={seedNode.x}
                  y={seedNode.y + 18}
                  fontSize={9}
                  textAnchor="middle"
                  fill="var(--cg-ink-soft)"
                  stroke="rgba(5,9,17,0.9)"
                  strokeWidth={3.2}
                  paintOrder="stroke"
                  style={{ fontStyle: "italic", pointerEvents: "none" }}
                >
                  {anchorNote}
                </text>
              );
            })()}
          </g>
        )}

        <rect x={0} y={0} width={OCEAN_VIEWBOX.width} height={OCEAN_VIEWBOX.height} fill="url(#cg-vignette)" pointerEvents="none" />
      </svg>

      {/* caption pill */}
      {caption && <div className="cg-mapcap">{caption}</div>}

      {/* legend — the map explains its own marks */}
      <div className="cg-legend" aria-label="Map key">
        <div className="cg-legend-title">Key</div>
        <div className="cg-legend-row"><span className="cg-swatch cg-swatch-amp" /> Confirmed</div>
        <div className="cg-legend-row"><span className="cg-swatch cg-swatch-teal" /> Estimated</div>
        <div className="cg-legend-row"><span className="cg-swatch cg-swatch-hollow" /> Unknown</div>
        <div className="cg-legend-row"><span className="cg-swatch cg-swatch-money" /> Money</div>
        {sim && <div className="cg-legend-row"><span className="cg-swatch cg-swatch-sim" /> Simulated</div>}
        {sim && <div className="cg-legend-row"><span className="cg-swatch cg-swatch-discovered" /> Your questions</div>}
        {hasApprox && <div className="cg-legend-row"><span className="cg-swatch cg-swatch-approx" /> Approximate place</div>}
        <div className="cg-legend-note">Lines show links, not travel routes.</div>
      </div>

      {/* zoom + fit controls */}
      <div className="cg-mapctl-wrap">
        <div className="cg-mapctl">
          <button type="button" className="cg-iconbtn" aria-label="Zoom in" title="Zoom in" onClick={() => zoomAt({ x: vb.x + vb.width / 2, y: vb.y + vb.height / 2 }, 0.65, true)}><Plus size={16} aria-hidden /></button>
          <button type="button" className="cg-iconbtn" aria-label="Zoom out" title="Zoom out" onClick={() => zoomAt({ x: vb.x + vb.width / 2, y: vb.y + vb.height / 2 }, 1.55, true)}><Minus size={16} aria-hidden /></button>
          <button type="button" className="cg-iconbtn" aria-label="Fit map" title="Show all of Australia" onClick={() => flyTo({ ...OCEAN_VIEWBOX })}><Maximize2 size={14} aria-hidden /></button>
        </div>
        <span className="cg-chip cg-zoom">{zoomPct}%</span>
      </div>

      {/* A pinned tip (clicked node) wins over the hover tip: the user's
          choice keeps it open while the cursor moves elsewhere. */}
      {(() => {
        const shownTip = pinnedTip ?? tip;
        if (!shownTip) return null;
        return (
          <div
            className={`cg-tip${pinnedTip ? " cg-tip-pinned" : ""}`}
            style={{ left: Math.min(shownTip.x + 14, (svgRef.current?.clientWidth ?? 400) - 220), top: shownTip.y + 14 }}
          >
            <div className="cg-tip-title">{shownTip.label}</div>
            <div className="cg-tip-sub">{shownTip.sub}</div>
          </div>
        );
      })()}

      <span className="sr-only">{alive} places shown on the map.</span>
    </div>
  );
}
