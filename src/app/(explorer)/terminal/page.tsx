import { fetchIntents } from "@/lib/explorer/network";
import { resolveMinerPin } from "@/lib/miner-activity";
import { telegraphNodeUrl } from "@/lib/telegraph/client";
import { prefillParams } from "@/lib/terminal/prefill";
import TerminalClient, { type TerminalIntentSummary } from "@/components/terminal/terminal-client";

export const metadata = { title: "Terminal" };
export const dynamic = "force-dynamic";

/**
 * The interactive Terminal (Phase 2). The node's intent registry supplies the
 * guided compose picker; the payment flow itself runs through the terminal
 * API routes, which never sign anything without an explicit, offer-pinned
 * user approval.
 */
export default async function TerminalPage({
  searchParams,
}: {
  searchParams: Promise<{ intent?: string; miner?: string; q?: string }>;
}) {
  const { intent, miner, q } = await searchParams;
  const fetched = await fetchIntents();
  const intents: TerminalIntentSummary[] =
    fetched.status === "ok"
      ? fetched.payload
          .filter((i) => i.intent_name)
          .map((i) => ({
            intent: i.intent_name!,
            minerCount: i.miner_count,
            description: (i.description ?? "").slice(0, 240),
          }))
      : [];
  // A failed registry read used to look identical to an empty one — the
  // guided picker rendered "Search 0 intents…" with no explanation and no
  // way forward. The client now knows the difference and says so.
  const intentsUnavailable = fetched.status !== "ok";
  const initialIntent = intent?.toUpperCase();
  const initialQuery = q?.slice(0, 500);
  const initialParams = initialIntent && initialQuery ? prefillParams(initialIntent, initialQuery) : undefined;

  return (
    <TerminalClient
      intents={intents}
      intentsUnavailable={intentsUnavailable}
      initialIntent={initialIntent}
      initialMiner={miner ? resolveMinerPin(miner) : undefined}
      initialQuery={initialQuery}
      initialParams={initialParams}
      nodeUrl={telegraphNodeUrl()}
    />
  );
}
