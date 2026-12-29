/**
 * Forecast hourly window — hermetic tests (no network).
 *
 * Pinned here: the forward WEATHER_FORECAST_GENERAL window is aggregated from
 * the model's HOURLY series over the exact window starting at the current
 * hour (forecast_hours=N, timezone=UTC), the window's condition is the most
 * severe WMO code present in the reference lane's vocabulary, the peak
 * precipitation probability is the hourly maximum, and the sentence mirrors
 * the reference lane's wording. The 2026-12-29 13:51 UTC grading failed the
 * previous daily-days aggregate: Reno day-0 read 25 % overcast while the
 * window's peak is 100 % heavy snowfall arriving tonight.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { __setTransportForTests } from "@/lib/minerx";
import { __forecastInternalsForTests as f } from "@/app/api/miner/forecast/route";

const json = (body: unknown): string => JSON.stringify(body);

afterEach(() => {
  __setTransportForTests(null);
  vi.unstubAllGlobals();
});

describe("forecastHourly aggregates the exact forward window", () => {
  it("requests hourly variables with forecast_hours=N and timezone=UTC, returning window extremes and peak probability", async () => {
    const calls: string[] = [];
    __setTransportForTests((url) => {
      calls.push(url);
      return {
        status: 200,
        text: json({
          hourly: {
            time: ["2026-12-29T14:00", "2026-12-29T15:00", "2026-12-30T03:00"],
            temperature_2m: [7.1, 6.4, -1.4],
            precipitation: [0.0, 0.2, 3.5],
            precipitation_probability: [25, 40, 100],
            weather_code: [3, 61, 75],
          },
        }),
      };
    });
    const win = await f.forecastHourly(39.5296, -119.8138, 24);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("api.open-meteo.com/v1/forecast");
    expect(calls[0]).toContain("hourly=temperature_2m,precipitation,precipitation_probability,weather_code");
    expect(calls[0]).toContain("forecast_hours=24");
    expect(calls[0]).toContain("timezone=UTC");
    expect(win).toEqual({ tempMax: 7.1, tempMin: -1.4, precipProb: 100, precipMm: 3.7, code: 75 });
  });

  it("clamps the window into the model's 1..240 reach", async () => {
    const calls: string[] = [];
    __setTransportForTests((url) => {
      calls.push(url);
      return { status: 200, text: json({ hourly: { time: ["2026-12-29T14:00"], temperature_2m: [1.0], precipitation: [0], precipitation_probability: [0], weather_code: [0] } }) };
    });
    await f.forecastHourly(0, 0, 9999);
    await f.forecastHourly(0, 0, 0);
    expect(calls[0]).toContain("forecast_hours=240");
    expect(calls[1]).toContain("forecast_hours=1");
  });

  it("returns null when the model answers no hourly temperatures — nothing is guessed", async () => {
    __setTransportForTests(() => ({ status: 200, text: json({ hourly: { time: [] } }) }));
    const win = await f.forecastHourly(0, 0, 24);
    expect(win).toBeNull();
  });
});

describe("the window condition is the most severe WMO code present", () => {
  it("ranks thunderstorm > snow > rain > drizzle > fog > overcast > partly cloudy > clear", () => {
    expect(f.mostSevereCode([3, 75, 61, 3])).toBe(75);
    expect(f.mostSevereCode([0, 2, 3, 45])).toBe(45);
    expect(f.mostSevereCode([0, 2])).toBe(2);
    expect(f.mostSevereCode([95, 65, 80])).toBe(95);
    expect(f.mostSevereCode([null, null])).toBeNull();
  });

  it("uses the reference lane's condition vocabulary", () => {
    expect(f.wmoLabel(75)).toBe("Heavy snowfall");
    expect(f.wmoLabel(45)).toBe("Fog");
    expect(f.wmoLabel(0)).toBe("Clear sky");
    expect(f.wmoLabel(2)).toBe("Partly cloudy");
    expect(f.wmoLabel(3)).toBe("Overcast");
    expect(f.wmoLabel(65)).toBe("Heavy rain");
    expect(f.wmoLabel(95)).toBe("Thunderstorm");
  });
});
