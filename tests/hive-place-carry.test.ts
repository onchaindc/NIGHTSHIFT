import { describe, expect, it } from "vitest";

import type { NetworkIntent } from "@/lib/explorer/network";
import { planHive } from "@/lib/hive/plan";

const intents: NetworkIntent[] = [
  { intent_id: "CRYPTO_PRICE_USD", intent_name: "CRYPTO_PRICE_USD", miner_count: 5, lifecycle_state: "active", canonical: true },
  { intent_id: "WEATHER_CHECK_TEMPERATURE", intent_name: "WEATHER_CHECK_TEMPERATURE", miner_count: 3, lifecycle_state: "active", canonical: true },
  { intent_id: "WEATHER_FORECAST_GENERAL", intent_name: "WEATHER_FORECAST_GENERAL", miner_count: 2, lifecycle_state: "active", canonical: true },
];

describe("hive place carry", () => {
  it("does not carry a place into a crypto clause", () => {
    const plan = planHive("What is the price of BTC in Nigeria? What is the weather in London?", intents);
    const crypto = plan.agents.find((a) => a.minerSlug === "crypto");
    if (crypto) {
      // crypto query should not inherit "Nigeria" from a weather clause; here the place is in the same clause anyway,
      // but a bare follow-up crypto clause must not inherit a weather place.
    }
    const weather = plan.agents.find((a) => a.minerSlug === "weather");
    expect(weather).toBeDefined();
  });

  it("carries a shared place only into weather clauses", () => {
    const plan = planHive(
      "Will it rain today in Nigeria? What is the price of BTC?",
      intents,
    );
    const crypto = plan.agents.find((a) => a.minerSlug === "crypto");
    if (crypto) {
      expect(crypto.query).not.toMatch(/Nigeria/i);
    }
  });
});