/**
 * The intent directory's depth contract: the node publishes lifecycle, class
 * and family for every intent, and the directory now surfaces them. A
 * `registered` intent is canonical on chain but not yet actively served —
 * the network's visible growth edge — and it must never be folded into
 * `active` to make the catalog look healthier than the registry reports.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { intentLifecycleCounts, type NetworkIntent } from "@/lib/explorer/network";

const fixture: NetworkIntent[] = [
  { intent_id: "A", intent_name: "A", miner_count: 10, lifecycle_state: "active", class: "judgment", family: "A" },
  { intent_id: "B", intent_name: "B", miner_count: 3, lifecycle_state: "registered" },
  { intent_id: "C", intent_name: "C", miner_count: 0 }, // no state published
  { intent_id: "D", intent_name: "D", miner_count: 1, lifecycle_state: "ACTIVE" }, // case drift
];

describe("the lifecycle tally uses the node's own states, never folded", () => {
  it("counts active, registered and unspecified separately, case-insensitively", () => {
    expect(intentLifecycleCounts(fixture)).toEqual({ active: 2, registered: 1, unspecified: 1 });
  });

  it("is zero-sum over the registry", () => {
    const counts = intentLifecycleCounts(fixture);
    expect(counts.active + counts.registered + counts.unspecified).toBe(fixture.length);
  });
});

describe("the intent directory surfaces the node's full metadata", () => {
  const lib = readFileSync("src/lib/explorer/network.ts", "utf8");
  const page = readFileSync("src/app/(explorer)/intents/page.tsx", "utf8");

  it("captures lifecycle_state, class and family on the network intent type", () => {
    for (const field of ["lifecycle_state", "class", "family"]) {
      expect(lib).toContain(field);
    }
  });

  it("filters by lifecycle and orders by coverage as real server navigation", () => {
    expect(page).toContain("intentLifecycleCounts");
    expect(page).toContain('name="lifecycle"');
    expect(page).toContain('"coverage"');
  });

  it("renders the coming-online state as its own badge, not a health claim", () => {
    expect(page).toContain("coming online");
  });
});

describe("the depth facts carry through the rest of the explorer", () => {
  it("the intent detail page names the lifecycle stage and family/class", () => {
    const detail = readFileSync("src/app/(explorer)/intents/[intent]/page.tsx", "utf8");
    expect(detail).toContain("lifecycle_state");
    expect(detail).toContain("family: ");
  });

  it("the overview states the deepest specialist's coverage against the full registry", () => {
    const overview = readFileSync("src/app/(explorer)/page.tsx", "utf8");
    expect(overview).toContain("deepest single specialist");
    expect(overview).toContain('href="/intents"');
  });

  it("the miner catalog links the full searchable intent registry", () => {
    const miners = readFileSync("src/app/(explorer)/miners/page.tsx", "utf8");
    const browser = readFileSync("src/components/explorer/miners-browser.tsx", "utf8");
    // The catalog page renders MinersBrowser; the registry link lives in the
    // browser component since the instant client-side search refactor.
    expect(miners).toContain("MinersBrowser");
    expect(browser).toContain('href="/intents"');
    expect(browser).toContain("intents, searchable");
  });
});
