import {
  fetchIntents,
  fetchLiveOffer,
  fetchMiners,
  type LiveChallengeOffer,
  type NetworkIntent,
  type NetworkMiner,
} from "@/lib/explorer/network";
import {
  matchQuestionIntent,
  rankMinersForIntent,
  shortIntent,
  usdFromMicros,
  type RankedMiner,
} from "@/lib/overview/answer-board";
import type { RouteLookupResult, RouteMiner } from "@/lib/overview/route-types";

function firstSentence(value: string | undefined): string | null {
  if (!value) return null;
  const sentence = value.split(/(?<=\.)\s/)[0]?.trim();
  return sentence || null;
}

function toRouteMiner(row: RankedMiner): RouteMiner {
  return {
    name: row.miner.name,
    slug: row.miner.slug,
    score: row.score,
    rank: row.rank,
    epoch: row.epoch,
  };
}

/**
 * Check one question against the live catalog and offer. This is the same
 * read the page shows: question type, live price, best-scored miner and other
 * miners. It never calls a miner and never charges; all three reads are free
 * node discovery endpoints.
 */
export async function lookupRoute(question: string): Promise<RouteLookupResult> {
  const query = question.trim().slice(0, 300);
  const [minersResult, intentsResult, offerResult] = await Promise.all([
    fetchMiners(),
    fetchIntents(),
    fetchLiveOffer(),
  ]);

  const miners: NetworkMiner[] | null = minersResult.status === "ok" ? minersResult.payload : null;
  const intents: NetworkIntent[] | null = intentsResult.status === "ok" ? intentsResult.payload : null;
  const offer: LiveChallengeOffer | null = offerResult.status === "ok" ? offerResult.payload : null;
  const livePrice = offer ? usdFromMicros(Number(offer.amount)) : null;

  const found = query && intents ? matchQuestionIntent(query, intents) : null;
  const intentName = found ? (found.intent.intent_name ?? found.intent.intent_id) : null;
  const ranked = intentName && miners ? rankMinersForIntent(miners, intentName) : [];
  const top = ranked[0] ?? null;

  return {
    query,
    intentsAvailable: intents !== null,
    minersAvailable: miners !== null,
    price: livePrice ?? usdFromMicros(top?.miner.min_price_usdc),
    match:
      found && intentName
        ? {
            intent: intentName,
            label: shortIntent(intentName),
            how: found.how,
            description: firstSentence(found.intent.description),
            minerCount: found.intent.miner_count ?? ranked.length,
          }
        : null,
    topMiner: top ? toRouteMiner(top) : null,
    otherMiners: ranked.slice(1, 4).map(toRouteMiner),
    generatedAt: new Date().toISOString(),
  };
}
