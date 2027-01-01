/**
 * Admin Reports — Payroll (Phase 1), Jan 2027. DB-backed read/generate/lock for
 * `PayrollRun`/`PayrollRunRow`, built from the existing `GuestStay` registry. See
 * docs/claude/HIL_FEAT_Admin_Payroll_Report.md and DEC-050.
 *
 * Pure decision logic lives in src/lib/payroll/ (allocate-nights.ts, row-builder.ts,
 * format.ts) — this module is the I/O layer that calls into it, mirroring how
 * guest-stay-sync.ts relates to guest-stay.ts.
 */

import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { planGuestStayFromBooking } from "@/lib/guest-stay";
import { formatRunKey, parseRunKey, type RunKeyParts } from "@/lib/payroll/allocate-nights";
import {
  buildPayrollRowsByRun,
  isEligibleForPayroll,
  type PayrollRow,
  type PayrollSourceStay,
} from "@/lib/payroll/row-builder";

type Db = Prisma.TransactionClient | typeof prisma;

export class PayrollAdminError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string
  ) {
    super(message);
    this.name = "PayrollAdminError";
  }
}

const ELIGIBLE_STAY_SELECT = {
  id: true,
  createdAt: true,
  sourceChannel: true,
  checkInDate: true,
  checkOutDate: true,
  guestFirstName: true,
  guestLastName: true,
  externalReservationCode: true,
  fieldProvenance: true,
  reservationStatus: true,
  mergedIntoStayId: true,
  property: { select: { slug: true, name: true } },
  booking: { select: { id: true, guestName: true, createdAt: true } },
  externalCalendarEvent: { select: { firstSeenAt: true } },
} satisfies Prisma.GuestStaySelect;

type EligibleStayRow = Prisma.GuestStayGetPayload<{ select: typeof ELIGIBLE_STAY_SELECT }>;

function toSourceStay(row: EligibleStayRow): PayrollSourceStay {
  return {
    id: row.id,
    createdAt: row.createdAt,
    sourceChannel: row.sourceChannel,
    checkInDate: row.checkInDate!,
    checkOutDate: row.checkOutDate!,
    guestFirstName: row.guestFirstName,
    guestLastName: row.guestLastName,
    externalReservationCode: row.externalReservationCode,
    fieldProvenance: row.fieldProvenance,
    property: { name: row.property.name, slug: row.property.slug },
    booking: row.booking,
    externalCalendarEvent: row.externalCalendarEvent,
  };
}

// ── Missing direct-booking projection (DEC-050 follow-up, Jan 2027) ─────────
//
// A HIL direct Booking that is pending/confirmed but never got a GuestStay projection (e.g.
// it predates the registry, or a sync hook simply never ran) must still show up in payroll —
// see docs/claude/HIL_FEAT_Admin_Payroll_Report.md. Projected IN MEMORY ONLY, exactly as
// `planGuestStayFromBooking` would write it; `Booking` is never written by this module. A
// negative, synthetic `id` (−Booking.id) keeps these rows visibly distinct from a real
// GuestStay.id in the rendered `guestStayId` column without colliding with one.

const MISSING_DIRECT_BOOKING_SELECT = {
  id: true,
  propertyId: true,
  guestName: true,
  guestEmail: true,
  guestPhone: true,
  guests: true,
  checkIn: true,
  checkOut: true,
  status: true,
  createdAt: true,
  property: { select: { slug: true, name: true } },
} satisfies Prisma.BookingSelect;

type MissingDirectBookingRow = Prisma.BookingGetPayload<{ select: typeof MISSING_DIRECT_BOOKING_SELECT }>;

function projectMissingDirectBooking(row: MissingDirectBookingRow): PayrollSourceStay {
  const payload = planGuestStayFromBooking(row, null);
  return {
    id: -row.id,
    createdAt: row.createdAt,
    sourceChannel: "hil",
    checkInDate: payload.checkInDate,
    checkOutDate: payload.checkOutDate,
    guestFirstName: payload.guestFirstName,
    guestLastName: payload.guestLastName,
    externalReservationCode: null,
    fieldProvenance: null,
    property: { name: row.property.name, slug: row.property.slug },
    booking: { id: row.id, guestName: row.guestName, createdAt: row.createdAt },
    externalCalendarEvent: null,
  };
}

