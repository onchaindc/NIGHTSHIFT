import { headers } from "next/headers";
import Link from "next/link";
import { originFromHeaders, runFleetStatus } from "@/lib/fleet-status";

export const metadata = { title: "Fleet status — live cross-check" };
export const dynamic = "force-dynamic";

/**
 * The public fleet-status page: NIGHTSHIFT cross-checks its own
 * specialists — the same keyless reads an external caller makes — and
 * publishes exactly what came back: verdicts, latencies, honest refusals
 * and failures alike. A specialist that refuses because the world has no
 * answer today still counts as alive; only a dead endpoint, an error or a
 * receiptless reply is shown as failed. The snapshot refreshes at most
 * every 15 minutes and is warmed daily by the scheduler tick; the same
 * data is available as JSON at /api/fleet-status.
 */

const latClass = (ms: number) => (ms < 1500 ? "text-teal" : ms < 5000 ? "text-ink-soft" : "text-amber-600");

export default async function StatusPage() {
  const status = await runFleetStatus(originFromHeaders(await headers()));
  const failed = status.results.filter((r) => !r.alive);

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
      <header>
        <p className="x-label">Fleet status</p>
        <h1 className="x-display-1 mt-2 text-ink">We monitor ourselves, publicly</h1>
        <p className="mt-3 max-w-[62ch] text-[15px] leading-relaxed text-ink-soft">
          Every specialist below was probed with a real, keyless question — the same read any external caller
          makes. Verdicts, latencies and honest refusals are shown exactly as the wire returned them: a
          specialist that says &ldquo;no answer exists, so I refuse to guess&rdquo; is alive and working; only
          dead endpoints and receiptless failures are listed as failed.
        </p>
      </header>

      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { k: "Alive", v: `${status.aliveCount}/${status.total}` },
          { k: "Answered with a read", v: `${status.answeredCount}/${status.total}` },
          { k: "Failed", v: `${failed.length}`, bad: failed.length > 0 },
          { k: "Cross-check took", v: `${(status.durationMs / 1000).toFixed(1)}s` },
        ].map((c) => (
          <div key={c.k} className="rounded-xl border border-edge bg-panel px-3.5 py-3">
            <p className="text-[11px] font-medium uppercase tracking-wide text-ink-faint">{c.k}</p>
            <p className={`mt-1 text-xl font-semibold ${c.bad ? "text-red-600" : "text-ink"}`}>{c.v}</p>
          </div>
        ))}
      </div>
      <p className="mt-2 text-[12px] text-ink-faint">
        Snapshot {status.checkedAt} · machine-readable:{" "}
        <a className="underline decoration-edge-strong underline-offset-2 hover:text-ink" href="/api/fleet-status">
          /api/fleet-status
        </a>
      </p>

      <div className="mt-6 overflow-x-auto rounded-xl border border-edge">
        <table className="w-full min-w-[640px] border-collapse text-[12.5px]">
          <thead>
            <tr className="bg-panel text-left text-[11px] uppercase tracking-wide text-ink-faint">
              <th className="px-3.5 py-2 font-medium">Specialist</th>
              <th className="px-3.5 py-2 font-medium">State</th>
              <th className="px-3.5 py-2 font-medium">Verdict</th>
              <th className="px-3.5 py-2 font-medium">Latency</th>
              <th className="px-3.5 py-2 font-medium">Receipt on the wire</th>
            </tr>
          </thead>
          <tbody>
            {status.results.map((r) => (
              <tr key={r.slug} className="border-t border-edge">
                <td className="px-3.5 py-2">
                  <code className="font-medium text-teal">{r.slug}</code>
                  <span className="block text-[11px] text-ink-faint">{r.label}</span>
                </td>
                <td className="px-3.5 py-2">
                  {r.answered ? (
                    <span className="text-teal">answered</span>
                  ) : r.alive ? (
                    <span className="text-ink-soft">alive · honest refusal</span>
                  ) : (
                    <span className="font-medium text-red-600">FAILED</span>
                  )}
                </td>
                <td className="px-3.5 py-2 text-ink-soft">{r.verdict ?? "—"}</td>
                <td className={`px-3.5 py-2 font-medium ${latClass(r.latencyMs)}`}>{r.latencyMs} ms</td>
                <td className="max-w-[360px] px-3.5 py-2 text-ink-soft">
                  <span className="line-clamp-2">{r.excerpt ?? "—"}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="mt-4 text-[12.5px] leading-relaxed text-ink-faint">
        Want to check us yourself instead? Every endpoint is free and keyless — see the{" "}
        <Link className="underline decoration-edge-strong underline-offset-2 hover:text-ink" href="/developers#connect">
          Connect
        </Link>{" "}
        page for the MCP server and the plain curl, or the{" "}
        <Link className="underline decoration-edge-strong underline-offset-2 hover:text-ink" href="/miners">
          Miners
        </Link>{" "}
        directory for each endpoint&apos;s shape.
      </p>
    </div>
  );
}
