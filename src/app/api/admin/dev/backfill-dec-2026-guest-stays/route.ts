import { NextRequest, NextResponse } from "next/server";
import { checkPermission, permissionDenied } from "@/lib/admin-permissions";
import { getIpFromRequest, logAction } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { planGuestStayFromBooking, type BookingForGuestStay } from "@/lib/guest-stay";
import {
  BackfillValidationError,
  DEC_2026_BACKFILL_CONFIRM,
  DEC_2026_WINDOW_END_UTC,
  DEC_2026_WINDOW_START_UTC,
  planDecember2026Backfill,
  validateBackfillRequest,
  type AirbnbCandidateRow,
  type DirectBookingCreateItem,
} from "@/lib/dec-2026-guest-stay-backfill";

/**
 * TEMPORARY admin-only route (DEC-048) — one-time December 2026 reconciliation of
 * Airbnb-sourced reservations (captured from confirmation emails; iCal carries no guest
 * identity) against the `GuestStay` registry, plus a December 2026 HIL direct-`Booking`
 * backfill. DELETE THIS ROUTE (and `src/lib/dec-2026-guest-stay-backfill.ts`) once the
 * backfill has been run and confirmed — do not generalize it or leave it running past that.
 *
 * Only `GuestStay` is ever written. Never reads-for-write or writes `Booking`,
 * `AvailabilityBlock`, or `ExternalCalendarEvent`.
 *
 * Auth: signed-in `AdminUser` whose role is `admin` AND who holds the `guestStays`
 * permission (role is re-read from the DB on every call, same posture as every other
 * `guestStays` route) — a manager is always rejected here even with the permission flag set.
 *
 * GET  → 405 with this usage hint. POST, dry run (no `confirm`/`planHash` in the body):
 *   { "stays": [ { "propertySlug": "example-slug", "externalReservationCode": "HM00000001",
 *       "guestFirstName": "Guest", "guestLastName": "A", "checkInDate": "2026-12-20",
 *       "checkOutDate": "2026-12-22", "guestCount": 2, "reservationStatus": "confirmed" } ],
 *     "includeDirectBookings": true }
 * Returns the plan (airbnbCreate/airbnbEnrich/airbnbSkip/airbnbConflict/directBookingCreate),
 * counts, and `planHash` — writes nothing. POST again with
 *   { ...same body..., "confirm": "APPLY-DEC-2026-GUEST-STAYS", "planHash": "<from dry run>" }
 * to apply: recomputes the plan fresh, 409 (nothing written) if the hash no longer matches or
 * any conflict is present, otherwise writes every create/enrich in one transaction and logs
 * one summary `AdminLog` entry (counts and planHash only — never a guest name or reservation
 * code).
 */

export const dynamic = "force-dynamic";

function noStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

const DIRECT_BOOKING_SELECT = {
  id: true,
  propertyId: true,
  guestName: true,
  guestEmail: true,
  guestPhone: true,
  guests: true,
  checkIn: true,
  checkOut: true,
  status: true,
} as const;

const AIRBNB_CANDIDATE_SELECT = {
  id: true,
  propertyId: true,
  checkInDate: true,
  checkOutDate: true,
  externalReservationCode: true,
  guestFirstName: true,
  guestLastName: true,
  guestPhone: true,
  guestEmail: true,
  guestCount: true,
  reservationStatus: true,
  dataCompletenessStatus: true,
  fieldProvenance: true,
} as const;

type AdminGate = { response: NextResponse; actor: null } | { response: null; actor: { id: number; name: string } };

/** Admin role only — rejects a manager even if they hold the `guestStays` permission. */
async function requireAdmin(): Promise<AdminGate> {
  const permission = await checkPermission("guestStays");
  if (!permission.ok) return { response: noStore(permissionDenied(permission)), actor: null };
  if (permission.actor.role !== "admin") {
    return { response: noStore(NextResponse.json({ error: "Forbidden — admin only." }, { status: 403 })), actor: null };
  }
  return { response: null, actor: { id: permission.actor.id, name: permission.actor.name } };
}

export async function GET() {
  const gate = await requireAdmin();
  if (gate.response) return gate.response;
  return noStore(
    NextResponse.json(
      {
        error: "Use POST. Dry run: POST the stays body with no confirm/planHash. Apply: POST again with " +
          `confirm: "${DEC_2026_BACKFILL_CONFIRM}" and the planHash from the dry run.`,
      },
      { status: 405 }
    )
  );
}

async function loadAirbnbCandidates(): Promise<AirbnbCandidateRow[]> {
  return prisma.guestStay.findMany({
    where: { sourceChannel: "airbnb", mergedIntoStayId: null },
    select: AIRBNB_CANDIDATE_SELECT,
  });
}

async function loadDirectBookingCandidates(): Promise<DirectBookingCreateItem[]> {
  const bookings = await prisma.booking.findMany({
    where: {
      guestStay: null,
      checkIn: { lte: DEC_2026_WINDOW_END_UTC },
      checkOut: { gte: DEC_2026_WINDOW_START_UTC },
    },
    select: DIRECT_BOOKING_SELECT,
  });
  return bookings.map((booking: BookingForGuestStay) => ({
    bookingId: booking.id,
    data: planGuestStayFromBooking(booking, null),
  }));
}

function describeStay(stays: { propertySlug: string; externalReservationCode: string; guestFirstName: string; guestLastName: string | null; checkInDate: Date; checkOutDate: Date; guestCount: number; reservationStatus: string }[], index: number) {
  const s = stays[index];
  return {
    propertySlug: s.propertySlug,
    externalReservationCode: s.externalReservationCode,
    guestFirstName: s.guestFirstName,
    guestLastName: s.guestLastName,
    checkInDate: s.checkInDate,
    checkOutDate: s.checkOutDate,
    guestCount: s.guestCount,
    reservationStatus: s.reservationStatus,
  };
}