/**
 * Every GuestStay that counts toward payroll, across all runs — see
 * {@link isEligibleForPayroll} for the inclusion rule. The Prisma `where` narrows to the
 * cheap, indexed checks; the pure predicate re-checks everything (including the house-slug
 * scope, which has no DB column) so the two never drift apart silently.
 *
 * Also includes every pending/confirmed direct Booking with no GuestStay row at all, projected
 * in memory (see {@link projectMissingDirectBooking}) — never double-counted, since a Booking
 * with a real GuestStay is excluded from this second query by construction.
 */
export async function fetchEligiblePayrollStays(db: Db = prisma): Promise<PayrollSourceStay[]> {
  const [rows, missingBookings] = await Promise.all([
    db.guestStay.findMany({
      where: {
        reservationStatus: { in: ["confirmed", "completed"] },
        mergedIntoStayId: null,
        checkInDate: { not: null },
        checkOutDate: { not: null },
      },
      select: ELIGIBLE_STAY_SELECT,
    }),
    db.booking.findMany({
      where: { status: { in: ["pending", "confirmed"] }, guestStay: null },
      select: MISSING_DIRECT_BOOKING_SELECT,
    }),
  ]);

  const stays = rows
    .filter((row) =>
      isEligibleForPayroll({
        reservationStatus: row.reservationStatus,
        mergedIntoStayId: row.mergedIntoStayId,
        checkInDate: row.checkInDate,
        checkOutDate: row.checkOutDate,
        propertySlug: row.property.slug,
      })
    )
    .map(toSourceStay);

  const projected = missingBookings.map(projectMissingDirectBooking).filter((stay) =>
    isEligibleForPayroll({
      reservationStatus: "confirmed", // pending/confirmed booking status always maps to "confirmed" (reservationStatusFromBookingStatus)
      mergedIntoStayId: null,
      checkInDate: stay.checkInDate,
      checkOutDate: stay.checkOutDate,
      propertySlug: stay.property.slug,
    })
  );

  return [...stays, ...projected];
}

export type PayrollRunStatus = "not_generated" | "draft" | "locked";

export interface PayrollRunSummary {
  runKey: string;
  year: number;
  month: number;
  half: 1 | 2;
  status: PayrollRunStatus;
  totalNights: number;
  generatedAt: Date | null;
  lockedAt: Date | null;
}

/**
 * Every run that either has a saved `PayrollRun` row, or has at least one eligible stay
 * whose nights touch it (so an ungenerated-but-due run still shows up as "not generated"
 * instead of being invisible until someone thinks to generate it). Sorted most-recent-first.
 */
export async function listPayrollRuns(db: Db = prisma): Promise<PayrollRunSummary[]> {
  const [savedRuns, stays] = await Promise.all([db.payrollRun.findMany(), fetchEligiblePayrollStays(db)]);

  const byRun = buildPayrollRowsByRun(stays);
  const summaries = new Map<string, PayrollRunSummary>();

  for (const runKey of byRun.keys()) {
    const parts = parseRunKey(runKey);
    summaries.set(runKey, {
      runKey,
      ...parts,
      status: "not_generated",
      totalNights: (byRun.get(runKey) ?? []).reduce((sum, r) => sum + r.nights, 0),
      generatedAt: null,
      lockedAt: null,
    });
  }

  for (const run of savedRuns) {
    summaries.set(run.runKey, {
      runKey: run.runKey,
      year: run.year,
      month: run.month,
      half: run.half as 1 | 2,
      status: run.status === "locked" ? "locked" : "draft",
      totalNights: run.totalNights,
      generatedAt: run.generatedAt,
      lockedAt: run.lockedAt,
    });
  }

  return [...summaries.values()].sort((a, b) => (a.runKey < b.runKey ? 1 : a.runKey > b.runKey ? -1 : 0));
}

export interface PayrollRunDetail {
  runKey: string;
  status: PayrollRunStatus;
  totalNights: number;
  generatedAt: Date | null;
  lockedAt: Date | null;
  rows: PayrollRow[];
}

