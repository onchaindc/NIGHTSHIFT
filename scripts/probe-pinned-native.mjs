#!/usr/bin/env node
/**
 * Pinned-ask probe, native form, against the live Telegraph node.
 *
 * Calls POST /engine/v1/ask/{minerId} in the node's native form:
 *   { method: "GET", endpoint: <first endpoint path>, payload: <shape> }
 *
 * Payload shapes:
 *   - named    the intent's canonical params, filled realistically
 *   - query    { query: <realistic question> }
 *   - empty    {}
 *   - junk     { foo: "bar", nonsense: 42 }
 *
 * ACCEPTED = 402 (validated and priced) or 200 (answered free).
 * 400/422 = the node rejected the body. 503 = node-side routing miss.
 *
 * Usage: node scripts/probe-pinned-native.mjs [--miners a,b] [--json out.json]
 */
import { writeFileSync } from "node:fs";

const NODE = (process.env.TELEGRAPH_NODE_URL || "https://devnode.telegraphprotocol.com").replace(/\/+$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(path) {
  const res = await fetch(`${NODE}${path}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

function sampleValue(key, desc = "", p = {}) {
  if (p.enum && p.enum.length) return p.enum[0];
  const fmt = String(p.format || "").toLowerCase();
  const k = `${key} ${desc}`.toLowerCase();
  if (p.type === "integer" || p.type === "number") {
    if (/year/.test(key)) return 2026;
    if (/block|height/.test(key)) return 21000000;
    if (/window|hours/.test(key)) return 24;
    if (/index/.test(key)) return 1000;
    return 100;
  }
  if (p.type === "boolean") return true;
  if (/date-time|datetime/.test(fmt) || /(_start|_end|_at)$/.test(String(key))) return "2026-12-29T12:00:00Z";
  if (k.includes("ticker") || k.includes("symbol")) return "AAPL";
  if (k.includes("currency")) return "USD";
  if (k.includes("url") || k.includes("site")) return "https://example.com";
  if (k.includes("domain") || k.includes("host")) return "example.com";
  if (k.includes("email")) return "user@example.com";
  if (k.includes("wallet") || k.includes("address")) return "0xde0b295669a9fd93d5f28d9ec85e40f4cb697bae";
  if (k.includes("indicator") || k.includes("ip")) return "8.8.8.8";
  if (k.includes("package")) return "lodash";
  if (k.includes("cve")) return "CVE-2024-3094";
  if (k.includes("country") || k.includes("jurisdiction")) return "US";
  if (k.includes("city") || k.includes("location")) return "Stockholm";
  if (k.includes("company") || k.includes("project") || k.includes("protocol")) return "Apple";
  if (k.includes("name")) return "Apple";
  if (k.includes("date")) return "2026-12-29";
  if (k.includes("chain") || k.includes("network")) return "ethereum";
  if (k.includes("record")) return "A";
  if (k.includes("rate")) return "fixed";
  if (k.includes("period")) return "2025-Q4";
  if (k.includes("game")) return "Arsenal vs Chelsea";
  if (k.includes("game")) return "Arsenal vs Chelsea";
  if (k.includes("query") || k.includes("question")) return "What is the current value for Apple?";
  return "Apple";
}

async function probe(minerId, body, attempt = 0) {
  let res;
  const t0 = Date.now();
  try {
    res = await fetch(`${NODE}/engine/v1/ask/${encodeURIComponent(String(minerId))}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
  } catch (e) {
    return { status: 0, ms: Date.now() - t0, detail: `network error: ${e.message}` };
  }
  let text = "";
  try {
    text = await res.text();
  } catch {
    /* ignore */
  }
  if (res.status === 429 && attempt < 3) {
    await sleep(4000 * (attempt + 1));
    return probe(minerId, body, attempt + 1);
  }
  let detail = "";
  try {
    const j = JSON.parse(text);
    detail = j.error || j.message || j.code || "";
    if (detail === "invalid_params" && j.message) detail = `invalid_params: ${j.message}`;
  } catch {
    detail = text.slice(0, 120);
  }
  return { status: res.status, ms: Date.now() - t0, detail: String(detail).slice(0, 180) };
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

const intentDesc = new Map();
try {
  const cat = await getJson("/engine/v1/intents");
  for (const i of cat.intents || []) intentDesc.set(i.intent_id, i.description || "");
} catch {
  /* optional */
}

console.log(`fleet miners on node: ${ours.length}`);

const results = [];
for (const m of ours) {
  const intent = (m.supported_intents || [])[0] || null;
  let schemaParams = [];
  if (intent) {
    try {
      const detail = await getJson(`/engine/v1/intents/${encodeURIComponent(intent)}`);
      schemaParams = detail.request?.params || [];
    } catch {
      /* ignore */
    }
    await sleep(120);
  }
  const named = Object.fromEntries(schemaParams.map((p) => [p.name, sampleValue(p.name, p.description || "", p)]));
  const desc = intentDesc.get(intent) || "";
  const exMatch = desc.match(/Example:\s*"([^"]+)"/);
  const q = exMatch ? exMatch[1] : `What is the ${String(intent || "").toLowerCase().replace(/_/g, " ")} value for Apple?`;

  const endpoint = (m.endpoints || [])[0]?.path;
  if (!endpoint) {
    console.log(`${m.id} ${m.slug} | NO ENDPOINT`);
    results.push({ id: m.id, slug: m.slug, shapes: {} });
    continue;
  }
  const shapes = {
    named: Object.keys(named).length ? named : { query: q },
    query: { query: q },
    empty: {},
    junk: { foo: "bar", nonsense: 42 },
  };
  const row = { id: m.id, slug: m.slug, intent, endpoint, shapes: {} };
  for (const [name, payload] of Object.entries(shapes)) {
    row.shapes[name] = await probe(m.id, { method: "GET", endpoint, payload });
    await sleep(350);
  }
  results.push(row);
  const line = Object.entries(row.shapes)
    .map(([k, v]) => `${k}=${v.status}${v.detail ? `(${v.detail.slice(0, 42)})` : ""}`)
    .join(" ");
  console.log(`${m.id} ${m.slug} | ${line}`);
}

const order = ["named", "query", "empty", "junk"];
const ok = (st) => st === 402 || st === 200;
const bad = (st) => st === 400 || st === 422;

console.log(`\n=== NATIVE PINNED FORM (${results.length} miners) ===`);
let acc = 0;
let tot = 0;
for (const s of order) {
  const tally = {};
  for (const r of results) {
    if (!r.shapes[s]) continue;
    const st = r.shapes[s].status;
    tally[st] = (tally[st] || 0) + 1;
    tot++;
    if (ok(st)) acc++;
  }
  console.log(`  ${s.padEnd(8)} ${JSON.stringify(tally)}`);
}
console.log(`  accepted ${acc}/${tot} probes (${((100 * acc) / tot).toFixed(1)}%)`);

console.log(`\nRejections (400/422):`);
let rejects = 0;
for (const r of results) {
  const b = Object.entries(r.shapes).filter(([, v]) => bad(v.status));
  if (b.length) {
    rejects += b.length;
    console.log(`  ${r.id} ${r.slug}: ` + b.map(([s, v]) => `${s}[${v.detail}]`).join(" | "));
  }
}
if (!rejects) console.log("  none");
const soft = results.filter((r) => Object.values(r.shapes).some((v) => v.status === 503 || v.status === 0));
if (soft.length) {
  console.log(`\n503/network:`);
  for (const r of soft) console.log(`  ${r.id} ${r.slug}: ` + Object.entries(r.shapes).filter(([, v]) => [503, 0].includes(v.status)).map(([s, v]) => `${s}=${v.status}`).join(","));
}

const outIdx = process.argv.indexOf("--json");
if (outIdx > -1 && process.argv[outIdx + 1]) {
  writeFileSync(process.argv[outIdx + 1], JSON.stringify({ at: new Date().toISOString(), node: NODE, results }, null, 2));
  console.log(`\nwrote ${process.argv[outIdx + 1]}`);
}
