import { NextRequest, NextResponse } from "next/server";
import { checkPermission, permissionDenied } from "@/lib/admin-permissions";
import { getIpFromRequest, logAction } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import type { BookingForGuestStay } from "@/lib/guest-stay";
import { isBlankGuestName, normalizeGuestNamePair } from "@/lib/guest-name";
import {
  PAYROLL_BACKFILL_CONFIRM,
  PayrollBackfillValidationError,
  planPayrollBackfill,
  validatePayrollBackfillRequest,
  type NameNormalizeCandidateRow,
  type PayrollBackfillAirbnbCandidateRow,
  type PayrollBackfillBookingRow,
  type ValidatedDirectStay,
  type ValidatedPayrollBackfillRequest,
} from "@/lib/payroll/backfill";

/**
 * Admin Reports — Payroll backfill (DEC-050 follow-up, Jan 2027). Reconciles the Owner's
 * caretaker-sheet rows against the `GuestStay` registry: missing Airbnb stays (the UGSR
 * registry predates some of them, or the email-sync lookback window never reached them) and
 * HIL direct Bookings that never got a `GuestStay` projection. Cedric runs this manually from
 * the Payroll admin screen — dry-run first, then apply with the dry run's `planHash`. See
 * docs/claude/HIL_FEAT_Admin_Payroll_Report.md and the DEC-050 follow-up entry in
 * docs/HIL_DECISIONS.md. Pure planning logic lives in src/lib/payroll/backfill.ts, mirroring
 * the now-removed TEMPORARY DEC-048 December 2026 backfill route's safety pattern (recovered
 * from git history for this reuse): dry-run/apply with a deterministic planHash, one
 * transaction, one count-only audit log entry.
 *
 * Only `GuestStay` is ever written. Never reads-for-write or writes `Booking`,
 * `AvailabilityBlock`, `ExternalCalendarEvent`, or `PayrollRun`/`PayrollRunRow` — a saved
 * draft is a snapshot and must be regenerated from the Payroll page afterwards to pick up any
 * newly created/enriched stay.
 *
 * Auth: signed-in `AdminUser` whose DB role is `admin` AND who holds the `reports` permission
 * (role re-read from the DB on every call) — a manager is always rejected here even with the
 * permission flag set, same posture as the DEC-048 route.
 *
 * GET → read-only diagnostic: pending/confirmed Bookings missing a GuestStay, and Airbnb
 *   GuestStay rows with a code but null dates or `needs_review` status. Never writes.
 *
 * POST, dry run (no `confirm`/`planHash` in the body):
 *   { "stays": [ { "confirmationCode": "HM00000001", "bookingDate": "2026-12-06",
 *       "startDate": "2026-12-10", "endDate": "2026-12-11", "guestName": "Guest A",
 *       "listing": "Cozy 1BR Haven | Solar Power•Netflix•Wi-Fi•5 Pax", "guestCount": 2 } ],
 *     "includeMissingDirectBookings": true, "normalizeGuestNames": true }
 * `normalizeGuestNames` defaults to `true` (DEC-052) — when enabled, every non-merged
 * GuestStay row (all channels) gets a name-normalization check (`nameNormalize` in the
 * response), and a matched Airbnb row additionally gets an empty-name/guest-count fill from
 * the payload, or a reported (never-written) mismatch against a non-empty existing name
 * (`nameFilled`/`countFilled`/`nameMismatch` on each `airbnbEnrich`/`airbnbSkip` item, plus
 * the full `airbnbNameMismatch` list). `false` disables both and leaves the pre-existing
 * code/dates/booked-on/listing/status behavior unaffected.
 * Returns the plan (airbnbCreate/airbnbEnrich/airbnbSkip/airbnbConflict/airbnbNameMismatch/
 * nameNormalize/directBookingCreate/directBookingSkip/directBookingInvalid), counts, and
 * `planHash` — writes nothing.
 *
 * POST, apply: the same body plus
 *   { "confirm": "APPLY-PAYROLL-BACKFILL", "planHash": "<from the dry run>" }
 * Recomputes the plan fresh; 409 (nothing written) if the hash no longer matches or any
 * `airbnbConflict` is present; otherwise writes every create/enrich in one transaction and
 * logs one summary `AdminLog` entry (counts and planHash only — never a guest name or
 * reservation code).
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
  fieldProvenance: true,
} as const;

const NAME_NORMALIZE_CANDIDATE_SELECT = {
  id: true,
  guestFirstName: true,
  guestLastName: true,
  sourceChannel: true,
  externalReservationCode: true,
  bookingId: true,
  reservationStatus: true,
} as const;

type AdminGate = { response: NextResponse; actor: null } | { response: null; actor: { id: number; name: string } };

/** Admin role only — rejects a manager even if they hold the `reports` permission. */
async function requireAdmin(): Promise<AdminGate> {
  const permission = await checkPermission("reports");
  if (!permission.ok) return { response: noStore(permissionDenied(permission)), actor: null };
  if (permission.actor.role !== "admin") {
    return { response: noStore(NextResponse.json({ error: "Forbidden — admin only." }, { status: 403 })), actor: null };
  }
  return { response: null, actor: { id: permission.actor.id, name: permission.actor.name } };
}

