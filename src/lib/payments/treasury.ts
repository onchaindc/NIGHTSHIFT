import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

import { listTasks } from "@/lib/engine/store";
import { ALLOWED_TRANSITIONS } from "@/lib/engine/types";
import { isVercelRuntime, persistence, persistenceMode } from "@/lib/storage";
import { paidCredentialsConfigured } from "@/lib/telegraph/client";

/**
 * Treasury Mode — the temporary payment default.
 *
 * While it is on, EVERY paid run is sponsored by the deployment's treasury
 * wallet (the server payer, TELEGRAPH_EVM_PRIVATE_KEY): nobody has to connect
 * a wallet, sign in, or hold in-app credit. The private key never leaves the
 * server; the browser only ever learns that paid requests are sponsored and
 * how many uses remain today.
 *
 * Two guards protect the treasury, both enforced here on the server:
 *
 *   1. a per-caller allowance of `NIGHTSHIFT_TREASURY_DAILY_USES` paid uses
 *      per UTC day. A visitor is counted by its network address (HMAC'd with
 *      the server secret, so no address is stored), a signed-in wallet by its
 *      address — never by a browser cookie, so clearing browser data does not
 *      reset it;
 *   2. a separate overall spending cap for the whole deployment,
 *      `NIGHTSHIFT_TREASURY_DAILY_CAP_CENTS` per UTC day. Every treasury-funded
 *      run also carries a hard per-run spend limit
 *      (`NIGHTSHIFT_TREASURY_RUN_LIMIT_CENTS`) that the engine enforces before
 *      each purchase, so the cap bounds the worst case by construction.
 *
 * Switching back to user-funded payments is one flag: set
 * NIGHTSHIFT_TREASURY_MODE=0 (and redeploy) or POST /api/payments/mode as the
 * operator. With the mode off, nothing in this file is consulted and every
 * route behaves exactly as it did before (wallet session + in-app credit).
 */

export type PaymentMode = "treasury" | "user";

/* ------------------------------------------------------------------ */
/* Mode                                                                */
/* ------------------------------------------------------------------ */

const MODE_DOC = "payments-mode";
const MODE_CACHE_TTL_MS = 30_000;

let modeCache: { mode: PaymentMode; at: number; envBasis: PaymentMode } | null = null;
// Bumped by every explicit switch (and by the test reset), so a refresh that
// started BEFORE a switch can never overwrite the newer choice when it lands.
let modeSeq = 0;
let refreshing: Promise<PaymentMode> | null = null;

/** The deployment default when no operator override is stored. Treasury Mode is the default. */
function envPaymentMode(): PaymentMode {
  const raw = (process.env.NIGHTSHIFT_TREASURY_MODE ?? "").trim().toLowerCase();
  if (!raw) return "treasury";
  return raw === "0" || raw === "false" || raw === "off" || raw === "user" ? "user" : "treasury";
}

/**
 * Synchronous read for the sync seams (task read fidelity). Serves the
 * short-lived cache; when it is stale or cold this returns the environment
 * default for NOW and starts a background refresh, so a cold serverless
 * instance converges on the stored override within one call and never fails
 * open or closed by accident. Paths that take money await paymentMode().
 */
export function paymentModeSync(): PaymentMode {
  const env = envPaymentMode();
  // A cache written under a different environment default is stale (the
  // deployment default changed); fall back to the environment until the
  // refresh lands rather than serving a choice made on other grounds.
  if (modeCache && Date.now() - modeCache.at < MODE_CACHE_TTL_MS && modeCache.envBasis === env) return modeCache.mode;
  if (!refreshing) {
    refreshing = paymentMode().finally(() => {
      refreshing = null;
    });
  }
  return env;
}

/** Mode with the stored operator override applied; refreshes the sync cache. */
export async function paymentMode(): Promise<PaymentMode> {
  const seq = modeSeq;
  const envBasis = envPaymentMode(); // read before awaiting: the answer describes the moment of the call
  try {
    const doc = await persistence().readNamed<{ mode?: unknown }>(MODE_DOC);
    const mode: PaymentMode = doc?.mode === "treasury" || doc?.mode === "user" ? doc.mode : envBasis;
    if (seq === modeSeq) modeCache = { mode, at: Date.now(), envBasis };
    return modeCache && seq !== modeSeq ? modeCache.mode : mode;
  } catch {
    return envBasis;
  }
}

