#!/usr/bin/env node
/**
 * NIGHTSHIFT · External-agent purchase walkthrough (#57) with Praman Desk
 * cross-verification (#55).
 *
 * This script is an INDEPENDENT application: it talks to the Telegraph node
 * and to the Praman Desk verifier directly — no NIGHTSHIFT server code sits
 * in the purchase path. It demonstrates, end to end and reproducibly:
 *
 *   1. DISCOVER       the specialist Minds on the node catalog (the
 *                     NIGHTSHIFT miners) and their latest scores — exactly
 *                     what an outside application sees.
 *   2. RESOLVE        the exact GLEIF legal identity BEFORE anything is paid
 *                     (free; the same free-before-paid discipline the app uses).
 *   3. PROBE          the node's canonical router ask and capture the live
 *                     x402 challenge (402 + PAYMENT-REQUIRED) — the price an
 *                     outside app would approve. Nothing is signed here.
 *   4. PAY + ANSWER   (optional) settle the exact challenge with the standard
 *                     x402 client library when TELEGRAPH_EVM_PRIVATE_KEY is in
 *                     the environment, then print the answer and receipt.
 *                     Guarded by WALKTHROUGH_MAX_CENTS (default 3 cents).
 *   5. CROSS-VERIFY   forward the claims to Praman Desk's keyless verifier
 *                     (Telegraph miner #6314) and show its verdict verbatim.
 *
 * Usage:
 *   node scripts/external-agent-walkthrough.mjs ["Company Name"] ["US"]
 *   TELEGRAPH_EVM_PRIVATE_KEY=0x... node scripts/external-agent-walkthrough.mjs
 *
 * A default run (no key) executes stages 1-3 and 5 and spends NOTHING.
 * The paid leg needs Node 20+ and the repo's node_modules (it dynamically
 * imports the standard x402 client, @x402/fetch + @x402/evm + viem — the same
 * libraries any external x402 purchaser would use).
 */

const NODE = (process.env.TELEGRAPH_NODE_URL || "https://devnode.telegraphprotocol.com").replace(/\/+$/, "");
const PRAMAN = (process.env.PRAMAN_DESK_BASE_URL || "https://praman-desk.vercel.app").replace(/\/+$/, "");
const COMPANY = process.argv[2] || "Siemens AG";
const JURISDICTION = process.argv[3] || "DE";
const MAX_CENTS = Number(process.env.WALKTHROUGH_MAX_CENTS ?? 3);
const INTENT = "CORPORATE_REGISTRY_LOOKUP_GENERAL";
const PINNED_PATH = "/engine/v1/ask/zk-corp-atlas";

const banner = (n, title) => console.log(`\n━━━ Stage ${n} · ${title} ━━━`);

async function getJson(url, timeoutMs = 30_000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  if (!res.ok) throw new Error(`GET ${url} → HTTP ${res.status}`);
  return res.json();
}

