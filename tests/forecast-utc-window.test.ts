/**
 * Forecast UTC window — hermetic tests (no network).
 *
 * Pinned here: daily aggregates are read with timezone=UTC on BOTH Open-Meteo
 * endpoints (a coordinate-resolved local day — timezone=auto — shifted the
 * window for the Americas and cost half the scored fields: epoch 263 scored
 * 0.5 vs 0.9954 at 253), and the verbatim-question extractors keep their
 * shapes.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { __setTransportForTests } from "@/lib/minerx";
import { __forecastInternalsForTests as f } from "@/app/api/miner/forecast/route";

const json = (body: unknown): string => JSON.stringify(body);
const archiveBody = {
  daily: { time: ["2025-12-01"], temperature_2m_max: [6.0], temperature_2m_min: [1.2], precipitation_sum: [0.0], weather_code: [3] },
};
const recentBody = {
  daily: { time: ["2026-12-22"], temperature_2m_max: [9.4], temperature_2m_min: [2.1], precipitation_sum: [3.2], weather_code: [61] },
};

afterEach(() => {
  __setTransportForTests(null);
  vi.unstubAllGlobals();
});

describe("observedDaily reads UTC windows", () => {
  it("pins timezone=UTC on the archive read (older dates)", async () => {
    const calls: string[] = [];
    __setTransportForTests((url) => {
      calls.push(url);
      return { status: 200, text: json(archiveBody) };
    });
    const d = await f.observedDaily(40.713, -74.006, "2025-12-01");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("archive-api.open-meteo.com");
    expect(calls[0]).toContain("timezone=UTC");
    expect(calls[0]).not.toContain("timezone=auto");
    expect(d?.tempMin).toBe(1.2);
    expect(d?.tempMax).toBe(6.0);
    expect(d?.precip).toBe(0.0);
  });

  it("pins timezone=UTC on the recent-observations read (last week)", async () => {
    // The recent-window pick (daysAgo <= 6) reads TODAY'S clock; 2026-12-22
    // only lands in that window while the wall clock is near 2026-12-24.
    // Freeze the clock to the verified day so the test never drifts stale.
    vi.useFakeTimers({ now: new Date("2026-12-24T12:00:00Z") });
    try {
      const calls: string[] = [];
      __setTransportForTests((url) => {
        calls.push(url);
        return { status: 200, text: json(recentBody) };
      });
      const d = await f.observedDaily(52.52, 13.41, "2026-12-22");
      expect(calls[0]).toContain("api.open-meteo.com/v1/forecast");
      expect(calls[0]).toContain("timezone=UTC");
      expect(d?.precip).toBe(3.2);
      expect(d?.tempMin).toBe(2.1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns null when the date has no observation row", async () => {
    __setTransportForTests(() => ({
      status: 200,
      text: json({ daily: { time: [], temperature_2m_max: [], temperature_2m_min: [], precipitation_sum: [], weather_code: [] } }),
    }));
    const d = await f.observedDaily(40.713, -74.006, "2025-12-01");
    expect(d).toBeNull();
  });
});

describe("verbatim-question extractors", () => {
  it("station-ID references keep name and id", () => {
    expect(f.extractStationRefs("Report the observed low and precipitation at Seattle-Tacoma International Airport (USW00024233) on 2025-12-20"))
      .toEqual([{ name: "Seattle-Tacoma International Airport", id: "USW00024233" }]);
  });

  it("claimed values come out of the prose claim", () => {
    expect(f.extractClaimsFromText("A forecast called for a high of 14 C and no rain in Lisbon on 2 October 2026"))
      .toEqual({ max: 14, min: null, precip: 0 });
    expect(f.extractClaimsFromText("a rainfall of 5.0 mm on 2 October 2026").precip).toBe(5.0);
  });

  it("the near-split keeps both the full phrase and the tail place", () => {
    const c = f.extractPlaceCandidates("What was actually measured at a farm near Nashville on 2026-12-01?");
    expect(c.some((x) => x === "Nashville")).toBe(true);
  });

  it("a plain named place lands as its own candidate (comma is a stop char)", () => {
    const c = f.extractPlaceCandidates("The forecast for Seattle, Washington on 2026-10-28 was wrong.");
    expect(c).toContain("Seattle");
  });
});
