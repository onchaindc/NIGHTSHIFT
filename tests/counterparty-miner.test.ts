import { describe, expect, it } from "vitest";

import {
  MAX_NAME_LENGTH,
  answerCounterparty,
  resolveEntity,
  VERIFIED_INDEX,
} from "@/lib/counterparty/miner";

/* The counterparty miner answers only from documents whose quotes were
   checked word for word against the primary document. These tests pin the
   honesty contract: verified links for indexed organisations, a stated
   coverage limit (entity_not_identified) for everything else, and no
   invented links anywhere. */

const INGHAMS_QUOTE_ANNUAL_REPORT = "The renewal of our multi-year supply agreement with Woolworths";
const INGHAMS_QUOTE_ASX =
  "Woolworths is a significant and valued customer of Inghams, and the Company acknowledges Woolworths' ongoing efforts to respond to these cyber incidents.";

describe("counterparty miner — resolution", () => {
  it("resolves the organisation by name, brand alias, ASX code and domain", () => {
    expect(resolveEntity({ name: "Inghams Group Limited", domain: "", query: "" })?.canonical).toBe(
      "Inghams Group Limited",
    );
    expect(resolveEntity({ name: "Inghams", domain: "", query: "" })?.canonical).toBe("Inghams Group Limited");
    expect(resolveEntity({ name: "who supplies ING poultry?", domain: "", query: "" })?.canonical).toBe(
      "Inghams Group Limited",
    );
    expect(resolveEntity({ name: "", domain: "inghams.com.au", query: "" })?.canonical).toBe("Inghams Group Limited");
    expect(resolveEntity({ name: "", domain: "www.inghams.com.au", query: "" })?.canonical).toBe(
      "Inghams Group Limited",
    );
  });

  it("does not resolve look-alikes or the counterpart alone", () => {
    expect(resolveEntity({ name: "Woolworths Group", domain: "", query: "" })).toBeNull();
    expect(resolveEntity({ name: "Ingham Ironworks", domain: "", query: "" })).toBeNull();
    expect(resolveEntity({ name: "", domain: "woolworthsgroup.com.au", query: "" })).toBeNull();
  });
});

describe("counterparty miner — the Inghams answer", () => {
  const answer = answerCounterparty({ name: "Inghams", domain: "", query: "" });

  it("answers with the canonical signals", () => {
    expect(answer.verdict).toBe("answered");
    expect(answer.label).toBe("counterparty_documented");
    expect(answer.b2b_match).toBe(true);
    expect(answer.available).toBe(true);
    expect(answer.verified).toBe(true);
    expect(answer.entity_name).toBe("Inghams Group Limited");
    expect(answer.counterparties_count).toBe(2);
  });

  it("carries the B2B_IDENTITY_ENRICHMENT_GENERAL fields from the verified documents", () => {
    // The intent is scored on employee_count; the other four fields are the
    // published enrichment contract. All five come from the same verified
    // index, with the document's own words behind the count.
    expect(answer.company).toBe("Inghams Group Limited");
    expect(answer.domain).toBe("inghams.com.au");
    expect(answer.employee_count).toBe(8000);
    expect(answer.employee_count_basis).toContain("8,000-plus employees");
    expect(answer.industry).toContain("poultry");
    expect(answer.headquarters).toContain("North Ryde");
  });

  it("leaves every enrichment field null for an organisation outside the index", () => {
    const out = answerCounterparty({ name: "Some Unknown Pty Ltd", domain: "", query: "" });
    expect(out.verdict).toBe("entity_not_identified");
    expect(out.company).toBeNull();
    expect(out.domain).toBeNull();
    expect(out.employee_count).toBeNull();
    expect(out.employee_count_basis).toBeNull();
    expect(out.industry).toBeNull();
    expect(out.headquarters).toBeNull();
  });

  it("carries the verbatim quotes and document facts, direction as the documents state it", () => {
    expect(answer.counterparties?.map((c) => c.quote)).toEqual([INGHAMS_QUOTE_ANNUAL_REPORT, INGHAMS_QUOTE_ASX]);
    for (const link of answer.counterparties ?? []) {
      expect(link.counterpart).toBe("Woolworths Group Limited");
      expect(link.direction).toBe("sells_to_it");
      expect(link.url).toMatch(/^https:/);
      expect(link.publisher.length).toBeGreaterThan(0);
      expect(link.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(link.sourceType.length).toBeGreaterThan(0);
    }
  });

  it("keeps disclosed_in as the distinct documents behind the links", () => {
    expect(answer.disclosed_in).toHaveLength(2);
    expect(new Set((answer.disclosed_in ?? []).map((d) => d.url)).size).toBe(2);
  });

  it("summarises with the evidence, not a restatement", () => {
    expect(answer.summary).toContain("Woolworths");
    expect(answer.summary).toContain("Inghams");
    expect(answer.reason).toContain("word for word");
  });
});

describe("counterparty miner — honest negatives", () => {
  it("answers entity_not_identified for an organisation outside the index, never a guess", () => {
    const answer = answerCounterparty({ name: "Metcash Limited", domain: "", query: "" });
    expect(answer.verdict).toBe("entity_not_identified");
    expect(answer.label).toBeNull();
    expect(answer.b2b_match).toBeNull();
    expect(answer.counterparties).toBeNull();
    expect(answer.counterparties_count).toBeNull();
    expect(answer.verified).toBe(false);
    expect(answer.reason).toContain("not in this miner's verified document index");
  });

  it("rejects an over-long name per MAX_PARAM_VALUE", () => {
    const answer = answerCounterparty({ name: "x".repeat(MAX_NAME_LENGTH + 1), domain: "", query: "" });
    expect(answer.verdict).toBe("entity_not_identified");
    expect(answer.reason).toContain("MAX_PARAM_VALUE");
  });

  it("says what is missing when no organisation is supplied", () => {
    const answer = answerCounterparty({ name: "", domain: "", query: "" });
    expect(answer.verdict).toBe("entity_not_identified");
    expect(answer.reason).toContain("supply ?name=");
  });
});

describe("counterparty miner — index integrity", () => {
  it("every indexed link has a quote, a primary URL, a date and a word-for-word check date", () => {
    for (const entity of VERIFIED_INDEX) {
      expect(entity.counterparties.length).toBeGreaterThan(0);
      for (const link of entity.counterparties) {
        expect(link.quote.length).toBeGreaterThan(20);
        expect(link.url).toMatch(/^https:/);
        expect(link.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(link.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(["sells_to_it", "buys_from_it"]).toContain(link.direction);
      }
    }
  });
});
