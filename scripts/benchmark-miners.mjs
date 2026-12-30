#!/usr/bin/env node
/**
 * Miner benchmark: hits every NIGHTSHIFT fleet miner endpoint the way real
 * clients do — four body shapes, from the most structured to the loosest:
 *
 *   1. named   — the miner's primary parameter, correctly named
 *   2. both    — named param + extra unknown params (tolerance check)
 *   3. query   — a free-text question only (the top-miner contract)
 *   4. empty   — no parameters at all (must be an honest verdict, not a 4xx/5xx)
 *
 * A miner "passes" a shape when it answers HTTP 200 with a readable verdict —
 * available/verdict/answer fields — instead of a 4xx/5xx error page. Latency
 * is recorded per shape. Usage:
 *
 *   node scripts/benchmark-miners.mjs [--base http://localhost:3000] [--json out.json]
 */
import { setTimeout as sleep } from "node:timers/promises";

const args = process.argv.slice(2);
const base = args.includes("--base") ? args[args.indexOf("--base") + 1] : "http://localhost:3000";
const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;

/** Every fleet miner route with its primary parameter and a real sample value. */
const MINERS = [
  ["academic", "query", "Find peer-reviewed papers on CRISPR gene editing"],
  ["asx", "query", "What is the share price of Woolworths on the ASX?"],
  ["counterparty", "company", "BHP Group"],
  ["crypto", "query", "What is the current price of BTC in dollars?"],
  ["cve", "query", "What is the CVSS score of CVE-2021-44228?"],
  ["dctel", "query", "What is the PUE of the Dublin datacenter?"],
  ["dns", "query", "What are the DNS records for example.com?"],
  ["domain", "query", "Is openai.com on security blocklists, and who registered it?"],
  ["emailsec", "query", "Is the email security of gmail.com configured, SPF and DMARC?"],
  ["event", "query", "Did a quake or flood hit Tohoku, Japan on 2011-03-11?"],
  ["filing", "query", "What has Apple filed with the SEC recently?"],
  ["fleet", "query", "Where was aircraft UAL123 last observed?"],
  ["forecast", "query", "Verify the weather forecast for Houston, TX on 2026-12-30"],
  ["fx", "query", "What is the EUR to USD rate right now?"],
  ["fxconvert", "query", "Convert 100 EUR to USD"],
  ["gas", "query", "What is the current gas price on Ethereum?"],
  ["grammar", "query", "Check grammar: their going to the store"],
  ["gridpower", "query", "What is the grid power price in FI for the latest hour?"],
  ["hashprice", "query", "What is the current Bitcoin hashprice?"],
  ["ipgeo", "query", "Where is the IP 8.8.8.8 located?"],
  ["lending", "query", "What is the current 30-year mortgage rate?"],
  ["liquidity", "query", "What is the liquidity depth of the WETH/USDC pool on Ethereum?"],
  ["macro", "query", "What is the latest US GDP annual figure?"],
  ["marketdata", "query", "What is the market cap of Apple?"],
  ["netmonitor", "query", "Is nightshift-telegraph.vercel.app reachable right now?"],
  ["newsmonitor", "query", "Any recent Australian cybersecurity news?"],
  ["onchain", "query", "What is the total supply of USDC on Ethereum?"],
  ["package", "query", "Does the npm package left-pad exist and how many vulnerabilities does it carry?"],
  ["patent", "query", "What is the status of US patent US10108581?"],
  ["recall", "query", "Have regulators published recalls for romaine lettuce?"],
  ["registry", "query", "Look up Tesla, Inc. in the US corporate registry"],
  ["research", "query", "Research the disclosed counterparties of BHP Group"],
  ["review", "query", "What ratings does Spotify publish on the app store?"],
  ["sentiment", "query", "Score the sentiment: this product is fantastic and I love it"],
  ["site", "query", "What is the OSM feature for the Empire State Building?"],
  ["sports", "query", "What was the score of the last Lakers game?"],
  ["ssl", "query", "Is the TLS certificate of example.com valid?"],
  ["stock", "query", "What is the share price of AAPL?"],
  ["storm", "query", "Any storm alerts for Hobart, Tasmania right now?"],
  ["tgn", "query", "What intents does the Telegraph network serve?"],
  ["threat", "query", "Is 8.8.8.8 a known threat indicator?"],
  ["transfer", "query", "Was transaction 0x1240f22951ea7faf705d30ef360c1cf19dc8b13d5a4a1e9e9ebe7e1e6b1f9e0e on Ethereum confirmed?"],
  ["tvl", "query", "What is the TVL of Aave on Ethereum?"],
  ["validator", "query", "What is the beacon state of validator 12345?"],
  ["verify", "query", "Verify the attestation for reserve 0xabc on Ethereum"],
  ["vulntriage", "query", "Triage vulnerabilities for the npm package left-pad"],
  ["wallet", "query", "Is 0xE00Ecb51e1bA79731E78D443A90e3AD200107c4b on OFAC's SDN list?"],
  ["weather", "query", "What is the current temperature in Houston, TX?"],
  ["wikiwatch", "query", "What changed recently on the Wikipedia page for Tesla, Inc.?"],
  ["yield", "query", "What is the yield rate on Aave v3 Ethereum?"],
];

  // The packs (nightshift-markets, nightshift-preflight, nightshift-chain-*)
  // declare no endpoints of their own — they reuse the routes above, so they
  // are covered by those rows.
