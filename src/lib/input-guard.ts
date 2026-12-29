/**
 * Shared guard for user text that can lead to node or AI calls.
 *
 * Pure functions only, so the browser (instant feedback, zero requests) and
 * server routes (defence in depth) apply the exact same rules.
 */

/** A real word needs letters, not only punctuation, digits or emoji. */
export const MIN_WORDS_LETTERS = 2;

/** Free-text question limit for Terminal asks. */
export const MAX_QUESTION_CHARS = 2000;

/** Cascade footprint profile name limit. */
export const MAX_PROFILE_NAME_CHARS = 120;

/** Doctor miner id or slug limit. */
export const MAX_DOCTOR_MINER_CHARS = 80;

/** Buyer Desk field limits. */
export const MAX_BUYER_NAME_CHARS = 200;
export const MAX_BUYER_FIELD_CHARS = 2000;
export const MAX_BUYER_TEXTAREA_CHARS = 4000;

/** Unicode letters, so Chinese, Arabic, accented text and others count. */
export function letterCount(text: string): number {
  return (text.match(/\p{L}/gu) ?? []).length;
}

export function hasWords(text: string, minimum = MIN_WORDS_LETTERS): boolean {
  return letterCount(text) >= minimum;
}

export interface TextProblem {
  field: string;
  error: string;
}

/** Params whose values are free text and must contain real words. */
const FREE_TEXT_PARAM =
  /(message|prompt|text|question|query|claim|description|topic|name|company|title|summary|symbol|domain|host|url)$/i;

/**
 * Validate the free-text fields of a Terminal ask body before any node call.
 * Returns the first problem, or null when the body is usable.
 */
export function askBodyProblem(body: unknown, maxChars = MAX_QUESTION_CHARS): TextProblem | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const check = (field: string, raw: unknown, needWords: boolean): TextProblem | null => {
    if (typeof raw !== "string") return null;
    const value = raw.trim();
    if (!value) return null;
    if (value.length > maxChars) {
      return {
        field,
        error: `"${field}" is too long (${value.length} characters). Keep it to ${maxChars} characters or fewer.`,
      };
    }
    if (needWords && !hasWords(value)) {
      return {
        field,
        error: `"${field}" needs real words (at least ${MIN_WORDS_LETTERS} letters). Check the text and try again.`,
      };
    }
    return null;
  };

  const query = check("query", record.query, true);
  if (query) return query;

  const params = record.params;
  if (params && typeof params === "object" && !Array.isArray(params)) {
    for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
      const problem = check(key, value, FREE_TEXT_PARAM.test(key));
      if (problem) return problem;
    }
  }
  return null;
}

/** ISO 3166 alpha-2 country code. */
export function isValidJurisdiction(value: string): boolean {
  return /^[A-Za-z]{2}$/.test(value.trim());
}

/** Miner id (digits) or roster slug (letters, digits, hyphens). */
export function isValidDoctorMinerRef(value: string): boolean {
  const v = value.trim();
  return v.length > 0 && v.length <= MAX_DOCTOR_MINER_CHARS && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(v);
}

export interface BuyerFieldShape {
  name: string;
  label: string;
  kind: string;
}

/** Validate one Buyer Desk field value. Empty values are left to required rules. */
export function buyerFieldProblem(field: BuyerFieldShape, raw: unknown): string | null {
  const value = raw === undefined || raw === null ? "" : String(raw).trim();
  if (!value) return null;

  if (/jurisdiction/i.test(field.name)) {
    if (!isValidJurisdiction(value)) return "Use the 2-letter ISO country code, e.g. AU.";
    return null;
  }

  const named = /name/i.test(field.name) || /name/i.test(field.label);
  const max = named
    ? MAX_BUYER_NAME_CHARS
    : field.kind === "textarea"
      ? MAX_BUYER_TEXTAREA_CHARS
      : MAX_BUYER_FIELD_CHARS;

  if (value.length > max) {
    return `Keep this to ${max} characters or fewer (currently ${value.length}).`;
  }
  if (named && !hasWords(value)) {
    return `Enter a real name with at least ${MIN_WORDS_LETTERS} letters.`;
  }
  return null;
}
