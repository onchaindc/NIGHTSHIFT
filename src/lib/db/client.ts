import postgres from "postgres";

/**
 * Postgres connection for NIGHTSHIFT's durable stores.
 *
 * Serverless-safety: the client pool is capped at ONE connection and reuses
 * the same client across hot reloads via the global cache, so concurrent
 * serverless invocations never multiply connections. `prepare: false` is
 * required when a pooled connection string (like Neon's pooled endpoint)
 * may back the connection. The client connects lazily: configuration alone
 * never opens a socket.
 */

/**
 * Every configured Postgres URL, in preference order, de-duplicated.
 * A deployment can legitimately carry more than one (a pooled URL, a direct
 * URL, an environment-specific override); the store connects to whichever
 * one actually answers instead of dying on a stale entry.
 */
function candidateUrls(): string[] {
  const configured = [process.env.NIGHTSHIFT_DATABASE_URL, process.env.DATABASE_URL]
    .map((v) => (v ?? "").trim())
    .filter(Boolean);
  // The direct/unpooled twin is only a fallback: when both primary variables are
  // blank the deployment has deliberately opted out of Postgres (tests, local
  // file store), and a leftover variable must not overrule that.
  const fallback = configured.length > 0 ? [(process.env.DATABASE_URL_UNPOOLED ?? "").trim()] : [];
  return [...configured, ...fallback].filter((v, i, all) => v.length > 0 && all.indexOf(v) === i);
}

/** Active URL chosen by the last successful probe (per process). */
function activeUrl(): string | undefined {
  return g.__nightshiftActiveUrl ?? candidateUrls()[0];
}

export function databaseUrl(): string | undefined {
  return activeUrl();
}

export function isDatabaseConfigured(): boolean {
  return candidateUrls().length > 0;
}

/**
 * Connections per process. One is right for serverless, where many instances
 * each hold a single connection. Tests and CLIs can raise it to exercise real
 * concurrency: a one-connection pool serializes writers, so a concurrency test
 * against it is not testing concurrency at all.
 */
/**
 * Connections per runtime. Two is the floor on purpose: a page that reads two
 * collections in parallel (Promise.all) issued two queries at once, and with a
 * single-connection pool the second one waited for a connection that was never
 * handed to it, so the request hung forever against a perfectly healthy
 * database. Two connections still sit comfortably behind a pooled endpoint
 * (pgbouncer), so serverless safety is preserved.
 */
function poolMax(): number {
  const raw = Number(process.env.NIGHTSHIFT_DB_POOL_MAX ?? "");
  if (!Number.isFinite(raw) || raw === 0) return 2;
  const n = Math.floor(raw);
  return n >= 2 && n <= 20 ? n : 2;
}

interface PostgresGlobal {
  __nightshiftSql?: postgres.Sql;
  __nightshiftActiveUrl?: string;
  __nightshiftResolving?: Promise<DbResolution>;
  __nightshiftMigrated?: Promise<Array<{ version: number; name: string }>>;
  __nightshiftBreaker?: BreakerState;
}

const g = globalThis as typeof globalThis & PostgresGlobal;

export interface DbResolution {
  ok: boolean;
  /** Host of the URL actually in use (never credentials). */
  host: string | null;
  /** Every candidate tried, host + failure class only. */
  tried: Array<{ host: string; ok: boolean; error?: string }>;
}

/** Hard cap on a single candidate probe: DNS and TCP stalls included. */
function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(label) as Error & { code?: string };
      err.code = "timeout";
      reject(err);
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err as Error);
      },
    );
  });
}

/** Hostname only: safe to log and to surface in status responses. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "(unparseable url)";
  }
}

/**
 * Hard cap for best-effort writes (miner run log, status probes): the answer
 * must never wait on bookkeeping longer than this. ~1.5s so a compute that is
 * out of free capacity — which accepts connections and answers nothing —
 * costs a miner response at most a second and a half of extra latency.
 */
export const BEST_EFFORT_TIMEOUT_MS = 1_500;

/** Best-effort wrapper: resolves with the work's value, or `fallback` when
 *  the work fails or exceeds `ms`. Never throws, never outlives `ms`. */
