"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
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
import { buildHiveBrief } from "@/lib/hive/brief";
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
 * One question is split into checks, each check goes to a miner on the
 * network in parallel. Each answer ships with its receipt; deep verification
 * (LLM judge) is opt-in. The run is saved at every state change by /api/hive, so this page
 * polls and shows each miner and the verifier as they move. The live flow
 * (question → miners → verifier) is the main feedback while a run is in
 * flight; lines light up and packets travel on active edges.
 *
 * Intents that no free miner covers can be priced with external Telegraph
 * miners. Under Treasury Mode the treasury sponsors those paid agents and
 * they start right away; under user-funded payments they wait at the approval
 * gate until a human approves the exact plan. A paid answer counts only after
 * its node signal re-derives (keccak); otherwise it is shown as unverified and
 * kept out of verification.
 *
 * Nothing here is faked: an unavailable miner stays unavailable, an uncovered
 * intent is named, a judgement clause gets a derived reading only when the
 * live numbers allow it (marked derived, never verifier-approved), and a
 * verifier that cannot be reached is shown as unavailable, never verified.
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

interface StatusTone {
  label: string;
  dot: string;
  text: string;
}

const RUN_META: Record<HiveRunStatus, StatusTone> = {
  running: { label: "Running", dot: "bg-amber", text: "text-amber-deep" },
  awaiting_approval: { label: "Needs approval", dot: "bg-amber", text: "text-amber-deep" },
  verifying: { label: "Verifying", dot: "bg-teal", text: "text-teal" },
  completed: { label: "Completed", dot: "bg-teal", text: "text-teal" },
  unavailable: { label: "Unavailable", dot: "bg-ink-faint", text: "text-ink-soft" },
  rejected: { label: "Rejected", dot: "bg-ink-faint", text: "text-ink-soft" },
};

const AGENT_META: Record<HiveAgentStatus, StatusTone> = {
  pending: { label: "Pending", dot: "bg-ink-faint", text: "text-ink-faint" },
  running: { label: "Running", dot: "bg-amber", text: "text-amber-deep" },
  answered: { label: "Answered", dot: "bg-teal", text: "text-teal" },
  refused: { label: "Refused", dot: "bg-amber", text: "text-amber-deep" },
  unverified: { label: "Unverified", dot: "bg-amber", text: "text-amber-deep" },
  unavailable: { label: "Unavailable", dot: "bg-ink-faint", text: "text-ink-soft" },
};

const VERIFY_META: Record<HiveVerification["status"], StatusTone> = {
  pending: { label: "Verifying", dot: "bg-teal", text: "text-teal" },
  verified: { label: "Verified", dot: "bg-teal", text: "text-teal" },
  contradicted: { label: "Contradicted", dot: "bg-risk", text: "text-risk" },
  hold: { label: "Hold", dot: "bg-amber", text: "text-amber-deep" },
  unavailable: { label: "Verifier unavailable", dot: "bg-ink-faint", text: "text-ink-soft" },
  not_run: { label: "Not run", dot: "bg-ink-faint", text: "text-ink-soft" },
};

const CLAIM_META: Record<HiveClaimStatus, StatusTone> = {
  agree: { label: "Agree", dot: "bg-teal", text: "text-teal" },
  conflict: { label: "Conflict", dot: "bg-risk", text: "text-risk" },
  unknown: { label: "Unknown", dot: "bg-ink-faint", text: "text-ink-faint" },
};

interface PaymentModeInfo {
  active: boolean;
  usesLeft?: number;
  dailyUses?: number;
  unavailableReason?: string;
}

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