/** Operator switch: store the override durably and refresh every reader in this instance. */
export async function setPaymentMode(mode: PaymentMode): Promise<void> {
  modeSeq += 1;
  await persistence().writeNamed(MODE_DOC, { mode, updatedAt: Date.now() });
  modeCache = { mode, at: Date.now(), envBasis: envPaymentMode() };
}

/** True when a stored override can survive between requests on this runtime. */
export function paymentModeSwitchDurable(): boolean {
  return !(isVercelRuntime() && persistenceMode() !== "postgres");
}

export function resetPaymentModeCacheForTests(): void {
  modeSeq += 1;
  modeCache = null;
  refreshing = null;
}

/* ------------------------------------------------------------------ */
/* Limits                                                              */
/* ------------------------------------------------------------------ */

function positiveEnvInt(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : fallback;
}

/** Paid uses per caller per UTC day. Default 10. */
export function treasuryDailyUses(): number {
  return positiveEnvInt("NIGHTSHIFT_TREASURY_DAILY_USES", 10);
}

/** Whole-deployment spending cap per UTC day, in cents. Default $5.00. */
export function treasuryDailyCapCents(): number {
  return positiveEnvInt("NIGHTSHIFT_TREASURY_DAILY_CAP_CENTS", 500);
}

/** Hard spend limit of ONE treasury-funded run, in cents. Default $0.25. */
export function treasuryRunLimitCents(): number {
  return positiveEnvInt("NIGHTSHIFT_TREASURY_RUN_LIMIT_CENTS", 25);
}

/** Why paid runs cannot be sponsored right now, or null when everything needed is configured. */
export function treasuryUnavailableReason(): string | null {
  // Same rule as the user-funded gate: on a serverless runtime without the
  // durable store the allowance counters would live in per-instance /tmp
  // files and vanish between requests, so no limit could be enforced.
  if (isVercelRuntime() && persistenceMode() !== "postgres") {
    return "paid runs are disabled: this deployment's durable store is not configured, so the daily allowance could not be enforced. Free modes stay open.";
  }
  if (!paidCredentialsConfigured()) {
    return "paid runs are disabled: this deployment has no treasury wallet configured (TELEGRAPH_EVM_PRIVATE_KEY), so nothing can be paid for. Free modes stay open.";
  }
  if (!sessionSecret()) {
    return "paid runs are disabled: this deployment has no server secret configured, so visitors cannot be told apart. Free modes stay open.";
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Visitor identity                                                    */
/* ------------------------------------------------------------------ */

export const VISITOR_COOKIE = "ns_visitor";
const VISITOR_COOKIE_CONTEXT = "ns-visitor-v1";
const VISITOR_MAX_AGE_S = 90 * 24 * 60 * 60; // 90 days

/** HMAC key for treasury cookies and allowance keys; null when no server secret exists. */
function sessionSecret(): Buffer | null {
  const token = (process.env.NIGHTSHIFT_API_TOKEN ?? "").trim();
  if (!token) return null;
  return createHmac("sha256", token).update(VISITOR_COOKIE_CONTEXT).digest();
}

/**
 * The caller's network address as the platform saw it. Vercel overwrites
 * x-forwarded-for behind a proxy and keeps the original in
 * x-vercel-forwarded-for; x-real-ip is set by the platform and cannot be
 * overwritten by the client; otherwise the LAST hop of x-forwarded-for is the
 * one the nearest trusted proxy appended (earlier entries are client-written).
 * Never logged or stored: only its HMAC is.
 */
export function clientNetworkAddress(req: Request): string {
  const vercel = (req.headers.get("x-vercel-forwarded-for") ?? "").split(",")[0]?.trim();
  if (vercel) return vercel;
  const real = (req.headers.get("x-real-ip") ?? "").trim();
  if (real) return real;
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded.split(",").map((h) => h.trim()).filter(Boolean);
    if (hops.length) return hops[hops.length - 1];
  }
  return "unknown";
}

/** A stable, non-reversible allowance key: the caller's network address HMAC'd with the server secret.
 *  Hex, because it doubles as a task owner and owners are lowercased on write. */
export function networkAllowanceKey(req: Request): string | null {
  const key = sessionSecret();
  if (!key) return null;
  return `ip:${createHmac("sha256", key).update(clientNetworkAddress(req)).digest("hex")}`;
}

export function newVisitorId(): string {
  return randomBytes(16).toString("hex");
}

/** Cookie value for a visitor: `<id>.<hmac>`. Empty when no server secret exists. */
export function visitorCookieValue(visitorId: string): string {
  const key = sessionSecret();
  if (!key || !/^[0-9a-f]{32}$/.test(visitorId)) return "";
  return `${visitorId}.${createHmac("sha256", key).update(`visitor:${visitorId}`).digest("base64url")}`;
}

export function visitorIdFromCookie(value: string | undefined | null): string | null {
  const key = sessionSecret();
  if (!key || !value) return null;
  const dot = value.indexOf(".");
  if (dot <= 0) return null;
  const id = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  const expected = createHmac("sha256", key).update(`visitor:${id}`).digest("base64url");
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  return /^[0-9a-f]{32}$/.test(id) ? id : null;
}

/** The visitor identity carried by a valid `ns_visitor` cookie: `visitor:<id>`, or null. */
export function visitorIdFromRequest(req: Request): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === VISITOR_COOKIE) {
      const id = visitorIdFromCookie(rest.join("="));
      return id ? `visitor:${id}` : null;
    }
  }
  return null;
}

