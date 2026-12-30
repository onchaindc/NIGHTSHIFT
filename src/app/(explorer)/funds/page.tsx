"use client";

import { usePrivy, useWallets, useConnectWallet, useCreateWallet, useSendTransaction } from "@privy-io/react-auth";
import { useCallback, useEffect, useState } from "react";
import { Copy, Check, Wallet, Plus, LogOut, ArrowDownToLine, ArrowUpFromLine, X, Coins, RefreshCw, ArrowRight, Terminal, ShoppingBag, History } from "lucide-react";

import { ModalShell } from "@/components/overlay/modal";
import { SpendAllowance } from "@/components/wallet/spend-allowance";
import { TreasuryModeCard } from "@/components/wallet/treasury-mode";
import { formatMicroUsd } from "@/lib/telegraph/ledger";

const SEPOLIA_RPCS = [
  "https://ethereum-sepolia-rpc.publicnode.com",
  "https://rpc.sepolia.org",
  "https://eth-sepolia.api.onfinality.io/public",
];
const SEPOLIA_CHAIN_ID = 11155111;
const TELEGRAPH_USDC = "0xcc194e1a843B658526D0D5C431f670028582Ae17";

async function rpc(method: string, params: unknown[]): Promise<string | null> {
  for (const url of SEPOLIA_RPCS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(8000),
      });
      const data = await res.json();
      if (data.result) return data.result as string;
    } catch {
      /* try next */
    }
  }
  return null;
}

async function fetchEthBalance(address: string): Promise<string | null> {
  const result = await rpc("eth_getBalance", [address, "latest"]);
  // null means "could not read", not "zero": showing 0 for a failed read is
  // what made a funded wallet look empty.
  if (!result) return null;
  const eth = Number(BigInt(result)) / 1e18;
  return eth.toFixed(6).replace(/\.?0+$/, "") || "0";
}

