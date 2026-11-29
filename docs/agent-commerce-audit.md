# Agent Commerce audit — every money-touching path vs the intended lifecycle

Date: 2026-11-29 · Scope: `src/lib/commerce/*`, `src/lib/acp/*`, `src/lib/wallet/credits.ts`,
`src/app/api/commerce/*`, `src/app/api/acp/*`, commerce UI (`src/components/commerce/*`,
`src/components/buyer/buyer-desk.tsx`), `tests/commerce.test.ts`.

The intended lifecycle (product spec):

1. **Offer agreed** — exact scope, price, delivery, deadline.
2. **Payment authorized** — funding rail selected, buyer explicitly approves.
3. **Job funded** — payment confirmed, or a clearly disclosed non-escrow state recorded.
4. **Work in progress** — structured progress.
5. **Delivery submitted** — actual deliverable + evidence.
6. **Buyer acceptance** — accept or dispute against agreed criteria.
7. **Settlement reconciled** — release or reconciliation confirmed, durable receipt.

Hard rules: accepting an offer is not payment; a delivery note is not verified
fulfillment; marking a job complete is not settlement; never imply escrow that
does not exist.

## 1. Path-by-path verdict

| Path | What the code does today | Lifecycle stages actually implemented | Verdict |
|---|---|---|---|
| Intro purchase (`fulfillCommercePurchase`, fulfill.ts:954) | Writes a `CommerceJob` (rail `internal_credit`, $0.01, `settled: true`) and creates the real artifact (requirement / listing / workflow / package). No money anywhere. | none — it is not a transaction at all | Records an artifact; the "settled" vocabulary is dishonest (see §3) |
| Marketplace accept (`acceptOffer`, fulfill.ts:256) | Flips offer → accepted, requirement → in_progress, opens a coordination workflow | 1 (agreement, implicit) | No stage 2–7 exists; UI button "Accept $0.40 offer" invites a payment reading |
| Marketplace delivery (`submitRequirementDelivery` / `reviewRequirementDelivery`) | Provider note + URL recorded; buyer accept/reject recorded | 5–6 (recorded decisions only) | Nothing verifies the deliverable; acceptance ≠ fulfillment; no settlement follows |
| Capacity booking | **Does not exist** — listings are matched/offered but cannot be booked | 0 of 7 | Missing feature, honest absence |
| Workflow paid steps | Desk steps ride the real Deal Desk engine; paid runs stay parked at the human approval gate (runWorkflowStep:738–760) | n/a (coordination, not commerce) | Correct — and it must stay that way |
| Reseller package (`createPackage`) | Components priced from live Capacity listings; margin = advertised spread | 1 (agreement-shaped listing) | No purchase path; spread ≠ realized margin — correctly disclaimed in UI (reseller-section.tsx:133) |
| Reseller order | **Does not exist** | 0 of 7 | Missing feature |
| ACP provider rail (`acp/lifecycle.ts`) | Genuine ERC-8183 escrow: intake → setBudget (accept) → job.funded → investigation → deliver → evaluator completes | full 7, on protocol rails | The honest reference implementation |
| ACP buyer rail (`acp/buyer.ts` + buyer-browser) | Buyer signs createJob/allowance/fund/release with their own wallet; escrow release is the buyer's signature | full 7, on protocol rails | Honest; its escrow copy leaks onto the commerce tab (UI-16) |
| In-app credit ledger (`wallet/credits.ts`) | Real per-wallet balances, atomic `updateNamed` mutations, faucet-funded, self-auditing entries | n/a (used for run debits) | Sound foundation for a **direct-transfer** rail; today commerce never touches it |

Structural finding: there is **no shared transaction object** anywhere. Each
capability keeps its own ad-hoc state, so "what did the buyer actually pay for
and did it settle?" has no single answer. That is the gap the Commerce Engine
closes.

## 2. Auth/scope review (no bypasses found, pinned as regressions)

- All six commerce routes derive the wallet from the verified session cookie
  (`userAddressFromRequest`), never the body; owner-only mutations check
  `ownerWallet === caller` server-side (accept/review/close/update/retire).
- No self-dealing: `offerOnRequirement` refuses the requirement owner as offerer
  (fulfill.ts:209); capacity/reseller mutations are provider/owner-only.