/**
 * Identity for a caller with no cookie at all (API clients, or a browser
 * whose first paid request raced ahead of its session cookie): derived from
 * the network address, so the same client keeps reading its own results.
 * Everyone behind that address shares it — which is why browsers are issued
 * a random cookie instead.
 */
export function networkVisitorId(req: Request): string | null {
  const key = networkAllowanceKey(req);
  return key ? `visitor-${key}` : null;
}

/**
 * The visitor identity a request carries under Treasury Mode: the cookie id
 * when present, otherwise the network id. Null when the mode is off, so
 * flipping the flag back returns every caller to "anonymous" at once.
 */
export function treasuryVisitorAddress(req: Request): string | null {
  if (paymentModeSync() !== "treasury") return null;
  return visitorIdFromRequest(req) ?? networkVisitorId(req);
}

/**
 * Every identity a visitor may own a run under: the cookie id, plus the
 * network id a cookieless first request would have used (a browser whose
 * paid request raced ahead of its session cookie, or an API client that
 * later presents one). Only these addresses, never a wallet's.
 */
export function treasuryVisitorAddresses(req: Request): string[] {
  if (paymentModeSync() !== "treasury") return [];
  const cookie = visitorIdFromRequest(req);
  const network = networkVisitorId(req);
  if (cookie && network && cookie !== network) return [cookie, network];
  return cookie ? [cookie] : network ? [network] : [];
}

/** Set-Cookie header value issuing a fresh visitor cookie. */
export function visitorSetCookie(visitorId: string, secure: boolean): string {
  const value = visitorCookieValue(visitorId);
  return `${VISITOR_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${VISITOR_MAX_AGE_S}${secure ? "; Secure" : ""}`;
}

/* ------------------------------------------------------------------ */
/* Daily ledger                                                        */
/* ------------------------------------------------------------------ */

export function utcDayKey(ms: number = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 10);
}

type Reservation = { key: string; cents: number; at: number };
type TreasuryLedger = {
  day: string;
  /** allowance key → paid uses today */
  uses: Record<string, number>;
  /** Reservations made in the last minute whose task record may not exist yet. */
  reserved: Record<string, Reservation>;
};

function ledgerName(day: string): string {
  return `treasury-ledger-${day}`;
}