async function loadAirbnbCandidates(): Promise<PayrollBackfillAirbnbCandidateRow[]> {
  return prisma.guestStay.findMany({
    where: { sourceChannel: "airbnb", mergedIntoStayId: null },
    select: AIRBNB_CANDIDATE_SELECT,
  });
}

/** Every non-merged GuestStay row (all channels) — only loaded when `normalizeGuestNames`. */
async function loadNameNormalizeCandidates(enabled: boolean): Promise<NameNormalizeCandidateRow[]> {
  if (!enabled) return [];
  return prisma.guestStay.findMany({
    where: { mergedIntoStayId: null },
    select: NAME_NORMALIZE_CANDIDATE_SELECT,
  });
}

async function loadBookingLookup(bookingIds: number[]): Promise<Map<number, PayrollBackfillBookingRow>> {
  if (bookingIds.length === 0) return new Map();
  const rows = await prisma.booking.findMany({
    where: { id: { in: bookingIds } },
    select: { ...DIRECT_BOOKING_SELECT, guestStay: { select: { id: true } } },
  });
  return new Map(
    rows.map((row) => [
      row.id,
      { ...row, hasGuestStay: row.guestStay !== null } as PayrollBackfillBookingRow,
    ])
  );
}

async function loadMissingDirectBookingCandidates(
  include: boolean,
  from: Date | null,
  to: Date | null
): Promise<{ bookingId: number; booking: BookingForGuestStay }[]> {
  if (!include) return [];
  const bookings = await prisma.booking.findMany({
    where: {
      status: { in: ["pending", "confirmed"] },
      guestStay: null,
      ...(from ? { checkIn: { gte: from } } : {}),
      ...(to ? { checkIn: { lte: to } } : {}),
    },
    select: DIRECT_BOOKING_SELECT,
  });
  return bookings.map((booking) => ({ bookingId: booking.id, booking }));
}

function describeAirbnbStay(validated: ValidatedPayrollBackfillRequest, stayIndex: number) {
  const stay = validated.stays.find((s) => s.stayIndex === stayIndex);
  if (!stay || stay.kind !== "airbnb") return { stayIndex };
  return {
    stayIndex,
    confirmationCode: stay.confirmationCode,
    propertySlug: stay.propertySlug,
    startDate: stay.startDate,
    endDate: stay.endDate,
    bookingDate: stay.bookingDate,
    listing: stay.listing,
    guestCount: stay.guestCount,
  };
}

