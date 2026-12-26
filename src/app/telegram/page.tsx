"use client";

/**
 * The NIGHTSHIFT Telegram Mini App — the thin bootstrap in front of the
 * existing frontend, not a second frontend.
 *
 * Telegram's webview opens THIS page; the page proves the Telegram identity
 * (signed initData → /api/telegram/session), receives the same HttpOnly
 * session cookie the browser wallet sign-in issues, and then hands the user
 * to the real surfaces: Buyer Desk, investigations, agent commerce, miners,
 * activity. No NIGHTSHIFT screen is reimplemented here — inside the webview
 * those routes simply work, because the session is the web session.
 *
 * Unlinked identities get the honest /link instructions instead of a fake
 * sign-in. Payments never route through Telegram (no Stars checkout): all
 * money moves on Base through the ACP escrow, inside the Buyer Desk, signed
 * by the linked wallet — Telegram's Stars rule for digital goods is a
 * platform constraint, and on-chain escrow is also the payment that already
 * carries receipts and settlement.
 */

import { useCallback, useEffect, useState } from "react";

interface TelegramWebApp {
  initData?: string;
  ready(): void;
  expand(): void;
  themeParams?: Record<string, string>;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
  HapticFeedback?: { impactOccurred(style: string): void };
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

type SessionState =
  | { phase: "booting" }
  | { phase: "no-telegram" }
  | { phase: "unlinked"; firstName: string; code: string | null; telegramUserId: number | null }
  | { phase: "linked"; firstName: string; address: string; role: string }
  | { phase: "error"; detail: string };

const SURFACES: { href: string; title: string; detail: string }[] = [
  { href: "/buyer", title: "Buyer Desk", detail: "Purchase NIGHTSHIFT intelligence on the ACP protocol" },
  { href: "/desk", title: "Investigations", detail: "Open desk investigations and read their reports" },
  { href: "/intelligence", title: "Telegraph", detail: "Intents, miners and ranked intelligence" },
  { href: "/overview", title: "Agent Commerce", detail: "Marketplace, capacity and reseller packages" },
  { href: "/miners", title: "Miners", detail: "TALLYMARK-submitted miners and their results" },
  { href: "/activity", title: "Activity", detail: "Tasks, payments, deliveries and updates" },
];

function formatAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export default function TelegramMiniAppPage() {
  const [state, setState] = useState<SessionState>({ phase: "booting" });

  const authenticate = useCallback(async (webApp: TelegramWebApp) => {
    webApp.ready();
    webApp.expand();
    const themeBg = webApp.themeParams?.bg_color;
    if (themeBg) {
      webApp.setHeaderColor?.(themeBg);
      webApp.setBackgroundColor?.(themeBg);
    }
    try {
      const res = await fetch("/api/telegram/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData: webApp.initData ?? "" }),
      });
      const body = (await res.json()) as { mode?: string; firstName?: string; address?: string; role?: string; error?: string };
      if (!res.ok) {
        setState({ phase: "error", detail: body.error ?? `the session bridge refused (HTTP ${res.status})` });
        return;
      }
      if (body.mode === "user" && body.address) {
        setState({ phase: "linked", firstName: body.firstName ?? "there", address: body.address, role: body.role ?? "user" });
      } else if (body.mode === "unlinked") {
        // Self-service: this validated identity can issue its own one-time
        // code, so the unlinked view carries a working one-tap handoff to the
        // signing page instead of dead-ending in instructions.
        let code: string | null = null;
        let telegramUserId: number | null = null;
        try {
          const linkRes = await fetch("/api/telegram/link", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ initData: webApp.initData ?? "", createCode: true }),
          });
          const linkBody = (await linkRes.json()) as { code?: string; telegramUserId?: number };
          if (linkRes.ok && linkBody.code) {
            code = linkBody.code;
            telegramUserId = linkBody.telegramUserId ?? null;
          }
        } catch {
          // instructions-only fallback below
        }
        setState({ phase: "unlinked", firstName: body.firstName ?? "there", code, telegramUserId });
      } else {
        setState({ phase: "error", detail: "the session bridge answered in an unknown shape" });
      }
    } catch (err) {
      setState({ phase: "error", detail: err instanceof Error ? err.message : "the session bridge is unreachable" });
    }
  }, []);

  useEffect(() => {
    // Load Telegram's WebApp bridge, then authenticate as soon as it exists.
    // The script is idempotent on Telegram's side; polling keeps the flow
    // working whether the script arrives before or after React mounts.
    if (!document.querySelector('script[data-ns-telegram-sdk]')) {
      const script = document.createElement("script");
      script.src = "https://telegram.org/js/telegram-web-app.js";
      script.async = true;
      script.dataset.nsTelegramSdk = "1";
      document.head.appendChild(script);
    }
    let cancelled = false;
    let attempts = 0;
    const poll = window.setInterval(() => {
      attempts += 1;
      const webApp = window.Telegram?.WebApp;
      if (webApp && !cancelled) {
        window.clearInterval(poll);
        void authenticate(webApp);
      } else if (attempts > 40 && !cancelled) {
        window.clearInterval(poll);
        setState({ phase: "no-telegram" });
      }
    }, 150);
    return () => {
      cancelled = true;
      window.clearInterval(poll);
    };
  }, [authenticate]);

  const header =
    state.phase === "linked" || state.phase === "unlinked"
      ? `NIGHTSHIFT — ${state.firstName}`
      : "NIGHTSHIFT";

  return (
    <main className="mx-auto flex min-h-[100dvh] w-full max-w-xl flex-col gap-4 px-4 py-6 sm:px-6">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">{header}</h1>
          <p className="text-[11px] uppercase tracking-[0.14em] text-ink-faint">Telegram Mini App</p>
        </div>
        {state.phase === "linked" && (
          <span className="rounded-[6px] border border-edge bg-panel-2 px-2.5 py-1 text-[11px] text-ink-soft">
            {formatAddress(state.address)} · {state.role}
          </span>
        )}
      </header>

      {state.phase === "booting" && (
        <p className="text-sm text-ink-soft">Proving your Telegram identity…</p>
      )}

      {state.phase === "no-telegram" && (
        <div className="rounded-lg border border-edge bg-panel-2 px-4 py-4 text-sm leading-relaxed text-ink-soft">
          This page is the NIGHTSHIFT Mini App and expects to be opened from inside Telegram. Open the
          NIGHTSHIFT bot and use its menu button, or send /start.
        </div>
      )}

      {state.phase === "unlinked" && (
        <div className="rounded-lg border border-edge bg-panel-2 px-4 py-4 text-sm leading-relaxed text-ink-soft">
          <p>
            {state.firstName}, this Telegram account is not linked to a NIGHTSHIFT wallet yet — so there is no
            session to hand out, and nothing will be spent on anyone&apos;s behalf.
          </p>
          {state.code ? (
            <>
              <p className="mt-3">
                Your one-time code is ready: <span className="font-mono text-[15px] tracking-[0.15em] text-ink">{state.code}</span>
                {" "}(valid 15 minutes, bound to this Telegram account).
              </p>
              <a
                href={`/telegram/link?code=${state.code}${state.telegramUserId ? `&tg=${state.telegramUserId}` : ""}`}
                onClick={() => window.Telegram?.WebApp?.HapticFeedback?.impactOccurred("light")}
                className="mt-3 inline-block w-full rounded-lg border border-teal/50 bg-teal/10 px-3 py-2.5 text-center text-[13.5px] font-medium text-teal transition-colors hover:bg-teal/20"
              >
                Link your wallet — one signature
              </a>
              <p className="mt-2 text-[11.5px] leading-relaxed text-ink-faint">
                The signature proves ownership. It is NOT a transaction and moves no funds.
              </p>
            </>
          ) : (
            <ol className="mt-3 list-decimal space-y-1.5 pl-5">
              <li>Send <span className="font-medium text-ink">/link</span> to the NIGHTSHIFT bot — it replies with a one-time code, valid 15 minutes.</li>
              <li>Open this Mini App from the bot again, or tap the signing link in the bot&apos;s reply.</li>
              <li>Sign the link message with your wallet.</li>
            </ol>
          )}
        </div>
      )}

      {state.phase === "error" && (
        <div className="rounded-lg border border-edge bg-panel-2 px-4 py-4 text-sm leading-relaxed text-ink-soft">
          <p className="font-medium text-ink">The Mini App could not sign you in.</p>
          <p className="mt-1.5">{state.detail}</p>
          <p className="mt-3 text-[12px] text-ink-faint">
            Close and reopen the Mini App from Telegram to present a fresh signed identity.
          </p>
        </div>
      )}

      {state.phase === "linked" && (
        <>
          <p className="text-sm leading-relaxed text-ink-soft">
            Session issued for <span className="font-medium text-ink">{formatAddress(state.address)}</span> ({state.role}).
            Every surface below is the production frontend inside Telegram&apos;s webview.
          </p>
          <div className="grid gap-2.5">
            {SURFACES.map((s) => (
              <a
                key={s.href}
                href={s.href}
                onClick={() => window.Telegram?.WebApp?.HapticFeedback?.impactOccurred("light")}
                className="flex flex-col gap-0.5 rounded-lg border border-edge bg-panel-2 px-4 py-3 transition-colors hover:bg-panel"
              >
                <span className="text-sm font-medium text-ink">{s.title}</span>
                <span className="text-[12px] leading-relaxed text-ink-soft">{s.detail}</span>
              </a>
            ))}
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">
            Payments never run through Telegram: purchases move on Base through the ACP escrow, signed by your
            wallet in the Buyer Desk, with receipts and settlement on-chain. Telegram Stars are not used for
            NIGHTSHIFT services.
          </p>
        </>
      )}
    </main>
  );
}
