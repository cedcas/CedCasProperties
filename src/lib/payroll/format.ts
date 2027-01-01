/**
 * Admin Reports — Payroll (Phase 1), Jan 2027. Pure display/export formatting — no Prisma,
 * no I/O. See docs/claude/HIL_FEAT_Admin_Payroll_Report.md and DEC-050.
 */

import { toUtcMidnight } from "@/lib/dates";

export const PAYROLL_COLUMNS = [
  "Confirmation code",
  "Booking date",
  "Start date",
  "End date",
  "Nights",
  "Guest",
  "Listing",
] as const;

export interface PayrollRowFields {
  confirmationCode: string;
  bookingDate: Date;
  startDate: Date;
  endDate: Date;
  nights: number;
  guestName: string;
  listing: string;
}

/**
 * `M/D/YY` with no leading zeros (e.g. `11/5/26`, `12/24/26`) — the Owner's spec format.
 * `startDate`/`endDate` are UTC-midnight calendar dates (never shift by a day regardless of
 * server timezone — see src/lib/dates.ts); `bookingDate` is a real instant (`Booking.createdAt`
 * or the Airbnb-side fallback), rendered as its Manila calendar date for the same reason a
 * guest-facing stay date always renders in Manila, not the server's local time.
 */
export function formatMDY(date: Date, timeZone: "UTC" | "Asia/Manila" = "UTC"): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "2-digit", month: "numeric", day: "numeric" }).formatToParts(date);
  const month = parts.find((p) => p.type === "month")?.value ?? "";
  const day = parts.find((p) => p.type === "day")?.value ?? "";
  const year = parts.find((p) => p.type === "year")?.value ?? "";
  return `${month}/${day}/${year}`;
}

/** Calendar-date columns (start/end) are UTC-midnight values — always render them in UTC. */
export function formatCalendarDate(date: Date): string {
  return formatMDY(toUtcMidnight(date), "UTC");
}

/** `bookingDate` is a real instant — render it as its Manila calendar date. */
export function formatBookingDate(date: Date): string {
  return formatMDY(date, "Asia/Manila");
}

/** Strips tabs/newlines from a cell value so it can never corrupt a TSV row's column count. */
function sanitizeCell(value: string): string {
  return value.replace(/[\t\r\n]+/g, " ").trim();
}

/** Tab-separated table with a header row, ready to paste into Excel/Zoho/Sheets. */
export function toPayrollTsv(rows: PayrollRowFields[]): string {
  const lines = [PAYROLL_COLUMNS.join("\t")];
  for (const row of rows) {
    lines.push(
      [
        sanitizeCell(row.confirmationCode),
        formatBookingDate(row.bookingDate),
        formatCalendarDate(row.startDate),
        formatCalendarDate(row.endDate),
        String(row.nights),
        sanitizeCell(row.guestName),
        sanitizeCell(row.listing),
      ].join("\t")
    );
  }
  return lines.join("\n");
}
