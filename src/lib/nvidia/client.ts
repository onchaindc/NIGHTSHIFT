/**
 * NVIDIA NIM provider adapter (direct vendor host — no routing pool, no pin).
 *
 * A real server-side HTTP client for POST /chat/completions on NVIDIA's
 * OpenAI-compatible endpoint (https://integrate.api.nvidia.com/v1, API keys
 * from build.nvidia.com carry the "nvapi-" prefix). Server-only: the key is
 * read from the environment at call time and never leaves the server — no
 * route, log, error message or browser bundle ever receives it.
 *
 * Unlike the Hunyuan/ByteDance rails there is no provider pin to set: NVIDIA
 * IS the serving host. What must still never be taken on trust:
 * - The model catalogue. Facts recorded 2026-12-01 (build.nvidia.com +
 *   docs.openclaw.ai/providers/nvidia): the served families include
 *   `nvidia/nemotron-3-ultra-550b-a55b` (1,048,576 ctx, the platform default),
 *   `nvidia/nemotron-3.5-lightning-30b-a3b` (30B total / 3B active — the
 *   adapter's default: fast enough for structured memos), and hosted
 *   third-party models such as `nvidia/moonshotai/kimi-k2.6` and
 *   `meta/llama-3.1-70b-instruct`. The live inventory is readable at
 *   GET /v1/models ONLY with a key, and the ByteDance lesson applies verbatim:
 *   the catalogue is whatever /v1/models reports on activation day, not what
 *   any page advertised. NVDA_MODEL / NVIDIA_MODEL overrides the default.
 * - The nemotron thinking quirk. Nemotron reasoning models spend tokens on
 *   invisible thinking text unless `chat_template_kwargs: {enable_thinking:
 *   false}` rides the request (the same class of failure as Hunyuan hy4's
 *   reasoning burn). This adapter sends the guard ONLY for nemotron-family
 *   models (the quirk is documented there; unknown params on other families
 *   are a 400 risk), and a 400 naming chat_template_kwargs retries the
 *   identical request WITHOUT the guard. NVIDIA_DISABLE_THINKING_GUARD=1
 *   turns the guard off entirely.
 *
 * JSON mode: requested via response_format; a 400 that names
 * response_format/json retries the identical request WITHOUT it, falling back
 * to prompt-enforced JSON. The APPLICATION schema is enforced locally (zod at
 * the call site) either way — provider compliance is never assumed.
 *
 * Reliability: per-call timeout (default 120s — large nemotron models are
 * slow), one automatic retry for transient failures (network error, 429, 5xx),
 * no retry for deterministic 4xx. Structured requests get one corrective retry
 * when the first answer fails schema validation. Every failure is a typed
 * error the callers map honestly; a missing key is a credentials error, never
 * a fake answer.
 */

/** The documented NVIDIA-hosted chat models (see module doc; confirm against live /v1/models). */
export const NVIDIA_MODELS = [
  "nvidia/nemotron-3.5-lightning-30b-a3b",
  "nvidia/nemotron-3-ultra-550b-a55b",
  "nvidia/moonshotai/kimi-k2.6",
  "meta/llama-3.1-70b-instruct",
] as const;

export interface NvidiaConfig {
  apiKey: string;
  model: string;
  baseUrl: string;
  timeoutMs: number;
  retryDelayMs: number;
}

/** Config is read per call so tests and runtime can change it dynamically. */
export function nvidiaConfig(): NvidiaConfig | null {
  const apiKey = process.env.NVIDIA_API_KEY?.trim();
  if (!apiKey) return null;
  const model =
    process.env.NVDA_MODEL?.trim() || process.env.NVIDIA_MODEL?.trim() || "nvidia/nemotron-3.5-lightning-30b-a3b";
  const baseUrl = (process.env.NVIDIA_BASE_URL?.trim() || "https://integrate.api.nvidia.com/v1").replace(/\/+$/, "");
  const timeout = Number(process.env.NVIDIA_TIMEOUT_MS);
  const retryDelay = Number(process.env.NVIDIA_RETRY_DELAY_MS);
  return {
    apiKey,
    model,
    baseUrl,
    timeoutMs: Number.isFinite(timeout) && timeout >= 1_000 ? timeout : 120_000,
    retryDelayMs: Number.isFinite(retryDelay) && retryDelay >= 0 ? retryDelay : 800,
  };
}

