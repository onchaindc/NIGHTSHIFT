import { NextResponse } from "next/server";
import { createPublicClient, createWalletClient, getAddress, http, isAddress, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

import { paidCredentialsConfigured } from "@/lib/telegraph/client";
import { FAUCET_CREDIT_USD_CENTS, getCreditLedger, grantCredits } from "@/lib/wallet/credits";
import { persistence, persistenceMode, isVercelRuntime } from "@/lib/storage";

/**
 * POST /api/wallet/mint — give a connected wallet 10 test USDC.
 *
 * The token's mint is open, so the payer key can mint on the user's behalf and
 * cover the gas. That is the point: a new in-app wallet has no Sepolia ETH, and
 * asking someone to find a faucet before they can try the product is a dead end.
 */

const RPC = "https://ethereum-sepolia-rpc.publicnode.com";
const TELEGRAPH_USDC = "0xcc194e1a843B658526D0D5C431f670028582Ae17" as const;
const MINT_AMOUNT = 10_000_000n; // 10 USDC at 6 decimals

const abi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function balanceOf(address owner) view returns (uint256)",
]);

const recentMints = new Map<string, number>();
const COOLDOWN_MS = 60_000;

/** One payer-signed on-chain mint per address per day — persisted, unlike the
 *  in-memory cooldown. Every mint is a real Sepolia transaction signed by the
 *  deployment's payer key, so a script looping fresh addresses (each with a
 *  zero balance) would otherwise drain gas indefinitely; the credit grant was
 *  already persistent-gated, the MINT itself was not. The claim is taken via
 *  updateNamed, which serializes concurrent callers on the same document, so
 *  a burst of parallel requests yields exactly one claim. A failed mint
 *  releases the claim so a transient RPC error does not lock a user out. */
const MINT_CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;

function mintClaimKey(address: string): string {
  return `ns_faucet_mint:${address.toLowerCase()}`;
}

async function tryClaimOnChainMint(address: string): Promise<boolean> {
  let claimed = false;
  await persistence().updateNamed<{ ts: number }>(mintClaimKey(address), (current) => {
    if (current && typeof current.ts === "number" && Date.now() - current.ts < MINT_CLAIM_WINDOW_MS) {
      return current;
    }
    claimed = true;
    return { ts: Date.now() };
  });
  return claimed;
}

async function releaseOnChainMintClaim(address: string): Promise<void> {
  await persistence().updateNamed<{ ts: number }>(mintClaimKey(address), () => ({ ts: 0 }));
}

/** Has this address already received its one-time faucet credit? The credit
 *  ledger is persistent, so this survives serverless instance recycles —
 *  unlike the in-memory cooldown, which only softens bursts. */
async function faucetCreditAlreadyGranted(address: string): Promise<boolean> {
  const ledger = await getCreditLedger(address);
  return ledger.entries.some((e) => e.label.startsWith("Faucet"));
}

export const maxDuration = 60;

export async function POST(req: Request) {
  let body: { address?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }

  const input = body.address?.trim();
  // Accept any hex address, not only one with a valid EIP-55 checksum.
  if (!input || !isAddress(input, { strict: false })) {
    return NextResponse.json({ error: "A valid wallet address is required." }, { status: 400 });
  }
  const address = getAddress(input);

  // A serverless deployment without its durable store must not hand out credit
  // or on-chain mints: the grant would be written to per-instance /tmp and
  // read back as $0.00 by the very next request (the moved-team incident) —
  // the user is told their credit topped up while nothing survived. Refuse
  // loudly until persistence is durable again.
  if (isVercelRuntime() && persistenceMode() !== "postgres") {
    return NextResponse.json(
      {
        error:
          "The faucet is unavailable: this deployment's durable store is not configured (DATABASE_URL missing or unreachable), so a credit grant would be lost between requests. Nothing was charged or granted — set the database first.",
      },
      { status: 503 },
    );
  }

  const key = process.env.TELEGRAPH_EVM_PRIVATE_KEY;
  if (!paidCredentialsConfigured() || !key) {
    return NextResponse.json(
      { error: "The test faucet is not configured on this deployment." },
      { status: 503 },
    );
  }

  const keyName = address.toLowerCase();
  const last = recentMints.get(keyName) ?? 0;
  if (Date.now() - last < COOLDOWN_MS) {
    return NextResponse.json({ error: "This wallet was just topped up. Try again in a minute." }, { status: 429 });
  }

  try {
    const account = privateKeyToAccount(key as `0x${string}`);
    const transport = http(RPC);
    const publicClient = createPublicClient({ chain: sepolia, transport });
    const walletClient = createWalletClient({ account, chain: sepolia, transport });

    const balance = await publicClient.readContract({
      address: TELEGRAPH_USDC,
      abi,
      functionName: "balanceOf",
      args: [address as `0x${string}`],
    });
    if (balance > 0n) {
      // Already funded on-chain. The faucet tops up the in-app spend credit
      // ONCE per address lifetime (persistent check below); before this
      // guard, every call to this branch granted another $10 — a wallet
      // farm could loop it and the per-user daily cap could not bound what
      // N farmed wallets spend together.
      if (await faucetCreditAlreadyGranted(address)) {
        const prior = await getCreditLedger(address);
        return NextResponse.json(
          {
            error: "This wallet already holds test USDC and has already received its faucet spend credit.",
            creditsGrantedUsdCents: 0,
            creditBalanceUsdCents: prior.balanceUsdCents,
          },
          { status: 409 },
        );
      }
      const ledger = await grantCredits(address, FAUCET_CREDIT_USD_CENTS, "Faucet top-up — in-app spend credit");
      return NextResponse.json(
        {
          error: "This wallet already holds test USDC — the in-app spend credit was topped up instead.",
          creditsGrantedUsdCents: FAUCET_CREDIT_USD_CENTS,
          creditBalanceUsdCents: ledger.balanceUsdCents,
        },
        { status: 409 },
      );
    }

    if (!(await tryClaimOnChainMint(address))) {
      return NextResponse.json(
        {
          error:
            "This wallet already received its on-chain faucet mint in the last 24 hours. The in-app spend credit top-up stays once per address.",
        },
        { status: 429 },
      );
    }

    let hash: string;
    try {
      hash = await walletClient.writeContract({
        address: TELEGRAPH_USDC,
        abi,
        functionName: "mint",
        args: [address as `0x${string}`, MINT_AMOUNT],
      });
    } catch (err) {
      // A failed mint releases the daily claim — a transient RPC error must
      // not lock a real user out for a day.
      await releaseOnChainMintClaim(address);
      throw err;
    }
    recentMints.set(keyName, Date.now());
    // The mint succeeds every time the on-chain balance is zero — but the
    // $10 credit is granted once per address (a wallet that drains its USDC
    // and re-mints must not farm the credit).
    const alreadyGranted = await faucetCreditAlreadyGranted(address);
    const ledger = alreadyGranted
      ? await getCreditLedger(address)
      : await grantCredits(address, FAUCET_CREDIT_USD_CENTS, "Faucet mint — in-app spend credit");

    return NextResponse.json({
      hash,
      amount: "10",
      creditsGrantedUsdCents: alreadyGranted ? 0 : FAUCET_CREDIT_USD_CENTS,
      creditBalanceUsdCents: ledger.balanceUsdCents,
    });
  } catch (err) {
    const message =
      err && typeof err === "object" && "shortMessage" in err
        ? String((err as { shortMessage: unknown }).shortMessage)
        : err instanceof Error
          ? err.message
          : "Mint failed";
    return NextResponse.json({ error: message.slice(0, 240) }, { status: 502 });
  }
}
