import { NextRequest, NextResponse } from "next/server";
import { getRescanJob, listRescans, registerRescan, type RegisterInput } from "@/lib/rescan";

/**
 * Scheduled re-scan registry (build-plan feature 3) — POST registers a
 * package@version watch with an HTTPS webhook and runs the baseline scan
 * immediately; GET returns one job (by id) or the bounded list. Scan
 * execution happens on the cron tick (/api/miner/rescan/tick, lease-guarded);
 * a webhook is only POSTed when a scan actually differs from the last
 * snapshot. A failed scan is recorded as an error and retried — never
 * reported as "no vulnerabilities".
 *
 * Not on the node's miner roster — a plain handler, no activity log.
 */
export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(req: NextRequest): Promise<NextResponse> {
  let input: Partial<RegisterInput> & Record<string, unknown> = {};
  try {
    const text = await req.text();
    if (text.trim()) input = JSON.parse(text) as typeof input;
  } catch {
    input = {};
  }
  const url = new URL(req.url);
  const qp = (k: string): string | undefined => (input[k] as string) ?? url.searchParams.get(k) ?? undefined;
  const intervalRaw = input.interval_minutes ?? url.searchParams.get("interval_minutes");
  try {
    const { job, baseline } = await registerRescan({
      package: qp("package") ?? "",
      version: qp("version") ?? "",
      webhook_url: qp("webhook_url") ?? "",
      interval_minutes: intervalRaw !== undefined ? Number(intervalRaw) : undefined,
      system: qp("system") === "pypi" ? "pypi" : "npm",
    });
    return NextResponse.json(
      {
        available: true,
        verdict: "rescan_registered",
        job: {
          id: job.id,
          package: job.package,
          version: job.version,
          webhook_url: job.webhook_url,
          interval_minutes: job.interval_minutes,
          next_scan_at: new Date(job.next_scan_at).toISOString(),
          last_error: job.last_error,
        },
        baseline: {
          verdict: baseline.verdict,
          available: baseline.available,
          dependencies_scanned: baseline.dependencies_scanned,
          direct_vuln_count: baseline.direct_vuln_count,
          transitive_vuln_count: baseline.transitive_vuln_count,
          top_id: baseline.id,
          top_cvss: baseline.score,
          partial: baseline.partial,
          reason: baseline.reason,
          source: baseline.source,
          retrieved_at: baseline.retrieved_at,
        },
        confidence: baseline.available ? 0.95 : 0.3,
        reason: baseline.available
          ? `Re-scan watch registered for ${job.package} ${job.version}: baseline snapshot taken (${baseline.vulns.length} vulnerabilities); the webhook fires only on a real diff.`
          : `Re-scan watch registered, but the baseline scan did not answer — the job will retry on the next tick and no webhook fires until a snapshot exists.`,
        source: "OSV.dev + deps.dev via the cve miner's scan path",
        retrieved_at: new Date().toISOString(),
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      {
        available: false,
        verdict: "registration_refused",
        confidence: 0,
        reason: err instanceof Error ? err.message : String(err),
        source: "rescan registry",
        retrieved_at: new Date().toISOString(),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const id = url.searchParams.get("id");
  if (id) {
    const job = await getRescanJob(id);
    if (!job) {
      return NextResponse.json(
        { available: false, verdict: "not_found", confidence: 0.9, reason: `No re-scan job with id ${id}.`, retrieved_at: new Date().toISOString() },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      {
        available: true,
        verdict: "rescan_status",
        job: {
          ...job,
          next_scan_at: new Date(job.next_scan_at).toISOString(),
          last_scan_at: job.last_scan_at ? new Date(job.last_scan_at).toISOString() : null,
          last_change_at: job.last_change_at ? new Date(job.last_change_at).toISOString() : null,
          webhook_last_at: job.webhook_last_at ? new Date(job.webhook_last_at).toISOString() : null,
        },
        confidence: 0.95,
        reason: `Re-scan job state for ${job.package} ${job.version}.`,
        retrieved_at: new Date().toISOString(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  const jobs = await listRescans();
  return NextResponse.json(
    {
      available: true,
      verdict: "rescan_list",
      count: jobs.length,
      jobs: jobs.map((j) => ({ id: j.id, package: j.package, version: j.version, interval_minutes: j.interval_minutes, last_change_at: j.last_change_at ? new Date(j.last_change_at).toISOString() : null, webhook_last_status: j.webhook_last_status })),
      confidence: 0.95,
      reason: `${jobs.length} registered re-scan watch(es).`,
      retrieved_at: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
