"use client";

import { useEffect, useState } from "react";
import { Landmark } from "lucide-react";

type PaymentModeInfo = {
  mode: "treasury" | "user";
  label: string;
  active: boolean;
  dailyUses: number;
  runLimitCents: number;
  dailyCapCents?: number;
  usesLeft?: number;
  unavailableReason?: string;
};

/**
 * The Wallet page's payment-mode notice. Under Treasury Mode it says, in
 * plain words, that paid requests are sponsored and no wallet is needed, and
 * what the daily allowance is. It renders nothing when payments are
 * user-funded again, so switching back removes it without a redesign.
 * Nothing here is secret: the public /api/payments/mode endpoint carries no
 * key material, address or balance.
 */
export function TreasuryModeCard() {
  const [info, setInfo] = useState<PaymentModeInfo | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/payments/mode", { cache: "no-store" })
      .then((res) => res.json())
      .then((body: PaymentModeInfo) => {
        if (alive) setInfo(body);
      })
      .catch(() => {
        if (alive) setInfo(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!info || info.mode !== "treasury") return null;
  const usesLeft = typeof info.usesLeft === "number" ? info.usesLeft : null;
  const runLimit = (info.runLimitCents / 100).toFixed(2);
  const dailyCap = typeof info.dailyCapCents === "number" ? (info.dailyCapCents / 100).toFixed(2) : null;

  return (
    <section
      aria-label="Payment mode"
      data-testid="treasury-mode-card"
      className="mt-5 overflow-hidden rounded-2xl border border-edge bg-panel p-5 sm:p-6"
    >
      <p className="x-label !mt-0 flex items-center gap-2">
        <Landmark size={13} aria-hidden /> Payment mode
      </p>
      <dl className="mt-3 grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-[auto_1fr]">
        <dt className="text-ink-faint">Status</dt>
        <dd className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ink">
          <span className="inline-flex items-center gap-1.5 font-medium text-teal">
            <span aria-hidden className="size-1.5 rounded-full bg-teal" /> Active
          </span>
          <span aria-hidden>·</span>
          <span>Treasury Mode</span>
        </dd>

        <dt className="text-ink-faint">Sponsor</dt>
        <dd className="max-w-[56ch] leading-relaxed text-ink-soft">
          Paid requests are currently sponsored by the NIGHTSHIFT treasury. No personal wallet connection required.
        </dd>

        <dt className="text-ink-faint">Daily allowance</dt>
        <dd className="text-ink">
          <span className="tabular">{info.dailyUses}</span> paid uses
          {usesLeft !== null ? <span className="text-ink-soft"> · {usesLeft} left for you today</span> : null}
        </dd>

        <dt className="text-ink-faint">Limits</dt>
        <dd className="leading-relaxed text-ink-soft">
          Up to {runLimit} USD per paid run{dailyCap ? `, ${dailyCap} USD a day for everyone together` : ""}. The allowance
          is enforced on the server and resets at 00:00 UTC.
        </dd>

        {info.unavailableReason ? (
          <>
            <dt className="text-ink-faint">Notice</dt>
            <dd className="leading-relaxed text-amber">{info.unavailableReason}</dd>
          </>
        ) : null}
      </dl>
    </section>
  );
}
