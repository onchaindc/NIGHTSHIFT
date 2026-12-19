/**
 * ByteDance Seed provider adapter (ByteDance-pinned via OpenRouter).
 *
 * A real server-side HTTP client for POST /chat/completions on OpenRouter's
 * OpenAI-compatible endpoint. Server-only: the API key is read from the
 * environment at call time and never leaves the server — no route, log,
 * error message or browser bundle ever receives it.
 *
 * Single surface: OpenRouter (OPENROUTER_API_KEY, BYTEDANCE_API_KEY accepted),
 * model bytedance-seed/seed-2.0-mini by default. The model catalogue is read
 * from OpenRouter's live /api/v1/models endpoint (2026-12-01, after the
 * provider PAGE was found to list retired models): exactly three Seed chat
 * models are served — seed-2.0-mini ($0.10/$0.40 per M tokens), seed-2.0-lite
 * ($0.25/$2.00) and seed-2-1-turbo ($0.50/$2.50), all ctx 262144. The page's
 * seed-1.6 / seed-1.6-flash / seed-2.0-code listings return HTTP 404 "no
 * provider serves this model anymore" on the live API and are NOT in this
 * adapter. Lesson recorded: the page advertises, the API decides.
 *
 * The request pins `provider.order = ["Bytedance Seed"]` with
 * `allow_fallbacks: false` — the same contract that makes the Tencent Hunyuan
 * rail "real Hunyuan" (see src/lib/hunyuan/client.ts): the model must be
 * served by BYTEDANCE, not by an OpenRouter fallback pool. The pin's display
 * name follows the provider page's own name ("Bytedance Seed API and Models");
 * the first live call asserts the serving-provider report, as the Hunyuan
 * adapter did on its first live call.
 *
 * JSON mode: OpenRouter documents response_format support per model, so the
 * adapter still never takes it on trust — a 400 that names response_format/json
 * retries the identical request WITHOUT it, falling back to prompt-enforced
 * JSON. Either way the APPLICATION schema is enforced locally (zod at the call
 * site) — provider compliance is never assumed.
 *
 * Reliability: per-call timeout, one automatic retry for transient failures
 * (network error, 429, 5xx), no retry for deterministic 4xx. Structured
 * requests get one corrective retry when the first answer fails schema
 * validation. Every failure is a typed error the callers map honestly; a
 * missing key is a credentials error, never a fake answer.
 */

/** The LIVE-served OpenRouter ByteDance Seed chat models (see module doc). */
export const BYTEDANCE_MODELS = [
  "bytedance-seed/seed-2.0-mini",
  "bytedance-seed/seed-2.0-lite",
  "bytedance-seed/seed-2-1-turbo",
] as const;

/**
 * The provider pin: OpenRouter's serving-provider attribution name for the
 * ByteDance Seed endpoints, discovered LIVE (2026-12-01): an unpinned call to
 * bytedance-seed/seed-2.0-mini reports `provider: "Seed"`, and the page-name
 * pin "Bytedance Seed" zeroed out the routing funnel ("Filter by Fallback
 * removed seed/fp8"). The attribution name — not the page name — is what the
 * pin filter matches.
 */
export const BYTEDANCE_PROVIDER_PIN = "Seed";

export interface BytedanceConfig {
  apiKey: string;
  model: string;
  baseUrl: string;
  timeoutMs: number;
  retryDelayMs: number;
}

/** Config is read per call so tests and runtime can change it dynamically. */
export function bytedanceConfig(): BytedanceConfig | null {
  const rawKey = process.env.BYTEDANCE_API_KEY ?? process.env.OPENROUTER_API_KEY;
  const apiKey = rawKey?.trim();
  if (!apiKey) return null;
  // A key carrying non-ASCII or control characters is a paste/mask artifact
  // (live failure 2026-12-19: a stored key beginning with "◆", code 9670,
  // crashed every call with an undiagnosable "Cannot convert argument to a
  // ByteString" at header time). Fail as a credentials problem instead —
  // instantly, with the offending position named, so the provider chain
  // moves on and the operator sees the real fault.
  const badIndex = Array.from(apiKey).findIndex((ch) => {
    const cp = ch.codePointAt(0) ?? 0;
    return cp < 0x20 || cp > 0x7e;
  });
  if (badIndex >= 0) {
    throw new BytedanceCredentialsError([
      `BYTEDANCE_API_KEY (or OPENROUTER_API_KEY) carries a non-ASCII/control character at position ${badIndex} (code ${apiKey.codePointAt(badIndex)}) — the stored value is a masked placeholder or was corrupted on paste; replace it with the real key`,
    ]);
  }
  const model = process.env.BYTEDANCE_MODEL?.trim() || "bytedance-seed/seed-2.0-mini";
  const baseUrl = (process.env.BYTEDANCE_BASE_URL?.trim() || "https://openrouter.ai/api/v1").replace(/\/+$/, "");
  const timeout = Number(process.env.BYTEDANCE_TIMEOUT_MS);
  const retryDelay = Number(process.env.BYTEDANCE_RETRY_DELAY_MS);
  return {
    apiKey,
    model,
    baseUrl,
    timeoutMs: Number.isFinite(timeout) && timeout >= 1_000 ? timeout : 60_000,
    retryDelayMs: Number.isFinite(retryDelay) && retryDelay >= 0 ? retryDelay : 800,
  };
}

