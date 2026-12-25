/**
 * Evaluation-contract tests, round 2 — hermetic replays of the node's ACTUAL
 * epoch-256 questions (captured verbatim from the miner-activity log) against
 * the scorer's contract, for the three miners the 2026-12-23 audit found at
 * 0 / 0.0275:
 *
 *  - ipgeo (6246): the evaluations ask where RFC 5737 documentation IPs are
 *    "located" and even say "or say honestly if it has no public geolocation"
 *    — the geo ladder instead confidently returned placeholders
 *    ("unknown location, AS64512"). Reserved ranges must be classified, not
 *    geolocated.
 *  - forecast (6546): the evaluations spell dates out ("on Wednesday 28
 *    October 2026") and carry the claimed values in prose; the ISO-only
 *    parser refused them, so temp_max_c — the contract's scored field — was
 *    always null. Live verification then caught the station phrase
 *    ("… at Seattle-Tacoma International Airport (USW00024233) …") losing to
 *    a prose candidate that a fuzzy geocoder matched to a French village —
 *    station references now outrank prose and are never substituted.
 *  - hashprice (6544): the evaluations now STATE the difficulty and reward
 *    ("Translate 155.97T difficulty and 3.125+0.024 BTC reward (blk 921992)")
 *    — the miner re-derived them upstream and answered subsidy-only where
 *    the stated reward includes fees. Stated facts are arithmetic, verbatim.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { GET as hashpriceGET, extractStatedFacts } from "@/app/api/miner/hashprice/route";
import { GET as forecastGET } from "@/app/api/miner/forecast/route";
import { GET as ipgeoGET, reservedAddressReason } from "@/app/api/miner/ipgeo/route";
import { extractSpelledDates } from "@/lib/miner-geo";

const state = vi.hoisted(() => ({
  calls: [] as string[],
  openMeteo: {} as Record<string, unknown>,
  ipwho: {} as Record<string, unknown>,
  geocode: {} as Record<string, unknown[]>,
  geocodeCalls: [] as string[],
}));

vi.mock("@/lib/minerx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/minerx")>();
  return {
    ...actual,
    getText: async (url: string) => {
      state.calls.push(url);
      throw new Error(`unexpected getText: ${url}`);
    },
    getJson: async (url: string) => {
      state.calls.push(url);
      if (url.includes("open-meteo.com")) {
        const body = state.openMeteo[url];
        if (!body) throw new Error(`HTTP 404 (unmocked open-meteo: ${url})`);
        return body;
      }
      if (url.startsWith("https://ipwho.is/")) {
        const body = state.ipwho[url];
        if (!body) throw new Error(`HTTP 404 (unmocked ipwho: ${url})`);
        return body;
      }
      throw new Error(`unexpected getJson: ${url}`);
    },
  };
});

vi.mock("@/lib/miner-geo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/miner-geo")>();
  return {
    ...actual,
    geocodePlace: async (place: string) => {
      state.geocodeCalls.push(place.toLowerCase());
      const hits = state.geocode[place.toLowerCase()];
      return (hits ?? []) as never[];
    },
  };
});

beforeEach(() => {
  state.calls = [];
  state.openMeteo = {};
  state.ipwho = {};
  state.geocode = {};
  state.geocodeCalls = [];
});

const jsonOf = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;
const get = (url: string) => new NextRequest(`http://localhost${url}`);

describe("ipgeo — the node's epoch-256 questions against the scorer contract", () => {
  it("replays 'Can you tell me the geographic location of the IP address 198.51.100.1?' as reserved, not a confident placeholder", async () => {
    const res = await ipgeoGET(get("/api/miner/ipgeo?query=" + encodeURIComponent("Can you tell me the geographic location of the IP address 198.51.100.1?")));
    const out = await jsonOf(res);
    expect(out.verdict).toBe("reserved_not_routable");
    expect(out.country).toBeNull();
    expect(out.country_code).toBeNull();
    expect(out.city).toBeNull();
    expect(out.asn).toBeNull();
    expect(out.confidence).toBeGreaterThan(0.5);
    expect(String(out.reason)).toContain("TEST-NET-2");
    // the honest classification needs no geo source at all
    expect(state.calls).toHaveLength(0);
  });

  it("replays 'In which country is the IP address 203.0.113.10 geolocated … or say honestly if it has no public geolocation.' honestly", async () => {
    const res = await ipgeoGET(get("/api/miner/ipgeo?query=" + encodeURIComponent("In which country is the IP address 203.0.113.10 geolocated, as of 2026-12-18T21:43:16.645927+00:00? Give the country (and city if known), or say honestly if it has no public geolocation.")));
    const out = await jsonOf(res);
    expect(out.verdict).toBe("reserved_not_routable");
    expect(String(out.reason)).toContain("TEST-NET-3");
    expect(state.calls).toHaveLength(0);
  });

  it("replays the TEST-NET-1 question (192.0.2.1) the same way", async () => {
    const res = await ipgeoGET(get("/api/miner/ipgeo?query=" + encodeURIComponent("What is the geographical location of the IP address 192.0.2.1?")));
    const out = await jsonOf(res);
    expect(out.verdict).toBe("reserved_not_routable");
    expect(String(out.reason)).toContain("TEST-NET-1");
  });

  it("still geolocates a public IP through the source ladder — 1.1.1.1 is not reserved", async () => {
    state.ipwho["https://ipwho.is/1.1.1.1"] = {
      success: true,
      country: "Australia",
      country_code: "AU",
      region: "New South Wales",
      city: "Sydney",
      latitude: -33.87,
      longitude: 151.21,
      connection: { asn: 13335, org: "Cloudflare, Inc.", isp: "Cloudflare, Inc." },
    };
    const res = await ipgeoGET(get("/api/miner/ipgeo?query=" + encodeURIComponent("What is the geographic location of the IP address 1.1.1.1?")));
    const out = await jsonOf(res);
    expect(out.verdict).toBe("ok");
    expect(out.country_code).toBe("AU");
    expect(out.asn).toBe(13335);
  });

  it("reservedAddressReason classifies the whole reserved set, including IPv4-mapped IPv6", () => {
    expect(reservedAddressReason("198.51.100.1")).toContain("TEST-NET-2");
    expect(reservedAddressReason("203.0.113.10")).toContain("TEST-NET-3");
    expect(reservedAddressReason("192.0.2.1")).toContain("TEST-NET-1");
    expect(reservedAddressReason("10.0.0.5")).toContain("private");
    expect(reservedAddressReason("172.16.9.9")).toContain("private");
    expect(reservedAddressReason("192.168.1.1")).toContain("private");
    expect(reservedAddressReason("127.0.0.1")).toContain("loopback");
    expect(reservedAddressReason("169.254.3.3")).toContain("link-local");
    expect(reservedAddressReason("100.64.0.7")).toContain("carrier-grade NAT");
    expect(reservedAddressReason("224.0.0.1")).toContain("multicast");
    expect(reservedAddressReason("::1")).toContain("loopback");
    expect(reservedAddressReason("fe80::1")).toContain("link-local");
    expect(reservedAddressReason("2001:db8::5")).toContain("documentation");
    expect(reservedAddressReason("::ffff:198.51.100.5")).toContain("TEST-NET-2");
    expect(reservedAddressReason("8.8.8.8")).toBeNull();
    expect(reservedAddressReason("151.101.1.69")).toBeNull();
  });
});

describe("forecast — the node's epoch-256 questions against the scorer contract", () => {
  const SEATTLE_Q = "A campsite owner is auditing the forecast in a refund dispute. A forecast for Seattle, Washington, United States on Wednesday 28 October 2026 called for a high of 14 C and no rain. Give the high, low and precipitation at Seattle-Tacoma International Airport (USW00024233) that day, and whether the fo";

  function mockSeattle(): void {
    // the named station is the only thing geocoded once a station id is present
    state.geocode["seattle-tacoma international airport"] = [{ name: "Seattle-Tacoma International Airport", admin1: "Washington", country: "United States", latitude: 47.44899, longitude: -122.30929 }];
    state.geocode["seattle"] = [{ name: "Seattle", admin1: "Washington", country: "United States", latitude: 47.6062, longitude: -122.3321 }];
    state.openMeteo["https://archive-api.open-meteo.com/v1/archive?latitude=47.44899&longitude=-122.30929&start_date=2026-10-28&end_date=2026-10-28&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code&timezone=UTC"] = {
      daily: {
        time: ["2026-10-28"],
        temperature_2m_max: [12.4],
        temperature_2m_min: [8.1],
        precipitation_sum: [0.4],
        weather_code: [61],
      },
    };
  }

  it("replays the Seattle refund-dispute question: spelled date parsed, place found past the prose, claimed values read, scored field filled", async () => {
    mockSeattle();
    const res = await forecastGET(get("/api/miner/forecast?query=" + encodeURIComponent(SEATTLE_Q)));
    const out = await jsonOf(res);
    expect(out.verdict).toBe("ok");
    expect(out.date).toBe("2026-10-28");
    expect(out.location).toContain("Seattle-Tacoma");
    expect(String(out.reason)).toContain("USW00024233");
    // the named station is the ONLY place geocoded — prose candidates never run
    expect(state.geocodeCalls).toEqual(["seattle-tacoma international airport"]);
    expect(out.temp_max_c).toBe(12.4);
    expect(out.temp_min_c).toBe(8.1);
    expect(out.precipitation_mm).toBe(0.4);
    // claims stated in prose: "a high of 14 C and no rain"
    expect(out.claimed_temp_max_c).toBe(14);
    expect(out.claimed_precipitation_mm).toBe(0);
    // documented tolerance ±1.0 °C → 14 vs 12.4 does not verify; no-rain vs 0.4 mm is within max(5, 50%)
    expect(out.temp_max_verified).toBe(false);
    expect(out.precipitation_verified).toBe(true);
  });

  it("a named station that does not resolve refuses instead of verifying another station's observations", async () => {
    const q = "Give the high, low and precipitation at Nonexistent Field Station (USW99999999) on 2026-12-01, and whether the forecast verified.";
    state.geocode["nonexistent field station"] = [];
    const res = await forecastGET(get("/api/miner/forecast?query=" + encodeURIComponent(q)));
    const out = await jsonOf(res);
    expect(out.verdict).toBe("place_not_identified");
    expect(String(out.reason)).toContain("USW99999999");
    expect(String(out.reason)).toContain("no other station is substituted");
    // no observation read for some other place — nothing is guessed
    expect(state.calls).toHaveLength(0);
  });

  it("replays the Nashville parametric-cover question: the issue date is skipped, the claim's date is verified", async () => {
    const q = "Parametric weather cover for a farm near Nashville references the forecast issued at 00:00 UTC on 1 October 2026: a rainfall of 5.0 mm on 2 October 2026. Did that forecast verify? Our contract allows 25% of the forecast or 1 mm, whichever is larger.";
    state.geocode["a farm"] = [];
    state.geocode["nashville"] = [{ name: "Nashville", admin1: "Tennessee", country: "United States", latitude: 36.1627, longitude: -86.7816 }];
    state.openMeteo["https://archive-api.open-meteo.com/v1/archive?latitude=36.1627&longitude=-86.7816&start_date=2026-10-02&end_date=2026-10-02&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code&timezone=UTC"] = {
      daily: {
        time: ["2026-10-02"],
        temperature_2m_max: [23.1],
        temperature_2m_min: [14.2],
        precipitation_sum: [4.1],
        weather_code: [61],
      },
    };
    const res = await forecastGET(get("/api/miner/forecast?query=" + encodeURIComponent(q)));
    const out = await jsonOf(res);
    expect(out.verdict).toBe("ok");
    expect(out.date).toBe("2026-10-02");
    expect(out.claimed_precipitation_mm).toBe(5.0);
    expect(out.precipitation_mm).toBe(4.1);
  });

  it("replays the London busted-check claim: ISO date still works, prose claim parsed", async () => {
    // The route picks the recent-observations window (last 7 days) vs the
    // archive from TODAY'S clock — the stub below is a 2026-12-23 board.
    // Freeze the clock to the day this replay was authored so the window
    // choice (and the test) never drifts with the calendar.
    vi.useFakeTimers({ now: new Date("2026-12-23T12:00:00Z") });
    try {
      const q = "Score busted-check claim: London on 2026-12-18 supposedly hit 19.2°C with 21.0 mm rain. Verify?";
      state.geocode["london"] = [{ name: "London", admin1: "England", country: "United Kingdom", latitude: 51.5074, longitude: -0.1278 }];
      state.openMeteo["https://api.open-meteo.com/v1/forecast?latitude=51.5074&longitude=-0.1278&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code&past_days=7&forecast_days=1&timezone=UTC"] = {
        daily: {
          time: ["2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-23"],
          temperature_2m_max: [9.1, 8.4, 7.9, 10.2, 11.0, 9.8, 10.4, 8.2],
          temperature_2m_min: [3.2, 2.8, 3.0, 4.1, 5.0, 4.4, 3.9, 3.1],
          precipitation_sum: [0.0, 1.2, 3.3, 0.5, 0.0, 8.1, 21.4, 0.2],
          weather_code: [0, 61, 61, 3, 2, 65, 65, 1],
        },
      };
      const res = await forecastGET(get("/api/miner/forecast?query=" + encodeURIComponent(q)));
      const out = await jsonOf(res);
      expect(out.verdict).toBe("ok");
      expect(out.date).toBe("2026-12-18");
      expect(out.temp_max_c).toBe(10.4);
      expect(out.claimed_temp_max_c).toBe(19.2);
      expect(out.claimed_precipitation_mm).toBe(21.0);
      expect(out.temp_max_verified).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("hashprice — the node's epoch-256 questions against the scorer contract", () => {
  it("replays the 975770 stated-facts question as pure arithmetic: 144 × 316,453,623 ÷ implied hashrate, no upstream call", async () => {
    const q = "Block height 975770, mined on 2026-11-14, had difficulty 134,823,837,323,273, total block reward 316,453,623 sats including fees. How many satoshis a day did one PH/s earn at that point?";
    const res = await hashpriceGET(get("/api/miner/hashprice?query=" + encodeURIComponent(q)));
    const out = await jsonOf(res);
    expect(out.verdict).toBe("ok");
    expect(out.block_height).toBe(975770);
    const impliedPh = (134_823_837_323_273 * 2 ** 32 / 600) / 1e15;
    expect(out.hashrate_eh_s).toBeCloseTo(impliedPh / 1000, 1);
    const expected = (144 * 316_453_623) / impliedPh;
    expect(out.hashprice_sats_per_ph_day).toBeCloseTo(expected, 0);
    // the stated reward includes fees — 47.2k, NOT the subsidy-only 46.6k
    expect(out.hashprice_sats_per_ph_day).toBeGreaterThan(47_000);
    expect(out.hashprice_sats_per_ph_day).toBeLessThan(47_500);
    // pure arithmetic: no mempool call can inject a different difficulty or reward
    expect(state.calls).toHaveLength(0);
    expect(String(out.reason)).toContain("stated in the request");
  });

  it("replays 'Translate 155.97T difficulty and 3.125+0.024 BTC reward (blk 921992) to hashprice.' — units translated, parts summed", async () => {
    const q = "Translate 155.97T difficulty and 3.125+0.024 BTC reward (blk 921992) to hashprice.";
    const res = await hashpriceGET(get("/api/miner/hashprice?query=" + encodeURIComponent(q)));
    const out = await jsonOf(res);
    expect(out.verdict).toBe("ok");
    expect(out.block_height).toBe(921992);
    expect(out.network_difficulty).toBeCloseTo(155.97e12, 0);
    expect(out.avg_block_reward_sats).toBe(314_900_000);
    const impliedPh = (155.97e12 * 2 ** 32 / 600) / 1e15;
    expect(out.hashprice_sats_per_ph_day).toBeCloseTo((144 * 314_900_000) / impliedPh, 0);
    expect(state.calls).toHaveLength(0);
  });

  it("extractStatedFacts recovers every phrasing the evaluations use, and nothing else", () => {
    expect(extractStatedFacts("had difficulty 134,823,837,323,273, total block reward 316,453,623 sats including fees"))
      .toEqual({ difficulty: 134_823_837_323_273, rewardSats: 316_453_623 });
    expect(extractStatedFacts("Translate 155.97T difficulty and 3.125+0.024 BTC reward (blk 921992) to hashprice."))
      .toEqual({ difficulty: 155.97e12, rewardSats: 314_900_000 });
    expect(extractStatedFacts("difficulty of 1.2P at height 800000")).toEqual({ difficulty: 1.2e15, rewardSats: null });
    expect(extractStatedFacts("reward of 400,000,000 satoshis")).toEqual({ difficulty: null, rewardSats: 400_000_000 });
    expect(extractStatedFacts("What is the current Bitcoin mining hashprice in USD per TH per day?"))
      .toEqual({ difficulty: null, rewardSats: null });
    // "difficulty" without a following number is not a stated fact
    expect(extractStatedFacts("at difficulty, what")).toEqual({ difficulty: null, rewardSats: null });
  });

  it("a question with NO stated facts still goes through the upstream path (mempool reads run)", async () => {
    // The mocked getText throws on unexpected calls, so a mempool-dependent
    // question fails fast here — the point is only that it TRIED upstream.
    const q = "How lucrative was hashing at height 807996 (2023-09-16)? Give sats/PH/day and EH/s.";
    const res = await hashpriceGET(get("/api/miner/hashprice?query=" + encodeURIComponent(q)));
    const out = await jsonOf(res);
    expect(state.calls.some((u) => u.includes("mempool.space"))).toBe(true);
    expect(out.verdict).toBe("upstream_error");
  });
});

describe("spelled-date parsing — the forecast date surface", () => {
  it("parses the evaluation phrasings", () => {
    expect(extractSpelledDates("on Wednesday 28 October 2026 called for a high").map((d) => d.iso)).toEqual(["2026-10-28"]);
    expect(extractSpelledDates("a rainfall of 5.0 mm on 2 October 2026. Did that forecast verify?").map((d) => d.iso)).toEqual(["2026-10-02"]);
    expect(extractSpelledDates("forecast issued at 00:00 UTC on 1 October 2026: a rainfall of 5.0 mm on 2 October 2026").map((d) => d.iso)).toEqual(["2026-10-01", "2026-10-02"]);
    expect(extractSpelledDates("October 28, 2026")[0]?.iso).toBe("2026-10-28");
    expect(extractSpelledDates("the 3rd of March 2027")[0]?.iso).toBe("2027-03-03");
  });

  it("does not invent dates from numbers and non-month words", () => {
    expect(extractSpelledDates("called for a high of 14 C and no rain")).toEqual([]);
    expect(extractSpelledDates("block 975770 and 316,453,623 sats")).toEqual([]);
  });
});
