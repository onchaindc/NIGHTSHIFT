import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { verifyWithLlm, configuredLlmProviders } from "@/lib/hive/llm-verify";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("llm verifier fallback", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.GROQ_API_KEY = "groq-test-key";
    process.env.GEMINI_API_KEY = "gemini-test-key";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("lists both configured providers in priority order", () => {
    expect(configuredLlmProviders()).toEqual(["groq", "gemini"]);
  });

  it("falls back to Gemini when Groq fails", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.groq.com")) {
        return jsonResponse({ error: "boom" }, 500);
      }
      return jsonResponse({
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify({ verdict: "VERIFIED", approved: true, counts: { verified: 1, contradicted: 0, missingEvidence: 0 }, summary: "ok", reason: "fine" }) }],
            },
          },
        ],
      });
    }) as unknown as typeof fetch;

    const result = await verifyWithLlm(
      { question: "q", answer: "a", evidence: [] },
      fetchImpl,
    );
    expect(result.model).toMatch(/^gemini:/);
    expect(result.verdict).toBe("VERIFIED");
    expect(result.approved).toBe(true);
  });

  it("throws a combined error when both providers fail", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.groq.com")) {
        return jsonResponse({ error: "groq down" }, 500);
      }
      return jsonResponse({ error: "gemini down" }, 503);
    }) as unknown as typeof fetch;

    await expect(
      verifyWithLlm({ question: "q", answer: "a", evidence: [] }, fetchImpl),
    ).rejects.toThrow(/groq/i);
  });

  it("uses Groq when it succeeds", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.groq.com")) {
        return jsonResponse({
          choices: [{ message: { content: JSON.stringify({ verdict: "VERIFIED", approved: true, counts: { verified: 1, contradicted: 0, missingEvidence: 0 }, summary: "ok", reason: "fine" }) } }],
        });
      }
      throw new Error("Gemini should not be called");
    }) as unknown as typeof fetch;

    const result = await verifyWithLlm(
      { question: "q", answer: "a", evidence: [] },
      fetchImpl,
    );
    expect(result.model).toMatch(/^groq:/);
  });
});