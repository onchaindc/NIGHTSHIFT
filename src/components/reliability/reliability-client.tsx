"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, BadgeCheck, CircleAlert, Loader2, Radar, ShieldCheck, TrendingUp } from "lucide-react";

import { ReportDisclosure } from "@/components/report/collapsible";
import type { SlaAssessment, DegradationReport } from "@/lib/reliability/analysis";
import { buildServiceReport, type ReportInvestigation, type ReportVerification } from "@/lib/reliability/report";
import type { ProviderLiveStatus } from "@/lib/reliability/telemetry";

/**
 * Service Assurance client — the founder-directed workflow rendered as one
 * honest sequence: monitor (live provider feeds) → detect (labeled simulated
 * series) → investigate (Minds probe on the paid rail) → quantify (SLA breach
 * + recoverable credits) → verify (Praman cross-check) → report (evidence-
 * backed markdown). Every simulated input carries its label; nothing here
 * pretends an authorised SLA feed or executed contract is connected.
 */

interface Board {
  collectedAt: string;
  providers: ProviderLiveStatus[];
}

interface TelemetryMeta {
  simulated: boolean;
  label: string;
  windowMinutes: number;
  stepMinutes: number;
}

interface AssessResult {
  status: string;
  assessment: SlaAssessment;
  detection: DegradationReport;
  telemetry: TelemetryMeta;
}

interface InvestigateResult {
  status: "challenge" | "rejected" | "unavailable";
  intent: string;
  miner: string;
  offer?: { priceUsd: number | null; approvedOffer: Record<string, unknown> | null; rails: Array<Record<string, unknown>> | null };
  priceUsd?: number | null;
  status_code?: number;
  text?: string;
  detail?: string;
  node?: unknown;
}

interface PramanVerification {
  verdict: string;
  approved: boolean;
  counts: { verified: number; contradicted: number; missingEvidence: number };
  sha256Seal: string;
  summary: string | null;
  model: string | null;
  provenance?: { minerId: string; minerSlug: string; baseUrl: string; fetchedAt: string };
}

