import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  bytedanceChat,
  bytedanceConfig,
  BytedanceCredentialsError,
  BYTEDANCE_PROVIDER_PIN,
  missingBytedanceCredentials,
  setBytedanceTransportForTests,
} from "@/lib/bytedance/client";

/**
 * The ByteDance Seed rail (see src/lib/bytedance/client.ts): every request
 * MUST pin provider.order = [BYTEDANCE_PROVIDER_PIN] with allow_fallbacks
 * false, so the model is served by ByteDance itself and not by an OpenRouter
 * fallback pool — the same contract that makes the Hunyuan rail "real
 * Hunyuan". These tests pin the wire behavior against an injected transport.
 */

const ENV_KEYS = [
  "BYTEDANCE_API_KEY",
  "BYTEDANCE_MODEL",
  "BYTEDANCE_BASE_URL",
  "BYTEDANCE_TIMEOUT_MS",
  "BYTEDANCE_RETRY_DELAY_MS",
  "OPENROUTER_API_KEY",
];
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.BYTEDANCE_RETRY_DELAY_MS = "1";
  process.env.BYTEDANCE_API_KEY = "test-key";
  setBytedanceTransportForTests(null);
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  setBytedanceTransportForTests(null);
});

function okRes(content: string, model: string) {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      model,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

interface CapturedRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function capture(responses: Array<Response | ((req: CapturedRequest) => Response)>) {
  const seen: CapturedRequest[] = [];
  let call = 0;
  setBytedanceTransportForTests(async (_url, init) => {
    const req: CapturedRequest = {
      url: _url,
      headers: Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)])),
      body: JSON.parse(String(init.body)),
    };
    seen.push(req);
    const r = responses[Math.min(call, responses.length - 1)];
    call++;
    return typeof r === "function" ? r(req) : r;
  });
  return seen;
}

describe("bytedance client — credentials", () => {
  it("is unusable without a key: config null, credentials error names the env keys", async () => {
    delete process.env.BYTEDANCE_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    expect(bytedanceConfig()).toBeNull();
    expect(missingBytedanceCredentials()).toContain("BYTEDANCE_API_KEY (or OPENROUTER_API_KEY)");
    await expect(bytedanceChat({ system: "s", user: "u" })).rejects.toBeInstanceOf(BytedanceCredentialsError);
  });

  it("accepts a dedicated BYTEDANCE_API_KEY and defaults to the cheapest live-served seed model", () => {
    const cfg = bytedanceConfig();
    expect(cfg?.model).toBe("bytedance-seed/seed-2.0-mini");
    expect(cfg?.baseUrl).toBe("https://openrouter.ai/api/v1");
  });
});

describe("bytedance client — the provider pin", () => {
  it("pins Bytedance Seed with allow_fallbacks=false on every request, json and plain", async () => {
    const seen = capture([okRes("plain ok", "bytedance-seed/seed-2.0-mini"), okRes('{"a":1}', "bytedance-seed/seed-2.0-mini")]);
    await bytedanceChat({ system: "s", user: "u" });
    await bytedanceChat({ system: "s", user: "u", jsonMode: true });
    expect(seen.length).toBe(2);
    for (const req of seen) {
      const provider = req.body.provider as { order: string[]; allow_fallbacks: boolean };
      expect(provider.order).toEqual([BYTEDANCE_PROVIDER_PIN]);
      expect(provider.allow_fallbacks).toBe(false);
      expect(req.body.model).toBe("bytedance-seed/seed-2.0-mini");
      expect(req.headers.authorization).toBe("Bearer test-key");
    }
    // json flag only controls response_format — the pin never changes
    expect((seen[0].body as { response_format?: unknown }).response_format).toBeUndefined();
    expect((seen[1].body as { response_format?: unknown }).response_format).toEqual({ type: "json_object" });
  });

  it("honors BYTEDANCE_MODEL for the request body", async () => {
    process.env.BYTEDANCE_MODEL = "bytedance-seed/seed-2-1-turbo";
    const seen = capture([okRes("ok", "bytedance-seed/seed-2-1-turbo")]);
    await bytedanceChat({ system: "s", user: "u" });
    expect(seen[0].body.model).toBe("bytedance-seed/seed-2-1-turbo");
  });
});

describe("bytedance client — reliability", () => {
  it("retries a transient 429 once and then succeeds", async () => {
    const seen = capture([
      new Response("rate limited", { status: 429 }),
      okRes("recovered", "bytedance-seed/seed-2.0-mini"),
    ]);
    const res = await bytedanceChat({ system: "s", user: "u" });
    expect(res.content).toBe("recovered");
    expect(res.attempts).toBe(2);
    expect(seen.length).toBe(2);
  });

  it("never retries a deterministic 4xx", async () => {
    const seen = capture([new Response("bad request shape", { status: 422 })]);
    await expect(bytedanceChat({ system: "s", user: "u" })).rejects.toThrow(/HTTP 422/);
    expect(seen.length).toBe(1);
  });

  it("maps auth failures to a typed error without retry", async () => {
    const seen = capture([new Response("invalid key", { status: 401 })]);
    await expect(bytedanceChat({ system: "s", user: "u" })).rejects.toThrow(/rejected the API key/);
    expect(seen.length).toBe(1);
  });

  it("falls back to prompt-enforced JSON when response_format is rejected with a 400", async () => {
    const seen = capture([
      (req) =>
        req.body.response_format
          ? new Response("response_format is not supported by this model", { status: 400 })
          : okRes('{"verdict":"ok"}', "bytedance-seed/seed-2.0-mini"),
    ]);
    const res = await bytedanceChat({ system: "s", user: "u", jsonMode: true });
    expect(res.content).toBe('{"verdict":"ok"}');
    expect(seen.length).toBe(2);
    expect(seen[0].body.response_format).toBeDefined();
    expect(seen[1].body.response_format).toBeUndefined();
  });
});
