"use client";

import { useState } from "react";
import { BadgeCheck, CircleAlert, Loader2, ShieldCheck } from "lucide-react";

/**
 * Praman Desk cross-verification card (#55) — a second, independent opinion on
 * the paid answer, shown next to it. The claims are forwarded to the keyless
 * deterministic verifier of the independently operated Praman Desk miner
 * (Telegraph node miner #6314, praman-desk.vercel.app). No wallet, no
 * signature, no payment: this is a verification layer only, and the verdict
 * is displayed exactly as the verifier issued it.
 */

interface PramanCounts {
  verified: number;
  contradicted: number;
  missingEvidence: number;
}

interface PramanVerification {
  verdict: string;
  approved: boolean;
  counts: PramanCounts;
  sha256Seal: string;
  summary: string | null;
  reason: string | null;
  model: string | null;
  financialExposurePreventedUsd: number | null;
  latencyMs: number | null;
  provenance: { minerId: string; minerSlug: string; baseUrl: string; fetchedAt: string };
}

type CardState =
  | { kind: "idle" }
  | { kind: "verifying" }
  | { kind: "result"; verification: PramanVerification }
  | { kind: "error"; message: string };

function shortSeal(seal: string): string {
  return seal.length > 22 ? `${seal.slice(0, 20)}…${seal.slice(-6)}` : seal;
}

export default function PramanVerifyCard({ question, answer }: { question: string; answer: string }) {
  const [q, setQ] = useState(question);
  const [a, setA] = useState(answer);
  const [state, setState] = useState<CardState>({ kind: "idle" });

  const verify = async () => {
    setState({ kind: "verifying" });
    try {
      const res = await fetch("/api/agent/verify-output", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q, answer: a }),
      });
      const body = (await res.json()) as { status?: string; verification?: PramanVerification; error?: string };
      if (res.ok && body.verification) {
        setState({ kind: "result", verification: body.verification });
      } else {
        setState({ kind: "error", message: body.error ?? `HTTP ${res.status}` });
      }
    } catch (err) {
      setState({ kind: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };

  const verdictTone = (verification: PramanVerification): string => {
    if (verification.approved) return "border-teal/40 bg-teal-soft/40";
    if (verification.verdict.toUpperCase().includes("CONTRADICT")) return "border-risk/40 bg-risk/5";
    return "border-amber/40 bg-amber-soft/50";
  };

  const verdictTextTone = (verification: PramanVerification): string => {
    if (verification.approved) return "text-teal";
    if (verification.verdict.toUpperCase().includes("CONTRADICT")) return "text-risk";
    return "text-amber-deep";
  };

  return (
    <section aria-label="Praman Desk cross-verification" className="mt-5 overflow-hidden rounded-xl border border-edge bg-panel">
      <div className="border-b border-edge px-4 py-3 sm:px-5">
        <p className="x-label flex items-center gap-1.5">
          <ShieldCheck size={13} aria-hidden /> 4 · Praman Desk cross-verification
        </p>
      </div>
      <div className="space-y-4 px-4 py-4 sm:px-5">
        <p className="text-[12.5px] leading-relaxed text-ink-soft">
          A second, independent specialist opines on the same answer before you act on it. The claims below are
          forwarded to the keyless deterministic verifier operated by Praman Desk (Telegraph miner{" "}
          <span className="tabular">#{state.kind === "result" ? state.verification.provenance.minerId : "6314"}</span>
          ). No wallet, no signature, no payment — and the verdict is never edited here.
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="x-label">Question</span>
            <textarea
              value={q}
              onChange={(e) => setQ(e.target.value)}
              rows={2}
              maxLength={600}
              className="mt-1 w-full rounded-lg border border-edge bg-panel-2 p-2 text-[12.5px] text-ink"
            />
          </label>
          <label className="block">
            <span className="x-label">Answer to verify</span>
            <textarea
              value={a}
              onChange={(e) => setA(e.target.value)}
              rows={2}
              maxLength={8000}
              className="mt-1 w-full rounded-lg border border-edge bg-panel-2 p-2 text-[12.5px] text-ink"
            />
          </label>
        </div>

        <button
          type="button"
          onClick={verify}
          disabled={state.kind === "verifying" || (!q.trim() && !a.trim())}
          className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel-2 px-3 py-1.5 text-[12.5px] text-ink hover:border-teal/40 disabled:opacity-50"
        >
          {state.kind === "verifying" ? (
            <>
              <Loader2 size={13} className="animate-spin" aria-hidden /> Verifying with Praman Desk…
            </>
          ) : (
            <>
              <ShieldCheck size={13} aria-hidden /> Verify with Praman Desk
            </>
          )}
        </button>

        {state.kind === "error" && (
          <div className="rounded-lg border border-risk/40 bg-risk/5 p-3 text-[12.5px] text-risk">
            <p className="flex items-center gap-1.5 font-medium">
              <CircleAlert size={13} aria-hidden /> Verifier unavailable
            </p>
            <p className="mt-1 break-words [overflow-wrap:anywhere]">{state.message}</p>
          </div>
        )}

        {state.kind === "result" && (
          <div className={`rounded-lg border p-3 text-[12.5px] leading-relaxed ${verdictTone(state.verification)}`}>
            <p className={`flex items-center gap-1.5 font-medium ${verdictTextTone(state.verification)}`}>
              {state.verification.approved ? (
                <BadgeCheck size={13} aria-hidden />
              ) : (
                <CircleAlert size={13} aria-hidden />
              )}
              Praman Desk verdict: {state.verification.verdict}
            </p>
            <p className="mt-1 text-ink-soft">
              Verified {state.verification.counts.verified} · contradicted {state.verification.counts.contradicted} ·
              missing evidence {state.verification.counts.missingEvidence}
            </p>
            {state.verification.summary && <p className="mt-1">{state.verification.summary}</p>}
            <dl className="mt-2 grid gap-x-6 gap-y-1 text-[12px] sm:grid-cols-[170px_1fr]">
              <dt className="text-ink-faint">Verifier model</dt>
              <dd className="break-words text-ink">{state.verification.model ?? "—"}</dd>
              <dt className="text-ink-faint">Bundle seal</dt>
              <dd className="break-all tabular text-ink" title={state.verification.sha256Seal}>
                {shortSeal(state.verification.sha256Seal)}
                <span className="text-ink-faint"> (the verifier&apos;s bundle seal, not a hash of this answer)</span>
              </dd>
              {state.verification.financialExposurePreventedUsd !== null &&
                state.verification.financialExposurePreventedUsd > 0 && (
                  <>
                    <dt className="text-ink-faint">Exposure prevented</dt>
                    <dd className="tabular text-ink">${state.verification.financialExposurePreventedUsd}</dd>
                  </>
                )}
              {state.verification.latencyMs !== null && (
                <>
                  <dt className="text-ink-faint">Verifier latency</dt>
                  <dd className="tabular text-ink">{state.verification.latencyMs} ms</dd>
                </>
              )}
              <dt className="text-ink-faint">Provenance</dt>
              <dd className="break-words text-ink">
                miner #{state.verification.provenance.minerId} ({state.verification.provenance.minerSlug}) ·{" "}
                {state.verification.provenance.baseUrl}
              </dd>
            </dl>
          </div>
        )}
      </div>
    </section>
  );
}
