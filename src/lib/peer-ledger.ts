import { randomUUID } from "node:crypto";

import { persistence } from "@/lib/storage";

/**
 * Peer purchases — the deployment's record of what it BOUGHT from other
 * teams' miners, and the catalog of peers it buys from.
 *
 * The judge's ask (#55/#57) was concrete: projects on the network should
 * trade with each other, not only serve. NIGHTSHIFT already lets other apps
 * call its miners (the public /api/miner/* fleet and the MCP endpoint); this
 * is the other direction — this app as a CUSTOMER of the network, calling
 * another team's registered miner for a capability the fleet does not serve,
 * and keeping the receipt.
 *
 * Contracts:
 *  - ONLY VERIFIED PEERS. Every catalog entry was probed live (HTTP 200, real
 *    answer) before being listed here; the verifiedAt note says when. A peer
 *    that goes down records "error" rows — it is never dropped silently.
 *  - PRICE IS THE NETWORK'S LIST PRICE. The devnode catalog publishes
 *    min_price_usdc in raw 6-decimal units (10000 = $0.01). Direct calls
 *    settle nothing today — the escrow/credit rails are where real money
 *    moves — so every record carries BOTH the listed cost and the settled
 *    amount (0), and the money page never conflates the two.
 *  - RECORDING NEVER BREAKS THE ANSWER. The peer's response is returned even
 *    when the ledger write fails; bookkeeping is bookkeeping.
 */

export interface PeerCatalogEntry {
  slug: string;
  team: string;
  baseUrl: string;
  intent: string;
  /** Endpoint path on the peer's base_url (GET). */
  path: string;
  /** The query parameter carrying the request. */
  param: string;
  /** A real input that was verified live against this peer. */
  example: string;
  /** Human one-liner: what buying this buys. */
  summary: string;
  /** Network catalog min price, raw 6-decimal USDC units. */
  listedPriceRawUsdc: number;
  /** The same price in USD cents (10000 raw = $0.01). */
  listedPriceUsdCents: number;
  /** When and how this entry was verified live. */
  verified: string;
}

export const PEER_CATALOG: PeerCatalogEntry[] = [
  {
    slug: "truvian-onchain-truth",
    team: "Truvian",
    baseUrl: "https://miner.truvian.xyz",
    intent: "ONCHAIN_TX_LOOKUP_GENERAL",
    path: "/tx",
    param: "tx_hash",
    example: "0xd4d0f379ec29076d3dcd600d1f5768af6d8bc5d3885df703acff10f0e66b3886",
    summary:
      "One EVM transaction looked up by hash on a public JSON-RPC read: confirmed/reverted/pending/not_found, block, sender, recipient, value.",
    listedPriceRawUsdc: 10000,
    listedPriceUsdCents: 1,
    verified: "2026-12-04: real Ethereum tx returned status=confirmed with block and gas receipt",
  },
  {
    slug: "gauge-observed",
    team: "Gauge",
    baseUrl: "https://gauge.129.121.144.223.sslip.io",
    intent: "LIVE_PORT_CONGESTION_GENERAL",
    path: "/port-congestion",
    param: "port",
    example: "Helsinki",
    summary:
      "Current waiting time at a named port from Fintraffic AIS: vessels waiting, average wait hours, congestion level, 72h arrivals.",
    listedPriceRawUsdc: 10000,
    listedPriceUsdCents: 1,
    verified: "2026-12-04: Helsinki returned vessels_waiting=0, wait_hours=0.04, level=low with sources",
  },
  {
    slug: "zk-shipask",
    team: "ZK Shipping",
    baseUrl: "https://telegraph-s2-shiptariff.margyn.workers.dev",
    intent: "SHIP_RATE_ETA_GENERAL",
    path: "/shipping",
    param: "query",
    example: "Quote a shipping rate from Paris, France to Berlin, Germany for a parcel weighing 2 kg",
    summary:
      "Source-verified shipping rate and delivery estimate from official tariff datasets; honest quote_available=false when the lane is unsupported.",
    listedPriceRawUsdc: 10000,
    listedPriceUsdCents: 1,
    verified: "2026-12-04: endpoint answered with parsed origin/destination/weight and a stated unsupported-lane reason",
  },
  {
    slug: "factwire-document-authenticity",
    team: "FactWire",
    baseUrl: "https://telegraph-fact.margyn.workers.dev",
    intent: "DOCUMENT_AUTHENTICITY_GENERAL",
    path: "/document-authenticity",
    param: "document",
    example: "The press release at https://example.com/notice — is it titled \"Q3 Update\"?",
    summary:
      "Authenticity assessment for one described document against a supplied supported source (DOI or HTTPS link); verdicts never guess.",
    listedPriceRawUsdc: 10000,
    listedPriceUsdCents: 1,
    verified: "2026-12-04: endpoint answered with an Inconclusive verdict that named exactly what input was missing",
  },
];

export function peerBySlug(slug: string): PeerCatalogEntry | null {
  return PEER_CATALOG.find((p) => p.slug === slug) ?? null;
}

