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
import type { Incident } from "@/lib/cascade/incidents";

export interface CascadeSeed {
  incidents: Incident[];
  simTargets: { origin: string; originLabel: string }[];
  generatedAt: string;
}

type Mode = "live" | "detonate" | "replay";
type Tab = "cascade" | "evidence" | "footprint";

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

  const incident = useMemo(() => seed.incidents.find((i) => i.id === incidentId) ?? seed.incidents[0], [seed.incidents, incidentId]);
  const steps = useMemo(() => (incident ? replaySteps(incident) : []), [incident]);
  const replayStepIso = steps.length ? steps[Math.min(stepIndex, steps.length - 1)].iso : null;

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
        {/* ── top bar ─────────────────────────────────────────────── */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="flex items-center gap-2.5">
            <span className="relative inline-flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" style={{ background: "var(--cg-risk)" }} />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full" style={{ background: "var(--cg-risk)" }} />
            </span>
            <div className="leading-tight">
              <div className="font-mono text-[13px] font-bold tracking-[0.18em]">TELEGRAPH CASCADE</div>
              <div className="text-[10px] uppercase tracking-[0.22em]" style={{ color: "var(--cg-ink-faint)" }}>
                Australian cyber-impact intelligence
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 lg:ml-auto">
            <div className="cg-seg" role="tablist" aria-label="Operating mode">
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
        </div>

        {changedSince && changedSince.count > 0 && (
          <div className="cg-panel cg-fadein flex flex-wrap items-center gap-2 rounded-xl px-3.5 py-2.5 text-[12px]" style={{ color: "var(--cg-ink-soft)" }}>
            <Chip tone="teal">since your last visit</Chip> {changedSince.count} new development(s). Latest: {changedSince.latest}
          </div>
        )}

        {/* ── detonate controls ───────────────────────────────────── */}
        {mode === "detonate" && (
          <div className="cg-panel cg-fadein flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-3.5 py-2.5">
            <Chip tone="teal">detonate</Chip>
            <select className="cg-select" value={simTarget} onChange={(e) => setSimTarget(e.target.value)} aria-label="Disruption target">
              {simTargetOptions.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] uppercase tracking-wider" style={{ color: "var(--cg-ink-faint)" }}>Horizon</span>
              {([24, 168, 720] as HorizonHours[]).map((h) => (
                <button key={h} type="button" className={`cg-btn ${horizon === h ? "cg-btn-teal-on" : ""}`} onClick={() => setHorizon(h)}>{HORIZONS[h].label}</button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] uppercase tracking-wider" style={{ color: "var(--cg-ink-faint)" }}>Scenario</span>
              {(["best", "baseline", "worst"] as Scenario[]).map((s) => (
                <button key={s} type="button" className={`cg-btn ${scenario === s ? "cg-btn-teal-on" : ""}`} onClick={() => setScenario(s)}>{s}</button>
              ))}
            </div>
            <button type="button" className="cg-btn cg-btn-teal-on" onClick={runSimulation} disabled={simBusy}>
              {simBusy ? "simulating…" : "Run simulation"}
            </button>
            {simError && <Chip tone="risk">{simError}</Chip>}
          </div>
        )}

        {/* ── replay slider ───────────────────────────────────────── */}
        {mode === "replay" && (
          <div className="cg-panel cg-fadein flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-3.5 py-2.5">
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
              wrapClassName="h-[clamp(420px,58vh,560px)] lg:h-[clamp(560px,72vh,780px)]"
            />

            {/* legend */}
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip tone="amber">● confirmed</Chip>
              <Chip tone="teal">◌ modelled / simulated</Chip>
              <Chip>◌ unknown / open</Chip>
              <Chip tone="violet">◇ money</Chip>
              <span className="ml-auto hidden text-[10.5px] sm:inline" style={{ color: "var(--cg-ink-faint)" }}>
                scroll / pinch to zoom · drag to pan · double-tap to dive
              </span>
            </div>

            {/* dossier strip */}
            {incident && (
              <div className="flex flex-wrap gap-2">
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
          <div className="cg-panel cg-scroll flex w-full flex-col gap-3 rounded-2xl p-3.5 lg:w-[400px] lg:max-h-[calc(72vh+92px)] lg:overflow-y-auto">
            <div className="cg-seg w-full" role="tablist" aria-label="Panel">
              {(["cascade", "evidence", "footprint"] as Tab[]).map((t) => (
                <button key={t} type="button" aria-pressed={tab === t} style={{ flex: 1 }} onClick={() => setTab(t)}>
                  {t === "cascade" ? "Cascade & Verify" : t === "evidence" ? "Evidence" : "My Footprint"}
                </button>
              ))}
            </div>

            {tab === "cascade" && incident && (
              <>
                <div>
                  <div className="text-[14px] font-bold leading-snug">{incident.name}</div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">{statusChip(incident.status)}<Chip>{incident.sector}</Chip><Chip>{incident.location.city}</Chip></div>
                  <p className="mt-2 text-[12px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>{incident.summary}</p>
                  {incident.soci && <p className="mt-2 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>{incident.soci}</p>}
                </div>
                <div className="text-[10px] font-semibold uppercase tracking-[0.12em]" style={{ color: "var(--cg-ink-faint)" }}>
                  Evidence discipline gate — branches
                </div>
                {incident.edges.map((e) => (
                  <div key={`${e.from}->${e.to}`} className="cg-panel-2 rounded-xl p-2.5">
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
                    <div className="text-[10px] font-semibold uppercase tracking-[0.12em]" style={{ color: "var(--cg-ink-faint)" }}>
                      Open questions (investigations, not answers)
                    </div>
                    <div className="cg-panel-2 rounded-xl p-2.5">
                      <ul className="ml-3.5 list-disc space-y-1 text-[11.5px]" style={{ color: "var(--cg-ink-soft)" }}>
                        {openQuestions.map((q) => <li key={q}>{q}</li>)}
                      </ul>
                    </div>
                  </>
                )}
                <div className="text-[10px] font-semibold uppercase tracking-[0.12em]" style={{ color: "var(--cg-ink-faint)" }}>Latest developments</div>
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
                  <div className="cg-panel-2 rounded-xl p-2.5">
                    <Chip tone="teal">simulation</Chip>
                    <p className="mt-1.5 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>{DETONATE_DISCLAIMER}</p>
                    {sim?.assumptions.map((a) => (
                      <p key={a} className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>• {a}</p>
                    ))}
                  </div>
                )}
                {selectedNode ? (
                  <>
                    <div className="text-[14px] font-bold leading-snug">{selectedNode.label}</div>
                    <div className="flex flex-wrap gap-1.5">{statusChip(selectedNode.status)}<Chip>{selectedNode.kind}</Chip><Chip>order {selectedNode.order}</Chip></div>
                    {selectedNode.metrics?.map((m) => (
                      <div key={m.label} className="cg-panel-2 rounded-xl p-2.5 text-[11.5px]" style={{ color: "var(--cg-ink-soft)" }}>
                        <span className="font-mono text-[13px] font-bold" style={{ color: "var(--cg-amber)" }}>{m.value}</span> — {m.label} [{m.source.name}, {m.source.date}]
                      </div>
                    ))}
                    {selectedNode.evidence.map((e, idx) => (
                      <div key={`${e.statement}-${idx}`} className="cg-panel-2 rounded-xl p-2.5">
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
                <div className="text-[10px] font-semibold uppercase tracking-[0.12em]" style={{ color: "var(--cg-ink-faint)" }}>
                  Live specialist receipts (Telegraph-registered miners)
                </div>
                {liveLoading && <p className="text-[11.5px]" style={{ color: "var(--cg-ink-faint)" }}>Reading the affected organisations&apos; own surfaces live…</p>}
                {!liveLoading && incidentReceipts.length === 0 && mode === "live" && (
                  <p className="text-[11.5px]" style={{ color: "var(--cg-ink-faint)" }}>No live receipts yet — switch to Live mode for this incident.</p>
                )}
                {incidentReceipts.map((r, i) => (
                  <div key={`${r.endpoint}-${i}`} className="cg-panel-2 rounded-xl p-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {r.verified ? <Chip tone="amber">LIVE verified</Chip> : <Chip>live read — not verified</Chip>}
                      <Chip>{r.intent}</Chip>
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed">{r.summary}</p>
                    <p className="mt-1 text-[10px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>{r.provider} · {r.retrievedAt} · why: {r.reason}</p>
                  </div>
                ))}
                <div className="cg-panel-2 mt-1 rounded-xl p-2.5">
                  <div className="text-[10px] font-semibold uppercase tracking-[0.12em]" style={{ color: "var(--cg-ink-faint)" }}>
                    Evaluation & historical accuracy (req 4.9)
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed" style={{ color: "var(--cg-ink-soft)" }}>
                    Backtest calibration mean Brier: <span className="font-mono font-bold" style={{ color: "var(--cg-amber)" }}>{calib.meanBrier ?? "n/a"}</span> over {calib.items.filter((i) => i.brier !== null).length} resolved analogue predictions (unresolved predictions stay unresolved).
                  </p>
                  <p className="mt-1 text-[10px] leading-relaxed" style={{ color: "var(--cg-ink-faint)" }}>{calib.note}</p>
                </div>
              </>
            )}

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
                    <div className="text-[10px] font-semibold uppercase tracking-[0.12em]" style={{ color: "var(--cg-ink-faint)" }}>{group.title}</div>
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
                <button type="button" className="cg-btn cg-btn-teal-on" onClick={runFootprint} disabled={fpBusy}>
                  {fpBusy ? "matching…" : "Show my exposure"}
                </button>
                {fp && (
                  <>
                    <div className="text-[11px]" style={{ color: "var(--cg-ink-faint)" }}>{fp.exposures.length} exposure(s) highlighted on the map.</div>
                    {fp.exposures.map((e) => (
                      <div key={e.incidentId} className="cg-panel-2 rounded-xl p-2.5">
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
            <button type="button" className="cg-btn mt-auto w-full" onClick={exportNow} title="Download the dated evidence brief for this incident">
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