/** The env keys a live call needs; empty when the provider is usable. */
export function missingNvidiaCredentials(): string[] {
  return process.env.NVIDIA_API_KEY?.trim() ? [] : ["NVIDIA_API_KEY"];
}

export class NvidiaError extends Error {
  /** Upstream HTTP status when the failure came from a response. */
  status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "NvidiaError";
    this.status = status;
  }
}
export class NvidiaCredentialsError extends NvidiaError {
  constructor(missing: string[]) {
    super(`NVIDIA NIM is not configured: set ${missing.join(", ")} to enable live inference.`);
    this.name = "NvidiaCredentialsError";
  }
}
export class NvidiaAuthError extends NvidiaError {
  constructor(detail: string, status: number) {
    super(`NVIDIA rejected the API key (HTTP ${status}): ${detail}`);
    this.name = "NvidiaAuthError";
  }
}
export class NvidiaRateLimitError extends NvidiaError {
  constructor(detail: string) {
    super(`NVIDIA rate limit (HTTP 429): ${detail}`);
    this.name = "NvidiaRateLimitError";
  }
}
export class NvidiaTimeoutError extends NvidiaError {
  constructor(timeoutMs: number) {
    super(`NVIDIA request timed out after ${timeoutMs}ms.`);
    this.name = "NvidiaTimeoutError";
  }
}
export class NvidiaResponseError extends NvidiaError {
  constructor(detail: string, status: number | null = null) {
    super(`NVIDIA response unusable: ${detail}`, status);
    this.name = "NvidiaResponseError";
  }
}
export class NvidiaSchemaError extends NvidiaError {
  issues: Array<{ path: string; message: string }>;
  constructor(issues: Array<{ path: string; message: string }>) {
    super(`NVIDIA answer failed the application schema after the corrective retry (${issues.length} issue(s)).`);
    this.name = "NvidiaSchemaError";
    this.issues = issues;
  }
}

/** Injectable HTTP transport: tests substitute this, production uses fetch. */
export type NvidiaTransport = (url: string, init: RequestInit) => Promise<Response>;

let transportForTests: NvidiaTransport | null = null;

/** Test hook; production always uses the default fetch transport below. */
export function setNvidiaTransportForTests(fn: NvidiaTransport | null): void {
  transportForTests = fn;
}

function defaultTransport(): NvidiaTransport {
  const cfg = nvidiaConfig();
  return (url, init) => fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(cfg?.timeoutMs ?? 120_000) });
}