/** A saved run's snapshot rows, or a live (never-persisted) preview for one not yet generated. */
export async function getPayrollRunDetail(runKey: string, db: Db = prisma): Promise<PayrollRunDetail> {
  const saved = await db.payrollRun.findUnique({ where: { runKey }, include: { rows: { orderBy: { sortIndex: "asc" } } } });
  if (saved) {
    return {
      runKey,
      status: saved.status === "locked" ? "locked" : "draft",
      totalNights: saved.totalNights,
      generatedAt: saved.generatedAt,
      lockedAt: saved.lockedAt,
      rows: saved.rows.map((r) => ({
        guestStayId: r.guestStayId ?? 0,
        confirmationCode: r.confirmationCode,
        bookingDate: r.bookingDate,
        startDate: r.startDate,
        endDate: r.endDate,
        nights: r.nights,
        guestName: r.guestName,
        listing: r.listing,
      })),
    };
  }

  const stays = await fetchEligiblePayrollStays(db);
  const rows = buildPayrollRowsByRun(stays).get(runKey) ?? [];
  return {
    runKey,
    status: "not_generated",
    totalNights: rows.reduce((sum, r) => sum + r.nights, 0),
    generatedAt: null,
    lockedAt: null,
    rows,
  };
}

/**
 * Generates (or regenerates) a run's rows from current GuestStay data and saves them.
 * Refuses to touch an already-**locked** run — that is the one invariant both the
 * admin "Generate/regenerate" action and the cron/backfill paths share: a locked run never
 * changes. `lock: true` saves the new run as locked in the same write (used by the cron and
 * by backfill); `lock: false` saves it as an editable draft (the admin action on a run not
 * yet locked).
 */
export async function saveGeneratedRun(
  parts: RunKeyParts,
  opts: { lock: boolean; actorId: number | null }
): Promise<PayrollRunSummary> {
  const runKey = formatRunKey(parts);
  const existing = await prisma.payrollRun.findUnique({ where: { runKey } });
  if (existing?.status === "locked") {
    throw new PayrollAdminError(`${runKey} is already locked and cannot be regenerated.`, 409, "already_locked");
  }

  const stays = await fetchEligiblePayrollStays();
  const rows = buildPayrollRowsByRun(stays).get(runKey) ?? [];
  const totalNights = rows.reduce((sum, r) => sum + r.nights, 0);
  const now = new Date();

  const saved = await prisma.$transaction(async (tx) => {
    const run = existing
      ? await tx.payrollRun.update({
          where: { id: existing.id },
          data: {
            status: opts.lock ? "locked" : "draft",
            totalNights,
            generatedAt: now,
            generatedById: opts.actorId,
            ...(opts.lock ? { lockedAt: now, lockedById: opts.actorId } : {}),
          },
        })
      : await tx.payrollRun.create({
          data: {
            runKey,
            year: parts.year,
            month: parts.month,
            half: parts.half,
            status: opts.lock ? "locked" : "draft",
            totalNights,
            generatedAt: now,
            generatedById: opts.actorId,
            ...(opts.lock ? { lockedAt: now, lockedById: opts.actorId } : {}),
          },
        });

    if (existing) await tx.payrollRunRow.deleteMany({ where: { payrollRunId: run.id } });
    if (rows.length > 0) {
      await tx.payrollRunRow.createMany({
        data: rows.map((row, i) => ({
          payrollRunId: run.id,
          guestStayId: row.guestStayId,
          sortIndex: i,
          confirmationCode: row.confirmationCode,
          bookingDate: row.bookingDate,
          startDate: row.startDate,
          endDate: row.endDate,
          nights: row.nights,
          guestName: row.guestName,
          listing: row.listing,
        })),
      });
    }
    return run;
  });

  return {
    runKey: saved.runKey,
    year: saved.year,
    month: saved.month,
    half: saved.half as 1 | 2,
    status: saved.status === "locked" ? "locked" : "draft",
    totalNights: saved.totalNights,
    generatedAt: saved.generatedAt,
    lockedAt: saved.lockedAt,
  };
}