export async function bestEffort<T>(work: Promise<T>, fallback: T, ms = BEST_EFFORT_TIMEOUT_MS): Promise<T> {
  try {
    return await boundedQuery(work, ms, "best-effort database timeout");
  } catch {
    return fallback;
  }
}

/* ── Circuit breaker: a down database must cost (almost) nothing ────────── */

/**
 * Metered-compute reality (Neon free, project "dc" at 100%): every query
 * attempt against a compute that cannot serve either fails fast or hangs
 * until a client-side bound fires — and each attempt can keep the compute or
 * the request busy. When queries fail repeatedly, STOP SENDING THEM: an open
 * breaker rejects immediately with code DB_BREAKER_OPEN until the cooldown
 * elapses, then lets the next query through (half-open) to re-probe.
 * Best-effort callers (miner run log, status probes) treat the open breaker
 * as "skip entirely"; mandatory callers surface the honest error their
 * partial-store handling already renders.
 */
export const DB_BREAKER_OPEN = "DB_BREAKER_OPEN";

function breakerThreshold(): number {
  const n = Number(process.env.NIGHTSHIFT_DB_BREAKER_THRESHOLD ?? "");
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 3;
}

function breakerCooldownMs(): number {
  const n = Number(process.env.NIGHTSHIFT_DB_BREAKER_COOLDOWN_MS ?? "");
  return Number.isFinite(n) && n >= 1_000 ? Math.floor(n) : 60_000;
}

interface BreakerState {
  failures: number;
  openUntil: number;
}

function breaker(): BreakerState {
  return (g.__nightshiftBreaker ??= { failures: 0, openUntil: 0 });
}

/** True while the breaker is open: callers should not attempt queries. */
export function dbBreakerOpen(): boolean {
  return breaker().openUntil > Date.now();
}

/** Operator and test visibility: is the breaker open, and why. */
export function dbBreakerSnapshot(): {
  open: boolean;
  failures: number;
  openUntil: number;
  threshold: number;
  cooldownMs: number;
} {
  const s = breaker();
  return {
    open: dbBreakerOpen(),
    failures: s.failures,
    openUntil: s.openUntil,
    threshold: breakerThreshold(),
    cooldownMs: breakerCooldownMs(),
  };
}

/** Records one connectivity-class failure; opens the breaker at threshold. */
export function noteDbFailure(): void {
  const s = breaker();
  s.failures += 1;
  if (s.failures >= breakerThreshold()) s.openUntil = Date.now() + breakerCooldownMs();
}

/** Records a success: clears the failure count and closes the breaker. */
export function noteDbSuccess(): void {
  const s = breaker();
  s.failures = 0;
  s.openUntil = 0;
}

/**
 * True when a query failure should count toward the breaker. Server-side
 * SQLSTATE codes (5 digits, e.g. 23505 unique violation) mean the database
 * RAN the query — the server is up; counting those would open the breaker on
 * ordinary application errors. Everything else (client-side timeouts, socket
 * failures, auth rejects) means the database could not serve.
 */
function countsTowardBreaker(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code === "string" && /^\d{5}$/.test(code)) return false;
  return true;
}

/** Hard client-side cap for one shared-client query. */
const QUERY_TIMEOUT_MS = 15_000;

/**
 * Client-side timeout for one query. statement_timeout is enforced by the
 * SERVER, so it protects nothing against the failure where the server never
 * receives the query at all: a suspended Neon compute behind its pooled
 * endpoint accepts TCP, accepts auth, takes the query — and answers nothing.
 * The request then hangs until the platform kills it and the browser shows a
 * dropped connection. Bounding the promise client-side turns that class of
 * outage into a fast, honest error the routes already know how to render.
 */
export function boundedQuery<T>(work: Promise<T>, ms = QUERY_TIMEOUT_MS, label = "database query timeout"): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(label) as Error & { code?: string };
      err.code = "QUERY_TIMEOUT";
      reject(err);
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err as Error);
      },
    );
  });
}

