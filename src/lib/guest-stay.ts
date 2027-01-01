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
import { normalizeGuestName, splitGuestName } from "@/lib/guest-name";

// Re-exported for backward compatibility — every existing import of `splitGuestName` from
// this module (payroll/backfill.ts, etc.) keeps working. The canonical definition moved to
// guest-name.ts (DEC-052) so it can be shared with normalizeGuestNamePair without a circular
// import back into this file.
export { splitGuestName };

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

/**
 * Extends the contact-field set with "is an external reservation code on file" — additive,
 * optional, and ignored by every pre-Phase-2 caller. An Airbnb-sourced stay with no guest
 * identity at all but a captured reservation code is "partial", not "minimal" — some
 * verifiable information is known about it, even though iCal never carries guest contact data.
 */
export interface GuestStayCompletenessFields extends GuestStayContactFields {
  hasReservationCode?: boolean;
}

/** complete = every contact field present; minimal = none (and no reservation code); partial = some. */
export function computeDataCompleteness(stay: GuestStayCompletenessFields): DataCompleteness {
  const present = [stay.guestFirstName, stay.guestLastName, stay.guestPhone, stay.guestEmail].filter(
    (v) => v !== null && v !== ""
  ).length + (stay.guestCount !== null ? 1 : 0);
  if (present === 5) return "complete";
  if (present === 0) return stay.hasReservationCode ? "partial" : "minimal";
  return "partial";
}

// ── Field provenance (§4, DEC-015 precedent) ────────────────────────────────

export type ProvenanceSource = "hil_booking" | "airbnb_ical" | "airbnb_email" | "manual" | "payroll_backfill";

export interface FieldProvenanceEntry {
  source: ProvenanceSource;
  verified: boolean;
  verifiedAt?: string;
  verifiedBy?: number;
  /**
   * Phase 3 review fix: only on the `reservationStatus` entry — the status the admin
   * explicitly resolved/merged the stay to ("confirmed" | "cancelled"). Lets the iCal sync
   * tell an admin cancellation (stays cancelled on revival) apart from a system
   * cancellation caused by the calendar event being removed (restored on revival).
   */
  resolvedStatus?: string;
}

export type ProvenanceField =
  | "guestFirstName"
  | "guestLastName"
  | "guestPhone"
  | "guestEmail"
  | "guestCount"
  | "checkInDate"
  | "checkOutDate"
  | "externalReservationCode"
  // Phase 3 (P04): an admin's explicit resolve/merge action locks reservationStatus the
  // same way a verified contact field is locked — see the `statusLocked` check in
  // planGuestStayFromExternalEvent below.
  | "reservationStatus";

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

// ── Admin Reports — Payroll sidecar (DEC-050 follow-up, Jan 2027) ───────────
//
// `fieldProvenance` is stored as freeform JSON text; the typed `FieldProvenanceMap` round
// trip never strips a key it doesn't declare, so a sidecar living alongside the typed
// per-field entries survives intact — same convention as airbnb-email-match.ts's
// `__airbnbEmail` sidecar. Payroll uses this to carry two facts GuestStay has no column for:
// the real Airbnb "booked on" date (captured from a `new_reservation` confirmation email, or
// entered by the payroll backfill route) and the Airbnb listing title (Owner's sheet / the
// backfill route) — see src/lib/payroll/row-builder.ts and src/lib/payroll/backfill.ts.

export interface PayrollProvenanceMeta {
  /** `YYYY-MM-DD`, the Manila calendar date of the Airbnb "booked on" fact. */
  bookedOn?: string;
  /** The Airbnb listing title as captured by email sync or the payroll backfill route. */
  listingTitle?: string;
}

/** Reads the `__payroll` sidecar out of a parsed provenance object — `raw` should be the
 *  full parsed JSON (e.g. `parseFieldProvenance(...)`, which does not strip unknown keys at
 *  runtime even though its declared return type doesn't name this one). Never throws. */
