import { describe, expect, it } from "vitest";
import { extractHost } from "@/lib/minerx";

describe("extractHost — trailing sentence punctuation", () => {
  it("strips a final full stop after a URL (Ace report)", () => {
    expect(
      extractHost("Check live server availability, TLS reachability and latency of https://immi.homeaffairs.gov.au."),
    ).toBe("immi.homeaffairs.gov.au");
  });

  it("strips trailing dot on a bare URL", () => {
    expect(extractHost("https://immi.homeaffairs.gov.au.")).toBe("immi.homeaffairs.gov.au");
  });

  it("still accepts a clean host", () => {
    expect(extractHost("https://immi.homeaffairs.gov.au")).toBe("immi.homeaffairs.gov.au");
  });

  it("strips port after punctuation cleanup", () => {
    expect(extractHost("https://example.com:443.")).toBe("example.com");
  });
});