/** The env keys a live call needs; empty when the provider is usable. */
export function missingBytedanceCredentials(): string[] {
  const key = process.env.BYTEDANCE_API_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim();
  return key ? [] : ["BYTEDANCE_API_KEY (or OPENROUTER_API_KEY)"];
}

export class BytedanceError extends Error {
  /** Upstream HTTP status when the failure came from a response. */
  status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "BytedanceError";
    this.status = status;
  }
}
export class BytedanceCredentialsError extends BytedanceError {
  constructor(missing: string[]) {
    super(`ByteDance Seed is not configured: set ${missing.join(", ")} to enable live inference.`);
    this.name = "BytedanceCredentialsError";
  }
}
export class BytedanceAuthError extends BytedanceError {
  constructor(detail: string, status: number) {
    super(`ByteDance rejected the API key (HTTP ${status}): ${detail}`);
    this.name = "BytedanceAuthError";
  }
}
export class BytedanceRateLimitError extends BytedanceError {
  constructor(detail: string) {
    super(`ByteDance rate limit (HTTP 429): ${detail}`);
    this.name = "BytedanceRateLimitError";
  }
}
export class BytedanceTimeoutError extends BytedanceError {
  constructor(timeoutMs: number) {
    super(`ByteDance request timed out after ${timeoutMs}ms.`);
    this.name = "BytedanceTimeoutError";
  }
}
export class BytedanceResponseError extends BytedanceError {
  constructor(detail: string, status: number | null = null) {
    super(`ByteDance response unusable: ${detail}`, status);
    this.name = "BytedanceResponseError";
  }
}
export class BytedanceSchemaError extends BytedanceError {
  issues: Array<{ path: string; message: string }>;
  constructor(issues: Array<{ path: string; message: string }>) {
    super(`ByteDance answer failed the application schema after the corrective retry (${issues.length} issue(s)).`);
    this.name = "BytedanceSchemaError";
    this.issues = issues;
  }
}

/** Injectable HTTP transport: tests substitute this, production uses fetch. */
export type BytedanceTransport = (url: string, init: RequestInit) => Promise<Response>;

let transportForTests: BytedanceTransport | null = null;

/** Test hook; production always uses the default fetch transport below. */
export function setBytedanceTransportForTests(fn: BytedanceTransport | null): void {
  transportForTests = fn;
}

function defaultTransport(): BytedanceTransport {
  const cfg = bytedanceConfig();
  return (url, init) => fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(cfg?.timeoutMs ?? 60_000) });
}

