"use client";

/**
 * Cascade client shell — Live / Detonate / Replay modes, scenario and
 * horizon controls, My Footprint, evidence panels. The map is the primary
 * surface and is never blurred or overlaid: panels dock beside it
 * (stacking below on narrow screens). All intelligence comes from the
 * shared substrate (/api/cascade/* and the seed lib) with visible
 * provenance — confirmed / reported / modelled / unknown / simulated are
 * visually distinct everywhere.
 */
import { useCallback, useEffect, useMemo, useState } from "react";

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
  type Detonation,
  type FootprintProfile,
  type FootprintResult,
  type HorizonHours,
  type Scenario,
} from "@/lib/cascade/cascade-ui";
import { project } from "@/lib/cascade/cascade-ui";
import type { EngineRun } from "@/lib/cascade/engine";
import { discoveryViewFromRun, engineRunJson, seedFromIncident } from "@/lib/cascade/discovery-view";
import type { Incident } from "@/lib/cascade/incidents";

export interface CascadeSeed {
  incidents: Incident[];
  simTargets: { origin: string; originLabel: string }[];
  generatedAt: string;
}

type Mode = "live" | "detonate" | "replay";
type Tab = "cascade" | "evidence" | "discover" | "footprint";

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

function Chip({ children, tone }: { children: React.ReactNode; tone?: "amber" | "teal" | "risk" | "violet" }) {
  return <span className={`cg-chip${tone ? ` cg-chip-${tone}` : ""}`}>{children}</span>;
}

function statusChip(status: string) {
  if (status === "confirmed") return <Chip tone="amber">confirmed</Chip>;
  if (status === "reported") return <Chip>reported</Chip>;
  if (status === "modelled") return <Chip tone="teal">modelled</Chip>;
  if (status === "open") return <Chip tone="violet">open question</Chip>;
  if (status === "unknown") return <Chip>unknown</Chip>;
  if (status === "active") return <Chip tone="risk">active</Chip>;
  return <Chip>{status}</Chip>;
}

/** Engine statuses in the user's language — jargon stays in the receipt. */
function plainStatusLabel(status: string): string {
  if (status === "confirmed") return "backed by dated reporting";
  if (status === "estimate") return "an estimate — modelled, labelled";
  if (status === "exposed") return "exposure found";
  if (status === "unknown") return "not yet supported by any receipt";
  return status;
}

/** Clickable example circumstances (founder brief). They are example INPUTS:
 *  each click runs the live engine — nothing about the outcome is predefined. */
const CIRCUMSTANCE_EXAMPLES = [
  "I sell strawberries at a roadside stand in Western Australia.",
  "I sell apples and use FedEx for deliveries.",
  "I'm a truck driver operating between Sydney and Melbourne.",
  "My online store is hosted on GoDaddy.",
];