/**
 * One-at-a-time execution chain. `run(work)` starts `work` only after every
 * previously submitted work has settled — resolve OR reject, so one failure
 * can never stall the chain. This is the guard that keeps concurrent callers
 * from queueing on a pool that may never hand them a connection: against the
 * pooled upstream, a query submitted while the pool is busy has been observed
 * to wait forever with a perfectly healthy database (the poolMax history
 * below records the two-query edition; Overview's three parallel reads were
 * the third). With one query in flight per runtime, over-subscription of the
 * pool is impossible — queries are short, and the upstream does the real
 * pooling across instances.
 */
export function createQueryChain(): { run: <T>(work: () => Promise<T>) => Promise<T> } {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(work: () => Promise<T>): Promise<T> {
      const run = tail.then(work, work) as Promise<T>;
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}

/**
 * Lazy shared client; never opens a connection until a query runs. Every
 * query issued through it carries the client-side bound above — callers get
 * that guarantee for free and must not bypass this factory.
 */
/**
 * Bounded facade over a real client: the tagged-template call and unsafe()
 * carry the client-side timeout AND run through the one-at-a-time chain;
 * everything else passes through untouched.
 *
 * EVERY client that becomes the shared `g.__nightshiftSql` must be wrapped in
 * this — resolveDatabase used to install the RAW probe client after the first
 * successful resolution, which silently removed the chain for the rest of the
 * process: Overview's three parallel reads then over-subscribed the small
 * pool unbounded, and "a query submitted while the pool is busy waits forever
 * against the pooled upstream" returned as the 20s-deadline partial-store
 * banner (the probe's own 6-8s caps did not save it — the pooled upstream
 * accepts the connection and answers nothing, which queue_timeout does not
 * cover). One chain per process, always.
 */
function makeBoundedFacade(real: postgres.Sql): postgres.Sql {
  const tagged = real as unknown as (query: TemplateStringsArray, ...args: unknown[]) => Promise<unknown>;
  const unsafeFn = real.unsafe as unknown as (query: string, ...args: unknown[]) => Promise<unknown>;
  const chain = createQueryChain();
  /**
   * Breaker-aware run: while the breaker is open NOTHING is sent upstream —
   * a compute at 100% is paid for with every connection attempt, so attempts
   * stop entirely until the cooldown elapses. Connectivity-class failures
   * count toward the breaker; server SQLSTATEs (the query ran fine) do not.
   */
  const runBounded = <T>(work: () => Promise<T>): Promise<T> => {
    if (dbBreakerOpen()) {
      const err = new Error("database breaker open: recent queries failed; skipping this query") as Error & {
        code?: string;
      };
      err.code = DB_BREAKER_OPEN;
      return Promise.reject(err);
    }
    return chain
      .run(work)
      .then(
        (value) => {
          noteDbSuccess();
          return value;
        },
        (err) => {
          if (countsTowardBreaker(err)) noteDbFailure();
          throw err;
        },
      );
  };
  const bound = ((query: TemplateStringsArray, ...args: unknown[]) =>
    runBounded(() => boundedQuery(tagged(query, ...args)))) as postgres.Sql;
  bound.unsafe = ((query: string, ...args: unknown[]) =>
    runBounded(() => boundedQuery(unsafeFn(query, ...args)))) as typeof real.unsafe;
  bound.end = (...args: Parameters<typeof real.end>) => real.end(...args);
  return new Proxy(bound, {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver);
      const value = Reflect.get(real, prop, real);
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(real) : value;
    },
    apply(target, _thisArg, args) {
      return (target as unknown as (...a: unknown[]) => Promise<unknown>)(...args) as never;
    },
  }) as postgres.Sql;
}

function sql(): postgres.Sql {
  if (g.__nightshiftSql) return g.__nightshiftSql;
  const url = activeUrl();
  if (!url) throw new Error("no database configured: NIGHTSHIFT_DATABASE_URL / DATABASE_URL is missing");
  const real = postgres(url, {
    max: poolMax(), // small per runtime, pooled upstream
    // A pooled endpoint can accept a connection and then never answer (a
    // cancelled serverless invocation can leave a transaction behind). Without
    // these, the request hangs until the platform kills it and the caller sees
    // nothing; with them it fails in seconds with a real error.
    queue_timeout: 8_000,
    connection: { statement_timeout: 12_000 },
    prepare: false, // pgbouncer/Neon pooled endpoints do not support named prepared statements
    idle_timeout: 20,
    connect_timeout: 10,
    onnotice: () => {}, // CREATE TABLE IF NOT EXISTS notices are noise
  });
  g.__nightshiftSql = makeBoundedFacade(real);
  return g.__nightshiftSql;
}

