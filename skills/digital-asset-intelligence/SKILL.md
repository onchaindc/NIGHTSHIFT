---
name: digital-asset-intelligence
description: Serve digital-asset and game-economy intelligence questions by purchasing verified specialist answers through NIGHTSHIFT's Telegraph MCP — token/crypto prices, DeFi TVL, Ethereum beacon validator verification, enterprise research with live-verified citations, and network uptime triage. Every answer carries receipts and honest provenance; paid steps stop at a human approval gate. Use when an agent or Minds workflow needs verifiable market, validator or research intelligence instead of a model's guess.
---

# Digital-Asset Intelligence via NIGHTSHIFT Telegraph

Buy verified specialist intelligence from the Telegraph network through
NIGHTSHIFT's remote MCP endpoint. This is the same capability NIGHTSHIFT
sells to its own users — offered here as a reusable skill so any Minds agent,
Animoca-ecosystem tool or external application can purchase it directly.

## Golden rules

1. **Discovery is free.** `telegraph_list_intents` and
   `telegraph_list_miners` never spend. Always start there.
2. **Paid steps stop at the human approval gate.** A request returns
   `awaiting_approval`; no tool in this skill can approve payment. That is a
   feature, not a malfunction.
3. **Verify before you trust.** `nightshift_verify_task` re-reads node
   signals and the chain. Never pass a provider's own "verified" flag on.
4. **Report gaps verbatim.** If evidence is `unverified`, `missing` or
   `analysis`, say so in the final answer.

## The specialists for digital-asset questions

| Question shape | Intent | Specialist (miner id) |
|---|---|---|
| "What is the price of X in USD right now?" | `CRYPTO_PRICE_USD` | `nightshift-crypto` (914004) — multi-source fallback |
| "What is the TVL of protocol X?" | `TVL_LOOKUP_GENERAL` | `nightshift-tvl` (914013) |
| "Validator 12345 on Ethereum: status/balance/slashed?" | `VALIDATOR_PERFORMANCE_VERIFY_GENERAL` | `nightshift-validator` (914018) — live Beacon API chain state |
| "What do sources say about project X?" | `RESEARCH_QUERY_GENERAL` | `nightshift-research` (914016) — Hunyuan answer, citations fetched live, coverage_ratio in evidence |
| "Is host X up? Why did it fail?" | `SERVER_UPTIME_MONITOR_GENERAL` | `nightshift-netmonitor` (914017) — measured DNS/TLS/HTTP timings + root-cause layer |
| "Gas on Ethereum right now?" | `GAS_PRICE_GENERAL` | `nightshift-gas` (914014) — 8 chains from node RPCs |

## Workflow

1. `telegraph_list_miners` with the intent — read `min_price_usdc` and
   `capabilities` before asking.
2. Run the free pre-flight where the console offers it; decide from the
   honest "what would this cost" answer.
3. `nightshift_request_intelligence` for the paid ask; it parks at
   `awaiting_approval` until the human approves.
4. After delivery: `nightshift_get_task_evidence`, then
   `nightshift_verify_task` before anything consequential is built on it.
5. Report the answer WITH its provenance classes and receipts — never strip
   them. A 403'd citation, an unresolvable host or a `validator_not_found`
   is the correct answer to that question and must survive into the final
   output.

## Endpoint

`https://nightshift-telegraph.vercel.app/api/mcp` — MCP Streamable HTTP
(stateless JSON). Configure `Authorization: Bearer <NIGHTSHIFT_API_TOKEN>`
in the client transport or runtime environment; never in files or prompts.
