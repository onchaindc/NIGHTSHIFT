# Praman Desk verification layer (#55)

NIGHTSHIFT now consumes the verification intelligence of an **independently
developed agent** — Praman Desk, Telegraph node miner **#6314**
(`praman-compliance-miner`, https://praman-desk.vercel.app, active, 773+
requests served at integration time). This is the funded-workflow companion
piece of Season II brief #55: two independently built agents, each with its own
deployment and business, composing through a documented keyless API.

## What it does

After a paid Counterparty ask completes, the answer's claims can be forwarded
to Praman Desk's keyless deterministic verifier
(`POST /api/agent/verify-output`). The verdict is displayed **verbatim** in a
new "Praman Desk cross-verification" section of the Counterparty Mind page — a
second, independent specialist opining on the same output before anyone acts on
it. Any application can also call the route directly:

```
POST /api/agent/verify-output
{ "question": "...", "answer": "...", "evidence": [ ... ] }   // evidence optional, ≤20 items
→ { "status": "<verdict>", "verification": { verdict, approved, counts{verified,contradicted,missingEvidence},
    sha256Seal, summary, model, provenance{minerId,minerSlug,baseUrl,fetchedAt}, ... } }
```

## What it deliberately is NOT

- **No payment, no signature, no wallet.** The endpoint is keyless and free by
  design (verified live 2026-12-03: HTTP 200 with no auth header). The payment
  path is untouched — zero changes to rails, escrow, or settlement.
- **No verdict editing.** The route forwards the bundle and returns the
  verifier's own verdict; NIGHTSHIFT never re-grades or overrides it.
- **No silent failure.** Verifier unreachable / non-200 / malformed response →
  an explicit error, never a fabricated verdict.

## Observed wire contract (live probes, 2026-12-03)

Response (HTTP 200, ~1 ms):

```json
{
  "ok": true,
  "intent": "AGENT_OUTPUT_CLAIM_VERIFICATION",
  "model": "tencent-hunyuan-enterprise-agent",
  "generationMode": "deterministic_bundle_audit",
  "verdict": "HOLD_FOR_MISSING_EVIDENCE",
  "approved": false,
  "counts": { "verified": 0, "contradicted": 0, "missingEvidence": 1 },
  "financialExposurePreventedUsd": 0,
  "claimMatrix": [],
  "omittedOrUnverifiedClaims": [],
  "wasmComparator": "651-byte WebAssembly Bit-Exact Engine",
  "sha256Seal": "0x57cfbeb732d173e65d24c0d3bd086100391eee87278a1b5186a7cea8e23c1e4e",
  "summary": "TENCENT #03 VERIFIER HOLD: Insufficient verifiable evidence (1 omitted or unverified claim(s)).",
  "latencyMs": 1, "timestamp": "..."
}
```

Two honest-labeling facts established by probe, documented and enforced in the
UI:

1. **`sha256Seal` is constant across inputs** (identical for a different
   question, an evidence-bearing bundle, and an empty request), so it is the
   verifier's **bundle/build seal** — the UI labels it as exactly that and
   never as "a hash of your answer".
2. **The verifier fails closed**: evidence-free or unrecognized input returns
   `HOLD_FOR_MISSING_EVIDENCE`, never an approval.

## Configuration

Nothing to set — `PRAMAN_DESK_BASE_URL` defaults to
`https://praman-desk.vercel.app` (see `env.example`). Override only to repoint.

## Files

| File | Role |
| --- | --- |
| `src/lib/praman.ts` | Typed client: contract validation, provenance, `PramanVerifyError` |
| `src/app/api/agent/verify-output/route.ts` | Public keyless proxy with payload caps |
| `src/components/counterparty/praman-verify-card.tsx` | Verdict panel (verdict, counts, seal, provenance) |
| `src/components/counterparty/counterparty-client.tsx` | Wires the card after the answer section, prefilled from the probed request + committed answer |
| `tests/praman-desk.test.ts` | 12 hermetic tests replaying the live contract at the fetch boundary |
| `scripts/external-agent-walkthrough.mjs` | Stage 5 of the external-agent walkthrough exercises the same cross-verification |

## Verified end-to-end (2026-12-03)

- Live probes against the real verifier (contract capture above).
- The external-agent walkthrough's cross-verify stage ran live:
  verdict `HOLD_FOR_MISSING_EVIDENCE`, counts `verified 0 · contradicted 0 ·
  missingEvidence 1`, bundle seal `0x57cf…c1e4e` — reported as received.
- 12/12 hermetic tests pass; no network dependency in the suite.
