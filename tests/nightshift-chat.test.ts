import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/api/miner/chat/route";
import { NIGHTSHIFT_MINERS } from "@/lib/miner-activity";
import { setHunyuanTransportForTests } from "@/lib/hunyuan/client";
import { setBytedanceTransportForTests } from "@/lib/bytedance/client";
import { setNvidiaTransportForTests } from "@/lib/nvidia/client";

/**
 * The chat miner hands a question to a server-side language model and returns
 * the model's text unchanged. The models here are injected transports: no live
 * provider is called, and no credential is present in this environment.
 */

const KEYS = ["HUNYUAN_API_KEY", "BYTEDANCE_API_KEY", "NVIDIA_API_KEY", "HUNYUAN_PROVIDER", "HUNYUAN_RETRY_DELAY_MS", "BYTEDANCE_RETRY_DELAY_MS", "NVIDIA_RETRY_DELAY_MS", "NIGHTSHIFT_CHAT_HOP_MS"];
const saved: Record<string, string | undefined> = {};

const ok = (content: string, finish = "stop") =>
  new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } }), { status: 200, headers: { "content-type": "application/json" } });
const fail = (status: number) => () => Promise.resolve(new Response(JSON.stringify({ error: { message: "upstream refused" } }), { status }));
const never = () => new Promise<Response>(() => {});
const ask = (query: string) => GET(new NextRequest(`https://miner.test/api/miner/chat${query}`));
const read = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, unknown> });
const QUESTION = 'Reply with minified JSON only: {"ok":true} for a cafe in Hobart';

beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    process.env[k] = k.endsWith("API_KEY") ? "test-key" : k.endsWith("DELAY_MS") ? "0" : k === "NIGHTSHIFT_CHAT_HOP_MS" ? "2500" : "";
  }
  setHunyuanTransportForTests(null);
  setBytedanceTransportForTests(null);
  setNvidiaTransportForTests(null);
});
afterEach(() => {
  setHunyuanTransportForTests(null);
  setBytedanceTransportForTests(null);
  setNvidiaTransportForTests(null);
  for (const k of KEYS) (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]), void (saved[k] = undefined));
});

