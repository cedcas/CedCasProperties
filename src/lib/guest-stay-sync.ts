/**
 * Unified Guest Stay Registry (UGSR) — Phase 1 (P02) DB-backed sync.
 *
 * `syncGuestStayFromBooking` is the single write path from a HIL direct Booking into its
 * GuestStay projection — called from every place a Booking is created or has its
 * status/dates/guests/contact changed (booking creation, approval/decline/expiry, GCash/BPI
 * "I Paid"/Stripe confirmation, admin status changes, and commitAmendment's transaction).
 * It is idempotent by construction: GuestStay.bookingId is a unique FK, so upserting by that
 * key can never create a second row for the same booking (docs/claude/
 * HIL_FEAT_Unified_Guest_Stay_Registry.md §3.5/§5.3/§11).
 *
 * ONE-WAY INVARIANT: this module is written FROM Booking. It must never be imported by
 * availability.ts, booking-amendment.ts's eligibility logic, or external-calendar-sync.ts —
 * see src/lib/__tests__/guest-stay-one-way-invariant.test.ts.
 */

import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { rangesOverlap } from "@/lib/dates";
import {
  planGuestStayFromBooking,
  planGuestStayFromExternalEvent,
  planGuestStayCancellationFromRemovedExternalEvent,
  classifyExternalCalendarSummary,
  extractAirbnbReservationCode,
  isAmbiguityNeedsReviewReason,
  type BookingForGuestStay,
  type ExternalEventForGuestStay,
  type ExternalEventAmbiguityContext,
} from "@/lib/guest-stay";

type Db = Prisma.TransactionClient | typeof prisma;

const BOOKING_SELECT_FOR_SYNC = {
  id: true,
  propertyId: true,
  guestName: true,
  guestEmail: true,
  guestPhone: true,
  guests: true,
  checkIn: true,
  checkOut: true,
  status: true,
} satisfies Prisma.BookingSelect;

const EXISTING_GUEST_STAY_SELECT = {
  guestFirstName: true,
  guestLastName: true,
  guestPhone: true,
  guestEmail: true,
  guestCount: true,
  fieldProvenance: true,
} satisfies Prisma.GuestStaySelect;

/**
 * Idempotently upserts the single GuestStay row for a HIL direct Booking, keyed by the
 * unique `bookingId` — creating, amending or cancelling a booking updates the same row,
 * never a second one. Pass the `db` the caller is already inside (a transaction client) so
 * this lands atomically with the Booking write it projects, or the default `prisma` client
 * for a best-effort, non-transactional call site (matching the existing
 * `reconcileBookingDerivedBlocks` convention elsewhere in this codebase).
 *
 * `bookingOrId` may be a bare id (re-fetched fresh from `db`) or an already-loaded
 * Booking-shaped object, letting a caller that already has the post-update row in memory
 * (e.g. commitAmendment) avoid a redundant read.
 */
export async function syncGuestStayFromBooking(db: Db, bookingOrId: number | BookingForGuestStay): Promise<void> {
  const booking =
    typeof bookingOrId === "number"
      ? await db.booking.findUnique({ where: { id: bookingOrId }, select: BOOKING_SELECT_FOR_SYNC })
      : bookingOrId;
  if (!booking) return;

  const existing = await db.guestStay.findUnique({
    where: { bookingId: booking.id },
    select: EXISTING_GUEST_STAY_SELECT,
  });

  const payload = planGuestStayFromBooking(booking, existing);

  await db.guestStay.upsert({
    where: { bookingId: booking.id },
    create: {
      sourceChannel: payload.sourceChannel,
      bookingId: payload.bookingId,
      propertyId: payload.propertyId,
      guestFirstName: payload.guestFirstName,
      guestLastName: payload.guestLastName,
      guestPhone: payload.guestPhone,
      guestEmail: payload.guestEmail,
      guestCount: payload.guestCount,
      checkInDate: payload.checkInDate,
      checkOutDate: payload.checkOutDate,
      reservationStatus: payload.reservationStatus,
      dataCompletenessStatus: payload.dataCompletenessStatus,
      fieldProvenance: payload.fieldProvenance,
      lastSyncedFromSourceAt: payload.lastSyncedFromSourceAt,
    },
    update: {
      propertyId: payload.propertyId,
      guestFirstName: payload.guestFirstName,
      guestLastName: payload.guestLastName,
      guestPhone: payload.guestPhone,
      guestEmail: payload.guestEmail,
      guestCount: payload.guestCount,
      checkInDate: payload.checkInDate,
      checkOutDate: payload.checkOutDate,
      reservationStatus: payload.reservationStatus,
      dataCompletenessStatus: payload.dataCompletenessStatus,
      fieldProvenance: payload.fieldProvenance,
      lastSyncedFromSourceAt: payload.lastSyncedFromSourceAt,
    },
  });
}

