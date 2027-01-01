import { listTasks } from "@/lib/engine/store";
import { defaultSpendLimit } from "@/lib/engine/engine";
import { isPayerAddress, requestAuthorized, userAddressFromRequest } from "@/lib/api/auth";
import { creditBalanceOf } from "@/lib/wallet/credits";
import { isVercelRuntime, persistenceMode } from "@/lib/storage";
import {
  paymentMode,
  reserveTreasuryUse,
  treasurySpendTodayCents,
  treasuryUnavailableReason,
  treasuryVisitorAddress,
  type TreasuryGrant,
} from "@/lib/payments/treasury";

export type { TreasuryGrant };

/**
 * Per-user daily spend cap for payer-funded paid runs.
 *
 * Multi-user production means MANY wallets can trigger runs that settle from
 * the deployment's paid-research wallet (the server payer). Free runs cost
 * nothing and stay open to everyone; anything that spends is capped per user
 * per rolling 24h so one wallet cannot drain a shared budget. The operator
 * session bypasses the cap: it belongs to whoever funds the payer wallet.
 */

export function userDailySpendCapCents(): number {
  const raw = Number(process.env.NIGHTSHIFT_USER_DAILY_SPEND_CENTS);
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 200; // $2.00/day per user by default
}

export interface UserSpendStanding {
  spentCents: number;
  capCents: number;
  /** True when a NEW paid run with this ceiling would still fit under the cap. */
  allowsAdditional: (requestedCeilingCents: number) => boolean;
}

export async function userPaidSpend24h(owner: string): Promise<UserSpendStanding> {
  const tasks = await listTasks();
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const wanted = owner.toLowerCase();
  let spent = 0;
  for (const task of tasks) {
    if ((task.owner ?? "").toLowerCase() !== wanted) continue;
    for (const entry of task.spend?.entries ?? []) {
      if (entry.ts >= cutoff && entry.source === "telegraph") spent += entry.amountUsdCents;
    }
  }
  const capCents = userDailySpendCapCents();
  return {
    spentCents: spent,
    capCents,
    allowsAdditional: (requested: number) => spent + Math.max(0, requested) <= capCents,
  };
}

/** Approval-time standing: settled spend in the window PLUS the ceiling of
 *  every OTHER plan still parked in awaiting_approval (each pending plan
 *  reserves its ceiling), excluding the task being approved. This closes the
 *  create-then-approve timing gap: a burst of paid tasks created against a
 *  zero-spent ledger cannot be approved afterwards for several times the
 *  daily cap — the FIRST approvals fit, the rest are refused until spend or
 *  rejection frees room. Creation keeps using userPaidSpend24h, so seeding
 *  several plans before approving any remains a legitimate flow. */
export async function userPaidSpendStandingForApproval(
  owner: string,
  excludeTaskId?: string,
): Promise<UserSpendStanding> {
  const tasks = await listTasks();
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const wanted = owner.toLowerCase();
  let spent = 0;
  for (const task of tasks) {
    if ((task.owner ?? "").toLowerCase() !== wanted) continue;
    for (const entry of task.spend?.entries ?? []) {
      if (entry.ts >= cutoff && entry.source === "telegraph") spent += entry.amountUsdCents;
    }
    if (excludeTaskId && task.id === excludeTaskId) continue;
    if (task.state === "awaiting_approval") spent += Math.round(task.spend?.limitUsdCents ?? 0);
  }
  const capCents = userDailySpendCapCents();
  return {
    spentCents: spent,
    capCents,
    allowsAdditional: (requested: number) => spent + Math.max(0, requested) <= capCents,
  };
}

/** The ceiling a user-requested paid task would carry (body limit or the deployment default). */
export function requestedSpendCeilingCents(spendLimitUsdCents: number | undefined): number {
  return Math.round(spendLimitUsdCents ?? defaultSpendLimit());
}

export type PaidRunGate =
  | { kind: "allow"; operator: boolean; userAddress: string | null; treasury?: TreasuryGrant }
  | { kind: "deny"; status: 401 | 403 | 429 | 503; error: string };

