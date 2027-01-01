/**
 * Admin Reports — Payroll (Phase 1), Jan 2027. Pure column-sourcing + run-grouping logic —
 * no Prisma, no I/O. The DB-backed read/write lives in src/lib/payroll-admin.ts, which calls
 * into this module for the actual decisions, mirroring guest-stay.ts / guest-stay-sync.ts.
 * See docs/claude/HIL_FEAT_Admin_Payroll_Report.md and DEC-050.
 */

import { toUtcMidnight } from "@/lib/dates";
import { parseFieldProvenance, readPayrollProvenanceMeta } from "@/lib/guest-stay";
import { allocateNights, type AllocatableStay } from "@/lib/payroll/allocate-nights";
import { getHouseForSlug } from "@/lib/property-house-hours";

/**
 * Which GuestStay rows count toward payroll (DEC-050):
 *
 * - `reservationStatus`: `confirmed` always counts. `completed` also counts — the Owner's
 *   instruction is that a finished confirmed stay is still a stay that happened — even
 *   though no code path in this repo currently writes that literal value into
 *   `GuestStay.reservationStatus` today (the model comment lists it as a valid value; the
 *   derived `OccupancyStatus` of the same name is a different, computed concept — see
 *   guest-stay.ts's `computeOccupancyStatus`). Included defensively so a future write path
 *   is covered with no payroll code change.
 * - `cancelled` is always excluded.
 * - `needs_review` is always excluded — an unresolved duplicate/ambiguity/owner-block flag
 *   is not yet a confirmed fact the Owner should pay a caretaker against; resolve it from
 *   Guest Stays first (DEC-045 Phase 3), then it becomes `confirmed`/`cancelled` and flows
 *   into payroll normally.
 * - A merged-away stay (`mergedIntoStayId` set) is always excluded regardless of its own
 *   `reservationStatus` — the surviving stay it was merged into is the one counted.
 * - `manual` stays (sourceChannel) get no special-casing beyond the rule above: an admin
 *   manually-entered walk-in/phone/Airbnb-backfill stay defaults to `confirmed` (DEC-045
 *   Phase 3) and is included exactly like any other confirmed stay; one left `needs_review`
 *   (e.g. because it overlapped another stay) is excluded like any other.
 * - Scoped to Original Haven (B34) and Mickey (B38) listings only, via the existing
 *   house-slug mapping — every listing in the registry today, but explicit so a future
 *   third house is never silently swept into payroll before the Owner decides it should be.
 */
export interface PayrollEligibilityInput {
  reservationStatus: string;
  mergedIntoStayId: number | null;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  propertySlug: string;
}

const PAYROLL_STATUSES = new Set(["confirmed", "completed"]);

export function isEligibleForPayroll(stay: PayrollEligibilityInput): boolean {
  if (stay.mergedIntoStayId !== null) return false;
  if (!PAYROLL_STATUSES.has(stay.reservationStatus)) return false;
  if (!stay.checkInDate || !stay.checkOutDate) return false;
  if (getHouseForSlug(stay.propertySlug) === null) return false;
  return true;
}

/**
 * One GuestStay plus exactly the related fields payroll needs — see DEC-050 for why each
 * field was picked:
 *
 * - `booking` (HIL direct stays only): `Booking.id` formats the confirmation code
 *   (`Booking #<n>`) and `Booking.createdAt` is the booking date. `Booking.guestName` is
 *   used as-is (never re-derived from GuestStay's split first/last name) since it is the
 *   original, unsplit string.
 * - `externalCalendarEvent` (Airbnb stays synced from iCal, no captured booked-on fact):
 *   `firstSeenAt` is the booking date — the date HIL's own sync first saw this reservation,
 *   NOT the date the guest booked on Airbnb. Superseded by the `__payroll.bookedOn`
 *   provenance sidecar (see {@link buildBookingDate}) whenever one is on file.
 * - Neither relation set and no sidecar (a `manual` stay with no underlying Booking/iCal
 *   event): `GuestStay.createdAt` (when the admin entered it) is the only fact available.
 * - `listing`: see {@link buildListing} — the `__payroll.listingTitle` sidecar, else a static
 *   per-slug Airbnb title map, else `Property.name` (the original DEC-050 behavior, since
 *   `Property.name` in production no longer reliably carries an Airbnb-style title for every
 *   unit — see DEC-050 follow-up, Jan 2027).
 */
export interface PayrollSourceStay extends AllocatableStay {
  id: number; // GuestStay.id
  createdAt: Date; // GuestStay.createdAt — manual-stay fallback for bookingDate
  sourceChannel: string; // "hil" | "airbnb" | "manual"
  guestFirstName: string | null;
  guestLastName: string | null;
  externalReservationCode: string | null;
  fieldProvenance: string | null; // may carry the `__payroll` sidecar (booked-on date, listing title)
  property: { name: string; slug: string };
  booking: { id: number; guestName: string; createdAt: Date } | null;
  externalCalendarEvent: { firstSeenAt: Date } | null;
}

/** `Booking #<n>` for a HIL direct stay; the stored Airbnb code otherwise; `""` if neither is known. */
export function buildConfirmationCode(stay: PayrollSourceStay): string {
  if (stay.booking) return `Booking #${stay.booking.id}`;
  return stay.externalReservationCode ?? "";
}

/**
 * See {@link PayrollSourceStay}'s doc comment for why each branch is the chosen source.
 *
 * DEC-050 follow-up (Jan 2027): a non-HIL stay's `__payroll.bookedOn` sidecar — the real
 * Airbnb "booked on" date, captured from a `new_reservation` confirmation email
 * (src/lib/airbnb-email-match.ts) or entered via the payroll backfill route
 * (src/lib/payroll/backfill.ts) — takes priority over the original `firstSeenAt`/`createdAt`
 * approximation whenever it's on file.
 */
