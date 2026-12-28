import { NextRequest, NextResponse } from "next/server";

import { cached, jsonHeaders } from "@/lib/minerx";
import { incidentById, INCIDENTS, LIVE_READ_TARGETS, STOCK_READ_TARGETS } from "@/lib/cascade/incidents";
import { replayAt } from "@/lib/cascade/cascade-ui";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * GET /api/cascade/incidents — the Cascade intelligence substrate for
 * humans and agents alike (req 4.11): the same incidents, evidence and
 * provenance the /cascade map renders.
 *
 * Query:
 *   incidentId=woolworths-2026  — full graph for one incident
 *   at=2026-12-10               — replay: knowledge at that time (req 4.8)
 *   live=1                      — attach live miner receipts (DNS + TLS for
 *                                 the affected organisations' own domains,
 *                                 live share quotes for the ASX-listed ones)
 *                                 read through the deployment's Telegraph-
 *                                 registered specialist miners
 */

interface LiveReceipt {
  nodeId: string;
  domain: string;
  intent: string;
  provider: string;
  endpoint: string;
  verified: boolean;
  summary: string;
  retrievedAt: string;
  reason: string;
}

async function liveRead(origin: string, target: { nodeId: string; domain: string; reason: string }): Promise<LiveReceipt[]> {
  const readOne = async (kind: "dns" | "ssl", intent: string, provider: string): Promise<LiveReceipt | null> => {
    const endpoint = `/api/miner/${kind}?domain=${encodeURIComponent(target.domain)}`;
    try {
      return await cached(`cascade:live:${kind}:${target.domain}`, 300_000, async (): Promise<LiveReceipt> => {
        const res = await fetch(`${origin}${endpoint}`, { signal: AbortSignal.timeout(15_000) });
        const body = (await res.json()) as Record<string, unknown>;
        // The dns/ssl specialist envelopes do not carry a boolean `verified`
        // field: their honest signals are available:true + verdict:"ok"
        // (the reason explains the read) or an explicit refusal/upstream error.
        const available = body.available === true;
        const verdict = String(body.verdict ?? "");
        const okRead = available && (verdict === "ok" || verdict === "pass");
        const detail = body.reason ?? body.answer ?? body.summary ?? body.label ?? body.records ?? "no detail returned";
        return {
          nodeId: target.nodeId,
          domain: target.domain,
          intent,
          provider,
          endpoint,
          verified: okRead,
          summary: okRead ? `${kind.toUpperCase()} read of ${target.domain}: ${String(detail).slice(0, 240)}` : `honest negative: ${String(body.label ?? detail).slice(0, 240)}`,
          retrievedAt: new Date().toISOString(),
          reason: target.reason,
        };
      });
    } catch {
      return {
        nodeId: target.nodeId,
        domain: target.domain,
        intent,
        provider,
        endpoint,
        verified: false,
        summary: "live read failed upstream — reported as a failure, never guessed",
        retrievedAt: new Date().toISOString(),
        reason: target.reason,
      };
    }
  };
  const [dns, ssl] = await Promise.all([
    readOne("dns", "DNS_RECORD_LOOKUP_GENERAL", "nightshift-dns (Telegraph-registered specialist miner)"),
    readOne("ssl", "SSL_VERIFICATION_CERT", "nightshift-ssl (Telegraph-registered specialist miner)"),
  ]);
  return [dns, ssl].filter((r): r is LiveReceipt => r !== null);
}

/** Live share quote for the ASX-listed organisations (nightshift-stock).
 *  The stock envelope IS explicit about its outcome: available:true +
 *  verdict:"quoted" is a live read; stale_quote is labeled staleness —
 *  receipted as a non-verified read, never shown as live. */
