/**
 * Edge-case input guard tests: no-letter text and over-long text must be
 * refused before any node or AI call, and buyer fields must be valid before
 * anything is signed.
 */

import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";

import {
  askBodyProblem,
  buyerFieldProblem,
  hasWords,
  isValidDoctorMinerRef,
  isValidJurisdiction,
  MAX_QUESTION_CHARS,
} from "@/lib/input-guard";
import { assembleAskBody } from "@/lib/terminal/ask";
import { ACP_OFFERINGS, offeringById, validateRequirement } from "@/lib/acp/offerings";
import { POST as enginePost } from "@/app/api/cascade/engine/route";
import { POST as detonatePost } from "@/app/api/cascade/detonate/route";
import { POST as footprintPost } from "@/app/api/cascade/footprint/route";
import { POST as doctorPost } from "@/app/api/doctor/route";
import { POST as previewPost } from "@/app/api/terminal/preview/route";

function postJson(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("letter guard", () => {
  it("refuses punctuation, digits and emoji, but accepts real words in any language", () => {
    expect(hasWords("!!!!!!!!!!")).toBe(false);
    expect(hasWords("1234567890")).toBe(false);
    expect(hasWords("😀😀😀😀😀😀")).toBe(false);
    expect(hasWords("a!!!!")).toBe(false);
    expect(hasWords("Truck driver in Perth")).toBe(true);
    expect(hasWords("中文测试")).toBe(true);
    expect(hasWords("مرحبا بالعالم")).toBe(true);
  });
});

describe("Terminal input guard", () => {
  it("refuses a no-letter query and a no-letter free-text param", () => {
    expect(askBodyProblem({ query: "!!!!" })?.error).toMatch(/real words/);
    expect(askBodyProblem({ intent: "CHAT_COMPLETION_GENERAL", params: { message: "!!!!" } })?.error).toMatch(/real words/);
    expect(askBodyProblem({ intent: "X", params: { message: "a!!!!" } })?.error).toMatch(/real words/);
  });

  it("refuses long text and allows numeric non-text params", () => {
    const long = "a".repeat(MAX_QUESTION_CHARS + 1);
    expect(askBodyProblem({ query: long })?.error).toMatch(/too long/);
    expect(askBodyProblem({ intent: "X", params: { blockNumber: "1000" } })).toBeNull();
  });

  it("assembleAskBody refuses before any node body exists", () => {
    expect(assembleAskBody({ query: "!!!!" })).toEqual({ error: expect.stringMatching(/real words/) });
    expect(assembleAskBody({ intent: "CHAT_COMPLETION_GENERAL", params: { message: "!!!!" } })).toEqual({
      error: expect.stringMatching(/real words/),
    });
    expect(assembleAskBody({ query: "a".repeat(MAX_QUESTION_CHARS + 1) })).toEqual({ error: expect.stringMatching(/too long/) });
    expect("body" in assembleAskBody({ query: "What is the price of Bitcoin today?" })).toBe(true);
    expect("body" in assembleAskBody({ query: "比特币今天价格是多少？" })).toBe(true);
  });
});

describe("Buyer Desk field validation", () => {
  it("validates jurisdiction as a 2-letter code and names need letters", () => {
    expect(isValidJurisdiction("AU")).toBe(true);
    expect(isValidJurisdiction("au")).toBe(true);
    expect(isValidJurisdiction("!!")).toBe(false);
    expect(buyerFieldProblem({ name: "jurisdiction", label: "Jurisdiction", kind: "text" }, "!!")).toMatch(/2-letter/);
    expect(buyerFieldProblem({ name: "legalName", label: "Legal name", kind: "text" }, "!!!!")).toMatch(/real name/);
    expect(buyerFieldProblem({ name: "legalName", label: "Legal name", kind: "text" }, "a".repeat(201))).toMatch(/too long|or fewer/);
    expect(buyerFieldProblem({ name: "legalName", label: "Legal name", kind: "text" }, "")).toBeNull();
  });

  it("validateRequirement refuses odd names, bad jurisdictions and long values", () => {
    const cp = offeringById("nightshift/counterparty-due-diligence")!;
    const odd = validateRequirement(cp, { legalName: "!!!!", jurisdiction: "!!" });
    expect(odd.ok).toBe(false);
    expect(odd.invalid.length).toBeGreaterThanOrEqual(2);
    expect(odd.error).toMatch(/real name/);
    expect(odd.error).toMatch(/2-letter/);

    const long = validateRequirement(cp, { legalName: "A".repeat(201), jurisdiction: "AU" });
    expect(long.ok).toBe(false);
    expect(long.error).toMatch(/or fewer/);
  });

  it("all published samples still pass validation", () => {
    for (const offering of ACP_OFFERINGS) {
      const result = validateRequirement(offering, offering.samples);
      expect(result.ok, `${offering.id}: ${result.error}`).toBe(true);
    }
  });
});

describe("Doctor miner ref", () => {
  it("accepts ids and slugs and refuses symbols or over-long values", () => {
    expect(isValidDoctorMinerRef("6227")).toBe(true);
    expect(isValidDoctorMinerRef("nightshift-cve")).toBe(true);
    expect(isValidDoctorMinerRef("!!!!")).toBe(false);
    expect(isValidDoctorMinerRef("<img src=x>")).toBe(false);
    expect(isValidDoctorMinerRef("a".repeat(81))).toBe(false);
  });
});

describe("API routes refuse bad text before any node or AI call", () => {
  it("Cascade engine refuses a punctuation seed with the server reason", async () => {
    const res = await enginePost(postJson("https://x.test/api/cascade/engine", { seedFinding: "!!!!!!!!!!", dryRun: true }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/real words/);
  });

  it("Cascade what-if refuses a punctuation target", async () => {
    const res = await detonatePost(postJson("https://x.test/api/cascade/detonate", { target: "!!", scenario: "best" }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string; code?: string };
    expect(body.error).toMatch(/real organisation|at least 2 letters/);
    expect(body.code).toBe("invalid_target");
  });

  it("Cascade footprint refuses a punctuation profile name", async () => {
    const res = await footprintPost(postJson("https://x.test/api/cascade/footprint", { name: "!!!!" }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/real words/);
  });

  it("Doctor refuses symbols and over-long miner inputs", async () => {
    const bad = await doctorPost(postJson("https://x.test/api/doctor", { miner: "!!!!" }));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error?: string }).error).toMatch(/miner id/);
    const long = await doctorPost(postJson("https://x.test/api/doctor", { miner: "a".repeat(81) }));
    expect(long.status).toBe(400);
    expect(((await long.json()) as { error?: string }).error).toMatch(/too long/);
  });

  it("Terminal preview returns 400 with the reason without probing the node", async () => {
    const bad = await previewPost(postJson("https://x.test/api/terminal/preview", { query: "!!!!" }));
    expect(bad.status).toBe(400);
    const badBody = (await bad.json()) as { status?: string; detail?: string };
    expect(badBody.status).toBe("invalid");
    expect(badBody.detail).toMatch(/real words/);

    const long = await previewPost(postJson("https://x.test/api/terminal/preview", { query: "a".repeat(5000) }));
    expect(long.status).toBe(400);
    expect(((await long.json()) as { detail?: string }).detail).toMatch(/too long/);
  });
});
