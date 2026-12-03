# External-agent purchase walkthrough (#57)

Season II brief #57 asks for a demonstration that **independent applications
can purchase specialist intelligence developed for Minds**. This walkthrough is
that demonstration, reproducible with one command and a script that carries no
NIGHTSHIFT server code in the purchase path:

```
node scripts/external-agent-walkthrough.mjs ["Company Name"] ["US"]
```

The script is the independent application. It discovers Minds on the node
catalog, resolves legal identity for free, captures the live x402 payment
challenge, and (optionally) settles it with the standard x402 client — then
cross-verifies the claims with the independently operated Praman Desk verifier
(#55). A default run **spends nothing**.

## Stages

| # | Stage | Cost | What it proves |
| --- | --- | --- | --- |
| 1 | **DISCOVER** — `GET /api/miners` on the node, filter the NIGHTSHIFT fleet | $0 | An outside app can find the specialist Minds and their measured scores |
| 2 | **RESOLVE** — exact GLEIF legal identity before anything is paid | $0 | The free-before-paid discipline: colloquial names are resolved for free so the paid ask is precise |
| 3 | **PROBE** — `POST /engine/v1/ask/zk-corp-atlas` → live 402 challenge | $0 | The payment rail is real and inspectable: scheme, network, asset, amount, payTo |
| 4 | **PAY + ANSWER** — sign the exact challenge with `@x402/fetch` + `ExactEvmScheme`, read the answer + receipt | exactly the challenged amount, guarded by `WALKTHROUGH_MAX_CENTS` (default 3¢) | A funded external wallet purchases without any NIGHTSHIFT involvement |
| 5 | **CROSS-VERIFY** — claims forwarded to Praman Desk's keyless verifier (miner #6314) | $0 | The #55 cross-verification works from the same independent script |

## Observed output (live run, 2026-12-03, free stages)

```
━━━ Stage 1 · DISCOVER specialist Minds on the node catalog ━━━
node catalog: 2252 miners total, 18 NIGHTSHIFT specialist Minds:
  #6236 nightshift-crypto · active · served 53 · latest CRYPTO_PRICE_USD score 0.97 (rank 9, epoch 108)
  #6272 nightshift-netmonitor · active · served 4 · latest SERVER_UPTIME_MONITOR_GENERAL score 0.9209 (rank 3, epoch 108)
  #6249 nightshift-tvl · active · served 2 · latest TVL_LOOKUP_GENERAL score 0.9131 (rank 2, epoch 108)
  … (15 more)

━━━ Stage 2 · RESOLVE the exact GLEIF legal identity (free) ━━━
GLEIF: 4 record(s); resolved → "Siemens AG"

━━━ Stage 3 · PROBE the router ask and capture the live x402 challenge ━━━
live x402 challenge captured (x402Version 2); the outside app is offered:
  · exact on eip155:84532 · 10000 atomic · asset 0x036CbD…dCF7e · payTo 0xC0A3…e2e
  · exact on solana:EtWTRABZaYq6… · 10000 atomic · asset 4zMMC9…cDU · payTo G53Ebe…bix
  · escrow on eip155:11155111 · 10000 atomic · payTo 0x72a7…8b
priceable exact-EVM offer: 1 USDC cents (eip155:84532).

━━━ Stage 5 · CROSS-VERIFY the claims with Praman Desk (miner #6314) ━━━
verdict: HOLD_FOR_MISSING_EVIDENCE · approved: false
counts: verified 0 · contradicted 0 · missingEvidence 1
bundle seal: 0x57cf…c1e4e (the verifier's bundle seal, not a hash of the input)
```

## Running the paid leg (optional, test money)

```
TELEGRAPH_EVM_PRIVATE_KEY=0x... node scripts/external-agent-walkthrough.mjs
```

- The key is read from the environment only, never printed or stored.
- The script prices the challenge **before** any signature exists and refuses
  to sign when the offer exceeds `WALKTHROUGH_MAX_CENTS` (default 3¢) — the
  same budget-guard discipline as the app's own `askAuto`.
- Only the exact-scheme EVM option is signed; unimplemented schemes (escrow,
  Solana) are never guessed at.
- On success the script prints the miner answer, `signal_hash`, and the decoded
  `X-TELEGRAPH-RECEIPT` (receipt hash, rail, amount, epoch, settlement) — the
  same paper trail the Counterparty Mind UI shows. The tester's earlier paid
  ask through this rail settled and verified end-to-end (four live x402
  payments across Monad Sepolia and Solana mainnet on record).

## Why this is #57 and not a re-skinned demo

- The purchasing party is a **plain script with its own wallet** — no NIGHTSHIFT
  server code participates in discovery, pricing, payment, or answer delivery.
- The purchased intelligence is **specialist** (pinned
  CORPORATE_REGISTRY_LOOKUP_GENERAL at the zk-corp-atlas provider).
- The receipt and signal hash make the purchase **verifiable afterwards**, and
  stage 5 shows a second independent agent (Praman Desk) auditing the claims —
  an economy where applications purchase from one specialist and cross-check
  with another.

## Related

- `docs/praman-desk.md` — the cross-verification integration (#55).
- `docs/recurring-intelligence-economics.md` — the recurring business these
  purchases feed (#56).
