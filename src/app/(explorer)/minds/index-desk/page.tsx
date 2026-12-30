import { telegraphNodeUrl } from "@/lib/telegraph/client";
import {
  INDEX_FILINGS_MINER,
  INDEX_HOLDERS_MINER,
  INDEX_LIQUIDITY_MINER,
  INDEX_PRICE_MINER,
  INDEX_REGISTRY_MINER,
  INDEX_SUPPLY_MINER,
} from "@/lib/indexdesk/intel";
import IndexDeskClient, { type IndexDeskGuarantees } from "@/components/indexdesk/index-desk-client";

export const metadata = { title: "Index Reconstitution Desk" };
export const dynamic = "force-dynamic";

/**
 * Minds · Index Reconstitution Desk — the first specialist Mind over the
 * network's market-data intents. The user declares an index universe and its
 * methodology; every askable dimension of every asset is probed for free
 * (live pricing), paid asks run only after the human approval gate, and the
 * proposal is deterministic — weights, exclusions, evidence and the
 * missing-dimension ledger are all reproducible from the recorded signals.
 */
export default function IndexDeskPage() {
  // The coverage table names the miner each dimension is actually routed to:
  // a pinned slug only when INDEX_*_MINER names one, otherwise the node's
  // router. The previous table listed withdrawn pins as if they still served.
  const routed = (miner: string | undefined) => miner ?? "automatic routing";
  const guarantees: IndexDeskGuarantees = {
    nodeUrl: telegraphNodeUrl(),
    coverage: [
      { dimension: "Issuer registry record", intent: "CORPORATE_REGISTRY_LOOKUP_GENERAL", miner: routed(INDEX_REGISTRY_MINER), price: "$0.01 / ask" },
      { dimension: "USD price", intent: "CRYPTO_PRICE_USD", miner: routed(INDEX_PRICE_MINER), price: "$0.01 / ask" },
      { dimension: "Total supply", intent: "TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL", miner: routed(INDEX_SUPPLY_MINER), price: "$0.01 / ask" },
      { dimension: "DEX pool liquidity", intent: "LIQUIDITY_DEPTH_VERIFY_GENERAL", miner: routed(INDEX_LIQUIDITY_MINER), price: "$0.01 / ask" },
      { dimension: "Holder count", intent: "TOKEN_HOLDER_COUNT_GENERAL", miner: routed(INDEX_HOLDERS_MINER), price: "$0.01 / ask" },
      { dimension: "Regulatory filings (12m)", intent: "REGULATORY_FILING_MONITOR_GENERAL", miner: routed(INDEX_FILINGS_MINER), price: "$0.01 / ask" },
    ],
    notCovered: [
      "Circulating float — no network intent; declared inputs only",
      "Trading volumes — no network intent; declared inputs only",
    ],
  };
  return <IndexDeskClient guarantees={guarantees} />;
}
