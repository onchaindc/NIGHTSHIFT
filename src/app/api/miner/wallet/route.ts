import { NextRequest, NextResponse } from "next/server";
import { getText, jsonHeaders, param } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — WALLET_SANCTIONS_CHECK.
 *
 * "Is this crypto address sanctioned?" — answered from OFAC's own SDN list,
 * keyless: the SDN.CSV is fetched, every digital-currency address embedded in
 * the entries' remarks is extracted, and the requested address is checked
 * against that set. The scored field is ofac_listed. An address that is not
 * on the list is `clear` — stated as "not on the OFAC SDN list", never as
 * "safe" (a clean OFAC check is one fact about one list at one moment).
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
const ADDR_IN_TEXT_RE = /0x[a-fA-F0-9]{40}/g;

interface SanctionsAnswer {
  available: boolean;
  verdict: "clear" | "sanctions_match" | "address_not_identified" | "invalid_address" | "upstream_error";
  address: string | null;
  ofac_listed: boolean | null;
  list_checked_at: string | null;
  list_entries_scanned: number | null;
  list_published_at: string | null;
  note: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<SanctionsAnswer> & Pick<SanctionsAnswer, "verdict" | "confidence" | "reason">): SanctionsAnswer {
  return {
    available: false,
    address: null,
    ofac_listed: null,
    list_checked_at: null,
    list_entries_scanned: null,
    list_published_at: null,
    note: null,
    source: "OFAC SDN list (SDN.CSV, treasury.gov, keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
}

interface SdnSnapshot {
  /** Lower-cased hex addresses extracted from SDN entries (remarks carry the
   *  digital-currency identifiers for sanctioned persons and entities). */
  addresses: Set<string>;
  entryCount: number;
  checkedAt: number;
}

/** The SDN.CSV is ~6 MB; one fetch per 24h per instance. A failed refresh
 *  keeps the previous snapshot alive rather than degrading to "clear". */
let sdnSnapshot: SdnSnapshot | null = null;
const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;

async function sdnAddresses(): Promise<SdnSnapshot> {
  if (sdnSnapshot && Date.now() - sdnSnapshot.checkedAt < SNAPSHOT_TTL_MS) return sdnSnapshot;
  const text = await getText("https://www.treasury.gov/ofac/downloads/sdn.csv", 25_000);
  const lines = text.split("\n");
  const addresses = new Set<string>();
  for (const line of lines) {
    for (const m of line.matchAll(ADDR_IN_TEXT_RE)) {
      addresses.add(m[0].toLowerCase());
    }
  }
  sdnSnapshot = { addresses, entryCount: lines.length, checkedAt: Date.now() };
  return sdnSnapshot;
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["address", "wallet"]);
  const source = `${stated || ""} ${query || ""}`.trim().slice(0, 300);
  const found = source.match(ADDR_IN_TEXT_RE);
  const address = found?.[0] ?? null;

  if (!address) {
    return NextResponse.json(
      answer({ verdict: "address_not_identified", confidence: 0.01, reason: "No 0x address in the request — nothing is checked or guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }
  if (!ADDRESS_RE.test(address)) {
    return NextResponse.json(
      answer({ verdict: "invalid_address", address, confidence: 0.9, reason: `"${address}" is not a well-formed EVM address.` }),
      { headers: jsonHeaders(300, 3600) },
    );
  }

  try {
    const snap = await sdnAddresses();
    const listed = snap.addresses.has(address.toLowerCase());
    return NextResponse.json(
      answer({
        available: true,
        verdict: listed ? "sanctions_match" : "clear",
        address,
        ofac_listed: listed,
        list_checked_at: new Date(snap.checkedAt).toISOString(),
        list_entries_scanned: snap.entryCount,
        note: "A clear result means this address is not on the OFAC SDN list as of the checked-at time; it is not a clearance or a legal opinion, and other jurisdictions' lists are not consulted.",
        confidence: 0.97,
        reason:
          listed
            ? `The address appears verbatim in OFAC's SDN list (snapshot read ${new Date(snap.checkedAt).toISOString()}).`
            : `The address does not appear in OFAC's SDN list (${snap.addresses.size} digital-currency addresses extracted from ${snap.entryCount} entries, snapshot read ${new Date(snap.checkedAt).toISOString()}).`,
        answer: listed
          ? "SANCTIONED: this address matches an entry on OFAC's SDN list."
          : "Not on the OFAC SDN list as of the stated snapshot time.",
      }),
      { headers: jsonHeaders(300, 3600) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        address,
        confidence: 0,
        reason: `OFAC SDN list could not be read (${err instanceof Error ? err.message : String(err)}); no verdict is guessed — absence of a read is never a clearance.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
export const GET = minerRoute({ slug: "nightshift-wallet", minerId: 0, intents: ["WALLET_SANCTIONS_CHECK"] }, handle);
