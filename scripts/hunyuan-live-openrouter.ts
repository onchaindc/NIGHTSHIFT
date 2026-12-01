/**
 * LIVE proof that the NIGHTSHIFT Hunyuan adapter runs real tencent/hy4
 * through OpenRouter with the Tencent provider pin — the integration spec
 * (Mr Network, 2026-11-30) exercised through the PRODUCTION adapter code,
 * not raw curl: config selection, the pinned request body, jsonMode with
 * local zod enforcement, usage and latency all come from the same code path
 * the desks use.
 *
 * Usage (from the repo root):
 *   OPENROUTER_API_KEY=sk-or-... bun scripts/hunyuan-live-openrouter.ts
 *
 * The key is read from the environment only; nothing is written to disk and
 * no key material is printed.
 */

import { hunyuanChat, hunyuanConfig, hunyuanStructured } from "@/lib/hunyuan/client";

// Select the OpenRouter surface; the key itself comes from the caller's env.
process.env.HUNYUAN_PROVIDER = "openrouter";

// The verdict-memo schema, hand-rolled against the structural safeParse
// contract hunyuanStructured accepts — keeps this script dependency-free.
const memoSchema = {
  safeParse(value: unknown) {
    const issues: Array<{ path: Array<string | number | symbol>; message: string }> = [];
    const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
    if (!["PASS", "BLOCK", "FLAG"].includes(String(v.verdict))) issues.push({ path: ["verdict"], message: "must be PASS, BLOCK or FLAG" });
    const c = Number(v.confidence);
    if (!Number.isFinite(c) || c < 0 || c > 1) issues.push({ path: ["confidence"], message: "must be a number in [0,1]" });
    if (typeof v.one_line_rationale !== "string" || v.one_line_rationale.length === 0) issues.push({ path: ["one_line_rationale"], message: "must be a non-empty string" });
    return issues.length === 0
      ? { success: true as const, data: { verdict: v.verdict as "PASS" | "BLOCK" | "FLAG", confidence: c, one_line_rationale: v.one_line_rationale as string } }
      : { success: false as const, error: { issues } };
  },
};

const cfg = hunyuanConfig();
if (!cfg) {
  console.error("FATAL: no OpenRouter key in env — set OPENROUTER_API_KEY.");
  process.exit(1);
}
console.log("adapter config:", {
  provider: cfg.provider,
  model: cfg.model,
  baseUrl: cfg.baseUrl,
  keyPresent: true,
  keyLength: cfg.apiKey.length,
});
console.log("");

// 1. Plain chat — the memo-shaped call the desks make.
const chat = await hunyuanChat({
  system: "You are NIGHTSHIFT's terse on-chain analyst. Answer in one sentence, no preamble.",
  user: "Name the single biggest risk of paying a data miner only after its answer is verified on-chain.",
  temperature: 0.2,
  maxTokens: 120,
});
console.log("— plain chat —");
console.log("model:", chat.model, "| finish:", chat.finishReason, "| attempts:", chat.attempts, "|", chat.durationMs + "ms");
console.log("usage:", chat.usage);
console.log("content:", chat.content.trim());
console.log("");

// 2. Structured memo — jsonMode + local schema enforcement, the verdict-memo contract.
const structured = await hunyuanStructured(
  {
    system:
      "You produce JSON verdict memos for on-chain data purchases. Respond with ONLY a JSON object with keys verdict (PASS|BLOCK|FLAG), confidence (0-1), one_line_rationale.",
    user:
      "A paid miner claims: 'package left-pad@1.3.0 has no known vulnerabilities'. OSV shows CVE-2026-12345 against left-pad@1.3.0. Issue the memo.",
    temperature: 0.2,
    maxTokens: 220,
  },
  memoSchema,
);
console.log("— structured memo —");
console.log("model:", structured.chat.model, "| attempts:", structured.chat.attempts, "| correctiveRetry:", structured.correctiveRetry, "|", structured.chat.durationMs + "ms");
console.log("usage:", structured.chat.usage);
console.log("parsed data:", JSON.stringify(structured.data));
console.log("");
console.log("=== adapter live proof complete: real tencent/hy4 via the pinned OpenRouter surface ===");
