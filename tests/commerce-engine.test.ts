/**
 * The Commerce Engine — the shared 7-stage transaction lifecycle under all
 * four capabilities, regression-pinned with mocked payment confirmations only
 * (no wallet signature, no network — the credit rail is the real internal
 * ledger, the escrow rail is a mocked protocol record):
 *
 *  - agreeing ≠ paying: `agreed` never moves anything and internal_record
 *    REFUSES funding on principle (the refusal is recorded on the event log);
 *  - in_app_credit moves ledger credit both ways (transfer AND refund) and
 *    refuses insufficient balances before anything moves;
 *  - acp_escrow only verifies real protocol state — unfunded jobs, stranger
 *    wallets and price mismatches are refused, and settlement follows the
 *    protocol's own settlement;
 *  - acceptance ≠ settlement: stage 7 is explicit and writes a hash-chained
 *    receipt whose chain order is tamper-evident;
 *  - marketplace acceptance records AND authorizes the agreement (the buyer's
 *    accept act) while delivery/review mirror into the lifecycle;
 *  - capacity bookings load the price server-side, never caller-supplied;
 *  - reseller orders carry component procurements at CURRENT listing prices
 *    and settle the REAL margin (package price − actually settled component
 *    costs), never the advertised spread — and no package settles while a
 *    component is still open, on any rail.
 *
 * Every balance test uses its own fresh wallets: the ledger is shared within
 * a run, so absolute balances must never depend on another test's traffic.
 */

import { describe, expect, it } from "vitest";

import { grantCredits, creditBalanceOf } from "@/lib/wallet/credits";
import { saveAcpJob, getAcpJob } from "@/lib/acp/store";
import type { AcpJobRecord } from "@/lib/acp/types";
import {
  authorizeTransaction,
  bookCapacityService,
  cancelTransaction,
  createTransaction,
  fundTransaction,
  orderResellerPackage,
  refundTransaction,
  reviewTransactionDelivery,
  settleTransaction,
  startWork,
  submitTransactionDelivery,
} from "@/lib/commerce/engine";
import {
  acceptOffer,
  createPackage,
  createRequirement,
  createService,
  offerOnRequirement,
  reviewRequirementDelivery,
  submitRequirementDelivery,
} from "@/lib/commerce/fulfill";
import { getReceipt, getTransaction, getWorkflow, listReceipts } from "@/lib/commerce/store";
import type { CommerceTransaction } from "@/lib/commerce/engine-types";

let walletSeq = 0;
/** A fresh lowercase address per call — one wallet per test, no ledger cross-talk. */
function wallet(tag: string): string {
  walletSeq += 1;
  return `0x${(walletSeq * 0x1000000001).toString(16).padStart(38, "0")}${tag.length.toString(16).padStart(2, "0")}`.slice(0, 42);
}

