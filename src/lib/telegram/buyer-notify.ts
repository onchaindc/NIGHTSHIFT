/**
 * Buyer-side Telegram notifications — the ACP job lifecycle reaching the
 * buyer's phone. The web desk polls; a phone that closed the tab hears
 * nothing. When the buyer's wallet is linked to Telegram, the moments that
 * matter (funding seen on-chain, the paid run released, the deliverable
 * submitted, the escrow settled, a failure) arrive as short messages with a
 * deep link back to the desk.
 *
 * Best-effort by contract: notification failures are logged and swallowed —
 * a failed message must never perturb the job pipeline. Nothing is sent
 * unless the buyer linked their account themselves (see linking.ts), and the
 * sender reuses the bot adapter's retrying gateway. Phase transitions are
 * tracked per job so a repeated updateJob with the same status cannot spam.
 */

import { persistence } from "@/lib/storage";
import type { AcpJobStatus } from "@/lib/acp/types";
import { sendViaDefault } from "./adapter";
import { telegramUserIdForAddress } from "./linking";

const NOTIFY_STATE_NAME = "ns-telegram-buyer-notify";

/** The statuses worth waking a buyer's phone for. */
const NOTIFY_STATUSES: ReadonlySet<AcpJobStatus> = new Set<AcpJobStatus>([
  "funded",
  "executing",
  "delivered",
  "completed",
  "failed",
]);

interface NotifyState {
  [jobKey: string]: { status: AcpJobStatus; at: string };
}

const STATUS_LABEL: Record<AcpJobStatus, string> = {
  received: "received",
  validated: "validated",
  accepted: "accepted",
  awaiting_approval: "awaiting approval",
  funded: "funding confirmed on-chain",
  pre_flight: "running the free pre-flight",
  executing: "the investigation is executing",
  delivered: "the deliverable was submitted",
  rejected: "rejected",
  expired: "expired",
  completed: "completed and settled",
  failed: "failed",
  rejected_intake: "refused at intake",
};

/**
 * Notify the buyer of a status transition on their ACP job. Fire-and-forget:
 * callers `void` it from request paths and pipeline hot loops. Returns when
 * the attempt settled (for tests, which inject `send`).
 */
export async function notifyBuyerJobStatus(
  input: { clientAddress: string | null | undefined; jobKey: string; jobId: string; status: AcpJobStatus; detail: string },
  send: (chatId: string | number, text: string) => Promise<void> = sendViaDefault,
): Promise<void> {
  if (!input.clientAddress || !NOTIFY_STATUSES.has(input.status)) return;
  if (!process.env.TELEGRAM_BOT_TOKEN) return; // fail quiet: no bot, no notifications

  const state = (await persistence().readNamed<NotifyState>(NOTIFY_STATE_NAME)) ?? {};
  const previous = state[input.jobKey];
  if (previous && previous.status === input.status) return; // same phase re-announced — stay silent
  const next: NotifyState = { ...state, [input.jobKey]: { status: input.status, at: new Date().toISOString() } };
  await persistence().writeNamed(NOTIFY_STATE_NAME, next); // recorded BEFORE sending: at-most-once

  const userId = await telegramUserIdForAddress(input.clientAddress);
  if (!userId) return; // this buyer has not linked Telegram — nothing to reach

  const base = (process.env.NIGHTSHIFT_PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  const lines = [`ACP job ${input.jobId}: ${STATUS_LABEL[input.status]}`];
  if (input.detail) lines.push(input.detail.slice(0, 300));
  if (base) lines.push("", `${base}/buyer`);
  try {
    await send(userId, lines.join("\n"));
  } catch (err) {
    console.error("telegram buyer notification failed:", err instanceof Error ? err.message : err);
  }
}

/** Test helper: clears the deduplication state. */
export async function resetBuyerNotifyForTests(): Promise<void> {
  await persistence().writeNamed(NOTIFY_STATE_NAME, {});
  if (persistence().resetCaches) await persistence().resetCaches();
}
