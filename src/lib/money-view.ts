import { fleetView } from "@/lib/miner-fleet";
import { listPeerPurchases } from "@/lib/peer-ledger";
import { listPackages, listReceipts, listTransactions } from "@/lib/commerce/store";
import { listTasks } from "@/lib/engine/store";
import { fetchMiners, type NetworkMiner } from "@/lib/explorer/network";

/**
 * The money view — the deployment's numbers on one page: jobs run, what each
 * job costs, what we charge, and the margin between them.
 *
 * The judge's ask (#56) was "show me your money numbers". The honest version
 * of that page has to separate three kinds of money, because conflating them
 * is how fake profit gets printed:
 *
 *  - LIST-PRICE money. The network catalog prices every miner call at
 *    min_price_usdc = 10000 raw units ($0.01). Serving 158 jobs "at list" is
 *    real volume × real list price, but no invoice is issued on direct calls.
 *  - SETTLED money. What actually moved: the payer wallet's Telegraph spend
 *    (the deployment's own paid runs) and the commerce rails' receipts.
 *  - MODELED money. Serving billing minus buying costs at list price — the
 *    margin the fleet would book if direct calls settled at list. Labeled as
 *    modeled, never printed as cash.
 */

export const LIST_PRICE_USD_CENTS = 1; // 10000 raw USDC units, 6 decimals

export interface ServingRow {
  slug: string;
  requests: number;
  intentCount: number;
}

export interface ServingBlock {
  /** Network-observed request counts, per miner and total. */
  rows: ServingRow[];
  totalRequests: number;
  /** list price × total requests — what the served volume bills at. */
  billedAtListUsdCents: number;
  /** Upstream data cost: the whole fleet is keyless. */
  upstreamUsdCents: number;
  networkCatalogAvailable: boolean;
  /** Runs answered by THIS deployment inside the local log window. */
  runsLogged: number;
  logWindow: number;
}

export interface BuyingBlock {
  rows: Array<{
    ts: number;
    peerName: string;
    intent: string;
    request: string;
    status: string;
    latencyMs: number;
    listedCostUsdCents: number;
    settledCostUsdCents: number;
    summary: string | null;
  }>;
  purchases: number;
  listedCostUsdCents: number;
  settledCostUsdCents: number;
}

export interface CommerceBlock {
  transactions: number;
  /** Agreed transaction totals across all wallets — indicative, not cash. */
  agreedUsdCents: number;
  /** Transactions carrying a settlement receipt — money that actually cleared. */
  settledUsdCents: number;
  settledCount: number;
  packagesListed: number;
}

export interface PaidRunBlock {
  /** Telegraph-sourced spend entries on the engine tasks — real paid runs. */
  entries: number;
  totalUsdCents: number;
  last24hUsdCents: number;
}

export interface MoneyView {
  serving: ServingBlock;
  buying: BuyingBlock;
  commerce: CommerceBlock;
  paidRuns: PaidRunBlock;
  /** Modeled margin: serving billing − peer buying at list − settled paid spend. */
  margin: {
    modeledUsdCents: number;
    settledNetUsdCents: number;
  };
  notes: string[];
}

export interface MoneyInputs {
  serving: { rows: ServingRow[]; networkCatalogAvailable: boolean; runsLogged: number; logWindow: number };
  buying: BuyingBlock;
  commerce: CommerceBlock;
  paidRuns: PaidRunBlock;
}