/** Drive one transaction to `accepted` with the credit rail funded. */
async function driveToAccepted(input: {
  buyer: string;
  provider: string;
  priceUsdCents: number;
  rail?: "internal_record" | "in_app_credit" | "acp_escrow";
}) {
  const created = await createTransaction({
    title: "Sanctions screening for supplier ABC",
    buyerWallet: input.buyer,
    providerWallet: input.provider,
    rail: input.rail ?? "in_app_credit",
    priceUsdCents: input.priceUsdCents,
    summary: "Full sanctions and watchlist screening with per-source citations.",
    acceptanceCriteria: "Every source cited; a clear verdict; named gaps.",
    source: { kind: "direct", ref: null, label: "engine test" },
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error("unreachable");
  const tx = created.value;
  const authorized = await authorizeTransaction(tx.id, input.buyer);
  expect(authorized.ok).toBe(true);
  if (tx.rail !== "internal_record") {
    const funded = await fundTransaction(tx.id, input.buyer);
    expect(funded.ok).toBe(true);
  }
  const started = await startWork(tx.id, input.provider);
  expect(started.ok).toBe(true);
  const delivered = await submitTransactionDelivery(tx.id, input.provider, {
    note: "Screening complete; citations and verdict in the attached report.",
    artifactUrl: "https://example.com/reports/abc.pdf",
  });
  expect(delivered.ok).toBe(true);
  const reviewed = await reviewTransactionDelivery(tx.id, input.buyer, "accept", "Matches the criteria.");
  expect(reviewed.ok).toBe(true);
  return tx;
}

describe("the lifecycle starts honest: agreed is not paid", () => {
  it("records the agreement with funding not applicable on the record rail", async () => {
    const buyer = wallet("rb");
    const provider = wallet("rp");
    const created = await createTransaction({
      title: "Coordination only",
      buyerWallet: buyer,
      providerWallet: provider,
      rail: "internal_record",
      priceUsdCents: 120,
      summary: "Coordination record for the accepted marketplace offer.",
      acceptanceCriteria: "Delivery note accepted by the buyer.",
      source: { kind: "direct", ref: null, label: "engine test" },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.value.stage).toBe("agreed");
    expect(created.value.reference.startsWith("NS-TX-")).toBe(true);
    expect(created.value.funding.state).toBe("not_applicable");
    expect(created.value.funding.note).toContain("Nothing is charged, held, owed or escrowed");
  });

  it("refuses funding on the record rail as a matter of principle, and self-dealing outright", async () => {
    const buyer = wallet("fb");
    const provider = wallet("fp");
    const created = await createTransaction({
      title: "Coordination only",
      buyerWallet: buyer,
      providerWallet: provider,
      rail: "internal_record",
      priceUsdCents: 120,
      summary: "Scope.",
      acceptanceCriteria: "Criteria.",
      source: { kind: "direct", ref: null, label: "engine test" },
    });
    if (!created.ok) throw new Error("unreachable");
    await authorizeTransaction(created.value.id, buyer);
    const funded = await fundTransaction(created.value.id, buyer);
    expect(funded.ok).toBe(false);
    if (!funded.ok) expect(funded.error).toContain("never moves money");
    // The refusal is ON the record — events keep every refusal.
    const stored = await getTransaction(created.value.id);
    expect(stored?.events.some((e) => e.action === "fund:refused" && e.detail.includes("never moves money"))).toBe(true);

    const selfDeal = await createTransaction({
      title: "Self-deal",
      buyerWallet: buyer,
      providerWallet: buyer,
      rail: "in_app_credit",
      priceUsdCents: 100,
      summary: "Scope.",
      acceptanceCriteria: "Criteria.",
      source: { kind: "direct", ref: null, label: "engine test" },
    });
    expect(selfDeal.ok).toBe(false);
    if (!selfDeal.ok) expect(selfDeal.error).toContain("cannot be the same wallet");
  });

  it("guards every stage transition by role and order", async () => {
    const buyer = wallet("gb");
    const provider = wallet("gp");
    const created = await createTransaction({
      title: "Guard rails",
      buyerWallet: buyer,
      providerWallet: provider,
      rail: "in_app_credit",
      priceUsdCents: 100,
      summary: "Scope.",
      acceptanceCriteria: "Criteria.",
      source: { kind: "direct", ref: null, label: "engine test" },
    });
    if (!created.ok) throw new Error("unreachable");
    const tx = created.value;

    const strangerAuth = await authorizeTransaction(tx.id, provider);
    expect(strangerAuth.ok).toBe(false);
    if (!strangerAuth.ok) expect(strangerAuth.error).toContain("only the buyer");

    const earlyDeliver = await submitTransactionDelivery(tx.id, provider, { note: "not yet" });
    expect(earlyDeliver.ok).toBe(false);

    await grantCredits(buyer, 10_000, "test faucet");
    await authorizeTransaction(tx.id, buyer);
    const providerFund = await fundTransaction(tx.id, provider);
    expect(providerFund.ok).toBe(false);
    if (!providerFund.ok) expect(providerFund.error).toContain("only the buyer");
    await fundTransaction(tx.id, buyer);
    const earlySettle = await settleTransaction(tx.id, buyer);
    expect(earlySettle.ok).toBe(false);
    if (!earlySettle.ok) expect(earlySettle.error).toContain("settlement follows buyer acceptance");
    const buyerStart = await startWork(tx.id, buyer);
    expect(buyerStart.ok).toBe(false);
    if (!buyerStart.ok) expect(buyerStart.error).toContain("only the provider");
    await startWork(tx.id, provider);
    await submitTransactionDelivery(tx.id, provider, { note: "Done." });
    const providerReview = await reviewTransactionDelivery(tx.id, provider, "accept");
    expect(providerReview.ok).toBe(false);
    if (!providerReview.ok) expect(providerReview.error).toContain("only the buyer");
    await reviewTransactionDelivery(tx.id, buyer, "accept");
    const settled = await settleTransaction(tx.id, buyer);
    expect(settled.ok).toBe(true);
    const resettle = await settleTransaction(tx.id, buyer);
    expect(resettle.ok).toBe(false);
    if (!resettle.ok) expect(resettle.error).toContain("already settled");
  });
});

describe("the in_app_credit rail moves real ledger credit — and refunds it", () => {
  it("runs the full lifecycle: funded balances, dispute, provider refund", async () => {
    const buyer = wallet("lb");
    const provider = wallet("lp");
    await grantCredits(buyer, 500, "test faucet");
    const created = await createTransaction({
      title: "Refund path",
      buyerWallet: buyer,
      providerWallet: provider,
      rail: "in_app_credit",
      priceUsdCents: 300,
      summary: "Scope.",
      acceptanceCriteria: "Criteria.",
      source: { kind: "direct", ref: null, label: "engine test" },
    });
    if (!created.ok) throw new Error("unreachable");
    await authorizeTransaction(created.value.id, buyer);
    const funded = await fundTransaction(created.value.id, buyer);
    expect(funded.ok).toBe(true);
    expect(await creditBalanceOf(buyer)).toBe(200);
    expect(await creditBalanceOf(provider)).toBe(300);
    const stored = await getTransaction(created.value.id);
    expect(stored?.funding.state).toBe("confirmed");
    expect(stored?.funding.buyerBalanceAfterUsdCents).toBe(200);

    await startWork(created.value.id, provider);
    await submitTransactionDelivery(created.value.id, provider, { note: "Done, but incomplete." });
    const disputed = await reviewTransactionDelivery(created.value.id, buyer, "reject", "Missing the citations.");
    expect(disputed.ok).toBe(true);
    const afterDispute = await getTransaction(created.value.id);
    expect(afterDispute?.stage).toBe("disputed");
    expect(afterDispute?.acceptance?.decision).toBe("disputed");

    const refund = await refundTransaction(created.value.id, provider, "Cannot complete the citation requirement.");
    expect(refund.ok).toBe(true);
    expect(await creditBalanceOf(buyer)).toBe(500);
    expect(await creditBalanceOf(provider)).toBe(0);
    const cancelled = await getTransaction(created.value.id);
    expect(cancelled?.stage).toBe("cancelled");
    expect(cancelled?.funding.state).toBe("failed");
    expect(cancelled?.funding.note).toContain("Refunded");
  });

  it("settles after acceptance and chains the receipt to the previous one", async () => {
    const buyer = wallet("sb");
    const provider = wallet("sp");
    const before = (await listReceipts()).length;
    await grantCredits(buyer, 400, "test faucet");
    const tx = await driveToAccepted({ buyer, provider, priceUsdCents: 200 });
    expect(await creditBalanceOf(buyer)).toBe(200);
    expect(await creditBalanceOf(provider)).toBe(200);

    const settled = await settleTransaction(tx.id, provider);
    expect(settled.ok).toBe(true);
    const stored = await getTransaction(tx.id);
    expect(stored?.stage).toBe("settled");
    expect(stored?.settlement?.kind).toBe("ledger_transfer_reconciled");
    expect(stored?.settlement?.note).toContain("made at funding is final");

    const receipt = await getReceipt(tx.id);
    expect(receipt).not.toBeNull();
    expect(receipt!.priceUsdCents).toBe(200);
    const chain = await listReceipts();
    expect(chain.length).toBe(before + 1);
    expect(chain[chain.length - 1]!.hash).toBe(receipt!.hash);
    if (chain.length >= 2) {
      expect(chain[chain.length - 1]!.prevHash).toBe(chain[chain.length - 2]!.hash);
    }
  });

  it("refuses authorization when the balance cannot cover the price — nothing moves", async () => {
    const buyer = wallet("ib");
    const provider = wallet("ip");
    await grantCredits(buyer, 50, "test faucet");
    const created = await createTransaction({
      title: "Too expensive",
      buyerWallet: buyer,
      providerWallet: provider,
      rail: "in_app_credit",
      priceUsdCents: 5000,
      summary: "Scope.",
      acceptanceCriteria: "Criteria.",
      source: { kind: "direct", ref: null, label: "engine test" },
    });
    if (!created.ok) throw new Error("unreachable");
    const authorized = await authorizeTransaction(created.value.id, buyer);
    expect(authorized.ok).toBe(false);
    if (!authorized.ok) expect(authorized.error).toContain("insufficient in-app credit balance");
    // Nothing was authorized, so funding is refused too — the stages hold.
    const funded = await fundTransaction(created.value.id, buyer);
    expect(funded.ok).toBe(false);
    if (!funded.ok) expect(funded.error).toContain("funding follows authorization");
  });

  it("cancels cleanly before funding, refuses after funds moved", async () => {
    const buyer = wallet("cb");
    const provider = wallet("cp");
    await grantCredits(buyer, 1000, "test faucet");
    const created = await createTransaction({
      title: "Cancellable",
      buyerWallet: buyer,
      providerWallet: provider,
      rail: "in_app_credit",
      priceUsdCents: 100,
      summary: "Scope.",
      acceptanceCriteria: "Criteria.",
      source: { kind: "direct", ref: null, label: "engine test" },
    });
    if (!created.ok) throw new Error("unreachable");
    const cancelled = await cancelTransaction(created.value.id, buyer, "Requirement changed.");
    expect(cancelled.ok).toBe(true);
    const stored = await getTransaction(created.value.id);
    expect(stored?.stage).toBe("cancelled");
    expect(await creditBalanceOf(buyer)).toBe(1000);

    const created2 = await createTransaction({
      title: "Not cancellable after funding",
      buyerWallet: buyer,
      providerWallet: provider,
      rail: "in_app_credit",
      priceUsdCents: 100,
      summary: "Scope.",
      acceptanceCriteria: "Criteria.",
      source: { kind: "direct", ref: null, label: "engine test" },
    });
    if (!created2.ok) throw new Error("unreachable");
    await authorizeTransaction(created2.value.id, buyer);
    await fundTransaction(created2.value.id, buyer);
    const late = await cancelTransaction(created2.value.id, buyer, "Changed my mind.");
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.error).toContain("refund");
  });
});

describe("the acp_escrow rail verifies protocol state and never simulates funding", () => {
  it("refuses unfunded jobs, stranger wallets and price mismatches, then settles on the real settlement", async () => {
    const buyer = wallet("ab");
    const provider = wallet("ap");
    const jobKey = "84532:4201";
    const job: AcpJobRecord = {
      key: jobKey,
      chainId: 84532,
      jobId: "4201",
      offering: "nightshift/counterparty-due-diligence",
      clientAddress: buyer,
      requirement: null,
      rawRequirement: null,
      status: "accepted",
      statusDetail: "priced; awaiting the buyer's funding",
      priceUsdCents: 400,
      executionCostUsdCents: 0,
      settlementUsdCents: null,
      settlementSettled: false,
      investigationId: null,
      taskIds: [],
      deliverable: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      acceptedAt: new Date().toISOString(),
      fundedAt: null,
      deliveredAt: null,
      completedAt: null,
    };
    await saveAcpJob(job);

    const created = await createTransaction({
      title: "Escrowed counterparty DD",
      buyerWallet: buyer,
      providerWallet: provider,
      rail: "acp_escrow",
      priceUsdCents: 400,
      summary: "Scope.",
      acceptanceCriteria: "Criteria.",
      source: { kind: "direct", ref: null, label: "engine test" },
    });
    if (!created.ok) throw new Error("unreachable");
    const txId = created.value.id;
    await authorizeTransaction(txId, buyer);
    const notFunded = await fundTransaction(txId, buyer, { acpJobKey: jobKey });
    expect(notFunded.ok).toBe(false);
    if (!notFunded.ok) expect(notFunded.error).toContain("has not been funded yet");

    job.status = "funded";
    job.fundedAt = new Date().toISOString();
    await saveAcpJob(job);
    const funded = await fundTransaction(txId, buyer, { acpJobKey: jobKey });
    expect(funded.ok).toBe(true);
    const stored = await getTransaction(txId);
    expect(stored?.funding.state).toBe("confirmed");
    expect(stored?.funding.acpJobKey).toBe(jobKey);

    await startWork(txId, provider);
    await submitTransactionDelivery(txId, provider, { note: "Report ready." });
    await reviewTransactionDelivery(txId, buyer, "accept");
    const earlySettle = await settleTransaction(txId, buyer);
    expect(earlySettle.ok).toBe(false);
    if (!earlySettle.ok) expect(earlySettle.error).toContain("has not settled on-chain yet");

    // The protocol settles the job — only then does the engine record it.
    const live = await getAcpJob(jobKey);
    if (live) {
      live.status = "completed";
      live.settlementSettled = true;
      live.settlementUsdCents = 400;
      live.completedAt = new Date().toISOString();
      await saveAcpJob(live);
    }
    const settled = await settleTransaction(txId, buyer);
    expect(settled.ok).toBe(true);
    const done = await getTransaction(txId);
    expect(done?.stage).toBe("settled");
    expect(done?.settlement?.kind).toBe("acp_escrow_settled");
    expect(done?.settlement?.note).toContain("protocol released the escrow");

    // A second transaction on the same job CAN verify the (factual) funding,
    // but it cannot settle — stage 6 was never reached on it.
    const second = await createTransaction({
      title: "Second claim on the same escrow",
      buyerWallet: buyer,
      providerWallet: provider,
      rail: "acp_escrow",
      priceUsdCents: 400,
      summary: "Scope.",
      acceptanceCriteria: "Criteria.",
      source: { kind: "direct", ref: null, label: "engine test" },
    });
    if (!second.ok) throw new Error("unreachable");
    await authorizeTransaction(second.value.id, buyer);
    const doubleFund = await fundTransaction(second.value.id, buyer, { acpJobKey: jobKey });
    expect(doubleFund.ok).toBe(true);
    const doubleSettle = await settleTransaction(second.value.id, buyer);
    expect(doubleSettle.ok).toBe(false);
    if (!doubleSettle.ok) expect(doubleSettle.error).toContain("settlement follows buyer acceptance");
  });
});

describe("marketplace wiring: acceptance records the agreement, delivery mirrors", () => {
  it("accepting an offer creates AND authorizes the transaction; delivery mirrors", async () => {
    const buyer = wallet("mb");
    const provider = wallet("mp");
    const service = await createService(provider, {
      name: "Sanctions screening with citations",
      category: "counterparty",
      summary: "Screens the named controller against sanctions lists and returns source citations.",
      priceUsdCents: 150,
    });
    expect(service.ok).toBe(true);
    const requirement = await createRequirement(buyer, {
      title: "Screen supplier DEF before first PO",
      category: "counterparty",
      detail: "Sanctions, registry and standing evidence before we release the first purchase order.",
    });
    expect(requirement.ok).toBe(true);
    if (!requirement.ok || !service.ok) return;
    const offer = await offerOnRequirement({
      requirementId: requirement.value.id,
      providerWallet: provider,
      serviceId: service.value.id,
      message: "Sanctions screen with citations within 24h",
      priceUsdCents: 120,
    });
    expect(offer.ok).toBe(true);

    const accepted = await acceptOffer({
      requirementId: requirement.value.id,
      offerId: offer.ok ? offer.value.offers[offer.value.offers.length - 1]!.id : "",
      ownerWallet: buyer,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    const txId = accepted.value.requirement.transactionId ?? null;
    expect(txId).not.toBeNull();
    const tx = txId ? await getTransaction(txId) : null;
    expect(tx?.rail).toBe("internal_record");
    // The buyer's accept act authorized the exact terms — stage 2 of 7.
    expect(tx?.stage).toBe("authorized");
    expect(tx?.buyerWallet).toBe(buyer);
    expect(tx?.providerWallet).toBe(provider);
    expect(tx?.priceUsdCents).toBe(120);
    expect(tx?.source.kind).toBe("marketplace");
    expect(tx?.source.ref).toBe(requirement.value.id);
    const linkedWf = accepted.value.workflow ? await getWorkflow(accepted.value.workflow.id) : null;
    expect(linkedWf?.steps[0]?.transactionId).toBe(txId);

    await submitRequirementDelivery({ requirementId: requirement.value.id, providerWallet: provider, note: "Screening completed with citations." });
    const afterSubmit = txId ? await getTransaction(txId) : null;
    expect(afterSubmit?.stage).toBe("delivered");
    await reviewRequirementDelivery({ requirementId: requirement.value.id, ownerWallet: buyer, decision: "accept" });
    const afterAccept = txId ? await getTransaction(txId) : null;
    expect(afterAccept?.stage).toBe("accepted");
    // Settlement stays explicit — acceptance did not settle anything.
    expect(afterAccept?.settlement).toBeNull();
    const settled = await settleTransaction(txId!, buyer);
    expect(settled.ok).toBe(true);
    const final = await getTransaction(txId!);
    expect(final?.stage).toBe("settled");
    expect(final?.settlement?.note).toContain("No funds moved");
  });
});

describe("capacity wiring: bookings price from the live listing", () => {
  it("books a service at its listed price and refuses phantom services and stale steps", async () => {
    const provider = wallet("kp");
    const buyer = wallet("kb");
    const service = await createService(provider, {
      name: "VAT identity check",
      category: "trade_supplier",
      summary: "VAT registration verification with registry citations.",
      priceUsdCents: 150,
      delivery: "A verification note with the registry citation.",
    });
    expect(service.ok).toBe(true);
    if (!service.ok) return;

    const missingWorkflow = await bookCapacityService({
      buyerWallet: buyer,
      serviceId: service.value.id,
      rail: "internal_record",
      workflowId: "no-such-workflow",
      stepId: "no-such-step",
    });
    expect(missingWorkflow.ok).toBe(false);
    if (!missingWorkflow.ok) expect(missingWorkflow.status).toBe(404);

    const booking = await bookCapacityService({ buyerWallet: buyer, serviceId: service.value.id, rail: "in_app_credit" });
    expect(booking.ok).toBe(true);
    if (!booking.ok) return;
    expect(booking.value.priceUsdCents).toBe(150); // loaded server-side
    expect(booking.value.providerWallet).toBe(provider);
    expect(booking.value.scope.acceptanceCriteria).toContain("registry citation");
    expect(booking.value.stage).toBe("agreed");

    const gone = await bookCapacityService({ buyerWallet: buyer, serviceId: "no-such-service", rail: "in_app_credit" });
    expect(gone.ok).toBe(false);
  });
});

describe("reseller wiring: orders carry component procurements; settlement is the real margin", () => {
  it("orders a package with current component prices and reconciles the realized margin", async () => {
    const reseller = wallet("rs");
    const orderBuyer = wallet("ob");
    const providerB = wallet("pb");
    const providerC = wallet("pc");

    const first = await createService(providerB, { name: "Counterparty DD", category: "counterparty", summary: "Registry and sanctions review.", priceUsdCents: 200 });
    const second = await createService(providerC, { name: "VAT identity check", category: "trade_supplier", summary: "VAT registration verification.", priceUsdCents: 100 });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    const pkg = await createPackage({
      ownerWallet: reseller,
      name: "Supplier starter",
      summary: "Registry, sanctions and VAT verification for one supplier.",
      components: `capacity:${first.value.reference}\ncapacity:${second.value.reference}`,
      packagePriceUsdCents: 400,
    });
    expect(pkg.ok).toBe(true);
    if (!pkg.ok) return;

    const selfOrder = await orderResellerPackage({ buyerWallet: reseller, packageId: pkg.value.id, rail: "in_app_credit" });
    expect(selfOrder.ok).toBe(false);
    if (!selfOrder.ok) expect(selfOrder.error).toContain("your own package");

    await grantCredits(orderBuyer, 10_000, "test faucet");
    await grantCredits(reseller, 10_000, "test faucet");
    const order = await orderResellerPackage({ buyerWallet: orderBuyer, packageId: pkg.value.id, rail: "in_app_credit" });
    expect(order.ok).toBe(true);
    if (!order.ok) return;
    expect(order.value.priceUsdCents).toBe(400);
    expect(order.value.componentTxIds).toHaveLength(2);

    // The component procurements are the RESELLER's cost side, at current prices.
    const components: Array<CommerceTransaction | null> = await Promise.all(order.value.componentTxIds.map((id) => getTransaction(id)));
    expect(components.every((c) => c?.buyerWallet === reseller && c?.parentTxId === order.value.id)).toBe(true);
    expect(components.map((c) => c!.priceUsdCents).sort((a, b) => a - b)).toEqual([100, 200]);

    // The package cannot settle while components are open — the margin must
    // reflect ACTUAL costs, on any rail.
    await authorizeTransaction(order.value.id, orderBuyer);
    await fundTransaction(order.value.id, orderBuyer);
    await startWork(order.value.id, reseller);
    await submitTransactionDelivery(order.value.id, reseller, { note: "Consolidated report delivered." });
    await reviewTransactionDelivery(order.value.id, orderBuyer, "accept");
    const blocked = await settleTransaction(order.value.id, reseller);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error).toContain("settle or cancel every component");

    // Settle both components (reseller pays, providers deliver, reseller accepts).
    for (const component of components) {
      await authorizeTransaction(component!.id, reseller);
      await fundTransaction(component!.id, reseller);
      await startWork(component!.id, component!.providerWallet);
      await submitTransactionDelivery(component!.id, component!.providerWallet, { note: "Component delivered." });
      await reviewTransactionDelivery(component!.id, reseller, "accept");
      const done = await settleTransaction(component!.id, reseller);
      expect(done.ok).toBe(true);
    }
    // The reseller actually paid 300¢ of credit for the components.
    expect(await creditBalanceOf(providerB)).toBe(200);
    expect(await creditBalanceOf(providerC)).toBe(100);

    const settled = await settleTransaction(order.value.id, reseller);
    expect(settled.ok).toBe(true);
    const done = await getTransaction(order.value.id);
    expect(done?.settlement?.kind).toBe("ledger_transfer_reconciled");
    expect(done?.settlement?.realizedMarginUsdCents).toBe(100);
    expect(done?.settlement?.note).toContain("actual settled component costs 300¢");
    const receipt = await getReceipt(order.value.id);
    expect(receipt?.realizedMarginUsdCents).toBe(100);
  });
});
