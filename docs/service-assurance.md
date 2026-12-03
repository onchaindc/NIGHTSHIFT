# Payment Infrastructure Reliability & Service Assurance (#44 anchor, #42 intelligence layer)

The founder-directed product surface for payment businesses, exchanges,
custodians and financial institutions. One workflow answers the commercial
questions that matter:

- Are our critical infrastructure providers performing?
- Is network performance deteriorating — **before** the outage?
- Which services are at risk of going offline?
- Are providers violating their contractual SLAs?
- How much money could the disruption cost us?
- What service credits can we claim?

Live at `/reliability` (quiet secondary link in the header, "Reliability").

## The workflow

| Step | Brief | What ships today | What is honest about it |
| --- | --- | --- | --- |
| **Monitor** | #44 | Live public status feeds (statuspage.io summary JSON) for six registered payment-infrastructure providers: Coinbase, Plaid, Circle (USDC), Twilio, Cloudflare, Infura. Per-feed indicator, components, open incidents, and the measured round-trip latency of the feed fetch itself. | Public feeds, not authorised SLA feeds. A blocked or unreachable feed renders `reached: false` with the reason — never a guessed state. |
| **Detect** | #42 | `detectDegradation` over any `TelemetrySample` series: uptime %, p50/p95, least-squares latency trend (ms/hour), early-vs-late error rate, outage minutes; named signals (`latency_drift`, `error_climb`, `tail_divergence`, `outage_observed`, `below_target`); an outlook of stable / deteriorating / degraded and a composite score. | Runs on a deterministic SIMULATED 48-hour series (labeled everywhere) until authorised telemetry connects. The method is the deliverable: authorised feeds replace the series through the same shape with zero analysis changes. |
| **Investigate** | #50 / #55 / #57 | The unpaid pre-flight of a canonical `SERVER_UPTIME_MONITOR` ask pinned to the NIGHTSHIFT netmonitor miner — the live x402 challenge with the exact price and rails. Payment continues through the Terminal's client-signed rail after explicit approval; nothing is ever auto-signed. | Free probe prices the ask; the purchase itself uses the same rail that settled four verified x402 payments. |
| **Quantify** | #44 | `assessSlaBreach`: availability vs target, breach verdict, affected transactions (outage minutes × the merchant's own txn/min), degraded-transaction weighting (×0.15, stated), revenue at risk, and the recoverable service credit from a tiered ladder — every formula echoed in the breakdown. | The merchant profile is the caller's own input, echoed verbatim. SLA terms are EXAMPLE schedules in the registry (documented on each record); real claims follow the executed contract. |
| **Verify** | #55 | The quantified claim is forwarded to Praman Desk (Telegraph miner #6314, independently operated, keyless) and its verdict is shown verbatim with provenance and bundle seal. | Keyless and free; no payment path touched. The verifier fails closed — unrecognizable input returns HOLD, never an approval. |
| **Report** | #44 | `buildServiceReport` assembles the evidence-backed markdown: live feed states with sources and timestamps, detection findings with their labels, the priced incident with formulas, the verifier's verdict, and a Sources/Method section that states what is NOT integrated yet. | The report says what the demonstration does not have (authorised feeds, executed contracts, transaction-level attribution) instead of implying it. |

## Why payments first, and how it extends

Payments is the first vertical because the questions are concrete and the
buyer is already at a desk with a provider list. The same six-step workflow
extends to exchanges, custodians, retail networks and other critical
infrastructure by changing the **registry** (providers + SLA terms) and the
**telemetry source** — the detector, quantifier, verifier and report builder
are provider-agnostic pure functions tested against hand-computed cases.

Recurring economics (#56): daily monitoring per provider is a recurring
intelligence service — revenue tied to monitored infrastructure, with
investigations (#55) and reports as paid events on the same rail.

## Files

| File | Role |
| --- | --- |
| `src/lib/reliability/telemetry.ts` | Provider registry + example SLA schedules, live statuspage collection (honest per-provider), deterministic labeled simulated series, credit ladder |
| `src/lib/reliability/analysis.ts` | `detectDegradation` (#42) and `assessSlaBreach` (#44) — pure, threshold constants named, formulas echoed |
| `src/lib/reliability/report.ts` | Evidence-backed report builder with data labels and honest limits |
| `src/lib/reliability/investigate.ts` | Pinned netmonitor probe bridge over `probeAsk` (injectable for tests) |
| `src/app/api/reliability/status/route.ts` | GET the live board |
| `src/app/api/reliability/assess/route.ts` | POST the quantification (+ labeled detection) |
| `src/app/api/reliability/investigate/route.ts` | POST the unpaid Minds probe |
| `src/components/reliability/reliability-client.tsx` + `src/app/(explorer)/reliability/page.tsx` | The workflow UI |
| `src/lib/explorer/nav.ts` | Reliability joins the secondary nav (contract test updated) |
| `tests/reliability-assurance.test.ts` | 24 hermetic tests: detector math, ladder walk, credit caps, determinism, live-shape replay, route validation, report assembly |

## Not yet integrated (the honest list)

1. Authorised provider telemetry feeds (uptime/latency/packet-loss) — the
   `TelemetrySample` shape is the seam; the swap requires no analysis changes.
2. Executed SLA contracts per provider — the registry carries EXAMPLE terms.
3. Transaction-level attribution — revenue at risk is an exposure estimate
   from the merchant's own profile, not booked loss.
