/**
 * The Autonomous Financial Intelligence agent's endpoints (#14).
 *
 * GET  — the latest persisted report (public projection: purchased answers,
 *        tx hashes, signal hashes and the ledger position; nothing secret).
 * POST — run the agent NOW: it spends the operator's payer key on real x402
 *        purchases (ceiling enforced inside the rails BEFORE any signature),
 *        records every settlement in the business ledger (#15), composes the
 *        report and persists it. Operator-only: the money being spent is the
 *        operator's.
 */

import { NextResponse, type NextRequest } from "next/server";
import { callerIdentity } from "@/lib/api/auth";
import { runFinancialIntelligenceAgent } from "@/lib/monad/financial-agent";
import { persistence } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Two paid asks (probe + sign + settle each) inside one request.
export const maxDuration = 120;

const REPORT_DOC = "monad-financial-agent-report";

export async function GET(): Promise<Response> {
  try {
    const stored = await persistence().readNamed<{ report?: unknown; updatedAt?: string }>(REPORT_DOC);
    if (!stored?.report) {
      return NextResponse.json(
        { report: null, note: "no agent run recorded yet — POST to run one (operator only; it spends real cents)" },
      );
    }
    return NextResponse.json({ report: stored.report, updatedAt: stored.updatedAt ?? null });
  } catch (err) {
    return NextResponse.json(
      { report: null, error: err instanceof Error ? err.message : "report read failed" },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const identity = callerIdentity(req);
  if (identity.kind !== "operator") {
    return NextResponse.json(
      { error: "only the operator can run the financial agent — it spends the payer wallet's USDC on paid intelligence" },
      { status: identity.kind === "anonymous" ? 401 : 403 },
    );
  }
  try {
    const report = await runFinancialIntelligenceAgent();
    return NextResponse.json({ report });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message.slice(0, 300) : "agent run failed" },
      { status: 502 },
    );
  }
}
