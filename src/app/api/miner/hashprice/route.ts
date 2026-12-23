import { NextRequest, NextResponse } from "next/server";
import { getJson, getText, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — MINING_HASHPRICE_VERIFY_GENERAL (H2 mission: Mining & Power).
 *
 * The node's contract (GET /engine/v1/intents/MINING_HASHPRICE_VERIFY_GENERAL)
 * carries one REQUIRED request param, block_height (integer), and scores
 * hashprice_sats_per_ph_day (sats per PH/s per day, decimals 6) with
 * hashrate_eh_s defined as the IMPLIED network hashrate. The evaluations pin
 * heights — sometimes years in the past ("How lucrative was hashing at height
 * 807996 (2023-09-16)?") — and the node's request builder maps intent params
 * into the miner's free-text `query` (mapping: llm), so the pinned height
 * arrives inside the question text and must be recovered from it, not just
 * from the block_height/height params.
 *
 * Hashprice at height H = 144 blocks/day × (subsidy era of H + fees of block
 * H) ÷ (implied hashrate at H's difficulty = difficulty × 2^32 / 600). This is
 * exactly what the epoch of 2023-09-16 (6.25 BTC subsidy, ~370 EH/s implied)
 * needs and what a current question needs — one mechanism, no era assumptions.
 * The BTC/USD mirror is attached only for the current tip; a historical price
 * is never invented. Failed reads are upstream_error — nothing is guessed.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const BLOCKS_PER_DAY = 144; // 10-minute target
const HALVING_INTERVAL = 210_000;

/** 50 BTC in sats, halved every 210k blocks: 6.25 BTC era starts at 630000,
 *  3.125 BTC at 840000 — the 807996 evaluation question lives in the 6.25 era. */
function subsidySats(height: number): number {
  return Math.round(5_000_000_000 / 2 ** Math.floor(height / HALVING_INTERVAL));
}

interface WindowBlock {
  height?: number;
  difficulty?: number;
  reward?: number;
}

interface V1Block {
  difficulty?: number;
  reward?: number;
  extras?: { difficulty?: number; reward?: number };
}

interface HashpriceAnswer {
  available: boolean;
  verdict: "ok" | "upstream_error";
  block_height: number | null;
  asked_block_height: number | null;
  hashrate_eh_s: number | null;
  network_difficulty: number | null;
  avg_block_reward_sats: number | null;
  daily_network_reward_sats: number | null;
  hashprice_sats_per_ph_day: number | null;
  hashprice_sats_per_th_day: number | null;
  hashprice_usd_per_ph_day: number | null;
  btc_price_usd: number | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<HashpriceAnswer> & Pick<HashpriceAnswer, "verdict" | "confidence" | "reason">): HashpriceAnswer {
  const out: HashpriceAnswer = {
    available: false,
    block_height: null,
    asked_block_height: null,
    hashrate_eh_s: null,
    network_difficulty: null,
    avg_block_reward_sats: null,
    daily_network_reward_sats: null,
    hashprice_sats_per_ph_day: null,
    hashprice_sats_per_th_day: null,
    hashprice_usd_per_ph_day: null,
    btc_price_usd: null,
    source: "mempool.space block difficulty + rewards (keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

/** The node pins block_height as a structured param, but its request builder
 *  maps intent params into the miner's `query` free text (mapping: llm) — so
 *  the height must be recovered from the question itself ("at height 807996",
 *  "At block height 980984", "at block 876543") before falling back to current. */
export function extractAskedHeight(...sources: (string | null)[]): number | null {
  for (const s of sources) {
    if (!s) continue;
    const m =
      /\b(?:block\s*)?height\s*#?:?\s*(\d{3,9})\b/i.exec(s) ??
      /\bat\s+block\s*#?\s*(\d{3,9})\b/i.exec(s);
    const h = m ? Number(m[1]) : NaN;
    if (Number.isFinite(h) && h > 0 && h < 100_000_000) return h;
  }
  return null;
}

/** Difficulty and total reward (subsidy + fees) of one specific height, via
 *  mempool.space's windowed block lists first (they carry both fields) and the
 *  deterministic hash→v1-block path second (reward may sit top-level or in
 *  extras). Null when nothing height-specific was read — callers refuse to
 *  answer rather than substitute current values for a pinned past height. */
async function blockFactsAt(height: number): Promise<{ difficulty: number; reward: number | null } | null> {
  for (const url of [
    `https://mempool.space/api/blocks-start-height/${height}`,
    `https://mempool.space/api/blocks/${height}`,
    "https://mempool.space/api/blocks", // recent 15 — covers the tip
  ]) {
    try {
      const win = await getJson<WindowBlock[]>(url, 12_000);
      const blk = (Array.isArray(win) ? win : []).find((b) => b.height === height);
      if (typeof blk?.difficulty === "number" && blk.difficulty > 0) {
        const reward = typeof blk.reward === "number" && blk.reward > 0 ? blk.reward : null;
        return { difficulty: blk.difficulty, reward };
      }
    } catch {
      // window read failed or misses the height — try the next path
    }
  }
  try {
    const hash = (await getText(`https://mempool.space/api/block-height/${height}`, 12_000)).trim();
    if (/^[0-9a-f]{64}$/i.test(hash)) {
      const blk = await getJson<V1Block>(`https://mempool.space/api/v1/block/${hash}`, 12_000);
      const difficulty = typeof blk.difficulty === "number" ? blk.difficulty : Number(blk.extras?.difficulty);
      if (Number.isFinite(difficulty) && difficulty > 0) {
        const reward = [blk.reward, blk.extras?.reward].find((r) => typeof r === "number" && r > 0) as number | undefined;
        return { difficulty, reward: reward ?? null };
      }
    }
  } catch {
    // fall through to null
  }
  return null;
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const statedHeight = Number(param(url, ["block_height", "height"]));
  const paramHeight = Number.isFinite(statedHeight) && statedHeight > 0 ? statedHeight : null;
  const askedHeight = paramHeight ?? extractAskedHeight(query, statedHeight ? String(statedHeight) : null);

  try {
    const tipText = await getText("https://mempool.space/api/blocks/tip/height", 12_000);
    const tip = Number(tipText.trim());
    if (!Number.isFinite(tip) || tip <= 0) throw new Error("mempool.space returned no tip height");

    const isPinned = askedHeight !== null;
    const height = isPinned ? Math.min(askedHeight!, tip) : tip;

    const facts = await blockFactsAt(height);
    if (!facts) {
      throw new Error(isPinned
        ? `no difficulty/reward read for the pinned block ${height} — current values are never substituted for a past height`
        : "no tip-block difficulty read");
    }

    // Implied network hashrate (the contract's definition): difficulty × 2^32
    // over the 600-second target — not a moving average.
    const impliedHashrateHs = (facts.difficulty * 2 ** 32) / 600;
    const eh = impliedHashrateHs / 1e18;

    let rewardSats: number;
    let rewardBasis: string;
    if (isPinned) {
      rewardSats = facts.reward ?? subsidySats(height);
      rewardBasis = facts.reward !== null
        ? `total reward (subsidy + fees) of block ${height}`
        : `${(subsidySats(height) / 1e8).toFixed(3)} BTC block subsidy at height ${height} (per-block fees unavailable)`;
    } else {
      // Current question: average the fees the network actually paid recently,
      // falling back to the tip block's own reward.
      let avg: number | null = null;
      try {
        const blocks = await getJson<WindowBlock[]>("https://mempool.space/api/blocks", 12_000);
        const rewards = (Array.isArray(blocks) ? blocks : [])
          .map((b) => b.reward)
          .filter((r): r is number => typeof r === "number" && r > 0);
        if (rewards.length >= 3) avg = Math.round(rewards.reduce((a, r) => a + r, 0) / rewards.length);
      } catch {
        // tip-block reward stays the basis
      }
      rewardSats = avg ?? facts.reward ?? subsidySats(height);
      rewardBasis = avg !== null
        ? `average total reward (subsidy + fees) of the last blocks`
        : `total reward (subsidy + fees) of block ${height}`;
    }

    const dailySats = BLOCKS_PER_DAY * rewardSats;
    const satsPerPhDay = dailySats / (impliedHashrateHs / 1e15);
    const satsPerThDay = satsPerPhDay / 1_000;

    let btcUsd: number | null = null;
    if (!isPinned) {
      try {
        const prices = await getJson<{ USD?: number }>("https://mempool.space/api/v1/prices", 12_000);
        if (typeof prices.USD === "number" && prices.USD > 0) btcUsd = prices.USD;
      } catch {
        // dollar mirror omitted rather than priced from a stale feed
      }
    }
    const usdPerPhDay = btcUsd !== null ? (satsPerPhDay * btcUsd) / 1e8 : null;

    const fmtSats = (n: number) => Math.round(n).toLocaleString("en-US");
    const pinNote = isPinned ? (height !== askedHeight ? ` (asked ${askedHeight}, above the tip — computed at the tip)` : " (pinned by the request)") : "";
    const usdStr = usdPerPhDay !== null ? ` (≈ $${usdPerPhDay.toFixed(2)} at BTC $${Math.round(btcUsd!).toLocaleString("en-US")})` : "";
    const eraNote = isPinned ? `, subsidy era ${(subsidySats(height) / 1e8).toFixed(3)} BTC` : "";
    return NextResponse.json(
      answer({
        available: true,
        verdict: "ok",
        block_height: height,
        asked_block_height: askedHeight,
        hashrate_eh_s: roundNum(eh),
        network_difficulty: roundNum(facts.difficulty),
        avg_block_reward_sats: rewardSats,
        daily_network_reward_sats: dailySats,
        hashprice_sats_per_ph_day: roundNum(satsPerPhDay),
        hashprice_sats_per_th_day: roundNum(satsPerThDay),
        hashprice_usd_per_ph_day: usdPerPhDay !== null ? roundNum(usdPerPhDay) : null,
        btc_price_usd: btcUsd,
        confidence: isPinned ? 0.94 : 0.96,
        source: "mempool.space block difficulty + rewards (keyless)",
        reason: `Hashprice at block ${height}${pinNote}${eraNote}: ${fmtSats(satsPerPhDay)} sats per PH/s per day${usdStr} — ${BLOCKS_PER_DAY} blocks/day × ${fmtSats(rewardSats)} sats per block (${rewardBasis}) ÷ implied hashrate ${eh.toFixed(1)} EH/s (difficulty ${fmtSats(facts.difficulty)} × 2^32 / 600).`,
        answer: `At block ${height}, one PH/s of Bitcoin hashrate earned about ${fmtSats(satsPerPhDay)} sats per day${usdStr} — ${BLOCKS_PER_DAY} × ${fmtSats(rewardSats)} sats daily reward${eraNote} spread over the ${eh.toFixed(1)} EH/s hashrate implied by that block's difficulty.`,
      }),
      { headers: jsonHeaders(60, 300) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        asked_block_height: askedHeight,
        confidence: 0,
        reason: `Bitcoin network reads failed (${err instanceof Error ? err.message : String(err)}); no hashprice is invented.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
export const GET = minerRoute({ slug: "nightshift-hashprice", minerId: 0, intents: ["MINING_HASHPRICE_VERIFY_GENERAL"] }, handle);
