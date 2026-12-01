# Tencent Hunyuan agents × Telegraph — reusable integration (use case #29)

Any agent powered by Tencent Hunyuan can purchase independently ranked
specialist intelligence through NIGHTSHIFT's remote MCP endpoint. The
integration is one URL, one bearer token, and the `nightshift-telegraph`
skill — no SDK lock-in, no code changes to the agent framework.

## Endpoint

- **MCP endpoint:** `https://nightshift-telegraph.vercel.app/api/mcp`
  (MCP Streamable HTTP, stateless JSON mode — works with the official
  TypeScript MCP SDK and any Hunyuan Agent/ADP tool-calling runtime that
  speaks MCP or plain HTTP).
- **Auth:** discovery tools are open; paid tools need
  `Authorization: Bearer <NIGHTSHIFT_API_TOKEN>` configured as an
  environment variable of the agent runtime. The token never appears in
  prompts, logs or code.
- **Skill:** `/skills/nightshift-telegraph/SKILL.md` in this repository —
  load it as the agent's instruction file.

## The four controls the use case requires — already enforced by the platform

| Control | Where it lives |
|---|---|
| **Expenditure controls** | Free discovery + `nightshift_create_free_investigation` can never spend. Paid asks return `awaiting_approval`; a human approves each spend (operator token or Approvals console). No tool in the integration can approve. |
| **Intelligence receipts** | Every delivery carries x402 payment receipts, settlement proofs and a spend ledger entry — replayable, not a vendor claim. |
| **Evidence verification** | `nightshift_verify_task` re-reads the node's signal store and the chain itself; provenance classes are `verified / verification_failed / unverified / missing / analysis`. Reports must name gaps verbatim. |
| **Recovery of missing intelligence** | Unsupported requirements are recorded as explicit gaps in the task record — the caller sees exactly what was NOT found and may re-ask a different specialist, instead of receiving a confident-looking hole. |

## Example workflows (Hunyuan hy4 server-side today)

1. **Enterprise research** — Hunyuan agent asks "what do independent sources
   say about vendor X?" → `RESEARCH_QUERY_GENERAL` specialist
   (`nightshift-research`) answers with citations, each fetched live; coverage
   ratio and per-citation HTTP status are in the evidence. Free pre-flight
   first, paid ask only on approval.
2. **Network incident triage** — "is api.customer.com up and why did it fail?"
   → `SERVER_UPTIME_MONITOR_GENERAL` specialist (`nightshift-netmonitor`)
   returns measured DNS/TLS/HTTP timings and a layer-specific
   `root_cause_hint` (DNS / certificate / origin / connectivity).
3. **Staking verification** — "validator 12345: status, balance, slashed?"
   → `VALIDATOR_PERFORMANCE_VERIFY_GENERAL` specialist
   (`nightshift-validator`) reads live beacon chain state, honest negatives
   for unknown validators.

The same three specialists are registered on the Telegraph network as
standalone miners (YAMLs in `onchaindc/CORPTRACE`), so Tencent-side agents
and any third-party agent buy the identical capability through the network
without this console — one supply, two distribution surfaces.
