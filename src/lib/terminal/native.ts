import { telegraphNodeUrl } from "@/lib/telegraph/client";
import type { AskRequestSpec } from "@/lib/terminal/ask";

/** The node's native pinned-ask form: pin the HTTP call itself. */
export interface NativeAskBody {
  method: "GET" | "POST";
  endpoint: string;
  payload: Record<string, unknown>;
}

/** Read a native ask body, ignoring extra fields such as miner/approved/offer. */
export function asNativeAskBody(value: unknown): NativeAskBody | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const b = value as Record<string, unknown>;
  const method = typeof b.method === "string" ? b.method.toUpperCase() : "";
  if (method !== "GET" && method !== "POST") return null;
  if (typeof b.endpoint !== "string" || !b.endpoint.startsWith("/")) return null;
  if (!b.payload || typeof b.payload !== "object" || Array.isArray(b.payload)) return null;
  return { method, endpoint: b.endpoint, payload: b.payload as Record<string, unknown> };
}

/**
 * Build a native pinned body from the node catalog for one pinned miner.
 *
 * Some miners are accepted by the node's canonical pinned route only with the
 * native form (the miner's own endpoint + payload). We use this as a fallback
 * after a canonical pinned ask is refused with 503 "could not route".
 * Returns null when the endpoint cannot be chosen confidently.
 */
export async function resolvePinnedNativeBody(
  minerId: string,
  spec: AskRequestSpec,
): Promise<{ body: NativeAskBody; minerId: string } | null> {
  if (spec.rawBody !== undefined) return null;
  const payload: Record<string, unknown> =
    spec.params && typeof spec.params === "object" && !Array.isArray(spec.params)
      ? (spec.params as Record<string, unknown>)
      : spec.query
        ? { query: spec.query }
        : {};
  if (Object.keys(payload).length === 0) return null;

  let catalog: unknown = null;
  try {
    const res = await fetch(`${telegraphNodeUrl()}/api/miners`, {
      next: { revalidate: 900 },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    catalog = await res.json();
  } catch {
    return null;
  }
  const raw = catalog as { miners?: unknown[]; data?: unknown[] } | unknown[];
  const list = Array.isArray(raw) ? raw : (raw?.miners ?? raw?.data ?? []);
  const miner = (Array.isArray(list) ? list : []).find(
    (m) =>
      typeof m === "object" &&
      m !== null &&
      (String((m as { id?: unknown }).id) === String(minerId) ||
        (m as { slug?: unknown }).slug === minerId),
  ) as
    | { id?: string | number; endpoints?: Array<{ path?: string; method?: string; description?: string }> }
    | undefined;
  const endpoints = Array.isArray(miner?.endpoints) ? miner!.endpoints : [];
  if (endpoints.length === 0) return null;

  const intent = spec.intent?.toUpperCase();
  const matching = intent
    ? endpoints.find((e) => typeof e.description === "string" && e.description.toUpperCase().includes(intent))
    : undefined;
  const chosen = matching ?? (endpoints.length === 1 ? endpoints[0] : undefined);
  if (!chosen?.path) return null;
  return {
    body: {
      method: chosen.method === "POST" ? "POST" : "GET",
      endpoint: chosen.path,
      payload,
    },
    // The node's native pinned form requires the numeric registration id;
    // its slug form answers "miner not found".
    minerId: miner?.id != null ? String(miner.id) : minerId,
  };
}
