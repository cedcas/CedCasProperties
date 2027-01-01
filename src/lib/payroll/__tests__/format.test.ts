import { describe, expect, it } from "vitest";
import { formatBookingDate, formatCalendarDate, formatMDY, PAYROLL_COLUMNS, toPayrollTsv, type PayrollRowFields } from "../format";

const utc = (s: string) => new Date(s);

describe("formatMDY / formatCalendarDate / formatBookingDate", () => {
  it("formats M/D/YY with no leading zeros", () => {
    expect(formatMDY(utc("2026-11-05T00:00:00Z"))).toBe("11/5/26");
    expect(formatMDY(utc("2026-12-24T00:00:00Z"))).toBe("12/24/26");
    expect(formatMDY(utc("2027-01-01T00:00:00Z"))).toBe("1/1/27");
  });

  it("formatCalendarDate renders a UTC-midnight date without shifting a day, regardless of server timezone", () => {
    // The classic bug: a viewer behind UTC sees a UTC-midnight date shift one day earlier
    // without an explicit UTC render. formatCalendarDate must not shift it.
    expect(formatCalendarDate(utc("2026-11-05T00:00:00Z"))).toBe("11/5/26");
  });

  it("formatBookingDate renders a real instant as its Manila calendar date", () => {
    // 2026-12-20T18:00:00Z is 2026-12-21 02:00 in Manila (UTC+8) — the calendar date differs from the UTC date.
    expect(formatBookingDate(utc("2026-12-20T18:00:00Z"))).toBe("12/21/26");
  });
});

describe("toPayrollTsv", () => {
  function row(overrides: Partial<PayrollRowFields> = {}): PayrollRowFields {
    return {
      confirmationCode: "Booking #144",
      bookingDate: utc("2026-12-20T03:00:00Z"),
      startDate: utc("2027-01-05T00:00:00Z"),
      endDate: utc("2027-01-08T00:00:00Z"),
      nights: 3,
      guestName: "Guest A",
      listing: "Cozy 1BR Haven",
      ...overrides,
    };
  }

  it("emits the 7-column header row first", () => {
    const tsv = toPayrollTsv([]);
    expect(tsv).toBe(PAYROLL_COLUMNS.join("\t"));
  });

  it("emits one tab-separated line per row, in column order", () => {
    const tsv = toPayrollTsv([row()]);
    const lines = tsv.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1].split("\t")).toEqual(["Booking #144", "12/20/26", "1/5/27", "1/8/27", "3", "Guest A", "Cozy 1BR Haven"]);
  });

  it("strips tabs and newlines from cell values so they never corrupt the column count", () => {
    const tsv = toPayrollTsv([row({ guestName: "Guest\tA\nExtra", listing: "Mickey\r\nin Lipa" })]);
    const cells = tsv.split("\n")[1].split("\t");
    expect(cells).toHaveLength(PAYROLL_COLUMNS.length);
    expect(cells[5]).toBe("Guest A Extra");
    expect(cells[6]).toBe("Mickey in Lipa");
  });

  it("multiple rows stay on separate lines", () => {
    const tsv = toPayrollTsv([row(), row({ confirmationCode: "HM00000002" })]);
    expect(tsv.split("\n")).toHaveLength(3);
  });
});
