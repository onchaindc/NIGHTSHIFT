import { randomUUID } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import { fetchIntents } from "@/lib/explorer/network";
import { originFromHeaders } from "@/lib/fleet-status";
import { getHiveRun, listHiveRuns, runHive, saveHiveRun } from "@/lib/hive/run";

/**
 * Beehive orchestration endpoint (free keyless runs only).
 *
 *   POST { question }  → plan the agent team, run it in parallel, verify, store
 *   GET                → recent runs, newest first (including in-flight runs)
 *   GET ?id=<runId>    → one run
 *
 * The run is persisted at every state change (planned → each agent running /
 * done → verifying → final), so the Hive dashboard can poll GET and show each
 * agent and the verifier result live while the POST is still in flight.
 *
 * No wallet spend: agents are this deployment's own keyless /api/miner/*
 * specialists ($0). Intents with no NIGHTSHIFT miner are named as uncovered
 * instead of being sent to a paid provider.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_QUESTION = 1000;

export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: { question?: unknown };
  try {
    body = (await req.json()) as { question?: unknown };
  } catch {
    return NextResponse.json(
      { error: "Send application/json with { question }." },
      { status: 400 },
    );
  }
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) {
    return NextResponse.json({ error: "Provide a question." }, { status: 400 });
  }
  if (question.length > MAX_QUESTION) {
    return NextResponse.json(
      { error: `Keep the question under ${MAX_QUESTION} characters.` },
      { status: 400 },
    );
  }

  const intentsOutcome = await fetchIntents();
  const intents = intentsOutcome.status === "ok" ? intentsOutcome.payload : [];
  const origin = originFromHeaders(req.headers);
  const runId = randomUUID();

  const run = await runHive(question, intents, {
    origin,
    runId,
    onProgress: (snapshot) => saveHiveRun(snapshot),
  });
  // Final save is idempotent (same id, newest copy first).
  await saveHiveRun(run);

  return NextResponse.json({
    run,
    catalog: intentsOutcome.status === "ok" ? { status: "ok" } : { status: "unavailable", detail: intentsOutcome.detail },
  });
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const id = new URL(req.url).searchParams.get("id");
  if (id) {
    const run = await getHiveRun(id);
    if (!run) return NextResponse.json({ error: "Run not found." }, { status: 404 });
    return NextResponse.json({ run });
  }
  const runs = await listHiveRuns(20);
  return NextResponse.json({ runs });
}