/**
 * Shared gate for every route that can spend.
 *
 * The operator always passes. Otherwise the payment mode decides:
 *
 *   TREASURY MODE (the temporary default) — the deployment's treasury wallet
 *   pays, so no wallet, sign-in or credit is needed. A caller — signed in or
 *   not — takes one of its daily paid uses (NIGHTSHIFT_TREASURY_DAILY_USES,
 *   counted per network address on the server, so clearing browser data does
 *   not reset it) and the run must fit under the deployment-wide daily cap.
 *   An allowed run comes back with a `treasury` grant that createTask turns
 *   into a hard per-run spend limit and a "sponsored" mark on the task.
 *
 *   USER-FUNDED MODE (NIGHTSHIFT_TREASURY_MODE=0) — the previous behaviour,
 *   unchanged: a signed-in wallet user passes when THEIR OWN in-app spend
 *   credit covers the run's ceiling AND the per-user daily cap has room, an
 *   anonymous caller is refused.
 *
 * Callers that know the run's exact ceiling pass it as `ceilingCents`; runs
 * whose price is only known later block at 1 cent.
 */
export async function paidRunGate(req: Request, label: string, ceilingCents?: number): Promise<PaidRunGate> {
  if (requestAuthorized(req)) return { kind: "allow", operator: true, userAddress: null };
  const userAddress = userAddressFromRequest(req);
  if (userAddress && isPayerAddress(userAddress)) return { kind: "allow", operator: true, userAddress: null };

  // The one path that takes money reads the stored choice every time, so an
  // operator's switch is honoured at once on every instance.
  // A connected wallet is always user-funded: the treasury sponsors anonymous
  // visitors only, so a signed-in wallet never spends the treasury's money.
  if ((await paymentMode()) === "treasury" && !userAddress) {
    const unavailable = treasuryUnavailableReason();
    if (unavailable) return { kind: "deny", status: 503, error: unavailable };
    // A visitor is owned by its visitor identity.
    const owner = treasuryVisitorAddress(req);
    if (!owner) {
      return { kind: "deny", status: 503, error: "paid runs are disabled: this deployment has no server secret configured. Free modes stay open." };
    }
    const spentToday = await treasurySpendTodayCents();
    const reservation = await reserveTreasuryUse(req, null, spentToday);
    if (!reservation.ok) return { kind: "deny", status: reservation.status, error: reservation.error };
    return { kind: "allow", operator: false, userAddress: owner, treasury: reservation.grant };
  }

  if (!userAddress) {
    return {
      kind: "deny",
      status: 401,
      error: `sign in with your wallet to run ${label}; the free modes stay open to everyone`,
    };
  }
  // A serverless deployment without its durable store must never take money:
  // credit balances and task records would live in per-instance /tmp files and
  // vanish between requests (the moved-team incident: the faucet "granted"
  // $10.00 that every later request read back as $0.00, while paid runs kept
  // debiting a ledger nobody could see). Refuse loudly instead of lying.
  if (isVercelRuntime() && persistenceMode() !== "postgres") {
    return {
      kind: "deny",
      status: 503,
      error: `paid runs are disabled: this deployment's durable store is not configured (DATABASE_URL missing or unreachable), so credit balances would not survive between requests and nothing may be charged. Free modes stay open.`,
    };
  }
  // The user's own in-app credit is the budget now — the deployment payer no
  // longer fronts signed-in users' runs. A run with an unknown price still
  // costs SOMETHING, so "unknown" counts as 1 cent.
  const needed = ceilingCents === undefined ? 1 : Math.max(1, Math.round(ceilingCents));
  const balance = await creditBalanceOf(userAddress);
  if (balance < needed) {
    return {
      kind: "deny",
      status: 403,
      error: `your in-app spend credit is ${(balance / 100).toFixed(2)} USD but this run needs about ${(needed / 100).toFixed(2)} USD. Paid runs settle from YOUR wallet's credit — top it up on the Wallet page (the faucet mint adds 10.00 of credit alongside the on-chain test USDC). Free modes stay open.`,
    };
  }
  const standing = await userPaidSpend24h(userAddress);
  if (!standing.allowsAdditional(ceilingCents === undefined ? 1 : ceilingCents)) {
    return {
      kind: "deny",
      status: 403,
      error: `daily spend cap reached: this wallet has already spent ${(standing.spentCents / 100).toFixed(2)} USD of the ${(standing.capCents / 100).toFixed(2)} USD per-day allowance for payer-funded runs (rolling 24h window). Free modes stay open.`,
    };
  }
  return { kind: "allow", operator: false, userAddress };
}
