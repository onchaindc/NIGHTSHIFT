/**
 * NIGHTSHIFT's own x402 payable resource on the Monad rail — the SELL side
 * of the loop (#15's "its own x402 payable endpoint on Monad").
 *
 * The product is real and verifiable: a live Monad network snapshot (block
 * number, gas price, payment-asset config) read from the public RPC at
 * purchase time — the kind of deterministic micropayment deliverable the
 * Season II plan calls for. Payment is scheme "exact" at x402Version 2 on
 * eip155:10143 (testnet by default, MONAD_X402_NETWORK=mainnet to switch),
 * verified and settled by the Monad-hosted facilitator; the settlement tx
 * hash rides the PAYMENT-RESPONSE header of the 200.
 *
 * Failure discipline: without MONAD_PAY_TO_ADDRESS this route refuses to
 * serve a challenge at all (503) rather than guessing a recipient; the
 * buyer's first unpaid attempt always receives the challenge, and nothing
 * is ever fabricated as "purchased".
 */

import { NextResponse, type NextRequest } from "next/server";
import { x402ResourceServer, HTTPFacilitatorClient } from "@x402/core/server";
import { x402HTTPResourceServer, type HTTPAdapter, decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { recordLedgerEntry } from "@/lib/monad/ledger";
import {
  MONAD_FACILITATOR_URL,
  MONAD_PAYABLE_PRICE_ATOMIC,
  monadRailConfig,
  monadX402Network,
  monadPayToAddress,
} from "@/lib/monad/network";

/** The active rail's immutable facts (network, rpc, asset) — read once per process. */
const RAIL = monadRailConfig(monadX402Network());

/** The x402 server stack, initialized once (initialize() fetches facilitator /supported). */
let serverPromise: Promise<x402HTTPResourceServer> | null = null;

function getX402Server(): Promise<x402HTTPResourceServer> {
  if (!serverPromise) {
    const payTo = monadPayToAddress();
    if (!payTo) {
      return Promise.reject(
        new Error("MONAD_PAY_TO_ADDRESS is not configured — the payable resource refuses to serve a challenge to a guessed recipient"),
      );
    }
    serverPromise = (async () => {
      const facilitatorClient = new HTTPFacilitatorClient({ url: MONAD_FACILITATOR_URL });
      const resourceServer = new x402ResourceServer(facilitatorClient).register(
        RAIL.chainId === 10143 ? "eip155:10143" : "eip155:143",
        new ExactEvmScheme(),
      );
      await resourceServer.initialize();
      return new x402HTTPResourceServer(resourceServer, {
        "GET /api/monad/x402/payable": {
          accepts: {
            scheme: "exact",
            network: RAIL.chainId === 10143 ? "eip155:10143" : "eip155:143",
            payTo,
            // Explicit asset + atomic amount: the rail's USDC is not left to
            // the SDK's default table, and the EIP-712 domain hint matches
            // what we read from the token contract itself (USDC v2).
            price: {
              asset: RAIL.usdcAsset,
              amount: MONAD_PAYABLE_PRICE_ATOMIC,
              extra: { name: "USDC", version: "2" },
            },
          },
          description: "Live Monad network snapshot (block, gas, payment-rail facts) — NIGHTSHIFT intelligence",
          mimeType: "application/json",
        },
      });
    })();
  }
  return serverPromise;
}

/** Minimal Next.js adapter over the shape @x402/core's HTTP layer expects. */
function nextAdapter(req: NextRequest): HTTPAdapter {
  return {
    getHeader: (name: string) => req.headers.get(name) ?? undefined,
    getMethod: () => req.method,
    getPath: () => new URL(req.url).pathname,
    getUrl: () => req.url,
    getAcceptHeader: () => req.headers.get("accept") ?? "",
    getUserAgent: () => req.headers.get("user-agent") ?? "",
  };
}

/** The paid deliverable: a live snapshot read from the rail's public RPC (no keys). */
async function buildPaidSnapshot(): Promise<Record<string, unknown>> {
  const rpc = RAIL.rpcUrl;
  const call = async (method: string, params: unknown[] = []): Promise<string | null> => {
    try {
      const res = await fetch(rpc, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(8000),
      });
      const body = (await res.json()) as { result?: string };
      return body.result ?? null;
    } catch {
      return null;
    }
  };
  const blockNumber = await call("eth_blockNumber");
  const gasPrice = await call("eth_gasPrice");
  return {
    product: "NIGHTSHIFT Monad network snapshot",
    chain: {
      network: RAIL.chainId === 10143 ? "eip155:10143" : "eip155:143",
      chainId: RAIL.chainId,
      name: RAIL.name,
      blockNumber: blockNumber ? Number(BigInt(blockNumber)) : null,
      gasPriceGwei: gasPrice ? Number(BigInt(gasPrice)) / 1e9 : null,
    },
    paymentRail: {
      scheme: "exact",
      x402Version: 2,
      asset: RAIL.usdcAsset,
      facilitator: MONAD_FACILITATOR_URL,
      amountAtomic: MONAD_PAYABLE_PRICE_ATOMIC,
    },
    generatedAt: new Date().toISOString(),
    note: "Purchased via x402 exact on Monad; the settlement tx hash is in the PAYMENT-RESPONSE response header.",
  };
}