/**
 * Dry-run-safe backfill: returns the write payload for every HIL Booking missing a GuestStay
 * row, without writing anything. Never invoked automatically by any route or cron — an
 * operator decides if/when to apply this, same approval posture as every schema change
 * (docs/HIL_MIGRATION_RUNBOOK.md).
 */
export async function planBackfillGuestStaysFromBookings(
  db: Db = prisma
): Promise<{ bookingId: number; payload: ReturnType<typeof planGuestStayFromBooking> }[]> {
  const bookings = await db.booking.findMany({
    where: { guestStay: null },
    select: BOOKING_SELECT_FOR_SYNC,
  });
  return bookings.map((booking) => ({ bookingId: booking.id, payload: planGuestStayFromBooking(booking, null) }));
}

// ── Phase 2 (P03): Airbnb iCal sync hook ────────────────────────────────────
//
// Called from external-calendar-sync.ts right after it has persisted a property's
// ExternalCalendarEvent upserts/removals and reconciled derived sibling blocks (unchanged).
// The caller MUST wrap this in try/catch (see the one-way invariant: this module is a WRITE
// hook only, and a reconciliation error here must never break or alter external calendar
// sync, derived blocks, or availability).
//
// Deliberately NOT called from inside a DB transaction with the ExternalCalendarEvent
// upserts — external-calendar-sync.ts's own upsert loop isn't transactional either (each
// `prisma.externalCalendarEvent.upsert` is its own statement), so this best-effort,
// per-property, post-step call matches that existing convention rather than inventing a new
// transactional contract.

const EXISTING_GUEST_STAY_FOR_EXTERNAL_EVENT_SELECT = {
  reservationStatus: true,
  checkInDate: true,
  checkOutDate: true,
  externalReservationCode: true,
  needsReviewReason: true,
  fieldProvenance: true,
  guestFirstName: true,
  guestLastName: true,
  guestPhone: true,
  guestEmail: true,
  guestCount: true,
} satisfies Prisma.GuestStaySelect;

export interface ExternalEventGuestStaySyncInput {
  /** Every event currently active in the feed (created, changed, revived, or unchanged this run). */
  active: ExternalEventForGuestStay[];
  /** ExternalCalendarEvent ids marked `removed` this run (or retracted — no feed configured). */
  removedIds: number[];
}

/**
 * Reconciles GuestStay rows for one property's Airbnb iCal sync, keyed by the unique
 * `externalCalendarEventId` — idempotent by construction, same convention as
 * `syncGuestStayFromBooking`. Never reads or writes a `sourceChannel: "hil"` row (it only
 * ever looks up by `externalCalendarEventId`, which HIL bookings never set), and never
 * creates a row from a derived sibling `AvailabilityBlock` (it only ever consumes the
 * property's own `active`/`removedIds` lists, which the caller builds from that property's
 * own ExternalCalendarEvent rows only).
 *
 * Also sweeps, every call, for any non-cancelled Airbnb GuestStay whose linked event is
 * currently `removed` in the DB but was missed by a prior run's `removedIds` handling (e.g.
 * a reconciliation that threw before finishing) — see the sweep at the end of this function.
 */
