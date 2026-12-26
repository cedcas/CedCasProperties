/**
 * Unified Guest Stay Registry (UGSR) — Phase 1 (P02) pure derivation helpers.
 *
 * Everything here is a pure function over plain data: no Prisma, no clock drift, no I/O —
 * same testing posture as `planDerivedBlocks` in inventory-groups.ts (see
 * docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md §10.1). The DB-backed upsert lives in
 * guest-stay-sync.ts, which calls into this module for the actual decision logic.
 *
 * ONE-WAY INVARIANT: this module (and guest-stay-sync.ts) is written FROM Booking /
 * ExternalCalendarEvent. It must never be imported by availability.ts, booking-amendment.ts's
 * eligibility logic, or external-calendar-sync.ts — see
 * src/lib/__tests__/guest-stay-one-way-invariant.test.ts.
 */

import { toUtcMidnight, nightsBetween } from "@/lib/dates";
import { getHouseForSlug, checkInInstant, checkOutInstant, type HouseCode } from "@/lib/property-house-hours";

// ── Occupancy status (§4.1) ─────────────────────────────────────────────────

export type OccupancyStatus =
  | "vacant"
  | "upcoming"
  | "arriving_today"
  | "in_house"
  | "departing_today"
  | "completed";

export interface GuestStayOccupancyInput {
  reservationStatus: string;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  actualCheckInAt: Date | null;
  actualCheckOutAt: Date | null;
  mergedIntoStayId: number | null;
}

/**
 * Pure function over one GuestStay's own fields — §4.1's derivation table, extended with
 * the real-world overrides the spec text calls for: a merged-away row (mergedIntoStayId set)
 * or anything not `confirmed` (including `needs_review` and `cancelled`) is never reported
 * as occupied, and an actual recorded check-in/check-out beats the calendar-date guess.
 *
 * This does NOT decide `vacant` vs `maintenance` for a property with no active GuestStay at
 * all, or merge in `AvailabilityBlock` state — that's a property-level decision made by the
 * caller across multiple records (admin list / API route), not a single-stay concern.
 */
export function computeOccupancyStatus(stay: GuestStayOccupancyInput, todayManila: Date): OccupancyStatus {
  if (stay.mergedIntoStayId !== null) return "vacant";
  if (stay.reservationStatus !== "confirmed") return "vacant"; // cancelled | needs_review | anything else
  if (stay.actualCheckOutAt !== null) return "completed";
  if (stay.actualCheckInAt !== null) return "in_house";
  if (!stay.checkInDate || !stay.checkOutDate) return "vacant";

  const checkIn = toUtcMidnight(stay.checkInDate).getTime();
  const checkOut = toUtcMidnight(stay.checkOutDate).getTime();
  const today = toUtcMidnight(todayManila).getTime();

  if (today < checkIn) return "upcoming";
  if (today === checkIn) return "arriving_today";
  if (today < checkOut) return "in_house";
  if (today === checkOut) return "departing_today";
  return "completed";
}

// ── Stay duration ────────────────────────────────────────────────────────────

/** Nights between checkInDate/checkOutDate, or `null` when either date is missing. */
export function stayNights(stay: { checkInDate: Date | null; checkOutDate: Date | null }): number | null {
  if (!stay.checkInDate || !stay.checkOutDate) return null;
  return nightsBetween(stay.checkInDate, stay.checkOutDate);
}

// ── Check-in / checkout timestamps (derived, never stored — §4) ────────────

/** Exact check-in instant for the stay's listing, or `null` if either input is missing. */
export function stayCheckInInstant(stay: { checkInDate: Date | null }, propertySlug: string): Date | null {
  if (!stay.checkInDate) return null;
  const house: HouseCode | null = getHouseForSlug(propertySlug);
  if (!house) return null;
  return checkInInstant(stay.checkInDate, house);
}

/** Exact checkout instant (same clock for both houses), or `null` if the date is missing. */
export function stayCheckOutInstant(stay: { checkOutDate: Date | null }): Date | null {
  if (!stay.checkOutDate) return null;
  return checkOutInstant(stay.checkOutDate);
}

// ── Data completeness ────────────────────────────────────────────────────────

export type DataCompleteness = "complete" | "partial" | "minimal";

export interface GuestStayContactFields {
  guestFirstName: string | null;
  guestLastName: string | null;
  guestPhone: string | null;
  guestEmail: string | null;
  guestCount: number | null;
}

/** complete = every contact field present; minimal = none; partial = some. */
export function computeDataCompleteness(stay: GuestStayContactFields): DataCompleteness {
  const present = [stay.guestFirstName, stay.guestLastName, stay.guestPhone, stay.guestEmail].filter(
    (v) => v !== null && v !== ""
  ).length + (stay.guestCount !== null ? 1 : 0);
  if (present === 5) return "complete";
  if (present === 0) return "minimal";
  return "partial";
}

// ── Field provenance (§4, DEC-015 precedent) ────────────────────────────────

export type ProvenanceSource = "hil_booking" | "airbnb_ical" | "airbnb_email" | "manual";

export interface FieldProvenanceEntry {
  source: ProvenanceSource;
  verified: boolean;
  verifiedAt?: string;
  verifiedBy?: number;
}

