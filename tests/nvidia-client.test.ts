import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  extractJsonObject,
  nvidiaChat,
  nvidiaConfig,
  NvidiaCredentialsError,
  NVIDIA_MODELS,
  missingNvidiaCredentials,
  setNvidiaTransportForTests,
} from "@/lib/nvidia/client";

/**
 * The NVIDIA NIM rail (see src/lib/nvidia/client.ts): a DIRECT vendor host —
 * no OpenRouter, no provider pin. What the tests pin instead: the nemotron
 * thinking guard rides ONLY nemotron requests and yields to a 400 that names
 * chat_template_kwargs; JSON mode degrades to prompt-enforced on a 400; the
 * retry rules; the credentials honesty.
 */

const ENV_KEYS = [
  "NVIDIA_API_KEY",
  "NVDA_MODEL",
  "NVIDIA_MODEL",
  "NVIDIA_BASE_URL",
  "NVIDIA_TIMEOUT_MS",
  "NVIDIA_RETRY_DELAY_MS",
  "NVIDIA_DISABLE_THINKING_GUARD",
];
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.NVIDIA_RETRY_DELAY_MS = "1";
  process.env.NVIDIA_API_KEY = "nvapi-test-key";
  setNvidiaTransportForTests(null);
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  setNvidiaTransportForTests(null);
});

function okRes(content: string, model: string) {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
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
  setNvidiaTransportForTests(async (url, init) => {
    const req: CapturedRequest = {
      url,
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

describe("nvidia client — credentials and config", () => {
  it("is unusable without a key: config null, credentials error names the env key", async () => {
    delete process.env.NVIDIA_API_KEY;
    expect(nvidiaConfig()).toBeNull();
    expect(missingNvidiaCredentials()).toEqual(["NVIDIA_API_KEY"]);
    await expect(nvidiaChat({ system: "s", user: "u" })).rejects.toBeInstanceOf(NvidiaCredentialsError);
  });

  it("defaults to the fast nemotron lightning model on the direct vendor endpoint", () => {
    const cfg = nvidiaConfig();
    expect(cfg?.model).toBe("nvidia/nemotron-3.5-lightning-30b-a3b");
    expect(cfg?.baseUrl).toBe("https://integrate.api.nvidia.com/v1");
    expect(cfg?.timeoutMs).toBe(120_000); // large models are slow — double the other rails
    expect(NVIDIA_MODELS.length).toBeGreaterThanOrEqual(3);
  });
});

describe("nvidia client — the nemotron thinking guard", () => {
  it("rides nemotron requests only, never other families (guard keys on the requested model)", async () => {
    const seen = capture([okRes("a", "nvidia/nemotron-3.5-lightning-30b-a3b"), okRes("b", "meta/llama-3.1-70b-instruct")]);
    await nvidiaChat({ system: "s", user: "u" });
    expect((seen[0].body as { chat_template_kwargs?: unknown }).chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(seen[0].body.model).toBe("nvidia/nemotron-3.5-lightning-30b-a3b");
    // Switch the REQUESTED model to another family: no guard, no nemotron default.
    process.env.NVDA_MODEL = "meta/llama-3.1-70b-instruct";
    await nvidiaChat({ system: "s", user: "u" });
    expect((seen[1].body as { chat_template_kwargs?: unknown }).chat_template_kwargs).toBeUndefined();
    expect(seen[1].body.model).toBe("meta/llama-3.1-70b-instruct");
  });

  it("yields to a 400 naming chat_template_kwargs and does not resend the guard", async () => {
    const seen = capture([
      (req) =>
        req.body.chat_template_kwargs
          ? new Response("chat_template_kwargs is not supported for this model", { status: 400 })
          : okRes("ok", "nvidia/nemotron-3.5-lightning-30b-a3b"),
    ]);
    const res = await nvidiaChat({ system: "s", user: "u" });
    expect(res.content).toBe("ok");
    expect(seen.length).toBe(2);
    expect(seen[0].body.chat_template_kwargs).toBeDefined();
    expect(seen[1].body.chat_template_kwargs).toBeUndefined();
  });

  it("NVIDIA_DISABLE_THINKING_GUARD=1 removes the guard entirely", async () => {
    process.env.NVIDIA_DISABLE_THINKING_GUARD = "1";
    const seen = capture([okRes("ok", "nvidia/nemotron-3.5-lightning-30b-a3b")]);
    await nvidiaChat({ system: "s", user: "u" });
    expect((seen[0].body as { chat_template_kwargs?: unknown }).chat_template_kwargs).toBeUndefined();
  });
});

describe("nvidia client — reliability", () => {
  it("retries a transient 5xx once and then succeeds", async () => {
    const seen = capture([new Response("upstream", { status: 502 }), okRes("recovered", "nvidia/nemotron-3.5-lightning-30b-a3b")]);
    const res = await nvidiaChat({ system: "s", user: "u" });
    expect(res.content).toBe("recovered");
    expect(res.attempts).toBe(2);
    expect(seen.length).toBe(2);
  });

  it("never retries a deterministic 4xx and maps auth failures", async () => {
    const seen = capture([new Response("bad nvapi key", { status: 401 })]);
    await expect(nvidiaChat({ system: "s", user: "u" })).rejects.toThrow(/rejected the API key/);
    expect(seen.length).toBe(1);
  });

  it("falls back to prompt-enforced JSON when response_format is rejected with a 400", async () => {
    const seen = capture([
      (req) =>
        req.body.response_format
          ? new Response("response_format is not supported by this model", { status: 400 })
          : okRes('{"verdict":"ok"}', "nvidia/nemotron-3.5-lightning-30b-a3b"),
    ]);
    const res = await nvidiaChat({ system: "s", user: "u", jsonMode: true });
    expect(res.content).toBe('{"verdict":"ok"}');
    expect(seen.length).toBe(2);
    expect(seen[0].body.response_format).toBeDefined();
    expect(seen[1].body.response_format).toBeUndefined();
  });

  it("extractJsonObject locates fenced and embedded objects without repairing them", () => {
    expect(extractJsonObject('{"a":1}')).toEqual({ a: 1 });
    expect(extractJsonObject('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractJsonObject('prefix {"a":{"b":3}} suffix')).toEqual({ a: { b: 3 } });
    expect(() => extractJsonObject("no object here")).toThrow(/no JSON object/);
  });
});
