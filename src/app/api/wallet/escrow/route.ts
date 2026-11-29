/**
 * GET /api/wallet/escrow — the signed-in wallet's Telegraph escrow ledger,
 * straight from the node that decides spendability.
 *
 * The wallet's token balance and the node's escrow ledger are DIFFERENT
 * numbers: a deposit can sit fully held against unbilled deliveries, which is
 * exactly the state that used to read as "you have no money" in the terminal.
 * The route returns the node's own fields (available / balance / unbilled /
 * deposited / withdrawn) with no derivation; a node that cannot be reached
 * returns an honest unavailable — never zeros.
 */
import { NextResponse } from "next/server";

import { userAddressFromRequest } from "@/lib/api/auth";
import { fetchEscrowAccount } from "@/lib/telegraph/ledger";
import { telegraphNodeUrl } from "@/lib/telegraph/client";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: Request) {
  const address = userAddressFromRequest(req);
  if (!address) {
    return NextResponse.json({ error: "sign in with your wallet to read its escrow ledger" }, { status: 401 });
  }
  const account = await fetchEscrowAccount(telegraphNodeUrl(), address);
  if (!account) {
    return NextResponse.json(
      { error: `the Telegraph node's ledger for ${address} could not be read just now` },
      { status: 503 },
    );
  }
  return NextResponse.json({
    address,
    available: account.available === null ? null : account.available.toString(),
    balance: account.balance === null ? null : account.balance.toString(),
    unbilled: account.unbilled === null ? null : account.unbilled.toString(),
    deposited: account.deposited === null ? null : account.deposited.toString(),
    withdrawn: account.withdrawn === null ? null : account.withdrawn.toString(),
  });
}
