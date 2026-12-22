/**
 * Scheduled re-scan with diff and webhook (build-plan feature 3).
 *
 * A caller registers a package@version watch with an HTTPS webhook; the
 * deployment scans it on a persisted schedule (Vercel cron → the tick route,
 * lease-guarded so overlapping cron invocations cannot double-run), diffs the
 * new scan against the last snapshot and — only when something actually
 * changed — POSTs the diff to the webhook. Nothing is inferred: a failed scan
 * is recorded as an error and retried next tick, never reported as "no
 * vulnerabilities".
 *
 * Persistence rides the shared persistence layer (postgres when configured,
 * file otherwise) — named documents for jobs, an index document, and a lease
 * for tick exclusivity. Scan frequency is bounded by the cron schedule
 * (currently daily); a job's interval only aligns ticks to days, it cannot
 * make the deployment scan more often than the cron fires.
 */

import { persistence } from "@/lib/storage";
import { assertPublicTarget } from "@/lib/watch/ssrf";
import { buildPackageScan } from "@/app/api/miner/cve/route";
import type { CveMinerAnswer, PkgRequest } from "@/app/api/miner/cve/route";

export interface ScanSnapshot {
  /** Sorted `${osv_id}@${package}@${version}` keys — the diff's base. */
  vuln_key: string;
  count: number;
  direct: number;
  transitive: number;
  top: string | null;
  top_score: number | null;
  partial: boolean;
}

export interface ScanDiff {
  changed: boolean;
  added: string[];
  removed: string[];
  count_before: number | null;
  count_after: number;
  top_changed: boolean;
}

export interface RescanJob {
  id: string;
  package: string;
  version: string;
  system: "npm" | "pypi";
  webhook_url: string;
  interval_minutes: number;
  created_at: number;
  last_scan_at: number | null;
  next_scan_at: number;
  last_snapshot: ScanSnapshot | null;
  last_diff: ScanDiff | null;
  last_change_at: number | null;
  webhook_last_status: "delivered" | "failed" | null;
  webhook_last_at: number | null;
  webhook_attempts: number;
  last_error: string | null;
}

const INDEX_DOC = "rescan-job-index";
const JOB_PREFIX = "rescan-job:";
const LEASE_NAME = "rescan-tick";
const WEBHOOK_TIMEOUT_MS = 5_000;

function snapshotOf(env: CveMinerAnswer): ScanSnapshot {
  const keys = env.vulns.map((v) => `${v.osv_id}@${v.package}@${v.version}`).sort();
  const direct = env.vulns.filter((v) => !v.is_transitive).length;
  return {
    vuln_key: keys.join("|"),
    count: env.vulns.length,
    direct,
    transitive: env.vulns.length - direct,
    top: env.id,
    top_score: env.score,
    partial: env.partial === true,
  };
}

function diffOf(before: ScanSnapshot | null, after: ScanSnapshot): ScanDiff {
  if (!before) return { changed: false, added: [], removed: [], count_before: null, count_after: after.count, top_changed: false };
  const beforeKeys = new Set(before.vuln_key ? before.vuln_key.split("|") : []);
  const afterKeys = new Set(after.vuln_key ? after.vuln_key.split("|") : []);
  const added = [...afterKeys].filter((k) => !beforeKeys.has(k));
  const removed = [...beforeKeys].filter((k) => !afterKeys.has(k));
  return {
    changed: added.length > 0 || removed.length > 0 || before.top_score !== after.top_score || before.partial !== after.partial,
    added,
    removed,
    count_before: before.count,
    count_after: after.count,
    top_changed: before.top !== after.top || before.top_score !== after.top_score,
  };
}

export interface RegisterInput {
  package: string;
  version: string;
  webhook_url: string;
  interval_minutes?: number;
  system?: "npm" | "pypi";
}

const NAME_RE = /^(@?[a-z0-9][a-z0-9-._]{0,60})$/i;

