#!/usr/bin/env node
/**
 * Pinned-ask probe against the live Telegraph node.
 *
 * For every Nightshift fleet miner on the node, POST bodies to the per-miner
 * route POST /engine/v1/ask/{id} and record the status:
 *   - query-only    { query }
 *   - canonical     { intent, params: <canonical intent params, filled> }
 *   - canonical+q   { query, intent, params }
 *   - junk-extras   { query, foo: "bar", nonsense: 42 }
 *
 * A free probe is ACCEPTED when the node returns 402 (payment challenge means
 * the ask passed validation and was priced) or 200 (answered free).
 * 400 invalid_params / intent_required / no_input_schema means the node
 * rejected the body. 503 is a routing/availability miss, not a schema reject.
 * 429 is rate limiting and is retried.
 *
 * Usage: node scripts/probe-pinned-miners.mjs [--json out.json] [--miners id,id]
 */
import { writeFileSync } from "node:fs";

const NODE = (process.env.TELEGRAPH_NODE_URL || "https://devnode.telegraphprotocol.com").replace(/\/+$/, "");

async function getJson(path) {
  const res = await fetch(`${NODE}${path}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sampleValue(key, desc = "", p = {}) {
  if (p.enum && p.enum.length) return p.enum[0];
  const fmt = String(p.format || "").toLowerCase();
  if (p.type === "integer" || p.type === "number") return fmt.includes("date") || /time|date|block|height|index|year|window|hours|limit/.test(key.toLowerCase()) ? 42 : 100;
  if (p.type === "boolean") return true;
  if (/date-time|datetime/.test(fmt) || /(_at|_start|_end|after|before|since|until)$/.test(String(key).toLowerCase())) return "2026-12-29T12:00:00Z";
  const k = `${key} ${desc}`.toLowerCase();
  if (/metric|indicator/.test(String(key).toLowerCase())) return ""; // enum handled above
  if (k.includes("ticker") || k.includes("symbol")) return "AAPL";
  if (k.includes("currency")) return "USD";
  if (k.includes("amount")) return 100;
  if (k.includes("url") || k.includes("%url") || k.includes("site") || /(^|\W)url(\W|$)/.test(k)) return "https://example.com";
  if (k.includes("domain") || k.includes("host")) return "example.com";
  if (k.includes("email")) return "user@example.com";
  if (k.includes("wallet") || k.includes("address")) return "0xde0b295669a9fd93d5f28d9ec85e40f4cb697bae";
  if (k.includes("ip")) return "8.8.8.8";
  if (k.includes("package")) return "lodash";
  if (k.includes("cve")) return "CVE-2024-3094";
  if (k.includes("country") || k.includes("jurisdiction")) return "US";
  if (k.includes("city") || k.includes("location")) return "Stockholm";
  if (k.includes("company") || k.includes("protocol")) return "Apple";
  if (k.includes("date")) return "2026-12-29";
  if (k.includes("chain") || k.includes("network")) return "ethereum";
  if (k.includes("year")) return "2026";
  if (k.includes("record")) return "A";
  if (k.includes("lat")) return "59.33";
  if (k.includes("lon")) return "18.06";
  if (k.includes("query") || k.includes("question")) return "What is the current price of AAPL?";
  return "AAPL";
}

async function probe(minerId, body, attempt = 0) {
  let res;
  try {
    res = await fetch(`${NODE}/engine/v1/ask/${encodeURIComponent(String(minerId))}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
  } catch (e) {
    return { status: 0, detail: `network error: ${e.message}` };
  }
  let text = "";
  try {
    text = await res.text();
  } catch {
    /* ignore */
  }
  if (res.status === 429 && attempt < 3) {
    await sleep(1500 * (attempt + 1));
    return probe(minerId, body, attempt + 1);
  }
  let detail = "";
  try {
    const j = JSON.parse(text);
    detail = j.error || j.message || j.code || (j.detail && JSON.stringify(j.detail)) || "";
    if (detail === "invalid_params" && j.message) detail = `invalid_params: ${j.message}`;
  } catch {
    detail = text.slice(0, 120);
  }
  return { status: res.status, detail: String(detail).slice(0, 200) };
}

const catalog = await getJson("/api/miners");
const all = Array.isArray(catalog) ? catalog : catalog.miners || catalog.data || [];
let ours = all.filter((m) => /nightshift/i.test(m.slug || "") || /corptrace/i.test(m.slug || ""));
ours.sort((a, b) => Number(a.id) - Number(b.id));

const minIdx = process.argv.indexOf("--miners");
if (minIdx > -1 && process.argv[minIdx + 1]) {
  const ids = new Set(process.argv[minIdx + 1].split(","));
  ours = ours.filter((m) => ids.has(String(m.id)) || ids.has(m.slug));
}

