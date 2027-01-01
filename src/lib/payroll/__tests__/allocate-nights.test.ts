import { describe, expect, it } from "vitest";
import {
  allocateNights,
  formatRunKey,
  lastDayOfMonth,
  nextRunKeyParts,
  parseRunKey,
  previousRunKeyParts,
  runKeyForDate,
  runToGenerateForManilaToday,
  runWindow,
} from "../allocate-nights";

const utc = (s: string) => new Date(s);

describe("runKeyForDate / formatRunKey / parseRunKey", () => {
  it("day 1-15 is H1, day 16-end is H2", () => {
    expect(runKeyForDate(utc("2027-01-01T00:00:00Z"))).toBe("2027-01-H1");
    expect(runKeyForDate(utc("2027-01-15T00:00:00Z"))).toBe("2027-01-H1");
    expect(runKeyForDate(utc("2027-01-16T00:00:00Z"))).toBe("2027-01-H2");
    expect(runKeyForDate(utc("2027-01-31T00:00:00Z"))).toBe("2027-01-H2");
  });

  it("formats with zero-padded month", () => {
    expect(formatRunKey({ year: 2027, month: 1, half: 1 })).toBe("2027-01-H1");
    expect(formatRunKey({ year: 2027, month: 12, half: 2 })).toBe("2027-12-H2");
  });

  it("parseRunKey inverts formatRunKey", () => {
    expect(parseRunKey("2027-01-H1")).toEqual({ year: 2027, month: 1, half: 1 });
    expect(parseRunKey("2026-12-H2")).toEqual({ year: 2026, month: 12, half: 2 });
  });

  it("parseRunKey throws on malformed input", () => {
    expect(() => parseRunKey("garbage")).toThrow();
    expect(() => parseRunKey("2027-13-H1")).not.toThrow(); // format is structural only — month bound isn't validated here
  });

  it("run keys sort chronologically as plain strings", () => {
    const keys = ["2027-02-H1", "2026-12-H2", "2027-01-H1", "2027-01-H2", "2026-12-H1"];
    expect([...keys].sort()).toEqual(["2026-12-H1", "2026-12-H2", "2027-01-H1", "2027-01-H2", "2027-02-H1"]);
  });
});

describe("lastDayOfMonth", () => {
  it("handles 31/30/28-day months", () => {
    expect(lastDayOfMonth(2027, 1)).toBe(31);
    expect(lastDayOfMonth(2027, 4)).toBe(30);
    expect(lastDayOfMonth(2027, 2)).toBe(28); // 2027 is not a leap year
  });

  it("handles February in a leap year", () => {
    expect(lastDayOfMonth(2028, 2)).toBe(29);
  });
});

describe("nextRunKeyParts / previousRunKeyParts", () => {
  it("H1 -> H2 same month", () => {
    expect(nextRunKeyParts({ year: 2027, month: 1, half: 1 })).toEqual({ year: 2027, month: 1, half: 2 });
  });

  it("H2 -> H1 next month, including year rollover", () => {
    expect(nextRunKeyParts({ year: 2027, month: 1, half: 2 })).toEqual({ year: 2027, month: 2, half: 1 });
    expect(nextRunKeyParts({ year: 2027, month: 12, half: 2 })).toEqual({ year: 2028, month: 1, half: 1 });
  });

  it("previousRunKeyParts is the inverse of nextRunKeyParts", () => {
    const cases: { year: number; month: number; half: 1 | 2 }[] = [
      { year: 2027, month: 1, half: 1 },
      { year: 2027, month: 1, half: 2 },
      { year: 2027, month: 12, half: 2 },
      { year: 2028, month: 1, half: 1 },
    ];
    for (const c of cases) {
      expect(previousRunKeyParts(nextRunKeyParts(c))).toEqual(c);
    }
  });
});

