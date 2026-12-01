# ByteDance Seed agent integration — spec and wire contract

Status: **adapter implemented and pinned by tests; awaiting one operator key to go live.**
This document plays the same role `tencent-hunyuan-agent-integration.md` played for
Hunyuan: the verified facts, the wire contract the code enforces, and the single
remaining step to live traffic.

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

## Verified facts (openrouter.ai/bytedance-seed, read 2026-12-01)

- Provider slug on OpenRouter: `bytedance-seed`; the page's own display name —
  used for the pin — is **"Bytedance Seed"**.
- Six chat/completion models (all under one OpenRouter API key):
  `seed-1.6`, `seed-1.6-flash`, `seed-2-1-turbo`, `seed-2.0-code`,
  `seed-2.0-lite`, `seed-2.0-mini`.
- The remaining listed models are out of scope for a text intelligence rail:
  `seedream-*` (image generation), `seed-tts-3-0` (speech), `seed-audio-1-0`
  (audio).
- Adapter default model: `bytedance-seed/seed-1.6-flash` (flash tier; override
  with `BYTEDANCE_MODEL`, full list in `BYTEDANCE_MODELS`).

## Wire contract (enforced by tests/bytedance-client.test.ts)

1. **The pin rides every request**: `provider.order = ["Bytedance Seed"]`,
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
# BYTEDANCE_MODEL=bytedance-seed/seed-1.6-flash
# BYTEDANCE_TIMEOUT_MS=60000
# BYTEDANCE_RETRY_DELAY_MS=800
```

## The one remaining step (operator)

Set `BYTEDANCE_API_KEY` (or reuse `OPENROUTER_API_KEY`) in the deployment and
make one live structured call. On that first live response, record the
serving-provider report exactly as the Hunyuan rail did ("OpenRouter reports
serving provider **'Tencent'**") — the assertion that turns the pin from a
request into a verified fact. Everything before that step is test-verified,
not live-verified, and this document does not claim otherwise.