function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function mapHttpError(status: number, bodyText: string): BytedanceError {
  const snippet = bodyText.slice(0, 300) || "(empty body)";
  if (status === 401 || status === 403) return new BytedanceAuthError(snippet, status);
  if (status === 429) return new BytedanceRateLimitError(snippet);
  return new BytedanceResponseError(`HTTP ${status}: ${snippet}`, status);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface BytedanceUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export interface BytedanceChatInput {
  system: string;
  user: string;
  temperature?: number;
  maxTokens?: number;
  /** Ask for a JSON object via response_format; degrades per module doc. */
  jsonMode?: boolean;
}

export interface BytedanceChatResult {
  content: string;
  model: string;
  /** OpenRouter's serving-provider attribution for this response (body `provider` field). */
  servingProvider: string | null;
  finishReason: string | null;
  usage: BytedanceUsage;
  /** Actual HTTP attempts made (1 = no retry). */
  attempts: number;
  durationMs: number;
}

interface OpenAiChatResponse {
  choices?: Array<{ message?: { content?: string | null }; finish_reason?: string | null }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  model?: string;
  /** OpenRouter attribution: which provider in the pool actually served this response. */
  provider?: string;
}

/** One chat completion with timeout + one transient retry. */
export async function bytedanceChat(input: BytedanceChatInput): Promise<BytedanceChatResult> {
  const cfg = bytedanceConfig();
  if (!cfg) throw new BytedanceCredentialsError(missingBytedanceCredentials());

  const startedAt = Date.now();
  const transport = transportForTests ?? defaultTransport();
  const body = (jsonMode: boolean) =>
    JSON.stringify({
      model: cfg.model,
      messages: [
        { role: "system", content: input.system },
        { role: "user", content: input.user },
      ],
      temperature: input.temperature ?? 0.2,
      max_tokens: input.maxTokens ?? 4096,
      ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
      provider: { order: [BYTEDANCE_PROVIDER_PIN], allow_fallbacks: false },
    });

  let attempts = 0;
  let lastError: BytedanceError | null = null;
  let allowJsonMode = input.jsonMode ?? false;

  // At most two network attempts plus at most one json-mode fallback: a 400
  // that names response_format retries once without it (see module doc),
  // everything else follows the retry rules.
  for (let round = 0; round < 2; round++) {
    let jsonRound = allowJsonMode;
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
          body: body(jsonRound),
        });
      } catch (err) {
        if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
          throw new BytedanceTimeoutError(cfg.timeoutMs);
        }
        lastError = new BytedanceResponseError(`network failure: ${err instanceof Error ? err.message : String(err)}`);
        break;
      }
      if (res.ok) {
        let parsed: OpenAiChatResponse;
        try {
          parsed = (await res.json()) as OpenAiChatResponse;
        } catch {
          throw new BytedanceResponseError("response body is not JSON", res.status);
        }
        const content = parsed.choices?.[0]?.message?.content;
        if (typeof content !== "string" || content.length === 0) {
          throw new BytedanceResponseError("response carried no message content", res.status);
        }
        const usage = parsed.usage ?? {};
        return {
          content,
          model: parsed.model ?? cfg.model,
          servingProvider: typeof parsed.provider === "string" ? parsed.provider : null,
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
      // Undocumented JSON mode: a 400 naming response_format falls back to a
      // plain request; the application schema still applies afterwards.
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
  throw lastError ?? new BytedanceResponseError("request failed without a recorded error");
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
  throw new BytedanceResponseError(`content carries no JSON object: ${trimmed.slice(0, 120)}`);
}

export interface BytedanceStructuredResult<T> {
  data: T;
  chat: BytedanceChatResult;
  /** True when the first answer failed validation and a corrective retry ran. */
  correctiveRetry: boolean;
}

/**
 * Structured output: JSON-mode chat → parse → validate against the
 * application zod schema → ONE corrective retry (the issues are fed back
 * verbatim) → BytedanceSchemaError. The schema is the app's, never the
 * provider's: a structurally invalid answer is an error, not a result.
 */
export async function bytedanceStructured<T>(
  input: BytedanceChatInput,
  schema: { safeParse(value: unknown): { success: boolean; data?: T; error?: { issues: Array<{ path: Array<string | number | symbol>; message: string }> } } },
): Promise<BytedanceStructuredResult<T>> {
  const first = await bytedanceChat({ ...input, jsonMode: true });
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
    const retry = await bytedanceChat({
      system: input.system,
      user: `${input.user}\n\nCORRECTIVE REPEAT — your previous reply was not parseable JSON (${firstParse.detail}). Reply with ONLY the JSON object.`,
      jsonMode: true,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
    });
    try {
      candidate = extractJsonObject(retry.content);
    } catch {
      throw new BytedanceResponseError(`neither reply was parseable JSON (${firstParse.detail})`);
    }
    const retried = schema.safeParse(candidate);
    if (retried.success) return { data: retried.data as T, chat: retry, correctiveRetry: true };
    throw new BytedanceSchemaError(retried.error!.issues.map(formatIssue));
  }

  const checked = schema.safeParse(candidate);
  if (checked.success) return { data: checked.data as T, chat: first, correctiveRetry: false };

  // Structurally wrong JSON: one corrective retry carrying the issues back.
  const issues = formatIssues(checked.error!.issues);
  const retry = await bytedanceChat({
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
    throw new BytedanceSchemaError(checked.error!.issues.map(formatIssue));
  }
  const retried = schema.safeParse(retriedCandidate);
  if (retried.success) return { data: retried.data as T, chat: retry, correctiveRetry: true };
  throw new BytedanceSchemaError(checked.error!.issues.map(formatIssue));
}

function formatIssue(issue: { path: Array<string | number | symbol>; message: string }): { path: string; message: string } {
  return { path: issue.path.map(String).join("."), message: issue.message };
}

function formatIssues(issues: Array<{ path: Array<string | number | symbol>; message: string }>): string {
  return issues.map((i) => `- ${i.path.map(String).join(".") || "(root)"}: ${i.message}`).join("\n");
}
