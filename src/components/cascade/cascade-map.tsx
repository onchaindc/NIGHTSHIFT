"use client";

/**
 * The Cascade map — a fixed-dark, hand-rolled inline SVG (the repo's map
 * idiom: no d3, no external tiles) on REAL Australia state geometry
 * (generated, Douglas–Peucker-simplified — see scripts/build-au-geo.mjs).
 *
 * Interaction model (modern map behaviour, desktop + touch):
 *   - hover a place: a small card previews it; click / tap pins the card open
 *     (click the map, the × or press Escape to release)
 *   - hover a link: its card shows what connects the two places and why
 *   - focus: the selected (or hovered) place lights its own links and dims
 *     the rest of the story, so the chain reads at a glance
 *   - wheel / trackpad: zoom at cursor (clamped, cursor-anchored)
 *   - drag: pan; two-finger pinch: zoom; double-click / double-tap: zoom in
 *   - +/−/fit/fullscreen controls, keyboard (+, -, 0, arrows, Escape)
 *
 * Honest geography: a dashed ring marks an approximate location, and a node
 * outside Australia's bounds (e.g. New Zealand) is drawn as a labelled
 * "off the map" note instead of a fake pinpoint in the ocean.
 *
 * The map carries its own key and caption, so it explains itself anywhere.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { Download, Minimize2, Minus, Plus, Scan, X } from "lucide-react";

import { AU_STATES, OCEAN_VIEWBOX } from "@/lib/cascade/australia-geo";
import { WORLD_LAND } from "@/lib/cascade/world-land";
import { WORLD_PLACES } from "@/lib/cascade/world-places";
import { orderLabel, project } from "@/lib/cascade/cascade-ui";
import type { CascadeEdge, CascadeNode } from "@/lib/cascade/incidents";
import type { Detonation } from "@/lib/cascade/cascade-ui";
import type { DiscoveryMapEdge, DiscoveryMapNode } from "@/lib/cascade/discovery-view";

export interface ViewBox { x: number; y: number; width: number; height: number }
export interface CascadeMapHandle { getVb: () => ViewBox; }

const RATIO = OCEAN_VIEWBOX.height / OCEAN_VIEWBOX.width; // 0.95
const MIN_W = OCEAN_VIEWBOX.width / 10;
/** The map is no longer Australia-bounded: the projection is a true
 *  equirectangular grid, so every named world place sits at its real
 *  position relative to the continent (Singapore ~6,000 map-units north-west,
 *  Helsinki far to the north). Panning and zooming reach them instead of the
 *  old clamp throwing every place outside Australia away. */
const WORLD_VIEWBOX = { x: -5900, y: -2000, width: 7800, height: 3100 };
const MAX_W = WORLD_VIEWBOX.width;
const FLY_MS = 520;

function clampW(w: number): number {
  return Math.min(MAX_W, Math.max(MIN_W, w));
}

/** Keep the box inside the world space, preserving the frame aspect. */
function clampVb(vb: ViewBox): ViewBox {
  const w = clampW(vb.width);
  const h = w * RATIO;
  return {
    width: w,
    height: h,
    x: Math.min(WORLD_VIEWBOX.x + WORLD_VIEWBOX.width - w, Math.max(WORLD_VIEWBOX.x, vb.x)),
    y: Math.min(WORLD_VIEWBOX.y + WORLD_VIEWBOX.height - h, Math.max(WORLD_VIEWBOX.y, vb.y)),
  };
}

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