export async function POST(req: NextRequest) {
  const gate = await requireAdmin();
  if (gate.response) return gate.response;
  const { actor } = gate;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return noStore(NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }));
  }

  const properties = await prisma.property.findMany({ select: { id: true, slug: true } });
  const propertyIdBySlug = new Map(properties.map((p: { id: number; slug: string }) => [p.slug, p.id]));

  let validated;
  try {
    validated = validateBackfillRequest(body, propertyIdBySlug);
  } catch (err) {
    if (err instanceof BackfillValidationError) {
      return noStore(NextResponse.json({ error: err.message }, { status: 400 }));
    }
    throw err;
  }

  if (validated.confirm !== null && validated.confirm !== DEC_2026_BACKFILL_CONFIRM) {
    return noStore(
      NextResponse.json({ error: `Wrong confirm value — expected "${DEC_2026_BACKFILL_CONFIRM}".` }, { status: 400 })
    );
  }

  const [airbnbCandidates, directBookingCandidates] = await Promise.all([
    loadAirbnbCandidates(),
    validated.includeDirectBookings ? loadDirectBookingCandidates() : Promise.resolve([]),
  ]);

  const plan = planDecember2026Backfill({
    stays: validated.stays,
    airbnbCandidates,
    directBookingCandidates,
    includeDirectBookings: validated.includeDirectBookings,
    actorId: actor.id,
  });

  const isApply = validated.confirm === DEC_2026_BACKFILL_CONFIRM && validated.planHash !== null;

  if (!isApply) {
    return noStore(
      NextResponse.json({
        dryRun: true,
        counts: {
          airbnbCreate: plan.airbnbCreate.length,
          airbnbEnrich: plan.airbnbEnrich.length,
          airbnbSkip: plan.airbnbSkip.length,
          airbnbConflict: plan.airbnbConflict.length,
          directBookingCreate: plan.directBookingCreate.length,
        },
        airbnbCreate: plan.airbnbCreate.map((i) => ({ ...describeStay(validated.stays, i.stayIndex) })),
        airbnbEnrich: plan.airbnbEnrich.map((i) => ({
          existingId: i.existingId,
          dateMismatch: i.dateMismatch,
          ...describeStay(validated.stays, i.stayIndex),
        })),
        airbnbSkip: plan.airbnbSkip.map((i) => ({ existingId: i.existingId, ...describeStay(validated.stays, i.stayIndex) })),
        airbnbConflict: plan.airbnbConflict.map((i) => ({
          reason: i.reason,
          candidateIds: i.candidateIds,
          ...describeStay(validated.stays, i.stayIndex),
        })),
        directBookingCreate: plan.directBookingCreate.map((i) => ({ bookingId: i.bookingId })),
        planHash: plan.planHash,
        confirmWith: { confirm: DEC_2026_BACKFILL_CONFIRM, planHash: plan.planHash },
      })
    );
  }

  if (plan.planHash !== validated.planHash) {
    return noStore(
      NextResponse.json(
        { error: "planHash mismatch — the data changed since the dry run. Re-run the dry run and review again." },
        { status: 409 }
      )
    );
  }
  if (plan.airbnbConflict.length > 0) {
    return noStore(
      NextResponse.json(
        { error: "Conflicts present — nothing written. Resolve them and re-run the dry run.", conflicts: plan.airbnbConflict },
        { status: 409 }
      )
    );
  }

  const totalWrites = plan.airbnbCreate.length + plan.airbnbEnrich.length + plan.directBookingCreate.length;
  if (totalWrites === 0) {
    return noStore(NextResponse.json({ success: true, nothingToDo: true, planHash: plan.planHash }));
  }

  const ops = [
    ...plan.airbnbCreate.map((item) => prisma.guestStay.create({ data: item.data, select: { id: true } })),
    ...plan.airbnbEnrich.map((item) => prisma.guestStay.update({ where: { id: item.existingId }, data: item.data, select: { id: true } })),
    ...plan.directBookingCreate.map((item) => prisma.guestStay.create({ data: item.data, select: { id: true } })),
  ];
  const results = await prisma.$transaction(ops);

  const createdAirbnbIds = results.slice(0, plan.airbnbCreate.length).map((r) => r.id);
  const enrichedIds = results.slice(plan.airbnbCreate.length, plan.airbnbCreate.length + plan.airbnbEnrich.length).map((r) => r.id);
  const createdDirectBookingIds = results.slice(plan.airbnbCreate.length + plan.airbnbEnrich.length).map((r) => r.id);

  await logAction({
    actor: actor.name,
    actorRole: "admin",
    actorId: actor.id,
    action: `December 2026 GuestStay backfill applied: ${plan.airbnbCreate.length} Airbnb created, ${plan.airbnbEnrich.length} Airbnb enriched, ${plan.directBookingCreate.length} direct-booking created`,
    module: "guestStays",
    target: [...createdAirbnbIds, ...enrichedIds, ...createdDirectBookingIds].map((id) => `guest-stay-${id}`).join(","),
    ipAddress: getIpFromRequest(req),
    metadata: {
      planHash: plan.planHash,
      counts: {
        airbnbCreate: plan.airbnbCreate.length,
        airbnbEnrich: plan.airbnbEnrich.length,
        airbnbSkip: plan.airbnbSkip.length,
        directBookingCreate: plan.directBookingCreate.length,
      },
    },
  });

  return noStore(
    NextResponse.json({
      success: true,
      planHash: plan.planHash,
      applied: {
        airbnbCreated: createdAirbnbIds,
        airbnbEnriched: enrichedIds,
        directBookingCreated: createdDirectBookingIds,
      },
    })
  );
}
