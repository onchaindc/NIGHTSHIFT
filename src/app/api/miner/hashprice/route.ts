import { NextRequest, NextResponse } from "next/server";
import { getJson, getText, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — MINING_HASHPRICE_VERIFY_GENERAL (H2 mission: Mining & Power).
 *
 * "What is Bitcoin hashprice per PH/s per day at current difficulty and fee
 * levels?" — computed from the chain itself, keyless via mempool.space: the
 * network hashrate and difficulty come from the 1-month mining window, the
 * per-block reward (subsidy + fees, averaged over the blocks the node lists)
 * comes from the block list, and the BTC/USD price mirrors it into dollars.
 * Hashprice is the expected daily revenue of one PH/s: the whole network
 * earns the daily reward, so one PH/s earns it pro-rated by its share of the
 * hashrate. Every number is measured or derived — nothing is quoted from a
 * feed that could go stale, and a failed read returns upstream_error.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const BLOCKS_PER_DAY = 144; // 10-minute target
const SUBSIDY_SATS = 312_500_000; // 3.125 BTC per block since the 2024 halving

interface MiningWindow {
  currentHashrate?: number;
  currentNetworkDifficulty?: number;
  currentDifficulty?: number;
}

interface PoolBlock {
  id?: number;
  reward?: number;
}

interface PriceFeed {
  USD?: number;
  time?: number;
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
    source: "mempool.space mining window + block rewards + prices (keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const statedHeight = Number(param(url, ["block_height", "height"]));
  const askedHeight = Number.isFinite(statedHeight) && statedHeight > 0 ? statedHeight : null;

  try {
    const tipText = await getText("https://mempool.space/api/blocks/tip/height", 12_000);
    const tip = Number(tipText.trim());
    if (!Number.isFinite(tip) || tip <= 0) throw new Error("mempool.space returned no tip height");

    const win = await getJson<MiningWindow>("https://mempool.space/api/v1/mining/hashrate/1m", 12_000);
    const hashrate = typeof win.currentHashrate === "number" ? win.currentHashrate : null;
    const difficulty =
      typeof win.currentNetworkDifficulty === "number"
        ? win.currentNetworkDifficulty
        : typeof win.currentDifficulty === "number"
          ? win.currentDifficulty
          : null;
    if (hashrate === null || hashrate <= 0) throw new Error("no live network hashrate");

    // Per-block reward (subsidy + fees) averaged over the most recent blocks
    // the node lists — the fees leg of hashprice comes from real blocks.
    let avgReward = SUBSIDY_SATS;
    let rewardBasis = "3.125 BTC subsidy only (recent-block rewards unavailable)";
    try {
      const blocks = await getJson<PoolBlock[]>("https://mempool.space/api/blocks", 12_000);
      const rewards = (Array.isArray(blocks) ? blocks : [])
        .map((b) => b.reward)
        .filter((r): r is number => typeof r === "number" && r > 0);
      if (rewards.length >= 3) {
        avgReward = Math.round(rewards.reduce((a, r) => a + r, 0) / rewards.length);
        rewardBasis = `average total reward (subsidy + fees) of the last ${rewards.length} blocks`;
      }
    } catch {
      // subsidy-only fallback stays honest via rewardBasis
    }

    let btcUsd: number | null = null;
    try {
      const prices = await getJson<PriceFeed>("https://mempool.space/api/v1/prices", 12_000);
      if (typeof prices.USD === "number" && prices.USD > 0) btcUsd = prices.USD;
    } catch {
      // dollar mirror omitted rather than priced from a stale feed
    }

    const dailySats = BLOCKS_PER_DAY * avgReward;
    const satsPerPhDay = dailySats / (hashrate / 1e15);
    const usdPerPhDay = btcUsd !== null ? (satsPerPhDay * btcUsd) / 1e8 : null;

    const fmtSats = (n: number) => Math.round(n).toLocaleString("en-US");
    const eh = hashrate / 1e18;
    const usdStr =
      usdPerPhDay !== null
        ? ` (≈ $${usdPerPhDay.toFixed(2)} at BTC $${Math.round(btcUsd!).toLocaleString("en-US")})`
        : "";
    return NextResponse.json(
      answer({
        available: true,
        verdict: "ok",
        block_height: tip,
        asked_block_height: askedHeight,
        hashrate_eh_s: roundNum(eh),
        network_difficulty: difficulty !== null ? roundNum(difficulty) : null,
        avg_block_reward_sats: avgReward,
        daily_network_reward_sats: dailySats,
        hashprice_sats_per_ph_day: roundNum(satsPerPhDay),
        hashprice_sats_per_th_day: roundNum(satsPerPhDay / 1_000),
        hashprice_usd_per_ph_day: usdPerPhDay !== null ? roundNum(usdPerPhDay) : null,
        btc_price_usd: btcUsd,
        confidence: 0.96,
        reason: `Hashprice ${fmtSats(satsPerPhDay)} sats per PH/s per day${usdStr} — ${BLOCKS_PER_DAY} blocks/day × ${fmtSats(avgReward)} sats per block (${rewardBasis}) spread over the ${eh.toFixed(1)} EH/s network at block ${tip}.`,
        answer: `One PH/s of Bitcoin hashrate currently earns about ${fmtSats(satsPerPhDay)} sats per day${usdStr}, computed live from the ${fmtSats(avgReward)}-sat average block reward and the ${eh.toFixed(1)} EH/s network hashrate at block ${tip}.`,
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