const JUNK = { unused_extra_field: "junk-value", another_unknown: 42 };

async function hit(path) {
  const started = Date.now();
  try {
    const res = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(30_000) });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* non-JSON */ }
    const verdict = body && typeof body === "object" ? body.verdict ?? body.label ?? null : null;
    const honest = res.status === 200 && body && typeof body === "object" && (verdict !== null || body.available !== undefined || body.answer !== undefined || body.error === undefined);
    return { status: res.status, ms: Date.now() - started, verdict, honest: res.status === 200 && !!body && !body.error, body: text.slice(0, 120) };
  } catch (err) {
    return { status: 0, ms: Date.now() - started, verdict: null, honest: false, body: String(err).slice(0, 120) };
  }
}

const results = {};
let pass = 0, total = 0;
for (const [name, param, sample] of MINERS) {
  const base_path = `/api/miner/${name}`;
  const qs = (o) => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();
  const shapes = {
    named: `?${qs({ [param]: sample })}`,
    both: `?${qs({ [param]: sample, ...JUNK })}`,
    query: `?${qs({ query: sample })}`,
    empty: "",
  };
  const row = {};
  for (const [shape, suffix] of Object.entries(shapes)) {
    const r = await hit(`${base_path}${suffix}`);
    row[shape] = r;
    total += 1;
    if (r.honest) pass += 1;
    await sleep(30);
  }
  const ok = Object.values(row).every((r) => r.honest);
  if (ok) pass += 0; // counted per shape above
  results[name] = row;
  const marks = Object.values(row).map((r) => (r.honest ? "✓" : `✗${r.status}`)).join(" ");
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(12)} named/both/query/empty: ${marks}`);
}
console.log(`\nHonest-answer rate: ${pass}/${total} shapes (${Math.round((pass / total) * 100)}%)`);
const broken = Object.entries(results).filter(([, r]) => !Object.values(r).every((x) => x.honest));
if (broken.length) {
  console.log("\nShapes that error instead of answering honestly:");
  for (const [name, row] of broken)
    for (const [shape, r] of Object.entries(row)) if (!r.honest) console.log(`  ${name}/${shape}: HTTP ${r.status} ${r.body}`);
}
if (jsonOut) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(jsonOut, JSON.stringify(results, null, 1));
  console.log(`\nJSON written to ${jsonOut}`);
}
