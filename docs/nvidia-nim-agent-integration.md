# NVIDIA NIM agent integration — spec and wire contract

Status: **adapter implemented and pinned by tests; awaiting one operator key to
go live.** Third inference rail, after Tencent Hunyuan (direct TokenHub /
OpenRouter-pinned) and ByteDance Seed (OpenRouter-pinned, live-verified
2026-12-01). This document plays the same role
`tencent-hunyuan-agent-integration.md` plays for Hunyuan: the verified facts,
the wire contract the code enforces, and the single remaining step to live
traffic.

## Why this rail

The Season II close-out call (2026-12-01) names NVIDIA (#22–28: enterprise,
infrastructure and industrial intelligence) among the coverage it wants. The
NVIDIA NIM endpoint is a DIRECT OpenAI-compatible vendor host —
`https://integrate.api.nvidia.com/v1`, keys from build.nvidia.com (`nvapi-…`).
There is no routing pool and therefore no provider pin: the vendor-is-the-host
property is structural here, the same property TokenHub gave the Tencent rail.
What the adapter still refuses to take on trust is everything else.

## Verified facts (build.nvidia.com + docs.openclaw.ai/providers/nvidia, read 2026-12-01)

- Endpoint: `POST https://integrate.api.nvidia.com/v1/chat/completions`,
  `Authorization: Bearer <nvapi key>`; inventory readable at `GET /v1/models`
  ONLY with a key.
- Documented served families: `nvidia/nemotron-3-ultra-550b-a55b`
  (1,048,576-token context — the platform default), 
  `nvidia/nemotron-3.5-lightning-30b-a3b` (30B total / 3B active — this
  adapter's default: fast enough for structured memos), hosted third-party
  models such as `nvidia/moonshotai/kimi-k2.6` and `meta/llama-3.1-70b-instruct`.
- **The ByteDance lesson applies verbatim**: the catalogue is whatever
  `/v1/models` reports on activation day, not what any page advertised. The
  first operator call reads the live inventory and this document gets the
  final list — `NVIDIA_MODELS` in `src/lib/nvidia/client.ts` carries the
  documented set until then.
- **The nemotron thinking quirk**: nemotron reasoning models burn tokens on
  invisible thinking text unless `chat_template_kwargs: {enable_thinking:
  false}` rides the request — the same failure class as Hunyuan hy4's
  reasoning burn. The adapter sends the guard ONLY for nemotron-family models
  and yields to a 400 that names `chat_template_kwargs` (retries without it).
- Free tier at time of writing; rate limits per build.nvidia.com. The default
  call timeout is 120 s (double the other rails) because 550B-class models
  are slow.

## Wire contract (enforced by tests/nvidia-client.test.ts)

1. **The thinking guard is family-scoped**: `chat_template_kwargs:
   {enable_thinking: false}` rides nemotron requests only; `NVIDIA_DISABLE_THINKING_GUARD=1`
   removes it; a 400 naming `chat_template_kwargs` disables it for the rest of
   the call.
2. **JSON mode is never taken on trust**: a 400 naming `response_format`/`json`
   retries the identical request without it (prompt-enforced JSON). The
   application zod schema validates the parsed answer at the call site; one
   corrective retry carries schema issues back verbatim before a typed
   `NvidiaSchemaError`.
3. **Reliability**: one per-call timeout (default 120 s), exactly one automatic
   retry for transient failures (network error, 429, 5xx), none for
   deterministic 4xx; 401/403 → `NvidiaAuthError`, 429 → `NvidiaRateLimitError`.
4. **Auth is server-only**: `NVIDIA_API_KEY` is read at call time and never
   leaves the server; no browser bundle, log or error text ever carries it.
5. **Honest absence**: without a key, `nvidiaConfig()` is null and every caller
   sees `NvidiaCredentialsError` naming the env key. No simulated provider
   output exists anywhere.

## Environment

```
NVIDIA_API_KEY=                # nvapi-… from build.nvidia.com
# NVDA_MODEL=nvidia/nemotron-3.5-lightning-30b-a3b   (NVIDIA_MODEL accepted)
# NVIDIA_TIMEOUT_MS=120000
# NVIDIA_RETRY_DELAY_MS=800
```

## The one remaining step (operator)

Set `NVIDIA_API_KEY` in the deployment, read `GET /v1/models` once (the
catalogue check the ByteDance run made mandatory), make one live structured
call, and record the served model + inventory here — exactly the sequence that
took the ByteDance rail from wired to live-verified in one afternoon.