const money = (v: number): string => `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

const INDICATOR_TONE: Record<string, string> = {
  none: "text-teal",
  minor: "text-amber-deep",
  major: "text-amber-deep",
  critical: "text-risk",
  maintenance: "text-amber-deep",
};

const KIND_LABEL: Record<string, string> = {
  payments_network: "payments network",
  exchange_custody: "exchange / custody",
  cloud_edge: "cloud / edge",
  chain_infra: "chain infra",
};

const MERCHANT_DEFAULTS = { outageMinutes: 90, degradedMinutes: 240, transactionsPerMinute: 1200, avgOrderValueUsd: 45, monthlyProviderFeeUsd: 2500 };

export default function ReliabilityClient() {
  const [board, setBoard] = useState<Board | null>(null);
  const [boardState, setBoardState] = useState<"loading" | "ready" | "error">("loading");
  const [boardError, setBoardError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string>("coinbase");

  const [form, setForm] = useState(MERCHANT_DEFAULTS);
  const [assessState, setAssessState] = useState<"idle" | "assessing" | "done" | "error">("idle");
  const [assessError, setAssessError] = useState<string | null>(null);
  const [assess, setAssess] = useState<AssessResult | null>(null);

  const [host, setHost] = useState("api.stripe.com");
  const [invState, setInvState] = useState<"idle" | "probing" | "done" | "error">("idle");
  const [invError, setInvError] = useState<string | null>(null);
  const [investigation, setInvestigation] = useState<InvestigateResult | null>(null);

  const [verifyState, setVerifyState] = useState<"idle" | "verifying" | "done" | "error">("idle");
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verification, setVerification] = useState<PramanVerification | null>(null);

  const selected = board?.providers.find((p) => p.providerId === selectedId) ?? null;
  const providerName = selected?.name ?? selectedId;

  const loadBoard = useCallback(async () => {
    setBoardState("loading");
    setBoardError(null);
    try {
      const res = await fetch("/api/reliability/status", { cache: "no-store" });
      const body = (await res.json()) as { collectedAt?: string; providers?: ProviderLiveStatus[]; error?: string };
      if (res.ok && body.providers) {
        setBoard({ collectedAt: body.collectedAt ?? new Date().toISOString(), providers: body.providers });
        setBoardState("ready");
      } else {
        setBoardError(body.error ?? `HTTP ${res.status}`);
        setBoardState("error");
      }
    } catch (err) {
      setBoardError(err instanceof Error ? err.message : String(err));
      setBoardState("error");
    }
  }, []);

  useEffect(() => {
    void loadBoard();
  }, [loadBoard]);

  const runAssess = async () => {
    setAssessState("assessing");
    setAssessError(null);
    try {
      const res = await fetch("/api/reliability/assess", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId: selectedId, ...form }),
      });
      const body = (await res.json()) as AssessResult & { error?: string };
      if (res.ok && body.assessment) {
        setAssess(body);
        setAssessState("done");
      } else {
        setAssessError(body.error ?? `HTTP ${res.status}`);
        setAssessState("error");
      }
    } catch (err) {
      setAssessError(err instanceof Error ? err.message : String(err));
      setAssessState("error");
    }
  };

  const runInvestigate = async () => {
    setInvState("probing");
    setInvError(null);
    try {
      const res = await fetch("/api/reliability/investigate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId: selectedId, host }),
      });
      const body = (await res.json()) as InvestigateResult & { error?: string };
      if (res.ok && body.status) {
        setInvestigation(body);
        setInvState("done");
      } else {
        setInvError(body.error ?? `HTTP ${res.status}`);
        setInvState("error");
      }
    } catch (err) {
      setInvError(err instanceof Error ? err.message : String(err));
      setInvState("error");
    }
  };

  const runVerify = async () => {
    setVerifyState("verifying");
    setVerifyError(null);
    if (!assess) {
      setVerifyError("Run the assessment first — there is nothing to verify yet.");
      setVerifyState("error");
      return;
    }
    const a = assess.assessment;
    const question = `Verify the SLA breach quantification for ${a.providerName}: availability ${a.availabilityPct}% against a ${a.uptimeTargetPct}% target, ${a.affectedTransactions} transactions affected across ${a.outageMinutes} outage minutes, revenue at risk $${a.revenueAtRiskUsd}, recoverable service credit $${a.creditUsd} (${a.creditPct}% tier).`;
    const answer = a.breakdown.join(" ");
    try {
      const res = await fetch("/api/agent/verify-output", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, answer, evidence: [{ source: "NIGHTSHIFT Service Assurance assessment", formulas: a.breakdown }] }),
      });
      const body = (await res.json()) as { status?: string; verification?: PramanVerification; error?: string };
      if (res.ok && body.verification) {
        setVerification(body.verification);
        setVerifyState("done");
      } else {
        setVerifyError(body.error ?? `HTTP ${res.status}`);
        setVerifyState("error");
      }
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : String(err));
      setVerifyState("error");
    }
  };

  const report = buildServiceReport({
    providerName,
    providerKind: KIND_LABEL[selected?.kind ?? ""] ?? selected?.kind ?? "unknown",
    preparedAt: new Date().toISOString(),
    live: selected,
    detection: assess?.detection ?? null,
    telemetrySimulated: assess?.telemetry.simulated ?? true,
    assessment: assess?.assessment ?? null,
    verification,
    investigation: investigation
      ? ({
          outcomeKind: investigation.status,
          intent: investigation.intent,
          miner: investigation.miner,
          priceUsd: investigation.offer?.priceUsd ?? investigation.priceUsd ?? null,
          detail: investigation.text ?? investigation.detail ?? null,
        } satisfies ReportInvestigation)
      : null,
  });

  const numberField = (label: string, key: keyof typeof MERCHANT_DEFAULTS, step: number) => (
    <label className="block">
      <span className="x-label">{label}</span>
      <input
        type="number"
        min={0}
        step={step}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: Math.max(0, Number(e.target.value) || 0) })}
        className="mt-1 w-full rounded-lg border border-edge bg-panel-2 p-2 text-[12.5px] tabular text-ink"
      />
    </label>
  );

  return (
    <div className="mx-auto max-w-6xl px-4 pb-16 pt-8 sm:px-6">
      <p className="x-label">Service Assurance · #44 anchor + #42 intelligence layer</p>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight text-ink">Payment infrastructure reliability</h1>
      <p className="mt-2 max-w-3xl text-[13px] leading-relaxed text-ink-soft">
        One workflow for payment businesses, exchanges and custodians: monitor critical infrastructure providers,
        detect degradation before outages, investigate with specialist Minds, quantify affected transactions and
        recoverable SLA credits, cross-check with an independent verifier, and carry the evidence out as a report.
        Live status feeds are public provider pages; telemetry analysis and SLA terms are clearly labeled
        demonstrations until authorised feeds and executed contracts connect.
      </p>

      {/* 1 · Monitor — live board */}
      <section aria-label="Provider status board" className="mt-8 overflow-hidden rounded-xl border border-edge bg-panel">
        <div className="flex items-center justify-between border-b border-edge px-4 py-3 sm:px-5">
          <p className="x-label flex items-center gap-1.5">
            <Activity size={13} aria-hidden /> 1 · Monitor — live provider status
          </p>
          <button type="button" onClick={() => void loadBoard()} disabled={boardState === "loading"} className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel-2 px-3 py-1.5 text-[12px] text-ink hover:border-teal/40 disabled:opacity-50">
            {boardState === "loading" ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <Radar size={12} aria-hidden />} Refresh
          </button>
        </div>
        <div className="px-4 py-4 sm:px-5">
          {boardState === "error" && (
            <div className="rounded-lg border border-risk/40 bg-risk/5 p-3 text-[12.5px] text-risk">
              <p className="flex items-center gap-1.5 font-medium"><CircleAlert size={13} aria-hidden /> Board unavailable</p>
              <p className="mt-1 break-words [overflow-wrap:anywhere]">{boardError}</p>
            </div>
          )}
          {boardState === "loading" && (
            <p className="flex items-center gap-2 text-[12.5px] text-ink-soft"><Loader2 size={13} className="animate-spin" aria-hidden /> Collecting live status feeds…</p>
          )}
          {boardState === "ready" && board && (
            <>
              <p className="text-[12px] text-ink-faint">Collected {board.collectedAt} · public statuspage feeds, each answered or reported unreachable — never guessed.</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {board.providers.map((p) => {
                  const active = p.providerId === selectedId;
                  return (
                    <button
                      key={p.providerId}
                      type="button"
                      onClick={() => setSelectedId(p.providerId)}
                      aria-pressed={active}
                      className={`rounded-xl border p-3 text-left transition-colors ${active ? "border-teal/50 bg-teal-soft/30" : "border-edge bg-panel-2 hover:border-teal/30"}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-medium text-ink">{p.name}</span>
                        {p.reached ? (
                          <span className={`text-[11.5px] font-medium ${INDICATOR_TONE[p.indicator ?? ""] ?? "text-ink-faint"}`}>{p.indicator ?? "unknown"}</span>
                        ) : (
                          <span className="text-[11.5px] text-ink-faint">feed unreachable</span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11.5px] text-ink-faint">{KIND_LABEL[p.kind] ?? p.kind} · SLA target {p.sla.uptimeTargetPct}%</p>
                      {p.reached ? (
                        <p className="mt-1.5 text-[11.5px] text-ink-soft tabular">
                          open incidents {p.openIncidents.length} · components {p.components.length} · feed round trip {p.probeLatencyMs ?? "?"} ms
                        </p>
                      ) : (
                        <p className="mt-1.5 text-[11.5px] break-words [overflow-wrap:anywhere] text-ink-faint">{p.error}</p>
                      )}
                      {p.reached && p.openIncidents.length > 0 && (
                        <p className="mt-1 text-[11.5px] text-amber-deep">{p.openIncidents.map((i) => `"${i.title}"`).join(", ")}</p>
                      )}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </section>

      {/* 2 · Detect + 3 · Quantify */}
      <section aria-label="Detection and SLA assessment" className="mt-5 overflow-hidden rounded-xl border border-edge bg-panel">
        <div className="border-b border-edge px-4 py-3 sm:px-5">
          <p className="x-label flex items-center gap-1.5">
            <TrendingUp size={13} aria-hidden /> 2 · Detect &amp; 3 · Quantify — degradation and recoverable credits
          </p>
        </div>
        <div className="space-y-4 px-4 py-4 sm:px-5">
          <div className="rounded-lg border border-amber/40 bg-amber-soft/40 p-3 text-[12.5px] text-ink-soft">
            <p className="font-medium text-amber-deep">What is real and what is a demonstration</p>
            <p className="mt-1">
              The SLA math, credit ladder and formulas are real; the merchant numbers below are YOUR inputs; the
              telemetry series the detector runs on is a deterministic SIMULATED demonstration series (labeled), and
              the SLA terms are EXAMPLE schedules — real claims follow the executed contract.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {numberField("Outage minutes", "outageMinutes", 5)}
            {numberField("Degraded minutes (slow, up)", "degradedMinutes", 5)}
            {numberField("Transactions / minute", "transactionsPerMinute", 10)}
            {numberField("Avg order value ($)", "avgOrderValueUsd", 1)}
            {numberField("Monthly provider fee ($)", "monthlyProviderFeeUsd", 100)}
          </div>

          <button
            type="button"
            onClick={() => void runAssess()}
            disabled={assessState === "assessing"}
            className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel-2 px-3 py-1.5 text-[12.5px] text-ink hover:border-teal/40 disabled:opacity-50"
          >
            {assessState === "assessing" ? (
              <>
                <Loader2 size={13} className="animate-spin" aria-hidden /> Assessing…
              </>
            ) : (
              <>
                <TrendingUp size={13} aria-hidden /> Assess SLA position for {providerName}
              </>
            )}
          </button>

          {assessState === "error" && (
            <div className="rounded-lg border border-risk/40 bg-risk/5 p-3 text-[12.5px] text-risk">
              <p className="flex items-center gap-1.5 font-medium"><CircleAlert size={13} aria-hidden /> Assessment failed</p>
              <p className="mt-1 break-words [overflow-wrap:anywhere]">{assessError}</p>
            </div>
          )}

          {assessState === "done" && assess && (
            <div className="space-y-4">
              <div className={`rounded-lg border p-3 text-[12.5px] leading-relaxed ${assess.assessment.breach ? "border-risk/40 bg-risk/5" : "border-teal/40 bg-teal-soft/40"}`}>
                <p className={`flex items-center gap-1.5 font-medium ${assess.assessment.breach ? "text-risk" : "text-teal"}`}>
                  {assess.assessment.breach ? <CircleAlert size={13} aria-hidden /> : <BadgeCheck size={13} aria-hidden />}
                  {assess.assessment.breach ? "SLA breach on availability" : "No breach on availability"} — {assess.assessment.availabilityPct}% vs {assess.assessment.uptimeTargetPct}% target
                </p>
                <dl className="mt-2 grid gap-x-6 gap-y-1 text-[12px] sm:grid-cols-[210px_1fr]">
                  <dt className="text-ink-faint">Affected transactions</dt>
                  <dd className="tabular text-ink">{assess.assessment.affectedTransactions.toLocaleString("en-US")}</dd>
                  <dt className="text-ink-faint">Degraded (slow, up)</dt>
                  <dd className="tabular text-ink">{assess.assessment.degradedTransactions.toLocaleString("en-US")}</dd>
                  <dt className="text-ink-faint">Revenue at risk</dt>
                  <dd className="tabular text-ink">{money(assess.assessment.revenueAtRiskUsd)}</dd>
                  <dt className="text-ink-faint">Recoverable service credit</dt>
                  <dd className="tabular text-ink">
                    <strong>{money(assess.assessment.creditUsd)}</strong> — {assess.assessment.tierLabel} of the {money(assess.assessment.monthlyFeeUsd)} example monthly fee
                  </dd>
                </dl>
                <details className="mt-2">
                  <summary className="cursor-pointer text-[12px] text-ink-faint">Calculation breakdown</summary>
                  <ul className="mt-1 space-y-0.5 text-[12px] text-ink-soft tabular">
                    {assess.assessment.breakdown.map((b) => (
                      <li key={b}>{b}</li>
                    ))}
                  </ul>
                </details>
                <p className="mt-2 text-[11.5px] text-ink-faint">{assess.assessment.slaNote}</p>
              </div>

              <div className="rounded-lg border border-edge bg-panel-2 p-3 text-[12.5px] leading-relaxed">
                <p className="font-medium text-ink">
                  #42 degradation outlook: <span className={assess.detection.outlook === "degraded" ? "text-risk" : assess.detection.outlook === "deteriorating" ? "text-amber-deep" : "text-teal"}>{assess.detection.outlook}</span> (score {assess.detection.degradationScore}/100)
                </p>
                <p className="mt-1 text-ink-soft tabular">
                  {assess.detection.windowMinutes} min window · uptime {assess.detection.uptimePct}% · p50/p95 {assess.detection.latencyP50Ms}/{assess.detection.latencyP95Ms} ms · trend {assess.detection.trendMsPerHour >= 0 ? "+" : ""}{assess.detection.trendMsPerHour} ms/h · errors {assess.detection.earlyErrorRatePct}%→{assess.detection.lateErrorRatePct}% · outage {assess.detection.outageMinutes} min
                </p>
                <ul className="mt-1.5 space-y-0.5 text-[12px] text-ink-soft">
                  {assess.detection.signals.length ? (
                    assess.detection.signals.map((s) => (
                      <li key={s.code}>
                        <span className="text-ink">{s.code}</span> — {s.detail}
                      </li>
                    ))
                  ) : (
                    <li>No degradation signals fired for this window.</li>
                  )}
                </ul>
                <p className="mt-2 text-[11.5px] text-amber-deep">{assess.telemetry.label}</p>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 4 · Investigate */}
      <section aria-label="Network investigation" className="mt-5 overflow-hidden rounded-xl border border-edge bg-panel">
        <div className="border-b border-edge px-4 py-3 sm:px-5">
          <p className="x-label flex items-center gap-1.5">
            <Radar size={13} aria-hidden /> 4 · Investigate — specialist Minds on the paid rail
          </p>
        </div>
        <div className="space-y-4 px-4 py-4 sm:px-5">
          <p className="text-[12.5px] text-ink-soft">
            The unpaid probe prices a canonical SERVER_UPTIME_MONITOR ask pinned to the NIGHTSHIFT netmonitor miner —
            the same rail that settled four verified x402 payments. Payment completes in the Terminal after you
            approve the exact offer; nothing is ever signed here.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-0 flex-1 basis-64">
              <span className="x-label">Host to investigate</span>
              <input
                type="text"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="api.provider.com"
                className="mt-1 w-full rounded-lg border border-edge bg-panel-2 p-2 text-[12.5px] text-ink"
              />
            </label>
            <button
              type="button"
              onClick={() => void runInvestigate()}
              disabled={invState === "probing" || !host.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel-2 px-3 py-1.5 text-[12.5px] text-ink hover:border-teal/40 disabled:opacity-50"
            >
              {invState === "probing" ? (
                <>
                  <Loader2 size={13} className="animate-spin" aria-hidden /> Probing the node…
                </>
              ) : (
                <>
                  <Radar size={13} aria-hidden /> Probe the ask (free)
                </>
              )}
            </button>
          </div>

          {invState === "error" && (
            <div className="rounded-lg border border-risk/40 bg-risk/5 p-3 text-[12.5px] text-risk">
              <p className="flex items-center gap-1.5 font-medium"><CircleAlert size={13} aria-hidden /> Probe failed</p>
              <p className="mt-1 break-words [overflow-wrap:anywhere]">{invError}</p>
            </div>
          )}

          {invState === "done" && investigation && (
            <div className="rounded-lg border border-edge bg-panel-2 p-3 text-[12.5px] leading-relaxed">
              {investigation.status === "challenge" ? (
                <>
                  <p className="font-medium text-teal">Live offer priced — nothing signed</p>
                  <p className="mt-1 text-ink-soft tabular">
                    {investigation.miner} · ${investigation.offer?.priceUsd ?? investigation.priceUsd ?? "?"}/ask ·{" "}
                    {investigation.offer?.rails?.length ?? 0} signable rail(s) offered · approve in the Terminal to
                    settle and receive the answer.
                  </p>
                </>
              ) : investigation.status === "rejected" ? (
                <>
                  <p className="font-medium text-amber-deep">Node refused the ask</p>
                  <p className="mt-1 break-words [overflow-wrap:anywhere] text-ink-soft">
                    HTTP {investigation.status_code} · {investigation.text}
                  </p>
                </>
              ) : (
                <>
                  <p className="font-medium text-amber-deep">Node unavailable</p>
                  <p className="mt-1 break-words [overflow-wrap:anywhere] text-ink-soft">{investigation.detail}</p>
                </>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 5 · Verify */}
      <section aria-label="Independent verification" className="mt-5 overflow-hidden rounded-xl border border-edge bg-panel">
        <div className="border-b border-edge px-4 py-3 sm:px-5">
          <p className="x-label flex items-center gap-1.5">
            <ShieldCheck size={13} aria-hidden /> 5 · Verify — independent cross-check
          </p>
        </div>
        <div className="space-y-4 px-4 py-4 sm:px-5">
          <p className="text-[12.5px] text-ink-soft">
            The quantified claim goes to a live keyless verifier on the Telegraph network (resolved from the node
            catalog) — no wallet, no payment — and its verdict is shown verbatim. NIGHTSHIFT never edits or re-grades it.
          </p>
          <button
            type="button"
            onClick={() => void runVerify()}
            disabled={verifyState === "verifying"}
            className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel-2 px-3 py-1.5 text-[12.5px] text-ink hover:border-teal/40 disabled:opacity-50"
          >
            {verifyState === "verifying" ? (
              <>
                <Loader2 size={13} className="animate-spin" aria-hidden /> Verifying…
              </>
            ) : (
              <>
                <ShieldCheck size={13} aria-hidden /> Run the cross-check
              </>
            )}
          </button>

          {verifyState === "error" && (
            <div className="rounded-lg border border-risk/40 bg-risk/5 p-3 text-[12.5px] text-risk">
              <p className="flex items-center gap-1.5 font-medium"><CircleAlert size={13} aria-hidden /> Verifier unavailable</p>
              <p className="mt-1 break-words [overflow-wrap:anywhere]">{verifyError}</p>
            </div>
          )}

          {verifyState === "done" && verification && (
            <div className={`rounded-lg border p-3 text-[12.5px] leading-relaxed ${verification.approved ? "border-teal/40 bg-teal-soft/40" : "border-amber/40 bg-amber-soft/50"}`}>
              <p className={`flex items-center gap-1.5 font-medium ${verification.approved ? "text-teal" : "text-amber-deep"}`}>
                {verification.approved ? <BadgeCheck size={13} aria-hidden /> : <CircleAlert size={13} aria-hidden />} Verifier verdict: {verification.verdict}
              </p>
              {verification.provenance && (
                <p className="mt-1 text-ink-soft">
                  Verifier: miner #{verification.provenance.minerId} ({verification.provenance.minerSlug}) · {verification.provenance.baseUrl}
                </p>
              )}
              <p className="mt-1 text-ink-soft">
                verified {verification.counts.verified} · contradicted {verification.counts.contradicted} · missing evidence {verification.counts.missingEvidence}
              </p>
              {verification.summary && <p className="mt-1">{verification.summary}</p>}
              <p className="mt-1 break-all text-[11.5px] text-ink-faint tabular" title={verification.sha256Seal}>
                bundle seal {verification.sha256Seal.slice(0, 20)}… (the verifier&apos;s bundle seal, not a hash of this report)
              </p>
            </div>
          )}
        </div>
      </section>

      {/* 6 · Report */}
      <section aria-label="Evidence-backed report" className="mt-5 overflow-hidden rounded-xl border border-edge bg-panel">
        <div className="border-b border-edge px-4 py-3 sm:px-5">
          <p className="x-label">6 · Report — evidence-backed, carry it out</p>
        </div>
        <div className="px-4 py-4 sm:px-5">
          <ReportDisclosure title="Open the full report">
            <pre className="max-h-[480px] overflow-auto whitespace-pre-wrap break-words text-[12px] leading-relaxed text-ink-soft">{report}</pre>
          </ReportDisclosure>
        </div>
      </section>
    </div>
  );
}
