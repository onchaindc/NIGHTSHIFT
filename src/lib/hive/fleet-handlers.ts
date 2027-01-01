/**
 * In-process lookup of the deployment's own /api/miner/* GET handlers.
 *
 * The hive runner calls these handlers directly — the exact handler the
 * network calls, with its own caching, honest refusals and activity logging —
 * instead of a network round trip back through the preview tunnel. A route
 * directory with no handler returns null, and the runner falls back to HTTP
 * at the deployment origin.
 *
 * Server-only: this module imports the route modules.
 */

import type { NextRequest } from "next/server";

export type FleetHandler = (req: NextRequest) => Response | Promise<Response>;

type RouteModule = { GET?: FleetHandler };

export async function fleetHandler(dir: string): Promise<FleetHandler | null> {
  switch (dir) {
    case "academic": return (await import("@/app/api/miner/academic/route")).GET ?? null;
    case "asof": return (await import("@/app/api/miner/asof/route")).GET ?? null;
    case "asx": return (await import("@/app/api/miner/asx/route")).GET ?? null;
    case "counterparty": return (await import("@/app/api/miner/counterparty/route")).GET ?? null;
    case "crypto": return (await import("@/app/api/miner/crypto/route")).GET ?? null;
    case "cve": return (await import("@/app/api/miner/cve/route")).GET ?? null;
    case "dctel": return (await import("@/app/api/miner/dctel/route")).GET ?? null;
    case "dns": return (await import("@/app/api/miner/dns/route")).GET ?? null;
    case "domain": return (await import("@/app/api/miner/domain/route")).GET ?? null;
    case "emailsec": return (await import("@/app/api/miner/emailsec/route")).GET ?? null;
    case "event": return (await import("@/app/api/miner/event/route")).GET ?? null;
    case "filing": return (await import("@/app/api/miner/filing/route")).GET ?? null;
    case "fingerprint": return (await import("@/app/api/miner/fingerprint/route")).GET ?? null;
    case "fleet": return (await import("@/app/api/miner/fleet/route")).GET ?? null;
    case "forecast": return (await import("@/app/api/miner/forecast/route")).GET ?? null;
    case "fx": return (await import("@/app/api/miner/fx/route")).GET ?? null;
    case "fxconvert": return (await import("@/app/api/miner/fxconvert/route")).GET ?? null;
    case "gas": return (await import("@/app/api/miner/gas/route")).GET ?? null;
    case "grammar": return (await import("@/app/api/miner/grammar/route")).GET ?? null;
    case "gridpower": return (await import("@/app/api/miner/gridpower/route")).GET ?? null;
    case "hashprice": return (await import("@/app/api/miner/hashprice/route")).GET ?? null;
    case "ipgeo": return (await import("@/app/api/miner/ipgeo/route")).GET ?? null;
    case "lending": return (await import("@/app/api/miner/lending/route")).GET ?? null;
    case "liquidity": return (await import("@/app/api/miner/liquidity/route")).GET ?? null;
    case "macro": return (await import("@/app/api/miner/macro/route")).GET ?? null;
    case "marketdata": return (await import("@/app/api/miner/marketdata/route")).GET ?? null;
    case "netmonitor": return (await import("@/app/api/miner/netmonitor/route")).GET ?? null;
    case "newsmonitor": return (await import("@/app/api/miner/newsmonitor/route")).GET ?? null;
    case "onchain": return (await import("@/app/api/miner/onchain/route")).GET ?? null;
    case "package": return (await import("@/app/api/miner/package/route")).GET ?? null;
    case "patent": return (await import("@/app/api/miner/patent/route")).GET ?? null;
    case "portaudit": return (await import("@/app/api/miner/portaudit/route")).GET ?? null;
    case "recall": return (await import("@/app/api/miner/recall/route")).GET ?? null;
    case "registry": return (await import("@/app/api/miner/registry/route")).GET ?? null;
    case "rescan": return (await import("@/app/api/miner/rescan/route")).GET ?? null;
    case "research": return (await import("@/app/api/miner/research/route")).GET ?? null;
    case "review": return (await import("@/app/api/miner/review/route")).GET ?? null;
    case "sentiment": return (await import("@/app/api/miner/sentiment/route")).GET ?? null;
    case "site": return (await import("@/app/api/miner/site/route")).GET ?? null;
    case "sports": return (await import("@/app/api/miner/sports/route")).GET ?? null;
    case "ssl": return (await import("@/app/api/miner/ssl/route")).GET ?? null;
    case "stock": return (await import("@/app/api/miner/stock/route")).GET ?? null;
    case "storm": return (await import("@/app/api/miner/storm/route")).GET ?? null;
    case "tgn": return (await import("@/app/api/miner/tgn/route")).GET ?? null;
    case "threat": return (await import("@/app/api/miner/threat/route")).GET ?? null;
    case "transfer": return (await import("@/app/api/miner/transfer/route")).GET ?? null;
    case "tvl": return (await import("@/app/api/miner/tvl/route")).GET ?? null;
    case "validator": return (await import("@/app/api/miner/validator/route")).GET ?? null;
    case "verify": return (await import("@/app/api/miner/verify/route")).GET ?? null;
    case "vulntriage": return (await import("@/app/api/miner/vulntriage/route")).GET ?? null;
    case "wallet": return (await import("@/app/api/miner/wallet/route")).GET ?? null;
    case "weather": return (await import("@/app/api/miner/weather/route")).GET ?? null;
    case "wikiwatch": return (await import("@/app/api/miner/wikiwatch/route")).GET ?? null;
    case "yield": return (await import("@/app/api/miner/yield/route")).GET ?? null;
    default: return null;
  }
}