export async function GET() {
  const gate = await requireAdmin();
  if (gate.response) return gate.response;

  const [missingDirectBookings, flaggedAirbnbRows, nameCandidates] = await Promise.all([
    prisma.booking.findMany({
      where: { status: { in: ["pending", "confirmed"] }, guestStay: null },
      select: { id: true, checkIn: true, checkOut: true, status: true, property: { select: { slug: true } } },
    }),
    prisma.guestStay.findMany({
      where: {
        sourceChannel: "airbnb",
        mergedIntoStayId: null,
        AND: [{ externalReservationCode: { not: null } }, { externalReservationCode: { not: "" } }],
        OR: [{ checkInDate: null }, { checkOutDate: null }, { reservationStatus: "needs_review" }],
      },
      select: { id: true, externalReservationCode: true, reservationStatus: true, checkInDate: true, checkOutDate: true },
    }),
    loadNameNormalizeCandidates(true),
  ]);

  let emptyNameCount = 0;
  let unnormalizedNameCount = 0;
  for (const row of nameCandidates) {
    if (isBlankGuestName(row.guestFirstName) && isBlankGuestName(row.guestLastName)) {
      emptyNameCount++;
      continue;
    }
    const normalized = normalizeGuestNamePair(row.guestFirstName, row.guestLastName);
    if (normalized.firstName !== row.guestFirstName || normalized.lastName !== row.guestLastName) {
      unnormalizedNameCount++;
    }
  }

  return noStore(
    NextResponse.json({
      missingDirectBookings: missingDirectBookings.map((b) => ({
        id: b.id,
        checkIn: b.checkIn,
        checkOut: b.checkOut,
        status: b.status,
        propertySlug: b.property.slug,
      })),
      flaggedAirbnbRows: flaggedAirbnbRows.map((g) => ({
        id: g.id,
        code: g.externalReservationCode,
        status: g.reservationStatus,
        checkInDate: g.checkInDate,
        checkOutDate: g.checkOutDate,
      })),
      emptyNameCount,
      unnormalizedNameCount,
    })
  );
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
  const propertyIdBySlug = new Map(properties.map((p) => [p.slug, p.id]));

  let validated: ValidatedPayrollBackfillRequest;
  try {
    validated = validatePayrollBackfillRequest(body, propertyIdBySlug);
  } catch (err) {
    if (err instanceof PayrollBackfillValidationError) {
      return noStore(NextResponse.json({ error: err.message }, { status: 400 }));
    }
    throw err;
  }

  if (validated.confirm !== null && validated.confirm !== PAYROLL_BACKFILL_CONFIRM) {
    return noStore(NextResponse.json({ error: `Wrong confirm value — expected "${PAYROLL_BACKFILL_CONFIRM}".` }, { status: 400 }));
  }

  const directStayBookingIds = validated.stays
    .filter((s): s is ValidatedDirectStay => s.kind === "direct")
    .map((s) => s.bookingId);

  const [airbnbCandidates, bookingLookup, missingDirectBookingCandidates, nameNormalizeCandidates] = await Promise.all([
    loadAirbnbCandidates(),
    loadBookingLookup(directStayBookingIds),
    loadMissingDirectBookingCandidates(
      validated.includeMissingDirectBookings,
      validated.directBookingFrom,
      validated.directBookingTo
    ),
    loadNameNormalizeCandidates(validated.normalizeGuestNames),
  ]);

  const plan = planPayrollBackfill({
    stays: validated.stays,
    airbnbCandidates,
    bookingLookup,
    missingDirectBookingCandidates,
    includeMissingDirectBookings: validated.includeMissingDirectBookings,
    normalizeGuestNames: validated.normalizeGuestNames,
    nameNormalizeCandidates,
    actorId: actor.id,
  });

  const isApply = validated.confirm === PAYROLL_BACKFILL_CONFIRM && validated.planHash !== null;

  const counts = {
    airbnbCreate: plan.airbnbCreate.length,
    airbnbEnrich: plan.airbnbEnrich.length,
    airbnbSkip: plan.airbnbSkip.length,
    airbnbConflict: plan.airbnbConflict.length,
    airbnbNameMismatch: plan.airbnbNameMismatch.length,
    nameNormalize: plan.nameNormalize.length,
    directBookingCreate: plan.directBookingCreate.length,
    directBookingSkip: plan.directBookingSkip.length,
    directBookingInvalid: plan.directBookingInvalid.length,
  };

  if (!isApply) {
    return noStore(
      NextResponse.json({
        dryRun: true,
        counts,
        airbnbCreate: plan.airbnbCreate.map((i) => describeAirbnbStay(validated, i.stayIndex)),
        airbnbEnrich: plan.airbnbEnrich.map((i) => ({
          existingId: i.existingId,
          existingStatus: i.existingStatus,
          dateMismatch: i.dateMismatch,
          statusFixed: i.statusFixed,
          nameFilled: i.nameFilled,
          countFilled: i.countFilled,
          nameMismatch: i.nameMismatch,
          ...describeAirbnbStay(validated, i.stayIndex),
        })),
        airbnbSkip: plan.airbnbSkip.map((i) => ({
          existingId: i.existingId,
          existingStatus: i.existingStatus,
          cancelledExisting: i.cancelledExisting,
          nameMismatch: i.nameMismatch,
          ...describeAirbnbStay(validated, i.stayIndex),
        })),
        airbnbConflict: plan.airbnbConflict.map((i) => ({
          reason: i.reason,
          candidateIds: i.candidateIds,
          ...describeAirbnbStay(validated, i.stayIndex),
        })),
        airbnbNameMismatch: plan.airbnbNameMismatch,
        nameNormalize: plan.nameNormalize.map((i) => ({
          guestStayId: i.guestStayId,
          confirmationCode: i.confirmationCode,
          channel: i.channel,
          status: i.status,
          before: i.before,
          after: i.after,
        })),
        directBookingCreate: plan.directBookingCreate.map((i) => ({ bookingId: i.bookingId })),
        directBookingSkip: plan.directBookingSkip.map((i) => ({ bookingId: i.bookingId })),
        directBookingInvalid: plan.directBookingInvalid,
        planHash: plan.planHash,
        confirmWith: { confirm: PAYROLL_BACKFILL_CONFIRM, planHash: plan.planHash },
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

  const totalWrites =
    plan.airbnbCreate.length + plan.airbnbEnrich.length + plan.directBookingCreate.length + plan.nameNormalize.length;
  if (totalWrites === 0) {
    return noStore(NextResponse.json({ success: true, nothingToDo: true, planHash: plan.planHash }));
  }

  const ops = [
    ...plan.airbnbCreate.map((item) => prisma.guestStay.create({ data: item.data, select: { id: true } })),
    ...plan.airbnbEnrich.map((item) => prisma.guestStay.update({ where: { id: item.existingId }, data: item.data, select: { id: true } })),
    ...plan.directBookingCreate.map((item) => prisma.guestStay.create({ data: item.data, select: { id: true } })),
    ...plan.nameNormalize.map((item) =>
      prisma.guestStay.update({ where: { id: item.guestStayId }, data: item.data, select: { id: true } })
    ),
  ];
  const results = await prisma.$transaction(ops);

  const createdAirbnbIds = results.slice(0, plan.airbnbCreate.length).map((r) => r.id);
  const enrichedIds = results.slice(plan.airbnbCreate.length, plan.airbnbCreate.length + plan.airbnbEnrich.length).map((r) => r.id);
  const createdDirectBookingIds = results
    .slice(plan.airbnbCreate.length + plan.airbnbEnrich.length, plan.airbnbCreate.length + plan.airbnbEnrich.length + plan.directBookingCreate.length)
    .map((r) => r.id);
  const nameNormalizedIds = results
    .slice(plan.airbnbCreate.length + plan.airbnbEnrich.length + plan.directBookingCreate.length)
    .map((r) => r.id);

  await logAction({
    actor: actor.name,
    actorRole: "admin",
    actorId: actor.id,
    action: `Payroll backfill applied: ${plan.airbnbCreate.length} Airbnb created, ${plan.airbnbEnrich.length} Airbnb enriched, ${plan.directBookingCreate.length} direct-booking created, ${plan.nameNormalize.length} name(s) normalized`,
    module: "guestStays",
    target: [...createdAirbnbIds, ...enrichedIds, ...createdDirectBookingIds, ...nameNormalizedIds]
      .map((id) => `guest-stay-${id}`)
      .join(","),
    ipAddress: getIpFromRequest(req),
    metadata: {
      planHash: plan.planHash,
      counts,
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
        nameNormalized: nameNormalizedIds,
      },
    })
  );
}