/** How long a reservation counts before the task record (the durable truth) takes over. */
const RESERVATION_TTL_MS = 60_000;

async function readLedger(day: string): Promise<TreasuryLedger> {
  try {
    const doc = await persistence().readNamed<Partial<TreasuryLedger>>(ledgerName(day));
    if (doc && typeof doc.uses === "object" && doc.uses && typeof doc.reserved === "object" && doc.reserved) {
      return { day, uses: { ...doc.uses }, reserved: { ...doc.reserved } };
    }
  } catch {
    /* a missing or unreadable ledger reads as empty; the write path reports real failures */
  }
  return { day, uses: {}, reserved: {} };
}

function pruneReserved(ledger: TreasuryLedger, now: number): TreasuryLedger {
  const reserved: Record<string, Reservation> = {};
  for (const [id, r] of Object.entries(ledger.reserved)) if (now - r.at < RESERVATION_TTL_MS) reserved[id] = r;
  return { ...ledger, reserved };
}

/**
 * Worst-case treasury spend for today, from the task records: a finished run
 * counts what it actually spent; a run still in flight counts its whole spend
 * limit (the engine refuses to exceed it). Tasks are the durable truth, so
 * this needs no settlement hook and cannot drift.
 */
export async function treasurySpendTodayCents(now: number = Date.now()): Promise<number> {
  const dayStart = Date.parse(`${utcDayKey(now)}T00:00:00.000Z`);
  const tasks = await listTasks();
  let cents = 0;
  for (const task of tasks) {
    if (task.funding !== "treasury" || !(task.createdAt >= dayStart)) continue;
    const spent = Math.max(0, Math.round(task.spend?.spentUsdCents ?? 0));
    // Terminal = the state table allows nothing after it. A record in an
    // unknown state counts as still running (its whole limit): the safe side.
    const terminal = Array.isArray(ALLOWED_TRANSITIONS[task.state]) && ALLOWED_TRANSITIONS[task.state].length === 0;
    cents += terminal ? spent : Math.max(spent, Math.round(task.spend?.limitUsdCents ?? 0));
  }
  return cents;
}

export interface TreasuryStanding {
  mode: PaymentMode;
  dailyUses: number;
  uses: number;
  capCents: number;
  /** Worst-case spend counted against the cap so far today. */
  capUsedCents: number;
  runLimitCents: number;
  unavailableReason: string | null;
}

/** How many paid uses this caller has left today, and how much of the cap is committed. */
export async function treasuryStanding(
  req: Request,
  walletAddress: string | null = null,
): Promise<TreasuryStanding> {
  const mode = await paymentMode();
  const day = utcDayKey();
  const [ledger, capUsedCents] = await Promise.all([readLedger(day), treasurySpendTodayCents()]);
  const live = pruneReserved(ledger, Date.now());
  const key = treasuryAllowanceKey(req, walletAddress);
  const reservedCents = Object.values(live.reserved).reduce((n, r) => n + r.cents, 0);
  return {
    mode,
    dailyUses: treasuryDailyUses(),
    uses: key ? live.uses[key] ?? 0 : 0,
    capCents: treasuryDailyCapCents(),
    capUsedCents: capUsedCents + reservedCents,
    runLimitCents: treasuryRunLimitCents(),
    unavailableReason: treasuryUnavailableReason(),
  };
}

/* ------------------------------------------------------------------ */
/* Reserving a paid use                                                */
/* ------------------------------------------------------------------ */

export type TreasuryGrant = { reservationId: string; runLimitCents: number };
export type TreasuryReserveResult =
  | { ok: true; grant: TreasuryGrant; uses: number }
  | { ok: false; status: 429 | 503; error: string };

/** Signed-in wallets are counted by address; everyone else by network address. */
export function treasuryAllowanceKey(req: Request, walletAddress: string | null): string | null {
  if (walletAddress) return `wallet:${walletAddress.toLowerCase()}`;
  return networkAllowanceKey(req);
}

