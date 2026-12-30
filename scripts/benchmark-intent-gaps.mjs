#!/usr/bin/env node
/**
 * Intent gap benchmark: our fleet miner vs the top-ranked miners on the same
 * intent, checked against the intent's published response format.
 *
 * For each intent it reads GET /engine/v1/intents/{intent} (canonical request
 * params + response fields), picks the top ranked miners from
 * GET /leaderboard/miners plus our own fleet miner, calls each miner's first
 * declared endpoint directly with the canonical params, and reports:
 *   - which response fields are present and type-valid
 *   - which are missing / wrong type / out of range / not in the enum
 *
 * Usage: node scripts/benchmark-intent-gaps.mjs [intent ...] [--json out]
 */
import { writeFileSync } from "node:fs";

const NODE = (process.env.TELEGRAPH_NODE_URL || "https://devnode.telegraphprotocol.com").replace(/\/+$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, timeout = 30_000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

const DEFAULT_INTENTS = [
  "DNS_RECORD_LOOKUP_GENERAL",
  "B2B_IDENTITY_ENRICHMENT_GENERAL",
  "SENTIMENT_ANALYSIS_GENERAL",
  "IP_GEOLOCATION_GENERAL",
  "TVL_LOOKUP_GENERAL",
  "GAS_PRICE_GENERAL",
  "SPORTS_SCORE_GENERAL",
  "RESEARCH_QUERY_GENERAL",
];

function sampleValue(p) {
  const k = String(p.name).toLowerCase();
  const type = String(p.type || "").toLowerCase();
  if (k === "record_type") return "SOA";
  if (p.allowed && p.allowed.length) return p.allowed[0];
  if (type === "integer" || type === "number") {
    if (/year/.test(k)) return 2026;
    if (/block|height/.test(k)) return 21000000;
    return 100;
  }
  if (type === "bool" || type === "boolean") return true;
  if (type === "date") return "2026-12-29";
  if (type === "datetime") return "2026-12-29T12:00:00Z";
  if (k === "name") return "example.com";
  if (k === "record_type") return "SOA";
  if (k === "ip") return "8.8.8.8";
  if (k === "protocol") return "Aave";
  if (k === "chain") return "ethereum";
  if (k === "company") return "Apple";
  if (k === "text") return "I love this product, it is great.";
  if (k === "game") return "Arsenal vs Chelsea";
  if (k === "question") return "What is CRISPR?";
  return "test";
}

function typeOk(field, value) {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  const t = String(field.type || "").toLowerCase();
  if (t === "bool" || t === "boolean") return typeof value === "boolean" ? "ok" : "type";
  if (t === "number") return typeof value === "number" && Number.isFinite(value) ? "ok" : "type";
  if (t === "integer") return Number.isInteger(value) ? "ok" : "type";
  if (t === "enum") {
    if (typeof value !== "string") return "type";
    const allowed = (field.allowed || []).map((x) => String(x).toLowerCase());
    return allowed.includes(value.toLowerCase()) ? "ok" : "enum";
  }
  if (t === "list") return Array.isArray(value) ? "ok" : "type";
  if (t === "string") return typeof value === "string" ? "ok" : "type";
  return "ok";
}

function checkFormat(format, answer) {
  const fields = format?.fields || [];
  const out = {};
  if (!answer || typeof answer !== "object") return { score: 0, fields: out };
  let ok = 0;
  for (const f of fields) {
    const value = answer[f.name];
    let status = typeOk(f, value);
    if (status === "ok" && f.type === "number" && Array.isArray(f.range) && value != null) {
      if (value < f.range[0] || value > f.range[1]) status = "range";
    }
    if (status === "ok") ok++;
    out[f.name] = status === "ok" ? "ok" : `${status}${value === undefined ? "" : `=${JSON.stringify(value).slice(0, 40)}`}`;
  }
  return { score: fields.length ? ok / fields.length : 0, fields: out };
}

const rawArgs = process.argv.slice(2);
const intents = rawArgs.slice(0, rawArgs.findIndex((a) => a.startsWith("--")) === -1 ? rawArgs.length : rawArgs.findIndex((a) => a.startsWith("--")));
const targetIntents = intents.length ? intents : DEFAULT_INTENTS;

const [catalog, leaderboard] = await Promise.all([getJson(`${NODE}/api/miners`), getJson(`${NODE}/leaderboard/miners`)]);
const miners = Array.isArray(catalog) ? catalog : catalog.miners || [];
const bySlug = new Map(miners.map((m) => [m.slug, m]));
const ours = miners.filter((m) => /nightshift/i.test(m.slug || ""));

const results = [];
for (const intent of targetIntents) {
  const detail = await getJson(`${NODE}/engine/v1/intents/${encodeURIComponent(intent)}`);
  const params = detail.request?.params || [];
  const query = Object.fromEntries(params.map((p) => [p.name, sampleValue(p)]));
  const ranked = (leaderboard.intents?.[intent] || []).filter((r) => !/nightshift/i.test(r.miner_slug));
  const ourMiner = ours.find((m) => (m.supported_intents || []).includes(intent));

  const targets = [];
  for (const r of ranked.slice(0, 3)) {
    const m = bySlug.get(r.miner_slug);
    if (m) targets.push({ label: `top#${r.rank} ${m.slug} (${r.score})`, m });
  }
  if (ourMiner) {
    const own = ranked.find((r) => r.miner_slug === ourMiner.slug);
    targets.push({ label: `OURS ${ourMiner.slug} (${own?.score ?? "n/a"})`, m: ourMiner, ours: true });
  }

  console.log(`\n=== ${intent} === params: ${JSON.stringify(query)}`);
  const rows = [];
  for (const t of targets) {
    // (filled below; top#1 answer is the reference for scalar value checks)
    const ep = (t.m.endpoints || [])[0];
    if (!ep) {
      console.log(`  ${t.label}: no endpoint`);
      continue;
    }
    const url = `${String(t.m.base_url || "").replace(/\/+$/, "")}${ep.path}?${new URLSearchParams(
      Object.entries(query).map(([k, v]) => [k, String(v)]),
    ).toString()}`;
    let grade;
    let raw;
    try {
      raw = await getJson(url, 30_000);
      grade = checkFormat(detail.response, raw);
    } catch (e) {
      grade = { score: 0, fields: {}, error: String(e.message || e).slice(0, 80) };
    }
    const worst = Object.entries(grade.fields).filter(([, v]) => v !== "ok");
    rows.push({ label: t.label, slug: t.m.slug, ours: !!t.ours, fit: grade.score, fields: grade.fields, error: grade.error || null, sample: raw });
    await sleep(400);
  }
  // Value gap vs the top-ranked miner's answer: for scalar fields both sides
  // report, a different value is a real disagreement (e.g. has_record true vs
  // false). Strings/numbers/booleans only; lists and prose are not compared.
  const ref = rows.find((r) => !r.ours && r.sample && !r.error && r.fit >= 0.5)?.sample;
  for (const r of rows.filter((x) => x.ours)) {
    const diffs = [];
    for (const f of detail.response?.fields || []) {
      if (!["bool", "boolean", "number", "integer", "enum"].includes(String(f.type || "").toLowerCase())) continue;
      const a = r.sample?.[f.name];
      const b = ref?.[f.name];
      if (a === undefined || b === undefined || a === null || b === null) continue;
      if (String(a).toLowerCase() !== String(b).toLowerCase()) diffs.push(`${f.name}: ours=${JSON.stringify(a)} top=${JSON.stringify(b)}`);
    }
    r.valueDiffs = diffs;
  }
  for (const r of rows) {
    const worst = Object.entries(r.fields).filter(([, v]) => v !== "ok");
    console.log(
      `  ${r.label.padEnd(46)} fit=${(r.fit * 100).toFixed(0)}%${r.error ? ` ERROR ${r.error}` : ""}${worst.length ? `  ! ${worst.map(([k, v]) => `${k}:${v}`).join(", ")}` : "  fields ok"}${r.valueDiffs?.length ? `  VALUE DIFF ${r.valueDiffs.join("; ")}` : ""}`,
    );
  }
  results.push({ intent, query, rows });
  // keep console order stable: per-intent block printed after rows collected
}

const outIdx = process.argv.indexOf("--json");
if (outIdx > -1 && process.argv[outIdx + 1]) {
  writeFileSync(process.argv[outIdx + 1], JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
  console.log(`\nwrote ${process.argv[outIdx + 1]}`);
}
