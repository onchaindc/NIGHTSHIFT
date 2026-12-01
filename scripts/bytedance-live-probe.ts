/**
 * Live probe for the ByteDance Seed rail — the "one operator step" from
 * docs/bytedance-seed-agent-integration.md, now that a key exists.
 *
 * Runs the PRODUCTION adapter (src/lib/bytedance/client.ts) end to end:
 * provider-pinned chat → JSON mode → application schema → result. Prints the
 * serving-provider attribution (the fact that turns the pin into a verified
 * claim), the verdict, token usage and attempts. The key is read from the
 * environment; it is never printed here.
 *
 * Run: bun scripts/bytedance-live-probe.ts
 */

import { z } from "zod";

import {
  bytedanceChat,
  bytedanceConfig,
  BYTEDANCE_MODELS,
  BytedanceCredentialsError,
} from "../src/lib/bytedance/client";

const VerdictMemo = z.object({
  verdict: z.enum(["BLOCK", "ALLOW", "REVIEW"]),
  confidence: z.number().min(0).max(1),
  rationale: z.string().min(1),
});

async function main(): Promise<void> {
  if (!process.env.BYTEDANCE_API_KEY && !process.env.OPENROUTER_API_KEY) {
    throw new BytedanceCredentialsError(["BYTEDANCE_API_KEY (or OPENROUTER_API_KEY)"]);
  }
  const system =
    "You are a compliance verdict engine for supply-chain intelligence. " +
    "Answer with ONLY a JSON object: {\"verdict\": \"BLOCK\"|\"ALLOW\"|\"REVIEW\", " +
    "\"confidence\": 0..1, \"rationale\": string}.";
  const user =
    "Assess this counterparty note: 'Supplier A shipments route through a shell " +
    "entity whose registered director is under sanctions review; three prior " +
    "invoices were re-issued through a second entity with an overlapping address.'";

  const t0 = Date.now();
  const res = await bytedanceChat({ system, user, jsonMode: true, maxTokens: 512 });
  const chatMs = Date.now() - t0;

  // Schema enforcement on the raw content (mirrors bytedanceStructured's contract).
  const raw = res.content.trim();
  const parsed = VerdictMemo.safeParse(JSON.parse(raw.replace(/^```(?:json)?|```$/g, "").trim()));

  console.log("=== ByteDance Seed — live through the production adapter ===");
  console.log("model requested :", bytedanceConfig()?.model);
  console.log("model served    :", res.model);
  console.log("serving provider:", res.servingProvider ?? "(not reported)");
  console.log("attempts        :", res.attempts, "| chat ms:", chatMs);
  console.log("tokens          :", res.usage.promptTokens, "in /", res.usage.completionTokens, "out");
  if (parsed.success) {
    const memo = parsed.data;
    console.log("verdict memo    :", memo.verdict, "| confidence", memo.confidence);
    console.log("rationale       :", memo.rationale.slice(0, 220));
  } else {
    console.log("SCHEMA FAILED   :", JSON.stringify(parsed.error.issues.slice(0, 3)));
    console.log("raw content head:", raw.slice(0, 200));
  }
  console.log("catalogue       :", BYTEDANCE_MODELS.join(", "));
}

main().catch((err) => {
  console.error("PROBE FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});
