import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";
import { answerCounterparty } from "@/lib/counterparty/miner";
import { enrichCompany } from "@/lib/counterparty/wikidata";

/**
 * Track 1 specialist — serves the canonical intent B2B_IDENTITY_ENRICHMENT_GENERAL
 * (the counterparty fields of it: disclosed suppliers and customers).
 *
 * "Who are this organisation's disclosed counterparties?" — answered from the
 * organisation's OWN published documents held in the miner's verified index:
 * annual reports, ASX announcements, AusTender contract notices. Each link
 * carries its verbatim quote, the source URL, the publisher and the document
 * date; direction (sells_to_it / buys_from_it) is stated as the document
 * states it. An organisation outside the index is answered
 * entity_not_identified — a stated coverage limit, never a guess (see
 * `@/lib/counterparty/miner` for the honesty model and the index itself).
 */

export const runtime = "nodejs";
export const maxDuration = 30;

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  // B2B_IDENTITY_ENRICHMENT_GENERAL's request builder sends `company`; the
  // name/domain aliases serve the original callers.
  const name = param(url, ["name", "company", "organisation", "organization"]);
  const domain = param(url, ["domain"]);
  const query = param(url, ["query", "q"]);
  let answer = answerCounterparty({ name, domain, query });
  // B2B_IDENTITY_ENRICHMENT_GENERAL is scored on employee_count for ANY named
  // company. The verified document index answers first; a company outside it
  // is enriched from Wikidata (employee count, industry, headquarters,
  // website) instead of returning null for everything.
  if (answer.verdict === "entity_not_identified" && (name || domain)) {
    const enriched = await enrichCompany({ name, domain, query }).catch(() => null);
    if (enriched) answer = enriched;
  }
  return NextResponse.json(answer, { headers: jsonHeaders(300, 3600) });
}

// minerId 0 = the node assigns the registration id at registration.
export const GET = minerRoute(
  { slug: "nightshift-counterparty", minerId: 0, intents: ["B2B_IDENTITY_ENRICHMENT_GENERAL"] },
  handle,
);