/**
 * Picks the first configured URL that answers `select 1`, once per process.
 * Probes are read-only and short-lived; a failed candidate is reported by
 * hostname and error code only. Never throws.
 */
export function resolveDatabase(): Promise<DbResolution> {
  // Already connected in this process: answer from the live client.
  if (g.__nightshiftSql && g.__nightshiftActiveUrl) {
    const host = hostOf(g.__nightshiftActiveUrl);
    return Promise.resolve({ ok: true, host, tried: [{ host, ok: true }] });
  }
  // Share one in-flight attempt between concurrent callers, but only while it
  // is in flight. Keeping the settled promise would freeze the first outcome
  // for the life of the process: one stalled probe or one unreachable moment
  // would hang or fail every later request until a restart.
  if (g.__nightshiftResolving) return g.__nightshiftResolving;
  const attempt = (async (): Promise<DbResolution> => {
    const urls = candidateUrls();
    if (urls.length === 0) return { ok: false, host: null, tried: [] };
    const tried: DbResolution["tried"] = [];
    for (const url of urls) {
      const host = hostOf(url);
      let probe: postgres.Sql | undefined;
      try {
        probe = postgres(url, {
          max: poolMax(),
          queue_timeout: 6_000,
          connection: { statement_timeout: 8_000 },
          prepare: false,
          connect_timeout: 6,
          idle_timeout: 0,
          onnotice: () => {},
        });
        await withTimeout(probe`select 1`, 7000, "probe timeout");
        tried.push({ host, ok: true });
        g.__nightshiftActiveUrl = url;
        if (g.__nightshiftSql && g.__nightshiftSql !== probe) {
          await g.__nightshiftSql.end({ timeout: 5 }).catch(() => undefined);
        }
        // The resolved probe becomes the shared client ONLY through the
        // bounded facade: raw probe clients bypass the one-at-a-time chain,
        // and parallel page reads over-subscribing the small pool is exactly
        // the hang class this module exists to prevent.
        g.__nightshiftSql = makeBoundedFacade(probe);
        return { ok: true, host, tried };
      } catch (err) {
        const code =
          typeof err === "object" && err && "code" in err ? String((err as { code?: unknown }).code) : "error";
        tried.push({ host, ok: false, error: code });
        console.error(`database candidate ${host} unavailable: ${code}`);
        if (probe) {
          try {
            await withTimeout(probe.end({ timeout: 2 }), 2500, "close timeout");
          } catch {
            /* a failed probe's socket may already be gone */
          }
        }
      }
    }
    return { ok: false, host: null, tried };
  })();
  g.__nightshiftResolving = attempt;
  void attempt.then(
    () => {
      if (g.__nightshiftResolving === attempt) g.__nightshiftResolving = undefined;
    },
    () => {
      if (g.__nightshiftResolving === attempt) g.__nightshiftResolving = undefined;
    },
  );
  return attempt;
}

/** Cheap connectivity probe for /api/status (never throws). */
export async function dbHealth(): Promise<"ok" | "unreachable"> {
  try {
    const resolved = await resolveDatabase();
    if (!resolved.ok) return "unreachable";
    await sql()`select 1`;
    return "ok";
  } catch (err) {
    console.error("database health check failed:", err instanceof Error ? err.message : err);
    return "unreachable";
  }
}

/** Closes the shared client (tests and CLI only). */
export async function dbClose(): Promise<void> {
  if (g.__nightshiftSql) {
    await g.__nightshiftSql.end({ timeout: 5 }).catch(() => undefined);
    g.__nightshiftSql = undefined;
  }
  g.__nightshiftMigrated = undefined;
  // Let the next caller re-probe candidates (CLI and tests run repeatedly).
  g.__nightshiftResolving = undefined;
  g.__nightshiftActiveUrl = undefined;
  // A fresh client starts with a closed breaker: tests and CLI runs must not
  // inherit an open state from a previous run in the same process.
  g.__nightshiftBreaker = { failures: 0, openUntil: 0 };
}

