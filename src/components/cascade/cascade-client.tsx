"use client";

/**
 * Cascade client shell — plain-language wrapper around the shared Cascade
 * substrate (/api/cascade/* and the seed lib). Three timeline modes
 * (Now / What if / Replay), an always-visible "Ask Cascade" entry box, a map
 * with a legend, and a dossier panel whose tabs answer the questions a
 * non-technical visitor actually asks:
 *   What's happening · Who's affected · Ask Cascade · My Footprint
 * Technical detail (live receipts, watch ledger, calibration, JSON) sits in
 * collapsible sections so the first read stays simple. Confirmed / reported /
 * modelled / unknown / simulated stay visually distinct everywhere.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Download, LocateFixed, MapPin, Pause, Play, Share2 } from "lucide-react";

import { CascadeMap } from "@/components/cascade/cascade-map";
import {
  calibrationSet,
  DETONATE_DISCLAIMER,
  exportBrief,
  FOOTPRINT_PRESETS,
  HORIZONS,
  replayAt,
  replaySteps,
  footprintExposure,
  orderLabel,
  project,
  type Detonation,
  type FootprintProfile,
  type FootprintResult,
  type HorizonHours,
  type Scenario,
} from "@/lib/cascade/cascade-ui";
import type { EngineRun } from "@/lib/cascade/engine";
import {
  assumptionActive,
  discoveryViewFromRun,
  engineRunJson,
  narrativeFromRun,
  scenariosFromRun,
  seedFromIncident,
  type DiscoveryScenario,
} from "@/lib/cascade/discovery-view";
import { circumstanceAnchor } from "@/lib/cascade/circumstances";
import type { Incident } from "@/lib/cascade/incidents";
import { hasWords } from "@/lib/input-guard";

export interface CascadeSeed {
  incidents: Incident[];
  simTargets: { origin: string; originLabel: string }[];
  generatedAt: string;
}

type Mode = "live" | "detonate" | "replay";
type Tab = "happening" | "affected" | "ask" | "footprint";

interface LiveReceipt {
  nodeId: string;
  domain: string;
  intent: string;
  provider: string;
  endpoint: string;
  verified: boolean;
  summary: string;
  retrievedAt: string;
  reason: string;
}

const ALL_SECTORS = ["retail", "health", "telecommunications", "logistics", "finance", "government", "agriculture", "technology"];
const ALL_DEPS = ["supermarket supply chain", "loyalty marketing platforms", "container ports", "freight & logistics", "identity documents", "health insurance", "online retail", "marketplace sellers", "ecommerce third-party vendors"];
const ALL_REGIONS = ["national", "NSW", "VIC", "QLD", "WA", "SA", "TAS", "ACT", "NT"];

const TABS: { id: Tab; label: string }[] = [
  { id: "happening", label: "Happening" },
  { id: "affected", label: "Affected" },
  { id: "ask", label: "Ask Cascade" },
  { id: "footprint", label: "My Footprint" },
];

const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: "live", label: "Now", hint: "What is known right now" },
  { id: "detonate", label: "What if…", hint: "See what could happen next under different assumptions" },
  { id: "replay", label: "Replay", hint: "Rewind to what was known on an earlier date" },
];



/** Engine statuses in the user's language — jargon stays in the receipt. */
function plainStatusLabel(status: string): string {
  if (status === "confirmed") return "Confirmed by a source";
  if (status === "estimate") return "Estimate — labelled";
  if (status === "exposed") return "Possible exposure";
  if (status === "unknown") return "No answer yet";
  return status;
}

function statusLabel(status: string): string {
  if (status === "confirmed") return "Confirmed";
  if (status === "reported") return "Reported";
  if (status === "modelled") return "Estimated";
  if (status === "estimate") return "Estimated";
  if (status === "exposed") return "Possible exposure";
  if (status === "active") return "Happening now";
  if (status === "resolving") return "Still unfolding";
  if (status === "contained") return "Contained";
  if (status === "open" || status === "unknown") return "Unknown";
  return status;
}

function statusTone(status: string): "amber" | "teal" | "risk" | "violet" | undefined {
  if (status === "confirmed") return "amber";
  if (status === "modelled" || status === "estimate") return "teal";
  if (status === "active") return "risk";
  if (status === "open" || status === "exposed") return "violet";
  return undefined;
}

const KIND_LABEL: Record<string, string> = {
  org: "Organisation",
  infrastructure: "Infrastructure",
  money: "Money",
  regulator: "Regulator",
  region: "Region or public",
  industry: "Industry",
};

const PRESET_LABEL: Record<string, string> = {
  "Retail enterprise (supermarket supply chain)": "Supermarket or retail",
  "Government department": "Government",
  "Logistics operator": "Transport and logistics",
  "Health insurer": "Health insurer",
};

function Chip({ children, tone }: { children: React.ReactNode; tone?: "amber" | "teal" | "risk" | "violet" }) {
  return <span className={`cg-chip${tone ? ` cg-chip-${tone}` : ""}`}>{children}</span>;
}

function statusChip(status: string) {
  return <Chip tone={statusTone(status)}>{statusLabel(status)}</Chip>;
}

/** Clickable example situations. They are example INPUTS: each click only
 *  fills the text box. The user presses Investigate to run the engine. */
const CIRCUMSTANCE_EXAMPLES = [
  { short: "Strawberry stand in WA", full: "I sell strawberries at a roadside stand in Western Australia." },
  { short: "Apples and FedEx", full: "I sell apples and use FedEx for deliveries." },
  { short: "Truck driver", full: "I'm a truck driver operating between Sydney and Melbourne." },
  { short: "Online store on GoDaddy", full: "My online store is hosted on GoDaddy." },
];

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A failure shown to the user: the server's plain reason when it gave one. */
interface CascadeError {
  message: string;
  retry: boolean;
}

const NETWORK_ERROR = "Could not reach the server. Check your connection and try again.";

/** Keep a 4xx server reason (`error` in the JSON body) and never offer a retry for it. */
function cascadeFailure(status: number, body: unknown, retryFallback: string): CascadeError {
  const reason =
    body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
      ? (body as { error: string }).error.trim()
      : "";
  if (status === 408 || status === 429 || status >= 500) {
    const fallback = status === 429 ? "Too many requests right now. Wait a moment and try again." : retryFallback;
    return { message: reason || fallback, retry: true };
  }
  return { message: reason || "The request was refused. Check the text and try again.", retry: false };
}

