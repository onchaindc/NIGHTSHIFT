import { NextRequest, NextResponse } from "next/server";
import { createWatch, listWatches, WatchValidationError } from "@/lib/watch/store";
import { requestAuthorized } from "@/lib/api/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/watches - all configured watches, operator-gated. The configs name
 * the deployment's private monitoring targets (URLs, repos, counterparties) —
 * the same operational data the task gate protects — so the list is no longer
 * handed to anonymous callers. POST has always been gated; the GET hole is
 * closed to match it. The operator console reads this with its session cookie.
 * POST /api/watches - create a watch. Never fetches anything and never
 * spends; it only validates and stores configuration.
 */
export async function GET(req: NextRequest) {
  if (!requestAuthorized(req)) {
    return NextResponse.json(
      { error: "authorization required: watch configurations are operator-only (NIGHTSHIFT_API_TOKEN)" },
      { status: 401 },
    );
  }
  const watches = await listWatches();
  return NextResponse.json({ watches });
}

export async function POST(req: NextRequest) {
  if (!requestAuthorized(req)) {
    return NextResponse.json({ error: "authorization required: this deployment gates watch creation behind a bearer token (NIGHTSHIFT_API_TOKEN)" }, { status: 401 });
  }
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }
  try {
    const watch = await createWatch({
      name: typeof body.name === "string" ? body.name : "",
      protocol: typeof body.protocol === "string" ? body.protocol : "",
      sources: Array.isArray(body.sources) ? (body.sources as Array<{ type?: unknown; label?: unknown; target?: unknown }>).map((s) => ({ type: String(s.type ?? ""), label: typeof s.label === "string" ? s.label : undefined, target: String(s.target ?? "") })) : [],
      spendLimitUsdCents: typeof body.spendLimitUsdCents === "number" && body.spendLimitUsdCents > 0 ? body.spendLimitUsdCents : undefined,
      requiresApprovalForPaid: body.requiresApprovalForPaid === true,
      telegramChatId: typeof body.telegramChatId === "string" || typeof body.telegramChatId === "number" ? body.telegramChatId : null,
    });
    return NextResponse.json({ watch }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof WatchValidationError) return NextResponse.json({ error: message }, { status: 400 });
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