describe("runWindow", () => {
  it("H1 window is [1, 16)", () => {
    const { start, end } = runWindow({ year: 2027, month: 1, half: 1 });
    expect(start.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(end.toISOString()).toBe("2027-01-16T00:00:00.000Z");
  });

  it("H2 window is [16, 1st of next month)", () => {
    const { start, end } = runWindow({ year: 2027, month: 1, half: 2 });
    expect(start.toISOString()).toBe("2027-01-16T00:00:00.000Z");
    expect(end.toISOString()).toBe("2027-02-01T00:00:00.000Z");
  });

  it("H2 window rolls over the year in December", () => {
    const { end } = runWindow({ year: 2027, month: 12, half: 2 });
    expect(end.toISOString()).toBe("2028-01-01T00:00:00.000Z");
  });
});

describe("allocateNights — run assignment by start date, no split under 15 nights", () => {
  it("a short stay wholly inside one run", () => {
    expect(allocateNights({ checkInDate: utc("2027-01-05T00:00:00Z"), checkOutDate: utc("2027-01-08T00:00:00Z") })).toEqual([
      { runKey: "2027-01-H1", nights: 3 },
    ]);
  });

  it("15th -> 17th goes only in the 1st half (start-date rule), even though it touches the 2nd half", () => {
    // 2 nights total — well under the 15-night split threshold.
    expect(allocateNights({ checkInDate: utc("2027-01-15T00:00:00Z"), checkOutDate: utc("2027-01-17T00:00:00Z") })).toEqual([
      { runKey: "2027-01-H1", nights: 2 },
    ]);
  });

  it("16th -> later goes only in the 2nd half", () => {
    expect(allocateNights({ checkInDate: utc("2027-01-16T00:00:00Z"), checkOutDate: utc("2027-01-20T00:00:00Z") })).toEqual([
      { runKey: "2027-01-H2", nights: 4 },
    ]);
  });

  it("a stay crossing month end (30th/31st -> 2nd of next month) stays wholly in its start run", () => {
    // Jan 30 -> Feb 2: 3 nights, under 15, starts in Jan's 2nd half.
    expect(allocateNights({ checkInDate: utc("2027-01-30T00:00:00Z"), checkOutDate: utc("2027-02-02T00:00:00Z") })).toEqual([
      { runKey: "2027-01-H2", nights: 3 },
    ]);
  });

  it("February (28-day, non-leap) — a stay starting the 27th stays whole in Feb's 2nd half", () => {
    expect(allocateNights({ checkInDate: utc("2027-02-27T00:00:00Z"), checkOutDate: utc("2027-03-03T00:00:00Z") })).toEqual([
      { runKey: "2027-02-H2", nights: 4 },
    ]);
  });

  it("leap-year February (29 days) — a stay starting the 28th stays whole in Feb's 2nd half", () => {
    expect(allocateNights({ checkInDate: utc("2028-02-28T00:00:00Z"), checkOutDate: utc("2028-03-02T00:00:00Z") })).toEqual([
      { runKey: "2028-02-H2", nights: 3 },
    ]);
  });

  it("31-day month — a stay starting the 31st stays whole in that month's 2nd half", () => {
    expect(allocateNights({ checkInDate: utc("2027-01-31T00:00:00Z"), checkOutDate: utc("2027-02-03T00:00:00Z") })).toEqual([
      { runKey: "2027-01-H2", nights: 3 },
    ]);
  });

  it("14 nights, Jan 10 -> Jan 24: stays whole in the Jan 1-15 run (Owner example)", () => {
    expect(allocateNights({ checkInDate: utc("2027-01-10T00:00:00Z"), checkOutDate: utc("2027-01-24T00:00:00Z") })).toEqual([
      { runKey: "2027-01-H1", nights: 14 },
    ]);
  });

  it("boundary: 14 nights never splits even when it starts right at the edge", () => {
    // 14 nights starting the 2nd -> ends the 16th; entirely in the start run despite touching H2.
    const result = allocateNights({ checkInDate: utc("2027-01-02T00:00:00Z"), checkOutDate: utc("2027-01-16T00:00:00Z") });
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({ runKey: "2027-01-H1", nights: 14 });
  });
});

describe("allocateNights — 15+ nights split by night date (Owner's final rule)", () => {
  it("14 vs 15 nights from the same start date: 14 never splits, 15 always does", () => {
    // Same check-in (Jan 10); 14 nights ends Jan 24 (whole stay in H1); 15 nights ends Jan 25
    // (crosses into H2) — the one-night difference must flip whether it splits at all.
    expect(allocateNights({ checkInDate: utc("2027-01-10T00:00:00Z"), checkOutDate: utc("2027-01-24T00:00:00Z") })).toEqual([
      { runKey: "2027-01-H1", nights: 14 },
    ]);
    expect(allocateNights({ checkInDate: utc("2027-01-10T00:00:00Z"), checkOutDate: utc("2027-01-25T00:00:00Z") })).toEqual([
      { runKey: "2027-01-H1", nights: 6 },
      { runKey: "2027-01-H2", nights: 9 },
    ]);
  });

  it("boundary: exactly 15 nights splits by night date", () => {
    // Jan 1 -> Jan 16: 15 nights (Jan 1..Jan 15), all within H1 — a single-run split result.
    expect(allocateNights({ checkInDate: utc("2027-01-01T00:00:00Z"), checkOutDate: utc("2027-01-16T00:00:00Z") })).toEqual([
      { runKey: "2027-01-H1", nights: 15 },
    ]);
  });

  it("16 nights, Jan 1 -> Jan 17: 15 in H1 / 1 in H2 (Owner example)", () => {
    expect(allocateNights({ checkInDate: utc("2027-01-01T00:00:00Z"), checkOutDate: utc("2027-01-17T00:00:00Z") })).toEqual([
      { runKey: "2027-01-H1", nights: 15 },
      { runKey: "2027-01-H2", nights: 1 },
    ]);
  });

  it("Nov 18 -> Dec 24 (36 nights): 13 / 15 / 8 across three runs (Owner example)", () => {
    expect(allocateNights({ checkInDate: utc("2026-11-18T00:00:00Z"), checkOutDate: utc("2026-12-24T00:00:00Z") })).toEqual([
      { runKey: "2026-11-H2", nights: 13 },
      { runKey: "2026-12-H1", nights: 15 },
      { runKey: "2026-12-H2", nights: 8 },
    ]);
  });

  it("a stay of exactly 15 nights that starts on the 16th splits across H2 and the next month's H1", () => {
    // Jan 16 -> Jan 31 is only 15 nights IF the month has 31 days... Jan 16->Jan31 = 15 nights, all in H2 (no split).
    // Use Jan 20 -> Feb 4 (15 nights) to force a real cross-month split.
    expect(allocateNights({ checkInDate: utc("2027-01-20T00:00:00Z"), checkOutDate: utc("2027-02-04T00:00:00Z") })).toEqual([
      { runKey: "2027-01-H2", nights: 12 },
      { runKey: "2027-02-H1", nights: 3 },
    ]);
  });

  it("never counts a stay twice — allocation nights always sum to the total", () => {
    const stay = { checkInDate: utc("2026-11-18T00:00:00Z"), checkOutDate: utc("2026-12-24T00:00:00Z") };
    const total = allocateNights(stay).reduce((sum, a) => sum + a.nights, 0);
    expect(total).toBe(36);
  });
});

describe("allocateNights — degenerate input", () => {
  it("returns [] for a non-positive-length stay", () => {
    expect(allocateNights({ checkInDate: utc("2027-01-05T00:00:00Z"), checkOutDate: utc("2027-01-05T00:00:00Z") })).toEqual([]);
    expect(allocateNights({ checkInDate: utc("2027-01-05T00:00:00Z"), checkOutDate: utc("2027-01-01T00:00:00Z") })).toEqual([]);
  });
});

describe("runToGenerateForManilaToday — cron date decision", () => {
  it("the 15th generates that month's 1st-half run", () => {
    expect(runToGenerateForManilaToday(utc("2027-01-15T00:00:00Z"))).toEqual({ year: 2027, month: 1, half: 1 });
  });

  it("the last day of a 31-day month generates the 2nd-half run", () => {
    expect(runToGenerateForManilaToday(utc("2027-01-31T00:00:00Z"))).toEqual({ year: 2027, month: 1, half: 2 });
  });

  it("the last day of February (28/29) generates the 2nd-half run", () => {
    expect(runToGenerateForManilaToday(utc("2027-02-28T00:00:00Z"))).toEqual({ year: 2027, month: 2, half: 2 });
    expect(runToGenerateForManilaToday(utc("2028-02-29T00:00:00Z"))).toEqual({ year: 2028, month: 2, half: 2 });
  });

  it("every other day generates nothing", () => {
    expect(runToGenerateForManilaToday(utc("2027-01-14T00:00:00Z"))).toBeNull();
    expect(runToGenerateForManilaToday(utc("2027-01-16T00:00:00Z"))).toBeNull();
    expect(runToGenerateForManilaToday(utc("2027-01-30T00:00:00Z"))).toBeNull();
  });
});
