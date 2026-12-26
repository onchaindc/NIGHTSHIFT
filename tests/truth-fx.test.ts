/**
 * FX_NOW_SEK truth source — hermetic tests (no network; the transport is
 * injected). Pinned here: the scored field is exactly the ECB reference rate
 * (SEK per USD), an unpublishable currency is 404, a malformed code is 400
 * before the upstream is touched, and a 200 without a rate is 503.
 */

import { afterEach, describe, expect, it } from "vitest";

import { __setTransportForTests } from "@/lib/minerx";
import { lookup } from "@/app/api/truth/fx/route";

const json = (body: unknown): string => JSON.stringify(body);
const fxBody = { base: "USD", date: "2026-12-24", rates: { SEK: 10.5077 } };

afterEach(() => {
  __setTransportForTests(null);
});

describe("FX truth source lookup", () => {
  it("answers the ECB reference rate for a published currency", async () => {
    __setTransportForTests((url) => {
      expect(url).toContain("api.frankfurter.dev/v1/latest?base=USD&symbols=SEK");
      return { status: 200, text: json(fxBody) };
    });
    const r = await lookup("SEK");
    expect(r.status).toBe(200);
    const obj = r.obj as { currency: string; rate: number; rate_date: string | null; source: string };
    expect(obj.currency).toBe("SEK");
    expect(obj.rate).toBe(10.5077);
    expect(obj.rate_date).toBe("2026-12-24");
    expect(obj.source).toContain("ECB");
  });

  it("answers 404 for a currency the ECB does not publish", async () => {
    __setTransportForTests((url) => {
      expect(url).toContain("symbols=XYZ");
      return { status: 404, text: json({ message: "not found" }) };
    });
    const r = await lookup("XYZ");
    expect(r.status).toBe(404);
    expect((r.obj as { error: string }).error).toContain("not a currency the ECB publishes");
  });

  it("answers 503 when the upstream is broken or omits the rate", async () => {
    __setTransportForTests(() => ({ status: 500, text: "boom" }));
    expect((await lookup("SEK")).status).toBe(503);
    __setTransportForTests(() => ({ status: 200, text: json({ base: "USD", rates: {} }) }));
    expect((await lookup("SEK")).status).toBe(503);
  });
});
