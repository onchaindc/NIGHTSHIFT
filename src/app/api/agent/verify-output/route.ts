import { NextResponse } from "next/server";

import {
  PramanVerifyError,
  verifyOutputWithPraman,
} from "@/lib/praman";

/**
 * POST /api/agent/verify-output
 *
 * Cross-verify an agent answer's claims with Praman Desk (Telegraph miner
 * #6314, independently operated) — the #55 funded-workflow companion.
 * Keyless, free, and payment-path-free: the bundle is forwarded to the
 * verifier and its verdict is returned VERBATIM plus provenance. Nothing
 * here signs, pays, edits, or re-grades the verdict.
 *
 * Body: { question?: string; answer?: string; evidence?: unknown[] }
 * At least one of question/answer is required; caps keep the proxy cheap.
 */
export const maxDuration = 30;

const MAX_QUESTION = 600;
const MAX_ANSWER = 8000;
const MAX_EVIDENCE = 20;

export async function POST(req: Request) {
  let body: { question?: unknown; answer?: unknown; evidence?: unknown };
  try {
    body = (await req.json()) as { question?: unknown; answer?: unknown; evidence?: unknown };
  } catch {
    return NextResponse.json({ error: "Send application/json with { question?, answer?, evidence? }." }, { status: 400 });
  }

  const question = typeof body.question === "string" ? body.question : "";
  const answer = typeof body.answer === "string" ? body.answer : "";
  if (!question.trim() && !answer.trim()) {
    return NextResponse.json({ error: "Provide a question, an answer, or both." }, { status: 400 });
  }
  if (question.length > MAX_QUESTION) {
    return NextResponse.json({ error: `Keep the question under ${MAX_QUESTION} characters.` }, { status: 400 });
  }
  if (answer.length > MAX_ANSWER) {
    return NextResponse.json({ error: `Keep the answer under ${MAX_ANSWER} characters.` }, { status: 400 });
  }
  let evidence: unknown[] | undefined;
  if (body.evidence !== undefined) {
    if (!Array.isArray(body.evidence) || body.evidence.length > MAX_EVIDENCE) {
      return NextResponse.json({ error: `evidence must be an array of at most ${MAX_EVIDENCE} items.` }, { status: 400 });
    }
    evidence = body.evidence;
  }

  try {
    const verification = await verifyOutputWithPraman({ question, answer, evidence });
    return NextResponse.json({ status: verification.verdict, verification });
  } catch (err) {
    if (err instanceof PramanVerifyError) {
      return NextResponse.json({ error: err.message }, { status: 502 });
    }
    throw err;
  }
}