export type ProvenanceField =
  | "guestFirstName"
  | "guestLastName"
  | "guestPhone"
  | "guestEmail"
  | "guestCount"
  | "checkInDate"
  | "checkOutDate";

export type FieldProvenanceMap = Partial<Record<ProvenanceField, FieldProvenanceEntry>>;

/** Never throws on malformed/missing JSON — an unreadable record is treated as "no provenance yet". */
export function parseFieldProvenance(raw: string | null | undefined): FieldProvenanceMap {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as FieldProvenanceMap) : {};
  } catch {
    return {};
  }
}

export function serializeFieldProvenance(map: FieldProvenanceMap): string {
  return JSON.stringify(map);
}

// ── Booking status → reservationStatus mapping ──────────────────────────────

/**
 * Maps a Booking.status (src/lib/booking-status.ts) to a GuestStay.reservationStatus.
 * `requested`/`approved` hold no dates yet (BLOCKING_BOOKING_STATUSES excludes them), so
 * they are never reported as an authorized occupancy — `needs_review` keeps them out of
 * `computeOccupancyStatus`'s "confirmed" branch until the guest actually pays.
 */
export function reservationStatusFromBookingStatus(bookingStatus: string): string {
  switch (bookingStatus) {
    case "pending":
    case "confirmed":
      return "confirmed";
    case "cancelled":
    case "declined":
    case "expired":
      return "cancelled";
    case "requested":
    case "approved":
    default:
      return "needs_review";
  }
}

// ── Plan a GuestStay write payload from a Booking (pure) ────────────────────

export interface BookingForGuestStay {
  id: number;
  propertyId: number;
  guestName: string;
  guestEmail: string;
  guestPhone: string;
  guests: number;
  checkIn: Date;
  checkOut: Date;
  status: string;
}

export interface ExistingGuestStayContactFields extends GuestStayContactFields {
  fieldProvenance: string | null;
}

export interface GuestStayWritePayload {
  sourceChannel: "hil";
  bookingId: number;
  propertyId: number;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestPhone: string | null;
  guestEmail: string | null;
  guestCount: number | null;
  checkInDate: Date;
  checkOutDate: Date;
  reservationStatus: string;
  dataCompletenessStatus: DataCompleteness;
  fieldProvenance: string;
  lastSyncedFromSourceAt: Date;
}

/** Splits "Jane Doe" into { first: "Jane", last: "Doe" }; a single word has no last name. */
function splitGuestName(guestName: string): { first: string | null; last: string | null } {
  const trimmed = guestName.trim().replace(/\s+/g, " ");
  if (!trimmed) return { first: null, last: null };
  const parts = trimmed.split(" ");
  if (parts.length === 1) return { first: parts[0], last: null };
  return { first: parts.slice(0, -1).join(" "), last: parts[parts.length - 1] };
}

const CONTACT_FIELDS: readonly ProvenanceField[] = [
  "guestFirstName",
  "guestLastName",
  "guestPhone",
  "guestEmail",
  "guestCount",
];

/**
 * Builds the GuestStay upsert payload for a HIL direct Booking — pure, no DB, takes a
 * Booking-shaped input and an existing GuestStay-shaped input (or `null` for a first sync)
 * and returns the fields to write. A field whose existing provenance entry has
 * `verified: true` is preserved exactly as it is on the existing row rather than overwritten
 * by the fresh Booking value — the Owner-approved precedence rule (§4/§12 item 14): a
 * manually-verified field is never silently downgraded by an automated sync.
 */
export function planGuestStayFromBooking(
  booking: BookingForGuestStay,
  existing: ExistingGuestStayContactFields | null,
  now: Date = new Date()
): GuestStayWritePayload {
  const { first, last } = splitGuestName(booking.guestName);
  const existingProvenance = parseFieldProvenance(existing?.fieldProvenance);
  const isVerified = (field: ProvenanceField) => existingProvenance[field]?.verified === true;

  const guestFirstName = isVerified("guestFirstName") ? existing!.guestFirstName : first;
  const guestLastName = isVerified("guestLastName") ? existing!.guestLastName : last;
  const guestPhone = isVerified("guestPhone") ? existing!.guestPhone : booking.guestPhone;
  const guestEmail = isVerified("guestEmail") ? existing!.guestEmail : booking.guestEmail;
  const guestCount = isVerified("guestCount") ? existing!.guestCount : booking.guests;

  const nextProvenance: FieldProvenanceMap = { ...existingProvenance };
  for (const field of CONTACT_FIELDS) {
    if (!isVerified(field)) nextProvenance[field] = { source: "hil_booking", verified: false };
  }

  return {
    sourceChannel: "hil",
    bookingId: booking.id,
    propertyId: booking.propertyId,
    guestFirstName,
    guestLastName,
    guestPhone,
    guestEmail,
    guestCount,
    checkInDate: toUtcMidnight(booking.checkIn),
    checkOutDate: toUtcMidnight(booking.checkOut),
    reservationStatus: reservationStatusFromBookingStatus(booking.status),
    dataCompletenessStatus: computeDataCompleteness({ guestFirstName, guestLastName, guestPhone, guestEmail, guestCount }),
    fieldProvenance: serializeFieldProvenance(nextProvenance),
    lastSyncedFromSourceAt: now,
  };
}
