"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, ShoppingBag } from "lucide-react";

import { money, timeOf } from "@/lib/ui/format";
import type { PeerCatalogEntry, PeerPurchaseRecord } from "@/lib/peer-ledger";

/**
 * Peer purchases on the Buyer Desk — this deployment as a CUSTOMER of the
 * network (#55): four other teams' miners, verified live before listing, one
 * tap calls their endpoint for real and records the receipt at the network
 * list price. Self-contained: owns its own /api/peers fetch and ledger, so it
 * can live anywhere without prop wiring. The money page keeps the cost side
 * of the ledger; the interactive buying lives here, where the buying happens.
 */

const CARD = "rounded-xl border border-edge bg-panel p-4 sm:p-5";
const LABEL = "text-[11px] font-medium uppercase tracking-wider text-ink-faint";

interface PeersBody {
  catalog: PeerCatalogEntry[];
  purchases: PeerPurchaseRecord[];
}

export function PeerBuyPanel() {
  const [catalog, setCatalog] = useState<PeerCatalogEntry[]>([]);
  const [purchases, setPurchases] = useState<PeerPurchaseRecord[]>([]);
  const [selected, setSelected] = useState("");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/peers?limit=50", { cache: "no-store" });
      const body = (await res.json()) as PeersBody;
      setCatalog(body.catalog ?? []);
      setPurchases(body.purchases ?? []);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "could not load the peer catalog");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const peer = catalog.find((p) => p.slug === selected);

  // The catalog arrives async; default the selection to the first peer once.
  useEffect(() => {
    if (!selected && catalog.length > 0) {
      setSelected(catalog[0].slug);
      setInput(catalog[0].example);
    }
  }, [catalog, selected]);

  async function buy() {
    if (!peer || busy) return;
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch("/api/peers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ peer: peer.slug, input }),
      });
      const body = (await res.json()) as { record?: PeerPurchaseRecord; error?: string };
      if (body.record) {
        const status = body.record.status;
        setResult({
          ok: status === "ok",
          text:
            status === "error"
              ? `The peer call failed (${body.record.summary ?? "no detail"}). The failed call is on the ledger.`
              : status === "no_answer"
                ? `Bought, no result: ${body.record.summary ?? "the peer answered without a usable result"}. Recorded at list price.`
                : `${body.record.summary ?? "answered"} — from ${body.record.peerName} in ${body.record.latencyMs} ms. Recorded at list price.`,
        });
        setPurchases((prev) => [body.record as PeerPurchaseRecord, ...prev]);
      } else {
        setResult({ ok: false, text: body.error ?? "the purchase did not go through" });
      }
    } catch (err) {
      setResult({ ok: false, text: err instanceof Error ? err.message : "network error" });
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div className={`${CARD} mt-4`}>
        <p className="text-[12.5px] text-risk">{loadError}</p>
      </div>
    );
  }

  return (
    <div className={`${CARD} mt-4`}>
      <div className="flex items-center gap-2">
        <ShoppingBag size={14} className="text-ink-faint" aria-hidden />
        <span className={LABEL}>Buy from the network — other teams&apos; miners</span>
      </div>
      <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">
        NIGHTSHIFT as a customer: four other teams&apos; miners, each verified live before listing here. One tap calls their endpoint for real
        and records the receipt at the network list price — the same $0.01 the catalog lists for ours. No wallet needed: direct network calls
        settle nothing today, the escrow rails above are where real settlement happens.
      </p>
      <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Peer miner">
        {catalog.map((p) => (
          <button
            key={p.slug}
            type="button"
            role="radio"
            aria-checked={p.slug === selected}
            onClick={() => {
              setSelected(p.slug);
              setInput(p.example);
              setResult(null);
            }}
            className={`rounded-lg px-3 py-1.5 text-[12px] transition-colors ${
              p.slug === selected ? "bg-panel-3 font-semibold text-ink ring-1 ring-edge-strong" : "text-ink-soft hover:bg-panel-3 hover:text-ink"
            }`}
          >
            {p.team} · {p.intent.replace("_GENERAL", "")}
          </button>
        ))}
      </div>
      {peer ? (
        <p className="mt-2 text-[12px] leading-snug text-ink-faint">
          {peer.summary} Verified {peer.verified}.
        </p>
      ) : null}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          rows={2}
          maxLength={800}
          aria-label="Request to send the peer miner"
          className="min-h-[44px] flex-1 rounded-lg border border-edge bg-night px-3 py-2 text-[13px] text-ink placeholder:text-ink-faint focus:outline-none focus:ring-1 focus:ring-teal"
        />
        <button
          type="button"
          onClick={buy}
          disabled={busy || !peer}
          className="inline-flex min-h-9 items-center justify-center gap-2 self-start rounded-[9px] bg-ink px-4 text-[12.5px] font-semibold text-night shadow-[0_1px_2px_rgba(22,24,29,0.18)] transition-all hover:-translate-y-px disabled:cursor-not-allowed disabled:opacity-60 sm:self-end"
        >
          <RefreshCw size={13} className={busy ? "animate-spin" : undefined} aria-hidden />
          {busy ? "Calling…" : `Buy call · ${money(peer?.listedPriceUsdCents ?? 1)}`}
        </button>
      </div>
      {result ? (
        <p className={`mt-2 text-[12.5px] leading-snug ${result.ok ? "text-teal" : "text-amber"}`} role="status">
          {result.text}
        </p>
      ) : null}
      {purchases.length > 0 ? (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead>
              <tr className="border-b border-edge text-ink-faint">
                <th className="py-1.5 pr-3 font-medium">When</th>
                <th className="py-1.5 pr-3 font-medium">Peer</th>
                <th className="py-1.5 pr-3 font-medium">Asked</th>
                <th className="py-1.5 pr-3 font-medium">Got</th>
                <th className="py-1.5 pr-3 font-medium">Cost</th>
              </tr>
            </thead>
            <tbody>
              {purchases.slice(0, 8).map((p) => (
                <tr key={p.id} className="border-b border-edge/60 align-top">
                  <td className="whitespace-nowrap py-1.5 pr-3 text-ink-soft tabular-nums">{timeOf(p.ts)}</td>
                  <td className="py-1.5 pr-3 text-ink">{p.peerName}</td>
                  <td className="max-w-[180px] truncate py-1.5 pr-3 text-ink-soft" title={p.request}>
                    {p.request}
                  </td>
                  <td className="max-w-[240px] py-1.5 pr-3 text-ink-soft">
                    <span className={p.status === "ok" ? "text-teal" : p.status === "no_answer" ? "text-amber" : "text-risk"}>
                      {p.status}
                    </span>
                    {p.summary ? <span className="block truncate text-ink-faint" title={p.summary}>{p.summary}</span> : null}
                  </td>
                  <td className="whitespace-nowrap py-1.5 pr-3 text-ink tabular-nums">{money(p.listedCostUsdCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
