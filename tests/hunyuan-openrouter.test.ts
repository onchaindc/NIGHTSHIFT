import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  hunyuanChat,
  hunyuanConfig,
  HunyuanCredentialsError,
  missingHunyuanCredentials,
  setHunyuanTransportForTests,
} from "@/lib/hunyuan/client";

/**
 * The OpenRouter surface (HUNYUAN_PROVIDER=openrouter): the integration spec
 * (Mr Network, 2026-11-30) requires that "tencent/hy4" is served by Tencent
 * itself — pinned via provider.order = ["Tencent"], allow_fallbacks: false —
 * and that reasoning is disabled, because hy4 otherwise spends its whole
 * token budget thinking and returns empty content. These tests pin the wire
 * behavior against an injected transport: the pin and the reasoning switch
 * MUST ride every OpenRouter request, and MUST NOT ride TokenHub requests.
 */

const ENV_KEYS = [
  "HUNYUAN_API_KEY",
  "HUNYUAN_PROVIDER",
  "HUNYUAN_MODEL",
  "HUNYUAN_BASE_URL",
  "HUNYUAN_TIMEOUT_MS",
  "HUNYUAN_RETRY_DELAY_MS",
  "OPENROUTER_API_KEY",
];
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.HUNYUAN_RETRY_DELAY_MS = "1";
  setHunyuanTransportForTests(null);
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  setHunyuanTransportForTests(null);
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

async function captureOnce(): Promise<CapturedRequest> {
  const captured: CapturedRequest[] = [];
  setHunyuanTransportForTests(async (url, init) => {
    captured.push({
      url,
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: JSON.parse(String(init.body)),
    });
    return okRes('{"ok":true}', "tencent/hy4");
  });
  await hunyuanChat({ system: "s", user: "u" });
  expect(captured).toHaveLength(1);
  return captured[0];
}

describe("hunyuan openrouter surface", () => {
  it("selects the OpenRouter surface: key, default model and base URL", () => {
    process.env.HUNYUAN_PROVIDER = "openrouter";
    process.env.OPENROUTER_API_KEY = "or-key";
    const cfg = hunyuanConfig();
    expect(cfg?.provider).toBe("openrouter");
    expect(cfg?.apiKey).toBe("or-key");
    expect(cfg?.model).toBe("tencent/hy4");
    expect(cfg?.baseUrl).toBe("https://openrouter.ai/api/v1");
    expect(missingHunyuanCredentials()).toEqual([]);
  });

  it("rides the Tencent provider pin and reasoning-disabled on every OpenRouter request", async () => {
    process.env.HUNYUAN_PROVIDER = "openrouter";
    process.env.OPENROUTER_API_KEY = "or-key";
    const req = await captureOnce();
    expect(req.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(req.headers.authorization).toBe("Bearer or-key");
    expect(req.body.model).toBe("tencent/hy4");
    expect(req.body.provider).toEqual({ order: ["Tencent"], allow_fallbacks: false });
    expect(req.body.reasoning).toEqual({ enabled: false });
  });

  it("keeps the TokenHub surface untouched: no provider pin, no reasoning field", async () => {
    process.env.HUNYUAN_API_KEY = "th-key";
    const req = await captureOnce();
    expect(req.url).toBe("https://tokenhub-intl.tencentmaas.com/v1/chat/completions");
    expect(req.body.model).toBe("hy4-flash");
    expect(req.body).not.toHaveProperty("provider");
    expect(req.body).not.toHaveProperty("reasoning");
  });

  it("accepts HUNYUAN_API_KEY as a fallback key on the OpenRouter surface", () => {
    process.env.HUNYUAN_PROVIDER = "openrouter";
    process.env.HUNYUAN_API_KEY = "shared-key";
    const cfg = hunyuanConfig();
    expect(cfg?.provider).toBe("openrouter");
    expect(cfg?.apiKey).toBe("shared-key");
  });

  it("a stray OPENROUTER_API_KEY alone does NOT reroute the default TokenHub surface", () => {
    process.env.OPENROUTER_API_KEY = "or-key";
    const cfg = hunyuanConfig();
    expect(cfg).toBeNull(); // no TokenHub key present → still honestly unconfigured
    expect(missingHunyuanCredentials()).toEqual(["HUNYUAN_API_KEY"]);
  });

  it("reports OPENROUTER_API_KEY as the missing credential in openrouter mode", async () => {
    process.env.HUNYUAN_PROVIDER = "openrouter";
    expect(missingHunyuanCredentials()).toEqual(["OPENROUTER_API_KEY"]);
    await expect(hunyuanChat({ system: "s", user: "u" })).rejects.toThrow(HunyuanCredentialsError);
  });
});
