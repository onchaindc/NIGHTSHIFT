import { NextRequest, NextResponse } from "next/server";

import { persistence } from "@/lib/storage";
import type { EngineRun } from "@/lib/cascade/engine";

export const runtime = "nodejs";

const MAX_SNAPSHOT_BYTES = 1_000_000;

function shareName(id: string): string {
  return `cascade-share-${id}`;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: { snapshot?: unknown } = {};
  try {
    body = (await req.json()) as { snapshot?: unknown };
  } catch {
    return NextResponse.json({ error: "body must be JSON: { snapshot }" }, { status: 400 });
  }
  const snapshot = body?.snapshot ?? body;
  let json = "";
  try {
    json = JSON.stringify(snapshot);
  } catch {
    return NextResponse.json({ error: "snapshot must be JSON-serialisable" }, { status: 400 });
  }
  if (json.length === 0 || json === "undefined") {
    return NextResponse.json({ error: "snapshot is required" }, { status: 400 });
  }
  if (json.length > MAX_SNAPSHOT_BYTES) {
    return NextResponse.json({ error: "snapshot is too large to share" }, { status: 413 });
  }

  const id = crypto.randomUUID();
  try {
    await persistence().writeNamed(shareName(id), {
      id,
      createdAt: Date.now(),
      snapshot,
    });
  } catch (err) {
    return NextResponse.json(
      { error: `could not store the share: ${err instanceof Error ? err.message : "unknown"}` },
      { status: 500 },
    );
  }
  return NextResponse.json(
    { id, url: `/cascade?share=${id}` },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const id = req.nextUrl.searchParams.get("id");
  if (!id || !/^[a-zA-Z0-9-]{8,64}$/.test(id)) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }
  let doc: { id?: string; snapshot?: unknown } | null = null;
  try {
    doc = await persistence().readNamed<{ id?: string; snapshot?: unknown }>(shareName(id));
  } catch (err) {
    return NextResponse.json(
      { error: `could not read the share: ${err instanceof Error ? err.message : "unknown"}` },
      { status: 500 },
    );
  }
  if (!doc) {
    return NextResponse.json({ error: "share not found" }, { status: 404 });
  }
  return NextResponse.json(
    { id, snapshot: doc.snapshot ?? doc },
    { headers: { "Cache-Control": "no-store" } },
  );
}

// Keep the type referenced so future callers can import it from here if needed.
export type { EngineRun as CascadeEngineRun } from "@/lib/cascade/engine";
