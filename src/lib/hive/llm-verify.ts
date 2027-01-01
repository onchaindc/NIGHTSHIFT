/**
 * Optional LLM verification layer for the Hive.
 *
 * The Praman Desk verifier is a compliance verifier that fails closed unless
 * the supplied evidence matches its own schema, so it always returns HOLD for
 * weather/crypto/CVE claims. When a Groq or Gemini key is configured, the Hive
 * can instead ask that model to check the combined miner answers and return a
 * real verdict. Without a key this module reports "not configured" honestly and
 * the Hive falls back to the Praman Desk verifier.
 */

export interface LlmVerifierInput {
  question: string;
  answer: string;
  evidence?: unknown[];
}

export interface LlmVerifierOutput {
  verdict: string;
  approved: boolean;
  summary: string | null;
  reason: string | null;
  model: string | null;
  minerId: string | null;
  counts: { verified: number; contradicted: number; missingEvidence: number } | null;
}

function env(name: string): string | null {
  const v = process.env[name]?.trim();
  return v ? v : null;
}

export function llmVerifierProvider(): "groq" | "gemini" | null {
  if (env("GROQ_API_KEY") || env("GROK_API_KEY") || env("GROQ")) return "groq";
  if (env("GEMINI_API_KEY")) return "gemini";
  return null;
}

/**
 * Providers configured, in priority order (Groq first, then Gemini). Used to
 * fall back to the next provider when the preferred one fails.
 */
export function configuredLlmProviders(): Array<"groq" | "gemini"> {
  const out: Array<"groq" | "gemini"> = [];
  if (env("GROQ_API_KEY") || env("GROK_API_KEY") || env("GROQ")) out.push("groq");
  if (env("GEMINI_API_KEY")) out.push("gemini");
  return out;
}

function groqModel(): string {
  return env("GROQ_MODEL") ?? env("GROK_MODEL") ?? "openai/gpt-oss-120b";
}

function geminiModels(): string[] {
  const configured = env("GEMINI_MODEL");
  if (configured) return [configured];
  // Try several models: Gemini's availability changes often (models retire or
  // get overloaded). Fall through to the next on 404/503.
  return ["gemini-3.1-flash-lite", "gemini-3-flash-preview", "gemma-4-31b-it", "gemini-3.8-flash"];
}

const SYSTEM_PROMPT =
  "You verify a combined set of miner answers against a question. " +
  "Reply with JSON only, no prose, in this exact shape: " +
  '{"verdict":"VERIFIED"|"CONTRADICTED"|"HOLD","approved":boolean,' +
  '"counts":{"verified":number,"contradicted":number,"missingEvidence":number},' +
  '"summary":string,"reason":string}. ' +
  "VERIFIED means the answers support the question. CONTRADICTED means they conflict with it. " +
  "HOLD means the evidence is insufficient. approved is true only for VERIFIED. " +
  "Counts are over the individual claims in the answers.";

function parseJson(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as Record<string, unknown>;
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function normalizeCounts(raw: unknown): { verified: number; contradicted: number; missingEvidence: number } {
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return { verified: n(c.verified), contradicted: n(c.contradicted), missingEvidence: n(c.missingEvidence) };
}

async function callGroq(input: LlmVerifierInput, fetchImpl: typeof fetch): Promise<LlmVerifierOutput> {
  const key = env("GROQ_API_KEY") ?? env("GROK_API_KEY") ?? env("GROQ")!;
  const model = groqModel();
  const res = await fetchImpl("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: `Question: ${input.question}\n\nCombined miner answers:\n${input.answer}\n\nEvidence (JSON):\n${JSON.stringify(input.evidence ?? [], null, 2)}` },
      ],
      temperature: 0,
      response_format: { type: "json_object" },
    }),
    signal: AbortSignal.timeout(30_000),
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Groq verifier returned HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = body.choices?.[0]?.message?.content ?? "";
  const parsed = parseJson(content);
  if (!parsed) throw new Error("Groq verifier returned non-JSON content.");
  const verdict = typeof parsed.verdict === "string" ? parsed.verdict.toUpperCase() : "HOLD";
  const approved = parsed.approved === true && verdict === "VERIFIED";
  return {
    verdict,
    approved,
    summary: typeof parsed.summary === "string" ? parsed.summary : null,
    reason: typeof parsed.reason === "string" ? parsed.reason : null,
    model: `groq:${model}`,
    minerId: null,
    counts: normalizeCounts(parsed.counts),
  };
}

async function callGemini(input: LlmVerifierInput, fetchImpl: typeof fetch): Promise<LlmVerifierOutput> {
  const key = env("GEMINI_API_KEY")!;
  const models = geminiModels();
  const errors: string[] = [];
  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ role: "user", parts: [{ text: `Question: ${input.question}\n\nCombined miner answers:\n${input.answer}\n\nEvidence (JSON):\n${JSON.stringify(input.evidence ?? [], null, 2)}` }] }],
          generationConfig: { temperature: 0, responseMimeType: "application/json" },
        }),
        signal: AbortSignal.timeout(30_000),
        cache: "no-store",
      });
    } catch (err) {
      errors.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      errors.push(`${model}: HTTP ${res.status} ${text.slice(0, 120)}`);
      // retry next model on 404/503/429
      if (res.status === 404 || res.status === 503 || res.status === 429) continue;
      throw new Error(`Gemini verifier returned HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    const body = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    const content = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    const parsed = parseJson(content);
    if (!parsed) {
      errors.push(`${model}: non-JSON content`);
      continue;
    }
    const verdict = typeof parsed.verdict === "string" ? parsed.verdict.toUpperCase() : "HOLD";
    const approved = parsed.approved === true && verdict === "VERIFIED";
    return {
      verdict,
      approved,
      summary: typeof parsed.summary === "string" ? parsed.summary : null,
      reason: typeof parsed.reason === "string" ? parsed.reason : null,
      model: `gemini:${model}`,
      minerId: null,
      counts: normalizeCounts(parsed.counts),
    };
  }
  throw new Error(`Gemini verifier failed for all models: ${errors.join(" | ")}`);
}

export async function verifyWithLlm(
  input: LlmVerifierInput,
  fetchImpl: typeof fetch = fetch,
): Promise<LlmVerifierOutput> {
  const providers = configuredLlmProviders();
  if (providers.length === 0) {
    throw new Error("No LLM verifier is configured: set GROQ_API_KEY (or GROK_API_KEY or GROQ) or GEMINI_API_KEY.");
  }
  const errors: string[] = [];
  for (const provider of providers) {
    try {
      if (provider === "groq") return await callGroq(input, fetchImpl);
      return await callGemini(input, fetchImpl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${provider}: ${msg}`);
      // fall through to the next configured provider
    }
  }
  throw new Error(errors.join(" | "));
}