export function buildBookingDate(stay: PayrollSourceStay): Date {
  if (stay.booking) return stay.booking.createdAt;
  const bookedOn = readPayrollProvenanceMeta(parseFieldProvenance(stay.fieldProvenance)).bookedOn;
  if (bookedOn) return toUtcMidnight(bookedOn);
  if (stay.externalCalendarEvent) return stay.externalCalendarEvent.firstSeenAt;
  return stay.createdAt;
}

/** The booking's own guest-name string for a HIL stay; the split first/last name otherwise. */
export function buildGuestName(stay: PayrollSourceStay): string {
  if (stay.booking) return stay.booking.guestName;
  return [stay.guestFirstName, stay.guestLastName].filter(Boolean).join(" ");
}

/**
 * Per-unit Airbnb listing title, keyed by `Property.slug` — the closest fact on file to the
 * Owner's caretaker-sheet "Listing" column for a unit whose `Property.name` is a short
 * internal label rather than the Airbnb-style title (DEC-050 follow-up, Jan 2027). An unknown
 * slug falls back to `Property.name`, same as before this fix.
 */
const AIRBNB_LISTING_TITLE_BY_SLUG: Record<string, string> = {
  "mickey-in-lipa--family-staycation--sleeps-7": "Mickey in Lipa | Family Staycation | Sleeps 7",
  "mickey-in-lipa--family-house--sleeps-11": "Mickey in Lipa | Family House | Sleeps 11",
  "mickey-in-lipa--full-family-house--sleeps-15": "Mickey in Lipa | Full Family House | Sleeps 15",
  "spacious-2-bedroom": "Spacious 2BR Getaway | Netflix•Wi-Fi•9Pax•Parking",
  "cozy-1-bedroom": "Cozy 1BR Haven | Solar Power•Netflix•Wi-Fi•5 Pax",
};

/**
 * "Listing" column (DEC-050 follow-up, Jan 2027). A HIL direct stay always keeps
 * `Property.name`, unchanged. An Airbnb-channel stay (iCal/email-synced, or a manual row with
 * an `externalReservationCode` and no `Booking`) prefers the `__payroll.listingTitle` sidecar
 * (set by email sync or the payroll backfill route) over the static per-slug title map, which
 * in turn beats the raw `Property.name` for a unit whose stored name is no longer an
 * Airbnb-style title.
 */
export function buildListing(stay: PayrollSourceStay): string {
  const isAirbnbChannel =
    stay.sourceChannel === "airbnb" || (stay.sourceChannel === "manual" && !!stay.externalReservationCode);
  if (!isAirbnbChannel) return stay.property.name;

  const listingTitle = readPayrollProvenanceMeta(parseFieldProvenance(stay.fieldProvenance)).listingTitle;
  if (listingTitle) return listingTitle;
  return AIRBNB_LISTING_TITLE_BY_SLUG[stay.property.slug] ?? stay.property.name;
}

export interface PayrollRow {
  guestStayId: number;
  confirmationCode: string;
  bookingDate: Date;
  startDate: Date; // full stay, UTC midnight — never clipped by the run window
  endDate: Date; // full stay, UTC midnight, exclusive — never clipped by the run window
  nights: number; // nights allocated to the run this row belongs to
  guestName: string;
  listing: string;
}

function compareRows(a: PayrollRow, b: PayrollRow): number {
  return (
    a.startDate.getTime() - b.startDate.getTime() ||
    a.listing.localeCompare(b.listing) ||
    a.guestName.localeCompare(b.guestName) ||
    a.guestStayId - b.guestStayId // final deterministic tiebreak
  );
}

/**
 * Builds every payroll row for every run touched by `stays`, grouped by run key. A stay
 * under 15 nights contributes exactly one row (to its start run); a stay of 15+ nights
 * contributes one row per run its nights touch (see allocateNights) — never more than one
 * row per stay per run. Each run's rows are sorted by start date, then listing, then guest,
 * deterministically.
 */
export function buildPayrollRowsByRun(stays: PayrollSourceStay[]): Map<string, PayrollRow[]> {
  const byRun = new Map<string, PayrollRow[]>();

  for (const stay of stays) {
    const allocations = allocateNights(stay);
    if (allocations.length === 0) continue;

    const shared = {
      guestStayId: stay.id,
      confirmationCode: buildConfirmationCode(stay),
      bookingDate: buildBookingDate(stay),
      startDate: toUtcMidnight(stay.checkInDate),
      endDate: toUtcMidnight(stay.checkOutDate),
      guestName: buildGuestName(stay),
      listing: buildListing(stay),
    };

    for (const { runKey, nights } of allocations) {
      const rows = byRun.get(runKey) ?? [];
      rows.push({ ...shared, nights });
      byRun.set(runKey, rows);
    }
  }

  for (const rows of byRun.values()) rows.sort(compareRows);
  return byRun;
}

/** Rows for exactly one run (possibly empty) — convenience wrapper over {@link buildPayrollRowsByRun}. */
export function buildPayrollRowsForRun(stays: PayrollSourceStay[], runKey: string): PayrollRow[] {
  return buildPayrollRowsByRun(stays).get(runKey) ?? [];
}

/** Every run key touched by at least one of `stays` — used to populate the runs list. */
export function runKeysTouchedByStays(stays: PayrollSourceStay[]): string[] {
  return [...buildPayrollRowsByRun(stays).keys()];
}
