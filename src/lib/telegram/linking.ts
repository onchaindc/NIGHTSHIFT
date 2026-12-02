/**
 * Telegram ↔ NIGHTSHIFT account linking and role assignment.
 *
 * A Telegram identity (a signed initData user id) is NOT a wallet. The only
 * way to grant a Telegram user a NIGHTSHIFT account is a one-time, explicit,
 * wallet-signed handshake:
 *
 *   1. the user sends /link to the bot → a 6-char one-time code, valid 15
 *      minutes, bound to THEIR telegram user id;
 *   2. the user opens the Mini App, where the browser wallet signs the
 *      canonical link message (code + telegram id + timestamp, explicitly
 *      not a transaction);
 *   3. the server verifies the signature RECOVERS the claimed address and
 *      the code matches the Telegram identity → the link is stored.
 *
 * Everything else fails closed: no code, no link; a stale code, no link; a
 * signature that recovers a different address, no link.
 *
 * Roles — deliberately simple, no hidden escalation:
 *   operator  the linked wallet IS the deployment's payer/provider wallet
 *             (isPayerAddress — same identity the web console treats as
 *             operator);
 *   builder   the telegram id is in the TELEGRAM_BUILDER_IDS allowlist at
 *             link time (comma-separated numeric ids);
 *   user      everyone else: discovery, read-only projections, their own
 *             records. Role checks happen where actions are gated; this
 *             module only reports what it derived at link time.
 *
 * Storage rides the persistence layer's named documents (file in dev,
 * Postgres in production) under fixed names; the reverse index keeps
 * notifications O(1) without scanning every link.
 */

import { randomBytes } from "node:crypto";

import { recoverMessageAddress } from "viem";

import { isPayerAddress } from "@/lib/api/auth";
import { persistence } from "@/lib/storage";

export type TelegramRole = "operator" | "builder" | "user";

export interface TelegramLink {
  telegramUserId: number;
  telegramUsername?: string;
  address: string;
  role: TelegramRole;
  linkedAt: string;
}

export interface LinkCode {
  code: string;
  telegramUserId: number;
  telegramUsername?: string;
  createdAt: number;
  expiresAt: number;
}

const LINKS_NAME = "ns-telegram-links";
const LINKS_BY_ADDRESS_NAME = "ns-telegram-links-by-address";
const CODES_NAME = "ns-telegram-link-codes";

export const LINK_CODE_TTL_MS = 15 * 60_000;

/** The canonical link message — the Telegram-side twin of the web sign-in template. */
export function buildTelegramLinkMessage(input: { code: string; telegramUserId: number; atIso: string }): string {
  return [
    "NIGHTSHIFT Telegram link",
    `Code: ${input.code}`,
    `Telegram: ${input.telegramUserId}`,
    `Time: ${input.atIso}`,
    "Purpose: prove wallet ownership",
    "",
    "This signature links your wallet to your Telegram account. It is NOT a transaction and moves no funds.",
  ].join("\n");
}

/** Shape and freshness of a presented link message (±10 minutes clock slack). */
export function telegramLinkMessageValid(
  message: string,
): { ok: true; code: string; telegramUserId: number } | { ok: false; reason: string } {
  const m =
    /^NIGHTSHIFT Telegram link\nCode: ([A-Za-z0-9]{6})\nTelegram: (\d+)\nTime: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\nPurpose: prove wallet ownership/.exec(
      message,
    );
  if (!m) return { ok: false, reason: "the signed message is not the NIGHTSHIFT Telegram link template" };
  const time = Date.parse(m[3]);
  if (!Number.isFinite(time)) return { ok: false, reason: "the signed message carries an unreadable time" };
  if (Math.abs(Date.now() - time) > 10 * 60 * 1000) {
    return { ok: false, reason: "the signed message has expired — sign a fresh one and retry" };
  }
  return { ok: true, code: m[1], telegramUserId: Number(m[2]) };
}

type LinkMap = Record<string, TelegramLink>;
type AddressMap = Record<string, number>;
type CodeMap = Record<string, LinkCode>;

async function readLinks(): Promise<LinkMap> {
  return (await persistence().readNamed<LinkMap>(LINKS_NAME)) ?? {};
}

async function writeLinks(map: LinkMap): Promise<void> {
  await persistence().writeNamed(LINKS_NAME, map);
  // Maintain the reverse index in the same write path, so notification lookups
  // never scan and the two documents can never disagree for long.
  const byAddress: AddressMap = {};
  for (const link of Object.values(map)) {
    byAddress[link.address] = link.telegramUserId;
  }
  await persistence().writeNamed(LINKS_BY_ADDRESS_NAME, byAddress);
}