async function main() {
  console.log(`External-agent walkthrough · company="${COMPANY}" jurisdiction="${JURISDICTION}"`);
  console.log(`node: ${NODE} · verifier: ${PRAMAN} · paid-leg spend cap: ${MAX_CENTS} cents`);

  /* ── Stage 1 · DISCOVER ──────────────────────────────────────────────── */
  banner(1, "DISCOVER specialist Minds on the node catalog");
  const catalog = await getJson(`${NODE}/api/miners`);
  const miners = Array.isArray(catalog) ? catalog : catalog.miners ?? catalog.items ?? [];
  const ours = miners.filter((m) => String(m.slug || "").startsWith("nightshift-"));
  console.log(`node catalog: ${miners.length} miners total, ${ours.length} NIGHTSHIFT specialist Minds:`);
  for (const m of ours) {
    const scores = (m.scores ?? []).filter((s) => s && s.scored_at).sort((a, b) => String(b.scored_at).localeCompare(String(a.scored_at)));
    const latest = scores[0];
    console.log(
      `  #${m.id} ${m.slug} · ${m.activation_status} · served ${m.total_requests_served ?? 0}` +
        (latest ? ` · latest ${latest.intent_id} score ${latest.score} (rank ${latest.rank}, epoch ${latest.epoch_id})` : " · not scored yet"),
    );
  }

  /* ── Stage 2 · RESOLVE legal identity (free, before anything is paid) ── */
  banner(2, "RESOLVE the exact GLEIF legal identity (free)");
  const country = /^[A-Za-z]{2}$/.test(JURISDICTION)
    ? `&filter%5Bentity.legalAddress.country%5D=${encodeURIComponent(JURISDICTION.toUpperCase())}`
    : "";
  const gleifUrl = `https://api.gleif.org/api/v1/lei-records?filter%5Bentity.legalName%5D=${encodeURIComponent(COMPANY)}${country}&page%5Bsize%5D=10`;
  const gleif = await fetch(gleifUrl, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
  let canonical = COMPANY;
  let lei = null;
  let status = null;
  if (gleif.ok) {
    const data = (await gleif.json().catch(() => null))?.data ?? [];
    const hits = data
      .map((r) => r.attributes)
      .filter(Boolean)
      .map((a) => ({ lei: a.lei, name: a.entity?.legalName?.name, status: a.entity?.status, country: a.entity?.legalAddress?.country }));
    const exact = hits.find((h) => h.name?.toUpperCase() === COMPANY.toUpperCase());
    const pick = exact ?? (hits.length === 1 ? hits[0] : null);
    if (pick) {
      canonical = pick.name ?? COMPANY;
      lei = pick.lei ?? null;
      status = pick.status ?? null;
    }
    console.log(`GLEIF: ${hits.length} record(s); resolved → "${canonical}"${lei ? ` · LEI ${lei}` : ""}${status ? ` · ${status}` : ""}`);
  } else {
    console.log(`GLEIF unavailable (HTTP ${gleif.status}) — sending the name as typed (identity resolution is best-effort and never blocks).`);
  }

  /* ── Stage 3 · PROBE the node's canonical ask (free; nothing signed) ─── */
  banner(3, "PROBE the router ask and capture the live x402 challenge");
  const body = { intent: INTENT, params: { company: canonical, ...(JURISDICTION ? { jurisdiction: JURISDICTION } : {}) } };
  const probeRes = await fetch(`${NODE}${PINNED_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (probeRes.status !== 402) {
    const text = await probeRes.text().catch(() => "");
    console.log(`node answered HTTP ${probeRes.status} (no challenge): ${text.slice(0, 300)}`);
    console.log("Stopping here — stages 4/5 continue only from a live challenge. Cross-verification below still runs.");
  } else {
    const header = probeRes.headers.get("payment-required");
    const challenge = header ? JSON.parse(Buffer.from(header, "base64").toString("utf8")) : null;
    const accepts = challenge?.accepts ?? [];
    console.log(`live x402 challenge captured (x402Version ${challenge?.x402Version}); the outside app is offered:`);
    for (const a of accepts) {
      console.log(`  · ${a.scheme} on ${a.network}${a.amount ? ` · ${a.amount} atomic` : a.price ? ` · ${a.price}` : ""}${a.asset ? ` · asset ${a.asset}` : ""}${a.payTo ? ` · payTo ${a.payTo}` : ""}`);
    }
    const exact = accepts.find((a) => a.scheme === "exact" && String(a.network || "").startsWith("eip155:") && a.asset && a.payTo && /^\d+$/.test(String(a.amount)));
    if (exact) {
      const cents = Number(exact.amount) / 10000;
      console.log(`priceable exact-EVM offer: ${cents} USDC cents (${exact.network}).`);

      /* ── Stage 4 · PAY + ANSWER (only with a funded key in the env) ─── */
      if (process.env.TELEGRAPH_EVM_PRIVATE_KEY) {
        if (cents > MAX_CENTS) {
          console.log(`stage 4 SKIPPED: offer ${cents}c exceeds WALKTHROUGH_MAX_CENTS=${MAX_CENTS}c. Nothing was signed or spent.`);
        } else {
          banner(4, "PAY the exact challenge with the standard x402 client and read the answer");
          try {
            const { x402Client, wrapFetchWithPayment } = await import("@x402/fetch");
            const { ExactEvmScheme } = await import("@x402/evm");
            const { privateKeyToAccount } = await import("viem/accounts");
            const account = privateKeyToAccount(process.env.TELEGRAPH_EVM_PRIVATE_KEY);
            const network = exact.network;
            const client = x402Client.fromConfig({
              schemes: [{ network, client: new ExactEvmScheme(account) }],
              spendControls: { allowedAssets: [{ network, asset: exact.asset }] },
            });
            const paidFetch = wrapFetchWithPayment(fetch, client);
            const paidRes = await paidFetch(`${NODE}${PINNED_PATH}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
              signal: AbortSignal.timeout(60_000),
            });
            const answer = await paidRes.json().catch(() => null);
            console.log(`paid ask → HTTP ${paidRes.status}`);
            if (answer) {
              console.log(`miner: ${answer.miner_name ?? answer.miner_id ?? "?"} · cost_usd: ${answer.cost_usd ?? "?"} · signal: ${answer.signal_hash ?? "none"}`);
              console.log(`result: ${JSON.stringify(answer.result ?? answer).slice(0, 600)}`);
            }
            const receiptHeader = paidRes.headers.get("x-telegraph-receipt");
            if (receiptHeader) {
              const receipt = JSON.parse(Buffer.from(receiptHeader, "base64").toString("utf8"));
              console.log(`receipt: hash ${receipt.receipt_hash} · rail ${receipt.rail} · amount ${receipt.amount_uusdc} uusdc · epoch ${receipt.epoch_id} · settlement ${receipt.settlement}`);
            }
            if (answer?.result && typeof answer.result === "object") {
              const r = answer.result;
              body.__paidAnswer = r;
            }
          } catch (err) {
            console.log(`paid leg failed (nothing fabricated): ${err instanceof Error ? err.message.slice(0, 300) : err}`);
          }
        }
      } else {
        console.log("stage 4 SKIPPED: TELEGRAPH_EVM_PRIVATE_KEY not set — a default run spends nothing.");
        console.log("to run the paid leg: TELEGRAPH_EVM_PRIVATE_KEY=0x... node scripts/external-agent-walkthrough.mjs");
      }
    } else {
      console.log("no priceable exact-EVM option in this challenge — nothing can be signed against it (fails closed).");
    }
  }

  /* ── Stage 5 · CROSS-VERIFY with Praman Desk (keyless, free) ────────── */
  banner(5, "CROSS-VERIFY the claims with Praman Desk (miner #6314)");
  const claims = [
    `The legal entity "${canonical}" is registered with${lei ? ` LEI ${lei}` : " no LEI resolved"}${status ? ` and its GLEIF status is ${status}` : ""}.`,
  ];
  if (body.__paidAnswer) {
    const r = body.__paidAnswer;
    for (const key of ["legal_name", "lei", "active", "jurisdiction", "register"]) {
      if (r[key] !== undefined && r[key] !== null) claims.push(`The purchased answer states ${key}: ${typeof r[key] === "object" ? JSON.stringify(r[key]) : r[key]}.`);
    }
  }
  const question = `Is the legal entity "${canonical}"${lei ? ` (LEI ${lei})` : ""} correctly described in the following claims?`;
  const pramanRes = await fetch(`${PRAMAN}/api/agent/verify-output`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, answer: claims.join(" "), evidence: lei ? [{ source: "GLEIF", url: gleifUrl }] : [] }),
    signal: AbortSignal.timeout(30_000),
  });
  const praman = await pramanRes.json().catch(() => null);
  if (pramanRes.ok && praman) {
    console.log(`verdict: ${praman.verdict} · approved: ${praman.approved}`);
    console.log(`counts: verified ${praman.counts?.verified} · contradicted ${praman.counts?.contradicted} · missingEvidence ${praman.counts?.missingEvidence}`);
    console.log(`bundle seal: ${praman.sha256Seal} (the verifier's bundle seal, not a hash of the input)`);
    console.log(`summary: ${praman.summary ?? praman.reason ?? "—"}`);
  } else {
    console.log(`cross-verify failed (HTTP ${pramanRes.status}) — nothing fabricated.`);
  }

  console.log("\nWalkthrough complete. Free stages spent $0.000; the paid leg (when enabled) settles exactly the challenged amount.");
}

main().catch((err) => {
  console.error(`walkthrough aborted: ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
});
