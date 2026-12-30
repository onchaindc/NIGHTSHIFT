import { telegraphNodeUrl } from "@/lib/telegraph/client";
import { COUNTERPARTY_PRIMARY_MINER } from "@/lib/counterparty/intel";
import CounterpartyClient, {
  type CounterpartyGuarantees,
} from "@/components/counterparty/counterparty-client";

export const metadata = { title: "Counterparty intelligence" };
export const dynamic = "force-dynamic";

/**
 * Minds · Counterparty intelligence — the first specialist flow over the Terminal's rails.
 * The user names a company (and jurisdiction); the node's unpaid pre-flight
 * prices the CORPORATE_REGISTRY_LOOKUP_GENERAL ask — pinned only when
 * COUNTERPARTY_PRIMARY_MINER names a provider, otherwise routed by the node;
 * the wallet pays only after an explicit offer approval; and the answer shown
 * is the hash-committed one, split into verified facts, missing fields and
 * disagreements.
 */
export default function CounterpartyPage() {
  const guarantees: CounterpartyGuarantees = {
    intent: "CORPORATE_REGISTRY_LOOKUP_GENERAL",
    ...(COUNTERPARTY_PRIMARY_MINER ? { miner: COUNTERPARTY_PRIMARY_MINER } : {}),
    nodeUrl: telegraphNodeUrl(),
  };
  return <CounterpartyClient guarantees={guarantees} />;
}