/**
 * Atomically take one paid use for this caller, if both guards allow it.
 *
 * The check and the increment run inside ONE read-modify-write of today's
 * ledger document (atomic per document on both backends), so two requests
 * arriving together cannot both take the last use. A reservation is recorded
 * for a minute so the overall cap also sees a run whose task record has not
 * been written yet.
 */
export async function reserveTreasuryUse(
  req: Request,
  walletAddress: string | null,
  taskDerivedCents: number,
): Promise<TreasuryReserveResult> {
  const unavailable = treasuryUnavailableReason();
  if (unavailable) return { ok: false, status: 503, error: unavailable };
  const key = treasuryAllowanceKey(req, walletAddress);
  if (!key) {
    return { ok: false, status: 503, error: "paid runs are disabled: this deployment has no server secret configured. Free modes stay open." };
  }
  const dailyUses = treasuryDailyUses();
  const capCents = treasuryDailyCapCents();
  const runLimitCents = treasuryRunLimitCents();
  const day = utcDayKey();
  const now = Date.now();
  const reservationId = randomUUID();

  let decision: TreasuryReserveResult | null = null;
  try {
    await persistence().updateNamed<TreasuryLedger>(ledgerName(day), (current) => {
      const base: TreasuryLedger =
        current && typeof current.uses === "object" && current.uses && typeof current.reserved === "object" && current.reserved
          ? pruneReserved({ ...current, day }, now)
          : { day, uses: {}, reserved: {} };
      const uses = base.uses[key] ?? 0;
      if (uses >= dailyUses) {
        decision = {
          ok: false,
          status: 429,
          error: `you have used all ${dailyUses} paid ${dailyUses === 1 ? "run" : "runs"} sponsored for you today. Free modes stay open to everyone; your allowance resets at 00:00 UTC.`,
        };
        return base;
      }
      const reservedCents = Object.values(base.reserved).reduce((n, r) => n + r.cents, 0);
      if (taskDerivedCents + reservedCents + runLimitCents > capCents) {
        decision = {
          ok: false,
          status: 429,
          error: `the treasury's daily spending cap (${(capCents / 100).toFixed(2)} USD) is reached for today, so no sponsored run can start. Free modes stay open to everyone; it resets at 00:00 UTC.`,
        };
        return base;
      }
      base.uses[key] = uses + 1;
      base.reserved[reservationId] = { key, cents: runLimitCents, at: now };
      decision = { ok: true, grant: { reservationId, runLimitCents }, uses: uses + 1 };
      return base;
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, status: 503, error: `paid runs could not be reserved right now (${message.slice(0, 120)}). Nothing was spent; try again in a moment.` };
  }
  return decision ?? { ok: false, status: 503, error: "paid runs could not be reserved right now. Nothing was spent; try again in a moment." };
}

/**
 * Give a reserved use back when the route could not create the task after
 * all (a plan the planner refuses, an engine refusal): nothing was spent, so
 * the caller must not lose one of its ten. Never throws — a lost refund costs
 * one use, a thrown one would mask the real error.
 */
export async function releaseTreasuryUse(reservationId: string): Promise<void> {
  try {
    const day = utcDayKey();
    await persistence().updateNamed<TreasuryLedger>(ledgerName(day), (current) => {
      const reservation = current?.reserved?.[reservationId];
      if (!current || !reservation) return current ?? { day, uses: {}, reserved: {} };
      const reserved = { ...current.reserved };
      delete reserved[reservationId];
      const uses = { ...current.uses };
      uses[reservation.key] = Math.max(0, (uses[reservation.key] ?? 1) - 1);
      return { ...current, uses, reserved };
    });
  } catch {
    /* see above */
  }
}

/** What the browser may know: the mode and the allowance, never any key material. */
export function publicPaymentInfo(mode: PaymentMode): {
  mode: PaymentMode;
  label: string;
  dailyUses: number;
  runLimitCents: number;
} {
  return {
    mode,
    label: mode === "treasury" ? "Treasury Mode" : "User-funded",
    dailyUses: treasuryDailyUses(),
    runLimitCents: treasuryRunLimitCents(),
  };
}
