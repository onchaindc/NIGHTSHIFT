"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  Clock,
  Hexagon,
  Loader2,
  Play,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";

import { money } from "@/lib/ui/format";
import type {
  HiveAgentPlan,
  HiveAgentResult,
  HiveAgentStatus,
  HiveBriefItem,
  HiveClaimStatus,
  HiveRun,
  HiveRunStatus,
  HiveVerification,
} from "@/lib/hive/types";

/**
 * Hive — the live orchestration view, and the whole of Overview.
 *
 * One question is split into checks, each check goes to a real NIGHTSHIFT
 * keyless miner in parallel, then an independent verifier checks the combined
 * answers. The run is saved at every state change by /api/hive, so this page
 * polls and shows each miner and the verifier as they move. The live flow
 * graph (question → miners → verifier) is the main feedback while a run is in
 * flight; lines light up and packets travel on active edges.
 *
 * Intents that no free NIGHTSHIFT miner covers can be priced with external
 * Telegraph miners. Those paid agents wait at the approval gate: nothing is
 * signed until a human approves the linked plan. A paid answer counts only
 * after its node signal re-derives (keccak); otherwise it is shown as
 * unverified and kept out of verification.
 *
 * Nothing here is faked: an unavailable miner stays unavailable, an uncovered
 * intent is named, a judgement clause is shown as not answered by a miner, and
 * a verifier that cannot be reached is shown as unavailable, never verified.
 */

const EXAMPLES: Array<{ label: string; question: string }> = [
  {
    label: "Weather in Nigeria",
    question:
      "Will it rain today in Nigeria? What is the temperature? Do you think this temperature will make it rain?",
  },
  { label: "BTC price", question: "What is the price of BTC right now?" },
  { label: "CVE score", question: "What is the CVSS score of CVE-2024-3094?" },
  {
    label: "3 checks",
    question:
      "What is the price of BTC? What is the CVSS score of CVE-2024-3094? What is the weather in London?",
  },
];

const RUN_META: Record<HiveRunStatus, { label: string; tone: string }> = {
  running: { label: "Running", tone: "border-amber/50 bg-amber-soft/50 text-amber-deep" },
  awaiting_approval: { label: "Needs approval", tone: "border-amber/50 bg-amber-soft/50 text-amber-deep" },
  verifying: { label: "Verifying", tone: "border-teal/50 bg-teal/10 text-teal" },
  completed: { label: "Completed", tone: "border-teal/50 bg-teal/10 text-teal" },
  unavailable: { label: "Unavailable", tone: "border-edge bg-panel-2 text-ink-soft" },
  rejected: { label: "Rejected", tone: "border-edge bg-panel-2 text-ink-soft" },
};

const AGENT_META: Record<HiveAgentStatus, { label: string; tone: string }> = {
  pending: { label: "Pending", tone: "border-edge bg-panel-2 text-ink-faint" },
  running: { label: "Running", tone: "border-amber/50 bg-amber-soft/50 text-amber-deep" },
  answered: { label: "Answered", tone: "border-teal/50 bg-teal/10 text-teal" },
  refused: { label: "Refused", tone: "border-amber/40 bg-amber-soft/40 text-amber-deep" },
  unverified: { label: "Unverified", tone: "border-amber/40 bg-amber-soft/40 text-amber-deep" },
  unavailable: { label: "Unavailable", tone: "border-edge bg-panel-2 text-ink-soft" },
};

const VERIFY_META: Record<HiveVerification["status"], { label: string; tone: string }> = {
  pending: { label: "Verifying", tone: "border-teal/50 bg-teal/10 text-teal" },
  verified: { label: "Verified", tone: "border-teal/50 bg-teal/10 text-teal" },
  contradicted: { label: "Contradicted", tone: "border-risk/50 bg-risk/10 text-risk" },
  hold: { label: "Hold", tone: "border-amber/50 bg-amber-soft text-amber-deep" },
  unavailable: { label: "Verifier unavailable", tone: "border-edge bg-panel-2 text-ink-soft" },
  not_run: { label: "Not run", tone: "border-edge bg-panel-2 text-ink-soft" },
};

const CLAIM_META: Record<HiveClaimStatus, { label: string; tone: string }> = {
  agree: { label: "Agree", tone: "border-teal/50 bg-teal/10 text-teal" },
  conflict: { label: "Conflict", tone: "border-risk/50 bg-risk/10 text-risk" },
  unknown: { label: "Unknown", tone: "border-edge bg-panel-2 text-ink-soft" },
};

function isInFlight(run: HiveRun | null): boolean {
  return (
    !!run &&
    (run.status === "running" || run.status === "verifying" || run.status === "awaiting_approval")
  );
}