function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function mapHttpError(status: number, bodyText: string): NvidiaError {
  const snippet = bodyText.slice(0, 300) || "(empty body)";
  if (status === 401 || status === 403) return new NvidiaAuthError(snippet, status);
  if (status === 429) return new NvidiaRateLimitError(snippet);
  return new NvidiaResponseError(`HTTP ${status}: ${snippet}`, status);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface NvidiaUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export interface NvidiaChatInput {
  system: string;
  user: string;
  temperature?: number;
  maxTokens?: number;
  /** Ask for a JSON object via response_format; degrades per module doc. */
  jsonMode?: boolean;
}

export interface NvidiaChatResult {
  content: string;
  model: string;
  finishReason: string | null;
  usage: NvidiaUsage;
  /** Actual HTTP attempts made (1 = no retry). */
  attempts: number;
  durationMs: number;
}

interface OpenAiChatResponse {
  choices?: Array<{ message?: { content?: string | null }; finish_reason?: string | null }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  model?: string;
}

/** One chat completion with timeout + one transient retry. */
export async function nvidiaChat(input: NvidiaChatInput): Promise<NvidiaChatResult> {
  const cfg = nvidiaConfig();
  if (!cfg) throw new NvidiaCredentialsError(missingNvidiaCredentials());

  const startedAt = Date.now();
  const transport = transportForTests ?? defaultTransport();
  // The nemotron thinking guard rides only nemotron-family requests (see
  // module doc); NVIDIA_DISABLE_THINKING_GUARD=1 turns it off entirely.
  const guardEnabled =
    !process.env.NVIDIA_DISABLE_THINKING_GUARD && /nemotron/i.test(cfg.model);
  const body = (jsonMode: boolean, guard: boolean) =>
    JSON.stringify({
      model: cfg.model,
      messages: [
        { role: "system", content: input.system },
        { role: "user", content: input.user },
      ],
      temperature: input.temperature ?? 0.2,
      max_tokens: input.maxTokens ?? 4096,
      ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
      ...(guard ? { chat_template_kwargs: { enable_thinking: false } } : {}),
    });

  let attempts = 0;
  let lastError: NvidiaError | null = null;
  let allowJsonMode = input.jsonMode ?? false;
  let allowGuard = guardEnabled;

  // At most two network attempts plus at most one parameter-fallback retry:
  // a 400 naming response_format OR chat_template_kwargs retries once without
  // that parameter (see module doc), everything else follows the retry rules.
  for (let round = 0; round < 2; round++) {
    let jsonRound = allowJsonMode;
    let guardRound = allowGuard;
    for (let inner = 0; inner < 2; inner++) {
      attempts++;
      let res: Response;
      try {
        res = await transport(`${cfg.baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.apiKey}`,
          },
          body: body(jsonRound, guardRound),
        });
      } catch (err) {
        if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
          throw new NvidiaTimeoutError(cfg.timeoutMs);
        }
        lastError = new NvidiaResponseError(`network failure: ${err instanceof Error ? err.message : String(err)}`);
        break;
      }
      if (res.ok) {
        let parsed: OpenAiChatResponse;
        try {
          parsed = (await res.json()) as OpenAiChatResponse;
        } catch {
          throw new NvidiaResponseError("response body is not JSON", res.status);
        }
        const content = parsed.choices?.[0]?.message?.content;
        if (typeof content !== "string" || content.length === 0) {
          throw new NvidiaResponseError("response carried no message content", res.status);
        }
        const usage = parsed.usage ?? {};
        return {
          content,
          model: parsed.model ?? cfg.model,
          finishReason: parsed.choices?.[0]?.finish_reason ?? null,
          usage: {
            promptTokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : null,
            completionTokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : null,
            totalTokens: typeof usage.total_tokens === "number" ? usage.total_tokens : null,
          },
          attempts,
          durationMs: Date.now() - startedAt,
        };
      }
      const errText = await res.text().catch(() => "");
      const err = mapHttpError(res.status, errText);
      // Undocumented parameter: a 400 naming the one optional field we sent
      // falls back to a plain request without it.
      if (res.status === 400 && guardRound && /chat_template_kwargs/i.test(errText)) {
        guardRound = false;
        allowGuard = false; // do not re-send it on a later round either
        continue; // same round, without the guard (does not count as transient retry)
      }
      if (res.status === 400 && jsonRound && /response_format|json/i.test(errText)) {
        jsonRound = false;
        continue; // same round, without response_format (does not count as transient retry)
      }
      lastError = err;
      if (!isTransientStatus(res.status)) throw err; // deterministic 4xx: no retry
      break; // transient: leave to the outer round
    }
    if (lastError && round === 0) {
      await sleep(cfg.retryDelayMs);
      lastError = null;
      continue;
    }
  }
  throw lastError ?? new NvidiaResponseError("request failed without a recorded error");
}