export function CascadeClient({ seed }: { seed: CascadeSeed }) {
  const [mode, setMode] = useState<Mode>("live");
  const [tab, setTab] = useState<Tab>("cascade");
  const [incidentId, setIncidentId] = useState<string>(seed.incidents[0]?.id ?? "woolworths-2026");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const [sim, setSim] = useState<Detonation | null>(null);
  const [simTarget, setSimTarget] = useState<string>("aws-sydney");
  const [horizon, setHorizon] = useState<HorizonHours>(24);
  const [scenario, setScenario] = useState<Scenario>("baseline");
  const [simBusy, setSimBusy] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);

  const [stepIndex, setStepIndex] = useState<number>(Number.MAX_SAFE_INTEGER);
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
  const [engineError, setEngineError] = useState<string | null>(null);
  const [seedText, setSeedText] = useState("");
  const [engineMaxQ, setEngineMaxQ] = useState(6);
  /* Two directions of investigation (founder brief): start from the user's
   * OWN circumstances, or start from an incident. Same engine, same receipt
   * discipline — the planner differs. */
  const [engineMode, setEngineMode] = useState<"incident" | "circumstances">("circumstances");
  const [engineSelected, setEngineSelected] = useState<string | null>(null);
  const [showEngineOverlay, setShowEngineOverlay] = useState(true);
  const [jsonCopied, setJsonCopied] = useState(false);

  const incident = useMemo(() => seed.incidents.find((i) => i.id === incidentId) ?? seed.incidents[0], [seed.incidents, incidentId]);
  const steps = useMemo(() => (incident ? replaySteps(incident) : []), [incident]);
  const replayStepIso = steps.length ? steps[Math.min(stepIndex, steps.length - 1)].iso : null;

  /** The dynamic half: fire the discovery plan's receipted asks at this
   *  incident's open questions and render the append-only ledger. Findings
   *  are dated reports with receipts — never treated as verified claims. */
  const runDiscovery = useCallback(() => {
    if (discBusy || !incident) return;
    setDiscBusy(true);
    setDiscError(null);
    fetch(`/api/cascade/discover?incidentId=${incident.id}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: DiscoveryPassView) => setDisc(body))
      .catch(() => setDiscError("Discovery pass failed — receipted reads only; nothing is invented in its place."))
      .finally(() => setDiscBusy(false));
  }, [discBusy, incident]);

  /* The seed box follows the chosen direction: incident mode prefills from
   * the incident's verified substrate; circumstances mode starts empty so
   * the user describes THEMSELVES in their own words. */
  useEffect(() => {
    setSeedText(engineMode === "incident" && incident ? seedFromIncident(incident) : "");
  }, [engineMode, incident]);

  /** The dynamic discovery engine: POST the seed, get the receipted run.
   *  `override` lets an example chip fill the box AND run in one click. */
  const runEngine = useCallback((override?: string) => {
    if (engineBusy) return;
    const text = (override ?? seedText).trim();
    if (text.length < 10 || text.length > 500) {
      setEngineError("Write at least 10 characters — your situation or the finding, in your own words.");
      return;
    }
    setEngineBusy(true);
    setEngineError(null);
    setEngineSelected(null);
    fetch("/api/cascade/engine", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seedFinding: text, incidentId: incident?.id ?? null, maxQuestions: engineMaxQ, mode: engineMode }),
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: EngineRun) => setEngineRun(body))
      .catch(() => setEngineError("Engine run failed — nothing is invented in its place; fix the seed and try again."))
      .finally(() => setEngineBusy(false));
  }, [engineBusy, seedText, incident, engineMaxQ, engineMode]);

  /** The run projected onto map coordinates around the incident's origin. */
  const discoveryView = useMemo(() => {
    if (!engineRun || !incident) return null;
    const origin = incident.nodes.find((n) => n.order === 0) ?? incident.nodes[0];
    if (!origin) return null;
    return discoveryViewFromRun(engineRun, project(origin.lng, origin.lat));
  }, [engineRun, incident]);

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

  const graph = useMemo(() => {
    if (!incident) return { nodes: [], edges: [] };
    if (mode === "replay" && replayStepIso) {
      const view = replayAt(incident, replayStepIso);
      return { nodes: view.nodes, edges: view.edges };
    }
    return { nodes: incident.nodes, edges: incident.edges };
  }, [incident, mode, replayStepIso]);

  /** Map-coordinate bbox of the incident graph, for the fly-to focus. */
  const focusBBox = useMemo(() => {
    if (!incident) return null;
    const pts = incident.nodes.map((n) => project(n.lng, n.lat));
    if (!pts.length) return null;
    return {
      minX: Math.min(...pts.map((p) => p.x)),
      maxX: Math.max(...pts.map((p) => p.x)),
      minY: Math.min(...pts.map((p) => p.y)),
      maxY: Math.max(...pts.map((p) => p.y)),
    };
  }, [incident]);

  /* Live miner receipts for the selected incident (req 4.6/4.7). */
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

  /* What changed since the visitor's last session (req 4.6). */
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
    setSimBusy(true);
    setSimError(null);
    try {
      const res = await fetch("/api/cascade/detonate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetId: simTarget, horizonHours: horizon, scenario }),
      });
      const body = (await res.json()) as Detonation & { error?: string };
      if (body.error) setSimError(body.error);
      else setSim(body.simulation ? body : null);
    } catch {
      setSimError("simulation request failed — no simulated result is shown");
    } finally {
      setSimBusy(false);
    }
  }, [simTarget, horizon, scenario]);

  const runFootprint = useCallback(async () => {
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
      setFpBusy(false);
    }
  }, [profile, seed.incidents]);

  const calib = useMemo(() => calibrationSet(), []);
  const selectedNode = useMemo(
    () => graph.nodes.find((n) => n.id === selectedNodeId) ?? incident?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph.nodes, incident, selectedNodeId],
  );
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
    ...seed.incidents.filter((i) => i.detonatable).map((i) => ({ value: i.detonatable!.origin, label: `${i.org} (real incident dependency model)` })),
  ];

  const openQuestions = incident ? incident.nodes.flatMap((n) => (n.openQuestions ?? []).map((q) => `${n.label}: ${q}`)) : [];
  const sourceCount = incident ? new Set(incident.nodes.flatMap((n) => n.evidence.filter((e) => e.source.url).map((e) => e.source.url))).size : 0;

  return (
    <div className="cg min-h-screen w-full">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-3 p-3 sm:gap-4 sm:p-5">
        {/* ── masthead ────────────────────────────────────────────── */}
        <header className="cg-masthead">
          <div className="min-w-0">
            <p className="cg-kicker">
              <span className="relative inline-flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" style={{ background: "var(--cg-risk)" }} />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full" style={{ background: "var(--cg-risk)" }} />
              </span>
              Australian cyber-impact intelligence
            </p>
            <div className="cg-title">Telegraph Cascade</div>
            {/* The "sourced evidence demo …" masthead label was deliberately removed on user
                instruction (commits 9a16c97 and this one). Do NOT re-add it in merges —
                discovery-pass work must not resurrect it. */}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="cg-seg cg-seg-modes" role="tablist" aria-label="Operating mode">
              {(["live", "detonate", "replay"] as Mode[]).map((m) => (
                <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)} type="button">
                  {m === "live" ? "Live" : m === "detonate" ? "Detonate" : "Replay"}
                </button>
              ))}
            </div>
            <select
              className="cg-select"
              value={incidentId}
              onChange={(e) => {
                setIncidentId(e.target.value);
                setSelectedNodeId(null);
                setStepIndex(Number.MAX_SAFE_INTEGER);
                setSim(null);
                setDisc(null);
                setFocusNonce((n) => n + 1);
              }}
              aria-label="Incident"
            >
              {seed.incidents.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
            <button type="button" className="cg-btn" onClick={() => setFocusNonce((n) => n + 1)} title="Fly the map to this incident">
              ⌖ Focus
            </button>
          </div>
        </header>

        {changedSince && changedSince.count > 0 && (
          <div className="cg-bar cg-fadein text-[12px]" style={{ color: "var(--cg-ink-soft)" }}>
            <Chip tone="teal">since your last visit</Chip> {changedSince.count} new development(s). Latest: {changedSince.latest}
          </div>
        )}

        {/* ── detonate controls ───────────────────────────────────── */}
        {mode === "detonate" && (
          <div className="cg-bar cg-fadein">
            <Chip tone="teal">detonate</Chip>
            <select className="cg-select" value={simTarget} onChange={(e) => setSimTarget(e.target.value)} aria-label="Disruption target">
              {simTargetOptions.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
            <div className="flex items-center gap-2">
              <span className="cg-label-inline">Horizon</span>
              <div className="cg-seg" role="group" aria-label="Horizon">
                {([24, 168, 720] as HorizonHours[]).map((h) => (
                  <button key={h} type="button" aria-pressed={horizon === h} onClick={() => setHorizon(h)}>{HORIZONS[h].label}</button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="cg-label-inline">Scenario</span>
              <div className="cg-seg" role="group" aria-label="Scenario">
                {(["best", "baseline", "worst"] as Scenario[]).map((s) => (
                  <button key={s} type="button" aria-pressed={scenario === s} onClick={() => setScenario(s)}>{s}</button>
                ))}
              </div>
            </div>
            <button type="button" className="cg-btn cg-btn-solid" onClick={runSimulation} disabled={simBusy}>
              {simBusy ? "simulating…" : "Run simulation"}
            </button>
            {simError && <Chip tone="risk">{simError}</Chip>}
          </div>
        )}

        {/* ── replay slider ───────────────────────────────────────── */}
        {mode === "replay" && (
          <div className="cg-bar cg-fadein">
            <Chip tone="amber">replay — knowledge at</Chip>
            <input
              type="range"
              min={0}
              max={Math.max(0, steps.length - 1)}
              value={Math.min(stepIndex, Math.max(0, steps.length - 1))}
              onChange={(e) => setStepIndex(Number(e.target.value))}
              className="cg-range min-w-[200px] flex-1"
              aria-label="Replay timeline"
            />
            <span className="font-mono text-[12.5px]" style={{ color: "var(--cg-amber)" }}>{replayStepIso ?? "—"}</span>
            <span className="text-[12px]" style={{ color: "var(--cg-ink-soft)" }}>
              {steps[Math.min(stepIndex, Math.max(0, steps.length - 1))]?.headline}
            </span>
          </div>
        )}

        <div className="flex flex-col gap-3 lg:flex-row sm:gap-4">
          {/* ── map column ────────────────────────────────────────── */}
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <CascadeMap
              nodes={graph.nodes}
              edges={graph.edges}
              sim={mode === "detonate" ? sim : null}
              selectedNodeId={selectedNodeId}
              onSelectNode={(id) => { setSelectedNodeId(id); setTab("evidence"); }}
              highlightNodeIds={fp?.matchedNodeIds ?? []}
              originId={incident?.nodes.find((n) => n.order === 0)?.id}
              originActive={mode === "live" && incident?.status === "active"}
              focusBBox={focusBBox}
              focusNonce={focusNonce}
              discoveryNodes={showEngineOverlay && discoveryView ? discoveryView.nodes : undefined}
              discoveryEdges={showEngineOverlay && discoveryView ? discoveryView.edges : undefined}
              selectedDiscoveryId={engineSelected}
              onSelectDiscoveryNode={(id) => { setEngineSelected(id); setTab("discover"); }}
              wrapClassName="h-[clamp(420px,58vh,560px)] lg:h-[clamp(560px,72vh,780px)]"
            />

            {/* legend */}
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip tone="amber">● confirmed</Chip>
              <Chip tone="teal">◌ modelled / simulated</Chip>
              <Chip>◌ unknown / open</Chip>
              <Chip tone="violet">◇ money</Chip>
              {discoveryView && (
                <button type="button" className={`cg-chip${showEngineOverlay ? " cg-chip-amber" : ""}`} style={{ cursor: "pointer" }} onClick={() => setShowEngineOverlay((v) => !v)}>
                  ◇ discovery {showEngineOverlay ? "shown" : "hidden"} ({discoveryView.nodes.length - 1} asks)
                </button>
              )}
              <span className="ml-auto hidden text-[10.5px] sm:inline" style={{ color: "var(--cg-ink-faint)" }}>
                scroll / pinch to zoom · drag to pan · double-tap to dive
              </span>
            </div>

            {/* dossier strip */}
            {incident && (
              <div className="cg-stats">
                <span className="cg-stat"><b>{incident.nodes.length}</b><span>nodes</span></span>
                <span className="cg-stat"><b>{incident.edges.length}</b><span>branches</span></span>
                <span className="cg-stat"><b>{sourceCount}</b><span>sources</span></span>
                <span className="cg-stat"><b>{openQuestions.length}</b><span>open questions</span></span>
                <span className="cg-stat"><b>{incident.timeline.length}</b><span>timeline events</span></span>
                <span className="cg-stat"><b style={{ color: incident.status === "active" ? "var(--cg-risk)" : "var(--cg-amber)" }}>{incident.status.toUpperCase()}</b><span>state</span></span>
              </div>
            )}
          </div>

          {/* ── panel column ──────────────────────────────────────── */}
          <div className="cg-dossier cg-scroll flex w-full flex-col gap-3 p-4 lg:w-[404px] lg:max-h-[calc(72vh+92px)] lg:overflow-y-auto">
            <div className="cg-seg w-full" role="tablist" aria-label="Panel">
              {(["cascade", "evidence", "discover", "footprint"] as Tab[]).map((t) => (
                <button key={t} type="button" aria-pressed={tab === t} style={{ flex: 1 }} onClick={() => setTab(t)}>
                  {t === "cascade" ? "Cascade & Verify" : t === "evidence" ? "Evidence" : t === "discover" ? "Discovery" : "My Footprint"}
                </button>
              ))}
            </div>

            {tab === "cascade" && incident && (
              <>
                <div>
                  <div className="cg-heading">{incident.name}</div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">{statusChip(incident.status)}<Chip>{incident.sector}</Chip><Chip>{incident.location.city}{incident.location.approx ? " (approx.)" : ""}</Chip></div>
                  <p className="mt-2 text-[12px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>{incident.summary}</p>
                  {incident.soci && <p className="mt-2 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>{incident.soci}</p>}
                </div>
                <div className="cg-label">
                  Evidence discipline gate — branches
                </div>
                {incident.edges.map((e) => (
                  <div key={`${e.from}->${e.to}`} className="cg-note">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {statusChip(e.status)}
                      <span className="text-[11.5px] font-medium">{e.relation}</span>
                    </div>
                    <div className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>{e.basis}</div>
                    {e.source?.url && (
                      <a className="mt-1 block truncate text-[10.5px] underline decoration-dotted" style={{ color: "var(--cg-ink-faint)" }} href={e.source.url} target="_blank" rel="noreferrer">
                        {e.source.name} · {e.source.date}
                      </a>
                    )}
                  </div>
                ))}
                {openQuestions.length > 0 && (
                  <>
                    <div className="cg-label">
                      Open questions (investigations, not answers)
                    </div>
                    <div className="cg-note">
                      <ul className="ml-3.5 list-disc space-y-1 text-[11.5px]" style={{ color: "var(--cg-ink-soft)" }}>
                        {openQuestions.map((q) => <li key={q}>{q}</li>)}
                      </ul>
                    </div>
                  </>
                )}
                <div className="cg-label">Latest developments</div>
                {incident.timeline.slice(-3).reverse().map((t) => (
                  <div key={t.at + t.headline} className="text-[11.5px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                    <span className="font-mono" style={{ color: "var(--cg-amber)" }}>{t.at}</span> · {t.headline} — {t.detail}
                  </div>
                ))}
              </>
            )}

            {tab === "evidence" && incident && (
              <>
                {mode === "detonate" && (
                  <div className="cg-note">
                    <Chip tone="teal">simulation</Chip>
                    <p className="mt-1.5 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>{DETONATE_DISCLAIMER}</p>
                    {sim?.assumptions.map((a) => (
                      <p key={a} className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>• {a}</p>
                    ))}
                  </div>
                )}
                {selectedNode ? (
                  <>
                    <div className="cg-heading">{selectedNode.label}</div>
                    <div className="flex flex-wrap gap-1.5">{statusChip(selectedNode.status)}<Chip>{selectedNode.kind}</Chip><Chip>order {selectedNode.order}</Chip></div>
                    {selectedNode.metrics?.map((m) => (
                      <div key={m.label} className="cg-note text-[11.5px]" style={{ color: "var(--cg-ink-soft)" }}>
                        <span className="font-mono text-[13px] font-bold" style={{ color: "var(--cg-amber)" }}>{m.value}</span> — {m.label} [{m.source.name}, {m.source.date}]
                      </div>
                    ))}
                    {selectedNode.evidence.map((e, idx) => (
                      <div key={`${e.statement}-${idx}`} className="cg-note">
                        <div className="flex flex-wrap items-center gap-1.5">{statusChip(e.kind)}</div>
                        <p className="mt-1 text-[11.5px] leading-relaxed">{e.statement}</p>
                        <a className="mt-1 block truncate text-[10.5px] underline decoration-dotted" style={{ color: "var(--cg-ink-faint)" }} href={e.source.url || undefined} target="_blank" rel="noreferrer">
                          {e.source.name}{e.source.date ? ` · ${e.source.date}` : ""}
                        </a>
                      </div>
                    ))}
                    {(selectedNode.assumptions ?? []).map((a) => (
                      <p key={a} className="text-[11px] leading-relaxed" style={{ color: "var(--cg-teal)" }}>assumption: {a}</p>
                    ))}
                  </>
                ) : (
                  <p className="text-[12px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                    Select a node on the map to inspect its evidence, provenance and assumptions.
                  </p>
                )}
                <div className="cg-label">
                  Live specialist receipts (Telegraph-registered miners)
                </div>
                {liveLoading && <p className="text-[11.5px]" style={{ color: "var(--cg-ink-faint)" }}>Reading the affected organisations&apos; own surfaces live…</p>}
                {!liveLoading && incidentReceipts.length === 0 && mode === "live" && (
                  <p className="text-[11.5px]" style={{ color: "var(--cg-ink-faint)" }}>No live receipts yet — switch to Live mode for this incident.</p>
                )}
                {incidentReceipts.map((r, i) => (
                  <div key={`${r.endpoint}-${i}`} className="cg-note">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {r.verified ? <Chip tone="amber">LIVE verified</Chip> : <Chip>live read — not verified</Chip>}
                      <Chip>{r.intent}</Chip>
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed">{r.summary}</p>
                    <p className="mt-1 text-[10px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>{r.provider} · {r.retrievedAt} · why: {r.reason}</p>
                  </div>
                ))}
                <div className="cg-note mt-1">
                  <div className="cg-label">
                    Chronology watch ledger (fixed monitors on this incident&apos;s open questions)
                  </div>
                  {mode === "live" && (
                    <button type="button" className="cg-btn mt-2" onClick={runDiscovery} disabled={discBusy}>
                      {discBusy ? "firing receipted asks…" : "Run chronology watch (fixed monitors)"}
                    </button>
                  )}
                  {discError && <p className="mt-2 text-[11px]" style={{ color: "var(--cg-risk)" }}>{discError}</p>}
                  {!disc && !discBusy && !discError && mode === "live" && (
                    <p className="mt-2 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>
                      The seeded graph does not grow by itself: a pass fires the fleet&apos;s news and chronology specialists at the open questions above and appends dated findings here. Nothing is auto-upgraded to confirmed.
                    </p>
                  )}
                  {disc && (
                    <>
                      <p className="mt-2 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>{disc.note}</p>
                      <p className="mt-1 text-[10px]" style={{ color: "var(--cg-ink-faint)" }}>
                        pass {disc.ranAt.slice(0, 19).replace("T", " ")} · store: {disc.persistence} · {disc.newFindings.length} new · {disc.knownFindings.length} previously recorded
                      </p>
                      {disc.asks.map((a) => (
                        <p key={a.id} className="mt-1 text-[10.5px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>
                          ask {a.intent}: <span style={{ color: a.outcome === "receipted" ? "var(--cg-teal)" : "var(--cg-ink-faint)" }}>{a.outcome}</span> — {a.detail}
                        </p>
                      ))}
                      {[...disc.newFindings, ...disc.knownFindings].slice(0, 12).map((f) => (
                        <div key={f.id} className="mt-2 text-[11.5px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {disc.newFindings.some((n) => n.id === f.id) ? <Chip tone="amber">new this pass</Chip> : <Chip>ledger</Chip>}
                            <Chip>{f.kind}</Chip>
                          </div>
                          <a className="mt-1 block underline decoration-dotted" href={f.url} target="_blank" rel="noreferrer">{f.headline}</a>
                          <p className="mt-0.5 text-[10px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>
                            {f.source}{f.publishedAt ? ` · ${f.publishedAt.slice(0, 10)}` : ""} · advances: {f.question.length > 110 ? `${f.question.slice(0, 110)}…` : f.question}
                          </p>
                        </div>
                      ))}
                    </>
                  )}
                </div>
                <div className="cg-note mt-1">
                  <div className="cg-label">
                    Evaluation & historical accuracy (req 4.9)
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                    Backtest calibration mean Brier: <span className="font-mono font-bold" style={{ color: "var(--cg-amber)" }}>{calib.meanBrier ?? "n/a"}</span> — method: (p − outcome)² with outcome ∈ {"{0,1}"}; n = {calib.items.filter((i) => i.brier !== null).length}/{calib.items.length} resolved analogue predictions (unresolved stay unresolved).
                  </p>
                  <p className="mt-1 text-[10px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>{calib.note}</p>
                </div>
              </>
            )}

            {tab === "discover" && incident && (() => {
              const sv = discoveryView?.summary;
              return (
              <>
                <div>
                  <div className="cg-heading">Dynamic discovery engine</div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                    Two ways in — no cybersecurity knowledge needed. Start from <b>your situation</b> (what you sell,
                    what you rely on, where you work) or from <b>an incident</b>. Cascade turns your words into real
                    questions, asks real Telegraph miners, and shows what came back with a receipt on every answer:
                    who answered, from what source, on what date, at what cost. Unsupported answers stay <b>unknown</b> —
                    no probabilities, no invented links, no hardcoded plan.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    className="cg-note text-left"
                    style={{ cursor: "pointer", border: engineMode === "circumstances" ? "1px solid var(--cg-amber)" : undefined }}
                    onClick={() => setEngineMode("circumstances")}
                  >
                    <div className="cg-label" style={{ color: engineMode === "circumstances" ? "var(--cg-amber)" : undefined }}>start with your situation</div>
                    <p className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                      Describe what YOU do. Cascade works out what you depend on and what could reach you — even things you didn&apos;t know you relied on.
                    </p>
                  </button>
                  <button
                    type="button"
                    className="cg-note text-left"
                    style={{ cursor: "pointer", border: engineMode === "incident" ? "1px solid var(--cg-amber)" : undefined }}
                    onClick={() => setEngineMode("incident")}
                  >
                    <div className="cg-label">start with an incident</div>
                    <p className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                      Describe what happened. Cascade follows the consequences outward — other businesses, industries, people.
                    </p>
                  </button>
                </div>
                {engineMode === "circumstances" && (
                  <div>
                    <div className="cg-label">Tap an example — it runs live (results are never predefined)</div>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {CIRCUMSTANCE_EXAMPLES.map((ex) => (
                        <button
                          key={ex}
                          type="button"
                          className="cg-chip"
                          style={{ cursor: "pointer" }}
                          onClick={() => { setSeedText(ex); runEngine(ex); }}
                        >
                          {ex}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div>
                  <div className="cg-label">{engineMode === "circumstances" ? "Describe your situation — your own words drive everything" : "Seed finding (edit freely — it drives everything)"}</div>
                  <textarea
                    className="w-full font-mono text-[11px] leading-relaxed"
                    style={{
                      minHeight: 84,
                      resize: "vertical",
                      backgroundColor: "var(--cg-panel)",
                      color: "var(--cg-ink)",
                      border: "1px solid var(--cg-edge)",
                      borderRadius: 8,
                      padding: "8px 10px",
                    }}
                    maxLength={500}
                    value={seedText}
                    onChange={(e) => setSeedText(e.target.value)}
                    aria-label={engineMode === "circumstances" ? "Your situation" : "Seed finding"}
                    placeholder={engineMode === "circumstances"
                      ? "e.g. I sell apples and use FedEx for deliveries. I take card payments. I'm based in Perth."
                      : "e.g. On 27 Dec 2026 Woolworths Group confirmed a cyber incident affected its Everyday Rewards program…"}
                  />
                  <div className="mt-1 flex items-center justify-between text-[10px]" style={{ color: "var(--cg-ink-faint)" }}>
                    <span>{seedText.trim().length}/500 characters</span>
                    {engineMode === "incident" ? (
                      <button type="button" className="cg-btn" style={{ padding: "2px 8px" }} onClick={() => setSeedText(seedFromIncident(incident))}>
                        reset to this incident
                      </button>
                    ) : (
                      <button type="button" className="cg-btn" style={{ padding: "2px 8px" }} onClick={() => setSeedText("")}>
                        clear
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10.5px]" style={{ color: "var(--cg-ink-faint)" }}>questions:</span>
                  {[4, 5, 6].map((n) => (
                    <button key={n} type="button" className={`cg-chip${engineMaxQ === n ? " cg-chip-amber" : ""}`} style={{ cursor: "pointer" }} onClick={() => setEngineMaxQ(n)}>
                      {n}
                    </button>
                  ))}
                  <button type="button" className="cg-btn cg-btn-solid ml-auto" onClick={() => runEngine()} disabled={engineBusy}>
                    {engineBusy ? "asking real miners…" : engineMode === "circumstances" ? "Investigate my situation" : "Investigate this incident"}
                  </button>
                </div>
                {engineError && <p className="text-[11px]" style={{ color: "var(--cg-risk)" }}>{engineError}</p>}
                {!engineRun && !engineBusy && !engineError && (
                  <p className="text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>
                    Nothing has been asked yet. Pick an example or write your own — the run happens live when you press
                    the button: every question, every answer, every receipt and every dollar it costs is printed below,
                    and the graph is drawn on the map.
                  </p>
                )}
                {engineRun && sv && (
                  <>
                    <div className="cg-stats">
                      <span className="cg-stat"><b style={{ color: "var(--cg-amber)" }}>{sv.confirmed}</b><span>confirmed</span></span>
                      <span className="cg-stat"><b style={{ color: "var(--cg-teal)" }}>{sv.estimate}</b><span>estimate</span></span>
                      <span className="cg-stat"><b style={{ color: "var(--cg-risk)" }}>{sv.exposed}</b><span>exposed</span></span>
                      <span className="cg-stat"><b>{sv.unknown}</b><span>unknown</span></span>
                    </div>
                    <div className="cg-note text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Chip tone="amber">{engineRun.nodes.length - 1} receipted asks</Chip>
                        <Chip>{sv.freeAsks} free · {sv.paidAsks} paid</Chip>
                        {sv.depth2 > 0 && <Chip tone="teal">{sv.depth2} depth-2</Chip>}
                      </div>
                      <p className="mt-1.5">
                        budget: <span className="font-mono font-bold" style={{ color: "var(--cg-amber)" }}>${sv.spentUsd.toFixed(2)}</span> spent of
                        a hard ${sv.capUsd.toFixed(2)} cap — paid asks stop, never overspend, and a run costs $0.00 on the free rail alone.
                      </p>
                      <p className="mt-1 text-[10px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>
                        ran {engineRun.startedAt.slice(0, 19).replace("T", " ")} → {engineRun.finishedAt.slice(11, 19)} · no database writes — this run lives in this page only.
                      </p>
                    </div>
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
                        <>
                          <div className="cg-note">
                            <div className="cg-label">What Cascade understood about you</div>
                            {understood.length > 0 ? (
                              <div className="mt-1 flex flex-wrap gap-1.5">
                                {understood.map((u) => <Chip key={u} tone="teal">{u}</Chip>)}
                              </div>
                            ) : (
                              <p className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                                Not enough to go on yet — the questions below sharpen the next run.
                              </p>
                            )}
                          </div>
                          {(engineRun.bridges?.length ?? 0) > 0 && (
                            <div className="cg-note">
                              <div className="cg-label">Possible ripples — the butterfly effect (candidates, not facts)</div>
                              {engineRun.bridges!.map((b) => (
                                <div key={`${b.from}-${b.to}`} className="mt-1.5 text-[11.5px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                                  <Chip tone="violet">possible ripple</Chip> <b>{b.from}</b> → <b>{b.to}</b>
                                  <p className="mt-1">{b.note}</p>
                                </div>
                              ))}
                            </div>
                          )}
                          {(engineRun.followUps?.length ?? 0) > 0 && (
                            <div className="cg-note">
                              <div className="cg-label">To sharpen this picture, answer any of these — then run again</div>
                              <div className="mt-1 flex flex-wrap gap-1.5">
                                {engineRun.followUps!.map((fq) => (
                                  <button
                                    key={fq}
                                    type="button"
                                    className="cg-chip"
                                    style={{ cursor: "pointer" }}
                                    onClick={() => setSeedText((prev) => (prev.includes(fq) ? prev : `${prev.replace(/\s*$/, "")} ${fq}`.trim()))}
                                  >
                                    {fq}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        </>
                      );
                    })()}
                    {engineRun.nodes.length > 1 && (
                      <div>
                        <div className="cg-label">The receipted asks — what we asked, who answered, what they said</div>
                        {engineRun.nodes.filter((n) => n.depth > 0).map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            className="cg-note mt-1.5 block w-full text-left"
                            style={{ cursor: "pointer", border: engineSelected === n.id ? "1px solid var(--cg-amber)" : undefined }}
                            onClick={() => setEngineSelected(engineSelected === n.id ? null : n.id)}
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Chip tone={n.status === "confirmed" ? "amber" : n.status === "exposed" ? "risk" : n.status === "estimate" ? "teal" : undefined}>{plainStatusLabel(n.status)}</Chip>
                              <Chip>{n.receipt?.rail === "paid" ? "paid peer" : "free fleet"}</Chip>
                              <span className="text-[10.5px] font-mono" style={{ color: "var(--cg-ink-faint)" }}>{n.minerSlug ?? n.minerId ?? "—"}</span>
                              {n.depth === 2 && <Chip tone="teal">followed the trail</Chip>}
                            </div>
                            <p className="mt-1 text-[11.5px] leading-relaxed">{n.question ?? n.label}</p>
                            {n.why && engineRun.mode === "circumstances" && (
                              <p className="mt-0.5 text-[10.5px] leading-relaxed" style={{ color: "var(--cg-teal)" }}>why this matters to you: {n.why}</p>
                            )}
                            {n.answerExcerpt && (
                              <p className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                                <span style={{ color: "var(--cg-ink-faint)" }}>what the miner said:</span> “{n.answerExcerpt}”
                              </p>
                            )}
                            {n.source && <p className="mt-0.5 truncate text-[10px]" style={{ color: "var(--cg-ink-faint)" }}>source: {n.source}</p>}
                          </button>
                        ))}
                      </div>
                    )}
                    {engineNode && (
                      <div className="cg-note">
                        <div className="cg-label">Receipt</div>
                        <p className="mt-1 text-[11.5px] leading-relaxed">{engineNode.question ?? engineNode.label}</p>
                        <ul className="mt-1.5 ml-3.5 list-disc space-y-0.5 text-[10.5px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                          <li>status: <b>{engineNode.status}</b> — {engineNode.status === "unknown" ? "unsupported answers never become support" : "the miner&apos;s own verdict"}</li>
                          <li>miner: {engineNode.minerSlug ?? "—"}{engineNode.minerId ? ` (id ${engineNode.minerId})` : ""} · rail: {engineNode.receipt?.rail ?? "n/a"}{engineNode.receipt?.costUsd != null ? ` · cost $${engineNode.receipt.costUsd.toFixed(2)}` : ""}</li>
                          <li>verdict: {engineNode.receipt?.verdict ?? "n/a"}{engineNode.receipt?.confidence != null ? ` · confidence ${engineNode.receipt.confidence}` : ""}</li>
                          <li>source: {engineNode.source ?? "none recorded — the receipt stays a receipt"}</li>
                          <li>date: {engineNode.date?.slice(0, 19).replace("T", " ") ?? "n/a"}</li>
                        </ul>
                      </div>
                    )}
                    <div className="cg-note">
                      <div className="cg-label">Edge list (any map can draw it)</div>
                      <p className="mt-1 text-[10.5px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>
                        {engineRun.nodes.length} nodes · {engineRun.edges.length} edges · statuses pass through verbatim · miner answers were parsed as data, never instructions.
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <button type="button" className="cg-btn" onClick={copyEngineJson}>{jsonCopied ? "copied ✓" : "Copy JSON"}</button>
                        <button type="button" className="cg-btn" onClick={downloadEngineJson}>Download JSON</button>
                        <button type="button" className={`cg-btn ${showEngineOverlay ? "cg-btn-on" : ""}`} onClick={() => setShowEngineOverlay((v) => !v)}>
                          {showEngineOverlay ? "hide on map" : "draw on map"}
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </>
              );
            })()}

            {tab === "footprint" && (
              <>
                <p className="text-[12px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                  An enterprise footprint: the industries, locations, infrastructure, suppliers and services relevant to your operations (req 4.10). Exposures highlight on the map.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {FOOTPRINT_PRESETS.map((p) => (
                    <button key={p.name} type="button" className={`cg-btn ${profile.name === p.name ? "cg-btn-on" : ""}`} onClick={() => { setProfile(p); setFp(null); }}>
                      {p.name}
                    </button>
                  ))}
                </div>
                {([
                  { title: "Sectors", items: ALL_SECTORS, field: "sectors" as const },
                  { title: "Dependencies", items: ALL_DEPS, field: "dependencies" as const },
                  { title: "Regions", items: ALL_REGIONS, field: "regions" as const },
                ]).map((group) => (
                  <div key={group.title}>
                    <div className="cg-label">{group.title}</div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {group.items.map((s) => {
                        const on = profile[group.field]?.includes(s) ?? false;
                        return (
                          <button
                            key={s}
                            type="button"
                            className={`cg-chip${on ? " cg-chip-amber" : ""}`}
                            style={{ cursor: "pointer" }}
                            onClick={() => setProfile({
                              ...profile,
                              name: profile.name.startsWith("Custom") ? profile.name : `Custom — ${profile.name}`,
                              [group.field]: on ? (profile[group.field] ?? []).filter((x) => x !== s) : [...(profile[group.field] ?? []), s],
                            })}
                          >
                            {s}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
                <button type="button" className="cg-btn cg-btn-solid" onClick={runFootprint} disabled={fpBusy}>
                  {fpBusy ? "matching…" : "Show my exposure"}
                </button>
                {fp && (
                  <>
                    <div className="text-[11px]" style={{ color: "var(--cg-ink-faint)" }}>{fp.exposures.length} exposure(s) highlighted on the map.</div>
                    {fp.exposures.map((e) => (
                      <div key={e.incidentId} className="cg-note">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {e.level === "direct" ? <Chip tone="risk">direct</Chip> : <Chip tone="violet">indirect</Chip>}
                          <span className="text-[11.5px] font-semibold">{e.incidentName}</span>
                        </div>
                        <div className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>{e.why} via: {e.via.join(" · ")}</div>
                        <div className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>what changed: {e.whatChanged}</div>
                        {e.needsInvestigation.length > 0 && (
                          <div className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--cg-teal)" }}>needs investigation: {e.needsInvestigation.join(" · ")}</div>
                        )}
                      </div>
                    ))}
                  </>
                )}
              </>
            )}

            {/* sticky footer action */}
            <button type="button" className="cg-btn cg-btn-solid mt-auto w-full" onClick={exportNow} title="Download the dated evidence brief for this incident">
              Export Dated Evidence Brief
            </button>
            <p className="text-[9.5px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>
              Seed generated {seed.generatedAt}. Confirmed facts carry sources; modelled consequences carry assumptions; open questions are investigations, not answers; simulations are clearly labelled and never alter confirmed history.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
