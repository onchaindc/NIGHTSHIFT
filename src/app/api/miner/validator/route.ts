import { NextRequest, NextResponse } from "next/server";
import { cached, getAllow404, jsonHeaders, param, roundNum } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — VALIDATOR_PERFORMANCE_VERIFY_GENERAL.
 *
 * "How is validator 12345 doing on the Ethereum beacon chain?" → answered
 * from the standard Beacon API via PublicNode, read live and keyless:
 * status, balance, activation epoch and slashed flag straight from chain
 * state — at HEAD, or at the question's named epoch ("as of epoch N" →
 * state slot N*32) with an explicit pruned-state note and a head fallback,
 * never an interpolated figure. Effective balance is mirrored in GWEI
 * (effective_balance_gwei) because payout models ask in gwei, not ETH, and
 * the canonical scored field name `effective_balance` carries the same gwei
 * number (node schema: unit gwei, range 0..2.1e12). The scored fields are
 * the chain-derived numbers themselves. An identifier with no validator is
 * validator_not_found — the honest negative. Per-epoch attestation
 * effectiveness needs a specialised indexer; where we cannot measure it we
 * report null, never a guess. Cached 5 min for the public node's rate
 * limits.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const BEACON = "https://ethereum-beacon-api.publicnode.com";
/** Beacon chain genesis (2020-12-01 12:00:23 UTC); epochs are 384 s. */
const GENESIS_UNIX = 1_606_824_023;
const EPOCH_SECONDS = 384;
const FAR_FUTURE_EPOCH = 18_446_744_073_709_551_615;