export function readPayrollProvenanceMeta(raw: Record<string, unknown>): PayrollProvenanceMeta {
  const meta = raw.__payroll;
  return meta && typeof meta === "object" ? (meta as PayrollProvenanceMeta) : {};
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
  // DEC-052: normalize the raw Booking.guestName string before splitting, so the GuestStay
  // projection's first/last name is always proper-cased — Booking.guestName itself is left
  // untouched (it is not this registry's to rewrite).
  const { first, last } = splitGuestName(normalizeGuestName(booking.guestName) ?? "");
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

// ── Airbnb iCal classification (Phase 2/P03, spec §5.1/§5.3) ────────────────
//
// Verified against sanitized real HIL Airbnb export feeds (not just the one synthetic
// "Reserved - Juan" fixture): real guest reservations carry SUMMARY exactly "Reserved" (no
// name suffix). The "Reserved - <name>" shape is kept as a second accepted form since it's a
// documented Airbnb convention and the repo's pre-existing synthetic fixture uses it — but
// the name fragment, if present, is never extracted, stored, or treated as structured guest
// identity (spec §4).

export type ExternalEventClassification =
  | { kind: "guest_reservation" }
  | { kind: "owner_block" }
  | { kind: "unclassified"; reason: string };

const OWNER_BLOCK_SUMMARIES = new Set(["airbnb (not available)", "not available", "blocked"]);
const RESERVED_SUMMARY_RE = /^reserved(\s*-\s*.+)?$/i;

/**
 * Classifies an active ExternalCalendarEvent's SUMMARY per §5.3. Pure string matching, no
 * DB. The caller (guest-stay-sync.ts) decides what to do with the result; this function only
 * ever reports what KIND of event it is, never a guest's name.
 */
export function classifyExternalCalendarSummary(summary: string | null | undefined): ExternalEventClassification {
  const trimmed = (summary ?? "").trim();
  if (RESERVED_SUMMARY_RE.test(trimmed)) return { kind: "guest_reservation" };
  if (OWNER_BLOCK_SUMMARIES.has(trimmed.toLowerCase())) return { kind: "owner_block" };
  return {
    kind: "unclassified",
    reason: trimmed
      ? "Unrecognized calendar event summary — needs manual classification"
      : "Missing calendar event summary — needs manual classification",
  };
}

// ── Airbnb reservation code extraction (Phase 2/P03, spec §4) ───────────────
//
// §4 originally assumed iCal never carries a reservation code; the real captured samples
// show it does, inside DESCRIPTION's "Reservation URL" line. This function extracts ONLY
// that code. It deliberately does not look at the "Phone Number (Last 4 Digits)" line on the
// same DESCRIPTION at all — that's guest PII (often the SmartLock code, §9.2) and must never
// be captured anywhere in this registry.

/**
 * Extracts the Airbnb confirmation code (e.g. "HMXXXXXXXXXX") from a VEVENT DESCRIPTION's
 * reservation URL, if present. Returns null for a missing/absent DESCRIPTION or one with no
 * matching URL shape — never throws.
 */
export function extractAirbnbReservationCode(description: string | null | undefined): string | null {
  if (!description) return null;
  const match = /reservations\/details\/([A-Za-z0-9]+)/i.exec(description);
  return match ? match[1] : null;
}

// ── Plan a GuestStay write payload from an ExternalCalendarEvent (pure) ─────

export interface ExternalEventForGuestStay {
  id: number; // ExternalCalendarEvent.id
  propertyId: number;
  summary: string | null;
  /** In-memory only — never persisted on ExternalCalendarEvent. May contain guest PII. */
  description?: string | null;
  startDate: Date;
  endDate: Date;
}

export interface ExistingGuestStayForExternalEvent {
  reservationStatus: string;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  externalReservationCode: string | null;
  needsReviewReason: string | null;
  fieldProvenance: string | null;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestPhone: string | null;
  guestEmail: string | null;
  guestCount: number | null;
}

/** Secondary duplicate-prevention signals (§5.3, §12 item 12) — looked up by the DB layer. */
export interface ExternalEventAmbiguityContext {
  /** Another non-cancelled, unlinked (`externalCalendarEventId: null`) Airbnb GuestStay on
   *  the same property overlaps this event's dates. */
  hasOverlappingUnlinkedCandidate: boolean;
  /** Another Airbnb GuestStay on the same property, whose own event was removed/cancelled,
   *  shares this event's reservation code (UID changed on modification → cancel + recreate). */
  hasRemovedCandidateWithSameCode: boolean;
}

export interface GuestStayExternalEventWritePayload {
  checkInDate: Date;
  checkOutDate: Date;
  reservationStatus: string;
  needsReviewReason: string | null;
  externalReservationCode: string | null;
  dataCompletenessStatus: DataCompleteness;
  fieldProvenance: string;
  lastSyncedFromSourceAt: Date;
}

export type GuestStayExternalEventPlan =
  | { action: "none" }
  | {
      action: "create";
      payload: GuestStayExternalEventWritePayload & {
        sourceChannel: "airbnb";
        externalCalendarEventId: number;
        propertyId: number;
      };
    }
  | { action: "update"; payload: GuestStayExternalEventWritePayload };

const NO_AMBIGUITY: ExternalEventAmbiguityContext = {
  hasOverlappingUnlinkedCandidate: false,
  hasRemovedCandidateWithSameCode: false,
};

const OVERLAPPING_UNLINKED_REASON =
  "Possible duplicate: an existing unlinked Airbnb stay on this property overlaps these dates";
const REMOVED_SAME_CODE_REASON =
  "Possible duplicate: another Airbnb stay with the same reservation code was previously cancelled on this property";

/**
 * True when a GuestStay's `needsReviewReason` records a duplicate/ambiguity finding (§5.3,
 * §12 item 12) rather than some other `needs_review` cause (e.g. an unclassified SUMMARY or
 * a changed-to-owner-block event). An ambiguity flag is a one-way door — only an admin
 * action (Phase 3) may clear it — so callers use this to recognize and preserve it across
 * sync runs instead of letting a fresh classification silently paper over it.
 */
export function isAmbiguityNeedsReviewReason(reason: string | null | undefined): boolean {
  return reason === OVERLAPPING_UNLINKED_REASON || reason === REMOVED_SAME_CODE_REASON;
}

/**
 * Builds the GuestStay write plan for one active ExternalCalendarEvent — pure, no DB. Mirrors
 * `planGuestStayFromBooking`'s shape, but an Airbnb iCal event never carries guest identity
 * (no name/phone/email/guest-count fields are ever set here), and classification (§5.3)
 * decides whether a row should exist at all:
 *
 * - `owner_block`: no GuestStay if none exists yet. If one already exists (its SUMMARY
 *   previously read as a reservation and has since changed), it is flagged `needs_review`
 *   rather than deleted — unless already `cancelled`, which is left alone.
 * - `unclassified` (including empty/missing SUMMARY): always creates or keeps a row,
 *   `needs_review` with a reason — never silently dropped, never silently treated as a guest.
 * - `guest_reservation`: `confirmed`, unless the ambiguity context flags a possible duplicate,
 *   in which case it's `needs_review` instead (never auto-merged, §12 item 12). Once a row
 *   carries an ambiguity `needs_review` reason — on creation, on a later sync that newly
 *   detects the ambiguity, or carried through a cancel-then-revive cycle — every subsequent
 *   sync preserves it verbatim regardless of what the ambiguity context says this run; only
 *   an admin action (Phase 3) clears it.
 *
 * Returns `{ action: "none" }` when nothing needs to change, so the caller can skip the write
 * entirely — idempotent re-runs do not churn `updatedAt`.
 */
export function planGuestStayFromExternalEvent(
  event: ExternalEventForGuestStay,
  existing: ExistingGuestStayForExternalEvent | null,
  ambiguity: ExternalEventAmbiguityContext = NO_AMBIGUITY,
  now: Date = new Date()
): GuestStayExternalEventPlan {
  const classification = classifyExternalCalendarSummary(event.summary);
  const checkInDate = toUtcMidnight(event.startDate);
  const checkOutDate = toUtcMidnight(event.endDate);

  const contactFieldsOf = (row: ExistingGuestStayForExternalEvent | null): GuestStayContactFields => ({
    guestFirstName: row?.guestFirstName ?? null,
    guestLastName: row?.guestLastName ?? null,
    guestPhone: row?.guestPhone ?? null,
    guestEmail: row?.guestEmail ?? null,
    guestCount: row?.guestCount ?? null,
  });

  const existingProvenance = parseFieldProvenance(existing?.fieldProvenance);
  // Phase 3 (P04): an admin's explicit resolve/merge action (src/lib/guest-stay-admin.ts)
  // writes a `reservationStatus` provenance entry with `verified: true` — a one-way lock,
  // same mechanism as the pre-existing ambiguity one-way door below. An automated sync must
  // never silently flip a resolved stay's status back just because its classification
  // recomputes differently this run. A genuinely new source fact (the event being removed)
  // still wins — that path is `planGuestStayCancellationFromRemovedExternalEvent`, a
  // separate function this lock does not touch.
  const statusLocked = existing !== null && existingProvenance.reservationStatus?.verified === true;
  // Review fix: a lock only pins a CANCELLED row when an admin explicitly cancelled it
  // (resolve → cancelled, or a merge). A row cancelled by the system because its calendar
  // event was removed — even if an admin had earlier resolved it to confirmed — is restored
  // on revival exactly as Phase 2 does. A legacy lock without `resolvedStatus` on a
  // cancelled row is treated as a system cancellation (Phase 3 is not deployed anywhere,
  // so no such rows exist).
  const adminCancelledWhileLocked =
    statusLocked &&
    existing !== null &&
    existing.reservationStatus === "cancelled" &&
    existingProvenance.reservationStatus?.resolvedStatus === "cancelled";
  const statusPinned = statusLocked && (existing?.reservationStatus !== "cancelled" || adminCancelledWhileLocked);

  if (classification.kind === "owner_block") {
    if (!existing || existing.reservationStatus === "cancelled") return { action: "none" };
    const reservationStatus = statusPinned ? existing.reservationStatus : "needs_review";
    const needsReviewReason = statusPinned
      ? existing.needsReviewReason
      : "Calendar event changed to a recognized owner/maintenance block";
    const datesChanged =
      checkInDate.getTime() !== (existing.checkInDate ? toUtcMidnight(existing.checkInDate).getTime() : NaN) ||
      checkOutDate.getTime() !== (existing.checkOutDate ? toUtcMidnight(existing.checkOutDate).getTime() : NaN);
    if (!datesChanged && existing.reservationStatus === reservationStatus && (existing.needsReviewReason ?? null) === (needsReviewReason ?? null)) {
      return { action: "none" };
    }
    return {
      action: "update",
      payload: {
        checkInDate,
        checkOutDate,
        reservationStatus,
        needsReviewReason,
        externalReservationCode: existing.externalReservationCode,
        dataCompletenessStatus: computeDataCompleteness({
          ...contactFieldsOf(existing),
          hasReservationCode: existing.externalReservationCode !== null,
        }),
        fieldProvenance: existing.fieldProvenance ?? serializeFieldProvenance({}),
        lastSyncedFromSourceAt: now,
      },
    };
  }

  const codeVerified = existingProvenance.externalReservationCode?.verified === true;
  const parsedCode = extractAirbnbReservationCode(event.description);
  // Never overwrite a manually-verified code, and never overwrite a stored code with null
  // when a later payload lacks one (spec §4's explicit requirement).
  const nextCode = codeVerified ? (existing?.externalReservationCode ?? null) : (parsedCode ?? existing?.externalReservationCode ?? null);

  const nextProvenance: FieldProvenanceMap = { ...existingProvenance };
  if (!codeVerified && parsedCode) {
    nextProvenance.externalReservationCode = { source: "airbnb_ical", verified: false };
  }

  let reservationStatus = classification.kind === "guest_reservation" ? "confirmed" : "needs_review";
  let needsReviewReason = classification.kind === "unclassified" ? classification.reason : null;

  if (classification.kind === "guest_reservation") {
    const priorAmbiguityReason =
      existing && isAmbiguityNeedsReviewReason(existing.needsReviewReason) ? existing.needsReviewReason : null;

    if (priorAmbiguityReason) {
      // One-way door: a prior ambiguity flag is never silently recomputed away — only an
      // admin action (Phase 3) clears it, even if this run's ambiguity context no longer
      // detects a conflict (e.g. the other candidate was itself just cancelled/merged).
      reservationStatus = "needs_review";
      needsReviewReason = priorAmbiguityReason;
    } else if (ambiguity.hasOverlappingUnlinkedCandidate) {
      reservationStatus = "needs_review";
      needsReviewReason = OVERLAPPING_UNLINKED_REASON;
    } else if (parsedCode && ambiguity.hasRemovedCandidateWithSameCode) {
      reservationStatus = "needs_review";
      needsReviewReason = REMOVED_SAME_CODE_REASON;
    }
  }

  // Phase 3 (P04): an admin's resolved status (see `statusLocked` above) overrides
  // whatever this run's classification/ambiguity context would otherwise compute, for an
  // EXISTING row only — there is nothing to lock on first creation.
  if (statusPinned && existing) {
    reservationStatus = existing.reservationStatus;
    needsReviewReason = existing.needsReviewReason;
  }

  if (!existing) {
    return {
      action: "create",
      payload: {
        sourceChannel: "airbnb",
        externalCalendarEventId: event.id,
        propertyId: event.propertyId,
        checkInDate,
        checkOutDate,
        reservationStatus,
        needsReviewReason,
        externalReservationCode: parsedCode,
        dataCompletenessStatus: computeDataCompleteness({
          guestFirstName: null,
          guestLastName: null,
          guestPhone: null,
          guestEmail: null,
          guestCount: null,
          hasReservationCode: parsedCode !== null,
        }),
        fieldProvenance: serializeFieldProvenance(nextProvenance),
        lastSyncedFromSourceAt: now,
      },
    };
  }

  const datesChanged =
    checkInDate.getTime() !== (existing.checkInDate ? toUtcMidnight(existing.checkInDate).getTime() : NaN) ||
    checkOutDate.getTime() !== (existing.checkOutDate ? toUtcMidnight(existing.checkOutDate).getTime() : NaN);
  const statusChanged = existing.reservationStatus !== reservationStatus;
  const reasonChanged = (existing.needsReviewReason ?? null) !== needsReviewReason;
  const codeChanged = (existing.externalReservationCode ?? null) !== nextCode;

  if (!datesChanged && !statusChanged && !reasonChanged && !codeChanged) {
    return { action: "none" };
  }

  return {
    action: "update",
    payload: {
      checkInDate,
      checkOutDate,
      reservationStatus,
      needsReviewReason,
      externalReservationCode: nextCode,
      dataCompletenessStatus: computeDataCompleteness({
        ...contactFieldsOf(existing),
        hasReservationCode: nextCode !== null,
      }),
      fieldProvenance: serializeFieldProvenance(nextProvenance),
      lastSyncedFromSourceAt: now,
    },
  };
}

// ── Plan a GuestStay cancellation from a removed ExternalCalendarEvent (pure) ───

export type GuestStayRemovalPlan =
  | { action: "none" }
  | { action: "cancel"; payload: { reservationStatus: "cancelled"; lastSyncedFromSourceAt: Date } };

/**
 * When an ExternalCalendarEvent is marked `removed`, its GuestStay (if any) is cancelled —
 * never deleted (spec §5.3). Returns `{ action: "none" }` when there's no matching GuestStay,
 * or it's already `cancelled`, so a repeated sync doesn't churn `updatedAt`.
 */
export function planGuestStayCancellationFromRemovedExternalEvent(
  existing: { reservationStatus: string } | null,
  now: Date = new Date()
): GuestStayRemovalPlan {
  if (!existing || existing.reservationStatus === "cancelled") return { action: "none" };
  return { action: "cancel", payload: { reservationStatus: "cancelled", lastSyncedFromSourceAt: now } };
}