export interface PeerPurchaseRecord {
  id: string;
  ts: number;
  peerSlug: string;
  peerName: string;
  intent: string;
  /** The input as sent, truncated. */
  request: string;
  latencyMs: number;
  status: "ok" | "no_answer" | "error";
  /** The peer's own one-line answer, truncated. */
  summary: string | null;
  source: string | null;
  /** What the network catalog lists this call at. */
  listedCostUsdCents: number;
  /** What actually settled out of a wallet on this call: always 0 today. */
  settledCostUsdCents: number;
}

const LEDGER_NAME = "peer-purchases";
const LEDGER_MAX = 200;

export async function listPeerPurchases(limit = 50): Promise<PeerPurchaseRecord[]> {
  const rows = (await persistence().readNamed<PeerPurchaseRecord[]>(LEDGER_NAME)) ?? [];
  return rows.slice(0, Math.max(0, limit));
}

export async function recordPeerPurchase(record: PeerPurchaseRecord): Promise<void> {
  await persistence().updateNamed<PeerPurchaseRecord[]>(LEDGER_NAME, (current) => {
    const rows = [...(current ?? [])];
    rows.unshift(record);
    return rows.slice(0, LEDGER_MAX);
  });
}

/** Build the URL for a peer call. Throws when the input is not usable. */
export function peerUrl(peer: PeerCatalogEntry, input: string): string {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 800) throw new Error("provide the request text (1-800 characters)");
  return `${peer.baseUrl}${peer.path}?${encodeURIComponent(peer.param)}=${encodeURIComponent(trimmed)}`;
}

export interface PeerCallResult {
  status: PeerPurchaseRecord["status"];
  summary: string | null;
  source: string | null;
  latencyMs: number;
  httpStatus: number | null;
}

/** Honest classification: a peer that answers "unavailable" is not an error. */
export function classify(body: Record<string, unknown>, httpStatus: number): { status: PeerPurchaseRecord["status"]; summary: string | null } {
  const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
  const explicitNo =
    body["available"] === false ||
    body["quote_available"] === false ||
    body["status"] === "not_found" ||
    body["verdict"] === "Inconclusive" ||
    body["verdict"] === "unavailable";
  const summary = text(body["answer"]) ?? text(body["summary"]) ?? text(body["signal"]) ?? text(body["verdict"]);
  if (httpStatus !== 200) return { status: "error", summary: summary ?? `HTTP ${httpStatus}` };
  if (explicitNo) return { status: "no_answer", summary: summary ?? "peer answered without a usable result" };
  if (summary) return { status: "ok", summary };
  // Field-group fallbacks: several peers return structured data without a
  // prose field. Rebuild the answer from the fields that carry it.
  if (typeof body["port"] === "string" && body["congestion_level"] !== undefined) {
    const vessels = body["vessels_waiting"];
    const hours = body["wait_hours"];
    return {
      status: "ok",
      summary: `${body["port"]}: ${typeof vessels === "number" ? vessels : "?"} vessels waiting, average ${typeof hours === "number" ? hours : "?"} h, congestion ${String(body["congestion_level"])}.`,
    };
  }
  if (typeof body["port"] === "string" || typeof body["origin"] === "string") {
    return { status: "ok", summary: `peer answered with structured data (${[body["port"], body["origin"], body["destination"]].filter((v) => typeof v === "string").join(" → ") || "fields"}).` };
  }
  return { status: "ok", summary: "peer answered (no standard summary field)" };
}

/** Call a peer miner for real. Returns the classified result; never throws on peer failure. */
export async function callPeer(peer: PeerCatalogEntry, input: string): Promise<PeerCallResult> {
  const url = peerUrl(peer, input);
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { accept: "application/json" } });
    let body: Record<string, unknown> = {};
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      // non-JSON body still counts as an answer attempt
    }
    const latencyMs = Date.now() - started;
    const verdict = classify(body, res.status);
    const source = typeof body["source"] === "string" ? body["source"] : null;
    return { status: verdict.status, summary: verdict.summary, source, latencyMs, httpStatus: res.status };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const reason = err instanceof Error ? err.message : "unknown error";
    return { status: "error", summary: `peer call failed: ${reason}`, source: null, latencyMs, httpStatus: null };
  } finally {
    clearTimeout(timer);
  }
}

/** Buy one peer call: call it, record the receipt, return the record. */
export async function buyPeerCall(slug: string, input: string): Promise<{ record?: PeerPurchaseRecord; error?: string }> {
  const peer = peerBySlug(slug);
  if (!peer) return { error: `unknown peer "${slug}" — choose one from the catalog` };
  try {
    peerUrl(peer, input); // validates the input shape before we spend a call
  } catch (err) {
    return { error: err instanceof Error ? err.message : "invalid input" };
  }
  const call = await callPeer(peer, input);
  const record: PeerPurchaseRecord = {
    id: randomUUID(),
    ts: Date.now(),
    peerSlug: peer.slug,
    peerName: peer.team,
    intent: peer.intent,
    request: input.trim().slice(0, 200),
    latencyMs: call.latencyMs,
    status: call.status,
    summary: call.summary?.slice(0, 400) ?? null,
    source: call.source,
    listedCostUsdCents: peer.listedPriceUsdCents,
    settledCostUsdCents: 0,
  };
  try {
    await recordPeerPurchase(record);
  } catch {
    // bookkeeping must never mask the answer
  }
  return { record };
}