function shortTime(value: string | undefined): string {
  if (!value) return "—";
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return "—";
  return new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function truncateText(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(1, max - 1))}…`;
}

/* ------------------------------------------------------------------ */
/* Live flow graph: question → miners → verifier                       */
/* ------------------------------------------------------------------ */

type EdgeState = "idle" | "active" | "ok" | "warn" | "fail";

const EDGE_COLOR: Record<EdgeState, string> = {
  idle: "var(--color-edge-strong)",
  active: "var(--color-amber)",
  ok: "var(--color-teal)",
  warn: "var(--color-amber)",
  fail: "var(--color-risk)",
};

function agentGraphState(status: HiveAgentStatus | "planning", paid?: boolean): { edge: EdgeState; node: EdgeState; label: string } {
  switch (status) {
    case "running":
    case "planning":
      return { edge: "active", node: "active", label: status === "planning" ? "planning" : "running" };
    case "answered":
      return { edge: "ok", node: "ok", label: "answered" };
    case "refused":
      return { edge: "warn", node: "warn", label: "refused" };
    case "unverified":
      return { edge: "warn", node: "warn", label: "unverified" };
    case "unavailable":
      return { edge: "idle", node: "idle", label: "unavailable" };
    default:
      return { edge: "idle", node: "idle", label: paid ? "awaiting approval" : "pending" };
  }
}

function verifierGraphState(run: HiveRun | null, planning: boolean): { edge: EdgeState; node: EdgeState; label: string } {
  if (planning || !run) return { edge: "idle", node: "idle", label: "waiting" };
  if (run.status === "awaiting_approval" || run.status === "rejected") {
    return { edge: "idle", node: "idle", label: run.status === "rejected" ? "not run" : "waiting" };
  }
  if (run.status === "verifying" || (run.status === "running" && run.verification.status === "pending")) {
    return { edge: "active", node: "active", label: "checking" };
  }
  if (run.status === "running") return { edge: "idle", node: "idle", label: "waiting" };
  switch (run.verification.status) {
    case "verified":
      return { edge: "ok", node: "ok", label: "verified" };
    case "contradicted":
      return { edge: "fail", node: "fail", label: "contradicted" };
    case "hold":
      return { edge: "warn", node: "warn", label: "hold" };
    case "unavailable":
      return { edge: "warn", node: "warn", label: "unavailable" };
    default:
      return { edge: "idle", node: "idle", label: "not run" };
  }
}

interface GraphNode {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  sub: string;
  tone: EdgeState;
  pulse?: boolean;
  dot?: boolean;
}

interface GraphEdge {
  key: string;
  d: string;
  state: EdgeState;
  dot?: boolean;
}

function HiveGraph({ run, planning, question }: { run: HiveRun | null; planning: boolean; question: string }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setWidth(Math.max(280, Math.round(el.clientWidth)));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const planAgents: HiveAgentPlan[] = run?.plan.agents ?? [];
  const showPlanningNode = planAgents.length === 0 && planning;
  if (planAgents.length === 0 && !showPlanningNode) return null;

  const resultById = new Map((run?.agents ?? []).map((a) => [a.agentId, a]));
  const count = showPlanningNode ? 1 : planAgents.length;
  const wide = width >= 640;
  const rowH = 46;
  const rowGap = 12;
  const tallH = 54;
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];

  const labelChars = (nodeW: number, dot: boolean) => Math.max(8, Math.floor((nodeW - (dot ? 42 : 24)) / 7.2));

  const agentInfo = (index: number): { id: string; role: string; paid: boolean; status: HiveAgentStatus | "planning"; result?: HiveAgentResult } => {
    if (showPlanningNode) {
      return { id: "__planning", role: "Planning checks", paid: false, status: "planning" };
    }
    const plan = planAgents[index];
    return {
      id: plan.id,
      role: plan.role,
      paid: plan.paid === true,
      status: resultById.get(plan.id)?.status ?? "pending",
      result: resultById.get(plan.id),
    };
  };

  const questionTone: EdgeState =
    planning || run?.status === "running" || run?.status === "verifying"
      ? "active"
      : run?.status === "completed"
        ? "ok"
        : "idle";
  const questionSub = showPlanningNode
    ? "reading intent catalog"
    : `${count} miner${count === 1 ? "" : "s"}`;
  const vState = verifierGraphState(run, planning);

  if (wide) {
    const gapX = 26;
    const qW = 150;
    const vW = 142;
    const agentW = Math.max(150, Math.min(250, width - qW - vW - gapX * 2));
    const usedW = qW + agentW + vW + gapX * 2;
    const startX = Math.max(0, Math.round((width - usedW) / 2));
    const agentsH = count * rowH + Math.max(0, count - 1) * rowGap;
    const height = Math.max(112, agentsH + 44);
    const midY = height / 2;
    const ax = startX + qW + gapX;
    const vx = startX + qW + gapX + agentW + gapX;
    const curve = Math.max(12, gapX * 0.65);

    nodes.push({
      key: "question",
      x: startX,
      y: midY - tallH / 2,
      w: qW,
      h: tallH,
      label: "Question",
      sub: truncateText(questionSub, labelChars(qW, false)),
      tone: questionTone,
      pulse: questionTone === "active",
    });
    nodes.push({
      key: "verifier",
      x: vx,
      y: midY - tallH / 2,
      w: vW,
      h: tallH,
      label: "Verifier",
      sub: vState.label,
      tone: vState.node,
      pulse: vState.node === "active",
    });

    const agentsTop = midY - agentsH / 2;
    for (let i = 0; i < count; i += 1) {
      const info = agentInfo(i);
      const gs = agentGraphState(info.status, info.paid);
      const y = agentsTop + i * (rowH + rowGap);
      const cy = y + rowH / 2;
      nodes.push({
        key: info.id,
        x: ax,
        y,
        w: agentW,
        h: rowH,
        label: truncateText(info.role, labelChars(agentW, true)),
        sub: `${gs.label}${info.paid ? " · paid" : ""}`,
        tone: gs.node,
        pulse: gs.node === "active",
        dot: true,
      });
      edges.push({
        key: `q-${info.id}`,
        d: `M ${startX + qW} ${midY} C ${startX + qW + curve} ${midY}, ${ax - curve} ${cy}, ${ax} ${cy}`,
        state: gs.edge,
        dot: gs.edge === "active",
      });
      let toVerifier: EdgeState = "idle";
      if (run) {
        if (run.status === "verifying" && info.status === "answered") toVerifier = "active";
        else if (run.status === "completed") {
          if (info.status === "answered") {
            toVerifier = vState.edge === "fail" ? "fail" : vState.edge === "ok" ? "ok" : "warn";
          }
        } else if (run.status === "unavailable" && info.result?.status === "answered") {
          toVerifier = "warn";
        }
      }
      edges.push({
        key: `${info.id}-v`,
        d: `M ${ax + agentW} ${cy} C ${ax + agentW + curve} ${cy}, ${vx - curve} ${midY}, ${vx} ${midY}`,
        state: toVerifier,
        dot: toVerifier === "active",
      });
    }

    return (
      <div ref={wrapRef} className="w-full">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Hive flow: the question goes to each miner, then to the verifier"
          className="block max-w-full"
        >
          {edges.map((e) => (
            <g key={e.key}>
              <path
                d={e.d}
                fill="none"
                stroke={EDGE_COLOR[e.state]}
                strokeWidth={e.state === "idle" ? 1.2 : 1.8}
                strokeLinecap="round"
                strokeDasharray={e.state === "idle" || e.state === "active" ? "4 6" : undefined}
                opacity={e.state === "idle" ? 0.55 : 0.95}
                className={e.state === "active" ? "hive-edge-active" : undefined}
              />
              {e.dot && (
                <circle r={2.6} fill={EDGE_COLOR[e.state]}>
                  <animateMotion dur="1.1s" repeatCount="indefinite" path={e.d} />
                </circle>
              )}
            </g>
          ))}
          {nodes.map((n) => (
            <g key={n.key}>
              {n.pulse && (
                <rect
                  x={n.x - 3}
                  y={n.y - 3}
                  width={n.w + 6}
                  height={n.h + 6}
                  rx={14}
                  fill="none"
                  stroke={EDGE_COLOR[n.tone]}
                  strokeWidth={1.4}
                  className="hive-node-pulse"
                />
              )}
              <rect
                x={n.x}
                y={n.y}
                width={n.w}
                height={n.h}
                rx={11}
                fill="var(--color-panel)"
                stroke={EDGE_COLOR[n.tone]}
                strokeWidth={n.tone === "idle" ? 1 : 1.5}
              />
              {n.dot && <circle cx={n.x + 15} cy={n.y + n.h / 2} r={4} fill={EDGE_COLOR[n.tone]} />}
              <text
                x={n.dot ? n.x + 27 : n.x + 12}
                y={n.y + (n.h >= 50 ? 23 : 20)}
                fill="var(--color-ink)"
                fontSize={12.5}
                fontWeight={600}
              >
                {n.label}
              </text>
              <text
                x={n.dot ? n.x + 27 : n.x + 12}
                y={n.y + (n.h >= 50 ? 39 : 34)}
                fill="var(--color-ink-faint)"
                fontSize={10.5}
                fontFamily="var(--font-mono)"
              >
                {truncateText(n.sub, labelChars(n.w, !!n.dot))}
              </text>
            </g>
          ))}
        </svg>
      </div>
    );
  }

  // Narrow layout: question on top, miners stacked, verifier at the bottom.
  const qH = 52;
  const vH = 52;
  const agentsTop = qH + 28;
  const agentsH = count * rowH + Math.max(0, count - 1) * rowGap;
  const vY = agentsTop + agentsH + 28;
  const height = vY + vH;
  const cx = Math.round(width / 2);

  nodes.push({
    key: "question",
    x: 0,
    y: 0,
    w: width,
    h: qH,
    label: "Question",
    sub: truncateText(questionSub, labelChars(width, false)),
    tone: questionTone,
    pulse: questionTone === "active",
  });
  nodes.push({
    key: "verifier",
    x: 0,
    y: vY,
    w: width,
    h: vH,
    label: "Verifier",
    sub: vState.label,
    tone: vState.node,
    pulse: vState.node === "active",
  });

  for (let i = 0; i < count; i += 1) {
    const info = agentInfo(i);
    const gs = agentGraphState(info.status, info.paid);
    const y = agentsTop + i * (rowH + rowGap);
    nodes.push({
      key: info.id,
      x: 0,
      y,
      w: width,
      h: rowH,
      label: truncateText(info.role, labelChars(width, true)),
      sub: `${gs.label}${info.paid ? " · paid" : ""}`,
      tone: gs.node,
      pulse: gs.node === "active",
      dot: true,
    });
    edges.push({
      key: `q-${info.id}`,
      d: `M ${cx} ${qH} C ${cx} ${qH + 14}, ${cx} ${y - 14}, ${cx} ${y}`,
      state: gs.edge,
      dot: gs.edge === "active",
    });
    let toVerifier: EdgeState = "idle";
    if (run) {
      if (run.status === "verifying" && info.status === "answered") toVerifier = "active";
      else if (run.status === "completed") {
        if (info.status === "answered") {
          toVerifier = vState.edge === "fail" ? "fail" : vState.edge === "ok" ? "ok" : "warn";
        }
      }
    }
    edges.push({
      key: `${info.id}-v`,
      d: `M ${cx} ${y + rowH} C ${cx} ${y + rowH + 14}, ${cx} ${vY - 14}, ${cx} ${vY}`,
      state: toVerifier,
      dot: toVerifier === "active",
    });
  }

  return (
    <div ref={wrapRef} className="w-full">
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Hive flow: the question goes to each miner, then to the verifier"
        className="block max-w-full"
      >
        {edges.map((e) => (
          <g key={e.key}>
            <path
              d={e.d}
              fill="none"
              stroke={EDGE_COLOR[e.state]}
              strokeWidth={e.state === "idle" ? 1.2 : 1.8}
              strokeLinecap="round"
              strokeDasharray={e.state === "idle" || e.state === "active" ? "4 6" : undefined}
              opacity={e.state === "idle" ? 0.55 : 0.95}
              className={e.state === "active" ? "hive-edge-active" : undefined}
            />
            {e.dot && (
              <circle r={2.6} fill={EDGE_COLOR[e.state]}>
                <animateMotion dur="1.1s" repeatCount="indefinite" path={e.d} />
              </circle>
            )}
          </g>
        ))}
        {nodes.map((n) => (
          <g key={n.key}>
            {n.pulse && (
              <rect
                x={n.x + 1}
                y={n.y - 3}
                width={n.w - 2}
                height={n.h + 6}
                rx={14}
                fill="none"
                stroke={EDGE_COLOR[n.tone]}
                strokeWidth={1.4}
                className="hive-node-pulse"
              />
            )}
            <rect
              x={n.x}
              y={n.y}
              width={n.w}
              height={n.h}
              rx={11}
              fill="var(--color-panel)"
              stroke={EDGE_COLOR[n.tone]}
              strokeWidth={n.tone === "idle" ? 1 : 1.5}
            />
            {n.dot && <circle cx={n.x + 15} cy={n.y + n.h / 2} r={4} fill={EDGE_COLOR[n.tone]} />}
            <text
              x={n.dot ? n.x + 27 : n.x + 12}
              y={n.y + (n.h >= 50 ? 23 : 20)}
              fill="var(--color-ink)"
              fontSize={12.5}
              fontWeight={600}
            >
              {n.label}
            </text>
            <text
              x={n.dot ? n.x + 27 : n.x + 12}
              y={n.y + (n.h >= 50 ? 39 : 34)}
              fill="var(--color-ink-faint)"
              fontSize={10.5}
              fontFamily="var(--font-mono)"
            >
              {truncateText(n.sub, labelChars(n.w, !!n.dot))}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Cards                                                               */
/* ------------------------------------------------------------------ */

function AgentCard({ agent, paidPlan }: { agent: HiveAgentResult; paidPlan?: boolean }) {
  const meta = AGENT_META[agent.status];
  const working = agent.status === "pending" || agent.status === "running";
  const paid = agent.paid === true || paidPlan === true;
  const Icon =
    agent.status === "answered"
      ? CheckCircle2
      : agent.status === "refused"
        ? CircleHelp
        : agent.status === "unavailable" || agent.status === "unverified"
          ? CircleAlert
          : Loader2;

  return (
    <article className="rounded-xl border border-edge bg-panel p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
            <Hexagon size={12} className={`shrink-0 ${paid ? "text-amber-deep" : "text-teal"}`} aria-hidden />
            {agent.role}
          </p>
          <p className="mt-0.5 truncate text-[11px] text-ink-faint">
            {paid ? (
              <>
                <code className="text-amber-deep">telegraph:{agent.minerId ?? agent.minerSlug}</code> · {agent.intent}
              </>
            ) : (
              <>
                <code className="text-teal">{agent.minerSlug}</code> · {agent.intent}
              </>
            )}
          </p>
        </div>
        <span
          className={`inline-flex shrink-0 items-center gap-1 rounded-[6px] border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${meta.tone}`}
        >
          <Icon size={10} className={working ? "animate-spin" : undefined} aria-hidden />
          {meta.label}
        </span>
      </div>

      <p className="mt-2 rounded-lg border border-edge bg-panel-2 px-2.5 py-1.5 text-[11px] leading-relaxed text-ink-soft">
        <span className="text-ink-faint">Asked: </span>
        {agent.query}
      </p>

      {agent.answer && (
        <p className="mt-2.5 whitespace-pre-wrap text-[12px] leading-relaxed text-ink">
          {agent.answer}
        </p>
      )}
      {agent.error && !agent.answer && (
        <p className="mt-2.5 text-[11.5px] leading-relaxed text-ink-soft">
          <span className="font-medium text-ink">{paid ? "No paid answer. " : "No answer. "}</span>
          {agent.error}
        </p>
      )}
      {agent.status === "unverified" && agent.error && agent.answer && (
        <p className="mt-2.5 rounded-lg border border-amber/40 bg-amber-soft/40 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-deep">
          {agent.error}
        </p>
      )}
      {working && (
        <p className="mt-2.5 flex items-center gap-1.5 text-[11.5px] text-ink-faint">
          {agent.status === "pending" ? (
            <>
              <ShieldAlert size={11} aria-hidden />
              {paid ? "Waiting for approval at the gate…" : "Waiting to start…"}
            </>
          ) : (
            <>
              <Loader2 size={11} className="animate-spin" aria-hidden />
              {paid ? "Paying the Telegraph miner and checking its signal…" : "Calling the miner…"}
            </>
          )}
        </p>
      )}

      {agent.signalHash && (
        <p className="mt-2.5 text-[11px] leading-relaxed text-ink-soft">
          <span className="text-ink-faint">Signal:</span>{" "}
          <code className="break-all">{agent.signalHash}</code>{" "}
          {agent.signalVerified === "verified" ? (
            <span className="font-medium text-teal">· keccak re-derived ✓</span>
          ) : agent.signalVerified ? (
            <span className="font-medium text-amber-deep">· not re-derived ({agent.signalVerified})</span>
          ) : null}
        </p>
      )}
      {agent.signalNote && agent.status === "answered" && agent.signalVerified === "verified" && (
        <p className="mt-1 text-[10.5px] leading-relaxed text-ink-faint">{agent.signalNote}</p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-edge pt-2 text-[10.5px] text-ink-faint">
        <span className="truncate">
          <code>{agent.endpoint}</code>
        </span>
        {paid && agent.costUsdCents != null && agent.costUsdCents > 0 && <span>paid {money(agent.costUsdCents)}</span>}
        {agent.verdict && <span>verdict: {agent.verdict}</span>}
        {agent.status !== "pending" && agent.status !== "running" && (
          <span className="tabular inline-flex items-center gap-1">
            <Clock size={10} aria-hidden /> {agent.latencyMs} ms
          </span>
        )}
      </div>
    </article>
  );
}

function VerifierCard({ run }: { run: HiveRun }) {
  const verification = run.verification;
  const meta = VERIFY_META[verification.status];
  const working = verification.status === "pending";
  const Icon =
    verification.status === "verified"
      ? CheckCircle2
      : verification.status === "contradicted"
        ? CircleAlert
        : verification.status === "hold"
          ? CircleHelp
          : working
            ? Loader2
            : ShieldCheck;

  return (
    <article className="rounded-xl border border-edge bg-panel p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
            <ShieldCheck size={12} className="shrink-0 text-teal" aria-hidden />
            Verifier
          </p>
          <p className="mt-0.5 text-[11px] text-ink-faint">
            {verification.verifier ?? "Praman Desk verifier"} · independent · $0
          </p>
        </div>
        <span
          className={`inline-flex shrink-0 items-center gap-1 rounded-[6px] border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${meta.tone}`}
        >
          <Icon size={10} className={working ? "animate-spin" : undefined} aria-hidden />
          {meta.label}
        </span>
      </div>

      {working && (
        <p className="mt-2.5 flex items-center gap-1.5 text-[11.5px] text-ink-faint">
          <Loader2 size={11} className="animate-spin" aria-hidden />
          Checking the combined miner answers…
        </p>
      )}

      {verification.verdict && (
        <p className="mt-2.5 text-[12px] text-ink">
          <span className="font-semibold">Verdict:</span> {verification.verdict}
        </p>
      )}
      {verification.summary && (
        <p className="mt-1.5 text-[12px] leading-relaxed text-ink-soft">{verification.summary}</p>
      )}
      {verification.reason && verification.reason !== verification.summary && verification.status !== "not_run" && (
        <p className="mt-1.5 text-[11.5px] leading-relaxed text-ink-faint">{verification.reason}</p>
      )}
      {verification.counts && (
        <p className="tabular mt-2 text-[11px] text-ink-soft">
          {verification.counts.verified} verified · {verification.counts.contradicted} contradicted ·{" "}
          {verification.counts.missingEvidence} missing evidence
        </p>
      )}
      {verification.status === "unavailable" && verification.error && (
        <p className="mt-2 rounded-lg border border-amber/40 bg-amber-soft/40 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-deep">
          The verifier could not be reached, so this run is not verified. {verification.error}
        </p>
      )}
      {verification.status === "not_run" && verification.reason && (
        <p className="mt-2 text-[11.5px] leading-relaxed text-ink-faint">{verification.reason}</p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-edge pt-2 text-[10.5px] text-ink-faint">
        <span className="tabular">checked {shortTime(verification.checkedAt)}</span>
        {verification.verifierMinerId && <span>miner #{verification.verifierMinerId}</span>}
        {run.spendUsdCents === 0 ? (
          <span>free · $0 spent</span>
        ) : (
          <span>
            spent {money(run.spendUsdCents)}
            {run.spendLimitUsdCents ? ` of ${money(run.spendLimitUsdCents)} approved ceiling` : ""}
          </span>
        )}
      </div>
    </article>
  );
}

/** Fallback brief for runs stored before the server started attaching one. */
function clientBrief(run: HiveRun): HiveBriefItem[] {
  const claimStatus: HiveClaimStatus =
    run.verification.status === "verified"
      ? "agree"
      : run.verification.status === "contradicted"
        ? "conflict"
        : "unknown";
  const items: HiveBriefItem[] = [];
  for (const planAgent of run.plan.agents) {
    const agent = run.agents.find((a) => a.agentId === planAgent.id);
    if (!agent) continue;
    const text =
      agent.status === "answered" || agent.status === "unverified"
        ? agent.answer ?? "No answer text was returned."
        : agent.error ?? agent.answer ?? "No answer.";
    items.push({
      label: agent.role,
      status: agent.status === "answered" ? claimStatus : "unknown",
      text,
      source: agent.paid ? `Telegraph miner ${agent.minerId ?? agent.minerSlug}` : planAgent.minerSlug,
    });
  }
  for (const clause of run.plan.assessments ?? []) {
    items.push({
      label: clause,
      status: "unknown",
      text: "No miner answers judgement questions directly. The live answers above are the inputs the verifier checks.",
      source: "hive",
    });
  }
  return items;
}

function Brief({ brief }: { brief: HiveBriefItem[] }) {
  if (brief.length === 0) return null;
  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="x-label">Brief</p>
        <p className="text-[10.5px] text-ink-faint">
          Agree = verifier verified · Conflict = verifier contradicted · Unknown = not verified
        </p>
      </div>
      <ul className="mt-2.5 space-y-2">
        {brief.map((item, index) => {
          const cmeta = CLAIM_META[item.status];
          return (
            <li
              key={`${item.label}-${index}`}
              className="flex items-start gap-3 rounded-xl border border-edge bg-panel-2 px-3.5 py-3"
            >
              <span
                className={`mt-0.5 inline-flex shrink-0 items-center rounded-[5px] border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${cmeta.tone}`}
              >
                {cmeta.label}
              </span>
              <span className="min-w-0">
                <span className="block text-[12px] font-semibold text-ink">{item.label}</span>
                <span className="mt-0.5 block whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink-soft">
                  {item.text}
                </span>
                <span className="mt-1 block text-[10.5px] text-ink-faint">source: {item.source}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function RunView({
  run,
  deciding,
  decisionError,
  onDecision,
}: {
  run: HiveRun;
  deciding: boolean;
  decisionError: string | null;
  onDecision: (action: "approve" | "reject") => void;
}) {
  const meta = RUN_META[run.status];
  const live = isInFlight(run);
  const paidAgents = run.plan.agents.filter((a) => a.paid);
  const planById = new Map(run.plan.agents.map((a) => [a.id, a]));
  const unverifiedCount = run.agents.filter((a) => a.status === "unverified").length;
  const runningCount = run.agents.filter((a) => a.status === "running").length;
  const gate = run.status === "awaiting_approval" && run.approval ? run.approval : null;
  const brief = run.brief && run.brief.length > 0 ? run.brief : clientBrief(run);
  const showBrief = brief.length > 0 && run.status !== "running";
  return (
    <section className="x-card min-w-0 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="x-label">Run</p>
          <h2 className="mt-1.5 break-words text-[15px] font-semibold leading-snug text-ink">{run.question}</h2>
        </div>
        <span
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-[6px] border px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wide ${meta.tone}`}
        >
          {live && <span className="size-1.5 animate-pulse rounded-full bg-current" aria-hidden />}
          {meta.label}
        </span>
      </div>

      <p className="mt-1.5 text-[11.5px] leading-relaxed text-ink-faint">
        {run.plan.agents.length} miner{run.plan.agents.length === 1 ? "" : "s"} ·{" "}
        {run.plan.complexity === "hard" ? "multi-part question" : "single check"} · started{" "}
        {shortTime(run.createdAt)}
        {run.plan.assessments && run.plan.assessments.length > 0
          ? ` · ${run.plan.assessments.length} judgement clause${run.plan.assessments.length === 1 ? "" : "s"}`
          : ""}
      </p>

      {run.plan.agents.length > 0 && (
        <div className="mt-4 rounded-xl border border-edge bg-panel-2 p-3 sm:p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="x-label">Live flow</p>
            <p className="tabular text-[10.5px] text-ink-faint">
              {runningCount} running · {run.answered} answered / {run.plan.agents.length}
            </p>
          </div>
          <HiveGraph run={run} planning={false} question={run.question} />
        </div>
      )}

      <p className="mt-3 text-[11.5px] leading-relaxed text-ink-soft">{run.note}</p>

      {gate && (
        <div className="mt-4 rounded-xl border border-amber/50 bg-amber-soft/40 p-4">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-amber-deep">
            <ShieldAlert size={13} aria-hidden /> Approval needed — paid Telegraph agents
          </p>
          <p className="mt-1.5 text-[12px] leading-relaxed text-ink-soft">
            Nothing is signed yet. Approve this exact plan to start {paidAgents.length} paid ask(s), or reject it to stop
            with $0 spent.
          </p>
          <ul className="mt-2.5 space-y-1.5">
            {paidAgents.map((a) => (
              <li
                key={a.id}
                className="rounded-lg border border-amber/30 bg-panel/70 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-ink-soft"
              >
                <span className="flex items-start justify-between gap-2">
                  <span className="min-w-0">
                    <span className="font-medium text-ink">{a.role}</span> via <code>{a.minerSlug}</code>
                    {a.score != null ? ` · score ${a.score}` : " · unscored"}
                  </span>
                  <span className="tabular shrink-0 font-semibold text-ink">
                    {a.priceUsdCents != null ? money(a.priceUsdCents) : "—"}
                  </span>
                </span>
                <span className="mt-0.5 block text-ink-faint">“{a.query}”</span>
              </li>
            ))}
          </ul>
          <p className="mt-2.5 text-[11.5px] font-medium text-ink">
            Hard ceiling {money(gate.ceilingUsdCents)} · nothing is signed without your approval.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onDecision("approve")}
              disabled={deciding}
              className="btn-primary !min-h-0 !px-3.5 !py-2 !text-[12px] disabled:opacity-60"
            >
              {deciding ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <ShieldCheck size={13} aria-hidden />}
              {deciding ? "Working…" : "Approve paid plan"}
            </button>
            <button
              type="button"
              onClick={() => onDecision("reject")}
              disabled={deciding}
              className="btn-quiet !min-h-0 !px-3.5 !py-2 !text-[12px] disabled:opacity-60"
            >
              Reject — spend nothing
            </button>
            <Link
              href="/approvals"
              className="text-[11.5px] text-ink-soft underline decoration-edge-strong underline-offset-2 hover:text-ink"
            >
              Open Approvals
            </Link>
          </div>
          {decisionError && (
            <p role="alert" className="mt-2.5 rounded-md border border-risk/40 bg-risk/5 px-3 py-2 text-[12px] leading-relaxed text-risk">
              {decisionError}
            </p>
          )}
        </div>
      )}

      {run.plan.uncovered.length > 0 && (
        <div className="mt-3 rounded-lg border border-amber/40 bg-amber-soft/40 px-3 py-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-deep">
            Uncovered intent(s) — no free NIGHTSHIFT miner
          </p>
          <ul className="mt-1 space-y-1">
            {run.plan.uncovered.map((u) => (
              <li key={u.intent} className="text-[11.5px] leading-relaxed text-amber-deep">
                <code>{u.intent}</code> — {u.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {showBrief && <Brief brief={brief} />}

      {run.plan.agents.length > 0 && (
        <>
          <div className="mt-5 flex items-center justify-between gap-2">
            <p className="x-label">
              Miners · parallel · {paidAgents.length > 0 ? "free + paid Telegraph" : "free"}
            </p>
            <p className="tabular text-[10.5px] text-ink-faint">
              {run.answered} answered / {run.plan.agents.length}
              {unverifiedCount > 0 && ` · ${unverifiedCount} unverified paid`}
            </p>
          </div>
          <div className="mt-2.5 grid gap-3 sm:grid-cols-2">
            {run.agents.map((agent) => (
              <AgentCard key={agent.agentId} agent={agent} paidPlan={planById.get(agent.agentId)?.paid} />
            ))}
          </div>
        </>
      )}

      <div className="mt-4">
        <p className="x-label">Verifier</p>
        <div className="mt-2.5">
          <VerifierCard run={run} />
        </div>
      </div>

      {run.error && run.status === "unavailable" && (
        <p className="mt-3 rounded-lg border border-edge bg-panel-2 px-3 py-2 text-[11.5px] leading-relaxed text-ink-soft">
          {run.error}
        </p>
      )}
    </section>
  );
}

export function HiveDashboard() {
  const [question, setQuestion] = useState(EXAMPLES[0].question);
  const [allowPaid, setAllowPaid] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [activeRun, setActiveRun] = useState<HiveRun | null>(null);
  const [runs, setRuns] = useState<HiveRun[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const knownIdsRef = useRef<Set<string>>(new Set());
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeRun?.id ?? null;

  const loadRuns = useCallback(async (): Promise<HiveRun[] | null> => {
    try {
      const res = await fetch("/api/hive", { cache: "no-store" });
      if (!res.ok) return null;
      const body = (await res.json()) as { runs?: HiveRun[] };
      const list = Array.isArray(body.runs) ? body.runs : [];
      setRuns(list);
      return list;
    } catch {
      return null;
    }
  }, []);

  // Load recent runs on mount and show the newest one.
  useEffect(() => {
    void loadRuns().then((list) => {
      if (list && list.length > 0) {
        setActiveRun((cur) => cur ?? list[0]);
      }
    });
  }, [loadRuns]);

  const live = submitting || isInFlight(activeRun);

  // Poll while a run is in flight (including the POST wait before it returns).
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(async () => {
      const list = await loadRuns();
      if (!list) return;
      if (submitting) {
        const fresh = list.find((r) => !knownIdsRef.current.has(r.id));
        if (fresh) setActiveRun(fresh);
      } else {
        const id = activeIdRef.current;
        const found = id ? list.find((r) => r.id === id) : undefined;
        if (found) setActiveRun(found);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [live, submitting, loadRuns]);

  const submit = useCallback(async () => {
    const q = question.trim();
    if (!q || submitting) return;
    setError(null);
    setSubmitting(true);
    const before = await loadRuns();
    knownIdsRef.current = new Set((before ?? []).map((r) => r.id));
    try {
      const res = await fetch("/api/hive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q, ...(allowPaid ? { paid: true } : {}) }),
      });
      const body = (await res.json().catch(() => null)) as { run?: HiveRun; error?: string } | null;
      if (!res.ok || !body?.run) {
        setError(typeof body?.error === "string" ? body.error : `The run failed to start (HTTP ${res.status}).`);
        return;
      }
      setDecisionError(null);
      setActiveRun(body.run);
      await loadRuns();
    } catch {
      setError("The hive run could not be started. Check the connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }, [question, allowPaid, submitting, loadRuns]);

  const decide = useCallback(
    async (action: "approve" | "reject") => {
      const run = activeRun;
      const taskId = run?.approval?.taskId;
      if (!run || !taskId || deciding) return;
      setDecisionError(null);
      setDeciding(true);
      try {
        const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/action`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        });
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        if (!res.ok) {
          setDecisionError(body?.error ?? `The approval gate answered HTTP ${res.status}.`);
          return;
        }
        const fresh = await fetch(`/api/hive?id=${encodeURIComponent(run.id)}`, { cache: "no-store" });
        if (fresh.ok) {
          const payload = (await fresh.json()) as { run?: HiveRun };
          if (payload.run) setActiveRun(payload.run);
        }
        await loadRuns();
      } catch {
        setDecisionError("The approval request could not be sent. Check the connection and try again.");
      } finally {
        setDeciding(false);
      }
    },
    [activeRun, deciding, loadRuns],
  );

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
      <header>
        <p className="x-eyebrow">Hive</p>
        <h1 className="x-display-1 mt-2 text-ink">One question. Several miners. One checked answer.</h1>
        <p className="mt-2.5 max-w-[68ch] text-[13.5px] leading-relaxed text-ink-soft">
          Ask a question. The hive splits it into checks, sends them to real NIGHTSHIFT miners in parallel, then a
          verifier checks the answers. Unknowns and conflicts stay visible. Free by default; paid Telegraph agents
          only after you approve the exact plan.
        </p>
      </header>

      <section className="x-card mt-5 p-5 sm:p-6">
        <label className="block">
          <span className="x-label">Question</span>
          <textarea
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            rows={2}
            placeholder="Ask a question for the hive…"
            className="mt-1.5 w-full rounded-lg border border-edge bg-panel-2 px-3 py-2 text-[14px] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-teal"
          />
        </label>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {EXAMPLES.map((ex) => (
            <button
              key={ex.label}
              type="button"
              onClick={() => setQuestion(ex.question)}
              className="rounded-full border border-edge bg-panel-2 px-3 py-1.5 text-[11.5px] font-medium text-ink-soft transition-colors hover:border-amber/60 hover:text-ink"
            >
              {ex.label}
            </button>
          ))}
        </div>
        <label className="mt-3 flex items-start gap-2 text-[12px] leading-relaxed text-ink-soft">
          <input
            type="checkbox"
            checked={allowPaid}
            onChange={(e) => setAllowPaid(e.target.checked)}
            className="mt-0.5 accent-amber-deep"
          />
          <span>
            <span className="font-medium text-ink">Allow paid Telegraph agents for uncovered intents.</span> The plan
            stops at the approval gate; nothing spends without approval. A paid answer counts only after the node
            signal re-derives (keccak).
          </span>
        </label>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void submit()}
            disabled={submitting || question.trim().length === 0}
            className="btn-primary !min-h-0 !px-3.5 !py-2 !text-[12px] disabled:opacity-60"
          >
            {submitting ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Play size={13} aria-hidden />}
            {submitting ? "Running…" : allowPaid ? "Run hive · paid if needed" : "Run hive"}
          </button>
          <p className="text-[11.5px] text-ink-faint">
            {allowPaid
              ? "Free miners run now · paid agents wait for your approval · $0 until then."
              : "Free keyless run · $0 spent · tick the box to price paid Telegraph agents."}
          </p>
        </div>
        {error && (
          <p className="mt-3 rounded-lg border border-amber/40 bg-amber-soft/40 px-3 py-2 text-[12px] leading-relaxed text-amber-deep">
            <CircleAlert size={12} className="mr-1 inline" aria-hidden />
            {error}
          </p>
        )}
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,0.75fr)] lg:items-start">
        <div className="min-w-0">
          {submitting && !activeRun ? (
            <section className="x-card min-w-0 p-5 sm:p-6">
              <p className="x-label">Planning</p>
              <p className="mt-1.5 text-[13px] text-ink-soft">
                Reading the live intent catalog and assigning miners…
              </p>
              <div className="mt-4 rounded-xl border border-edge bg-panel-2 p-3 sm:p-4">
                <HiveGraph run={null} planning question={question} />
              </div>
            </section>
          ) : activeRun ? (
            <RunView
              run={activeRun}
              deciding={deciding}
              decisionError={decisionError}
              onDecision={(action) => void decide(action)}
            />
          ) : (
            <section className="x-card min-w-0 p-6">
              <p className="x-label">Ready</p>
              <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">
                Ask a question above. Each miner and the verifier will appear here as they work.
              </p>
            </section>
          )}
        </div>

        <aside className="min-w-0 space-y-4">
          <section className="x-card p-5">
            <div className="flex items-center justify-between gap-2">
              <p className="x-label">Recent runs</p>
              <span className="text-[10.5px] text-ink-faint">{runs.length}</span>
            </div>
            {runs.length === 0 ? (
              <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
                No stored runs yet. A run appears here as soon as it starts.
              </p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {runs.map((run) => {
                  const meta = RUN_META[run.status];
                  const selected = activeRun?.id === run.id;
                  return (
                    <li key={run.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setDecisionError(null);
                          setActiveRun(run);
                        }}
                        disabled={submitting}
                        className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                          selected
                            ? "border-teal/60 bg-teal/5"
                            : "border-edge bg-panel-2 hover:border-edge-strong"
                        } disabled:opacity-60`}
                      >
                        <span className="flex items-start justify-between gap-2">
                          <span className="line-clamp-2 min-w-0 text-[12px] font-medium leading-snug text-ink">
                            {run.question}
                          </span>
                          <ChevronRight size={12} className="mt-0.5 shrink-0 text-ink-faint" aria-hidden />
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-ink-faint">
                          <span
                            className={`rounded-[5px] border px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wide ${meta.tone}`}
                          >
                            {meta.label}
                          </span>
                          <span className="tabular">{shortTime(run.createdAt)}</span>
                          <span>
                            {run.answered}/{run.plan.agents.length} answered
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="x-card p-5">
            <p className="x-label">How it runs</p>
            <ol className="mt-2 space-y-1.5 text-[12px] leading-relaxed text-ink-soft">
              <li>
                <span className="font-medium text-ink">1 · Split.</span> The live intent catalog maps each clause to a
                real NIGHTSHIFT miner. A shared place carries across clauses.
              </li>
              <li>
                <span className="font-medium text-ink">2 · Ask in parallel.</span> Free miners answer for themselves.
                Refusals and failures stay visible.
              </li>
              <li>
                <span className="font-medium text-ink">3 · Verify.</span> The independent Praman Desk verifier checks
                the combined answers. If it holds or cannot be reached, the brief says so.
              </li>
              <li>
                <span className="font-medium text-ink">4 · Paid, gated.</span> Uncovered intents can use external
                Telegraph miners. Approve the exact plan first; a paid answer counts only after its signal
                re-derives.
              </li>
            </ol>
            <p className="mt-2.5 text-[10.5px] leading-relaxed text-ink-faint">
              Machine view:{" "}
              <Link href="/api/hive" className="underline decoration-edge-strong underline-offset-2 hover:text-ink">
                /api/hive
              </Link>
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
