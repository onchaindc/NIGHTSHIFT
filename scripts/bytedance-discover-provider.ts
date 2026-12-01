/** One-off: unpinned call to discover OpenRouter's serving-provider attribution name. */
const key = process.env.BYTEDANCE_API_KEY;
const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
  body: JSON.stringify({
    model: "bytedance-seed/seed-2.0-mini",
    messages: [{ role: "user", content: "Reply with exactly: ok" }],
    max_tokens: 8,
  }),
});
console.log("status:", res.status);
const body = await res.json();
console.log("provider:", body.provider ?? "(none)");
console.log("model   :", body.model ?? "(none)");
console.log("content :", body.choices?.[0]?.message?.content ?? JSON.stringify(body.error ?? body).slice(0, 200));

export {}; // module marker: top-level await below the logging body
