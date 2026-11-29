import { describe, expect, it } from "vitest";

import { formatMicroUsd, parseEscrowAccount } from "@/lib/telegraph/ledger";

/**
 * The escrow ledger is the fix for "it keeps asking to topup while I have
 * more than enough": the node holds deposits against unbilled deliveries, and
 * the parser must carry that hold through honestly — never as zero, never
 * invented. The shapes below are the fields the live node actually returns
 * (verified against GET /v1/ledger/account/{address}).
 */
describe("the Telegraph escrow ledger parser", () => {
  it("parses the node's live ledger shape", () => {
    const parsed = parseEscrowAccount({
      available: "0",
      balance: "200000",
      unbilled: "200000",
      deposited: "200000",
      withdrawn: "0",
      charge_limit: "1000000000",
      active_root: { balance: "0", seq: 76 },
      request: { status: "none" },
    });
    expect(parsed.available).toBe(0n);
    expect(parsed.balance).toBe(200000n);
    expect(parsed.unbilled).toBe(200000n);
    expect(parsed.deposited).toBe(200000n);
    expect(parsed.withdrawn).toBe(0n);
  });

  it("absent fields stay null — unavailable is never rendered as zero by fiat", () => {
    const parsed = parseEscrowAccount({ available: "5" });
    expect(parsed.available).toBe(5n);
    expect(parsed.balance).toBeNull();
    expect(parsed.unbilled).toBeNull();
    expect(parsed.deposited).toBeNull();
    expect(parsed.withdrawn).toBeNull();
  });

  it("junk values stay null", () => {
    const parsed = parseEscrowAccount({ available: "abc", balance: -5, unbilled: null, deposited: 1.5 });
    expect(parsed.available).toBeNull();
    expect(parsed.balance).toBeNull();
    expect(parsed.unbilled).toBeNull();
    expect(parsed.deposited).toBeNull();
  });

  it("formats µUSDC as plain dollars", () => {
    expect(formatMicroUsd(200000n)).toBe("0.20");
    expect(formatMicroUsd(10000n)).toBe("0.01");
    expect(formatMicroUsd(0n)).toBe("0.00");
    expect(formatMicroUsd(123456789n)).toBe("123.45");
    expect(formatMicroUsd(null)).toBeNull();
  });
});