- ACP buyer registration binds `clientAddress` from the session, refuses
  re-registering another wallet's job (buyer.ts:250); tx-hash fields are
  format-guarded.
- Nothing in commerce can approve a paid run — paid intelligence stays behind
  the desk's human approval gate (structural, verified in lifecycle.ts:268 and
  runWorkflowStep).

## 3. Honesty defects (UI + vocabulary) — fixed in this change set

1. "Settled internally by NIGHTSHIFT…" (`fulfill.ts:1039`, `catalog.ts:17`,
   `fulfill.ts:1060`, rendered at `commerce-jobs.tsx:36`) — nothing settled; a
   record was written. → "Recorded internally … no payment, no wallet
   signature, no escrow, no on-chain movement."
2. "Nothing settled — …" for failed jobs (`fulfill.ts:1020`) → "Not fulfilled …
   nothing was charged."
3. "Purchase for $0.01" / "Configure & purchase" (`commerce-desk.tsx:212,231`)
   → order wording, "nothing charged" made explicit.
4. "Your purchases — internal credit rail" (`commerce-jobs.tsx:19`) → "Your
   intro orders — internal records only (nothing charged, nothing settled)."
5. "$0.01 USDC" (`catalog.ts:5`) — names a token that never moves → "(USD,
   recorded internally — USDC is not charged or moved)".
6. "Accept $0.40 offer" with no boundary note (`marketplace-section.tsx:340`)
   → "records the decision, opens coordination; no payment" + standing board
   disclaimer.
7. Delivery chip "accepted" teal / requirement "delivered" presented as terminal
   success (`marketplace-section.tsx:241,209`) → suffixed "(record only)".
8. "Request changes" button producing a "rejected" chip (`:271-272`) → aligned.
9. "become bookable from the marketplace" (`catalog.ts:54`) — no booking path
   existed → "can be referenced in marketplace offers" (now true bookings exist
   via the engine).
10. ACP escrow/Basescan header visible above the commerce tab
    (`buyer-desk.tsx:499-519`) → scoped to the ACP tab only.
11. Type vocabulary feeding the UI: `CommerceJob.settled` / `settlementNote`
    keep their persisted field names (storage compatibility — document names
    and shapes are load-bearing) but their content and every rendered string
    now say "recorded", never "settled".

## 4. The fix: one shared transaction engine

`src/lib/commerce/engine.ts` implements the seven stages for every capability
on three explicitly different rails:

| Rail | What "funded" means | What "settled" means | Escrow? |
|---|---|---|---|
| `internal_record` | Not applicable — disclosed, nothing moves | Reconciled as an internal record | No — and never claimed |
| `in_app_credit` | Atomic buyer→provider transfer in the in-app credit ledger | Transfer is final; reconciliation receipt | No — direct transfer, operator-run ledger, disclosed |
| `acp_escrow` | Verified from the buyer's ACP job (their own on-chain signature) | Verified from the protocol's settlement | Yes — Virtuals ACP (ERC-8183), never simulated |

Settlement writes a durable, hash-chained receipt (`commerce-receipt-*` docs,
sha256 over the previous receipt's hash — tamper-evident order).

Wiring:

- **Marketplace**: accepting an offer now creates the transaction (stage 1,
  rail `internal_record` by default). The buyer can then authorize + fund it on
  a real rail; delivery submit/review mirror into stages 5–6; settlement closes
  stage 7 with a receipt.
- **Capacity**: `book` action creates a booking transaction at the listing's
  current price (price loaded server-side, never caller-supplied), optionally
  linked to a workflow step.
- **Workflows**: a coordination step assigned to a Capacity service can carry
  its booking transaction (`step.transactionId`); completion still requires
  accepted delivery.
- **Reseller**: `orderPackage` creates the buyer→reseller transaction at the
  package price plus per-component procurement transactions (reseller→component
  owners at the live listing prices). Package settlement requires every
  component settled or cancelled and records the **realized margin** =
  package price − actual settled component costs.

## 5. Deliberately out of scope

- No new blockchain code: the engine never signs anything. `in_app_credit`
  moves ledger credit; `acp_escrow` only verifies existing protocol state.
- Real escrow beyond ACP (custom contract) — different product, different
  guarantees; not attempted here.
- Automatic refunds for `acp_escrow` — the protocol owns those funds; the
  engine links and verifies, and points the user at the ACP journey.
