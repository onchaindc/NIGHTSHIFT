"use client";

/**
 * /telegram/link — the wallet-signing half of the Telegram account link.
 *
 * The bot's /link reply and the Mini App both point here with ?code=<one-time
 * code>&tg=<telegram user id>. The page builds the canonical link message
 * (code + telegram id + a fresh timestamp), the user signs it ONCE with their
 * wallet through Privy — the same flow as console sign-in, and it works
 * inside Telegram's webview where Privy offers its embedded wallets — and the
 * server stores the link after verifying the signature recovers the presented
 * address and the code belongs to that Telegram identity.
 *
 * The signature proves ownership; it is NOT a transaction. Manual mode: with
 * no query params the code and telegram id can be typed in (desktop use).
 */

import { Suspense, useCallback, useEffect, useState } from "react";
import { usePrivy, useSignMessage, useWallets } from "@privy-io/react-auth";
import { Link2, ShieldCheck } from "lucide-react";
import { useSearchParams } from "next/navigation";

import { buildTelegramLinkMessage } from "@/lib/telegram/link-message";

type FlowState =
  | { phase: "form" }
  | { phase: "busy" }
  | { phase: "done"; address: string; role: string }
  | { phase: "error"; detail: string };

function LinkFlow() {
  const search = useSearchParams();
  const { authenticated, login } = usePrivy();
  const { wallets } = useWallets();
  const { signMessage } = useSignMessage();

  const [code, setCode] = useState("");
  const [tgId, setTgId] = useState("");
  const [state, setState] = useState<FlowState>({ phase: "form" });
  const [bootstrapped, setBootstrapped] = useState(false);

  useEffect(() => {
    const qCode = (search.get("code") ?? "").trim().toUpperCase();
    const qTg = (search.get("tg") ?? "").trim();
    if (qCode) setCode(qCode);
    if (qTg) setTgId(qTg);
    setBootstrapped(true);
  }, [search]);

  const codeValid = /^[A-Za-z0-9]{6}$/.test(code.trim());
  const tgValid = /^\d{3,}$/.test(tgId.trim());

  const sign = useCallback(async () => {
    const wallet = wallets.find((w) => w.walletClientType === "privy") ?? wallets[0];
    if (!wallet) {
      setState({ phase: "error", detail: "No wallet available — log in first so Privy can create or connect one." });
      return;
    }
    setState({ phase: "busy" });
    try {
      const message = buildTelegramLinkMessage({
        code: code.trim().toUpperCase(),
        telegramUserId: Number(tgId.trim()),
        atIso: new Date().toISOString(),
      });
      const { signature } = await signMessage(
        { message },
        { address: wallet.address, uiOptions: { showWalletUIs: false } },
      );
      const res = await fetch("/api/telegram/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim().toUpperCase(), address: wallet.address, message, signature }),
      });
      const body = (await res.json()) as { error?: string; address?: string; role?: string };
      if (!res.ok) {
        setState({ phase: "error", detail: body.error ?? `the server refused the link (HTTP ${res.status})` });
        return;
      }
      setState({ phase: "done", address: body.address ?? wallet.address, role: body.role ?? "user" });
    } catch (err) {
      setState({ phase: "error", detail: err instanceof Error ? err.message : String(err) });
    }
  }, [code, tgId, wallets, signMessage]);

  return (
    <div className="mx-auto flex min-h-[100dvh] w-full max-w-md flex-col justify-center gap-4 px-4 py-8">
      <header>
        <h1 className="text-lg font-semibold tracking-tight">Link your wallet to Telegram</h1>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
          One signature, once: it proves the wallet is yours and binds it to your Telegram account. Not a
          transaction — no funds move, no gas.
        </p>
      </header>

      {state.phase === "done" ? (
        <div className="rounded-lg border border-edge bg-panel-2 px-4 py-4 text-sm leading-relaxed text-ink-soft">
          <p className="inline-flex items-center gap-1.5 font-medium text-teal">
            <ShieldCheck size={14} aria-hidden /> Linked
          </p>
          <p className="mt-2">
            <span className="font-medium text-ink">{state.address.slice(0, 6)}…{state.address.slice(-4)}</span> is now
            bound to your Telegram account as <span className="font-medium text-ink">{state.role}</span>.
          </p>
          <p className="mt-2">Reopen the NIGHTSHIFT Mini App from the bot menu — the session bridge will now sign you in.</p>
        </div>
      ) : (
        <div className="space-y-3">
          <label className="block text-[12px] font-medium text-ink-soft">
            One-time code (from the bot&apos;s /link reply)
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().slice(0, 6))}
              inputMode="text"
              autoCapitalize="characters"
              placeholder="557E24"
              className="mt-1 w-full rounded-lg border border-edge bg-panel px-3 py-2 font-mono text-[15px] tracking-[0.2em] text-ink outline-none focus:border-teal"
            />
          </label>
          <label className="block text-[12px] font-medium text-ink-soft">
            Telegram user id (prefilled from the bot&apos;s link)
            <input
              value={tgId}
              onChange={(e) => setTgId(e.target.value.replace(/[^0-9]/g, "").slice(0, 15))}
              inputMode="numeric"
              placeholder="123456789"
              className="mt-1 w-full rounded-lg border border-edge bg-panel px-3 py-2 font-mono text-[15px] text-ink outline-none focus:border-teal"
            />
          </label>

          {!authenticated ? (
            <button
              type="button"
              onClick={() => void login()}
              className="w-full rounded-lg border border-edge bg-panel px-3 py-2.5 text-[13.5px] font-medium text-ink transition-colors hover:border-teal hover:text-teal"
            >
              1. Log in / create wallet
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void sign()}
              disabled={!bootstrapped || !codeValid || !tgValid || state.phase === "busy"}
              className="w-full rounded-lg border border-teal/50 bg-teal/10 px-3 py-2.5 text-[13.5px] font-medium text-teal transition-colors hover:bg-teal/20 disabled:opacity-50"
            >
              {state.phase === "busy" ? "Check your wallet…" : "2. Sign the link message"}
            </button>
          )}

          <p className="text-[11.5px] leading-relaxed text-ink-faint">
            The code expires 15 minutes after /link. A refused signature, a different address, or a code bound to
            another Telegram account all fail closed — nothing is linked and nothing is spent.
          </p>
        </div>
      )}

      {state.phase === "error" && (
        <p role="alert" className="rounded-lg border border-edge bg-panel-2 px-3 py-2 text-[12.5px] leading-relaxed text-risk">
          {state.detail}
        </p>
      )}

      <p className="inline-flex items-center gap-1.5 text-[11px] text-ink-faint">
        <Link2 size={12} aria-hidden /> NIGHTSHIFT links Telegram ↔ wallet once, explicitly, and never moves funds on
        the strength of Telegram alone.
      </p>
    </div>
  );
}

export default function TelegramLinkPage() {
  return (
    <Suspense fallback={<main className="mx-auto max-w-md px-4 py-8 text-sm text-ink-soft">Loading…</main>}>
      <LinkFlow />
    </Suspense>
  );
}
