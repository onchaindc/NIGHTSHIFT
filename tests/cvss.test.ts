import { describe, expect, it } from "vitest";

import { cvss31BaseScore } from "@/lib/cvss";

describe("cvss31BaseScore", () => {
  it("computes the Log4Shell 10.0 anchor", () => {
    expect(cvss31BaseScore("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H")).toBe(10);
  });

  it("computes the common 9.8 network-unauthenticated anchor", () => {
    expect(cvss31BaseScore("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H")).toBe(9.8);
  });

  it("computes the 8.8 low-privilege anchor", () => {
    expect(cvss31BaseScore("AV:N/AC:L/PR:L/UI:N/S:U/C:H/I:H/A:H")).toBe(8.8);
  });

  it("computes a low-severity reflected-XSS vector (5.0)", () => {
    // CVSS:3.1/AV:N/AC:H/PR:N/UI:R/S:U/C:L/I:L/A:L — hand-computed 4.99… → 5.0
    expect(cvss31BaseScore("CVSS:3.1/AV:N/AC:H/PR:N/UI:R/S:U/C:L/I:L/A:L")).toBe(5);
  });

  it("returns null for malformed or missing vectors", () => {
    expect(cvss31BaseScore(null)).toBeNull();
    expect(cvss31BaseScore("")).toBeNull();
    expect(cvss31BaseScore("not-a-vector")).toBeNull();
    expect(cvss31BaseScore("CVSS:3.1/AV:X/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H")).toBeNull();
  });

  it("is case-insensitive", () => {
    expect(cvss31BaseScore("cvss:3.1/av:n/ac:l/pr:n/ui:n/s:u/c:h/i:h/a:h")).toBe(9.8);
  });
});