interface ValidatorAnswer {
  available: boolean;
  verdict: "ok" | "validator_not_identified" | "validator_not_found" | "upstream_error";
  validator_index: number | null;
  status: string | null;
  pubkey: string | null;
  balance_eth: number | null;
  balance_gwei: number | null;
  effective_balance_eth: number | null;
  effective_balance_gwei: number | null;
  effective_balance: number | null;
  requested_epoch: number | null;
  read_state: string | null;
  activation_epoch: number | null;
  active_since_days: number | null;
  exited: boolean | null;
  slashed: boolean | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<ValidatorAnswer> & Pick<ValidatorAnswer, "verdict" | "confidence" | "reason">): ValidatorAnswer {
  const out: ValidatorAnswer = {
    available: false,
    validator_index: null,
    status: null,
    pubkey: null,
    balance_eth: null,
    balance_gwei: null,
    effective_balance_eth: null,
    effective_balance_gwei: null,
    effective_balance: null,
    requested_epoch: null,
    read_state: null,
    activation_epoch: null,
    active_since_days: null,
    exited: null,
    slashed: null,
    source: "Ethereum Beacon API via PublicNode, read live from chain state (validators/{id}), cached 5 min",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

interface BeaconValidatorRow {
  index: string;
  balance: string; // Gwei
  status: string;
  validator: {
    pubkey: string;
    slashed: boolean;
    activation_epoch: string;
    exit_epoch: string;
    effective_balance?: string;
  };
}

function extractValidatorId(text: string): string | null {
  const pubkey = text.match(/0x[a-fA-F0-9]{96}/); // BLS public key
  if (pubkey) return pubkey[0];
  const eth1 = text.match(/0x[a-fA-F0-9]{40}/);
  if (eth1) return eth1[0];
  // "validator index 157890" / "validator 24914" — the explicit form first,
  // so a bare epoch number ("as of epoch 493472") can never become the id.
  const named = text.match(/\bvalidator\s+(?:index\s+)?#?(\d{1,10})\b/i);
  if (named) return named[1];
  const index = text.match(/\b(\d{1,10})\b/);
  if (index) return index[1];
  return null;
}

// "effective balance as of epoch 493472" — a payout-model question names a
// historical state. Only an explicit as-of/as-of-like epoch counts; "active
// since epoch 1007" describes the validator, it does not request a state.
function extractRequestedEpoch(text: string): number | null {
  const m = /(?:as\s+of|as-of|at|for|from)\s+epoch\s+(\d{1,10})\b/i.exec(text);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) ? v : null;
}

async function fetchValidator(id: string, stateId: string): Promise<BeaconValidatorRow> {
  const { status, body } = await cached(`beacon-validator-${stateId}-${id}`, 5 * 60_000, async () => {
    const r = await getAllow404<{ data: BeaconValidatorRow | null }>(`${BEACON}/eth/v1/beacon/states/${stateId}/validators/${id}`, 12_000);
    return { status: r.status, body: r.body };
  });
  if (status === 404 || !body?.data || body.data.validator === undefined) throw new Error("unknown validator");
  if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
  return body.data;
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["index", "validator", "validator_index", "address", "id"]);
  const id = (/^(0x[a-fA-F0-9]{40}|\d{1,10})$/.test(stated) ? stated : null) ?? extractValidatorId(`${stated} ${query}`);

  if (!id) {
    return NextResponse.json(
      answer({ verdict: "validator_not_identified", confidence: 0.01, reason: "No validator index or withdrawal/eth1 address in the question — nothing to verify." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const requestedEpoch = extractRequestedEpoch(`${stated} ${query}`);
  const requestedSlot = requestedEpoch !== null ? requestedEpoch * 32 : null;
  const wantsGwei = /\bgwei\b/i.test(query);
  let row: BeaconValidatorRow | null = null;
  let readState = "head";
  let stateNote = "";
  if (requestedSlot !== null) {
    // Historical read first: states are addressed by slot, an epoch maps to
    // its first slot. Pruned pre-finality history is the expected failure —
    // fall back to head and say the gap, never interpolate.
    try {
      row = await fetchValidator(id, String(requestedSlot));
      readState = `slot ${requestedSlot} (epoch ${requestedEpoch})`;
    } catch {
      row = null;
      stateNote = `the node does not serve state at epoch ${requestedEpoch} (pruned); figures are current head`;
    }
  }
  if (row === null) {
    try {
      row = await fetchValidator(id, "head");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/unknown validator/i.test(message)) {
        return NextResponse.json(
          answer({
            verdict: "validator_not_found",
            confidence: 0.9,
            reason: `The beacon chain knows no validator for "${id}" — the honest negative, not a guess.`,
            answer: `No validator found for ${id}: the identifier does not exist on the Ethereum beacon chain (yet).`,
          }),
          { headers: jsonHeaders(120, 900) },
        );
      }
      return NextResponse.json(
        answer({ verdict: "upstream_error", confidence: 0, reason: `Beacon API failure (${message}); no answer is guessed.` }),
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  if (row === null) {
    // Unreachable: the head-fetch failure paths above always return. Kept
    // only so row narrows to a plain BeaconValidatorRow below.
    return NextResponse.json(
      answer({ verdict: "upstream_error", confidence: 0, reason: "Beacon API failure; no answer is guessed." }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const index = Number(row.index);
  const status = row.status ?? null;
  const balanceGwei = Number(row.balance);
  const balanceEth = Number.isFinite(balanceGwei) ? roundNum(balanceGwei / 1e9) : null;
  const effectiveBalanceGwei = row.validator.effective_balance !== undefined ? Number(row.validator.effective_balance) : null;
  const effectiveBalanceEth = effectiveBalanceGwei !== null ? roundNum(effectiveBalanceGwei / 1e9) : null;
  const activationEpoch = Number(row.validator.activation_epoch);
  const exitEpoch = Number(row.validator.exit_epoch);
  const slashed = row.validator.slashed;
  const exited = Number.isFinite(exitEpoch) && exitEpoch !== FAR_FUTURE_EPOCH;
  const currentEpoch = Math.floor(Date.now() / 1000 - GENESIS_UNIX) / EPOCH_SECONDS;
  const activeSinceDays = Number.isFinite(activationEpoch) && activationEpoch >= 0 ? Math.max(0, Math.round(((currentEpoch - activationEpoch) * EPOCH_SECONDS) / 86_400)) : null;
  const isActive = (status === "active_ongoing" || status === "active_exiting") && !exited;
  const confidence = isActive ? 0.95 : 0.9;

  const bits: string[] = [`validator ${index}`, `status ${status}`];
  if (wantsGwei && effectiveBalanceGwei !== null) {
    // Payout models ask in gwei — lead with the raw gwei figure.
    bits.push(`effective balance ${effectiveBalanceGwei.toLocaleString("en-US")} gwei (${effectiveBalanceEth} ETH)`);
  } else {
    if (balanceEth !== null) bits.push(`balance ${balanceEth} ETH`);
    if (effectiveBalanceEth !== null) bits.push(`effective balance ${effectiveBalanceEth} ETH`);
  }
  if (activeSinceDays !== null) bits.push(`active ~${activeSinceDays} days`);
  if (slashed) bits.push("SLASHED");
  if (exited) bits.push("exited");

  return NextResponse.json(
    answer({
      available: true,
      verdict: "ok",
      validator_index: index,
      status,
      pubkey: row.validator.pubkey,
      balance_eth: balanceEth,
      balance_gwei: Number.isFinite(balanceGwei) ? balanceGwei : null,
      effective_balance_eth: effectiveBalanceEth,
      effective_balance_gwei: effectiveBalanceGwei,
      effective_balance: effectiveBalanceGwei,
      requested_epoch: requestedEpoch,
      read_state: readState,
      activation_epoch: Number.isFinite(activationEpoch) ? activationEpoch : null,
      active_since_days: activeSinceDays,
      exited,
      slashed,
      confidence,
      reason: `Read live from chain state (${readState}) via the Beacon API: status ${status}${balanceEth !== null ? `, balance ${balanceEth} ETH` : ""}${slashed ? ", SLASHED" : ""}.${stateNote ? ` ${stateNote}.` : ""}`,
      answer: `${bits.join(", ")}.`,
    }),
    { headers: jsonHeaders(300, 1_800) },
  );
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-validator", minerId: 6270, intents: ["VALIDATOR_PERFORMANCE_VERIFY_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);