async function readStock(origin: string, target: { nodeId: string; ticker: string; reason: string }): Promise<LiveReceipt> {
  const endpoint = `/api/miner/stock?symbol=${encodeURIComponent(target.ticker)}`;
  const provider = "nightshift-stock (Telegraph-registered specialist miner)";
  const intent = "STOCK_PRICE_US_EQUITY";
  const receipt = (verified: boolean, summary: string): LiveReceipt => ({
    nodeId: target.nodeId,
    domain: target.ticker,
    intent,
    provider,
    endpoint,
    verified,
    summary,
    retrievedAt: new Date().toISOString(),
    reason: target.reason,
  });
  try {
    return await cached(`cascade:live:stock:${target.ticker}`, 300_000, async (): Promise<LiveReceipt> => {
      const res = await fetch(`${origin}${endpoint}`, { signal: AbortSignal.timeout(15_000) });
      const body = (await res.json()) as Record<string, unknown>;
      const verdict = String(body.verdict ?? "");
      if (body.available === true && verdict === "quoted") {
        const price = typeof body.price === "number" ? body.price : null;
        const currency = typeof body.currency === "string" ? body.currency : "";
        const asOf = typeof body.market_time === "string" ? body.market_time.slice(0, 10) : "";
        const exchange = typeof body.exchange === "string" ? body.exchange : "";
        return receipt(
          true,
          `Live quote ${target.ticker}: ${currency} ${price ?? "n/a"}${asOf ? ` as of ${asOf}` : ""}${exchange ? ` (${exchange})` : ""} — the share reaction reads live, not from sourced history.`,
        );
      }
      return receipt(false, `honest negative: ${String(body.reason ?? body.label ?? "quote unavailable").slice(0, 200)}`);
    });
  } catch {
    return receipt(false, "live read failed upstream — reported as a failure, never guessed");
  }
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const url = req.nextUrl;
  const incidentId = url.searchParams.get("incidentId");
  const at = url.searchParams.get("at");
  const live = url.searchParams.get("live") === "1";

  const attachLive = async (incidents: typeof INCIDENTS) => {
    if (!live) return undefined;
    const targets = LIVE_READ_TARGETS.filter((t) => !incidentId || t.incidentId === incidentId);
    const receipts = (await Promise.all(targets.map((t) => liveRead(url.origin, t)))).flat();
    const stockTargets = STOCK_READ_TARGETS.filter((t) => !incidentId || t.incidentId === incidentId);
    const stockReceipts = await Promise.all(stockTargets.map((t) => readStock(url.origin, t)));
    return { receipts: [...receipts, ...stockReceipts], rail: "direct miner endpoints of Telegraph-registered specialists (keyless, receipted) — DNS, TLS and live share quotes; the paid Telegraph ask rail remains available through the MCP nightshift_ask_specialist tool" };
  };

  if (incidentId) {
    const incident = incidentById(incidentId);
    if (!incident) {
      return NextResponse.json(
        { error: "incident_not_found", known: INCIDENTS.map((i) => i.id) },
        { status: 404, headers: jsonHeaders(60) },
      );
    }
    const view = at ? replayAt(incident, at) : null;
    const liveEvidence = await attachLive([incident]);
    return NextResponse.json(
      {
        generatedAt: new Date().toISOString(),
        incident: view ?? incident,
        replay: at ? { at, note: "Only evidence dated on or before the requested time is included (req 4.8/4.9)." } : undefined,
        liveEvidence,
      },
      { headers: jsonHeaders(60) },
    );
  }

  const list = at ? INCIDENTS.map((i) => ({ ...i, replay: replayAt(i, at) })) : INCIDENTS;
  const liveEvidence = await attachLive(INCIDENTS);
  return NextResponse.json(
    {
      generatedAt: new Date().toISOString(),
      count: list.length,
      incidents: list.map((i) => ({
        id: i.id,
        name: i.name,
        org: i.org,
        sector: i.sector,
        status: i.status,
        startedAt: i.startedAt,
        summary: i.summary,
        location: i.location,
        nodeCount: i.nodes.length,
        edgeCount: i.edges.length,
        openQuestions: i.nodes.flatMap((n) => (n.openQuestions ?? []).map((q) => `${n.label}: ${q}`)),
        ...(at ? { replay: (i as { replay?: unknown }).replay } : {}),
      })),
      liveEvidence,
    },
      { headers: jsonHeaders(60) },
    );
}
