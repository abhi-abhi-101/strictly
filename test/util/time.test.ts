import { describe, it, expect } from "vitest";
import { formatIst, nightId, fixedClock, systemClock } from "../../src/util/time.js";

describe("time", () => {
  it("formats a time in India time", () => {
    expect(formatIst(new Date("2026-12-21T00:00:00Z"))).toBe("2026-12-21 05:30:00 IST");
    expect(formatIst(new Date("2026-12-31T18:29:59Z"))).toBe("2026-12-31 23:59:59 IST");
    expect(formatIst(new Date("2026-12-31T18:30:00Z"))).toBe("2027-01-01 00:00:00 IST");
  });

  it("names a night by the India date it starts on, from noon to noon", () => {
    expect(nightId(new Date("2026-12-21T06:29:59Z"))).toBe("2026-12-20");
    expect(nightId(new Date("2026-12-21T06:30:00Z"))).toBe("2026-12-21");
    expect(nightId(new Date("2026-12-20T18:30:00Z"))).toBe("2026-12-20");
    expect(nightId(new Date("2026-12-21T18:29:59Z"))).toBe("2026-12-21");
    expect(nightId(new Date("2027-01-01T03:00:00Z"))).toBe("2026-12-31");
  });

  it("gives a set time from the fixed clock and the current time from the system clock", () => {
    expect(fixedClock("2026-12-21T00:00:00Z").now().toISOString()).toBe("2026-12-21T00:00:00.000Z");
    expect(systemClock.now()).toBeInstanceOf(Date);
  });
});
