import { NextRequest, NextResponse } from "next/server";
import { getTask } from "@/lib/engine/store";
import { listFollowUpChildren } from "@/lib/mind/followups";
import { taskForCaller } from "@/lib/api/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/tasks/:id/followups - the req 4.6 loop's read side: the followup
 * children one completed investigation fired (free re-runs of the same desk
 * with the same inputs), each projected at the caller's clearance exactly
 * like /api/tasks (full record with the event timeline for the operator or
 * the owner, discovery-level projection for anonymous callers). 404 when the
 * parent id is unknown — never a fabricated lineage. An empty list means the
 * loop found nothing open (or the parent predates the loop); the parent's
 * followups_fired event carries the why.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const parent = await getTask(id);
  if (!parent) return NextResponse.json({ error: `task ${id} not found` }, { status: 404 });
  const children = await listFollowUpChildren(id);
  const followups = children.map((child) => {
    const view = taskForCaller(req, child);
    return { task: view.task, redacted: view.redacted };
  });
  return NextResponse.json({
    parentTaskId: id,
    count: followups.length,
    followups,
  });
}