function StatusWord({
  tone,
  working,
  children,
}: {
  tone: StatusTone;
  working?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide ${tone.text}`}>
      {working ? (
        <Loader2 size={10} className="animate-spin" aria-hidden />
      ) : (
        <span className={`size-1.5 rounded-full ${tone.dot}`} aria-hidden />
      )}
      {children ?? tone.label}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Live flow: question → miners → verifier (circles and lines, no boxes) */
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

  useLayoutEffect(() => {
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
  const rowH = 40;
  const rowGap = 8;
  const tallH = 44;
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];

  const labelChars = (nodeW: number) => Math.max(8, Math.floor((nodeW - 34) / 7.2));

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

  const toVerifierEdge = (status: HiveAgentStatus | "planning"): EdgeState => {
    if (!run) return "idle";
    if (run.status === "verifying" && status === "answered") return "active";
    if (run.status === "completed" && status === "answered") {
      return vState.edge === "fail" ? "fail" : vState.edge === "ok" ? "ok" : "warn";
    }
    if (run.status === "unavailable" && status === "answered") return "warn";
    return "idle";
  };

  if (wide) {
    const gapX = 34;
    const qW = 150;
    const vW = 140;
    const agentW = Math.max(150, Math.min(260, width - qW - vW - gapX * 2));
    const usedW = qW + agentW + vW + gapX * 2;
    const startX = Math.max(0, Math.round((width - usedW) / 2));
    const agentsH = count * rowH + Math.max(0, count - 1) * rowGap;
    const height = Math.max(96, agentsH + 36);
    const midY = height / 2;
    const ax = startX + qW + gapX;
    const vx = startX + qW + gapX + agentW + gapX;
    const curve = Math.max(12, gapX * 0.6);

    nodes.push({
      key: "question",
      x: startX,
      y: midY - tallH / 2,
      w: qW,
      h: tallH,
      label: "Question",
      sub: truncateText(questionSub, labelChars(qW)),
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

    const textWidth = (label: string, sub: string) => Math.ceil(Math.max(label.length * 7.2, sub.length * 6.2));
    const qEndX = Math.min(startX + qW, startX + 26 + textWidth("Question", questionSub));
    const agentsTop = midY - agentsH / 2;
    for (let i = 0; i < count; i += 1) {
      const info = agentInfo(i);
      const gs = agentGraphState(info.status, info.paid);
      const y = agentsTop + i * (rowH + rowGap);
      const cy = y + rowH / 2;
      const sub = `${gs.label}${info.paid ? " · paid" : ""}`;
      const label = truncateText(info.role, labelChars(agentW));
      const endX = Math.max(ax + 40, Math.min(ax + agentW - 8, ax + 26 + textWidth(label, sub)));
      nodes.push({
        key: info.id,
        x: ax,
        y,
        w: agentW,
        h: rowH,
        label,
        sub,
        tone: gs.node,
        pulse: gs.node === "active",
      });
      edges.push({
        key: `q-${info.id}`,
        d: `M ${qEndX} ${midY} C ${qEndX + curve} ${midY}, ${ax - curve + 4} ${cy}, ${ax + 4} ${cy}`,
        state: gs.edge,
        dot: gs.edge === "active",
      });
      const toVerifier = toVerifierEdge(info.status);
      edges.push({
        key: `${info.id}-v`,
        d: `M ${endX} ${cy} C ${endX + curve} ${cy}, ${vx - curve + 4} ${midY}, ${vx + 4} ${midY}`,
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
                strokeWidth={e.state === "idle" ? 1 : 1.6}
                strokeLinecap="round"
                strokeDasharray={e.state === "idle" || e.state === "active" ? "3 6" : undefined}
                opacity={e.state === "idle" ? 0.6 : 0.95}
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
            <GraphNodeView key={n.key} node={n} />
          ))}
        </svg>
      </div>
    );
  }

  // Narrow layout: question row on top, miners below, verifier at the bottom.
  const qH = 40;
  const vH = 40;
  const agentsTop = qH + 22;
  const agentsH = count * rowH + Math.max(0, count - 1) * rowGap;
  const vY = agentsTop + agentsH + 22;
  const height = vY + vH;
  const lineX = 12;

  nodes.push({
    key: "question",
    x: 0,
    y: 0,
    w: width,
    h: qH,
    label: "Question",
    sub: truncateText(questionSub, labelChars(width)),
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
    const cy = y + rowH / 2;
    nodes.push({
      key: info.id,
      x: 0,
      y,
      w: width,
      h: rowH,
      label: truncateText(info.role, labelChars(width)),
      sub: `${gs.label}${info.paid ? " · paid" : ""}`,
      tone: gs.node,
      pulse: gs.node === "active",
    });
    edges.push({
      key: `q-${info.id}`,
      d: `M ${lineX} ${qH / 2 + 9} C ${lineX} ${qH / 2 + 20}, ${lineX} ${cy - 20}, ${lineX} ${cy - 9}`,
      state: gs.edge,
      dot: gs.edge === "active",
    });
    const toVerifier = toVerifierEdge(info.status);
    edges.push({
      key: `${info.id}-v`,
      d: `M ${lineX} ${cy + 9} C ${lineX} ${cy + 20}, ${lineX} ${vY + vH / 2 - 20}, ${lineX} ${vY + vH / 2 - 9}`,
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
              strokeWidth={e.state === "idle" ? 1 : 1.6}
              strokeLinecap="round"
              strokeDasharray={e.state === "idle" || e.state === "active" ? "3 6" : undefined}
              opacity={e.state === "idle" ? 0.6 : 0.95}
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
          <GraphNodeView key={n.key} node={n} />
        ))}
      </svg>
    </div>
  );
}

function GraphNodeView({ node: n }: { node: GraphNode }) {
  const cx = n.x + 12;
  const cy = n.y + n.h / 2;
  const r = 6.5;
  const color = EDGE_COLOR[n.tone];
  return (
    <g>
      {n.pulse && (
        <circle cx={cx} cy={cy} r={r + 5} fill="none" stroke={color} strokeWidth={1.2} className="hive-node-pulse" />
      )}
      <circle cx={cx} cy={cy} r={r} fill="var(--color-panel)" stroke={color} strokeWidth={1.6} />
      {n.pulse && <circle cx={cx} cy={cy} r={2.4} fill={color} />}
      <text x={n.x + 26} y={cy - 1} fill="var(--color-ink)" fontSize={12.5} fontWeight={600}>
        {n.label}
      </text>
      <text x={n.x + 26} y={cy + 12} fill="var(--color-ink-faint)" fontSize={10.5} fontFamily="var(--font-mono)">
        {n.sub}
      </text>
    </g>
  );
}

/* ------------------------------------------------------------------ */
/* Rows                                                                */
/* ------------------------------------------------------------------ */

function AgentRow({ agent, paidPlan }: { agent: HiveAgentResult; paidPlan?: boolean }) {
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
    <div className="py-2.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
            <Hexagon size={11} className={`shrink-0 ${paid ? "text-amber-deep" : "text-teal"}`} aria-hidden />
            {agent.role}
          </span>
          <span className="truncate text-[10.5px] text-ink-faint">
            {paid ? (
              <code className="text-amber-deep">telegraph:{agent.minerId ?? agent.minerSlug}</code>
            ) : (
              <code className="text-teal">{agent.minerSlug}</code>
            )}{" "}
            · {agent.intent}
          </span>
        </div>
        <span className={`inline-flex shrink-0 items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wide ${meta.text}`}>
          <Icon size={10} className={working ? "animate-spin" : undefined} aria-hidden />
          {meta.label}
        </span>
      </div>

      <p className="mt-1 text-[11px] leading-relaxed text-ink-faint">
        <span>Asked: </span>
        {agent.query}
      </p>

      {agent.error && !agent.answer && (
        <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">
          <span className="font-medium text-ink">{paid ? "No paid answer. " : "No answer. "}</span>
          {agent.error}
        </p>
      )}
      {agent.status === "unverified" && agent.error && agent.answer && (
        <p className="mt-1 text-[11px] leading-relaxed text-amber-deep">{agent.error}</p>
      )}
      {working && (
        <p className="mt-1 flex items-center gap-1.5 text-[11px] text-ink-faint">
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
        <p className="mt-1 text-[10.5px] leading-relaxed text-ink-soft">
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
        <p className="mt-0.5 text-[10.5px] leading-relaxed text-ink-faint">{agent.signalNote}</p>
      )}

      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-ink-faint">
        <code className="truncate">{agent.endpoint}</code>
        {paid && agent.costUsdCents != null && agent.costUsdCents > 0 && <span>paid {money(agent.costUsdCents)}</span>}
        {agent.verdict && <span>verdict: {agent.verdict}</span>}
        {agent.status !== "pending" && agent.status !== "running" && (
          <span className="tabular inline-flex items-center gap-1">
            <Clock size={9} aria-hidden /> {agent.latencyMs} ms
          </span>
        )}
      </p>
    </div>
  );
}

function VerifierBlock({ run }: { run: HiveRun }) {
  const verification = run.verification;
  const meta = VERIFY_META[verification.status];
  const working = verification.status === "pending";

  return (
    <div className="border-t border-edge pt-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
            <ShieldCheck size={12} className="shrink-0 text-teal" aria-hidden />
            Verifier
            <span className="text-[10.5px] font-normal text-ink-faint">
              {verification.verifier ?? "independent verifier"} · independent · $0
            </span>
          </p>
        </div>
        <StatusWord tone={meta} working={working} />
      </div>

      {working && (
        <p className="mt-1 flex items-center gap-1.5 text-[11.5px] text-ink-faint">
          <Loader2 size={11} className="animate-spin" aria-hidden />
          Checking the combined miner answers…
        </p>
      )}
      {verification.verdict && (
        <p className="mt-1.5 text-[12px] text-ink">
          <span className="font-semibold">Verdict:</span> {verification.verdict}
        </p>
      )}
      {verification.summary && (
        <p className="mt-0.5 text-[12px] leading-relaxed text-ink-soft">{verification.summary}</p>
      )}
      {verification.reason && verification.reason !== verification.summary && verification.status !== "not_run" && (
        <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-faint">{verification.reason}</p>
      )}
      {verification.counts && (
        <p className="tabular mt-1 text-[11px] text-ink-soft">
          {verification.counts.verified} verified · {verification.counts.contradicted} contradicted ·{" "}
          {verification.counts.missingEvidence} missing evidence
        </p>
      )}
      {verification.status === "unavailable" && verification.error && (
        <p className="mt-1.5 text-[11px] leading-relaxed text-amber-deep">
          The verifier could not be reached, so this run is not verified. {verification.error}
        </p>
      )}
      {verification.status === "not_run" && verification.reason && (
        <p className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">{verification.reason}</p>
      )}

      <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-ink-faint">
        <span className="tabular">checked {shortTime(verification.checkedAt)}</span>
        {verification.verifierMinerId && <span>miner #{verification.verifierMinerId}</span>}
        {run.spendUsdCents === 0 ? (
          <span>free · $0 spent</span>
        ) : (
          <span>
            spent {money(run.spendUsdCents)}
            {run.spendLimitUsdCents ? ` of ${money(run.spendLimitUsdCents)} ceiling` : ""}
          </span>
        )}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Brief                                                               */
/* ------------------------------------------------------------------ */

/** Fallback brief for runs stored before the server started attaching one. */
function resolvedBrief(run: HiveRun): HiveBriefItem[] {
  return run.brief && run.brief.length > 0 ? run.brief : buildHiveBrief(run);
}

function Brief({ brief, verification }: { brief: HiveBriefItem[]; verification?: HiveVerification }) {
  if (brief.length === 0) return null;
  return (
    <div className="mt-4 overflow-hidden rounded-2xl border border-edge/60 bg-gradient-to-br from-panel/80 via-panel/60 to-panel-2/40 p-4 backdrop-blur-md shadow-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="x-label flex items-center gap-1.5">
          <span className="size-1.5 rounded-full bg-teal" aria-hidden />
          Brief
        </p>
        <p className="text-[10px] text-ink-faint">
          Agree = deep verifier verified (opt-in) · Conflict = contradicted · Unknown = not verified or not run
        </p>
      </div>
      {verification && verification.status !== "not_run" && (verification.summary || verification.reason || verification.verdict) && (
        <div className="mt-2 flex items-start gap-2.5 rounded-xl border border-teal/30 bg-teal/5 px-3 py-2.5 backdrop-blur-sm">
          <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-teal/20 text-teal">
            <CheckCircle2 size={12} aria-hidden />
          </span>
          <p className="min-w-0 text-[11.5px] leading-relaxed text-ink-soft">
            <span className="font-semibold text-teal">Verifier says:</span>{" "}
            {verification.summary ?? verification.reason ?? verification.verdict}
          </p>
        </div>
      )}
      <ul className="mt-2 space-y-2">
        {brief.map((item, index) => {
          const cmeta = CLAIM_META[item.status];
          const accent =
            item.status === "agree" ? "bg-teal" : item.status === "conflict" ? "bg-risk" : "bg-ink-faint";
          return (
            <li
              key={`${item.label}-${index}`}
              className="group relative overflow-hidden rounded-xl border border-edge/50 bg-panel-2/40 px-3 py-2.5 backdrop-blur-sm transition-colors hover:border-edge-strong"
            >
              <span className={`absolute inset-y-0 left-0 w-1 ${accent}`} aria-hidden />
              <div className="pl-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-[12px] font-semibold leading-snug text-ink">{item.label}</span>
                  <span className={`text-[9.5px] font-semibold uppercase tracking-wide ${cmeta.text}`}>{cmeta.label}</span>
                </div>
                <p className="mt-0.5 whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink-soft">{item.text}</p>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-ink-faint">
                  <span>source: {item.source}</span>
                  {item.derived && (
                    <span className="rounded border border-edge bg-panel/60 px-1.5 py-px uppercase tracking-wide">derived · not verifier-approved</span>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Run view                                                            */
/* ------------------------------------------------------------------ */

function RunView({
  run,
  deciding,
  decisionError,
  onDecision,
  briefRef,
  onRerun,
}: {
  run: HiveRun;
  deciding: boolean;
  decisionError: string | null;
  onDecision: (action: "approve" | "reject") => void;
  briefRef?: React.RefObject<HTMLDivElement | null>;
  onRerun?: (question: string) => void;
}) {
  const meta = RUN_META[run.status];
  const live = isInFlight(run);
  const paidAgents = run.plan.agents.filter((a) => a.paid);
  const planById = new Map(run.plan.agents.map((a) => [a.id, a]));
  const unverifiedCount = run.agents.filter((a) => a.status === "unverified").length;
  const runningCount = run.agents.filter((a) => a.status === "running").length;
  const gate = run.status === "awaiting_approval" && run.approval ? run.approval : null;
  const brief = resolvedBrief(run);
  const showBrief = brief.length > 0 && run.status !== "running";

  return (
    <div className="min-w-0 rounded-2xl border border-edge/60 bg-panel/70 p-4 backdrop-blur-md shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <h2 className="min-w-0 flex-1 break-words text-[15px] font-semibold leading-snug text-ink">{run.question}</h2>
        <div className="flex shrink-0 items-center gap-2">
          {onRerun && (
            <button
              type="button"
              onClick={() => onRerun(run.question)}
              className="text-[11px] font-medium text-ink-soft underline decoration-edge-strong underline-offset-2 hover:text-ink"
            >
              Re-run
            </button>
          )}
          <StatusWord tone={meta} working={live && run.status !== "awaiting_approval"} />
        </div>
      </div>

      {run.status === "completed" && (
        <div className="relative mt-3 overflow-hidden rounded-2xl border border-teal/40 bg-gradient-to-br from-teal/12 via-panel/60 to-panel-2/40 p-4 backdrop-blur-md shadow-card">
          <span className="absolute inset-y-0 left-0 w-1 bg-gradient-to-b from-teal to-teal-deep" aria-hidden />
          <div className="pl-2">
            <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-teal">
              <span className="inline-flex size-5 items-center justify-center rounded-full bg-teal/20">
                <CheckCircle2 size={13} aria-hidden />
              </span>
              Answer ready
            </p>
            <p className="mt-1.5 text-[14px] font-medium leading-relaxed text-ink">The combined answer is in the Brief below.</p>
            {run.verification.verdict && (
              <p className="mt-2 rounded-xl border border-teal/20 bg-panel/40 px-3 py-2 text-[12px] leading-relaxed text-ink-soft backdrop-blur-sm">
                <span className="font-semibold text-ink">Verifier:</span> {run.verification.verdict}
                {run.verification.summary ? ` — ${run.verification.summary}` : ""}
              </p>
            )}
          </div>
        </div>
      )}

      <p className="mt-0.5 text-[11px] leading-relaxed text-ink-faint">
        {run.plan.agents.length} miner{run.plan.agents.length === 1 ? "" : "s"} ·{" "}
        {run.plan.complexity === "hard" ? "multi-part" : "single check"} · started {shortTime(run.createdAt)}
        {run.plan.assessments && run.plan.assessments.length > 0
          ? ` · ${run.plan.assessments.length} judgement clause${run.plan.assessments.length === 1 ? "" : "s"}`
          : ""}
      </p>

      {run.plan.agents.length > 0 && (
        <div className="mt-2">
          <div className="flex items-center justify-between gap-2">
            <p className="x-label">Live flow</p>
            <p className="tabular text-[10px] text-ink-faint">
              {runningCount} running · {run.answered} answered / {run.plan.agents.length}
            </p>
          </div>
          <div className="mt-1">
            <HiveGraph run={run} planning={false} question={run.question} />
          </div>
        </div>
      )}

      <p className="mt-1.5 text-[11px] leading-relaxed text-ink-faint">{run.note}</p>

      {gate && (
        <div className="mt-3 rounded-xl border border-amber/50 bg-amber-soft/40 p-4">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-amber-deep">
            <ShieldAlert size={13} aria-hidden /> Approval needed — paid Telegraph agents
          </p>
          <p className="mt-1.5 text-[12px] leading-relaxed text-ink-soft">
            Approve this plan to run {paidAgents.length} paid ask(s), or reject to spend nothing.
          </p>
          <ul className="mt-2.5 space-y-1.5">
            {paidAgents.map((a) => (
              <li key={a.id} className="text-[11.5px] leading-relaxed text-ink-soft">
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
            Hard ceiling {money(gate.ceilingUsdCents)}.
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
        <div className="mt-2 text-[11.5px] leading-relaxed text-amber-deep">
          <span className="font-semibold">Uncovered intent(s):</span>{" "}
          {run.plan.uncovered.map((u) => (
            <span key={u.intent} className="mr-3 inline-block">
              <code>{u.intent}</code> — {u.reason}
            </span>
          ))}
        </div>
      )}

      {showBrief && (
        <div ref={briefRef ?? undefined} id="brief-anchor" data-brief-ref>
          <Brief brief={brief} verification={run.verification} />
        </div>
      )}

      {run.plan.agents.length > 0 && (
        <div className="mt-4 overflow-hidden rounded-2xl border border-edge/60 bg-gradient-to-br from-panel/80 via-panel/60 to-panel-2/40 p-4 backdrop-blur-md shadow-card">
          <div className="flex items-center justify-between gap-2">
            <p className="x-label flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-amber" aria-hidden />
              Miners · parallel · {paidAgents.length > 0 ? "free + paid Telegraph" : "free"}
            </p>
            <p className="tabular text-[10px] text-ink-faint">
              {run.answered} answered / {run.plan.agents.length}
              {unverifiedCount > 0 && ` · ${unverifiedCount} unverified paid`}
            </p>
          </div>
          <div className="mt-2 space-y-2">
            {run.agents.map((agent) => (
              <div key={agent.agentId} className="rounded-xl border border-edge/50 bg-panel-2/40 px-3 py-2.5 backdrop-blur-sm transition-colors hover:border-edge-strong">
                <AgentRow agent={agent} paidPlan={planById.get(agent.agentId)?.paid} />
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="mt-2">
        <VerifierBlock run={run} />
      </div>

      {run.error && run.status === "unavailable" && (
        <p className="mt-2 text-[11.5px] leading-relaxed text-ink-soft">{run.error}</p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export function HiveDashboard() {
  const [question, setQuestion] = useState(EXAMPLES[0].question);
  const [allowPaid, setAllowPaid] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [activeRun, setActiveRun] = useState<HiveRun | null>(null);
  const [runs, setRuns] = useState<HiveRun[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [payments, setPayments] = useState<PaymentModeInfo | null>(null);
  const [walletConnected, setWalletConnected] = useState(false);
  const [showAllRuns, setShowAllRuns] = useState(false);
  const [hasUserRun, setHasUserRun] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const runViewRef = useRef<HTMLDivElement>(null);
  const briefRef = useRef<HTMLDivElement>(null);
  const treasuryRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const update = () => setIsMobile(window.innerWidth < 640);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  const bottomRef = useRef<HTMLDivElement>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const programmaticRef = useRef(false);
  const lastScrollYRef = useRef(0);
  const lastScrollKeyRef = useRef<string | null>(null);
  // Auto-scroll is enabled when the user starts a run, even if the page is
  // not at the bottom. Scrolling up pauses it; scrolling back to the bottom
  // re-enables it. Before any run, ignore scroll position so we never disable
  // scrolling up front.
  useEffect(() => {
    if (hasUserRun && isMobile) setAutoScroll(true);
  }, [hasUserRun, isMobile]);
  useEffect(() => {
    if (!hasUserRun || !isMobile) return;
    lastScrollYRef.current = window.scrollY;
    const onScroll = () => {
      if (programmaticRef.current) return;
      const y = window.scrollY;
      const nearBottom =
        window.innerHeight + y >= document.documentElement.scrollHeight - 140;
      if (y < lastScrollYRef.current - 6) {
        // user scrolled up: pause auto-follow
        setAutoScroll(false);
      } else if (nearBottom) {
        setAutoScroll(true);
      }
      lastScrollYRef.current = y;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [hasUserRun, isMobile]);
  const [minerScores, setMinerScores] = useState<{
    totalMiners: number;
    scoredMiners: number;
    unscoredMiners: number;
    scoreRows: number;
    scoredIntents: number;
    latestEpoch: number | null;
    tape: Array<{ intent: string; label: string; minerName: string; minerSlug: string; score: number; rank: number | null; epoch: number | null }>;
  } | null>(null);
  const [scoresOpen, setScoresOpen] = useState(false);
  const [scoresLoading, setScoresLoading] = useState(false);
  const knownIdsRef = useRef<Set<string>>(new Set());
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeRun?.id ?? null;

  const getClientId = useCallback(() => {
    if (typeof window === "undefined") return "";
    let id = window.localStorage.getItem("hive-client-id");
    if (!id) {
      id = (crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)) + Date.now().toString(36);
      window.localStorage.setItem("hive-client-id", id);
    }
    return id;
  }, []);

  const loadRuns = useCallback(async (): Promise<HiveRun[] | null> => {
    try {
      const clientId = getClientId();
      const url = clientId ? `/api/hive?clientId=${encodeURIComponent(clientId)}` : "/api/hive";
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) return null;
      const body = (await res.json()) as { runs?: HiveRun[] };
      const list = Array.isArray(body.runs) ? body.runs : [];
      setRuns(list);
      return list;
    } catch {
      return null;
    }
  }, [getClientId]);

  // Load recent runs on mount and show the newest one.
  useEffect(() => {
    void loadRuns().then((list) => {
      if (list && list.length > 0) {
        setActiveRun((cur) => cur ?? list[0]);
      }
    });
  }, [loadRuns]);

  const refreshPaymentState = useCallback(() => {
    void fetch("/api/payments/mode", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<PaymentModeInfo>) : null))
      .then((info) => {
        if (info) setPayments(info);
      })
      .catch(() => {
        // mode unknown: keep the user-funded copy
      });
    void fetch("/api/session", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<{ mode?: string }>) : null))
      .then((body) => {
        setWalletConnected(body?.mode === "user" || body?.mode === "operator");
      })
      .catch(() => {
        setWalletConnected(false);
      });
  }, []);

  // Payment mode + wallet state, refreshed on mount and when the tab regains focus.
  useEffect(() => {
    refreshPaymentState();
    const onFocus = () => refreshPaymentState();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshPaymentState]);

  const treasury = payments?.active === true && !walletConnected;

  const fetchScores = useCallback(async () => {
    if (scoresLoading || minerScores) return;
    setScoresLoading(true);
    try {
      const res = await fetch("/api/miners/scores", { cache: "no-store" });
      if (res.ok) {
        const body = (await res.json()) as typeof minerScores;
        setMinerScores(body);
      }
    } catch {
      // leave unavailable
    } finally {
      setScoresLoading(false);
    }
  }, [scoresLoading, minerScores]);

  const live = submitting || isInFlight(activeRun);

  useEffect(() => {
    if (!hasUserRun || !isMobile) return;
    if (!autoScroll) return;
    const key = submitting
      ? "submitting"
      : `${activeRun?.id ?? "none"}:${activeRun?.status ?? "none"}`;
    if (key === lastScrollKeyRef.current) return;
    lastScrollKeyRef.current = key;
    // Follow the flow: while running, keep the latest progress in view;
    // when finished, land on the Answer ready / Brief section.
    let target: HTMLElement | null = null;
    let block: ScrollLogicalPosition = "start";
    if (!submitting && activeRun?.status === "completed") {
      target = briefRef.current;
      block = "start";
    } else {
      target = treasuryRef.current;
      block = "start";
    }
    if (!target) target = runViewRef.current;
    if (!target) return;
    programmaticRef.current = true;
    target.scrollIntoView({ behavior: "smooth", block });
    const finish = () => {
      programmaticRef.current = false;
      lastScrollYRef.current = window.scrollY;
      // keep following while the run is in flight; manual scroll-up still pauses via the listener
      setAutoScroll(true);
    };
    window.addEventListener("scrollend", finish, { once: true });
    window.setTimeout(finish, 1200);
  }, [autoScroll, live, activeRun, hasUserRun, isMobile]);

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

  const submit = useCallback(async (override?: string) => {
    const q = (override ?? question).trim();
    if (!q || submitting) return;
    setQuestion(q);
    setError(null);
    setSubmitting(true);
    setHasUserRun(true);
    setActiveRun(null);
    setAutoScroll(true);
    lastScrollKeyRef.current = null;
    const before = await loadRuns();
    knownIdsRef.current = new Set((before ?? []).map((r) => r.id));
    try {
      const res = await fetch("/api/hive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q, clientId: getClientId(), ...(allowPaid ? { paid: true } : {}) }),
      });
      const body = (await res.json().catch(() => null)) as { run?: HiveRun; error?: string } | null;
      if (!res.ok || !body?.run) {
        setError(typeof body?.error === "string" ? body.error : `The run failed to start (HTTP ${res.status}).`);
        return;
      }
      setDecisionError(null);
      setActiveRun(body.run);
      await loadRuns();
      refreshPaymentState();
    } catch {
      setError("The hive run could not be started. Check the connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }, [question, allowPaid, submitting, loadRuns, refreshPaymentState, getClientId]);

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
        const fresh = await fetch(`/api/hive?id=${encodeURIComponent(run.id)}&clientId=${encodeURIComponent(getClientId())}`, { cache: "no-store" });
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

  const paidHelper = treasury
    ? `Treasury Mode${
        payments?.usesLeft != null ? ` · ${payments.usesLeft} paid use${payments.usesLeft === 1 ? "" : "s"} left today` : ""
      }${payments?.unavailableReason ? ` · ${payments.unavailableReason}` : ""}`
    : allowPaid
      ? "Free run · paid agents wait for approval · $0 until then."
      : "Free run · $0 spent.";

  return (
    <div className="mx-auto max-w-[1240px] px-4 pb-10 pt-4 sm:px-6">
      {/* Masthead + composer: one open band, no cards. */}
      <header className="flex flex-col gap-2 border-b border-edge pb-3 lg:flex-row lg:items-end lg:justify-between lg:gap-8">
        <div className="min-w-0">
          <p className="x-eyebrow">Hive</p>
          <h1 className="x-display-2 mt-1 text-ink">One question. Several miners. One answer, with receipts.</h1>
        </div>
        <p className="max-w-[58ch] text-[12px] leading-relaxed text-ink-faint lg:text-right">
          Parallel checks across network miners. Each answer ships with its receipt; deep verification is opt-in.
        </p>
      </header>

      <section className="mt-3">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-end">
          <label className="min-w-0 flex-1">
            <span className="sr-only">Question</span>
            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void submit();
                }
              }}
              rows={2}
              placeholder="Ask a question for the hive…"
              className="block w-full resize-none border-0 border-b border-edge-strong bg-transparent px-0 py-1 font-display text-[17px] leading-snug text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-teal"
            />
          </label>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={submitting || question.trim().length === 0}
            className="group relative inline-flex shrink-0 items-center gap-2.5 overflow-hidden rounded-full border border-teal/50 bg-gradient-to-r from-teal/90 via-teal to-cyan-500 px-6 py-2.5 text-[13px] font-semibold text-night shadow-[0_6px_20px_-8px_rgba(45,212,191,0.6)] transition-all duration-300 hover:-translate-y-0.5 hover:shadow-[0_10px_28px_-8px_rgba(45,212,191,0.7)] active:translate-y-0 disabled:translate-y-0 disabled:opacity-40"
          >
            <span className="pointer-events-none absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-white/30 to-transparent transition-transform duration-700 group-hover:translate-x-full" />
            {submitting ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Play size={14} className="transition-transform duration-300 group-hover:translate-x-0.5" aria-hidden />}
            {submitting ? "Running…" : allowPaid ? "Run · paid if needed" : "Run"}
          </button>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="x-label">Try</span>
            {EXAMPLES.map((ex) => (
              <button
                key={ex.label}
                type="button"
                onClick={() => setQuestion(ex.question)}
                className="text-[11.5px] font-medium text-ink-soft underline decoration-edge-strong underline-offset-2 transition-colors hover:text-ink"
              >
                {ex.label}
              </button>
            ))}
          </div>
          <label className="flex items-start gap-2 text-[11.5px] leading-snug text-ink-soft lg:ml-auto lg:max-w-[62ch]">
            <input
              type="checkbox"
              checked={allowPaid}
              onChange={(e) => setAllowPaid(e.target.checked)}
              className="mt-0.5 accent-amber-deep"
            />
            <span>
              <span className="font-medium text-ink">
                Allow paid Telegraph agents for uncovered intents{treasury ? " — sponsored by the treasury." : "."}
              </span>
            </span>
          </label>
        </div>

        <div ref={treasuryRef} id="treasury-mode-anchor" data-treasury-ref className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-[11px] text-ink-faint">{paidHelper}</p>
          {treasury && (
            <span className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-amber-deep">
              <span className="size-1.5 rounded-full bg-amber" aria-hidden />
              Treasury Mode
            </span>
          )}
        </div>
        {error && (
          <p className="mt-2 text-[12px] leading-relaxed text-amber-deep">
            <CircleAlert size={12} className="mr-1 inline" aria-hidden />
            {error}
          </p>
        )}
      </section>

      <div className="mt-4 grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_270px] lg:items-start">
        <main className="min-w-0">
          {submitting && !activeRun ? (
            <div className="min-w-0 rounded-2xl border border-edge/60 bg-panel/70 p-4 backdrop-blur-md shadow-card">
              <div className="flex items-start justify-between gap-4">
                <h2 className="text-[15px] font-semibold leading-snug text-ink">Planning</h2>
                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-amber-deep">
                  <Loader2 size={10} className="animate-spin" aria-hidden /> Planning
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-ink-faint">Reading the live intent catalog and assigning miners…</p>
              <div className="mt-2 w-full">
                <HiveGraph run={null} planning question={question} />
              </div>
            </div>
          ) : activeRun ? (
            <div ref={runViewRef}>
              <RunView
                run={activeRun}
                deciding={deciding}
                decisionError={decisionError}
                onDecision={(action) => void decide(action)}
                briefRef={briefRef}
                onRerun={(q) => void submit(q)}
              />
            </div>
          ) : (
            <div className="min-w-0">
              <p className="x-label">Ready</p>
              <p className="mt-1 text-[13px] leading-relaxed text-ink-soft">
                Ask a question above. Each miner and the verifier will appear here as they work.
              </p>
            </div>
          )}
          <div ref={bottomRef} aria-hidden className="h-1" />
        </main>

        <aside className="min-w-0 space-y-4">
          <section className="rounded-2xl border border-edge/60 bg-panel/70 p-3 backdrop-blur-md shadow-card">
            <div className="flex items-baseline justify-between gap-2 border-b border-edge pb-1">
              <p className="x-label">Recent runs</p>
              <span className="tabular text-[10px] text-ink-faint">{runs.length}</span>
            </div>
            {runs.length === 0 ? (
              <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
                No stored runs yet. A run appears here as soon as it starts.
              </p>
            ) : (
              <>
                <ul className="divide-y divide-edge">
                {runs.slice(0, !isMobile || showAllRuns ? runs.length : 5).map((run) => {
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
                        className={`w-full border-l-2 py-1.5 pl-2 pr-1 text-left transition-colors ${
                          selected ? "border-teal" : "border-transparent hover:border-edge-strong"
                        } disabled:opacity-60`}
                      >
                        <span className={`line-clamp-2 block text-[11.5px] font-medium leading-snug ${selected ? "text-ink" : "text-ink-soft"}`}>
                          {run.question}
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-ink-faint">
                          <span className={`font-semibold uppercase tracking-wide ${meta.text}`}>{meta.label}</span>
                          <span className="tabular">{shortTime(run.createdAt)}</span>
                          <span>
                            {run.answered}/{run.plan.agents.length}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {isMobile && runs.length > 5 && (
                <button
                  type="button"
                  onClick={() => setShowAllRuns((v) => !v)}
                  className="mt-2 text-[11px] font-medium text-ink-soft underline decoration-edge-strong underline-offset-2 hover:text-ink"
                >
                  {showAllRuns ? "Show fewer" : `Show all ${runs.length} runs`}
                </button>
              )}
              </>
            )}
          </section>

          <details
            className="border-t border-edge pt-2"
            onToggle={(e) => {
              if ((e.target as HTMLDetailsElement).open) {
                setScoresOpen(true);
                void fetchScores();
              }
            }}
          >
            <summary className="flex cursor-pointer items-center justify-between text-[11px] font-medium tracking-[0.1em] text-ink-faint">
              Miner scores on the network
              <span className="x-chev" aria-hidden />
            </summary>
            <div className="mt-2 space-y-2 text-[11.5px] leading-relaxed text-ink-soft">
              {scoresLoading && <p className="text-ink-faint">Reading the node catalog…</p>}
              {!scoresLoading && !minerScores && <p className="text-ink-faint">Scores unavailable right now.</p>}
              {minerScores && (
                <>
                  <p className="text-ink-faint">
                    {minerScores.scoredMiners} of {minerScores.totalMiners} miners scored · {minerScores.scoreRows} score rows ·{" "}
                    {minerScores.scoredIntents} question types · latest epoch {minerScores.latestEpoch ?? "—"}
                  </p>
                  <ul className="divide-y divide-edge">
                    {minerScores.tape.slice(0, 8).map((t) => (
                      <li key={`${t.intent}-${t.minerSlug}`} className="flex items-baseline justify-between gap-2 py-1">
                        <span className="min-w-0 truncate">
                          <span className="font-medium text-ink">{t.label}</span>{" "}
                          <span className="text-ink-faint">{t.minerName}</span>
                        </span>
                        <span className="tabular shrink-0 text-ink-soft">{t.score.toFixed(3)}{t.rank != null ? ` · #${t.rank}` : ""}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </details>

          <details className="border-t border-edge pt-2">
            <summary className="flex cursor-pointer items-center justify-between text-[11px] font-medium tracking-[0.1em] text-ink-faint">
              How it runs
              <span className="x-chev" aria-hidden />
            </summary>
            <ol className="mt-2 space-y-1.5 text-[11.5px] leading-relaxed text-ink-soft">
              <li>
                <span className="font-medium text-ink">1 · Split.</span> The live intent catalog maps each clause to a
                miner on the network. A shared place carries across clauses.
              </li>
              <li>
                <span className="font-medium text-ink">2 · Ask in parallel.</span> Free miners answer for themselves.
                Refusals and failures stay visible.
              </li>
              <li>
                <span className="font-medium text-ink">3 · Verify.</span> By default each answer ships with its receipt (signal hash) and can be
                re-derived; the LLM judge over the combined answers is opt-in (NIGHTSHIFT_ASK_DEEP_VERIFY=1) and costs extra. When it runs, the brief says what it found.
              </li>
              <li>
                <span className="font-medium text-ink">4 · Paid.</span> Uncovered intents can use external Telegraph
                miners: sponsored under Treasury Mode, otherwise after you approve the exact plan.
              </li>
            </ol>
            <p className="mt-2 text-[10.5px] text-ink-faint">
              Machine view:{" "}
              <Link href="/api/hive" className="underline decoration-edge-strong underline-offset-2 hover:text-ink">
                /api/hive
              </Link>
            </p>
          </details>
        </aside>
      </div>
    </div>
  );
}