/**
 * Extract a JSON object from model content: direct parse, fenced ```json
 * block, or the widest {...} span. Never "repairs" values — it only locates
 * the object; schema validation happens on the parsed result.
 */
export function extractJsonObject(content: string): unknown {
  const trimmed = content.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through to the locating strategies
  }
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) {
    try {
      return JSON.parse(fence[1].trim());
    } catch {
      // fall through
    }
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return JSON.parse(trimmed.slice(start, end + 1)); // throws with the real parse error
  }
  throw new NvidiaResponseError(`content carries no JSON object: ${trimmed.slice(0, 120)}`);
}

export interface NvidiaStructuredResult<T> {
  data: T;
  chat: NvidiaChatResult;
  /** True when the first answer failed validation and a corrective retry ran. */
  correctiveRetry: boolean;
}

/**
 * Structured output: JSON-mode chat → parse → validate against the
 * application zod schema → ONE corrective retry (the issues are fed back
 * verbatim) → NvidiaSchemaError. The schema is the app's, never the
 * provider's: a structurally invalid answer is an error, not a result.
 */
export async function nvidiaStructured<T>(
  input: NvidiaChatInput,
  schema: { safeParse(value: unknown): { success: boolean; data?: T; error?: { issues: Array<{ path: Array<string | number | symbol>; message: string }> } } },
): Promise<NvidiaStructuredResult<T>> {
  const first = await nvidiaChat({ ...input, jsonMode: true });
  const firstParse = (() => {
    try {
      return { ok: true as const, value: extractJsonObject(first.content) };
    } catch (err) {
      return { ok: false as const, detail: err instanceof Error ? err.message : String(err) };
    }
  })();

  let candidate: unknown;
  if (firstParse.ok) {
    candidate = firstParse.value;
  } else {
    // Not parseable JSON at all: one corrective retry.
    const retry = await nvidiaChat({
      system: input.system,
      user: `${input.user}\n\nCORRECTIVE REPEAT — your previous reply was not parseable JSON (${firstParse.detail}). Reply with ONLY the JSON object.`,
      jsonMode: true,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
    });
    try {
      candidate = extractJsonObject(retry.content);
    } catch {
      throw new NvidiaResponseError(`neither reply was parseable JSON (${firstParse.detail})`);
    }
    const retried = schema.safeParse(candidate);
    if (retried.success) return { data: retried.data as T, chat: retry, correctiveRetry: true };
    throw new NvidiaSchemaError(retried.error!.issues.map(formatIssue));
  }

  const checked = schema.safeParse(candidate);
  if (checked.success) return { data: checked.data as T, chat: first, correctiveRetry: false };

  // Structurally wrong JSON: one corrective retry carrying the issues back.
  const issues = formatIssues(checked.error!.issues);
  const retry = await nvidiaChat({
    system: input.system,
    user: `${input.user}\n\nCORRECTIVE REPEAT — your previous JSON violated the required structure:\n${issues}\nReturn ONLY the corrected JSON object.`,
    jsonMode: true,
    temperature: input.temperature,
    maxTokens: input.maxTokens,
  });
  let retriedCandidate: unknown;
  try {
    retriedCandidate = extractJsonObject(retry.content);
  } catch (err) {
    throw new NvidiaSchemaError(checked.error!.issues.map(formatIssue));
  }
  const retried = schema.safeParse(retriedCandidate);
  if (retried.success) return { data: retried.data as T, chat: retry, correctiveRetry: true };
  throw new NvidiaSchemaError(checked.error!.issues.map(formatIssue));
}

function formatIssue(issue: { path: Array<string | number | symbol>; message: string }): { path: string; message: string } {
  return { path: issue.path.map(String).join("."), message: issue.message };
}

function formatIssues(issues: Array<{ path: Array<string | number | symbol>; message: string }>): string {
  return issues.map((i) => `- ${i.path.map(String).join(".") || "(root)"}: ${i.message}`).join("\n");
}