export interface CascadeMapProps {
  nodes: CascadeNode[];
  edges: CascadeEdge[];
  sim: Detonation | null;
  selectedNodeId: string | null;
  externalHoverId?: string | null;
  onSelectNode: (id: string) => void;
  highlightNodeIds: string[];
  originId?: string;
  originActive?: boolean;
  /** BBox to fly to (map coordinates); re-flies whenever focusNonce changes. */
  focusBBox?: { minX: number; minY: number; maxX: number; maxY: number } | null;
  focusNonce?: number;
  /** Extra class for the wrapper (height comes from .cg-mapwrap by default). */
  wrapClassName?: string;
  /** Small caption pill at the top-left of the map. */
  caption?: string;
  /** Discovery-engine overlay: the live asks a run receipted, fanned around
   *  the seed's anchor. Dashed rails, diamond question markers, status-coloured. */
  discoveryNodes?: DiscoveryMapNode[];
  discoveryEdges?: DiscoveryMapEdge[];
  /** True when the circumstances run declared NO stated location: the seed
   *  anchor is LAYOUT-ONLY, and the map must say so instead of posing as a
   *  plotted place (founder rule: unknown location is stated, never implied). */
  discoveryUnknownSeed?: boolean;
  selectedDiscoveryId?: string | null;
  onSelectDiscoveryNode?: (id: string) => void;
  /** Candidate ripples (scenario assumptions switched on): dashed violet
   *  threads from the receipt that carries each to the anchor. Drawn only
   *  for assumptions toggled ON — the map is the scenario's canvas. */
  rippleEdges?: Array<{ x1: number; y1: number; x2: number; y2: number; label: string }>;
  /** Declared-anchor honesty line under the seed pin — e.g.
   *  "location not stated — pinned here, not geolocated". */
  anchorNote?: string | null;
  /** Initial map view (restored from a shared link). */
  initialVb?: ViewBox | null;
  /** The place a world anchor was resolved from ("Singapore") — named next
   *  to the seed pin when the run anchors beyond Australia. */
  discoveryAnchorPlace?: string | null;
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

const KIND_PLAIN: Record<string, string> = {
  org: "Organisation",
  infrastructure: "Infrastructure",
  money: "Money",
  regulator: "Regulator",
  region: "Region or public",
  industry: "Industry",
};

/** Thin graticule across the whole reachable world, drawn in the map's own
 *  projection — the frame reads as a map beyond Australia too, where runs
 *  anchored overseas now pin. */
const GRATICULE: string[] = (() => {
  const paths: string[] = [];
  for (let lng = -135; lng <= 180; lng += 15) {
    const a = project(lng, 62);
    const b = project(lng, -48);
    paths.push(`M${a.x.toFixed(1)},${a.y.toFixed(1)} L${b.x.toFixed(1)},${b.y.toFixed(1)}`);
  }
  for (let lat = -45; lat <= 60; lat += 15) {
    const a = project(-136, lat);
    const b = project(192, lat);
    paths.push(`M${a.x.toFixed(1)},${a.y.toFixed(1)} L${b.x.toFixed(1)},${b.y.toFixed(1)}`);
  }
  return paths;
})();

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

type PopTone = "amber" | "teal" | "risk" | "violet" | "faint";

interface PopSeed {
  key: string;
  title: string;
  status: string;
  tone: PopTone;
  meta: { label: string; value: string }[];
  body?: string;
  /** Longer text shown only in the details modal. */
  fullBody?: string;
  source?: string;
  sourceUrl?: string;
  /** Label of the pinned card's action button. */
  cta?: string;
  onCta?: () => void;
}

/** Where a card is anchored: SVG map coordinates (follows pan/zoom) or
 *  wrapper-relative pixels (pointer anchors, e.g. links). */
interface PopState {
  seed: PopSeed;
  at?: { x: number; y: number };
  client?: { x: number; y: number };
}

function trim(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export const CascadeMap = forwardRef<CascadeMapHandle, CascadeMapProps>(function CascadeMap(props, ref) {
  const {
  nodes,
  edges,
  sim,
  selectedNodeId,
  externalHoverId,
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
  discoveryUnknownSeed = false,
  discoveryAnchorPlace = null,
  selectedDiscoveryId,
  onSelectDiscoveryNode,
  rippleEdges,
  anchorNote,
  initialVb,
  } = props;
    const wrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [vb, setVb] = useState<ViewBox>({ ...OCEAN_VIEWBOX });
  const [grabbing, setGrabbing] = useState(false);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [modalSeed, setModalSeed] = useState<PopSeed | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const hoverHideTimer = useRef<number | null>(null);
  const cancelHideHover = useCallback(() => {
    if (hoverHideTimer.current) { window.clearTimeout(hoverHideTimer.current); hoverHideTimer.current = null; }
  }, []);
  const scheduleHideHover = useCallback(() => {
    cancelHideHover();
    hoverHideTimer.current = window.setTimeout(() => setHoverCard(null), 200);
  }, [cancelHideHover]);

  useEffect(() => {
    if (!modalSeed) return;
    const prev = document.activeElement as HTMLElement | null;
    const modal = modalRef.current;
    if (modal) {
      const focusables = modal.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      (focusables[0] as HTMLElement | null)?.focus();
    }
    return () => { prev?.focus?.(); };
  }, [modalSeed]);
  /* Hover preview card (mouse only) and pinned card (click / tap). The
   * pinned card is the user's choice: it stays open until the map background,
   * its × button or Escape releases it. */
  const [hoverCard, setHoverCard] = useState<PopState | null>(null);
  const [pinnedCard, setPinnedCard] = useState<PopState | null>(null);
  const [isFull, setIsFull] = useState(false);
  const [, setBoxTick] = useState(0);
  const vbRef = useRef(vb);
  vbRef.current = vb;
  useImperativeHandle(ref, () => ({ getVb: () => vbRef.current }), []);
  /* Restore a shared view's map position once. */
  const initialVbApplied = useRef(false);
  useEffect(() => {
    if (initialVbApplied.current || !initialVb) return;
    initialVbApplied.current = true;
    setVb(clampVb(initialVb));
  }, [initialVb]);
  const rafRef = useRef<number | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number; t: string }>());
  const panRef = useRef<{ px: number; py: number; vb: ViewBox } | null>(null);
  const pinchRef = useRef<{ dist: number; vb: ViewBox } | null>(null);
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const simNodeById = useMemo(() => new Set((sim?.nodes ?? []).map((n) => n.id)), [sim]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const highlighted = useMemo(() => new Set(highlightNodeIds), [highlightNodeIds]);
  const hasApprox = useMemo(() => nodes.some((n) => n.approx || n.lat < -44), [nodes]);

  /* Links by place, so a focused place can light its own chain. */
  const neighbours = useMemo(() => {
    const m = new Map<string, Set<string>>();
    const add = (a: string, b: string) => {
      if (!m.has(a)) m.set(a, new Set());
      m.get(a)!.add(b);
    };
    for (const e of [...edges, ...(sim?.edges ?? [])]) {
      add(e.from, e.to);
      add(e.to, e.from);
    }
    return m;
  }, [edges, sim]);
  const chainId = hoverId ?? selectedNodeId ?? externalHoverId ?? null;
  const chain = useMemo(() => {
    if (!chainId) return null;
    return new Set<string>([chainId, ...(neighbours.get(chainId) ?? [])]);
  }, [chainId, neighbours]);

  /* Re-render when the map box resizes, so a pinned card stays anchored. */
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setBoxTick((t) => t + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* Fullscreen toggle on the map card. */
  useEffect(() => {
    const onChange = () => {
      const wrap = wrapRef.current;
      setIsFull(!!wrap && document.fullscreenElement === wrap);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    if (document.fullscreenElement === wrap) {
      void document.exitFullscreen?.();
    } else {
      void wrap.requestFullscreen?.().catch(() => {});
    }
  }, []);

  const exportMapImage = useCallback(() => {
    const svg = svgRef.current;
    if (!svg) return;
    try {
      const clone = svg.cloneNode(true) as SVGSVGElement;
      const rect = svg.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      clone.setAttribute("width", String(w));
      clone.setAttribute("height", String(h));
      clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      clone.removeAttribute("class");
      const ns = "http://www.w3.org/2000/svg";
      const wrap = wrapRef.current;
      const cs = wrap ? getComputedStyle(wrap) : null;
      // Resolve every CSS variable into a literal colour inside the clone.
      // An SVG loaded as an image has no page stylesheet, so `var(--…)`
      // would otherwise fall back to black and the map would be unreadable.
      const literal = (value: string) =>
        value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)/g, (_, name: string, fallback?: string) =>
          cs?.getPropertyValue(name).trim() || fallback?.trim() || "",
        );
      clone.querySelectorAll("animate").forEach((el) => el.remove());
      for (const el of [clone, ...Array.from(clone.querySelectorAll("*"))]) {
        for (const attr of Array.from(el.attributes)) {
          if (attr.name === "class") { el.removeAttribute(attr.name); continue; }
          if (attr.value.includes("var(")) el.setAttribute(attr.name, literal(attr.value));
        }
      }
      const ocean1 = cs?.getPropertyValue("--cg-ocean-1").trim() || "#15305a";
      const ocean0 = cs?.getPropertyValue("--cg-ocean-0").trim() || "#0b1a33";
      const ocean2 = cs?.getPropertyValue("--cg-ocean-2").trim() || "#04070e";
      // Expand the viewBox to the element's exact aspect ratio so the saved
      // image fills edge to edge with no black bands and no stretched land.
      const vb = (clone.getAttribute("viewBox") ?? "").split(/\s+/).map(Number);
      if (vb.length === 4 && vb.every((n) => Number.isFinite(n))) {
        let [vx, vy, vw, vh] = vb;
        const want = w / h;
        if (vw / vh > want) {
          const nh = vw / want;
          vy -= (nh - vh) / 2;
          vh = nh;
        } else {
          const nw = vh * want;
          vx -= (nw - vw) / 2;
          vw = nw;
        }
        clone.setAttribute("viewBox", `${vx} ${vy} ${vw} ${vh}`);
        const defs = clone.querySelector("defs") ?? clone.insertBefore(document.createElementNS(ns, "defs"), clone.firstChild);
        const sea = document.createElementNS(ns, "radialGradient");
        sea.setAttribute("id", "cg-sea");
        sea.setAttribute("cx", "58%");
        sea.setAttribute("cy", "22%");
        sea.setAttribute("r", "120%");
        const stops: Array<[string, string]> = [
          ["0%", ocean1],
          ["48%", ocean0],
          ["100%", ocean2],
        ];
        for (const [off, color] of stops) {
          const s = document.createElementNS(ns, "stop");
          s.setAttribute("offset", off);
          s.setAttribute("stop-color", color);
          sea.appendChild(s);
        }
        defs.appendChild(sea);
        const bg = document.createElementNS(ns, "rect");
        bg.setAttribute("x", String(vx));
        bg.setAttribute("y", String(vy));
        bg.setAttribute("width", String(vw));
        bg.setAttribute("height", String(vh));
        bg.setAttribute("fill", "url(#cg-sea)");
        clone.insertBefore(bg, clone.firstChild);
      }
      const serializer = new XMLSerializer();
      const svgStr = serializer.serializeToString(clone);
      const blob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = w * 2;
        canvas.height = h * 2;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.scale(2, 2);
          // Fill the letterbox area too, so the saved image has no white bands.
          ctx.fillStyle = ocean2;
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
        }
        URL.revokeObjectURL(url);
        canvas.toBlob((b) => {
          if (!b) return;
          const u = URL.createObjectURL(b);
          const a = document.createElement("a");
          a.href = u;
          a.download = "cascade-map.png";
          a.click();
          // Keep the URL alive long enough for the browser to start the save.
          window.setTimeout(() => URL.revokeObjectURL(u), 10000);
        }, "image/png");
      };
      img.src = url;
    } catch {
      /* ignore */
    }
  }, []);