export function CascadeClient({ seed }: { seed: CascadeSeed }) {
  const [mode, setMode] = useState<Mode>("live");
  const [tab, setTab] = useState<Tab>("happening");
  const [incidentId, setIncidentId] = useState<string>(seed.incidents[0]?.id ?? "woolworths-2026");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [dossierHoverId, setDossierHoverId] = useState<string | null>(null);
  const [showAllQuestions, setShowAllQuestions] = useState(false);
  const [dossierQuery, setDossierQuery] = useState("");
  const [compareId, setCompareId] = useState<string | null>(null);
  const [watched, setWatched] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set();
    try {
      const raw = window.localStorage.getItem("cascade-watched");
      return raw ? new Set(JSON.parse(raw) as string[]) : new Set();
    } catch {
      return new Set();
    }
  });
  const toggleWatch = useCallback((id: string) => {
    setWatched((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      try { window.localStorage.setItem("cascade-watched", JSON.stringify([...next])); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const [sim, setSim] = useState<Detonation | null>(null);
  /** Engine-backed what-if: a REAL investigation of a hypothetical disruption
   *  (receipts only — no probabilities). Rendered above the map and on it. */
  const [whatIf, setWhatIf] = useState<{ target: string; scenario: Scenario; run: EngineRun; assumptions: string[] } | null>(null);
  const [simTarget, setSimTarget] = useState<string>("aws-sydney");
  const [horizon, setHorizon] = useState<HorizonHours>(24);
  const [scenario, setScenario] = useState<Scenario>("baseline");
  const [simBusy, setSimBusy] = useState(false);
  const [simError, setSimError] = useState<CascadeError | null>(null);

  const [stepIndex, setStepIndex] = useState<number>(Number.MAX_SAFE_INTEGER);
  const [playing, setPlaying] = useState(false);
  const [focusNonce, setFocusNonce] = useState(0);

  const [profile, setProfile] = useState<FootprintProfile>(FOOTPRINT_PRESETS[0]);
  const [fp, setFp] = useState<FootprintResult | null>(null);
  const [fpBusy, setFpBusy] = useState(false);

  const [live, setLive] = useState<Record<string, LiveReceipt[]>>({});
  const [liveLoading, setLiveLoading] = useState(false);
  const [changedSince, setChangedSince] = useState<{ count: number; latest: string } | null>(null);

  interface DiscoveryFindingView {
    id: string;
    kind: string;
    headline: string;
    url: string;
    source: string;
    publishedAt: string | null;
    firstSeenAt: string;
    question: string;
  }
  interface DiscoveryPassView {
    ranAt: string;
    persistence: string;
    note: string;
    asks: { id: string; intent: string; outcome: string; detail: string }[];
    newFindings: DiscoveryFindingView[];
    knownFindings: DiscoveryFindingView[];
  }
  const [disc, setDisc] = useState<DiscoveryPassView | null>(null);
  const [discBusy, setDiscBusy] = useState(false);
  const [discError, setDiscError] = useState<string | null>(null);

  /* The dynamic discovery engine: any seed sentence → questions generated
   * from its own entities → real miner asks → receipted edge list. */
  const [engineRun, setEngineRun] = useState<EngineRun | null>(null);
  const [engineBusy, setEngineBusy] = useState(false);
  const [engineError, setEngineError] = useState<CascadeError | null>(null);
  const [seedText, setSeedText] = useState("");
  const [engineMaxQ, setEngineMaxQ] = useState(6);
  /* Two directions of investigation: start from the user's OWN circumstances,
   * or start from an incident. Same engine, same receipt discipline. */
  const [engineMode, setEngineMode] = useState<"incident" | "circumstances">("circumstances");
  const [engineSelected, setEngineSelected] = useState<string | null>(null);
  const [showEngineOverlay, setShowEngineOverlay] = useState(true);
  const [jsonCopied, setJsonCopied] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareStatus, setShareStatus] = useState<"idle" | "copied" | "error">("idle");
  /* Scenario layer on dynamic runs (founder brief): best/baseline/worst as
   * switchable assumption sets on the receipted substrate; the map redraws
   * as they change. Named discScenario — the curated sim owns `scenario`. */
  const [discScenario, setDiscScenario] = useState<DiscoveryScenario>("baseline");
  const [bridgeOverrides, setBridgeOverrides] = useState<Record<string, boolean>>({});
  /* Undo/redo for scenario + bridge-toggle changes. */
  const [scenarioHistory, setScenarioHistory] = useState<Array<{ s: DiscoveryScenario; b: Record<string, boolean> }>>([{ s: "baseline", b: {} }]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const pushScenarioHistory = useCallback((s: DiscoveryScenario, b: Record<string, boolean>) => {
    setScenarioHistory((prev) => {
      const next = prev.slice(0, historyIndex + 1);
      next.push({ s, b });
      return next;
    });
    setHistoryIndex((i) => i + 1);
  }, [historyIndex]);
  const undoScenario = useCallback(() => {
    if (historyIndex <= 0) return;
    const snap = scenarioHistory[historyIndex - 1];
    setDiscScenario(snap.s);
    setBridgeOverrides(snap.b);
    setHistoryIndex((i) => i - 1);
  }, [historyIndex, scenarioHistory]);
  const redoScenario = useCallback(() => {
    if (historyIndex >= scenarioHistory.length - 1) return;
    const snap = scenarioHistory[historyIndex + 1];
    setDiscScenario(snap.s);
    setBridgeOverrides(snap.b);
    setHistoryIndex((i) => i + 1);
  }, [historyIndex, scenarioHistory]);
  /* Follow-up answers: the user types an ANSWER per question — appended to
   * their description as a labelled line, not the question text itself. */
  const [followUpAnswer, setFollowUpAnswer] = useState<Record<number, string>>({});
  const [restored, setRestored] = useState(false);
  const [initialMapVb, setInitialMapVb] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const skipNextSeedResetRef = useRef(false);
  const engineInFlightRef = useRef(false);
  const simInFlightRef = useRef(false);
  const discInFlightRef = useRef(false);
  const fpInFlightRef = useRef(false);

  /* Browser Back or Forward remounts this page. Keep the view in
     sessionStorage so typed text and the last receipted run come back. */
  useEffect(() => {
    if (typeof window === "undefined") return;
    let hadSnapshot = false;
    try {
      const params = new URLSearchParams(window.location.search);
      const explicit = ["share", "run", "incident", "mode", "tab", "seed"].some((key) => params.has(key));
      const raw = explicit ? null : window.sessionStorage.getItem("nightshift.cascade.view.v1");
      if (raw) {
        const snap = JSON.parse(raw) as Record<string, unknown>;
        if (snap && typeof snap === "object") {
          if (typeof snap.incidentId === "string" && seed.incidents.some((i) => i.id === snap.incidentId)) {
            setIncidentId(snap.incidentId);
          }
          if (snap.mode === "live" || snap.mode === "detonate" || snap.mode === "replay") setMode(snap.mode);
          if (snap.tab === "happening" || snap.tab === "affected" || snap.tab === "ask" || snap.tab === "footprint") {
            setTab(snap.tab);
          }
          if (snap.selectedNodeId === null || typeof snap.selectedNodeId === "string") {
            setSelectedNodeId(snap.selectedNodeId);
          }
          if (typeof snap.simTarget === "string") setSimTarget(snap.simTarget);
          if (snap.horizon === 24 || snap.horizon === 168 || snap.horizon === 720) setHorizon(snap.horizon);
          if (snap.scenario === "best" || snap.scenario === "baseline" || snap.scenario === "worst") {
            setScenario(snap.scenario);
          }
          if (snap.engineMode === "incident" || snap.engineMode === "circumstances") setEngineMode(snap.engineMode);
          if (typeof snap.engineMaxQ === "number") setEngineMaxQ(Math.min(6, Math.max(1, Math.round(snap.engineMaxQ))));
          if (typeof snap.seedText === "string") setSeedText(snap.seedText);
          if (snap.discScenario === "best" || snap.discScenario === "baseline" || snap.discScenario === "worst") {
            setDiscScenario(snap.discScenario);
          }
          if (snap.bridgeOverrides && typeof snap.bridgeOverrides === "object" && !Array.isArray(snap.bridgeOverrides)) {
            setBridgeOverrides(snap.bridgeOverrides as Record<string, boolean>);
          }
          if (snap.followUpAnswer && typeof snap.followUpAnswer === "object" && !Array.isArray(snap.followUpAnswer)) {
            setFollowUpAnswer(snap.followUpAnswer as Record<number, string>);
          }
          if (snap.profile && typeof snap.profile === "object" && typeof (snap.profile as { name?: unknown }).name === "string") {
            setProfile(snap.profile as FootprintProfile);
          }
          if (snap.engineRun && typeof snap.engineRun === "object" && Array.isArray((snap.engineRun as { nodes?: unknown }).nodes)) {
            setEngineRun(snap.engineRun as EngineRun);
          }
          if (snap.engineSelected === null || typeof snap.engineSelected === "string") {
            setEngineSelected(snap.engineSelected);
          }
          if (
            snap.whatIf &&
            typeof snap.whatIf === "object" &&
            Array.isArray((snap.whatIf as { run?: { nodes?: unknown } }).run?.nodes)
          ) {
            setWhatIf(snap.whatIf as { target: string; scenario: Scenario; run: EngineRun; assumptions: string[] });
          }
          if (snap.disc && typeof snap.disc === "object") setDisc(snap.disc as DiscoveryPassView);
          if (snap.fp && typeof snap.fp === "object") setFp(snap.fp as FootprintResult);
          hadSnapshot = true;
        }
      }
    } catch {
      /* a damaged snapshot is ignored; the page starts clean */
    }
    if (hadSnapshot) skipNextSeedResetRef.current = true;
    setRestored(true);
  }, [seed.incidents]);

  useEffect(() => {
    if (!restored) return;
    try {
      window.sessionStorage.setItem(
        "nightshift.cascade.view.v1",
        JSON.stringify({
          mode,
          tab,
          incidentId,
          selectedNodeId,
          simTarget,
          horizon,
          scenario,
          engineMode,
          engineMaxQ,
          seedText,
          engineRun,
          engineSelected,
          discScenario,
          bridgeOverrides,
          followUpAnswer,
          profile,
          whatIf,
          disc,
          fp,
        }),
      );
    } catch {
      /* storage unavailable: the page still works; back restores nothing */
    }
  }, [
    restored,
    mode,
    tab,
    incidentId,
    selectedNodeId,
    simTarget,
    horizon,
    scenario,
    engineMode,
    engineMaxQ,
    seedText,
    engineRun,
    engineSelected,
    discScenario,
    bridgeOverrides,
    followUpAnswer,
    profile,
    whatIf,
    disc,
    fp,
  ]);

  const incident = useMemo(() => seed.incidents.find((i) => i.id === incidentId) ?? seed.incidents[0], [seed.incidents, incidentId]);
  const steps = useMemo(() => (incident ? replaySteps(incident) : []), [incident]);
  const lastStep = Math.max(0, steps.length - 1);
  const shownStep = Math.min(stepIndex, lastStep);
  const replayStepIso = steps.length ? steps[shownStep].iso : null;

  /* Replay play button: step through what was known, one update at a time. */
  useEffect(() => {
    if (!playing || mode !== "replay") return;
    if (shownStep >= lastStep) {
      setPlaying(false);
      return;
    }
    const t = window.setTimeout(() => setStepIndex(shownStep + 1), 1200);
    return () => window.clearTimeout(t);
  }, [playing, mode, shownStep, lastStep]);

  const runDiscovery = useCallback(async () => {
    if (discInFlightRef.current || !incident) return;
    discInFlightRef.current = true;
    setDiscBusy(true);
    setDiscError(null);
    try {
      const res = await fetch(`/api/cascade/discover?incidentId=${incident.id}`);
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        /* non-JSON error body */
      }
      if (!res.ok) {
        setDiscError(cascadeFailure(res.status, body, "Could not check for new developments right now. Try again.").message);
        return;
      }
      setDisc(body as DiscoveryPassView);
    } catch {
      setDiscError(NETWORK_ERROR);
    } finally {
      discInFlightRef.current = false;
      setDiscBusy(false);
    }
  }, [incident]);

  /* The seed box follows the chosen direction: incident mode prefills from
   * the incident's verified substrate; circumstances mode starts empty so
   * the user describes THEMSELVES in their own words. */
  useEffect(() => {
    if (!restored) return;
    if (skipNextSeedResetRef.current) {
      skipNextSeedResetRef.current = false;
      return;
    }
    setSeedText(engineMode === "incident" && incident ? seedFromIncident(incident) : "");
  }, [engineMode, incident, restored]);

  /** Run the discovery engine. `override` lets an example fill the box and
   *  run in one click. */
  const runEngine = useCallback(async (override?: string) => {
    if (engineInFlightRef.current) return;
    const text = (override ?? seedText).trim();
    if (text.length < 10) {
      setEngineError({ message: "Write a little more — at least 10 characters. Use your own words.", retry: false });
      return;
    }
    if (text.length > 500) {
      setEngineError({ message: `Keep it to 500 characters or fewer (currently ${text.length}).`, retry: false });
      return;
    }
    if (!hasWords(text)) {
      setEngineError({
        message: "Write your situation in real words (at least 2 letters). Check the text and try again.",
        retry: false,
      });
      return;
    }
    engineInFlightRef.current = true;
    setEngineBusy(true);
    setEngineError(null);
    setEngineSelected(null);
    setBridgeOverrides({});
    setFollowUpAnswer({});
    setDiscScenario("baseline");
    setTab("ask");
    try {
      const res = await fetch("/api/cascade/engine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seedFinding: text, incidentId: incident?.id ?? null, maxQuestions: engineMaxQ, mode: engineMode }),
      });
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        /* non-JSON error body */
      }
      if (!res.ok) {
        setEngineError(cascadeFailure(res.status, body, "The investigation service could not complete the request. Try again."));
        return;
      }
      setEngineRun(body as EngineRun);
    } catch {
      setEngineError({ message: NETWORK_ERROR, retry: true });
    } finally {
      engineInFlightRef.current = false;
      setEngineBusy(false);
    }
  }, [seedText, incident, engineMaxQ, engineMode]);

  /** The run anchored where the user's own words put them (city before state
   *  centroid), the incident origin otherwise — never the wrong place. */
  const discoveryAnchor = useMemo(() => {
    if (!engineRun) return null;
    if (engineRun.mode === "circumstances") {
      const a = circumstanceAnchor(engineRun.circumstances ?? null);
      return { point: project(a.lng, a.lat), declaredUnknown: a.declaredUnknown, place: a.place };
    }
    const origin = incident?.nodes.find((n) => n.order === 0) ?? incident?.nodes[0];
    return origin ? { point: project(origin.lng, origin.lat), declaredUnknown: false, place: null } : null;
  }, [engineRun, incident]);

  const discoveryView = useMemo(() => {
    if (!engineRun || !discoveryAnchor) return null;
    return discoveryViewFromRun(engineRun, discoveryAnchor.point);
  }, [engineRun, discoveryAnchor]);

  /* The seven-step brief — the investigation told as a story, any entry point. */
  const narrative = useMemo(
    () => (engineRun ? narrativeFromRun(engineRun, engineRun.bridges ?? [], engineRun.mode === "circumstances" ? engineRun.circumstances ?? null : null) : null),
    [engineRun],
  );

  const scenarioView = useMemo(() => (engineRun ? scenariosFromRun(engineRun, discScenario) : null), [engineRun, discScenario]);

  /** Ripple edges for the assumptions currently ON: dashed threads from the
   *  receipt that carries each bridge to the circumstance anchor. */
  const rippleEdges = useMemo(() => {
    if (!engineRun || !scenarioView || !discoveryView || !discoveryAnchor) return [];
    const pos = new Map(discoveryView.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
    const anchor = discoveryAnchor.point;
    const out: Array<{ x1: number; y1: number; x2: number; y2: number; label: string }> = [];
    for (const a of scenarioView.assumptions) {
      if (!assumptionActive(scenarioView, a.id, bridgeOverrides)) continue;
      const bridge = (engineRun.bridges ?? []).find((bb) => `${bb.from.toLowerCase()}→${bb.to.toLowerCase()}` === a.id);
      if (!bridge) continue; // scenario-level assumptions carry no edge
      const p = pos.get(bridge.viaNodeId);
      if (!p) continue;
      out.push({ x1: p.x, y1: p.y, x2: anchor.x, y2: anchor.y, label: `possible ripple (assumption on): ${bridge.from} → ${bridge.to}` });
    }
    return out;
  }, [engineRun, scenarioView, discoveryView, discoveryAnchor, bridgeOverrides]);

  const anchorNote = useMemo(() => {
    if (!engineRun || engineRun.mode !== "circumstances" || !discoveryAnchor) return null;
    if (discoveryAnchor.declaredUnknown) return "location not stated — pinned here, not geolocated";
    return discoveryAnchor.place ? `anchored at ${discoveryAnchor.place} — from your words` : null;
  }, [engineRun, discoveryAnchor]);

  const engineNode = engineRun && engineSelected ? engineRun.nodes.find((n) => n.id === engineSelected) : null;

  const copyEngineJson = useCallback(() => {
    if (!engineRun) return;
    navigator.clipboard?.writeText(engineRunJson(engineRun)).then(
      () => { setJsonCopied(true); window.setTimeout(() => setJsonCopied(false), 1600); },
      () => setJsonCopied(false),
    );
  }, [engineRun]);

  const downloadEngineJson = useCallback(() => {
    if (!engineRun) return;
    const blob = new Blob([engineRunJson(engineRun)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cascade-discovery-${(engineRun.incidentId ?? "run").replace(/[^a-z0-9-]/gi, "")}-${engineRun.startedAt.slice(0, 19).replace(/[:T]/g, "")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [engineRun]);

  /** Build a link that reopens this exact view (and run, when there is one). */
  const shareView = useCallback(async () => {
    if (typeof window === "undefined") return;
    setShareBusy(true);
    setShareStatus("idle");
    try {
      const params = new URLSearchParams();
      params.set("incident", incidentId);
      params.set("mode", mode);
      params.set("tab", tab);
      if (selectedNodeId) params.set("node", selectedNodeId);
      if (mode === "detonate") {
        params.set("target", simTarget);
        params.set("horizon", String(horizon));
        params.set("scenario", scenario);
      }
      if (seedText.trim()) params.set("seed", seedText.trim());
      params.set("engineMode", engineMode);
      params.set("maxQ", String(engineMaxQ));
      if (discScenario !== "baseline") params.set("discScenario", discScenario);
      try {
        params.set("profile", JSON.stringify(profile));
      } catch {
        /* profile is not serialisable — skip it */
      }
      try {
        const vb = mapRef.current?.getVb();
        if (vb) {
          params.set("mx", vb.x.toFixed(1));
          params.set("my", vb.y.toFixed(1));
          params.set("mw", vb.width.toFixed(1));
        }
      } catch {
        /* map unavailable */
      }

      if (engineRun) {
        const res = await fetch("/api/cascade/share", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            snapshot: {
              version: 1,
              view: {
                incidentId,
                mode,
                tab,
                selectedNodeId,
                simTarget,
                horizon,
                scenario,
                engineMode,
                engineMaxQ,
                seedText,
                discScenario,
                profile,
              },
              run: engineRun,
            },
          }),
        });
        if (res.ok) {
          const body = (await res.json()) as { id?: string };
          if (body?.id) params.set("share", String(body.id));
        }
      }

      const url = `${window.location.origin}${window.location.pathname}?${params.toString()}`;
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        window.prompt("Copy this link", url);
      }
      setShareStatus("copied");
      window.setTimeout(() => setShareStatus("idle"), 2000);
    } catch {
      setShareStatus("error");
      window.setTimeout(() => setShareStatus("idle"), 2000);
    } finally {
      setShareBusy(false);
    }
  }, [
    incidentId,
    mode,
    tab,
    selectedNodeId,
    simTarget,
    horizon,
    scenario,
    seedText,
    engineMode,
    engineMaxQ,
    discScenario,
    profile,
    engineRun,
  ]);

  /* Reopen a shared view or run from the URL on first load. */
  useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const shareId = params.get("share") || params.get("run");

    const applyView = (v: unknown) => {
      if (!v || typeof v !== "object") return;
      const view = v as Record<string, unknown>;
      if (typeof view.incidentId === "string" && seed.incidents.some((i) => i.id === view.incidentId)) {
        setIncidentId(view.incidentId);
      }
      if (view.mode === "live" || view.mode === "detonate" || view.mode === "replay") {
        setMode(view.mode as Mode);
      }
      if (TABS.some((t) => t.id === view.tab)) {
        setTab(view.tab as Tab);
      }
      if (typeof view.selectedNodeId === "string" || view.selectedNodeId === null) {
        setSelectedNodeId(view.selectedNodeId as string | null);
      }
      if (typeof view.simTarget === "string") setSimTarget(view.simTarget);
      if (view.horizon === 24 || view.horizon === 168 || view.horizon === 720) {
        setHorizon(view.horizon as HorizonHours);
      }
      if (view.scenario === "best" || view.scenario === "baseline" || view.scenario === "worst") {
        setScenario(view.scenario as Scenario);
      }
      if (view.engineMode === "incident" || view.engineMode === "circumstances") {
        setEngineMode(view.engineMode as "incident" | "circumstances");
      }
      if (typeof view.engineMaxQ === "number") {
        setEngineMaxQ(Math.min(6, Math.max(1, Math.round(view.engineMaxQ))));
      }
      if (typeof view.seedText === "string") setSeedText(view.seedText);
      if (view.discScenario === "best" || view.discScenario === "baseline" || view.discScenario === "worst") {
        setDiscScenario(view.discScenario as DiscoveryScenario);
      }
      if (view.profile && typeof view.profile === "object") {
        setProfile(view.profile as FootprintProfile);
      }
    };

    if (shareId) {
      fetch(`/api/cascade/share?id=${encodeURIComponent(shareId)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((body) => {
          if (cancelled || !body) return;
          const snap = (body.snapshot ?? body) as { view?: unknown; run?: unknown };
          applyView(snap?.view ?? snap);
          if (snap?.run) {
            setEngineRun(snap.run as EngineRun);
            setTab("ask");
          }
        })
        .catch(() => {});
    } else {
      const inc = params.get("incident");
      if (inc && seed.incidents.some((i) => i.id === inc)) setIncidentId(inc);
      const m = params.get("mode");
      if (m === "live" || m === "detonate" || m === "replay") setMode(m as Mode);
      const t = params.get("tab");
      if (TABS.some((x) => x.id === t)) setTab(t as Tab);
      const node = params.get("node");
      if (node) setSelectedNodeId(node);
      const target = params.get("target");
      if (target) setSimTarget(target);
      const h = params.get("horizon");
      if (h === "24" || h === "168" || h === "720") setHorizon(Number(h) as HorizonHours);
      const sc = params.get("scenario");
      if (sc === "best" || sc === "baseline" || sc === "worst") setScenario(sc as Scenario);
      const em = params.get("engineMode");
      if (em === "incident" || em === "circumstances") setEngineMode(em as "incident" | "circumstances");
      const mq = params.get("maxQ");
      if (mq) {
        const n = Number(mq);
        if (Number.isFinite(n)) setEngineMaxQ(Math.min(6, Math.max(1, Math.round(n))));
      }
      const sd = params.get("seed");
      if (sd) setSeedText(sd);
      const ds = params.get("discScenario");
      if (ds === "best" || ds === "baseline" || ds === "worst") setDiscScenario(ds as DiscoveryScenario);
      const prof = params.get("profile");
      if (prof) {
        try {
          setProfile(JSON.parse(prof) as FootprintProfile);
        } catch {
          /* ignore malformed profile */
        }
      }
      const mx = params.get("mx");
      const my = params.get("my");
      const mw = params.get("mw");
      if (mx && my && mw) {
        const x = Number(mx); const y = Number(my); const w = Number(mw);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w)) {
          setInitialMapVb({ x, y, width: w, height: w * 0.95 });
        }
      }
    }

    return () => {
      cancelled = true;
    };
  }, []);

  const graph = useMemo(() => {
    if (!incident) return { nodes: [], edges: [] };
    if (mode === "replay" && replayStepIso) {
      const view = replayAt(incident, replayStepIso);
      return { nodes: view.nodes, edges: view.edges };
    }
    return { nodes: incident.nodes, edges: incident.edges };
  }, [incident, mode, replayStepIso]);

  /* What changed between this replay step and the previous one. */
  const replayDiff = useMemo(() => {
    if (mode !== "replay" || !incident || shownStep === 0 || !steps[shownStep - 1]) return null;
    const prev = replayAt(incident, steps[shownStep - 1].iso);
    const prevNodeIds = new Set(prev.nodes.map((n) => n.id));
    const curNodeIds = new Set(graph.nodes.map((n) => n.id));
    const addedNodes = graph.nodes.filter((n) => !prevNodeIds.has(n.id)).map((n) => n.label);
    const removedNodes = prev.nodes.filter((n) => !curNodeIds.has(n.id)).map((n) => n.label);
    const prevEdgeIds = new Set(prev.edges.map((e) => `${e.from}->${e.to}`));
    const curEdgeIds = new Set(graph.edges.map((e) => `${e.from}->${e.to}`));
    const edgesAdded = graph.edges.filter((e) => !prevEdgeIds.has(`${e.from}->${e.to}`)).length;
    const edgesRemoved = prev.edges.filter((e) => !curEdgeIds.has(`${e.from}->${e.to}`)).length;
    if (!addedNodes.length && !removedNodes.length && !edgesAdded && !edgesRemoved) return null;
    return { addedNodes, removedNodes, edgesAdded, edgesRemoved };
  }, [mode, incident, shownStep, steps, graph]);

  /** Map-coordinate bbox for the fly-to focus, aware of the active mode:
   *  Now uses the incident (plus discovery overlay), What if uses the
   *  simulated nodes, Replay uses the replayed nodes. */
  const focusBBox = useMemo(() => {
    if (!incident) return null;
    let sourceNodes: { lng: number; lat: number }[] = incident.nodes;
    if (mode === "detonate" && sim && sim.nodes.length) {
      sourceNodes = sim.nodes;
    } else if (mode === "replay" && graph.nodes.length) {
      sourceNodes = graph.nodes;
    }
    const pts: { x: number; y: number }[] = sourceNodes.map((n) => project(n.lng, n.lat));
    if (mode !== "detonate" && mode !== "replay" && showEngineOverlay && discoveryView) {
      for (const n of discoveryView.nodes) pts.push({ x: n.x, y: n.y });
    }
    if (!pts.length) return null;
    return {
      minX: Math.min(...pts.map((p) => p.x)),
      maxX: Math.max(...pts.map((p) => p.x)),
      minY: Math.min(...pts.map((p) => p.y)),
      maxY: Math.max(...pts.map((p) => p.y)),
    };
  }, [incident, mode, sim, graph, showEngineOverlay, discoveryView]);

  /* When a run lands its discovery overlay on the map, fly once so the
     result is in view instead of stranded off-screen (mobile especially). */
  const lastFlownDiscoveryRef = useRef<string | null>(null);
  useEffect(() => {
    if (!showEngineOverlay || !discoveryView) {
      lastFlownDiscoveryRef.current = null;
      return;
    }
    const key = discoveryView.nodes.map((n) => n.id).join(",");
    if (lastFlownDiscoveryRef.current === key) return;
    lastFlownDiscoveryRef.current = key;
    setFocusNonce((n) => n + 1);
  }, [showEngineOverlay, discoveryView]);

  /* Fly once when a What-if simulation lands, and once when Replay starts,
     so the map shows the affected view instead of the idle incident. */
  const lastFlownSimRef = useRef<string | null>(null);
  useEffect(() => {
    if (mode !== "detonate" || !sim) { lastFlownSimRef.current = null; return; }
    const key = `${sim.originId}-${sim.horizonHours}-${sim.scenario}`;
    if (lastFlownSimRef.current === key) return;
    lastFlownSimRef.current = key;
    setFocusNonce((n) => n + 1);
  }, [mode, sim]);

  const replayFlownRef = useRef(false);
  useEffect(() => {
    if (mode !== "replay") { replayFlownRef.current = false; return; }
    if (replayFlownRef.current || !replayStepIso) return;
    replayFlownRef.current = true;
    setFocusNonce((n) => n + 1);
  }, [mode, replayStepIso]);

  /* Live miner receipts for the selected incident. */
  useEffect(() => {
    if (mode !== "live" || !incident) return;
    if (live[incident.id]) return;
    let cancelled = false;
    setLiveLoading(true);
    fetch(`/api/cascade/incidents?incidentId=${incident.id}&live=1`)
      .then((r) => r.json())
      .then((body: { liveEvidence?: { receipts: LiveReceipt[] } }) => {
        if (!cancelled) setLive((prev) => ({ ...prev, [incident.id]: body.liveEvidence?.receipts ?? [] }));
      })
      .catch(() => {
        if (!cancelled) setLive((prev) => ({ ...prev, [incident.id]: [] }));
      })
      .finally(() => {
        if (!cancelled) setLiveLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, incident, live]);

  /* What changed since the visitor's last visit. */
  useEffect(() => {
    try {
      const prev = window.localStorage.getItem("cascade-last-visit");
      const now = new Date().toISOString().slice(0, 10);
      window.localStorage.setItem("cascade-last-visit", now);
      if (!prev) return;
      let count = 0;
      let latest = "";
      for (const inc of seed.incidents) {
        for (const t of inc.timeline) {
          if (t.at > prev) {
            count += 1;
            latest = `${t.at}: ${t.headline}`;
          }
        }
      }
      setChangedSince(count ? { count, latest } : { count: 0, latest: "" });
    } catch {
      /* storage unavailable — banner simply stays hidden */
    }
  }, [seed.incidents]);

  const runSimulation = useCallback(async () => {
    if (simInFlightRef.current) return;
    const target = simTarget.trim();
    if (target.length < 2 || target.length > 160) {
      setSimError({ message: "Enter an organisation or thing to disrupt: 2 to 160 characters.", retry: false });
      return;
    }
    if (!hasWords(target)) {
      setSimError({ message: "Enter a real organisation or thing name with at least 2 letters.", retry: false });
      return;
    }
    simInFlightRef.current = true;
    setSimBusy(true);
    setSimError(null);
    try {
      const res = await fetch("/api/cascade/detonate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target, scenario }),
      });
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        /* non-JSON error body */
      }
      const code = body && typeof body === "object" ? String((body as { code?: unknown }).code ?? "") : "";
      if (!res.ok) {
        if (code === "invalid_target") {
          setSimError({
            message: "Enter a real organisation or thing to disrupt: 2 to 160 characters, with at least 2 letters.",
            retry: false,
          });
          return;
        }
        const rawError = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
        if (rawError === "engine_disabled") {
          setSimError({ message: "The what-if engine is disabled by its kill switch — nothing is faked in its place.", retry: false });
          return;
        }
        setSimError(cascadeFailure(res.status, body, "The what-if investigation could not run. Try again."));
        return;
      }
      const okBody = body as { engine: true; target: string; scenario: Scenario; run: EngineRun; assumptions: string[] };
      if (okBody && okBody.run) {
        setWhatIf({ target: okBody.target, scenario: okBody.scenario, run: okBody.run, assumptions: okBody.assumptions });
        setTab("affected");
      }
    } catch {
      setSimError({ message: NETWORK_ERROR, retry: true });
    } finally {
      simInFlightRef.current = false;
      setSimBusy(false);
    }
  }, [simTarget, scenario]);

  const runFootprint = useCallback(async () => {
    if (fpInFlightRef.current) return;
    fpInFlightRef.current = true;
    setFpBusy(true);
    try {
      const res = await fetch("/api/cascade/footprint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profile),
      });
      const body = (await res.json()) as FootprintResult;
      setFp(body.exposures ? body : footprintExposure(profile, seed.incidents));
    } catch {
      setFp(footprintExposure(profile, seed.incidents));
    } finally {
      fpInFlightRef.current = false;
      setFpBusy(false);
    }
  }, [profile, seed.incidents]);

  const whatIfView = useMemo(() => {
    if (!whatIf) return null;
    const origin = incident?.nodes.find((n) => n.order === 0);
    const anchorPt = origin ? project(origin.lng, origin.lat) : project(134.0, -25.5);
    return discoveryViewFromRun(whatIf.run, anchorPt);
  }, [whatIf, incident]);
  const calib = useMemo(() => calibrationSet(), []);
  const selectedNode = useMemo(
    () =>
      graph.nodes.find((n) => n.id === selectedNodeId) ??
      incident?.nodes.find((n) => n.id === selectedNodeId) ??
      sim?.nodes.find((n) => n.id === selectedNodeId) ??
      null,
    [graph.nodes, incident, selectedNodeId, sim],
  );
  const selectedSim = sim?.nodes.find((n) => n.id === selectedNodeId) ?? null;
  const liveReceipts = incident ? live[incident.id] ?? [] : [];
  const incidentReceipts = selectedNodeId ? liveReceipts.filter((r) => r.nodeId === selectedNodeId) : liveReceipts;

  const exportNow = useCallback(() => {
    if (!incident) return;
    const md = exportBrief(incident, { mode, atIso: mode === "replay" ? replayStepIso ?? undefined : undefined, sim: mode === "detonate" && sim ? sim : undefined });
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `cascade-evidence-brief-${incident.id}-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, [incident, mode, replayStepIso, sim]);

  const simTargetOptions = [
    ...seed.simTargets.map((t) => ({ value: t.origin, label: t.originLabel })),
    ...seed.incidents.filter((i) => i.detonatable).map((i) => ({ value: i.detonatable!.origin, label: `${i.org}` })),
  ];

  /* Real what-if targets: organisations the LIVE engine actually receipted
   * (from its questions), plus the incident's own subject — no hardcoded
   * mock list. Rendered as a datalist so any subject can also be typed. */
  const investigatedOrgs = useMemo(() => {
    const out = new Set<string>();
    if (incident?.org) out.add(incident.org);
    for (const n of engineRun?.nodes ?? []) {
      const q = n.question ?? "";
      const m = q.match(/(?:exists about|depends on|regulatory filing for|registry lists)\s+(.+?)\s*\?$/);
      if (m?.[1]) out.add(m[1]);
    }
    return [...out].slice(0, 12);
  }, [engineRun, incident]);

  const openQuestions = incident ? incident.nodes.flatMap((n) => (n.openQuestions ?? []).map((q) => `${n.label}: ${q}`)) : [];
  const sourceCount = incident ? new Set(incident.nodes.flatMap((n) => n.evidence.filter((e) => e.source.url).map((e) => e.source.url))).size : 0;

  /* Dossier filter: works on the Happening and Affected tabs, across places,
     links, open questions, timeline items and source names. */
  const dossierSearch = dossierQuery.trim().toLowerCase();
  const matchesSearch = (...parts: Array<string | undefined>) =>
    !dossierSearch || parts.some((p) => (p ?? "").toLowerCase().includes(dossierSearch));
  const nodeMatchesSearch = (n: { label: string; kind: string; status: string; evidence: Array<{ statement: string; source: { name: string } }> }) =>
    matchesSearch(n.label, n.kind, n.status, ...n.evidence.map((e) => `${e.statement} ${e.source.name}`));
  const edgesForDisplay = incident
    ? incident.edges.filter((e) =>
        matchesSearch(
          incident.nodes.find((n) => n.id === e.from)?.label,
          incident.nodes.find((n) => n.id === e.to)?.label,
          e.basis,
          e.status,
          e.source?.name,
        ),
      )
    : [];
  const questionsForDisplay = openQuestions.filter((question) => matchesSearch(question));
  const timelineForDisplay = incident
    ? incident.timeline.slice(-3).reverse().filter((t) => matchesSearch(t.at, t.headline, t.detail))
    : [];
  const simNodesForDisplay = sim
    ? [...sim.nodes].filter((n) => matchesSearch(n.label, n.status)).sort((a, b) => b.probability - a.probability)
    : [];
  const incidentNodesForDisplay = incident ? incident.nodes.filter(nodeMatchesSearch) : [];
  const selectedEvidenceForDisplay = selectedNode
    ? selectedNode.evidence.filter((e) => matchesSearch(e.statement, e.source.name, e.source.date))
    : [];

  const pickIncident = (id: string) => {
    setIncidentId(id);
    setSelectedNodeId(null);
    setStepIndex(Number.MAX_SAFE_INTEGER);
    setPlaying(false);
    setSim(null);
    setDisc(null);
    setShowAllQuestions(false);
    setDossierQuery("");
    setFocusNonce((n) => n + 1);
  };

  const selectNode = (id: string) => {
    setSelectedNodeId(id);
    setTab("affected");
    scrollDossierTo("cg-selected-node");
  };

  const askLabel = engineMode === "circumstances" ? "Start with your own situation" : "Start with an incident";

  const dossierBodyRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<{ getVb: () => { x: number; y: number; width: number; height: number } } | null>(null);
  const scrollDossierTop = useCallback(() => {
    const el = dossierBodyRef.current;
    if (el) el.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  /* Scroll the dossier body to a specific element (by id) instead of the
     top, so "open in side panel" lands on the evidence it points at. */
  const scrollDossierTo = useCallback((id: string) => {
    window.setTimeout(() => {
      const container = dossierBodyRef.current;
      const target = document.getElementById(id);
      if (!container) return;
      if (!target) { container.scrollTo({ top: 0, behavior: "smooth" }); return; }
      const top = target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
      container.scrollTo({ top: Math.max(0, top - 8), behavior: "smooth" });
    }, 90);
  }, []);

  useEffect(() => {
    if (tab === "ask" || tab === "footprint") setDossierQuery("");
    scrollDossierTop();
  }, [tab, scrollDossierTop]);

  return (
    <div className="cg w-full">
      <div className="mx-auto flex w-full max-w-[1920px] flex-col gap-2 px-4 py-2 sm:gap-2.5 sm:px-6 lg:px-8 lg:py-2.5">
        {/* ── incident picker ──────────────────────────────────────── */}
        <div className="cg-picker" role="group" aria-label="Incidents">
          <span className="cg-picker-label">Incident</span>
          {/* small screens get one compact select, larger screens keep the pills */}
          <select
            className="cg-select cg-picker-select"
            aria-label="Choose an incident"
            value={incidentId}
            onChange={(e) => pickIncident(e.target.value)}
          >
            {seed.incidents.map((i) => (
              <option key={i.id} value={i.id}>{i.org}</option>
            ))}
          </select>
          <div className="cg-picker-scroll">
            {seed.incidents.map((i) => (
              <button
                key={i.id}
                type="button"
                className="cg-pill"
                aria-pressed={i.id === incidentId}
                onClick={() => pickIncident(i.id)}
              >
                <span aria-hidden className={`cg-dot cg-dot-${i.status}`} />
                {i.org}
              </button>
            ))}
          </div>
        </div>

        {changedSince && changedSince.count > 0 && (
          <div className="cg-bar cg-fadein">
            <Chip tone="teal">Since your last visit</Chip>
            <span className="text-[13px]">{changedSince.count} new development{changedSince.count === 1 ? "" : "s"}. Latest: {changedSince.latest}</span>
          </div>
        )}

        {/* ── main grid: map stage + dossier ───────────────────────── */}
        <div className="cg-grid">
          <div className="cg-stage">
            <div className="cg-stagebar">
              <div className="cg-seg" role="tablist" aria-label="Timeline mode">
                {MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    title={m.hint}
                    aria-pressed={mode === m.id}
                    onClick={() => {
                      setPlaying(false);
                      setMode(m.id);
                      if (m.id !== "detonate" && selectedSim) setSelectedNodeId(null);
                    }}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <button type="button" className="cg-btn cg-focus" onClick={() => setFocusNonce((n) => n + 1)} title="Move the map to this incident">
                <LocateFixed size={15} aria-hidden /> Focus
              </button>
            </div>

            {/* what-if controls — Disrupt takes ANY real subject: organisations
                the live investigation receipted (datalist), or type your own */}
            {mode === "detonate" && (
              <div className="cg-bar cg-fadein">
                <div className="cg-field">
                  <label className="cg-field-label" htmlFor="cg-sim-target">Disrupt</label>
                  <input
                    id="cg-sim-target"
                    className="cg-select"
                    list="cg-sim-target-options"
                    value={simTarget}
                    onChange={(e) => setSimTarget(e.target.value)}
                    placeholder="Any organisation or thing — e.g. Australia Post"
                    aria-label="Subject to disrupt"
                  />
                  <datalist id="cg-sim-target-options">
                    {investigatedOrgs.map((o) => (
                      <option key={o} value={o} />
                    ))}
                  </datalist>
                </div>
                <div className="cg-field">
                  <span className="cg-field-label">Over</span>
                  <div className="cg-seg cg-seg-sm" role="group" aria-label="Timeframe">
                    {([24, 168, 720] as HorizonHours[]).map((h) => (
                      <button key={h} type="button" aria-pressed={horizon === h} onClick={() => setHorizon(h)}>{HORIZONS[h].label}</button>
                    ))}
                  </div>
                </div>
                <div className="cg-field">
                  <span className="cg-field-label">Scenario</span>
                  <div className="cg-seg cg-seg-sm" role="group" aria-label="Scenario">
                    {(["best", "baseline", "worst"] as Scenario[]).map((s) => (
                      <button key={s} type="button" aria-pressed={scenario === s} onClick={() => setScenario(s)}>
                        {s === "best" ? "Best case" : s === "baseline" ? "Most likely" : "Worst case"}
                      </button>
                    ))}
                  </div>
                </div>
                <button type="button" className="cg-btn cg-btn-solid" onClick={runSimulation} disabled={simBusy || simTarget.trim().length < 2}>
                  {simBusy ? "Investigating…" : "Run simulation"}
                </button>
                {simError && <span className="cg-error" role="alert">{simError.message}</span>}
              </div>
            )}

            {/* what-if result: the assumptions that shaped the REAL investigation,
                then the receipted findings grouped by consequence order */}
            {mode === "detonate" && whatIf && whatIfView && (
              <div className="cg-bar cg-whatif cg-fadein">
                <div className="cg-chip cg-chip-amber">
                  What-if: {whatIf.target} — {whatIfView.nodes.length - 1} receipted asks, {whatIfView.summary.confirmed} confirmed · {whatIfView.summary.estimate} estimate · {whatIfView.summary.exposed} exposed · {whatIfView.summary.unknown} unknown · spent ${whatIfView.summary.spentUsd.toFixed(2)} of ${whatIfView.summary.capUsd.toFixed(2)}
                </div>
                {whatIf.assumptions.length > 0 && (
                  <details className="cg-assumptions">
                    <summary>How this was worked out · {whatIf.assumptions.length} assumptions</summary>
                    <ul>
                      {whatIf.assumptions.map((a, i) => <li key={i}>{a}</li>)}
                    </ul>
                  </details>
                )}
              </div>
            )}

            {/* replay slider */}
            {mode === "replay" && (
              <div className="cg-bar cg-fadein">
                <button
                  type="button"
                  className="cg-btn cg-play"
                  aria-label={playing ? "Pause replay" : "Play replay"}
                  disabled={lastStep === 0}
                  onClick={() => {
                    if (!playing && shownStep >= lastStep) setStepIndex(0);
                    setPlaying((p) => !p);
                  }}
                >
                  {playing ? <Pause size={14} aria-hidden /> : <Play size={14} aria-hidden />}
                  {playing ? "Pause" : "Play"}
                </button>
                <div className="cg-field cg-field-grow">
                  <span className="cg-field-label">What was known on</span>
                  <input
                    type="range"
                    min={0}
                    max={lastStep}
                    value={shownStep}
                    onChange={(e) => {
                      setPlaying(false);
                      setStepIndex(Number(e.target.value));
                    }}
                    className="cg-range min-w-[180px] flex-1"
                    aria-label="Replay timeline"
                  />
                </div>
                <span className="cg-date-chip">{replayStepIso ?? "—"}</span>
                {replayDiff && (
                  <span className="cg-meta">
                    {replayDiff.addedNodes.length ? `+${replayDiff.addedNodes.length} place${replayDiff.addedNodes.length === 1 ? "" : "s"}` : ""}
                    {replayDiff.edgesAdded ? ` +${replayDiff.edgesAdded} link${replayDiff.edgesAdded === 1 ? "" : "s"}` : ""}
                    {replayDiff.removedNodes.length ? ` · −${replayDiff.removedNodes.length} place${replayDiff.removedNodes.length === 1 ? "" : "s"}` : ""}
                  </span>
                )}
                <span className="cg-meta">{shownStep + 1} of {lastStep + 1}</span>
                <span className="text-[13px] text-ink-soft">
                  {steps[shownStep]?.headline}
                </span>
              </div>
            )}

            <CascadeMap
              ref={mapRef}
              nodes={graph.nodes}
              edges={graph.edges}
              sim={mode === "detonate" ? sim : null}
              selectedNodeId={selectedNodeId}
              externalHoverId={dossierHoverId}
              onSelectNode={selectNode}
              highlightNodeIds={fp?.matchedNodeIds ?? []}
              originId={incident?.nodes.find((n) => n.order === 0)?.id}
              originActive={mode === "live" && incident?.status === "active"}
              focusBBox={focusBBox}
              focusNonce={focusNonce}
              caption={incident ? `Australia · ${incident.org}` : undefined}
              discoveryNodes={(mode === "detonate" && whatIfView ? whatIfView : showEngineOverlay && discoveryView) ? (mode === "detonate" && whatIfView ? whatIfView.nodes : showEngineOverlay ? discoveryView!.nodes : undefined) : undefined}
              discoveryEdges={(mode === "detonate" && whatIfView ? whatIfView : showEngineOverlay && discoveryView) ? (mode === "detonate" && whatIfView ? whatIfView.edges : showEngineOverlay ? discoveryView!.edges : undefined) : undefined}
              selectedDiscoveryId={engineSelected}
              onSelectDiscoveryNode={(id) => { setEngineSelected(id); setTab("ask"); scrollDossierTo("cg-engine-detail"); }}
              rippleEdges={showEngineOverlay ? rippleEdges : undefined}
              anchorNote={showEngineOverlay ? anchorNote : null}
              discoveryUnknownSeed={mode !== "detonate" && engineRun?.mode === "circumstances" && (discoveryAnchor?.declaredUnknown ?? false)}
              initialVb={initialMapVb}
              discoveryAnchorPlace={discoveryAnchor?.place ?? null}
            />

            {/* at a glance */}
            {incident && (
              <div className="cg-stats">
                <span className="cg-stat"><b>{incident.nodes.length}</b><span>places in the story</span></span>
                <span className="cg-stat"><b>{incident.edges.length}</b><span>links between them</span></span>
                <span className="cg-stat"><b>{sourceCount}</b><span>sources</span></span>
                <span className="cg-stat"><b>{openQuestions.length}</b><span>still unknown</span></span>
                <span className="cg-stat cg-stat-status"><b>{statusLabel(incident.status)}</b><span>incident status</span></span>
              </div>
            )}

            {discoveryView && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={`cg-chip${showEngineOverlay ? " cg-chip-amber" : ""}`}
                  onClick={() => setShowEngineOverlay((v) => !v)}
                >
                  ◇ Your investigation on the map ({discoveryView.nodes.length - 1} questions) — {showEngineOverlay ? "click to hide" : "click to show"}
                </button>
                <span className="cg-hint">Drag to move · scroll or pinch to zoom · click a place to pin its card</span>
              </div>
            )}

            {/* Miner attribution: which specialists actually served this run,
                what they answered, what it cost — receipts, not vibes. */}
            {engineRun && engineRun.asks.length > 0 && (
              <div className="cg-bar cg-miners cg-fadein">
                <details className="cg-assumptions">
                  <summary>
                    Miners on this run — who answered, and how ({engineRun.asks.length} receipted asks, ${engineRun.budget.spentUsd.toFixed(2)} of ${engineRun.budget.capUsd.toFixed(2)} cap used)
                  </summary>
                  <div className="cg-miner-chips flex flex-wrap gap-1.5">
                    {Object.entries(
                      engineRun.asks.reduce<Record<string, { total: number; good: number }>>((acc, a) => {
                        const key = a.minerSlug ?? a.minerId ?? "(planned)";
                        acc[key] ??= { total: 0, good: 0 };
                        acc[key].total++;
                        if (a.status === "confirmed" || a.status === "estimate" || a.status === "exposed") acc[key].good++;
                        return acc;
                      }, {}),
                    ).map(([miner, s]) => (
                      <span key={miner} className="cg-chip">
                        {miner.replace("nightshift-", "")}: {s.good}/{s.total} answered with evidence
                      </span>
                    ))}
                  </div>
                </details>
              </div>
            )}
            {!discoveryView && (
              <p className="cg-hint">Drag to move · scroll or pinch to zoom · click a place to pin its card</p>
            )}
          </div>

          {/* ── dossier panel ─────────────────────────────────────── */}
          <aside className="cg-dossier flex w-full flex-col overflow-hidden">
            <div className="cg-seg cg-seg-tabs" role="tablist" aria-label="Panel">
              {TABS.map((t) => (
                <button key={t.id} type="button" aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>
                  {t.label}
                </button>
              ))}
            </div>
            <div ref={dossierBodyRef} className="cg-dossier-body cg-scroll flex-1 overflow-y-auto p-5">
              {(tab === "happening" || tab === "affected") && (
                <div className="cg-dossier-search mb-3">
                  <input
                    type="search"
                    className="cg-input"
                    placeholder="Filter places, links, sources…"
                    value={dossierQuery}
                    onChange={(e) => setDossierQuery(e.target.value)}
                    aria-label="Filter dossier"
                  />
                  {dossierSearch && (
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <span className="cg-meta">Showing matches for “{dossierQuery.trim()}”</span>
                      <button type="button" className="cg-textbtn" onClick={() => setDossierQuery("")}>Clear</button>
                    </div>
                  )}
                </div>
              )}

            {/* ── Happening ───────────────────────────────────────── */}
            {tab === "happening" && incident && (
              <div className="flex flex-col gap-5">
                <div>
                  <div className="flex flex-wrap gap-1.5">
                    {statusChip(incident.status)}
                    <Chip>{cap(incident.sector)}</Chip>
                    <Chip>
                      <MapPin size={11} aria-hidden />
                      {incident.location.city}
                      {incident.location.approx ? " · approximate" : ""}
                    </Chip>
                  </div>
                  <h2 className="cg-h2 mt-3">{incident.name}</h2>
                  <div className="mt-2">
                    <button type="button" className="cg-textbtn" onClick={() => toggleWatch(incident.id)}>
                      {watched.has(incident.id) ? "★ Watching for new developments" : "☆ Watch for new developments"}
                    </button>
                  </div>
                  <p className="cg-prose mt-2.5">{incident.summary}</p>
                  <div className="mt-3">
                    <label className="cg-field-label" htmlFor="cg-compare">Compare with</label>
                    <select
                      id="cg-compare"
                      className="cg-select"
                      value={compareId ?? ""}
                      onChange={(e) => setCompareId(e.target.value || null)}
                    >
                      <option value="">— none —</option>
                      {seed.incidents.filter((i) => i.id !== incident.id).map((i) => (
                        <option key={i.id} value={i.id}>{i.org}</option>
                      ))}
                    </select>
                    {compareId && (() => {
                      const other = seed.incidents.find((i) => i.id === compareId);
                      if (!other) return null;
                      return (
                        <div className="cg-card mt-2">
                          <div className="flex flex-wrap gap-1.5">
                            {statusChip(other.status)}
                            <Chip>{cap(other.sector)}</Chip>
                          </div>
                          <h3 className="cg-h3 mt-2">{other.name}</h3>
                          <p className="cg-prose mt-1">{other.summary}</p>
                          <p className="cg-meta mt-1.5">{other.nodes.length} places · {other.edges.length} links · {new Set(other.nodes.flatMap((n) => n.evidence.filter((e) => e.source.url).map((e) => e.source.url))).size} sources</p>
                        </div>
                      );
                    })()}
                  </div>
                </div>

                <div>
                  <h3 className="cg-section">
                    How it spreads
                    <span className="cg-count">{edgesForDisplay.length}</span>
                  </h3>
                  <div className="mt-2.5 flex flex-col gap-2">
                    {edgesForDisplay.map((e) => {
                      const from = incident.nodes.find((n) => n.id === e.from);
                      const to = incident.nodes.find((n) => n.id === e.to);
                      return (
                        <div key={`${e.from}->${e.to}`} className="cg-card">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {statusChip(e.status)}
                          </div>
                          <div className="cg-link-title mt-1.5">
                            <span>{from?.label ?? e.from}</span>
                            <ArrowRight size={13} aria-hidden className="shrink-0 text-ink-faint" />
                            <span>{to?.label ?? e.to}</span>
                          </div>
                          <p className="cg-prose mt-1.5">{e.basis}</p>
                          {e.source?.url && (
                            <a className="cg-source" href={e.source.url} target="_blank" rel="noreferrer">
                              {e.source.name}{e.source.date ? ` · ${e.source.date}` : ""}
                            </a>
                          )}
                        </div>
                      );
                    })}
                    {edgesForDisplay.length === 0 && dossierSearch && (
                      <p className="cg-prose">No links match “{dossierQuery.trim()}”.</p>
                    )}
                  </div>
                </div>

                {openQuestions.length > 0 && (
                  <div>
                    <h3 className="cg-section">
                      What we still don&apos;t know
                      <span className="cg-count">{dossierSearch ? questionsForDisplay.length : openQuestions.length}</span>
                    </h3>
                    <ul className="cg-list mt-2.5">
                      {(dossierSearch ? questionsForDisplay : showAllQuestions ? openQuestions : openQuestions.slice(0, 3)).map((question) => (
                        <li key={question}>{question}</li>
                      ))}
                    </ul>
                    {dossierSearch && questionsForDisplay.length === 0 && (
                      <p className="cg-prose">No open questions match “{dossierQuery.trim()}”.</p>
                    )}
                    {!dossierSearch && openQuestions.length > 3 && (
                      <button type="button" className="cg-textbtn mt-2" onClick={() => setShowAllQuestions((v) => !v)}>
                        {showAllQuestions ? "Show fewer" : `Show all ${openQuestions.length} questions`}
                      </button>
                    )}
                  </div>
                )}

                <div>
                  <h3 className="cg-section">
                    Latest developments
                    <span className="cg-count">{timelineForDisplay.length}</span>
                  </h3>
                  <div className="mt-2.5 flex flex-col gap-2">
                    {timelineForDisplay.map((t) => (
                      <div key={t.at + t.headline} className="cg-card">
                        <div className="cg-date">{t.at}</div>
                        <div className="mt-0.5 text-[13.5px] font-semibold leading-snug">{t.headline}</div>
                        <p className="cg-prose mt-1">{t.detail}</p>
                      </div>
                    ))}
                    {timelineForDisplay.length === 0 && dossierSearch && (
                      <p className="cg-prose">No developments match “{dossierQuery.trim()}”.</p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* ── Affected ────────────────────────────────────────── */}
            {tab === "affected" && incident && (
              <div className="flex flex-col gap-5">
                {mode === "detonate" && (
                  <div className="cg-card">
                    <Chip tone="teal">Simulation</Chip>
                    <p className="cg-prose mt-2">{DETONATE_DISCLAIMER}</p>
                    {sim?.assumptions.length ? (
                      <details className="cg-details mt-2">
                        <summary>Assumptions used</summary>
                        <ul className="cg-list mt-1.5">
                          {sim.assumptions.map((a) => <li key={a}>{a}</li>)}
                        </ul>
                      </details>
                    ) : null}
                  </div>
                )}

                {selectedNode ? (
                  <>
                    <button type="button" className="cg-textbtn cg-back" onClick={() => setSelectedNodeId(null)}>
                      <ArrowLeft size={14} aria-hidden /> All places and people
                    </button>
                    <div id="cg-selected-node">
                      <div className="flex flex-wrap gap-1.5">
                        {statusChip(selectedNode.status)}
                        <Chip>{KIND_LABEL[selectedNode.kind] ?? selectedNode.kind}</Chip>
                        <Chip>{orderLabel(selectedNode.order)}</Chip>
                        {selectedSim && <Chip tone="teal">Simulated</Chip>}
                        {selectedNode.approx && <Chip>Location approximate</Chip>}
                      </div>
                      <h2 className="cg-h2 mt-3">{selectedNode.label}</h2>
                      {selectedSim && sim && (
                        <p className="cg-prose mt-2">
                          Model estimate: about {Math.round(selectedSim.probability * 100)}% likely. Not evidence.
                        </p>
                      )}
                    </div>

                    {(selectedNode.metrics ?? []).length > 0 && (
                      <div>
                        <h3 className="cg-section">In numbers</h3>
                        <div className="mt-2.5 flex flex-col gap-2">
                          {(selectedNode.metrics ?? []).map((m) => (
                            <div key={m.label} className="cg-card">
                              <div className="cg-metric">{m.value}</div>
                              <div className="cg-prose mt-1">{m.label}</div>
                              <div className="cg-source">Source: {m.source.name}{m.source.date ? ` · ${m.source.date}` : ""}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div>
                      <h3 className="cg-section">What is known</h3>
                      <div className="mt-2.5 flex flex-col gap-2">
                        {selectedEvidenceForDisplay.map((e, idx) => (
                          <div key={`${e.statement}-${idx}`} className="cg-card">
                            <div className="flex flex-wrap gap-1.5">{statusChip(e.kind === "open-question" ? "open" : e.kind)}</div>
                            <p className="cg-prose mt-2 text-ink">{e.statement}</p>
                            <div className="flex flex-wrap items-center gap-2">
                              <a
                                className="cg-source"
                                href={e.source.url || undefined}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {e.source.name}{e.source.date ? ` · ${e.source.date}` : ""}
                              </a>
                              <button
                                type="button"
                                className="cg-textbtn cg-copy-cite"
                                onClick={() => {
                                  const cite = `${e.source.name}${e.source.date ? ` (${e.source.date})` : ""}: ${e.statement}${e.source.url ? ` — ${e.source.url}` : ""}`;
                                  navigator.clipboard?.writeText(cite).catch(() => {});
                                }}
                                aria-label="Copy citation"
                              >
                                Copy citation
                              </button>
                            </div>
                          </div>
                        ))}
                        {selectedEvidenceForDisplay.length === 0 && dossierSearch && (
                          <p className="cg-prose">No evidence here matches “{dossierQuery.trim()}”.</p>
                        )}
                      </div>
                    </div>

                    {(selectedNode.assumptions ?? []).length > 0 && (
                      <div className="cg-card cg-card-teal">
                        <h3 className="cg-section">Assumptions behind this</h3>
                        <ul className="cg-list mt-2">
                          {(selectedNode.assumptions ?? []).map((a) => <li key={a}>{a}</li>)}
                        </ul>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    {mode === "detonate" && sim && (
                      <div>
                        <h3 className="cg-section">
                          If this happened
                          <span className="cg-count">{simNodesForDisplay.length}</span>
                        </h3>
                        <p className="cg-prose mt-2">
                          Places that could be affected. Estimates, not facts.
                        </p>
                        <div className="mt-2.5 flex flex-col gap-1.5">
                          {simNodesForDisplay.map((n) => (
                            <button key={n.id} type="button" className="cg-row" onClick={() => selectNode(n.id)} onMouseEnter={() => setDossierHoverId(n.id)} onMouseLeave={() => setDossierHoverId(null)}>
                              <span aria-hidden className="cg-dot cg-dot-estimate" />
                              <span className="min-w-0 flex-1">
                                <span className="block text-[13.5px] font-semibold leading-snug">{n.label}</span>
                                <span className="mt-0.5 block text-[12px] text-ink-faint">
                                  {Math.round(n.probability * 100)}% likely · {orderLabel(n.order)} · simulated
                                </span>
                              </span>
                            </button>
                          ))}
                        </div>
                        {simNodesForDisplay.length === 0 && dossierSearch && (
                          <p className="cg-prose mt-2">No simulated places match “{dossierQuery.trim()}”.</p>
                        )}
                      </div>
                    )}
                    <div>
                      <h3 className="cg-section">
                        Who&apos;s affected
                        <span className="cg-count">{incidentNodesForDisplay.length}</span>
                      </h3>
                      <p className="cg-prose mt-2">
                        Pick a place to see what is known.
                      </p>
                    </div>
                    <div className="flex flex-col gap-1.5">
                      {incidentNodesForDisplay.map((n) => (
                        <button key={n.id} type="button" className="cg-row" onClick={() => setSelectedNodeId(n.id)} onMouseEnter={() => setDossierHoverId(n.id)} onMouseLeave={() => setDossierHoverId(null)}>
                          <span aria-hidden className={`cg-dot cg-dot-${n.status}`} />
                          <span className="min-w-0 flex-1">
                            <span className="block text-[13.5px] font-semibold leading-snug">{n.label}</span>
                            <span className="mt-0.5 block text-[12px] text-ink-faint">
                              {KIND_LABEL[n.kind] ?? n.kind} · {statusLabel(n.status)}
                              {n.approx ? " · approximate location" : ""}
                            </span>
                          </span>
                        </button>
                      ))}
                      {incidentNodesForDisplay.length === 0 && dossierSearch && (
                        <p className="cg-prose">No places or sources match “{dossierQuery.trim()}”.</p>
                      )}
                    </div>
                  </>
                )}

                <details className="cg-details">
                  <summary>Live checks and new developments</summary>
                  <div className="mt-3 flex flex-col gap-2.5">
                    <h4 className="cg-minihead">Latest checks from specialist services</h4>
                    {liveLoading && <p className="cg-prose">Reading the affected organisations&apos; own pages live…</p>}
                    {!liveLoading && incidentReceipts.length === 0 && mode === "live" && (
                      <p className="cg-prose">No live checks are recorded for this incident yet.</p>
                    )}
                    {incidentReceipts.map((r, i) => (
                      <div key={`${r.endpoint}-${i}`} className="cg-card">
                        <div className="flex flex-wrap gap-1.5">
                          {r.verified ? <Chip tone="amber">Verified live</Chip> : <Chip>Live read — not verified</Chip>}
                        </div>
                        <p className="cg-prose mt-2 text-ink">{r.summary}</p>
                        <p className="cg-meta">{r.provider} · {r.retrievedAt.replace("T", " ").slice(0, 16)}</p>
                      </div>
                    ))}

                    <h4 className="cg-minihead">Watch this incident for new findings</h4>
                    {mode === "live" && (
                      <button type="button" className="cg-btn self-start" onClick={runDiscovery} disabled={discBusy}>
                        {discBusy ? "Checking…" : "Check for new developments"}
                      </button>
                    )}
                    {discError && <p className="cg-error">{discError}</p>}
                    {!disc && !discBusy && !discError && mode === "live" && (
                      <p className="cg-prose">
                        Checks news and official updates. Nothing becomes confirmed without a source.
                      </p>
                    )}
                    {disc && (
                      <>
                        <p className="cg-prose">{disc.note}</p>
                        <p className="cg-meta">
                          Checked {disc.ranAt.slice(0, 16).replace("T", " ")} · {disc.newFindings.length} new · {disc.knownFindings.length} recorded before
                        </p>
                        {disc.asks.map((a) => (
                          <p key={a.id} className="cg-meta">
                            {a.intent} — <span style={{ color: a.outcome === "receipted" ? "var(--cg-teal)" : undefined }}>{a.outcome}</span>. {a.detail}
                          </p>
                        ))}
                        {[...disc.newFindings, ...disc.knownFindings].slice(0, 12).map((f) => (
                          <div key={f.id} className="cg-card">
                            <div className="flex flex-wrap gap-1.5">
                              {disc.newFindings.some((n) => n.id === f.id) ? <Chip tone="amber">New</Chip> : <Chip>Recorded earlier</Chip>}
                            </div>
                            <a className="mt-1.5 block text-[13.5px] font-semibold leading-snug underline decoration-dotted underline-offset-2" href={f.url} target="_blank" rel="noreferrer">
                              {f.headline}
                            </a>
                            <p className="cg-meta">
                              {f.source}{f.publishedAt ? ` · ${f.publishedAt.slice(0, 10)}` : ""} · answers: {f.question.length > 110 ? `${f.question.slice(0, 110)}…` : f.question}
                            </p>
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                </details>

                <details className="cg-details">
                  <summary>How accurate has this been?</summary>
                  <p className="cg-prose mt-2.5">
                    Past predictions scored against real outcomes (Brier score, lower is better):{" "}
                    <span className="font-mono font-semibold text-ink">{calib.meanBrier ?? "n/a"}</span>{" "}
                    across {calib.items.filter((i) => i.brier !== null).length} of {calib.items.length} resolved cases. Unresolved cases stay unresolved.
                  </p>
                  <p className="cg-meta mt-1.5">{calib.note}</p>
                </details>
              </div>
            )}

            {/* ── Ask Cascade ─────────────────────────────────────── */}
            {tab === "ask" && incident && (() => {
              const sv = discoveryView?.summary;
              return (
                <div className="flex flex-col gap-5">
                  <div>
                    <h2 className="cg-h2">Ask Cascade</h2>
                    <p className="cg-prose mt-2">
                      Start with your own situation, or with an incident. Cascade turns your words into real questions, asks specialist services, and shows who answered and where the answer came from. Unsupported answers stay unknown.
                    </p>
                  </div>

                  {/* ask box: moved into the dossier so the map can sit up top */}
                  <section className="cg-ask" aria-label="Ask Cascade">
                    <div className="cg-ask-head">
                      <h3 className="cg-h3">{askLabel}</h3>
                      <p className="cg-prose">No technical knowledge needed.</p>
                    </div>
                    <form
                      className="cg-ask-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        runEngine();
                      }}
                    >
                      <textarea
                        className="cg-input"
                        rows={1}
                        value={seedText}
                        onChange={(e) => setSeedText(e.target.value)}
                        aria-label={engineMode === "circumstances" ? "Your situation" : "What happened"}
                        placeholder={
                          engineMode === "circumstances"
                            ? "What do you sell or rely on?"
                            : "Say what happened, in your own words…"
                        }
                      />
                      <button type="submit" className="cg-btn cg-btn-solid cg-ask-submit" disabled={engineBusy}>
                        {engineBusy ? "Investigating…" : "Investigate"}
                        {!engineBusy && <ArrowRight size={15} aria-hidden />}
                      </button>
                    </form>
                    {engineMode === "circumstances" && (
                      <div className="cg-examples">
                        <span className="cg-examples-label">Try:</span>
                        <div className="flex flex-wrap gap-1.5">
                          {CIRCUMSTANCE_EXAMPLES.map((ex) => (
                            <button
                              key={ex.short}
                              type="button"
                              className="cg-ex"
                              title={ex.full}
                              onClick={() => {
                                setSeedText(ex.full);
                              }}
                            >
                              {ex.short}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </section>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      className={`cg-choice${engineMode === "circumstances" ? " cg-choice-on" : ""}`}
                      aria-pressed={engineMode === "circumstances"}
                      onClick={() => setEngineMode("circumstances")}
                    >
                      <span className="cg-choice-title">Start with me</span>
                      <span className="cg-choice-sub">What you do. Cascade finds what you depend on.</span>
                    </button>
                    <button
                      type="button"
                      className={`cg-choice${engineMode === "incident" ? " cg-choice-on" : ""}`}
                      aria-pressed={engineMode === "incident"}
                      onClick={() => setEngineMode("incident")}
                    >
                      <span className="cg-choice-title">Start with an incident</span>
                      <span className="cg-choice-sub">What happened. Cascade follows the consequences.</span>
                    </button>
                  </div>

                  <div>
                    <label className="cg-field-label block" htmlFor="cg-seed">
                      {engineMode === "circumstances" ? "Your situation, in your own words" : "What happened (edit freely)"}
                    </label>
                    <textarea
                      id="cg-seed"
                      className="cg-input mt-1.5 w-full"
                      value={seedText}
                      onChange={(e) => setSeedText(e.target.value)}
                      placeholder={
                        engineMode === "circumstances"
                          ? "e.g. I sell apples and use FedEx for deliveries. I take card payments. I'm based in Perth."
                          : "e.g. On 27 Dec 2026 Woolworths Group confirmed a cyber incident affected Everyday Rewards…"
                      }
                    />
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <span className="cg-meta">{seedText.trim().length} / 500 characters</span>
                      {engineMode === "incident" ? (
                        <button type="button" className="cg-textbtn" onClick={() => setSeedText(seedFromIncident(incident))}>
                          Reset to this incident
                        </button>
                      ) : (
                        <button type="button" className="cg-textbtn" onClick={() => setSeedText("")}>
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="cg-field-label">Questions to ask</span>
                    <div className="cg-seg cg-seg-sm" role="group" aria-label="Questions to ask">
                      {[4, 5, 6].map((n) => (
                        <button key={n} type="button" aria-pressed={engineMaxQ === n} onClick={() => setEngineMaxQ(n)}>
                          {n}
                        </button>
                      ))}
                    </div>
                    <button type="button" className="cg-btn cg-btn-solid ml-auto" onClick={() => runEngine()} disabled={engineBusy}>
                      {engineBusy ? "Asking…" : engineMode === "circumstances" ? "Investigate my situation" : "Investigate this incident"}
                    </button>
                  </div>
                  {engineError && <p className="cg-error" role="alert">{engineError.message}</p>}

                  {!engineRun && !engineBusy && !engineError && (
                    <p className="cg-prose cg-muted">
                      Nothing has been asked yet. Pick an example, describe your situation, or press the button. Every question, answer, source and cost appears below, and the result is drawn on the map.
                    </p>
                  )}

                  {engineRun && sv && (
                    <>
                      <div className="cg-stats cg-stats-panel">
                        <span className="cg-stat"><b style={{ color: "var(--cg-amber)" }}>{sv.confirmed}</b><span>confirmed</span></span>
                        <span className="cg-stat"><b style={{ color: "var(--cg-teal)" }}>{sv.estimate}</b><span>estimated</span></span>
                        <span className="cg-stat"><b style={{ color: "var(--cg-danger, var(--cg-risk))" }}>{sv.exposed}</b><span>possibly exposed</span></span>
                        <span className="cg-stat"><b>{sv.unknown}</b><span>unknown</span></span>
                      </div>

                      <div className="cg-card">
                        <div className="flex flex-wrap gap-1.5">
                          <Chip tone="amber">{sv.asks} questions asked</Chip>
                          <Chip>{sv.freeAsks} free · {sv.paidAsks} paid</Chip>
                          {sv.depth2 > 0 && <Chip tone="teal">{sv.depth2} follow-on</Chip>}
                        </div>
                        <p className="cg-prose mt-2">
                          Spent <span className="font-mono font-semibold text-ink">${sv.spentUsd.toFixed(2)}</span> of a ${sv.capUsd.toFixed(2)} limit. Paid questions stop at the limit, and free-only runs cost $0.00.
                        </p>
                        <p className="cg-meta mt-1">
                          Ran {engineRun.startedAt.slice(0, 16).replace("T", " ")} · this run lives on this page only; nothing is saved.
                        </p>
                      </div>

                      {narrative && (
                        <div className="cg-card">
                          <h3 className="cg-section">The brief — seven answers to seven questions</h3>
                          <p className="cg-meta mt-1">Every line comes from this run's own receipts or from your own words. Click a line to open its receipt.</p>
                          {narrative.map((step) => (
                            <div key={step.id} className="mt-3">
                              <div className="text-[13px] font-bold" style={{ color: "var(--cg-amber)" }}>{step.title}</div>
                              {step.lines.length === 0 && (
                                <p className="cg-prose mt-1 cg-muted">Nothing in this run answers that yet.</p>
                              )}
                              {step.lines.map((line, i) => (
                                <p
                                  key={i}
                                  className="cg-prose mt-1"
                                  style={{ color: line.kind === "unknown" ? "var(--cg-ink-faint)" : line.kind === "possible" ? "var(--cg-violet)" : undefined }}
                                >
                                  {line.kind === "fact" && <span style={{ color: "var(--cg-amber)" }}>▪ </span>}
                                  {line.kind === "possible" && <span>◇ possible — </span>}
                                  {line.kind === "unknown" && <span>◻ unknown — </span>}
                                  {line.nodeId ? (
                                    <button
                                      type="button"
                                      className="cg-textbtn"
                                      style={{ color: "inherit", padding: 0, textDecoration: "underline", textDecorationStyle: "dotted" }}
                                      onClick={() => setEngineSelected(line.nodeId!)}
                                    >
                                      {line.text}
                                    </button>
                                  ) : (
                                    line.text
                                  )}
                                </p>
                              ))}
                              {step.id === "next" && scenarioView && (
                                <div className="mt-2.5">
                                  <div className="cg-seg cg-seg-sm" role="group" aria-label="Scenario">
                                    {(["best", "baseline", "worst"] as DiscoveryScenario[]).map((s) => (
                                      <button key={s} type="button" aria-pressed={discScenario === s} onClick={() => { setDiscScenario(s); pushScenarioHistory(s, bridgeOverrides); }}>
                                        {s === "best" ? "Best case" : s === "baseline" ? "Most likely" : "Worst case"}
                                      </button>
                                    ))}
                                  </div>
                                  <div className="mt-1.5 flex gap-1.5">
                                    <button type="button" className="cg-textbtn" onClick={undoScenario} disabled={historyIndex <= 0}>Undo</button>
                                    <button type="button" className="cg-textbtn" onClick={redoScenario} disabled={historyIndex >= scenarioHistory.length - 1}>Redo</button>
                                  </div>
                                  <p className="cg-prose mt-2 text-ink">{scenarioView.label}</p>
                                  <p className="cg-meta mt-1">{scenarioView.note}</p>
                                  <div className="mt-2 flex flex-col gap-1.5">
                                    {scenarioView.assumptions.map((a) => {
                                      const on = assumptionActive(scenarioView, a.id, bridgeOverrides);
                                      return (
                                        <label
                                          key={a.id}
                                          className={`cg-card flex items-start gap-2.5${on ? "" : " opacity-60"}`}
                                          style={{ cursor: "pointer", borderColor: on ? "var(--cg-violet)" : undefined }}
                                        >
                                          <input
                                            type="checkbox"
                                            checked={on}
                                            onChange={(e) => {
                                              const next = { ...bridgeOverrides, [a.id]: e.target.checked };
                                              setBridgeOverrides(next);
                                              pushScenarioHistory(discScenario, next);
                                            }}
                                            style={{ marginTop: 4, accentColor: "var(--cg-violet)" }}
                                          />
                                          <span>
                                            <span className="cg-meta" style={{ color: on ? "var(--cg-violet)" : undefined }}>
                                              assumption {on ? "on" : "off"} — switch it, the map redraws
                                            </span>
                                            <span className="mt-1 block cg-prose">{a.text}</span>
                                            {on && discScenario === "worst" && a.continuation && (
                                              <span className="mt-1 block cg-prose" style={{ color: "var(--cg-violet)" }}>{a.continuation}</span>
                                            )}
                                          </span>
                                        </label>
                                      );
                                    })}
                                  </div>
                                  <p className="cg-meta mt-1.5">
                                    Receipted facts never change with scenarios. Violet dashed threads on the map are the ripples your switched-on
                                    assumptions carry — a scenario is an assumption set, not a forecast; no probabilities are attached.
                                  </p>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {engineRun.mode === "circumstances" && engineRun.circumstances && (() => {
                        const cp = engineRun.circumstances;
                        const understood = [
                          ...(cp.actor ? [cp.actor] : []),
                          ...cp.products.map((p) => `sells ${p}`),
                          ...cp.services.map((s) => `relies on ${s}`),
                          ...cp.locations.map((l) => `in ${l}`),
                          ...cp.routes.map((r) => `routes via ${r}`),
                          ...cp.hosts.map((h) => `web: ${h}`),
                        ];
                        return (
                          <div>
                            <h3 className="cg-section">What Cascade understood about you</h3>
                            {understood.length > 0 ? (
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                {understood.map((u) => <Chip key={u} tone="teal">{u}</Chip>)}
                              </div>
                            ) : (
                              <p className="cg-prose mt-2">Not enough to go on yet. The questions below help sharpen the next run.</p>
                            )}
                          </div>
                        );
                      })()}

                      {engineRun.mode === "circumstances" && (() => {
                        const bridges = engineRun.bridges ?? [];
                        const cp = engineRun.circumstances!;
                        const matchedDeps = [...cp.services, ...cp.products].filter((dep) =>
                          (engineRun.nodes ?? []).some((n) =>
                            (n.answerExcerpt ?? "").toLowerCase().includes(dep.toLowerCase()),
                          ),
                        );
                        return (
                          <div>
                            <h3 className="cg-section">How this could reach you</h3>
                            {bridges.length === 0 && matchedDeps.length === 0 ? (
                              <p className="cg-prose mt-2">
                                No direct thread found between your situation and this incident in the receipted answers. That is a real result, not a missing one — it means this incident did not name anything you depend on.
                              </p>
                            ) : (
                              <>
                                {bridges.length > 0 && (
                                  <p className="cg-prose mt-2">
                                    You are one possible ripple away from {bridges.length === 1 ? "one named disruption" : `${bridges.length} named disruptions`}. Each is a possible consequence, not a fact.
                                  </p>
                                )}
                                {bridges.length > 0 && (
                                  <div className="mt-2.5 flex flex-col gap-1.5">
                                    {bridges.map((b) => (
                                      <button
                                        key={`${b.from}->${b.to}`}
                                        type="button"
                                        className="cg-card text-left"
                                        onClick={() => {
                                          setEngineSelected(b.viaNodeId);
                                          setTab("ask");
                                        }}
                                      >
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          <Chip tone="violet">Possible ripple</Chip>
                                          <span className="cg-meta ml-auto">click for the receipt</span>
                                        </div>
                                        <p className="mt-1.5 text-[13.5px] font-semibold leading-snug">
                                          {b.from} → {b.to}
                                        </p>
                                        <p className="cg-prose mt-1">{b.note}</p>
                                      </button>
                                    ))}
                                  </div>
                                )}
                                {matchedDeps.length > 0 && (
                                  <div className="mt-2.5">
                                    <p className="cg-meta">Your declared dependencies that appear inside receipted answers:</p>
                                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                                      {matchedDeps.map((d) => (
                                        <Chip key={d} tone="amber">{d}</Chip>
                                      ))}
                                    </div>
                                  </div>
                                )}
                              </>
                            )}
                            <p className="cg-meta mt-2">
                              Distance is measured in ripples through named dependencies, not in kilometres or hours. A ripple is an assumption you can switch off in the What-could-happen-next step.
                            </p>
                          </div>
                        );
                      })()}

                      {(engineRun.followUps?.length ?? 0) > 0 && (
                        <div>
                          <h3 className="cg-section">Cascade asks you back — answer any of these, then run again</h3>
                          <div className="mt-2 flex flex-col gap-2">
                            {engineRun.followUps!.map((fq, i) => {
                              const val = followUpAnswer[i] ?? "";
                              const added = seedText.includes(`${fq} Answer:`);
                              return (
                                <div key={fq} className="cg-card">
                                  <p className="cg-prose text-ink">{fq}</p>
                                  <div className="mt-1.5 flex gap-1.5">
                                    <input
                                      type="text"
                                      className="cg-input flex-1"
                                      value={val}
                                      disabled={added}
                                      placeholder="your answer…"
                                      aria-label={`answer to: ${fq}`}
                                      onChange={(e) => setFollowUpAnswer((prev) => ({ ...prev, [i]: e.target.value }))}
                                    />
                                    <button
                                      type="button"
                                      className="cg-btn"
                                      disabled={!val.trim() || added}
                                      onClick={() => setSeedText((prev) => `${prev.replace(/\s*$/, "")} ${fq} Answer: ${val.trim()}`.trim())}
                                    >
                                      {added ? "Added" : "Add"}
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                          <p className="cg-meta mt-1.5">Your answers become part of your description — the next run plans different questions from them.</p>
                        </div>
                      )}

                      {engineRun.nodes.length > 1 && (
                        <div>
                          <h3 className="cg-section">What was asked and what came back</h3>
                          <div className="mt-2 flex flex-col gap-1.5">
                            {engineRun.nodes.filter((n) => n.depth > 0).map((n) => (
                              <button
                                key={n.id}
                                type="button"
                                className={`cg-card cg-askrow${engineSelected === n.id ? " cg-askrow-on" : ""}`}
                                aria-expanded={engineSelected === n.id}
                                onClick={() => setEngineSelected(engineSelected === n.id ? null : n.id)}
                              >
                                <span className="flex flex-wrap items-center gap-1.5">
                                  <Chip tone={statusTone(n.status)}>{plainStatusLabel(n.status)}</Chip>
                                  {n.depth === 2 && <Chip tone="teal">Followed the trail</Chip>}
                                  <span className="cg-meta ml-auto">{n.minerSlug ?? n.minerId ?? "—"}</span>
                                </span>
                                <span className="mt-1.5 block text-[13.5px] font-semibold leading-snug">{n.question ?? n.label}</span>
                                {n.why && engineRun.mode === "circumstances" && (
                                  <span className="mt-1 block text-[12.5px] leading-relaxed text-[var(--cg-teal)]">Why this matters to you: {n.why}</span>
                                )}
                                {n.answerExcerpt && (
                                  <span className="cg-prose mt-1.5 block">“{n.answerExcerpt}”</span>
                                )}
                                {(n.figures?.length ?? 0) > 0 && (
                                  <span className="mt-1.5 flex flex-wrap gap-1.5">
                                    {n.figures!.map((f) => <Chip key={f.text} tone="amber">figure in receipt: {f.text}</Chip>)}
                                  </span>
                                )}
                                {n.source && <span className="cg-source mt-1 block">Source: {n.source}</span>}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {engineNode && (
                        <div id="cg-engine-detail" className="cg-card">
                          <h3 className="cg-section">Where this answer came from</h3>
                          <p className="cg-prose mt-2 text-ink">{engineNode.question ?? engineNode.label}</p>
                          <dl className="cg-kv mt-2.5">
                            <dt>Status</dt><dd>{plainStatusLabel(engineNode.status)}</dd>
                            <dt>Answered by</dt><dd>{engineNode.minerSlug ?? "—"}{engineNode.minerId ? ` (id ${engineNode.minerId})` : ""}</dd>
                            <dt>Answer type</dt><dd>{engineNode.receipt?.rail === "paid" ? "Paid specialist" : "Free specialist"}{engineNode.receipt?.costUsd != null ? ` · $${engineNode.receipt.costUsd.toFixed(2)}` : ""}</dd>
                            <dt>Verdict</dt><dd>{engineNode.receipt?.verdict ?? "n/a"}{engineNode.receipt?.confidence != null ? ` · confidence ${engineNode.receipt.confidence}` : ""}</dd>
                            <dt>Source</dt><dd>{engineNode.source ?? "None recorded"}</dd>
                            <dt>Date</dt><dd>{engineNode.date?.slice(0, 19).replace("T", " ") ?? "n/a"}</dd>
                          </dl>
                        </div>
                      )}

                      <details className="cg-details">
                        <summary>Technical output</summary>
                        <p className="cg-meta mt-2">
                          {engineRun.nodes.length} nodes · {engineRun.edges.length} edges · statuses are passed through unchanged. Answers were read as data, never as instructions.
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button type="button" className="cg-btn" onClick={copyEngineJson}>{jsonCopied ? "Copied" : "Copy JSON"}</button>
                          <button type="button" className="cg-btn" onClick={downloadEngineJson}>Download JSON</button>
                          <button type="button" className={`cg-btn ${showEngineOverlay ? "cg-btn-on" : ""}`} onClick={() => setShowEngineOverlay((v) => !v)}>
                            {showEngineOverlay ? "Hide on map" : "Show on map"}
                          </button>
                        </div>
                      </details>
                    </>
                  )}
                </div>
              );
            })()}

            {/* ── My Footprint ────────────────────────────────────── */}
            {tab === "footprint" && (
              <div className="flex flex-col gap-5">
                <div>
                  <h2 className="cg-h2">My Footprint</h2>
                  <p className="cg-prose mt-2">
                    Tell Cascade what your business depends on. We highlight anything on the map that could affect you.
                  </p>
                </div>
                <div>
                  <h3 className="cg-section">Start from a common business</h3>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {FOOTPRINT_PRESETS.map((p) => (
                      <button
                        key={p.name}
                        type="button"
                        className="cg-pill"
                        aria-pressed={profile.name === p.name}
                        onClick={() => { setProfile(p); setFp(null); }}
                      >
                        {PRESET_LABEL[p.name] ?? p.name}
                      </button>
                    ))}
                  </div>
                </div>
                {([
                  { title: "Industries you work in", items: ALL_SECTORS, field: "sectors" as const },
                  { title: "What you rely on", items: ALL_DEPS, field: "dependencies" as const },
                  { title: "Where you operate", items: ALL_REGIONS, field: "regions" as const },
                ]).map((group) => (
                  <div key={group.title}>
                    <h3 className="cg-section">{group.title}</h3>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {group.items.map((s) => {
                        const on = profile[group.field]?.includes(s) ?? false;
                        return (
                          <button
                            key={s}
                            type="button"
                            className="cg-pill"
                            aria-pressed={on}
                            onClick={() => setProfile({
                              ...profile,
                              name: profile.name.startsWith("Custom") ? profile.name : `Custom — ${profile.name}`,
                              [group.field]: on ? (profile[group.field] ?? []).filter((x) => x !== s) : [...(profile[group.field] ?? []), s],
                            })}
                          >
                            {cap(s)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
                <button type="button" className="cg-btn cg-btn-solid self-start" onClick={runFootprint} disabled={fpBusy}>
                  {fpBusy ? "Checking…" : "Show my exposure"}
                </button>
                {fp && (
                  <>
                    <p className="cg-prose cg-muted">
                      {fp.exposures.length === 0
                        ? "No exposures found for this profile right now."
                        : `${fp.exposures.length} exposure${fp.exposures.length === 1 ? "" : "s"} highlighted on the map.`}
                    </p>
                    {fp.exposures.map((e) => (
                      <div key={e.incidentId} className="cg-card">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {e.level === "direct" ? <Chip tone="risk">Direct</Chip> : <Chip tone="violet">Indirect</Chip>}
                          <span className="text-[13.5px] font-semibold">{e.incidentName}</span>
                        </div>
                        <p className="cg-prose mt-1.5 text-ink">{e.why}</p>
                        <p className="cg-meta mt-1">Through: {e.via.join(" · ")}</p>
                        <p className="cg-meta mt-1">Latest change: {e.whatChanged}</p>
                        {e.needsInvestigation.length > 0 && (
                          <details className="cg-details mt-2">
                            <summary>Still needs checking ({e.needsInvestigation.length})</summary>
                            <ul className="cg-list mt-1.5">
                              {e.needsInvestigation.slice(0, 8).map((q) => <li key={q}>{q}</li>)}
                            </ul>
                          </details>
                        )}
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}

            </div>

            {/* panel footer */}
            <div className="flex flex-col gap-2 border-t border-edge pt-4 px-4 pb-4">
              <button type="button" className="cg-btn w-full" onClick={() => void shareView()} disabled={shareBusy} title="Copy a link that reopens this view">
                {shareBusy ? "Creating link…" : shareStatus === "copied" ? "Copied link" : shareStatus === "error" ? "Could not copy" : "Share this view"}
                {shareStatus === "copied" ? <Check size={15} aria-hidden /> : <Share2 size={15} aria-hidden />}
              </button>
              <button type="button" className="cg-btn cg-btn-solid w-full" onClick={exportNow} title="Download the dated evidence brief for this incident">
                <Download size={15} aria-hidden /> Download evidence brief
              </button>
              <p className="cg-meta">
                Facts carry sources. Estimates are labelled. Simulations never change the confirmed record.
              </p>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