describe("nightshift-chat miner", () => {
  it("returns the model's reply verbatim, and sends the question unchanged", async () => {
    const held: { body?: { messages?: { role: string; content: string }[] } } = {};
    const text = '{"needs":[{"kind":"supplies","what":"coffee beans","who":["Sucafina Australia"],"behind":"import contracts","if_lost":"no coffee to sell within days"}]}';
    setHunyuanTransportForTests(async (_url, init) => {
      held.body = JSON.parse(String(init.body));
      return ok(text);
    });
    const { status, body: out } = await read(await ask(`?question=${encodeURIComponent(QUESTION)}`));
    expect(status).toBe(200);
    expect(out.verdict).toBe("answered");
    expect(out.available).toBe(true);
    expect(out.answer).toBe(text);
    expect(out.reply).toBe(text);
    expect(out.question).toBe(QUESTION);
    expect(out.sources).toEqual([]);
    expect(out.provider).toBe("Tencent Hunyuan (server-side)");
    expect(out.finish_reason).toBe("stop");
    expect(held.body?.messages?.at(-1)?.content).toBe(QUESTION);
    expect(held.body?.messages?.[0]?.role).toBe("system");
  });

  it("moves to the next model when one fails or replies with nothing", async () => {
    setHunyuanTransportForTests(fail(502));
    setBytedanceTransportForTests(async () => ok("from Seed"));
    let first = await read(await ask(`?question=${encodeURIComponent(QUESTION + " 1")}`));
    expect([first.status, first.body.answer, first.body.provider]).toEqual([200, "from Seed", "ByteDance Seed (OpenRouter, server-side)"]);

    setHunyuanTransportForTests(async () => ok("   "));
    setBytedanceTransportForTests(() => Promise.reject(new Error("seed down")));
    setNvidiaTransportForTests(async () => ok("from NVIDIA"));
    first = await read(await ask(`?question=${encodeURIComponent(QUESTION + " 2")}`));
    expect([first.body.answer, first.body.provider]).toEqual(["from NVIDIA", "NVIDIA NIM (server-side)"]);
  });

  it("says so, and writes nothing of its own, when no model answers", async () => {
    setHunyuanTransportForTests(fail(401));
    setBytedanceTransportForTests(fail(402));
    setNvidiaTransportForTests(fail(503));
    const { status, body } = await read(await ask(`?question=${encodeURIComponent(QUESTION + " 3")}`));
    expect(status).toBe(503);
    expect(body.verdict).toBe("model_unavailable");
    expect([body.available, body.answer, body.reply, body.brief]).toEqual([false, null, null, null]);
    expect(String(body.reason)).toMatch(/No language model answered/);
  });

  it("stops waiting for a model that does not answer in time and asks the next one", async () => {
    setHunyuanTransportForTests(never);
    setBytedanceTransportForTests(async () => ok("seed after a hung first model"));
    const started = Date.now();
    const { body } = await read(await ask(`?question=${encodeURIComponent(QUESTION + " 4")}`));
    expect(body.answer).toBe("seed after a hung first model");
    // The first model is given only the per-model budget (2.5 s here, 20 s on the site), no longer.
    const waited = Date.now() - started;
    expect(waited).toBeGreaterThanOrEqual(2_400);
    expect(waited).toBeLessThan(6_000);
  });

  it("refuses a question that is missing, and one that is a document", async () => {
    const none = await read(await GET(new NextRequest("https://miner.test/api/miner/chat")));
    expect([none.status, none.body.verdict]).toEqual([400, "question_not_provided"]);
    const blank = await read(await ask("?question=%20%20"));
    expect([blank.status, blank.body.verdict]).toEqual([400, "question_not_provided"]);
    const long = await read(await ask(`?question=${"a".repeat(12_001)}`));
    expect([long.status, long.body.verdict]).toEqual([413, "question_too_long"]);
  });

  it("takes the question under any of its names, and through a POST body", async () => {
    const seen: string[] = [];
    setHunyuanTransportForTests(async (_url, init) => {
      const b = JSON.parse(String(init.body)) as { messages: { content: string }[] };
      seen.push(b.messages.at(-1)?.content ?? "");
      return ok("ok");
    });
    for (const name of ["query", "prompt", "message", "q"]) expect((await read(await ask(`?${name}=q-${name}`))).body.answer).toBe("ok");
    const post = await POST(new NextRequest("https://miner.test/api/miner/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "q-post" }) }));
    expect((await read(post)).body.answer).toBe("ok");
    expect(seen).toEqual(["q-query", "q-prompt", "q-message", "q-q", "q-post"]);
  });

  it("says when the model stopped at its length limit, and still returns what it wrote", async () => {
    setHunyuanTransportForTests(async () => ok('{"needs":[{"kind":"power"', "length"));
    const { body } = await read(await ask(`?question=${encodeURIComponent(QUESTION + " 5")}`));
    expect(body.answer).toBe('{"needs":[{"kind":"power"');
    expect(body.finish_reason).toBe("length");
    expect(body.confidence).toBe(0.5);
    expect(String(body.reason)).toMatch(/incomplete/);
  });

  it("asks the model for JSON when the caller says so or the request asks for a JSON reply, and sends the question unchanged either way", async () => {
    const bodies: Record<string, unknown>[] = [];
    setHunyuanTransportForTests(async (_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return ok("{}");
    });
    await ask(`?question=${encodeURIComponent("Write two sentences about Hobart.")}`);
    await ask(`?question=${encodeURIComponent("Write two sentences about Hobart.")}&json=true`);
    await ask(`?question=${encodeURIComponent(QUESTION + " 6")}`);
    const shapes = bodies.map((b) => "response_format" in b);
    expect(shapes).toEqual([false, true, true]);
    const sent = bodies.map((b) => (b.messages as { content: string }[]).at(-1)?.content);
    expect(sent[1]).toBe(sent[0]);
    expect(sent[2]).toBe(QUESTION + " 6");
  });

  it("gives each model 20 seconds unless the deployment sets another budget", async () => {
    const { readFileSync } = await import("node:fs");
    const route = readFileSync("src/app/api/miner/chat/route.ts", "utf8");
    expect(route).toMatch(/NIGHTSHIFT_CHAT_HOP_MS/);
    expect(route).toMatch(/DEFAULT_HOP_BUDGET_MS = 20_000/);
  });

  it("is in the fleet roster, for both of its intents, pending its registration", () => {
    const entry = NIGHTSHIFT_MINERS.find((m) => m.slug === "nightshift-chat");
    expect(entry).toMatchObject({ endpoint: "/api/miner/chat", intents: ["CHAT_COMPLETION_GENERAL", "LANGUAGE_GENERATION_GENERAL"], logged: true });
  });
});
