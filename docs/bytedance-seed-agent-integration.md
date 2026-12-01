# ByteDance Seed agent integration — spec and wire contract

Status: **LIVE-VERIFIED (2026-12-01).** The adapter ran end-to-end against the
real OpenRouter API through the production code path — provider pin accepted,
schema-enforced verdict memo returned, serving provider recorded. The run is
reproducible: `bun scripts/bytedance-live-probe.ts`.

## Why this rail

The Season II close-out call (2026-12-01) names ByteDance (#34–38) among the
coverage it wants to see. The Tencent integration proved the pattern that makes
"real <vendor>" verifiable rather than nominal: route an OpenAI-compatible chat
call through OpenRouter with the provider pin `provider.order = ["<Vendor>"]`
and `allow_fallbacks: false`, so the model is served by the vendor itself and
not by an anonymous fallback pool. ByteDance's Seed family is available under
exactly the same contract, so the adapter (`src/lib/bytedance/client.ts`)
mirrors the Hunyuan adapter (`src/lib/hunyuan/client.ts`) — same reliability
rules, same typed errors, same schema-first discipline.

## Verified facts — the API decides, the page advertises

- **The provider PAGE lies about the catalogue.** openrouter.ai/bytedance-seed
  (read 2026-12-01) lists six chat models including `seed-1.6` and
  `seed-1.6-flash`; the live API 404s them ("no provider serves this model
  anymore"). The catalogue below comes from the live `/api/v1/models` endpoint,
  not the page:
  - `bytedance-seed/seed-2.0-mini` — $0.10 / $0.40 per M tokens — **adapter default**
  - `bytedance-seed/seed-2.0-lite` — $0.25 / $2.00 per M tokens
  - `bytedance-seed/seed-2-1-turbo` — $0.50 / $2.50 per M tokens
  - all three: context 262,144 tokens. (`seedream-*` image and
    `seed-tts`/`seed-audio` models are out of scope for a text rail.)
- **The pin name is the ATTRIBUTION name, not the page name.** An unpinned
  live call reports `provider: "Seed"`. Pinning the page's display name
  "Bytedance Seed" zeroed out the routing funnel
  ("Filter by Fallback removed seed/fp8" → HTTP 404). The adapter pins
  `provider.order = ["Seed"]` — and the pinned live call succeeded.
- **The live run** (`scripts/bytedance-live-probe.ts`, production adapter):
  `seed-2.0-mini` served by **"Seed"**, 1 attempt, ~4.1 s, 125 in / 426 out ≈
  **$0.0002 per verdict memo**; schema-enforced memo returned
  `BLOCK / confidence 0.9` with a sound sanctions rationale.

## Wire contract (enforced by tests/bytedance-client.test.ts)

1. **The pin rides every request**: `provider.order = ["Seed"]`,
   `allow_fallbacks: false` — JSON mode or not, default model or override.
2. **Auth is server-only**: `BYTEDANCE_API_KEY` (or `OPENROUTER_API_KEY`) is
   read at call time and never leaves the server; no browser bundle, log or
   error text ever carries it.
3. **Reliability**: one per-call timeout (default 60s), exactly one automatic
   retry for transient failures (network error, 429, 5xx), none for
   deterministic 4xx; 401/403 maps to `BytedanceAuthError`, 429 to
   `BytedanceRateLimitError`.
4. **JSON mode is never taken on trust**: a 400 naming `response_format`/`json`
   retries the identical request without it (prompt-enforced JSON). The
   application zod schema then validates the parsed answer at the call site;
   one corrective retry carries schema issues back verbatim before a typed
   `BytedanceSchemaError`.
5. **Honest absence**: without a key, `bytedanceConfig()` is null and every
   caller sees `BytedanceCredentialsError` naming the env keys — the same
   "not configured" honesty both existing rails guarantee. No simulated
   provider output exists anywhere.

## Environment

```
BYTEDANCE_API_KEY=            # or OPENROUTER_API_KEY (shared with the Hunyuan rail)
# BYTEDANCE_MODEL=bytedance-seed/seed-2.0-mini
# BYTEDANCE_TIMEOUT_MS=60000
# BYTEDANCE_RETRY_DELAY_MS=800
```

## Reproducing the live verification

```
bun scripts/bytedance-live-probe.ts
```

Prints model requested vs served, the serving-provider attribution, attempts,
latency, token usage and the schema-checked verdict memo.
`scripts/bytedance-discover-provider.ts` is the one-off that discovered the
attribution name; it stays as documentation of the method.