console.log(`fleet miners on node: ${ours.length}`);

// Canonical request schemas for the intents our miners advertise.
const intentCache = new Map();
const intentDesc = new Map();
try {
  const cat = await getJson("/engine/v1/intents");
  for (const i of cat.intents || []) intentDesc.set(i.intent_id, i.description || "");
} catch {
  /* optional */
}
for (const m of ours) {
  for (const intent of m.supported_intents || []) {
    if (intentCache.has(intent)) continue;
    try {
      const detail = await getJson(`/engine/v1/intents/${encodeURIComponent(intent)}`);
      intentCache.set(intent, detail.request || { params: [] });
    } catch {
      intentCache.set(intent, { params: [] });
    }
    await sleep(120);
  }
}
console.log(`intent schemas fetched: ${intentCache.size}`);

function canonicalQuery(intent, detail, params, example) {
  if (example) return example;
  const tmpl = detail?.evaluation?.comparator?.question_template;
  if (tmpl) {
    const first = params[0];
    if (first) return tmpl.replace("{key}", first.value);
  }
  const vals = params.map((p) => p.value).join(" ");
  return `What is the ${String(intent).toLowerCase().replace(/_/g, " ")} value for ${vals || "example"}?`;
}

const results = [];
for (const m of ours) {
  const intent = (m.supported_intents || [])[0] || null;
  const detail = intent ? intentCache.get(intent) : null;
  const desc = intentDesc.get(intent) || "";
  const exMatch = desc.match(/Example:\s*"([^"]+)"/);
  const example = exMatch ? exMatch[1] : null;
  const schemaParams = (detail?.params || []).map((p) => ({
    name: p.name,
    value: sampleValue(p.name, p.description || "", p),
    required: !!p.required,
  }));
  const canonical = Object.fromEntries(schemaParams.map((p) => [p.name, p.value]));
  const q = canonicalQuery(intent, detail, schemaParams, example);
  const manifestProp = Object.keys(m.input_schema?.properties || {}).find((k) => k !== "query") || null;

  const shapes = {
    "query-only": { query: q },
    canonical: intent ? { intent, params: canonical } : null,
    "canonical+query": intent ? { query: q, intent, params: canonical } : null,
    "junk-extras": { query: q, foo: "bar", nonsense: 42 },
  };
  if (manifestProp && !(manifestProp in canonical)) {
    shapes["manifest-param"] = { query: q, intent, params: { [manifestProp]: sampleValue(manifestProp) } };
  }

  const row = { id: m.id, slug: m.slug, intent, q, canonical, manifestProp, shapes: {} };
  for (const [name, body] of Object.entries(shapes)) {
    if (!body) continue;
    row.shapes[name] = await probe(m.id, body);
    await sleep(250);
  }
  results.push(row);
  const line = Object.entries(row.shapes)
    .map(([k, v]) => `${k}=${v.status}${v.detail ? `(${v.detail.slice(0, 50)})` : ""}`)
    .join(" ");
  console.log(`${m.id} ${m.slug} | ${line}`);
}

const shapeOrder = ["query-only", "canonical", "canonical+query", "manifest-param", "junk-extras"];
const acceptedStatus = (st) => st === 402 || st === 200;
const rejectedStatus = (st) => st === 400 || st === 422;

console.log(`\n=== ALL FLEET MINERS (${results.length} miners) ===`);
let totalAccepted = 0;
let totalProbes = 0;
for (const s of shapeOrder) {
  const rows = results.filter((r) => r.shapes[s]);
  if (!rows.length) continue;
  const tally = {};
  for (const r of rows) {
    const st = r.shapes[s].status;
    tally[st] = (tally[st] || 0) + 1;
    totalProbes++;
    if (acceptedStatus(st)) totalAccepted++;
  }
  console.log(`  ${s.padEnd(16)} ${JSON.stringify(tally)}`);
}
console.log(`  accepted ${totalAccepted}/${totalProbes} probes (${((100 * totalAccepted) / totalProbes).toFixed(1)}%)`);

console.log(`\nRejections (400) by miner:`);
for (const r of results) {
  const bad = Object.entries(r.shapes).filter(([, v]) => rejectedStatus(v.status));
  if (bad.length) {
    console.log(`  ${r.id} ${r.slug}: ` + bad.map(([s, v]) => `${s}[${v.detail}]`).join(" | "));
  } else {
    console.log(`  ${r.id} ${r.slug}: OK`);
  }
}

const outIdx = process.argv.indexOf("--json");
if (outIdx > -1 && process.argv[outIdx + 1]) {
  writeFileSync(process.argv[outIdx + 1], JSON.stringify({ at: new Date().toISOString(), node: NODE, results }, null, 2));
  console.log(`\nwrote ${process.argv[outIdx + 1]}`);
}
