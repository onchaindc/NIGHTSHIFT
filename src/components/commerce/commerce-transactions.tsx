"use client";

/**
 * Orders & settlements — the caller's commerce engine transactions across all
 * four capabilities, with the honest stage vocabulary and exactly the actions
 * their role allows. Every funding block renders the rail's own note, so a
 * direct credit transfer can never be mistaken for escrow, and an internal
 * record can never be mistaken for a payment.
 */

import { useCallback, useEffect, useState } from "react";

import { friendlyNetworkError } from "@/lib/api/client-errors";
import type { CommerceTransaction } from "@/lib/commerce/engine-types";
import { EmptyNote, FormRow, MicroHeading, Panel, StateChip, TextArea, TextInput } from "./ui-bits";

type TxView = CommerceTransaction & { railLabel: string; stageLabel: string; fundingNote: string; settleNote: string };

const STAGE_TONE: Record<string, "teal" | "amber" | "risk" | "faint"> = {
  agreed: "faint",
  authorized: "amber",
  funded: "amber",
  in_progress: "amber",
  delivered: "amber",
  accepted: "teal",
  disputed: "risk",
  settled: "teal",
  cancelled: "faint",
};

export function CommerceTransactions({ buyerAddress }: { buyerAddress: string | null }) {
  const [transactions, setTransactions] = useState<TxView[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { note?: string; url?: string; acpJobKey?: string; reason?: string }>>({});

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/commerce/transactions", { cache: "no-store" });
      const body = (await res.json()) as { transactions?: TxView[] };
      setTransactions(res.ok ? body.transactions ?? [] : []);
    } catch {
      setTransactions([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(id: string, action: string, extra: Record<string, unknown> = {}) {
    setBusy(`${id}:${action}`);
    setError(null);
    try {
      const res = await fetch("/api/commerce/transactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id, ...extra }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(body.error ?? `the action was refused (${res.status})`);
        return;
      }
      await load();
    } catch (err) {
      setError(friendlyNetworkError(err));
    } finally {
      setBusy(null);
    }
  }

  if (transactions === null) {
    return <EmptyNote>Loading your orders…</EmptyNote>;
  }
  if (transactions.length === 0) {
    return (
      <div className="space-y-2">
        <MicroHeading>Orders & settlements</MicroHeading>
        <EmptyNote>
          No transactions yet. Accepting a marketplace offer, booking a Capacity service or ordering a reseller package records an agreement here —
          then it moves through authorization, funding, delivery, acceptance and settlement, each stage labeled for what actually happened.
        </EmptyNote>
      </div>
    );
  }

  const draft = (id: string) => drafts[id] ?? {};
  const setDraft = (id: string, patch: { note?: string; url?: string; acpJobKey?: string; reason?: string }) =>
    setDrafts((p) => ({ ...p, [id]: { ...(p[id] ?? {}), ...patch } }));

  return (
    <div className="space-y-2.5">
      <MicroHeading>Orders & settlements — the shared transaction lifecycle</MicroHeading>
      <p className="text-[11.5px] leading-relaxed text-ink-faint">
        Agreeing is not paying; a delivery note is not verified fulfillment; acceptance is not settlement. Each stage below says exactly where the money
        is — or that there is none.
      </p>
      {error && <p className="text-[12px] leading-relaxed text-risk">{error}</p>}
      {transactions.map((tx) => {
        const isBuyer = buyerAddress !== null && tx.buyerWallet === buyerAddress.toLowerCase();
        const isProvider = buyerAddress !== null && tx.providerWallet === buyerAddress.toLowerCase();
        const d = draft(tx.id);
        const waiting = busy !== null;
        return (
          <Panel key={tx.id} className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <StateChip tone={STAGE_TONE[tx.stage] ?? "faint"}>{tx.stageLabel}</StateChip>
              <span className="rounded-md border border-edge px-2 py-0.5 text-[10.5px] text-ink-faint">{tx.railLabel}</span>
              <span className="tabular ml-auto text-[12px] font-semibold text-ink">{(tx.priceUsdCents / 100).toFixed(2)} USD</span>
            </div>
            <p className="text-[13px] font-medium leading-snug text-ink">{tx.title}</p>
            <p className="tabular text-[11px] text-ink-faint">{tx.reference} · source: {tx.source.label}</p>
            <div className="space-y-1 border-l-2 border-edge pl-2.5">
              <p className="text-[11.5px] leading-relaxed text-ink-soft"><span className="font-medium">Scope:</span> {tx.scope.summary}</p>
              <p className="text-[11.5px] leading-relaxed text-ink-soft"><span className="font-medium">Buyer will check against:</span> {tx.scope.acceptanceCriteria}</p>
              {tx.scope.deadline && <p className="text-[11.5px] leading-relaxed text-ink-soft"><span className="font-medium">Deadline:</span> {tx.scope.deadline}</p>}
            </div>

            {/* Funding — the honest rail note, always visible */}
            <div className="space-y-1 rounded-lg border border-edge bg-panel-2 px-2.5 py-2">
              <p className="text-[11.5px] font-medium text-ink">
                Funding: {tx.funding.state === "not_applicable" ? "not applicable on this rail" : tx.funding.state}
                {tx.funding.confirmedAt && <span className="text-ink-faint"> · {new Date(tx.funding.confirmedAt).toLocaleString()}</span>}
              </p>
              <p className="text-[11px] leading-relaxed text-ink-faint">{tx.funding.note}</p>
              {tx.funding.state === "confirmed" && tx.funding.buyerBalanceAfterUsdCents !== undefined && (
                <p className="tabular text-[11px] text-ink-faint">
                  balances after transfer — buyer {tx.funding.buyerBalanceAfterUsdCents}¢ · provider {tx.funding.providerBalanceAfterUsdCents}¢
                </p>
              )}
              {tx.funding.acpJobKey && <p className="tabular text-[11px] text-ink-faint">ACP job {tx.funding.acpJobKey} (on-chain escrow)</p>}
            </div>

            {tx.delivery && (
              <div className="space-y-1 border-l-2 border-edge pl-2.5">
                <p className="text-[11.5px] leading-relaxed text-ink-soft"><span className="font-medium">Delivery:</span> {tx.delivery.note}</p>
                {tx.delivery.artifactUrl && (
                  <a href={tx.delivery.artifactUrl} target="_blank" rel="noreferrer" className="text-[11.5px] text-teal underline">Open delivery artifact</a>
                )}
              </div>
            )}
            {tx.acceptance && (
              <p className="text-[11.5px] leading-relaxed text-ink-soft">
                <span className="font-medium">{tx.acceptance.decision === "accepted" ? "Buyer accepted" : "Buyer disputed"}:</span>
                {tx.acceptance.note ?? " (no note)"} — a review record, not a settlement.
              </p>
            )}
            {tx.settlement && (
              <div className="space-y-1 rounded-lg border border-teal/30 bg-teal/5 px-2.5 py-2">
                <p className="text-[11.5px] font-medium text-teal">{tx.settlement.kind === "record_only" ? "Reconciled as a record" : tx.settlement.kind === "ledger_transfer_reconciled" ? "Transfer reconciled" : "Escrow settled on-chain"}</p>
                <p className="text-[11px] leading-relaxed text-ink-soft">{tx.settlement.note}</p>
                {tx.settlement.realizedMarginUsdCents !== undefined && (
                  <p className="tabular text-[11px] text-ink-soft">realized margin {tx.settlement.realizedMarginUsdCents}¢ · component costs {tx.settlement.actualComponentCostUsdCents ?? 0}¢</p>
                )}
                {tx.receiptId && <p className="tabular text-[11px] text-ink-faint">receipt {tx.receiptId.slice(0, 8)}… (hash-chained)</p>}
              </div>
            )}

            {/* Actions — role-gated, stage-gated by the engine */}
            {isBuyer && tx.stage === "agreed" && (
              <FormRow>
                <button type="button" disabled={waiting} onClick={() => void act(tx.id, "authorize")} className="btn-primary !min-h-8 !text-[11.5px]">
                  Authorize these exact terms
                </button>
                <button type="button" disabled={waiting} onClick={() => void act(tx.id, "cancel", { reason: d.reason })} className="btn-quiet !min-h-8 !text-[11.5px]">
                  Decline & cancel
                </button>
              </FormRow>
            )}
            {isBuyer && tx.stage === "authorized" && tx.rail === "in_app_credit" && (
              <FormRow>
                <button type="button" disabled={waiting} onClick={() => void act(tx.id, "fund")} className="btn-primary !min-h-8 !text-[11.5px]">
                  Fund — direct credit transfer ({(tx.priceUsdCents / 100).toFixed(2)} USD, not escrow)
                </button>
              </FormRow>
            )}
            {isBuyer && tx.stage === "authorized" && tx.rail === "acp_escrow" && (
              <div className="space-y-1.5">
                <TextInput
                  placeholder="chainId:jobId of your funded ACP job"
                  value={d.acpJobKey ?? ""}
                  onChange={(e) => setDraft(tx.id, { acpJobKey: e.target.value })}
                />
                <button type="button" disabled={waiting || !d.acpJobKey} onClick={() => void act(tx.id, "fund", { acpJobKey: d.acpJobKey })} className="btn-primary !min-h-8 !text-[11.5px]">
                  Verify escrow funding from my ACP job
                </button>
              </div>
            )}
            {isBuyer && tx.stage === "delivered" && (
              <div className="space-y-1.5">
                <TextArea
                  placeholder="Review note — what you checked the delivery against (optional)"
                  value={d.note ?? ""}
                  onChange={(e) => setDraft(tx.id, { note: e.target.value })}
                />
                <FormRow>
                  <button type="button" disabled={waiting} onClick={() => void act(tx.id, "review", { decision: "accept", note: d.note })} className="btn-primary !min-h-8 !text-[11.5px]">
                    Accept delivery
                  </button>
                  <button type="button" disabled={waiting} onClick={() => void act(tx.id, "review", { decision: "reject", note: d.note })} className="btn-quiet !min-h-8 !text-[11.5px]">
                    Dispute — changes requested
                  </button>
                </FormRow>
              </div>
            )}
            {(isBuyer || isProvider) && tx.stage === "accepted" && (
              <button type="button" disabled={waiting} onClick={() => void act(tx.id, "settle")} className="btn-primary !min-h-8 !text-[11.5px]">
                Record settlement — write the receipt
              </button>
            )}
            {isProvider && (tx.stage === "authorized" || tx.stage === "funded") && (
              <button type="button" disabled={waiting} onClick={() => void act(tx.id, "start")} className="btn-primary !min-h-8 !text-[11.5px]">
                Start work
              </button>
            )}
            {isProvider && (tx.stage === "in_progress" || tx.stage === "disputed") && (
              <div className="space-y-1.5">
                <TextArea
                  placeholder="Delivery note — what was completed, where the evidence lives"
                  value={d.note ?? ""}
                  onChange={(e) => setDraft(tx.id, { note: e.target.value })}
                />
                <TextInput
                  placeholder="Artifact URL (optional, http(s))"
                  value={d.url ?? ""}
                  onChange={(e) => setDraft(tx.id, { url: e.target.value })}
                />
                <button type="button" disabled={waiting || !d.note} onClick={() => void act(tx.id, "deliver", { note: d.note, artifactUrl: d.url })} className="btn-primary !min-h-8 !text-[11.5px]">
                  Submit delivery for buyer review
                </button>
              </div>
            )}
            {isProvider && tx.rail === "in_app_credit" && tx.funding.state === "confirmed" && tx.stage !== "settled" && tx.stage !== "cancelled" && (
              <button type="button" disabled={waiting} onClick={() => void act(tx.id, "refund", { reason: d.reason })} className="btn-quiet !min-h-8 !text-[11.5px]">
                Refund the buyer (provider action)
              </button>
            )}

            {tx.events.length > 0 && (
              <details className="text-[11px] text-ink-faint">
                <summary className="cursor-pointer select-none">History ({tx.events.length})</summary>
                <div className="mt-1 space-y-0.5">
                  {[...tx.events].slice(-6).map((e, i) => (
                    <p key={i} className="leading-relaxed">
                      {new Date(e.ts).toLocaleTimeString()} · {e.actor === "system" ? "system" : `${e.actor.slice(0, 6)}…${e.actor.slice(-4)}`} · {e.detail}
                    </p>
                  ))}
                </div>
              </details>
            )}
          </Panel>
        );
      })}
    </div>
  );
}