function roleFor(telegramUserId: number, address: string): TelegramRole {
  if (isPayerAddress(address)) return "operator";
  const builders = (process.env.TELEGRAM_BUILDER_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (builders.includes(String(telegramUserId))) return "builder";
  return "user";
}

/** The one-time code for a Telegram identity. One live code per user. */
export async function createLinkCode(user: { id: number; username?: string }): Promise<LinkCode> {
  const code = randomBytes(4).toString("hex").toUpperCase().slice(0, 6);
  const map = (await persistence().readNamed<CodeMap>(CODES_NAME)) ?? {};
  // Drop this user's previous code and every expired code.
  const now = Date.now();
  const next: CodeMap = {};
  for (const [existing, rec] of Object.entries(map)) {
    if (rec.telegramUserId === user.id) continue;
    if (rec.expiresAt <= now) continue;
    next[existing] = rec;
  }
  const record: LinkCode = {
    code,
    telegramUserId: user.id,
    telegramUsername: user.username,
    createdAt: now,
    expiresAt: now + LINK_CODE_TTL_MS,
  };
  next[code] = record;
  await persistence().writeNamed(CODES_NAME, next);
  return record;
}

export interface LinkOutcome {
  ok: boolean;
  reason?: string;
  link?: TelegramLink;
}

/** Complete the handshake: verify code + signature, store the link. */
export async function completeLink(input: {
  code: string;
  address: string;
  message: string;
  signature: string;
}): Promise<LinkOutcome> {
  const template = telegramLinkMessageValid(input.message);
  if (!template.ok) return { ok: false, reason: template.reason };
  if (template.code.toUpperCase() !== input.code.trim().toUpperCase()) {
    return { ok: false, reason: "the signed message names a different code than the one presented" };
  }

  const codes = (await persistence().readNamed<CodeMap>(CODES_NAME)) ?? {};
  const record = codes[input.code.trim().toUpperCase()];
  if (!record || record.expiresAt <= Date.now()) {
    return { ok: false, reason: "this link code is unknown or expired — send /link to the bot for a fresh one" };
  }
  if (record.telegramUserId !== template.telegramUserId) {
    return { ok: false, reason: "the signature was made for a different Telegram account than the code" };
  }

  let recovered: string;
  try {
    recovered = await recoverMessageAddress({
      message: input.message,
      signature: input.signature as `0x${string}`,
    });
  } catch {
    return { ok: false, reason: "the signature could not be verified against this message" };
  }
  if (recovered.toLowerCase() !== input.address.toLowerCase()) {
    return { ok: false, reason: "the signature recovers a different address than the one presented" };
  }

  const links = await readLinks();
  const link: TelegramLink = {
    telegramUserId: record.telegramUserId,
    telegramUsername: record.telegramUsername,
    address: input.address.toLowerCase(),
    role: roleFor(record.telegramUserId, input.address),
    linkedAt: new Date().toISOString(),
  };
  links[String(record.telegramUserId)] = link;
  await writeLinks(links);

  // The code is single-use by contract.
  const remaining: CodeMap = {};
  for (const [c, rec] of Object.entries(codes)) {
    if (rec.telegramUserId === record.telegramUserId) continue;
    remaining[c] = rec;
  }
  await persistence().writeNamed(CODES_NAME, remaining);

  return { ok: true, link };
}

export async function linkFor(telegramUserId: number): Promise<TelegramLink | null> {
  const links = await readLinks();
  return links[String(telegramUserId)] ?? null;
}

export async function unlink(telegramUserId: number): Promise<boolean> {
  const links = await readLinks();
  const had = Boolean(links[String(telegramUserId)]);
  if (!had) return false;
  delete links[String(telegramUserId)];
  await writeLinks(links);
  return true;
}

/** The Telegram user id a wallet address is linked to, for notifications. */
export async function telegramUserIdForAddress(address: string): Promise<number | null> {
  const byAddress = (await persistence().readNamed<AddressMap>(LINKS_BY_ADDRESS_NAME)) ?? {};
  const id = byAddress[address.toLowerCase()];
  return typeof id === "number" ? id : null;
}

/** Every current link — used by the operator-facing diagnostics and tests. */
export async function listLinks(): Promise<TelegramLink[]> {
  return Object.values(await readLinks());
}

/** Test helper: clears every link, code and index. */
export async function resetTelegramLinksForTests(): Promise<void> {
  await persistence().writeNamed(LINKS_NAME, {});
  await persistence().writeNamed(LINKS_BY_ADDRESS_NAME, {});
  await persistence().writeNamed(CODES_NAME, {});
  if (persistence().resetCaches) await persistence().resetCaches();
}