export async function GET(req: NextRequest): Promise<Response> {
  let httpServer: x402HTTPResourceServer;
  try {
    httpServer = await getX402Server();
  } catch (err) {
    return NextResponse.json(
      { error: "payable resource unavailable", reason: err instanceof Error ? err.message : String(err) },
      { status: 503 },
    );
  }

  const result = await httpServer.processHTTPRequest({
    adapter: nextAdapter(req),
    path: new URL(req.url).pathname,
    method: req.method,
    paymentHeader: req.headers.get("x-payment") ?? undefined,
  });

  if (result.type === "payment-error") {
    return NextResponse.json(result.response.body ?? {}, { status: result.response.status, headers: result.response.headers });
  }
  if (result.type === "no-payment-required") {
    // A payment-required route should never say this; treat it as a config
    // fault instead of silently giving the product away.
    return NextResponse.json({ error: "route misconfigured: expected payment requirement" }, { status: 500 });
  }

  // Payment verified against the facilitator. Produce the product, then settle.
  const body = await buildPaidSnapshot();
  const settle = await httpServer.processSettlement(result.paymentPayload, result.paymentRequirements);
  if (!settle.success) {
    // Verify passed but settle failed: say so plainly — the caller can trust
    // that no settlement header is present (nothing to account).
    return NextResponse.json(
      { error: "settlement failed", reason: (settle as { errorReason?: string }).errorReason ?? "unknown" },
      { status: 402 },
    );
  }
  const headerMap = httpServer.createSettlementHeaders(settle as never);
  // Ledger the EARN (#15): the business just got paid. Anchored to the
  // settlement tx when the header carries one; bookkeeping never breaks the
  // sale it describes.
  try {
    // The SDK emits the header name uppercase in places — look up both.
    const header = headerMap["payment-response"] ?? headerMap["PAYMENT-RESPONSE"] ?? null;
    const settlement = header ? decodePaymentResponseHeader(header) : null;
    const rec = settlement as Record<string, unknown> | null;
    const txHash = typeof rec?.transaction === "string" && rec.transaction ? rec.transaction : null;
    const payer = typeof rec?.payer === "string" ? rec.payer : null;
    await recordLedgerEntry({
      kind: "earn",
      rail: "monad-x402",
      network: RAIL.chainId === 10143 ? "eip155:10143" : "eip155:143",
      amountUsdCents: Number(MONAD_PAYABLE_PRICE_ATOMIC) / 10000,
      txHash,
      blockNumber: null,
      counterparty: payer,
      what: "Sell-side payable resource — live Monad network snapshot sold",
      at: new Date().toISOString(),
      source: "settlement-header",
    });
  } catch {
    /* the ledger write failing must not fail the sale */
  }
  return NextResponse.json(body, { headers: headerMap });
}