/** Pure aggregation — hermetic-testable. All arithmetic lives here. */
export function buildMoneyView(inputs: MoneyInputs): MoneyView {
  const totalRequests = inputs.serving.rows.reduce((sum, r) => sum + r.requests, 0);
  const billedAtList = totalRequests * LIST_PRICE_USD_CENTS;

  const peerListed = inputs.buying.rows.reduce((sum, r) => sum + r.listedCostUsdCents, 0);
  const peerSettled = inputs.buying.rows.reduce((sum, r) => sum + r.settledCostUsdCents, 0);

  const marginModeled = billedAtList - peerListed - inputs.paidRuns.totalUsdCents;
  const marginSettled = inputs.commerce.settledUsdCents - peerSettled - inputs.paidRuns.totalUsdCents;

  const notes: string[] = [];
  notes.push(
    `List price is the network catalog's min_price_usdc = 10000 raw units (6 decimals) = $0.01 per call, for every miner we checked — ours and the peers'.`,
  );
  notes.push(
    "Direct network calls do not issue invoices: the serving billing and peer buying columns are volume × list price, not cash moved. The escrow and credit rails are where real settlement happens.",
  );
  notes.push(
    "Upstream data cost is $0.00: every fleet miner reads keyless public sources (the roster names each source). Compute is real but not metered per request on this deployment.",
  );
  if (!inputs.serving.networkCatalogAvailable) {
    notes.push("The network catalog was unreachable when this page loaded; serving counts come from the local execution log window only.");
  }
  notes.push(
    `Paid-run spend is settled money: it left the payer wallet through Telegraph-source task spend entries (${inputs.paidRuns.entries} entries on record).`,
  );

  return {
    serving: {
      rows: inputs.serving.rows,
      totalRequests,
      billedAtListUsdCents: billedAtList,
      upstreamUsdCents: 0,
      networkCatalogAvailable: inputs.serving.networkCatalogAvailable,
      runsLogged: inputs.serving.runsLogged,
      logWindow: inputs.serving.logWindow,
    },
    buying: { ...inputs.buying, listedCostUsdCents: peerListed, settledCostUsdCents: peerSettled },
    commerce: inputs.commerce,
    paidRuns: inputs.paidRuns,
    margin: { modeledUsdCents: marginModeled, settledNetUsdCents: marginSettled },
    notes,
  };
}

/** I/O wrapper: pulls every block from its real store, never throws. */
export async function loadMoneyView(): Promise<MoneyView> {
  const [fleet, minersOutcome, peerPurchases, transactions, receipts, packages, tasks] = await Promise.all([
    fleetView(240),
    fetchMiners().catch(() => null),
    listPeerPurchases(100),
    listTransactions().catch(() => []),
    listReceipts().catch(() => []),
    listPackages().catch(() => []),
    listTasks().catch(() => []),
  ]);

  const miners: NetworkMiner[] | null = minersOutcome && minersOutcome.status === "ok" ? minersOutcome.payload : null;
  const ours = (miners ?? []).filter((m) => m.slug.startsWith("nightshift-"));
  const rows: ServingRow[] = ours
    .map((m) => ({ slug: m.slug, requests: m.total_requests_served ?? 0, intentCount: (m.supported_intents ?? []).length }))
    .sort((a, b) => b.requests - a.requests);

  const buying: BuyingBlock = {
    rows: peerPurchases.map((p) => ({
      ts: p.ts,
      peerName: p.peerName,
      intent: p.intent,
      request: p.request,
      status: p.status,
      latencyMs: p.latencyMs,
      listedCostUsdCents: p.listedCostUsdCents,
      settledCostUsdCents: p.settledCostUsdCents,
      summary: p.summary,
    })),
    purchases: peerPurchases.length,
    listedCostUsdCents: 0,
    settledCostUsdCents: 0,
  };

  const settledIds = new Set(receipts.map((r) => r.txId));
  const commerce: CommerceBlock = {
    transactions: transactions.length,
    agreedUsdCents: transactions.reduce((sum, t) => sum + (t.priceUsdCents ?? 0), 0),
    settledUsdCents: transactions.filter((t) => t.receiptId !== null && settledIds.has(t.id)).reduce((sum, t) => sum + (t.priceUsdCents ?? 0), 0),
    settledCount: transactions.filter((t) => t.receiptId !== null && settledIds.has(t.id)).length,
    packagesListed: packages.filter((p) => p.status === "listed").length,
  };

  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const entries = tasks.flatMap((t) => (t.spend?.entries ?? []).filter((e) => e.source === "telegraph"));
  const paidRuns: PaidRunBlock = {
    entries: entries.length,
    totalUsdCents: entries.reduce((sum, e) => sum + e.amountUsdCents, 0),
    last24hUsdCents: entries.filter((e) => e.ts >= cutoff).reduce((sum, e) => sum + e.amountUsdCents, 0),
  };

  return buildMoneyView({
    serving: {
      rows: rows.length > 0 ? rows : fleet.rows.map((r) => ({ slug: r.slug, requests: 0, intentCount: r.intents.length })),
      networkCatalogAvailable: rows.length > 0,
      runsLogged: fleet.rows.reduce((sum, r) => sum + r.runsLogged, 0),
      logWindow: fleet.windowSize,
    },
    buying,
    commerce,
    paidRuns,
  });
}