async function fetchTokenBalance(address: string, token: string): Promise<string | null> {
  const data = `0x70a08231${address.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;
  const result = await rpc("eth_call", [{ to: token, data }, "latest"]);
  if (!result) return null;
  if (result === "0x") return "0";
  const raw = BigInt(result);
  const val = Number(raw) / 1e6;
  return val.toFixed(2).replace(/\.?0+$/, "") || "0";
}

function shortAddr(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

type Balances = { eth: string | null; telegraph: string | null };

/**
 * What the last faucet action actually did, rendered INLINE in the wallet
 * card — the confirmation has to appear where the tap happened, not at the
 * bottom of a long page (the invisible notice is what caused triple mints).
 */
type MintFeedback = { tone: "ok" | "warn" | "err"; text: string; txHash?: string | null };

/**
 * THE wallet summary card. The page renders exactly one of these: the
 * wallet that signs in and owns files (the in-app wallet when it exists,
 * otherwise the connected one). Any second wallet collapses into a compact
 * row beneath it — never a second card repeating the same presentation.
 */
function WalletCard({
  label,
  address,
  ethBalance,
  telegraphUsdc,
  syncing,
  lastSynced,
  syncStalled,
  onDeposit,
  onWithdraw,
  onMint,
  minting,
  onRefresh,
  mintFeedback,
  mintCooldownUntil,
}: {
  label: string;
  address: string;
  ethBalance: string | null;
  telegraphUsdc: string | null;
  syncing?: boolean;
  lastSynced?: number | null;
  syncStalled?: boolean;
  onDeposit?: () => void;
  onWithdraw?: () => void;
  onMint?: () => void;
  minting?: boolean;
  onRefresh?: () => void;
  mintFeedback?: MintFeedback | null;
  mintCooldownUntil?: number | null;
}) {
  const [copied, setCopied] = useState(false);
  // Per-second countdown for the faucet cooldown label.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!mintCooldownUntil || mintCooldownUntil <= Date.now()) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [mintCooldownUntil]);
  const coolLeft = mintCooldownUntil ? Math.max(0, Math.ceil((mintCooldownUntil - now) / 1000)) : 0;
  const copy = () => {
    navigator.clipboard.writeText(address).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    });
  };
  const syncedAgo = lastSynced ? Math.max(0, Math.round((Date.now() - lastSynced) / 1000)) : null;
  const syncedLabel =
    syncedAgo === null
      ? "syncing…"
      : syncedAgo < 5
        ? "just now"
        : syncedAgo < 90
          ? `${syncedAgo}s ago`
          : `${Math.round(syncedAgo / 60)}m ago`;
  return (
    <div className="relative overflow-hidden rounded-2xl border border-edge bg-gradient-to-br from-panel via-panel to-teal/[0.04] p-6 shadow-sm">
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal/40 to-transparent" />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">{label}</p>
          <p className="mt-1 tabular text-[12.5px] text-ink-soft">{shortAddr(address)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              aria-label="Refresh balances"
              title={`Balances auto-sync every 15s · updated ${syncedLabel}`}
              className="grid h-8 w-8 place-items-center rounded-full text-ink-faint transition-colors hover:bg-panel-2 hover:text-ink"
            >
              <RefreshCw size={13} strokeWidth={1.8} className={syncing ? "motion-safe:animate-spin" : ""} />
            </button>
          )}
          <div className="grid h-9 w-9 place-items-center rounded-full bg-teal/10 text-teal">
            <Wallet size={16} strokeWidth={1.8} />
          </div>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-baseline gap-x-6 gap-y-3">
        <div>
          <p className="text-[34px] font-semibold tabular leading-none tracking-tight text-ink">
            {telegraphUsdc === null ? "…" : telegraphUsdc}
          </p>
          <p className="mt-1 text-[11px] font-medium uppercase tracking-wider text-ink-faint">
            Telegraph USDC · pays your asks
          </p>
        </div>
        <div>
          <p className="text-[18px] font-medium tabular leading-none text-ink-soft">
            {ethBalance === null ? "…" : ethBalance}
          </p>
          <p className="mt-1 text-[11px] font-medium uppercase tracking-wider text-ink-faint">ETH · gas</p>
        </div>
      </div>
      <p className="mt-2 text-[11px] text-ink-faint">
        Sepolia · auto-syncs every 15s · updated {syncedLabel}
        {syncStalled ? " · RPC flaky — retrying" : ""}
        {onMint ? " · the test mint is free, no gas needed" : ""}
      </p>

      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel-2 px-3 py-1.5 text-[12px] text-ink-soft transition-colors hover:border-teal hover:text-ink"
        >
          {copied ? <Check size={13} className="text-teal" /> : <Copy size={13} />}
          {copied ? "Copied" : "Copy address"}
        </button>
        {onMint && (
          <button
            type="button"
            onClick={onMint}
            disabled={minting || coolLeft > 0}
            title={coolLeft > 0 ? "The faucet tops up once a minute" : "Mints 10 Telegraph USDC (the token your asks spend) and adds 10.00 of in-app spend credit"}
            className="inline-flex items-center gap-1.5 rounded-lg border border-teal/40 bg-teal/10 px-3 py-1.5 text-[12px] text-teal transition-colors hover:bg-teal/15 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Coins size={13} />
            <span className="tabular">{minting ? "Minting…" : coolLeft > 0 ? `Minted ✓ · faucet ready in ${coolLeft}s` : "Mint 10 Telegraph USDC"}</span>
          </button>
        )}
        {onDeposit && (
          <button
            type="button"
            onClick={onDeposit}
            className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel-2 px-3 py-1.5 text-[12px] text-ink-soft transition-colors hover:border-teal hover:text-ink"
          >
            <ArrowDownToLine size={13} />
            Deposit
          </button>
        )}
        {onWithdraw && (
          <button
            type="button"
            onClick={onWithdraw}
            className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel-2 px-3 py-1.5 text-[12px] text-ink-soft transition-colors hover:border-teal hover:text-ink"
          >
            <ArrowUpFromLine size={13} />
            Withdraw
          </button>
        )}
      </div>

      {mintFeedback && (
        <p
          role="status"
          aria-live="polite"
          className={`mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3 py-2 text-[12.5px] leading-relaxed ${
            mintFeedback.tone === "ok"
              ? "border-teal/30 bg-teal/5 text-teal"
              : mintFeedback.tone === "warn"
                ? "border-amber/30 bg-amber/5 text-amber"
                : "border-risk/30 bg-risk/5 text-risk"
          }`}
        >
          {mintFeedback.tone === "err" ? <X size={13} className="shrink-0" aria-hidden /> : <Check size={13} className="shrink-0" aria-hidden />}
          <span className="min-w-0">{mintFeedback.text}</span>
          {mintFeedback.txHash && (
            <a
              href={`https://sepolia.etherscan.io/tx/${mintFeedback.txHash}`}
              target="_blank"
              rel="noreferrer"
              className="tabular shrink-0 underline underline-offset-2"
            >
              tx {mintFeedback.txHash.slice(0, 10)}…
            </a>
          )}
        </p>
      )}
    </div>
  );
}

/**
 * The second wallet, when one exists: a compact row, not a second summary
 * card. It repeats no card chrome — address once, balances inline once.
 */
