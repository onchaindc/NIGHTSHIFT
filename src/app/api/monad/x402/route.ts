/**
 * Free operator status for the Monad x402 rail: what is configured, what the
 * facilitator supports, and what the payer can actually spend. Read-only —
 * no key material is exposed, only derived addresses and public chain reads.
 */

import { NextResponse } from "next/server";
import {
  MONAD_FACILITATOR_URL,
  monadRailConfig,
  monadX402Network,
  monadPayToAddress,
  monadPayerAddress,
  MONAD_USDC_EIP712_DOMAIN,
} from "@/lib/monad/network";

async function rpcRead(rpcUrl: string, method: string, params: unknown[] = []): Promise<string | null> {
  try {
    const res = await fetch(rpcUrl, {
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
}

export async function GET(): Promise<Response> {
  const rail = monadRailConfig(monadX402Network());
  const payTo = monadPayToAddress();
  const payer = monadPayerAddress();

  const [facilitatorSupported, nativeWei, usdcAtomic] = await Promise.all([
    fetch(`${MONAD_FACILITATOR_URL}/supported`, { signal: AbortSignal.timeout(8000) })
      .then((r) => r.json() as Promise<{ kinds?: Array<{ scheme: string; network: string; x402Version?: number }> }>)
      .then((b) => (b.kinds ?? []).filter((k) => k.network === "eip155:10143" || k.network === "eip155:143"))
      .catch(() => null),
    payer ? rpcRead(rail.rpcUrl, "eth_getBalance", [payer, "latest"]) : Promise.resolve(null),
    payer
      ? rpcRead(rail.rpcUrl, "eth_call", [
          { to: rail.usdcAsset, data: `0x70a08231${payer.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}` },
          "latest",
        ])
      : Promise.resolve(null),
  ]);

  return NextResponse.json({
    network: rail.chainId === 10143 ? "eip155:10143" : "eip155:143",
    chainId: rail.chainId,
    name: rail.name,
    rpcUrl: rail.rpcUrl,
    usdcAsset: rail.usdcAsset,
    usdcEip712Domain: MONAD_USDC_EIP712_DOMAIN,
    facilitator: {
      url: MONAD_FACILITATOR_URL,
      reachable: facilitatorSupported !== null,
      supportedKindsOnMonad: facilitatorSupported,
    },
    payableResource: {
      path: "/api/monad/x402/payable",
      configured: payTo !== null,
      payTo,
    },
    payer: {
      configured: payer !== null,
      address: payer,
      nativeWei: nativeWei ?? null,
      nativeWhole: nativeWei ? Number(BigInt(nativeWei)) / 1e18 : null,
      usdcAtomic: usdcAtomic ?? null,
      usdcWhole: usdcAtomic ? Number(BigInt(usdcAtomic)) / 1e6 : null,
    },
  });
}