export async function registerRescan(input: RegisterInput, now = Date.now()): Promise<{ job: RescanJob; baseline: CveMinerAnswer }> {
  const pkgName = (input.package ?? "").trim();
  const version = (input.version ?? "").trim();
  const webhook = (input.webhook_url ?? "").trim();
  const system: RescanJob["system"] = input.system === "pypi" ? "pypi" : "npm";
  if (!NAME_RE.test(pkgName)) throw new Error("package must be a bare npm/PyPI name (no version) — a wrong-version scan would fabricate an answer");
  if (!/^\d+\.\d+/.test(version)) throw new Error("version must be explicit (e.g. 4.17.0) — a bare name is never guessed at");
  let parsed: URL;
  try {
    parsed = new URL(webhook);
  } catch {
    throw new Error("webhook_url must be an absolute URL");
  }
  if (parsed.protocol !== "https:") throw new Error("webhook_url must be https:// — the deployment will POST scan diffs to it");
  // SSRF discipline: the deployment will later POST to this URL, so the host
  // must resolve public — private/link-local/metadata targets are refused now.
  await assertPublicTarget(webhook);
  const interval = Math.min(10_080, Math.max(60, Math.round(input.interval_minutes ?? 1_440)));

  const pkg: PkgRequest = { name: pkgName.replace(/^@/, ""), version, system };
  const baseline = await buildPackageScan(pkg);
  const job: RescanJob = {
    id: `rescan-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    package: pkg.name,
    version,
    system,
    webhook_url: webhook,
    interval_minutes: interval,
    created_at: now,
    last_scan_at: now,
    next_scan_at: now + interval * 60_000,
    last_snapshot: baseline.available ? snapshotOf(baseline) : null,
    last_diff: null,
    last_change_at: null,
    webhook_last_status: null,
    webhook_last_at: null,
    webhook_attempts: 0,
    last_error: baseline.available ? null : `baseline scan did not answer: ${baseline.reason}`,
  };
  const db = persistence();
  await db.writeNamed(JOB_PREFIX + job.id, job);
  await db.updateNamed<string[]>(INDEX_DOC, (ids) => [...(ids ?? []), job.id]);
  return { job, baseline };
}

export async function getRescanJob(id: string): Promise<RescanJob | null> {
  return persistence().readNamed<RescanJob>(JOB_PREFIX + id);
}

export async function listRescans(): Promise<RescanJob[]> {
  const db = persistence();
  const ids = (await db.readNamed<string[]>(INDEX_DOC)) ?? [];
  const docs = await db.readManyNamed<RescanJob>(ids.map((id) => JOB_PREFIX + id));
  return docs.filter((d): d is RescanJob => d !== null).sort((a, b) => b.created_at - a.created_at).slice(0, 100);
}

/** Mutate one job doc atomically; false when the doc vanished mid-tick. */
async function mutateJob(id: string, mutate: (cur: RescanJob) => void): Promise<boolean> {
  try {
    await persistence().updateNamed<RescanJob>(JOB_PREFIX + id, (cur) => {
      if (!cur) throw new Error("rescan job doc vanished mid-tick");
      mutate(cur);
      return cur;
    });
    return true;
  } catch (err) {
    if (err instanceof Error && err.message.includes("vanished")) return false;
    throw err;
  }
}

async function deliverWebhook(job: RescanJob, diff: ScanDiff, receipt: CveMinerAnswer, now: number): Promise<"delivered" | "failed"> {
  const payload = {
    event: "rescan_change",
    job_id: job.id,
    package: job.package,
    version: job.version,
    changed_at: new Date(now).toISOString(),
    diff,
    receipt_summary: {
      verdict: receipt.verdict,
      dependencies_scanned: receipt.dependencies_scanned,
      direct_vuln_count: receipt.direct_vuln_count,
      transitive_vuln_count: receipt.transitive_vuln_count,
      top_id: receipt.id,
      top_cvss: receipt.score,
      source: receipt.source,
    },
  };
  try {
    const res = await fetch(job.webhook_url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "nightshift-rescan/1.0" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      cache: "no-store",
    });
    return res.ok ? "delivered" : "failed";
  } catch {
    return "failed";
  }
}

export interface TickSummary {
  checked: number;
  changed: number;
  delivered: number;
  failed: number;
  skipped_lease: boolean;
  errors: string[];
}

/** Scan every due job, diff, deliver webhooks. Lease-guarded. */
export async function runDueRescans(now = Date.now()): Promise<TickSummary> {
  const summary: TickSummary = { checked: 0, changed: 0, delivered: 0, failed: 0, skipped_lease: false, errors: [] };
  const db = persistence();
  const release = await db.acquireLease(LEASE_NAME, 120_000);
  if (!release) {
    summary.skipped_lease = true;
    return summary;
  }
  try {
    const jobs = await listRescans();
    for (const job of jobs) {
      if (job.next_scan_at > now) continue;
      summary.checked += 1;
      await mutateJob(job.id, (cur) => {
        cur.last_scan_at = now;
        cur.next_scan_at = now + cur.interval_minutes * 60_000;
      });
      let env: CveMinerAnswer;
      try {
        env = await buildPackageScan({ name: job.package, version: job.version, system: job.system });
      } catch (err) {
        summary.errors.push(`${job.package}@${job.version}: ${err instanceof Error ? err.message : String(err)}`);
        await mutateJob(job.id, (cur) => {
          cur.last_error = `scan failed: ${err instanceof Error ? err.message : String(err)}`;
        });
        continue;
      }
      if (!env.available) {
        // A failed scan is recorded as an error and retried next tick —
        // it is never folded into "no vulnerabilities".
        await mutateJob(job.id, (cur) => {
          cur.last_error = `scan did not answer: ${env.reason}`;
        });
        summary.errors.push(`${job.package}@${job.version}: scan did not answer`);
        continue;
      }
      const snapshot = snapshotOf(env);
      const diff = diffOf(job.last_snapshot, snapshot);
      await mutateJob(job.id, (cur) => {
        cur.last_snapshot = snapshot;
        cur.last_diff = diff;
        cur.last_error = null;
        if (diff.changed) cur.last_change_at = now;
      });
      if (diff.changed) {
        summary.changed += 1;
        const status = await deliverWebhook(job, diff, env, now);
        await mutateJob(job.id, (cur) => {
          cur.webhook_last_status = status;
          cur.webhook_last_at = now;
          cur.webhook_attempts = (cur.webhook_attempts ?? 0) + 1;
        });
        if (status === "delivered") summary.delivered += 1;
        else summary.failed += 1;
      }
    }
    return summary;
  } finally {
    await release();
  }
}