export async function reconcileGuestStaysFromExternalEvents(
  propertyId: number,
  input: ExternalEventGuestStaySyncInput,
  db: Db = prisma
): Promise<void> {
  for (const event of input.active) {
    const existing = await db.guestStay.findUnique({
      where: { externalCalendarEventId: event.id },
      select: EXISTING_GUEST_STAY_FOR_EXTERNAL_EVENT_SELECT,
    });

    let ambiguity: ExternalEventAmbiguityContext = {
      hasOverlappingUnlinkedCandidate: false,
      hasRemovedCandidateWithSameCode: false,
    };

    // Duplicate-prevention lookups (§5.3, §12 item 12) matter both on creation AND on a
    // later sync of an already-linked row — a conflicting candidate can appear after this
    // row was first created (e.g. an unlinked Airbnb stay overlapping its dates shows up on
    // a later run). Skipped only when the row already carries an ambiguity flag: that flag
    // is a one-way door (planGuestStayFromExternalEvent never clears it on its own), so
    // recomputing it here would be wasted work, never a correctness fork. An owner-block or
    // unclassified event is still never auto-created/flagged as a guest reservation.
    const alreadyAmbiguityFlagged = existing !== null && isAmbiguityNeedsReviewReason(existing.needsReviewReason);
    if (!alreadyAmbiguityFlagged && classifyExternalCalendarSummary(event.summary).kind === "guest_reservation") {
      const unlinkedCandidates = await db.guestStay.findMany({
        where: {
          propertyId,
          sourceChannel: "airbnb",
          externalCalendarEventId: null,
          reservationStatus: { not: "cancelled" },
        },
        select: { checkInDate: true, checkOutDate: true },
      });
      const hasOverlappingUnlinkedCandidate = unlinkedCandidates.some(
        (c) => c.checkInDate && c.checkOutDate && rangesOverlap(event.startDate, event.endDate, c.checkInDate, c.checkOutDate)
      );

      const code = extractAirbnbReservationCode(event.description);
      let hasRemovedCandidateWithSameCode = false;
      if (code) {
        // Exclude this event's own row: on a revival/update it may itself be the cancelled,
        // same-code row (its own prior removal), which must never count as a duplicate of
        // itself.
        const removedCandidate = await db.guestStay.findFirst({
          where: {
            propertyId,
            sourceChannel: "airbnb",
            reservationStatus: "cancelled",
            externalReservationCode: code,
            externalCalendarEventId: { not: event.id },
          },
          select: { id: true },
        });
        hasRemovedCandidateWithSameCode = removedCandidate !== null;
      }

      ambiguity = { hasOverlappingUnlinkedCandidate, hasRemovedCandidateWithSameCode };
    }

    const plan = planGuestStayFromExternalEvent(event, existing, ambiguity);
    if (plan.action === "none") continue;

    if (plan.action === "create") {
      await db.guestStay.create({ data: plan.payload });
    } else {
      await db.guestStay.update({ where: { externalCalendarEventId: event.id }, data: plan.payload });
    }
  }

  for (const eventId of input.removedIds) {
    const existing = await db.guestStay.findUnique({
      where: { externalCalendarEventId: eventId },
      select: { reservationStatus: true },
    });
    const plan = planGuestStayCancellationFromRemovedExternalEvent(existing);
    if (plan.action === "cancel") {
      await db.guestStay.update({ where: { externalCalendarEventId: eventId }, data: plan.payload });
    }
  }

  // Sweep for orphans: a non-cancelled Airbnb GuestStay whose linked ExternalCalendarEvent
  // is currently `removed` but was never cancelled here — e.g. a prior run's reconciliation
  // threw (the isolated try/catch in external-calendar-sync.ts) after the event was already
  // marked removed, or this code shipped after some events were already removed. Cancelled,
  // never deleted; idempotent (only rows not already `cancelled` are touched, so a repeated
  // sweep writes nothing). An event that merely aged out of the feed and stays `active` in
  // the DB is untouched — this only ever looks at events already `status: "removed"`.
  const removedEvents = await db.externalCalendarEvent.findMany({
    where: { propertyId, status: "removed" },
    select: { id: true },
  });
  if (removedEvents.length > 0) {
    const orphaned = await db.guestStay.findMany({
      where: {
        propertyId,
        sourceChannel: "airbnb",
        externalCalendarEventId: { in: removedEvents.map((e) => e.id) },
        reservationStatus: { not: "cancelled" },
      },
      select: { externalCalendarEventId: true },
    });
    const now = new Date();
    for (const row of orphaned) {
      if (row.externalCalendarEventId === null) continue;
      await db.guestStay.update({
        where: { externalCalendarEventId: row.externalCalendarEventId },
        data: { reservationStatus: "cancelled", lastSyncedFromSourceAt: now },
      });
    }
  }
}