function SecondaryWalletRow({
  kind,
  address,
  balances,
}: {
  kind: "in-app" | "connected";
  address: string;
  balances: Balances | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border border-edge bg-panel-3 px-4 py-2.5">
      <p className="min-w-0 text-[12px] text-ink-soft">
        Also connected · {kind === "in-app" ? "in-app wallet" : "external wallet"}{" "}
        <span className="tabular text-ink">{shortAddr(address)}</span>
      </p>
      <p className="tabular text-[11.5px] text-ink-faint">
        {balances?.telegraph ?? "…"} Telegraph USDC · {balances?.eth ?? "…"} ETH
      </p>
    </div>
  );
}

function WithdrawModal({
  fromAddress,
  onClose,
  onSent,
}: {
  fromAddress: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const { sendTransaction } = useSendTransaction();
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [hash, setHash] = useState<string | null>(null);

  const submit = async () => {
    setErr(null);
    setHash(null);
    if (!/^0x[a-fA-F0-9]{40}$/.test(to)) {
      setErr("Enter a valid 0x address.");
      return;
    }
    const eth = Number(amount);
    if (!Number.isFinite(eth) || eth <= 0) {
      setErr("Enter an amount greater than 0.");
      return;
    }
    const wei = BigInt(Math.round(eth * 1e18));
    setSending(true);
    try {
      const result = await sendTransaction(
        { to: to as `0x${string}`, value: wei, chainId: SEPOLIA_CHAIN_ID },
        { address: fromAddress },
      );
      setHash(result.hash);
      onSent();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Send failed");
    } finally {
      setSending(false);
    }
  };

  return (
    <ModalShell open onClose={onClose} label="Withdraw Sepolia ETH" width="max-w-sm">
        <div className="flex items-center justify-between">
          <p className="text-[14px] font-medium text-ink">Withdraw</p>
          <button type="button" onClick={onClose} className="grid h-9 w-9 place-items-center rounded text-ink-faint hover:text-ink">
            <X size={15} />
          </button>
        </div>
        <p className="mt-1 text-[12px] text-ink-faint">Send Sepolia ETH from your in-app wallet.</p>

        <label className="mt-4 block">
          <span className="text-[11px] uppercase tracking-wider text-ink-faint">To address</span>
          <input
            value={to}
            onChange={(e) => setTo(e.target.value.trim())}
            placeholder="0x…"
            autoFocus
            className="mt-1 w-full rounded-lg border border-edge bg-panel-2 px-3 py-2 tabular text-[13px] text-ink placeholder:text-ink-faint focus:border-teal/50 focus:outline-none"
          />
        </label>
        <label className="mt-3 block">
          <span className="text-[11px] uppercase tracking-wider text-ink-faint">Amount (ETH)</span>
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.01"
            inputMode="decimal"
            className="mt-1 w-full rounded-lg border border-edge bg-panel-2 px-3 py-2 tabular text-[13px] text-ink placeholder:text-ink-faint focus:border-teal/50 focus:outline-none"
          />
        </label>

        {err && <p className="mt-3 text-[12px] text-risk">{err}</p>}
        {hash && (
          <p className="mt-3 break-all text-[12px] text-teal">
            Sent. Tx: {hash.slice(0, 10)}…
          </p>
        )}

        <button
          type="button"
          onClick={submit}
          disabled={sending}
          className="btn-primary mt-4 w-full !min-h-10 disabled:opacity-60"
        >
          {sending ? "Sending…" : "Send"}
        </button>
    </ModalShell>
  );
}

interface CreditEntryView {
  ts: number;
  deltaUsdCents: number;
  balanceAfterUsdCents: number;
  label: string;
}

/**
 * THE user's own spend wallet: the in-app credit balance paid runs settle
 * against, with the history of what it actually paid for. This is the answer
 * to "which wallet pays?" — yours, not the deployment's.
 */
/**
 * The Telegraph node's ESCROW ledger for the primary wallet — the numbers
 * that actually decide whether the next ask can be paid. Deliberately a
 * different card from the wallet token balance: a deposit can sit fully held
 * against unbilled deliveries while the wallet itself looks rich, and that
 * gap is exactly what used to read as "no money" in the terminal.
 */
function EscrowCard({ sessionSignedIn, address }: { sessionSignedIn: boolean; address: string | null }) {
  const [ledger, setLedger] = useState<{ available: string | null; balance: string | null; unbilled: string | null } | null>(null);
  const [failed, setFailed] = useState<false | "auth" | "node">(false);
  const [syncing, setSyncing] = useState(false);

  const refresh = useCallback(async () => {
    if (!sessionSignedIn || !address) return;
    setSyncing(true);
    try {
      const res = await fetch("/api/wallet/escrow", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (!res.ok) {
        // A stale wallet session (401) and an unreachable node (everything
        // else) are different problems with different remedies — say which.
        setFailed(res.status === 401 ? "auth" : "node");
        return;
      }
      const body = (await res.json()) as { available?: string | null; balance?: string | null; unbilled?: string | null };
      setLedger({
        available: typeof body.available === "string" ? body.available : null,
        balance: typeof body.balance === "string" ? body.balance : null,
        unbilled: typeof body.unbilled === "string" ? body.unbilled : null,
      });
      setFailed(false);
    } catch {
      setFailed("node");
    } finally {
      setSyncing(false);
    }
  }, [sessionSignedIn, address]);

  useEffect(() => {
    void refresh();
    const poll = setInterval(() => void refresh(), 20_000);
    return () => clearInterval(poll);
  }, [refresh]);

  const micro = (v: string | null | undefined) => {
    if (v === null || v === undefined || !/^\d+$/.test(v)) return null;
    try {
      return formatMicroUsd(BigInt(v));
    } catch {
      return null;
    }
  };
  const available = micro(ledger?.available);
  const balance = micro(ledger?.balance);
  const unbilled = micro(ledger?.unbilled);
  const held = unbilled !== null && unbilled !== "0.00";

  return (
    <div className="rounded-xl border border-edge bg-panel px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className="text-[10.5px] font-medium uppercase tracking-wider text-ink-faint">
            Telegraph escrow · what the node lets the next ask spend
          </p>
          <p className="tabular text-[18px] font-semibold leading-none text-ink">
            {sessionSignedIn ? (failed === "auth" ? "—" : failed === "node" ? "unavailable" : available ?? "…") : "—"}
          </p>
          {sessionSignedIn && failed === "node" && <span className="text-[11.5px] text-amber">node ledger retrying…</span>}
          {sessionSignedIn && failed === "auth" && <span className="text-[11.5px] text-amber">wallet session stale — reload this page to reconnect</span>}
        </div>
        {sessionSignedIn && (
          <button
            type="button"
            onClick={() => void refresh()}
            aria-label="Refresh escrow ledger"
            className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-ink-faint transition-colors hover:bg-panel-2 hover:text-ink"
          >
            <RefreshCw size={12} strokeWidth={1.8} className={syncing ? "motion-safe:animate-spin" : ""} />
          </button>
        )}
      </div>
      {sessionSignedIn && !failed && (
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] leading-relaxed text-ink-faint">
          <span>
            Deposited: <span className="tabular text-ink-soft">{balance ?? "—"}</span>
          </span>
          <span>
            Held for unbilled deliveries:{" "}
            <span className={`tabular ${held ? "text-amber" : "text-ink-soft"}`}>{unbilled ?? "—"}</span>
          </span>
        </div>
      )}
      {sessionSignedIn && available === "0.00" && (
        <p className="mt-1.5 rounded-lg border border-amber/40 bg-amber-soft/40 px-3 py-2 text-[11.5px] leading-relaxed text-amber-deep">
          First funded run? The escrow starts at zero — mint free test USDC in the wallet card above, then Deposit at
          least 0.10 into it. Depositing needs Sepolia ETH for gas — a fresh wallet has none (&quot;insufficient funds
          for gas&quot;), so pick up free faucet ETH first. Until a deposit lands, every paid ask is refused with
          &quot;insufficient escrow&quot; and nothing is charged.
        </p>
      )}
      <p className="mt-1.5 text-[11px] leading-relaxed text-ink-faint">
        {sessionSignedIn
          ? "The node joins your on-chain deposits with what was already billed, so this — not the wallet token balance above — decides whether the next ask can be paid. When the unbilled hold covers the whole deposit, spendable reads 0.00 and a new ask wants a top-up."
          : "Sign in with your wallet to see the escrow the node tracks for it."}
      </p>
    </div>
  );
}

function CreditCard({ sessionSignedIn }: { sessionSignedIn: boolean }) {
  const [balance, setBalance] = useState<number | null>(null);
  const [entries, setEntries] = useState<CreditEntryView[]>([]);
  const [failed, setFailed] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const refresh = useCallback(async () => {
    setSyncing(true);
    try {
      const res = await fetch("/api/wallet/credits", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (res.status === 401) {
        setFailed(false);
        setBalance(null);
        setEntries([]);
        return;
      }
      if (!res.ok) {
        setFailed(true);
        return;
      }
      const body = (await res.json()) as { balanceUsdCents?: number; entries?: CreditEntryView[] };
      setBalance(typeof body.balanceUsdCents === "number" ? body.balanceUsdCents : 0);
      setEntries(Array.isArray(body.entries) ? body.entries.slice(0, 6) : []);
      setFailed(false);
    } catch {
      /* transient — the next poll retries; the last good values stay */
    } finally {
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const poll = setInterval(() => void refresh(), 15_000);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(poll);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  const when = (ts: number) =>
    new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

  return (
    <div className="rounded-xl border border-teal/30 bg-panel px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className="text-[10.5px] font-medium uppercase tracking-wider text-ink-faint">
            Spend credit · the prepaid balance every ask is paid from
          </p>
          <p className="tabular text-[18px] font-semibold leading-none text-ink">
            {sessionSignedIn ? (balance === null ? "…" : usd(balance)) : "—"}
          </p>
          {sessionSignedIn && failed && <span className="text-[11.5px] text-amber">ledger retrying…</span>}
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          aria-label="Refresh spend credit"
          className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-ink-faint transition-colors hover:bg-panel-2 hover:text-ink"
        >
          <RefreshCw size={12} strokeWidth={1.8} className={syncing ? "motion-safe:animate-spin" : ""} />
        </button>
      </div>
      <p className="mt-1.5 text-[11px] leading-relaxed text-ink-faint">
        {sessionSignedIn
          ? "Minting adds $10.00 here alongside 10 Telegraph USDC on-chain. Terminal, Minds and Deal Desk draws come from this balance — never from the deployment's wallet. Updates every 15s."
          : "Sign in with your wallet to hold and spend your own credit."}
      </p>

      {sessionSignedIn && !failed && entries.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer select-none text-[11.5px] font-medium text-ink-soft transition-colors hover:text-ink">
            Credit ledger · last {entries.length}
          </summary>
          <ul className="mt-2 divide-y divide-edge/60 border-t border-edge/60">
            {entries.map((e, i) => (
              <li key={`${e.ts}:${i}`} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2">
                <span className="min-w-0 flex-1 truncate text-[12px] text-ink-soft" title={e.label}>
                  {e.label}
                </span>
                <span className="text-[10.5px] text-ink-faint">{when(e.ts)}</span>
                <span className={`tabular w-16 text-right text-[12px] ${e.deltaUsdCents >= 0 ? "text-teal" : "text-ink"}`}>
                  {e.deltaUsdCents >= 0 ? "+" : "−"}
                  {usd(Math.abs(e.deltaUsdCents))}
                </span>
                <span className="tabular w-16 text-right text-[10.5px] text-ink-faint">{usd(e.balanceAfterUsdCents)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export default function FundsPage() {
  const { ready, authenticated, login, logout } = usePrivy();
  const { wallets } = useWallets();
  const { connectWallet } = useConnectWallet();
  const { createWallet } = useCreateWallet();
  const [creating, setCreating] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [minting, setMinting] = useState(false);
  const [mintFeedback, setMintFeedback] = useState<MintFeedback | null>(null);
  const [mintCooldownUntil, setMintCooldownUntil] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [balances, setBalances] = useState<Record<string, Balances>>({});
  const [showDeposit, setShowDeposit] = useState<string | null>(null);
  const [showWithdraw, setShowWithdraw] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [lastSynced, setLastSynced] = useState<number | null>(null);
  const [syncStalled, setSyncStalled] = useState(false);
  // Privy may never become ready when no app id is configured on this
  // deployment. Say so instead of holding a skeleton forever.
  const [readyTimedOut, setReadyTimedOut] = useState(false);
  useEffect(() => {
    if (ready) return;
    const t = setTimeout(() => setReadyTimedOut(true), 6000);
    return () => clearTimeout(t);
  }, [ready]);

  const embedded = wallets.find((w) => w.walletClientType === "privy");
  const external = wallets.find((w) => w.walletClientType !== "privy");

  // One sync function for every trigger (mount, wallet change, poll, focus,
  // mint/withdraw callbacks). A failed read stays "…" until the next cycle —
  // never shown as zero, which is what made funded wallets look empty. When a
  // whole cycle comes back unreadable the card says so ("RPC flaky") instead
  // of silently sitting on stale numbers.
  const refreshBalances = useCallback(async () => {
    const addrs = [embedded?.address, external?.address].filter(Boolean) as string[];
    if (addrs.length === 0) return;
    setSyncing(true);
    try {
      let allNull = true;
      for (const addr of addrs) {
        const [eth, telegraph] = await Promise.all([
          fetchEthBalance(addr),
          fetchTokenBalance(addr, TELEGRAPH_USDC),
        ]);
        if (eth !== null || telegraph !== null) allNull = false;
        setBalances((prev) => ({ ...prev, [addr]: { eth, telegraph } }));
      }
      setSyncStalled(allNull);
      setLastSynced(Date.now());
    } finally {
      setSyncing(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedded?.address, external?.address]);

  useEffect(() => {
    void refreshBalances();
    // Live sync: poll while the page is open, and refresh the moment the tab
    // regains focus (mobile users return to a stale card otherwise).
    const poll = setInterval(() => void refreshBalances(), 15_000);
    const onFocus = () => void refreshBalances();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      clearInterval(poll);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [refreshBalances]);

  // Keeps "updated Ns ago" honest between polls.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 10_000);
    return () => clearInterval(t);
  }, []);

  const handleMint = async () => {
    if (!embedded) return;
    setError(null);
    setMinting(true);
    try {
      // The faucet mints from the server key, so the new wallet needs no ETH.
      const res = await fetch("/api/wallet/mint", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: embedded.address }),
      });
      const data = (await res.json()) as {
        error?: string;
        hash?: string;
        amount?: string;
        creditsGrantedUsdCents?: number;
        creditBalanceUsdCents?: number;
      };
      if (res.status === 429) {
        setMintFeedback({ tone: "warn", text: data.error ?? "The faucet is cooling down — try again in a minute." });
        return;
      }
      if (res.status === 409) {
        // Already funded on-chain: say exactly what DID happen (credit top-up),
        // so the user never has to guess what their tap just did.
        setMintFeedback({
          tone: "warn",
          text: `No new mint — this wallet already holds Telegraph USDC. In-app spend credit topped up +${
            data.creditsGrantedUsdCents !== undefined ? (data.creditsGrantedUsdCents / 100).toFixed(2) : "10.00"
          }${data.creditBalanceUsdCents !== undefined ? ` (balance $${(data.creditBalanceUsdCents / 100).toFixed(2)})` : ""}.`,
        });
        void refreshBalances();
        return;
      }
      if (!res.ok) throw new Error(data.error ?? "Mint failed");
      // The confirmation appears where the tap happened, with the receipt.
      setMintFeedback({
        tone: "ok",
        text: `Minted ${data.amount ?? "10"} Telegraph USDC — the token your asks spend${
          data.creditsGrantedUsdCents !== undefined
            ? ` · +$${(data.creditsGrantedUsdCents / 100).toFixed(2)} in-app spend credit`
            : ""
        }${
          data.creditBalanceUsdCents !== undefined ? ` (credit balance $${(data.creditBalanceUsdCents / 100).toFixed(2)})` : ""
        } — balances refresh in a few seconds.`,
        txHash: data.hash ?? null,
      });
      // Mirror the server's 60s faucet cooldown so an accidental second tap
      // can't even reach the API.
      setMintCooldownUntil(Date.now() + 60_000);
      void refreshBalances();
      setTimeout(refreshBalances, 3000);
      setTimeout(refreshBalances, 8000);
    } catch (e) {
      setMintFeedback({ tone: "err", text: e instanceof Error ? e.message : "Mint failed" });
    } finally {
      setMinting(false);
    }
  };

  const handleCreateInApp = async () => {
    setError(null);
    setCreating(true);
    try {
      if (!authenticated) await login();
      let tries = 0;
      while (!authenticated && tries < 20) {
        await new Promise((r) => setTimeout(r, 150));
        tries++;
      }
      if (!authenticated) {
        setError("Log in first, then create the wallet.");
        return;
      }
      if (!embedded) await createWallet();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not create in-app wallet";
      if (!/must be authenticated/i.test(msg) || !embedded) setError(msg);
    } finally {
      setCreating(false);
    }
  };

  const handleConnectExternal = () => {
    setError(null);
    connectWallet();
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    setError(null);
    try {
      await logout();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Logout failed");
    } finally {
      setLoggingOut(false);
    }
  };

  if (!ready) {
    return (
      <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
        {readyTimedOut ? (
          <div className="rounded-2xl border border-edge bg-panel px-5 py-6 sm:px-6">
            <p className="x-tag !mt-0 border border-edge bg-panel-2">WALLET</p>
            <h1 className="x-display-1 mt-3 text-ink">Wallet</h1>
            <p role="status" className="mt-3 max-w-[56ch] text-[13px] leading-relaxed text-ink-soft">
              Wallet sign-in is not ready yet. This deployment may be missing its wallet app id, or the wallet
              service is slow. Reload the page to try again.
            </p>
            <button type="button" onClick={() => window.location.reload()} className="btn-quiet mt-4 !min-h-9 !px-4 !text-[12.5px]">
              <RefreshCw size={12} aria-hidden /> Reload
            </button>
          </div>
        ) : (
          <>
            <div className="h-[168px] rounded-3xl border border-edge bg-panel motion-safe:animate-pulse" />
            <div className="mt-5 h-[260px] rounded-2xl border border-edge bg-panel motion-safe:animate-pulse" />
            <p aria-live="polite" className="sr-only">Loading wallet…</p>
          </>
        )}
        {/* Sponsored payments are worth saying even while wallet sign-in is unavailable. */}
        <TreasuryModeCard />
      </div>
    );
  }

  const hasEmbedded = !!embedded;
  // Exactly ONE summary card: the identity wallet (in-app) wins; a connected
  // external wallet is the summary card only when no in-app wallet exists.
  const primary = embedded ?? external;
  const secondary = primary === embedded ? external : embedded;
  const secondaryKind = secondary === embedded ? "in-app" : "connected";

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
      {/* Hero — same voice as the Overview: a real title, a quiet wash, and
          the one action that belongs to this page (log out). */}
      <header className="relative overflow-hidden rounded-3xl border border-edge bg-panel px-6 py-8 sm:px-8 sm:py-10">
        <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full bg-teal/10 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-20 -left-16 size-64 rounded-full bg-amber/10 blur-3xl" />
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal/40 to-transparent" />
        <div className="relative flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="max-w-[56ch]">
            <p className="x-tag !mt-0 border border-edge bg-panel-2">WALLET</p>
            <h1 className="x-display-1 mt-3 text-ink">Wallet</h1>
            <p className="mt-3 max-w-[50ch] text-[13.5px] leading-relaxed text-ink-soft">
              The token your asks spend, the credit they draw from, and the allowance that caps them. One summary,
              the enforced limits, and nothing you do not need.
            </p>
          </div>
          {(embedded || external) && (
            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-edge bg-panel px-3.5 py-2 text-[13px] text-ink-soft transition-colors hover:border-ink-faint hover:text-ink disabled:opacity-50"
            >
              <LogOut size={14} strokeWidth={1.8} />
              {loggingOut ? "…" : "Log out"}
            </button>
          )}
        </div>
      </header>

      {/* Treasury Mode: paid requests are sponsored — said here first, before
          any wallet is asked for. Renders nothing once payments are user-funded again. */}
      <TreasuryModeCard />

      {/* ONE wallet summary card. A second wallet, when present, is a compact
          row — never a second card repeating the same presentation. */}
      <section aria-label="Wallet summary" className="mt-6 space-y-3">
        {primary ? (
          <>
            <WalletCard
              label={primary === embedded ? "In-app wallet" : "Connected wallet"}
              address={primary.address}
              ethBalance={balances[primary.address]?.eth ?? null}
              telegraphUsdc={balances[primary.address]?.telegraph ?? null}
              syncing={syncing}
              lastSynced={lastSynced}
              syncStalled={syncStalled}
              onDeposit={primary === embedded ? () => setShowDeposit(primary.address) : undefined}
              onWithdraw={primary === embedded ? () => setShowWithdraw(primary.address) : undefined}
              onMint={primary === embedded ? handleMint : undefined}
              minting={minting}
              onRefresh={() => void refreshBalances()}
              mintFeedback={mintFeedback}
              mintCooldownUntil={mintCooldownUntil}
            />
            {secondary && (
              <SecondaryWalletRow
                kind={secondaryKind}
                address={secondary.address}
                balances={balances[secondary.address]}
              />
            )}
          </>
        ) : (
          <div className="relative overflow-hidden rounded-2xl border border-dashed border-edge bg-panel px-6 py-8">
            <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 size-48 rounded-full bg-teal/10 blur-3xl" />
            <div className="relative">
              <span className="grid size-10 place-items-center rounded-xl border border-edge bg-panel-2 text-teal">
                <Wallet size={18} strokeWidth={1.8} aria-hidden />
              </span>
              <p className="mt-4 text-[16px] font-medium text-ink">No wallet connected yet.</p>
              <p className="mt-1.5 max-w-[56ch] text-[12.5px] leading-relaxed text-ink-soft">
                Create an in-app wallet that stays with your account, or connect MetaMask, WalletConnect or another
                external wallet. Balances, spend credit and the allowance appear here once one exists.
              </p>
              <ol className="mt-4 grid gap-2 text-[11.5px] text-ink-faint sm:grid-cols-3">
                <li className="rounded-lg border border-edge bg-panel-2/60 px-3 py-2">
                  <span className="tabular mr-1.5 text-teal">01</span>Create or connect a wallet
                </li>
                <li className="rounded-lg border border-edge bg-panel-2/60 px-3 py-2">
                  <span className="tabular mr-1.5 text-teal">02</span>Mint free test USDC
                </li>
                <li className="rounded-lg border border-edge bg-panel-2/60 px-3 py-2">
                  <span className="tabular mr-1.5 text-teal">03</span>Ask the network and pay from it
                </li>
              </ol>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" onClick={handleCreateInApp} disabled={creating} className="btn-primary !min-h-9 !px-4 disabled:opacity-60">
                  <Plus size={13} aria-hidden />
                  {creating ? "Creating…" : "Create in-app wallet"}
                </button>
                <button type="button" onClick={handleConnectExternal} className="btn-quiet !min-h-9 !px-4">
                  <Wallet size={13} aria-hidden />
                  Connect wallet
                </button>
              </div>
            </div>
          </div>
        )}
        {primary && !hasEmbedded && (
          <button
            type="button"
            onClick={handleCreateInApp}
            disabled={creating}
            className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-panel-2 px-3 py-1.5 text-[12px] text-ink-soft transition-colors hover:border-teal hover:text-ink disabled:opacity-50"
          >
            <Plus size={12} aria-hidden />
            {creating ? "Creating…" : "Create the in-app wallet"}
          </button>
        )}
      </section>

      {/* Action feedback renders HERE — top of the page, next to the wallet
          the action was taken on. Never at the bottom of a long scroll. */}
      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-risk/30 bg-risk/5 px-3 py-2 text-[12.5px] text-risk">
          {error}
        </p>
      )}

      {/* Spending: what pays (your credit) and the enforced allowance. The
          deployment's own wallet and the transaction history are NOT the
          user's business here — they were noise this page kept repeating. */}
      <section aria-label="Spending controls" className="mt-8">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="x-label !mt-0">SPENDING</h2>
          <span className="text-[11px] text-ink-faint">Read live from the node&apos;s ledger and the spend gates</span>
        </div>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <CreditCard sessionSignedIn={!!primary} />
          <SpendAllowance />
          <div className="lg:col-span-2">
            <EscrowCard sessionSignedIn={!!primary} address={primary?.address ?? null} />
          </div>
        </div>
      </section>

      {/* Put it to work — the three places a funded wallet is spent. */}
      <section aria-label="Where to spend" className="mt-8">
        <h2 className="x-label !mt-0">PUT IT TO WORK</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {[
            {
              href: "/terminal",
              icon: Terminal,
              title: "Ask the network",
              copy: "Pay per answer from your spend credit. Free modes stay open regardless.",
            },
            {
              href: "/buyer",
              icon: ShoppingBag,
              title: "Buyer Desk",
              copy: "Buy calls from other teams' miners. Every purchase lands in the ledger.",
            },
            {
              href: "/activity",
              icon: History,
              title: "Your activity",
              copy: "Every ask you ran, what it cost and the receipts behind it.",
            },
          ].map((l) => {
            const Icon = l.icon;
            return (
              <a
                key={l.href}
                href={l.href}
                className="x-card x-card-link group flex h-full flex-col px-4 py-4"
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="grid size-8 place-items-center rounded-lg bg-panel-2 text-ink-faint transition-colors group-hover:bg-teal/10 group-hover:text-teal">
                    <Icon size={14} strokeWidth={1.8} aria-hidden />
                  </span>
                  <ArrowRight size={13} aria-hidden className="text-ink-faint transition-transform group-hover:translate-x-0.5" />
                </span>
                <span className="mt-3 text-[13px] font-medium text-ink transition-colors group-hover:text-teal">{l.title}</span>
                <span className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">{l.copy}</span>
              </a>
            );
          })}
        </div>
      </section>

      {showDeposit && (
        <ModalShell open onClose={() => setShowDeposit(null)} label="Deposit — fund your in-app wallet" width="max-w-sm">
            <div className="flex items-center justify-between">
              <p className="text-[14px] font-medium text-ink">Deposit</p>
              <button type="button" onClick={() => setShowDeposit(null)} className="grid h-9 w-9 place-items-center rounded text-ink-faint hover:text-ink">
                <X size={15} />
              </button>
            </div>
            <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">
              Send Sepolia ETH (for gas). Asks are paid in Telegraph USDC.
            </p>
            <p className="mt-3 break-all rounded-lg bg-panel-2 px-3 py-2 tabular text-[12px] text-ink">{showDeposit}</p>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(showDeposit);
                setShowDeposit(null);
              }}
              className="btn-primary mt-4 w-full !min-h-10"
            >
              Copy address
            </button>
        </ModalShell>
      )}

      {showWithdraw && (
        <WithdrawModal
          fromAddress={showWithdraw}
          onClose={() => setShowWithdraw(null)}
          onSent={() => {
            setTimeout(refreshBalances, 3000);
          }}
        />
      )}
    </div>
  
);
}