  /* Escape releases a pinned card even when focus has left the map. */
  useEffect(() => {
    if (!pinnedCard) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setPinnedCard(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pinnedCard]);

  /* Tap / click outside the map releases a pinned card on touch and desktop. */
  useEffect(() => {
    if (!pinnedCard) return;
    const onDocClick = (ev: MouseEvent) => {
      const wrap = wrapRef.current;
      if (wrap && !wrap.contains(ev.target as Node)) setPinnedCard(null);
    };
    const t = window.setTimeout(() => document.addEventListener("click", onDocClick), 0);
    return () => { window.clearTimeout(t); document.removeEventListener("click", onDocClick); };
  }, [pinnedCard]);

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

  /* Bring a place picked from the list — or a question picked from the
   *  answer list — into view when it sits outside the current map window. */
  const autoFocusKey = useRef<string | null>(null);
  useEffect(() => {
    const key = selectedDiscoveryId ? `disc:${selectedDiscoveryId}` : selectedNodeId ? `node:${selectedNodeId}` : null;
    if (!key) {
      autoFocusKey.current = null;
      return;
    }
    if (autoFocusKey.current === key) return;
    autoFocusKey.current = key;
    let pt: { x: number; y: number } | null = null;
    if (selectedDiscoveryId) {
      const dn = discoveryNodes?.find((n) => n.id === selectedDiscoveryId);
      if (dn) pt = { x: dn.x, y: dn.y };
    } else if (selectedNodeId) {
      const n = nodes.find((x) => x.id === selectedNodeId) ?? sim?.nodes.find((x) => x.id === selectedNodeId);
      if (n) pt = project(n.lng, n.lat);
    }
    if (!pt) return;
    const v = vbRef.current;
    const inside =
      pt.x > v.x + v.width * 0.1 && pt.x < v.x + v.width * 0.9 &&
      pt.y > v.y + v.height * 0.1 && pt.y < v.y + v.height * 0.9;
    if (inside) return;
    const w = Math.min(v.width, 560);
    const h = w * RATIO;
    flyTo({ x: pt.x - w / 2, y: pt.y - h / 2, width: w, height: h }, 420);
  }, [selectedNodeId, selectedDiscoveryId, discoveryNodes, nodes, sim, flyTo]);

  /** A run anchored beyond Australia opens on a frame that holds BOTH the
   *  continent and the anchor — the old default view kept the world pin off
   *  the canvas entirely, so "outside Australia" looked like nothing. */
  const worldFitKey = useRef<string | null>(null);
  useEffect(() => {
    const seed = discoveryNodes?.find((n) => n.depth === 0);
    if (!seed) return;
    const inside =
      seed.x >= 0 && seed.x <= OCEAN_VIEWBOX.width && seed.y >= 0 && seed.y <= OCEAN_VIEWBOX.height;
    if (inside) {
      worldFitKey.current = null;
      return;
    }
    const key = `world:${seed.id}`;
    if (worldFitKey.current === key) return;
    worldFitKey.current = key;
    const x0 = Math.min(seed.x, 0);
    const x1 = Math.max(seed.x, OCEAN_VIEWBOX.width);
    const y0 = Math.min(seed.y, 0);
    const y1 = Math.max(seed.y, OCEAN_VIEWBOX.height);
    // 1.35 keeps the anchor and its chip comfortably inside the frame — a
    // 1.12 fit put Singapore at the very edge with its label clipped.
    const w = clampW((x1 - x0) * 1.35);
    const h = w * RATIO;
    flyTo({ x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, width: w, height: h }, 700);
  }, [discoveryNodes, flyTo]);

  /** Client (px) → SVG user units, letterboxing-aware. */
  const toSvg = useCallback((clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const pt = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
    return { x: pt.x, y: pt.y };
  }, []);

  /** Pointer position in wrapper pixels (for card anchors). */
  const relPx = useCallback((clientX: number, clientY: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) };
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
    if (e.key === "Escape") { setModalSeed(null); setPinnedCard(null); setHoverCard(null); return; }
    if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomAt({ x: cur.x + cur.width / 2, y: cur.y + cur.height / 2 }, 0.7, true); }
    else if (e.key === "-" || e.key === "_") { e.preventDefault(); zoomAt({ x: cur.x + cur.width / 2, y: cur.y + cur.height / 2 }, 1.4, true); }
    else if (e.key === "0") { e.preventDefault(); flyTo({ ...OCEAN_VIEWBOX }); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); setVb(clampVb({ ...cur, x: cur.x - pan })); }
    else if (e.key === "ArrowRight") { e.preventDefault(); setVb(clampVb({ ...cur, x: cur.x + pan })); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setVb(clampVb({ ...cur, y: cur.y - pan })); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setVb(clampVb({ ...cur, y: cur.y + pan })); }
  };

  const nodePoint = (n: { lat: number; lng: number }) => project(n.lng, n.lat);

  /** Label discipline: origin + selected + hovered labels always render as
   *  pills; other labels appear as the user zooms in. */
  const zoomPctCalc = Math.round((MAX_W / vb.width) * 100);
  const maxLabelLen = zoomPctCalc >= 150 ? 30 : 22;

  const labelPill = (text: string, x: number, y: number, strong: boolean, approx?: boolean) => {
    const t = `${trim(text, 26)}${approx ? " (approx.)" : ""}`;
    const w = Math.min(280, 16 + t.length * 6.3);
    // Keep the label inside the visible map so it is never cut off at the right edge.
    const cur = vbRef.current;
    const tx = Math.max(cur.x + 4, Math.min(x, cur.x + cur.width - w - 4));
    return (
      <g transform={`translate(${tx}, ${y - 11})`} style={{ pointerEvents: "none" }}>
        <rect
          width={w} height={21} rx={10.5}
          fill="rgba(6,11,20,0.84)"
          stroke={strong ? "rgba(245,242,235,0.36)" : "rgba(245,242,235,0.18)"}
          strokeWidth={1} vectorEffect="non-scaling-stroke"
        />
        <text x={9} y={14.5} fontSize={11} fontWeight={strong ? 650 : 600} fill="#f5f2eb">
          {t}
        </text>
      </g>
    );
  };

  const renderNode = (n: CascadeNode, isSim: boolean, probability?: number) => {
    const { x, y } = nodePoint(n);
    const isOffshore = !isSim && n.lat < -44;
    const selected = n.id === selectedNodeId;
    const dim = chain ? !chain.has(n.id) : false;
    const statusText = isSim
      ? `Simulated · ${Math.round((probability ?? 0) * 100)}% likely`
      : PLAIN_STATUS[n.status] ?? n.status;
    const tone: PopTone = isSim ? "teal" : n.status === "confirmed" ? "amber" : n.status === "modelled" ? "teal" : "faint";

    if (isOffshore) {
      // Outside Australia: an honest "off the map" note, not a fake coordinate.
      const shortName = n.label.replace(/^New Zealand customers.*$/i, "New Zealand");
      const text = `Off the map · ${shortName.length > 28 ? `${shortName.slice(0, 27)}…` : shortName}`;
      const w = Math.min(300, text.length * 6.9 + 30);
      const seed: PopSeed = {
        key: `seed-${n.id}`,
        title: n.label,
        status: "Outside Australia — context only",
        tone: "faint",
        meta: [{ label: "Place", value: "Not on this map" }],
        body: "Shown for context. The map does not put it on a made-up coordinate.",
        cta: "Open full details",
        onCta: () => onSelectNode(n.id),
      };
      return (
        <g
          key={`seed-${n.id}`}
          className="cg-node-g"
          opacity={dim ? 0.3 : 1}
          role="button"
          tabIndex={0}
          aria-label={n.label}
          style={{ transition: "opacity 160ms ease" }}
          onClick={(e) => { e.stopPropagation(); onSelectNode(n.id); setPinnedCard({ seed, at: { x, y } }); setHoverCard(null); }}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelectNode(n.id); setPinnedCard({ seed, at: { x, y } }); } }}
          onPointerEnter={(e) => {
            setHoverId(n.id);
            if (e.pointerType !== "touch") { cancelHideHover(); setHoverCard({ seed, at: { x, y } }); }
          }}
          onPointerLeave={() => {
            setHoverId((h) => (h === n.id ? null : h));
            scheduleHideHover();
          }}
        >
          <circle className="cg-node-hit" cx={x} cy={y} r={16} fill="transparent" pointerEvents="all" />
          <rect
            className="cg-pop"
            x={x - w / 2} y={y - 15} width={w} height={30} rx={15}
            fill="rgba(7,12,22,0.82)" stroke={selected ? "var(--cg-ink)" : "var(--cg-ink-faint)"} strokeWidth={1.2}
            strokeDasharray="4 4" vectorEffect="non-scaling-stroke"
          />
          <text x={x} y={y + 4} textAnchor="middle" fontSize={11.5} fontWeight={600} fill="var(--cg-ink-soft)" style={{ pointerEvents: "none" }}>
            {text}
          </text>
        </g>
      );
    }

    const color = isSim ? "var(--cg-teal)" : STATUS_COLORS[n.status] ?? "var(--cg-ink-faint)";
    const isMoney = n.kind === "money";
    const isOrigin = n.id === originId;
    const r = isOrigin ? 7.5 : n.order === 0 ? 6.5 : 4.5;
    const dashed = !isSim && n.status === "unknown";
    const statement = n.evidence?.[0]?.statement;
    const seed: PopSeed = {
      key: `${isSim ? "sim" : "seed"}-${n.id}`,
      title: n.label,
      status: statusText,
      tone,
      meta: [
        { label: "Type", value: KIND_PLAIN[n.kind] ?? n.kind },
        { label: "Distance", value: orderLabel(n.order) },
        ...(n.approx ? [{ label: "Location", value: "Approximate anchor" }] : []),
      ],
      body: isSim
        ? "A model estimate from the stated assumptions. It is not evidence."
        : statement ? trim(statement, 170) : undefined,
      fullBody: isSim
        ? "A model estimate from the stated assumptions. It is not evidence."
        : statement,
      source: isSim ? undefined : n.evidence?.[0]?.source?.name,
      sourceUrl: isSim ? undefined : n.evidence?.[0]?.source?.url,
      cta: "Open full details",
      onCta: () => onSelectNode(n.id),
    };

    return (
      <g
        key={`${isSim ? "sim" : "seed"}-${n.id}`}
        className="cg-node-g"
        opacity={dim ? 0.3 : 1}
        role="button"
        tabIndex={0}
        aria-label={n.label}
        style={{ transition: "opacity 160ms ease" }}
        onClick={(e) => {
          e.stopPropagation();
          onSelectNode(n.id);
          setPinnedCard({ seed, at: { x, y } });
          setHoverCard(null);
        }}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelectNode(n.id); setPinnedCard({ seed, at: { x, y } }); } }}
        onPointerEnter={(e) => {
          setHoverId(n.id);
          if (e.pointerType !== "touch") { cancelHideHover(); setHoverCard({ seed, at: { x, y } }); }
        }}
        onPointerLeave={() => {
          setHoverId((h) => (h === n.id ? null : h));
          scheduleHideHover();
        }}
      >
        <circle className="cg-node-hit" cx={x} cy={y} r={r + 10} fill="transparent" pointerEvents="all" />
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
        {selected && <circle className="cg-node-ring" cx={x} cy={y} r={r + 5} fill="none" stroke="var(--cg-ink)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
        {(n.evidence?.length ?? 0) >= 2 && !isSim && (
          <circle cx={x} cy={y} r={r + 2.5} fill="none" stroke={color} strokeWidth={0.8} opacity={0.55} vectorEffect="non-scaling-stroke" />
        )}
        {isMoney ? (
          <rect
            className="cg-node-ink"
            x={x - r} y={y - r} width={r * 2} height={r * 2}
            fill={dashed ? "transparent" : color} fillOpacity={dashed ? 0 : 0.28}
            stroke={color} strokeWidth={1.7} transform={`rotate(45 ${x} ${y})`}
            strokeDasharray={dashed ? "2 2" : undefined} vectorEffect="non-scaling-stroke"
          />
        ) : (
          <circle
            className="cg-node-ink"
            cx={x} cy={y} r={r}
            fill={dashed ? "transparent" : color} fillOpacity={dashed ? 0 : 0.92}
            stroke={color} strokeWidth={1.6}
            strokeDasharray={dashed ? "2 2" : undefined} vectorEffect="non-scaling-stroke"
          />
        )}
        {!isSim && n.status === "modelled" && <circle cx={x} cy={y} r={1.9} fill="var(--cg-ocean-1)" opacity={0.9} />}
        {isOrigin || selected || hoverId === n.id ? (
          labelPill(n.label, x + r + 8, y, isOrigin || selected, n.approx)
        ) : zoomPctCalc >= (isSim ? 150 : 190) && !isMoney ? (
          <text
            className="cg-node-label"
            x={x + r + 6} y={y - 1}
            fontSize={zoomPctCalc >= 250 ? 9 : 12} fontWeight={550}
            fill="var(--cg-ink)" stroke="rgba(5,9,17,0.9)" strokeWidth={3.2} paintOrder="stroke"
            style={{ pointerEvents: "none", transition: "fill 140ms ease" }}
          >
            {trim(n.label, maxLabelLen)}
            {n.approx ? " (approx.)" : ""}
          </text>
        ) : null}
        {isSim && probability !== undefined && (
          <text x={x + r + 6} y={y + 16} fontSize={10} fontWeight={600} fill="var(--cg-teal)" stroke="rgba(5,9,17,0.9)" strokeWidth={3} paintOrder="stroke" style={{ pointerEvents: "none" }}>
            {`Simulated · ${Math.round(probability * 100)}% likely`}
          </text>
        )}
      </g>
    );
  };

  const renderEdge = (e: { from: string; to: string; status?: string; relation?: string; basis?: string; source?: { name: string; url?: string; date?: string } }, isSim: boolean) => {
    const a = byId.get(e.from) ?? (simNodeById.has(e.from) ? sim!.nodes.find((n) => n.id === e.from) : undefined);
    const b = byId.get(e.to) ?? (simNodeById.has(e.to) ? sim!.nodes.find((n) => n.id === e.to) : undefined);
    if (!a || !b) return null;
    const p1 = nodePoint(a);
    const p2 = nodePoint(b);
    const d = edgePath(p1.x, p1.y, p2.x, p2.y);
    const stroke = isSim
      ? "var(--cg-teal)"
      : e.status === "modelled"
        ? "var(--cg-teal)"
        : e.status === "open"
          ? "var(--cg-ink-faint)"
          : "var(--cg-amber)";
    const flowing = isSim || e.status === "confirmed";
    const onChain = !chainId || e.from === chainId || e.to === chainId;
    const dim = !onChain;
    const bright = !!chainId && onChain;
    const edgeStatus = isSim
      ? "Simulated link"
      : e.status === "confirmed"
        ? "Confirmed link"
        : e.status === "reported"
          ? "Reported link"
          : e.status === "modelled"
            ? "Estimated link"
            : "Open question";
    const tone: PopTone = isSim || e.status === "modelled" ? "teal" : e.status === "open" ? "faint" : e.status === "reported" ? "violet" : "amber";
    const seed: PopSeed = {
      key: `${isSim ? "sim" : "seed"}edge-${e.from}->${e.to}`,
      title: `${trim(a.label, 26)} → ${trim(b.label, 26)}`,
      status: edgeStatus,
      tone,
      meta: [
        { label: "Link", value: e.relation ?? "connected" },
        ...(isSim ? [{ label: "Kind", value: "Model result, not evidence" }] : []),
      ],
      body: e.basis ? trim(e.basis, 170) : undefined,
      fullBody: e.basis,
      source: e.source?.name,
      sourceUrl: e.source?.url,
    };
    return (
      <g key={seed.key} opacity={dim ? 0.14 : 1} style={{ transition: "opacity 160ms ease" }}>
        <path
          d={d}
          fill="none"
          stroke="rgba(0,0,0,0)"
          strokeWidth={16}
          pointerEvents="stroke"
          className="cg-edge-hit"
          style={{ cursor: "pointer" }}
          onPointerEnter={(ev) => {
            if (ev.pointerType === "touch") return;
            cancelHideHover(); setHoverCard({ seed, client: relPx(ev.clientX, ev.clientY) });
          }}
          onPointerMove={(ev) => {
            if (ev.pointerType === "touch") return;
            cancelHideHover(); setHoverCard({ seed, client: relPx(ev.clientX, ev.clientY) });
          }}
          onPointerLeave={() => scheduleHideHover()}
          onClick={(ev) => {
            ev.stopPropagation();
            // On touch there is no hover, so a tap pins the link's card.
            setPinnedCard({ seed, client: relPx(ev.clientX, ev.clientY) });
            setHoverCard(null);
            cancelHideHover();
          }}
        />
        <path
          d={d}
          fill="none"
          stroke={stroke}
          strokeWidth={isSim ? 1.3 : e.status === "confirmed" ? 1.7 : 1.1}
          strokeDasharray={isSim ? "7 7" : e.status === "open" ? "2 5" : e.status === "modelled" ? "6 4" : flowing ? "9 7" : undefined}
          strokeLinecap="round"
          opacity={isSim ? 0.6 : bright ? 1 : e.status === "open" ? 0.6 : 0.85}
          className={flowing ? "cg-edge-flow" : undefined}
          vectorEffect="non-scaling-stroke"
          pointerEvents="none"
        />
        {bright && (
          <path
            d={d}
            fill="none"
            stroke={stroke}
            strokeWidth={5}
            opacity={0.16}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            pointerEvents="none"
          />
        )}
      </g>
    );
  };

  /** Card position inside the wrapper: next to its anchor, kept in bounds. */
  const cardPos = (p: PopState): { left: number; top: number; width: number } | null => {
    const wrap = wrapRef.current;
    const svg = svgRef.current;
    if (!wrap || !svg) return null;
    const wr = wrap.getBoundingClientRect();
    if (!wr.width || !wr.height) return null;
    const width = Math.round(Math.min(276, Math.max(200, wr.width - 16)));
    let x: number;
    let y: number;
    if (p.client) {
      x = p.client.x;
      y = p.client.y;
    } else if (p.at) {
      const ctm = svg.getScreenCTM();
      if (!ctm) return null;
      const sp = new DOMPoint(p.at.x, p.at.y).matrixTransform(ctm);
      x = sp.x - wr.left;
      y = sp.y - wr.top;
    } else {
      return null;
    }
    let left = x + 16;
    if (left + width > wr.width - 8) left = x - width - 16;
    left = Math.max(8, Math.min(left, wr.width - width - 8));
    const est = 176;
    let top = y - 14;
    if (top + est > wr.height - 8) top = y - est - 14;
    top = Math.max(8, Math.min(top, Math.max(8, wr.height - est - 8)));
    return { left, top, width };
  };

  const zoomPct = zoomPctCalc;
  const alive = nodes.length + (sim?.nodes.length ?? 0);

  const pop = pinnedCard
    ? { state: pinnedCard, pinned: true }
    : hoverCard
      ? { state: hoverCard, pinned: false }
      : null;
  const popPos = pop ? cardPos(pop.state) : null;

  return (
    <div ref={wrapRef} className={`cg-mapwrap${wrapClassName ? ` ${wrapClassName}` : ""}`}>
      <svg
        ref={svgRef}
        viewBox={`${vb.x.toFixed(2)} ${vb.y.toFixed(2)} ${vb.width.toFixed(2)} ${vb.height.toFixed(2)}`}
        className={grabbing ? "cg-grabbing" : undefined}
        role="application"
        aria-label="Interactive map centred on Australia, reaching the wider world: an incident and how its consequences spread, with places beyond Australia plotted at their real positions. Hover or click a place to preview it. Zoom with the mouse wheel, pinch or the plus and minus controls; drag to pan."
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onDoubleClick={(e) => zoomAt(toSvg(e.clientX, e.clientY), 0.55, true)}
        onClick={() => { setPinnedCard(null); setHoverCard(null); }}
        onKeyDown={onKeyDown}
        preserveAspectRatio="xMidYMid meet"
      >
        <defs>
          <linearGradient id="cg-land" x1="0.1" y1="0" x2="0.7" y2="1">
            <stop offset="0%" stopColor="var(--cg-land-0)" />
            <stop offset="55%" stopColor="var(--cg-land-1)" />
            <stop offset="100%" stopColor="var(--cg-land-2)" />
          </linearGradient>
        </defs>

        {/* the sea is the wrapper's own gradient, so the map blends edge to edge */}

        {/* faint graticule: the map reads as a real chart, one 10° grid */}
        <g stroke="var(--cg-grid)" strokeWidth={0.7} fill="none" opacity={0.5} pointerEvents="none">
          {GRATICULE.map((d) => <path key={d} d={d} vectorEffect="non-scaling-stroke" />)}
        </g>

        {/* the world beyond Australia: every country's real coastline through
            the same projection as the AU layer, so the two register exactly.
            Faint on purpose — the incident's continent stays the subject. */}
        <g data-testid="world-land" fill="var(--cg-land-1)" fillOpacity={0.22} stroke="var(--cg-coast)" strokeOpacity={0.22} strokeWidth={0.8} strokeLinejoin="round" pointerEvents="none">
          {WORLD_LAND.map((c) => <path key={c.name} d={c.path} vectorEffect="non-scaling-stroke" />)}
        </g>

        {/* coast glow + landmass (real geometry) */}
        <g fill="none" stroke="var(--cg-coast)" strokeWidth={9} opacity={0.14} filter="blur(11px)" pointerEvents="none">
          {AU_STATES.map((s) => <path key={`glow-${s.code}`} d={s.path} />)}
        </g>
        <g pointerEvents="none">
          {AU_STATES.map((s) => (
            <path key={s.code} d={s.path} fill="url(#cg-land)" stroke="var(--cg-coast)" strokeOpacity={0.55} strokeWidth={0.9} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          ))}
        </g>
        {AU_STATES.map((s) => (
          <text
            key={`lbl-${s.code}`}
            x={s.labelAt.x} y={s.labelAt.y}
            textAnchor="middle" fontSize={13} letterSpacing={7} fontWeight={650}
            fill="rgba(226,220,205,0.16)"
            style={{ pointerEvents: "none", fontFamily: "var(--font-sans), system-ui, sans-serif" }}
          >
            {s.code}
          </text>
        ))}

        {/* The world's named places — every city the engine can anchor to,
            drawn at its true projected position with its name. At the AU
            frame they sit off-canvas; zoom or pan beyond Australia and they
            are the geography a world-anchored run sits among — so a run
            anchored outside Australia shows the names immediately. Labels
            scale with the zoom to stay readable from AU out to the world. */}
        <g pointerEvents="none">
          {(() => {
            const named = vb.width > OCEAN_VIEWBOX.width * 1.15 ||
              (discoveryNodes?.some((n) => n.x < 0 || n.x > OCEAN_VIEWBOX.width || n.y < 0 || n.y > OCEAN_VIEWBOX.height) ?? false);
            const labelSize = Math.min(150, Math.max(9, vb.width / 60));
            const dotR = Math.min(4, Math.max(1.3, vb.width / 900));
            // The anchored city is named by the run's own chip right beside
            // its pin — its gazetteer label would stack on top of that, so
            // near the anchor the label yields.
            const anchor = discoveryNodes?.find((n) => n.depth === 0);
            const skip = Math.max(60, vb.width / 20);
            return WORLD_PLACES.map((p) => {
              const pt = project(p.lng, p.lat);
              const nearAnchor = anchor && Math.hypot(pt.x - anchor.x, pt.y - anchor.y) < skip;
              return (
              <g key={`wp-${p.name}`}>
                <circle cx={pt.x} cy={pt.y} r={dotR} fill="var(--cg-ink-soft)" fillOpacity={0.55} />
                {named && !nearAnchor && (
                  <text
                    x={pt.x + dotR + 2} y={pt.y + labelSize * 0.34}
                    fontSize={labelSize} fontWeight={550} textAnchor="start"
                    fill="rgba(226,220,205,0.4)"
                    stroke="rgba(5,9,17,0.85)" strokeWidth={labelSize * 0.28} paintOrder="stroke"
                    style={{ pointerEvents: "none", fontFamily: "var(--font-sans), system-ui, sans-serif" }}
                  >
                    {p.name}
                  </text>
                )}
              </g>
              );
            });
          })()}
        </g>

        {/* graph, then simulation overlay, then the discovery overlay */}
        {edges.map((e) => renderEdge(e, false))}
        {nodes.map((n) => renderNode(n, false))}
        {sim && (
          <g className="cg-simbadge">
            {sim.edges.map((e) => renderEdge(e, true))}
            {sim.nodes.map((n) => renderNode(n, true, n.probability))}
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
                />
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
                  pointerEvents="none"
                />
              );
            })}
            {discoveryNodes.map((n) => {
              const color = DISCOVERY_COLORS[n.status] ?? "var(--cg-ink-faint)";
              const selected = n.id === selectedDiscoveryId;
              const r = n.depth === 0 ? 7 : n.depth === 2 ? 4 : 5.5;
              const isSeed = n.depth === 0;
              // Declared-unknown circumstances: the seed anchor is layout-only.
              // It says so on the node itself and in the legend — never a
              // silent point sitting in the sea.
              const layoutOnlySeed = isSeed && discoveryUnknownSeed;
              const label = isSeed
                ? layoutOnlySeed
                  ? "Location not stated — layout only"
                  : n.label
                : n.question ?? n.label;
              const short = trim(label, 24);
              const tone: PopTone =
                n.status === "confirmed" ? "amber" : n.status === "exposed" ? "risk" : n.status === "unknown" ? "faint" : "teal";
              const seed: PopSeed = {
                key: `disc-${n.id}`,
                title: isSeed ? "Your starting point" : n.minerSlug ?? n.minerId ?? "Specialist",
                status: PLAIN_STATUS[n.status] ?? n.status,
                tone,
                meta: [
                  ...(n.depth > 0 ? [{ label: "Ask", value: n.depth === 2 ? "Follow-on question" : "First question" }] : []),
                  {
                    label: "Cost",
                    value: n.rail === "paid" ? `Paid${n.costUsd ? ` · $${n.costUsd.toFixed(2)}` : ""}` : n.rail === "free" ? "Free" : "Planned",
                  },
                ],
                body: n.question ?? n.label,
                fullBody: n.source ? `${n.question ?? n.label}\nSource: ${n.source}` : (n.question ?? n.label),
                cta: "Open the receipt",
                onCta: () => onSelectDiscoveryNode?.(n.id),
              };
              return (
                <g
                  key={`disc-${n.id}`}
                  className="cg-node-g"
                  style={{ cursor: onSelectDiscoveryNode ? "pointer" : "default" }}
                  onClick={(e) => {
                    if (onSelectDiscoveryNode) {
                      e.stopPropagation();
                      onSelectDiscoveryNode(n.id);
                      setPinnedCard({ seed, at: { x: n.x, y: n.y } });
                      setHoverCard(null);
                    }
                  }}
                  onPointerEnter={(e) => {
                    if (e.pointerType !== "touch") { cancelHideHover(); setHoverCard({ seed, at: { x: n.x, y: n.y } }); }
                  }}
                  onPointerLeave={() => scheduleHideHover()}
                >
                  <circle className="cg-node-hit" cx={n.x} cy={n.y} r={r + 10} fill="transparent" pointerEvents="all" />
                  {selected && <circle cx={n.x} cy={n.y} r={r + 5} fill="none" stroke="var(--cg-ink)" strokeWidth={1.4} vectorEffect="non-scaling-stroke" />}
                  {isSeed ? (
                    <>
                      <circle cx={n.x} cy={n.y} r={r} fill="none" stroke={color} strokeWidth={2} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
                      {/* A run anchored outside Australia says so where it
                          pins: the place is named, never left as a bare dot
                          in an otherwise empty ocean. */}
                      {discoveryAnchorPlace && (n.x < 0 || n.x > OCEAN_VIEWBOX.width || n.y < 0 || n.y > OCEAN_VIEWBOX.height) && (
                        <text
                          x={n.x} y={n.y - r - 6}
                          fontSize={Math.min(150, Math.max(11, vb.width / 70))}
                          fontWeight={700} textAnchor="middle"
                          fill="var(--cg-ink-soft)"
                          stroke="rgba(5,9,17,0.9)" strokeWidth={3.2} paintOrder="stroke"
                        >
                          {`${discoveryAnchorPlace} · outside Australia`}
                        </text>
                      )}
                    </>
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
                  {zoomPctCalc >= 180 || selected || isSeed ? (
                    <text
                      x={isSeed ? n.x - r - 5 : n.x + r + 5}
                      y={n.y + 3.5}
                      fontSize={9.5}
                      fontWeight={isSeed ? 700 : 550}
                      textAnchor={isSeed ? "end" : "start"}
                      fill={isSeed ? "var(--cg-ink)" : "var(--cg-ink-soft)"}
                      stroke="rgba(5,9,17,0.9)" strokeWidth={3.2} paintOrder="stroke"
                      style={{ pointerEvents: "none" }}
                    >
                      {short}
                    </text>
                  ) : null}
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

      </svg>
      <div className="cg-vig" aria-hidden />

      {/* caption pill */}
      {caption && <div className="cg-mapcap">{caption}</div>}

      {/* legend — one slim strip, the map explains its own marks */}
      <div className="cg-legend" aria-label="Map key" title="Lines show links between places, not travel routes.">
        <div className="cg-legend-title">Key</div>
        <div className="cg-legend-row"><span className="cg-swatch cg-swatch-amp" /> Confirmed</div>
        <div className="cg-legend-row"><span className="cg-swatch cg-swatch-teal" /> Estimated</div>
        <div className="cg-legend-row"><span className="cg-swatch cg-swatch-hollow" /> Unknown</div>
        <div className="cg-legend-row"><span className="cg-swatch cg-swatch-money" /> Money</div>
        {sim && <div className="cg-legend-row"><span className="cg-swatch cg-swatch-sim" /> Simulated</div>}
        {discoveryNodes && discoveryNodes.length > 0 && <div className="cg-legend-row"><span className="cg-swatch cg-swatch-discovered" /> Your questions</div>}
        {(rippleEdges?.length ?? 0) > 0 && <div className="cg-legend-row"><span className="cg-swatch cg-swatch-ripple" /> Assumption ripple</div>}
        {hasApprox && <div className="cg-legend-row"><span className="cg-swatch cg-swatch-approx" /> Approximate place</div>}
        {discoveryUnknownSeed && <div className="cg-legend-row">◇ Layout-only anchor — you didn't state a location, so no place is implied</div>}
        {!discoveryUnknownSeed && discoveryAnchorPlace && discoveryNodes?.some((n) => n.depth === 0 && (n.x < 0 || n.x > OCEAN_VIEWBOX.width || n.y < 0 || n.y > OCEAN_VIEWBOX.height)) && (
          <div className="cg-legend-row">◈ World anchor — {discoveryAnchorPlace}, plotted at its real position beyond Australia</div>
        )}
      </div>

      {/* zoom + fit + fullscreen controls */}
      <div className="cg-mapctl-wrap">
        <div className="cg-mapctl">
          <button type="button" className="cg-iconbtn" aria-label="Zoom in" title="Zoom in" onClick={() => zoomAt({ x: vb.x + vb.width / 2, y: vb.y + vb.height / 2 }, 0.65, true)}><Plus size={16} aria-hidden /></button>
          <button type="button" className="cg-iconbtn" aria-label="Zoom out" title="Zoom out" onClick={() => zoomAt({ x: vb.x + vb.width / 2, y: vb.y + vb.height / 2 }, 1.55, true)}><Minus size={16} aria-hidden /></button>
          <button type="button" className="cg-iconbtn" aria-label="Fit map" title="Show all of Australia" onClick={() => flyTo({ ...OCEAN_VIEWBOX })}><Scan size={15} aria-hidden /></button>
          <button type="button" className="cg-iconbtn" aria-label="Save map image" title="Save map as image" onClick={exportMapImage}><Download size={15} aria-hidden /></button>
          <button type="button" className="cg-iconbtn" aria-label={isFull ? "Leave full screen" : "Full screen map"} title={isFull ? "Leave full screen" : "Full screen map"} onClick={toggleFullscreen}>
            {isFull ? (
              <Minimize2 size={14} aria-hidden />
            ) : (
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden>
                <path d="M8 1h5v5M6 13H1V8M13 1 8.5 5.5M1 13l4.5-4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </button>
        </div>
        <span className="cg-chip cg-zoom">{zoomPct}%</span>
      </div>

      {/* A pinned card (clicked place / link) wins over the hover card: the
          user's choice stays open while the cursor moves elsewhere. */}
      {pop && popPos && (
        <div
          className={`cg-popcard${pop.pinned ? " cg-popcard-pinned" : ""}`}
          style={{ left: popPos.left, top: popPos.top, width: popPos.width }}
          role={pop.pinned ? "dialog" : undefined}
          aria-label={pop.state.seed.title}
          onPointerEnter={() => { if (!pop.pinned) cancelHideHover(); }}
          onPointerLeave={() => { if (!pop.pinned) scheduleHideHover(); }}
        >
          <div className="cg-popcard-head">
            <span className={`cg-popcard-dot cg-tone-${pop.state.seed.tone}`} aria-hidden />
            <span className="cg-popcard-title">{pop.state.seed.title}</span>
            {pop.pinned && (
              <button
                type="button"
                className="cg-popcard-x"
                aria-label="Close card"
                onClick={(e) => { e.stopPropagation(); setPinnedCard(null); }}
              >
                <X size={13} aria-hidden />
              </button>
            )}
          </div>
          <div className={`cg-popcard-status cg-tone-${pop.state.seed.tone}`}>{pop.state.seed.status}</div>
          {pop.state.seed.meta.length > 0 && (
            <div className="cg-popcard-meta">
              {pop.state.seed.meta.map((m) => (
                <span key={m.label} className="cg-popcard-fact">
                  <span className="cg-popcard-k">{m.label}</span>
                  {m.value}
                </span>
              ))}
            </div>
          )}
          {pop.state.seed.body && <p className="cg-popcard-body">{pop.state.seed.body}</p>}
          {pop.pinned && pop.state.seed.onCta && (
            <button
              type="button"
              className="cg-popcard-cta"
              onClick={(e) => { e.stopPropagation(); pop.state.seed.onCta?.(); setPinnedCard(null); setModalSeed(pop.state.seed); }}
            >
              {pop.state.seed.cta ?? "Open details"}
            </button>
          )}
          {!pop.pinned && (
            <div className="cg-popcard-hoverrow">
              <button
                type="button"
                className="cg-popcard-pin"
                onClick={(e) => { e.stopPropagation(); setPinnedCard(pop.state); setHoverCard(null); cancelHideHover(); }}
              >
                Pin
              </button>
              <span className="cg-popcard-hint">Hover to keep open</span>
            </div>
          )}
        </div>
      )}

      {/* Details modal over the map — keeps the place readable even when the
          side panel is scrolled or on a small screen. */}
      {modalSeed && (
        <div
          className="cg-modal-backdrop"
          onClick={() => setModalSeed(null)}
          onKeyDown={(e) => {
            if (e.key === "Escape") { setModalSeed(null); return; }
            if (e.key !== "Tab") return;
            const modal = modalRef.current;
            if (!modal) return;
            const focusables = [...modal.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((el) => !(el as HTMLButtonElement).disabled);
            if (!focusables.length) { e.preventDefault(); return; }
            const first = focusables[0] as HTMLElement;
            const last = focusables[focusables.length - 1] as HTMLElement;
            if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
          }}
        >
          <div
            ref={modalRef}
            className="cg-modal"
            role="dialog"
            aria-modal="true"
            aria-label={modalSeed.title}
            onClick={(e) => e.stopPropagation()}
            tabIndex={-1}
          >
            <button
              type="button"
              className="cg-popcard-x cg-modal-x"
              aria-label="Close details"
              onClick={() => setModalSeed(null)}
            >
              <X size={14} aria-hidden />
            </button>
            <div className="cg-modal-head">
              <span className={`cg-popcard-dot cg-tone-${modalSeed.tone}`} aria-hidden />
              <span className="cg-popcard-title">{modalSeed.title}</span>
            </div>
            <div className={`cg-popcard-status cg-tone-${modalSeed.tone}`}>{modalSeed.status}</div>
            {modalSeed.meta.length > 0 && (
              <div className="cg-popcard-meta">
                {modalSeed.meta.map((m) => (
                  <span key={m.label} className="cg-popcard-fact">
                    <span className="cg-popcard-k">{m.label}</span>
                    {m.value}
                  </span>
                ))}
              </div>
            )}
            {(modalSeed.fullBody || modalSeed.body) && (
              <p className="cg-popcard-body">{modalSeed.fullBody || modalSeed.body}</p>
            )}
            {modalSeed.source && (
              <a className="cg-source" href={modalSeed.sourceUrl || undefined} target="_blank" rel="noreferrer">
                Source: {modalSeed.source}
              </a>
            )}
            {modalSeed.onCta && (
              <button
                type="button"
                className="cg-popcard-cta"
                onClick={() => { modalSeed.onCta?.(); setModalSeed(null); }}
              >
                Open in side panel
              </button>
            )}
          </div>
        </div>
      )}

      <span className="sr-only">{alive} places shown on the map.</span>
    </div>
  );
});