/* ------------------------------------------------------------------ */
/* Versioned migrations                                                 */
/* ------------------------------------------------------------------ */

export const MIGRATIONS: Array<{ version: number; name: string; statements: string[] }> = [
  {
    version: 1,
    name: "initialize document tables, dedup table, leases and indexes",
    statements: [
      `create table if not exists ns_migrations (
         version integer primary key,
         name text not null,
         applied_at timestamptz not null default now()
       )`,
      `create table if not exists ns_tasks (
         id text primary key,
         created_at bigint not null,
         state text not null,
         data jsonb not null
       )`,
      `create index if not exists ns_tasks_created_idx on ns_tasks (created_at desc)`,
      `create index if not exists ns_tasks_state_idx on ns_tasks (state)`,
      `create table if not exists ns_watches (
         id text primary key,
         created_at bigint not null,
         data jsonb not null
       )`,
      `create index if not exists ns_watches_created_idx on ns_watches (created_at desc)`,
      `create table if not exists ns_kv (
         name text primary key,
         data jsonb not null,
         updated_at timestamptz not null default now()
       )`,
      `create table if not exists ns_seen_updates (
         update_id bigint primary key,
         seen_at timestamptz not null default now()
       )`,
      `create table if not exists ns_leases (
         name text primary key,
         pid integer not null,
         expires_at timestamptz not null
       )`,
    ],
  },
  {
    version: 2,
    name: "miner execution log",
    statements: [
      `create table if not exists ns_miner_runs (
         id text primary key,
         ts bigint not null,
         slug text not null,
         data jsonb not null
       )`,
      `create index if not exists ns_miner_runs_ts_idx on ns_miner_runs (ts desc)`,
      `create index if not exists ns_miner_runs_slug_idx on ns_miner_runs (slug)`,
    ],
  },
  {
    version: 3,
    name: "cascade discovery findings ledger (append-only)",
    statements: [
      `create table if not exists ns_cascade_findings (
         id text primary key,
         incident_id text not null,
         first_seen_at bigint not null,
         data jsonb not null
       )`,
      `create index if not exists ns_cascade_findings_incident_idx on ns_cascade_findings (incident_id, first_seen_at desc)`,
    ],
  },
];

/**
 * Applies all pending migrations. Safe to call from every cold serverless
 * instance and from the db:migrate CLI: statement list is explicitly
 * idempotent, and each applied version is recorded exactly once.
 *
 * Single-flight per process, and the success is remembered. Two migrations
 * running at once deadlock on the schema tables and never return; a page that
 * reads two collections in parallel (Promise.all) does exactly that on its very
 * first request against a cold instance, which is how a request could hang
 * forever with a perfectly healthy database.
 */
export function dbMigrate(): Promise<Array<{ version: number; name: string }>> {
  if (g.__nightshiftMigrated) return g.__nightshiftMigrated;
  const attempt = runMigrations();
  g.__nightshiftMigrated = attempt;
  // A failed migration must be retried by the next caller instead of being
  // cached as the permanent answer for this process.
  attempt.catch(() => {
    if (g.__nightshiftMigrated === attempt) g.__nightshiftMigrated = undefined;
  });
  return attempt;
}

async function runMigrations(): Promise<Array<{ version: number; name: string }>> {
  const resolved = await resolveDatabase();
  if (!resolved.ok) {
    const detail = resolved.tried.map((t) => `${t.host}: ${t.error ?? "unknown"}`).join("; ");
    throw new Error(`no reachable database (${detail || "nothing configured"})`);
  }
  const client = sql();
  const applied: Array<{ version: number; name: string }> = [];
  await client`create table if not exists ns_migrations (
    version integer primary key,
    name text not null,
    applied_at timestamptz not null default now()
  )`;
  for (const migration of MIGRATIONS) {
    const done = await client`select version from ns_migrations where version = ${migration.version}`;
    if (done.length > 0) continue;
    for (const statement of migration.statements) {
      await client.unsafe(statement);
    }
    await client`insert into ns_migrations (version, name) values (${migration.version}, ${migration.name})
      on conflict (version) do nothing`;
    applied.push({ version: migration.version, name: migration.name });
  }
  return applied;
}

export { sql as dbSql };
