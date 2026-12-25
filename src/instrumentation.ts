/**
 * Next.js instrumentation hook: on Node.js server boot it (1) starts the
 * Protocol Watch auto-scheduler, (2) boots the ACP provider runtime (real
 * transport with credentials, mock for simulated buyers, nothing when
 * ACP_ENABLED is unset) and advances any open ACP jobs, (3) reconciles the
 * Telegram webhook registration so a deployment always points Telegram at
 * the live public URL (a stale webhook URL was the production failure that
 * made the bot unresponsive), and (4) re-runs Telegram free-mode tasks left
 * `executing` by a dead instance. During production builds this file is not
 * executed as the server, so no check can run while merely building.
 */
import { dbMigrate, dbSql, isDatabaseConfigured, resolveDatabase } from "@/lib/db/client";
import { isVercelRuntime } from "@/lib/storage";

/**
 * Whether the boot-time database warmup should run in this runtime. Explicit
 * env wins (NIGHTSHIFT_DB_BOOT_WARMUP=1 or =0); the default is ON for
 * long-lived runtimes (a dev server, a container) and OFF on Vercel, where
 * instances spawn per burst and each unconditional boot warmup is a metered
 * wake-up of a compute that the instance's requests may never even use.
 */
export function bootWarmupEnabled(): boolean {
  const raw = (process.env.NIGHTSHIFT_DB_BOOT_WARMUP ?? "").trim();
  if (raw === "1") return true;
  if (raw === "0") return false;
  return !isVercelRuntime();
}

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { startWatchScheduler } = await import("@/lib/watch/scheduler");
    startWatchScheduler();
  } catch (err) {
    console.error("failed to start the protocol watch scheduler:", err);
  }

  // ACP provider boot: start the transport (real when credentials are set,
  // mock for the simulated-buyer slice, nothing at all when ACP_ENABLED is
  // unset) and advance any open jobs. Background, never blocks startup.
  void (async () => {
    try {
      const { ensureAcpRuntime, runAcpTick } = await import("@/lib/acp/runtime");
      const transport = await ensureAcpRuntime();
      if (transport) {
        console.log(`ACP provider runtime started (${transport.mode} transport)`);
        const tick = await runAcpTick();
        if (tick.submitted.length) console.log(`ACP tick at boot: submitted ${tick.submitted.length} deliverable(s)`);
      }
    } catch (err) {
      console.error("ACP provider boot failed:", err);
    }
  })();

  // Boot-time Telegram reconciliation: run in the background, never block
  // startup, never escalate — the webhook route keeps working regardless.
  void (async () => {
    try {
      const { reconcileTelegramWebhook } = await import("@/lib/telegram/webhook-register");
      const result = await reconcileTelegramWebhook();
      if (result.action !== "current") {
        console.log(`telegram webhook reconcile at boot: ${result.action} — ${result.detail}`);
      }
    } catch (err) {
      console.error("telegram webhook reconcile failed:", err);
    }
    try {
      const { recoverAbandonedFreeTasks } = await import("@/lib/telegram/recovery");
      const { recovered } = await recoverAbandonedFreeTasks();
      if (recovered.length) console.log(`recovery: resumed ${recovered.length} abandoned task(s)`);
    } catch (err) {
      console.error("abandoned task recovery failed:", err);
    }
  })();

  // Database warmup, AWAITED (capped): on a cold instance the first query
  // pays resolveDatabase (up to 7s per candidate probe) plus dbMigrate before
  // any collection read can run. Overview's bounded reads expired their
  // deadlines inside that window and rendered the partial-store banner with
  // empty sections, and the desk detail page hung 30s+ on the same path —
  // both against a perfectly healthy database. The platform waits for
  // register() before serving the first request, so paying the cold-start
  // cost HERE is correct: the first user request gets a connected, migrated
  // client. The cap keeps a genuinely dead database from blocking the
  // instance — reads then fail fast and honestly, as designed.
  //
  // COMPUTE GATE (Neon free, project "dc"): on Vercel every cold instance
  // used to run this warmup unconditionally — probe + migrate + select 1 at
  // boot — which wakes the metered compute even when the instance's requests
  // never touch the database. On the free plan each wake costs minutes of
  // compute (autosuspend ~5 min after the last query), and the deployment
  // burned its monthly quota by day ~25. Default OFF on Vercel: per-read
  // lazy resolution (bounded facade + per-request probes) pays the same cost
  // only when a request actually needs the database. NIGHTSHIFT_DB_BOOT_WARMUP=1
  // restores the unconditional warmup; =0 forces it off everywhere.
  if (process.env.NEXT_RUNTIME === "nodejs" && isDatabaseConfigured() && bootWarmupEnabled()) {
    try {
      const warmup = (async () => {
        const resolved = await resolveDatabase();
        if (!resolved.ok) throw new Error("no reachable database candidate");
        await dbMigrate();
        await dbSql()`select 1`;
      })();
      await Promise.race([
        warmup,
        new Promise((_, reject) => setTimeout(() => reject(new Error("database warmup timeout")), 25_000)),
      ]);
      console.log("database warm at boot");
    } catch (err) {
      // Never block the instance on a warmup failure: per-read bounds still
      // produce an honest partial view.
      console.error("database warmup failed (reads will retry per request):", err instanceof Error ? err.message : err);
    }
  }
}
