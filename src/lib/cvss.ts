/**
 * CVSS v3.1 base-score calculation from a vector string, per the FIRST
 * specification (the formula NVD's baseScore values follow). OSV ships
 * vectors ("CVSS:3.1/AV:N/AC:L/…") but never the numeric score, and the
 * CVE_LOOKUP_CVSS intent scores numbers — so the score is computed here,
 * deterministically, from the vector the advisory actually carries.
 */

const AV: Record<string, number> = { N: 0.85, A: 0.55, L: 0.2, P: 0.55 };
const AC: Record<string, number> = { L: 0.77, H: 0.44 };
const PR_UNCHANGED: Record<string, number> = { N: 0.85, L: 0.62, H: 0.27 };
const PR_CHANGED: Record<string, number> = { N: 0.85, L: 0.68, H: 0.5 };
const UI: Record<string, number> = { N: 0.85, R: 0.62 };
const CIA: Record<string, number> = { H: 0.56, L: 0.22, N: 0 };

/** Round up to one decimal, the spec's small positive remainder rule. */
function roundUp(input: number): number {
  return Math.ceil(input * 10) / 10;
}

/** "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H" → 10.0; null if unparseable. */
export function cvss31BaseScore(vector: string | null | undefined): number | null {
  if (!vector) return null;
  const parts = vector.split("/");
  const m: Record<string, string> = {};
  for (const part of parts) {
    const idx = part.indexOf(":");
    if (idx <= 0) continue;
    m[part.slice(0, idx).toUpperCase()] = part.slice(idx + 1).toUpperCase();
  }
  const av = AV[m.AV ?? ""];
  const ac = AC[m.AC ?? ""];
  const pr = (m.S === "C" ? PR_CHANGED : PR_UNCHANGED)[m.PR ?? ""];
  const ui = UI[m.UI ?? ""];
  const c = CIA[m.C ?? ""];
  const i = CIA[m.I ?? ""];
  const a = CIA[m.A ?? ""];
  if (av === undefined || ac === undefined || pr === undefined || ui === undefined || c === undefined || i === undefined || a === undefined) {
    return null;
  }
  const iss = 1 - (1 - c) * (1 - i) * (1 - a);
  const scopeChanged = m.S === "C";
  const impact = scopeChanged ? 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15) : 6.42 * iss;
  const exploitability = 8.22 * av * ac * pr * ui;
  if (impact <= 0) return 0;
  const score = scopeChanged ? Math.min(1.08 * (impact + exploitability), 10) : impact + exploitability;
  return roundUp(score);
}

/** The parsed metrics of a vector, for traceability fields. */
export function cvss31Metrics(vector: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const part of vector.split("/")) {
    const idx = part.indexOf(":");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).toUpperCase();
    if (key !== "CVSS") out[key] = part.slice(idx + 1).toUpperCase();
  }
  return Object.keys(out).length ? out : null;
}
