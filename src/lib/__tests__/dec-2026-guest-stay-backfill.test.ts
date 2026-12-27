/**
 * Pure planning logic for the TEMPORARY December 2026 GuestStay backfill (DEC-048) — no
 * Prisma, no DB. Only synthetic guest data ("Guest A", "HM00000001", ...) is used anywhere
 * in this file; the real December data never reaches this repo.
 */
import { describe, it, expect } from "vitest";
import {
  BackfillValidationError,
  planDecember2026Backfill,
  validateBackfillRequest,
  type AirbnbCandidateRow,
  type DirectBookingCreateItem,
} from "@/lib/dec-2026-guest-stay-backfill";

const SLUG = "example-cozy-1br";
const PROPERTIES = new Map([[SLUG, 10]]);

function rawStay(overrides: Record<string, unknown> = {}) {
  return {
    propertySlug: SLUG,
    externalReservationCode: "HM00000001",
    guestFirstName: "Guest",
    guestLastName: "A",
    checkInDate: "2026-12-20",
    checkOutDate: "2026-12-22",
    guestCount: 2,
    reservationStatus: "confirmed",
    ...overrides,
  };
}

describe("validateBackfillRequest", () => {
  it("accepts a minimal valid body", () => {
    const result = validateBackfillRequest({ stays: [rawStay()] }, PROPERTIES);
    expect(result.stays).toHaveLength(1);
    expect(result.includeDirectBookings).toBe(true);
    expect(result.confirm).toBeNull();
    expect(result.planHash).toBeNull();
  });

  it("allows an empty stays array", () => {
    const result = validateBackfillRequest({ stays: [] }, PROPERTIES);
    expect(result.stays).toHaveLength(0);
  });

  it("allows an absent stays key", () => {
    const result = validateBackfillRequest({}, PROPERTIES);
    expect(result.stays).toHaveLength(0);
  });

  it("rejects an unknown top-level key", () => {
    expect(() => validateBackfillRequest({ stays: [], bogus: 1 }, PROPERTIES)).toThrow(BackfillValidationError);
  });

  it("rejects an unknown field inside a stay item", () => {
    expect(() => validateBackfillRequest({ stays: [rawStay({ extra: "x" })] }, PROPERTIES)).toThrow(BackfillValidationError);
  });

  it("rejects an unknown propertySlug", () => {
    expect(() => validateBackfillRequest({ stays: [rawStay({ propertySlug: "does-not-exist" })] }, PROPERTIES)).toThrow(
      BackfillValidationError
    );
  });

  it("rejects a duplicate externalReservationCode (case-insensitive) within the request", () => {
    const body = { stays: [rawStay({ externalReservationCode: "HM1" }), rawStay({ externalReservationCode: "hm1", checkInDate: "2026-12-05", checkOutDate: "2026-12-06" })] };
    expect(() => validateBackfillRequest(body, PROPERTIES)).toThrow(BackfillValidationError);
  });

  it("rejects a malformed externalReservationCode", () => {
    expect(() => validateBackfillRequest({ stays: [rawStay({ externalReservationCode: "has space" })] }, PROPERTIES)).toThrow(
      BackfillValidationError
    );
  });

  it("rejects an invalid calendar date (Feb 30)", () => {
    expect(() =>
      validateBackfillRequest({ stays: [rawStay({ checkInDate: "2026-02-30", checkOutDate: "2026-03-01" })] }, PROPERTIES)
    ).toThrow(BackfillValidationError);
  });

  it("rejects checkOutDate not after checkInDate", () => {
    expect(() => validateBackfillRequest({ stays: [rawStay({ checkInDate: "2026-12-22", checkOutDate: "2026-12-20" })] }, PROPERTIES)).toThrow(
      BackfillValidationError
    );
  });

  it("rejects a stay that does not overlap December 2026", () => {
    expect(() =>
      validateBackfillRequest({ stays: [rawStay({ checkInDate: "2026-11-01", checkOutDate: "2026-11-03" })] }, PROPERTIES)
    ).toThrow(BackfillValidationError);
  });

  it("accepts a stay that only partially overlaps December 2026", () => {
    const result = validateBackfillRequest({ stays: [rawStay({ checkInDate: "2026-11-29", checkOutDate: "2026-12-02" })] }, PROPERTIES);
    expect(result.stays).toHaveLength(1);
  });

  it("rejects a non-integer or out-of-range guestCount", () => {
    expect(() => validateBackfillRequest({ stays: [rawStay({ guestCount: 0 })] }, PROPERTIES)).toThrow(BackfillValidationError);
    expect(() => validateBackfillRequest({ stays: [rawStay({ guestCount: 31 })] }, PROPERTIES)).toThrow(BackfillValidationError);
    expect(() => validateBackfillRequest({ stays: [rawStay({ guestCount: 2.5 })] }, PROPERTIES)).toThrow(BackfillValidationError);
  });

  it("rejects an invalid reservationStatus", () => {
    expect(() => validateBackfillRequest({ stays: [rawStay({ reservationStatus: "needs_review" })] }, PROPERTIES)).toThrow(
      BackfillValidationError
    );
  });

  it("rejects a malformed planHash", () => {
    expect(() => validateBackfillRequest({ stays: [], planHash: "not-hex" }, PROPERTIES)).toThrow(BackfillValidationError);
  });

  it("accepts a well-formed planHash", () => {
    const hash = "a".repeat(64);
    const result = validateBackfillRequest({ stays: [], planHash: hash }, PROPERTIES);
    expect(result.planHash).toBe(hash);
  });

  it("rejects more than 100 stays", () => {
    const stays = Array.from({ length: 101 }, (_, i) =>
      rawStay({ externalReservationCode: `HM${String(i).padStart(8, "0")}` })
    );
    expect(() => validateBackfillRequest({ stays }, PROPERTIES)).toThrow(BackfillValidationError);
  });
});

function candidate(overrides: Partial<AirbnbCandidateRow> = {}): AirbnbCandidateRow {
  return {
    id: 1,
    propertyId: 10,
    checkInDate: new Date("2026-12-20T00:00:00Z"),
    checkOutDate: new Date("2026-12-22T00:00:00Z"),
    externalReservationCode: "HM00000001",
    guestFirstName: null,
    guestLastName: null,
    guestPhone: null,
    guestEmail: null,
    guestCount: null,
    reservationStatus: "confirmed",
    dataCompletenessStatus: "minimal",
    fieldProvenance: null,
    ...overrides,
  };
}

function validatedStay(overrides: Record<string, unknown> = {}) {
  const result = validateBackfillRequest({ stays: [rawStay(overrides)] }, PROPERTIES);
  return result.stays[0];
}

const ACTOR_ID = 7;
const NOW = new Date("2026-12-26T12:00:00Z");

describe("planDecember2026Backfill", () => {
  it("plans a create when nothing matches", () => {
    const plan = planDecember2026Backfill({
      stays: [validatedStay()],
      airbnbCandidates: [],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    expect(plan.airbnbCreate).toHaveLength(1);
    expect(plan.airbnbEnrich).toHaveLength(0);
    expect(plan.airbnbConflict).toHaveLength(0);
    expect(plan.airbnbCreate[0].data.sourceChannel).toBe("airbnb");
    expect(plan.airbnbCreate[0].data.externalCalendarEventId).toBeNull();
    expect(plan.airbnbCreate[0].data.bookingId).toBeNull();
    expect(plan.airbnbCreate[0].data.reservationStatus).toBe("confirmed");
  });

  it("marks a cancelled create with locked reservationStatus provenance", () => {
    const plan = planDecember2026Backfill({
      stays: [validatedStay({ reservationStatus: "cancelled" })],
      airbnbCandidates: [],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    const provenance = JSON.parse(plan.airbnbCreate[0].data.fieldProvenance);
    expect(provenance.reservationStatus).toMatchObject({ verified: true, resolvedStatus: "cancelled" });
  });

  it("enriches an existing row matched by reservation code, preserving externalCalendarEventId (never written)", () => {
    const existing = candidate({ id: 55, externalCalendarEventId: 999 } as Partial<AirbnbCandidateRow>);
    const plan = planDecember2026Backfill({
      stays: [validatedStay()],
      airbnbCandidates: [existing],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    expect(plan.airbnbCreate).toHaveLength(0);
    expect(plan.airbnbEnrich).toHaveLength(1);
    const item = plan.airbnbEnrich[0];
    expect(item.existingId).toBe(55);
    expect(item.data).not.toHaveProperty("externalCalendarEventId");
    expect(item.data).not.toHaveProperty("checkInDate");
    expect(item.data).not.toHaveProperty("checkOutDate");
    const provenance = JSON.parse(item.data.fieldProvenance as string);
    expect(provenance.guestFirstName).toMatchObject({ verified: true, source: "airbnb_email" });
  });

  it("conflicts (does not enrich) a date match whose stored row already has a different reservation code", () => {
    const existing = candidate({ id: 56, externalReservationCode: "DIFFERENT1" });
    const plan = planDecember2026Backfill({
      stays: [validatedStay()],
      airbnbCandidates: [existing],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    expect(plan.airbnbEnrich).toHaveLength(0);
    expect(plan.airbnbCreate).toHaveLength(0);
    expect(plan.airbnbConflict).toHaveLength(1);
    expect(plan.airbnbConflict[0].candidateIds).toEqual([56]);
  });

  it("enriches an existing row matched by (propertyId, dates) when the stored code is blank", () => {
    const existing = candidate({ id: 56, externalReservationCode: null });
    const plan = planDecember2026Backfill({
      stays: [validatedStay()],
      airbnbCandidates: [existing],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    expect(plan.airbnbEnrich).toHaveLength(1);
    expect(plan.airbnbEnrich[0].existingId).toBe(56);
  });

  it("flags dateMismatch when matched by code but stored dates differ, without changing dates", () => {
    const existing = candidate({ id: 57, checkInDate: new Date("2026-12-01T00:00:00Z"), checkOutDate: new Date("2026-12-03T00:00:00Z") });
    const plan = planDecember2026Backfill({
      stays: [validatedStay()],
      airbnbCandidates: [existing],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    expect(plan.airbnbEnrich).toHaveLength(1);
    expect(plan.airbnbEnrich[0].dateMismatch).toBe(true);
    expect(plan.airbnbEnrich[0].data).not.toHaveProperty("checkInDate");
  });

  it("never flips an existing cancelled row back to confirmed", () => {
    const existing = candidate({ id: 58, reservationStatus: "cancelled" });
    const plan = planDecember2026Backfill({
      stays: [validatedStay({ reservationStatus: "confirmed" })],
      airbnbCandidates: [existing],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    // Identity fields still need writing (no provenance yet), but reservationStatus is never touched.
    expect(plan.airbnbEnrich).toHaveLength(1);
    expect(plan.airbnbEnrich[0].data).not.toHaveProperty("reservationStatus");
  });

  it("sets cancelled when input says cancelled", () => {
    const existing = candidate({ id: 59, reservationStatus: "confirmed" });
    const plan = planDecember2026Backfill({
      stays: [validatedStay({ reservationStatus: "cancelled" })],
      airbnbCandidates: [existing],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    expect(plan.airbnbEnrich).toHaveLength(1);
    expect(plan.airbnbEnrich[0].data.reservationStatus).toBe("cancelled");
  });

  it("is idempotent: a second run against the already-enriched row plans only a skip", () => {
    const existing = candidate({ id: 60 });
    const stay = validatedStay();
    const firstPlan = planDecember2026Backfill({
      stays: [stay],
      airbnbCandidates: [existing],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    const applied = {
      ...existing,
      guestFirstName: stay.guestFirstName,
      guestLastName: stay.guestLastName,
      guestCount: stay.guestCount,
      externalReservationCode: stay.externalReservationCode,
      fieldProvenance: firstPlan.airbnbEnrich[0].data.fieldProvenance as string,
    };
    const secondPlan = planDecember2026Backfill({
      stays: [stay],
      airbnbCandidates: [applied],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: new Date("2026-12-26T15:00:00Z"),
    });
    expect(secondPlan.airbnbEnrich).toHaveLength(0);
    expect(secondPlan.airbnbSkip).toHaveLength(1);
    expect(secondPlan.airbnbSkip[0].existingId).toBe(60);
  });

  it("conflicts when a reservation code matches more than one existing row", () => {
    const plan = planDecember2026Backfill({
      stays: [validatedStay()],
      airbnbCandidates: [candidate({ id: 61 }), candidate({ id: 62 })],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    expect(plan.airbnbConflict).toHaveLength(1);
    expect(plan.airbnbConflict[0].candidateIds.sort()).toEqual([61, 62]);
  });

  it("conflicts when the reservation code is linked to a different property", () => {
    const plan = planDecember2026Backfill({
      stays: [validatedStay()],
      airbnbCandidates: [candidate({ id: 63, propertyId: 999 })],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    expect(plan.airbnbConflict).toHaveLength(1);
  });

  it("conflicts when dates ambiguously match more than one unlinked row", () => {
    const plan = planDecember2026Backfill({
      stays: [validatedStay()],
      airbnbCandidates: [
        candidate({ id: 64, externalReservationCode: "OTHERCODE1" }),
        candidate({ id: 65, externalReservationCode: "OTHERCODE2" }),
      ],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    expect(plan.airbnbConflict).toHaveLength(1);
  });

  it("stayA enriches by exact code match while stayB independently conflicts on the same row (different stored code, date-only match)", () => {
    const existing = candidate({ id: 66, externalReservationCode: "SHAREDCODE" });
    const stayA = validatedStay({ externalReservationCode: "SHAREDCODE" });
    const stayB = validateBackfillRequest(
      { stays: [rawStay({ externalReservationCode: "OTHERCODE9", checkInDate: "2026-12-20", checkOutDate: "2026-12-22" })] },
      PROPERTIES
    ).stays[0];
    const plan = planDecember2026Backfill({
      stays: [stayA, stayB],
      airbnbCandidates: [existing],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    // stayA matches by exact code and enriches normally; stayB only date-matches the same row,
    // but that row already stores a different non-empty code, so stayB conflicts on its own
    // (not via the "two stays claim one row" collision path).
    expect(plan.airbnbEnrich).toHaveLength(1);
    expect(plan.airbnbEnrich[0].existingId).toBe(66);
    expect(plan.airbnbConflict).toHaveLength(1);
    expect(plan.airbnbConflict[0].candidateIds).toEqual([66]);
  });

  it("conflicts both input stays when two inputs date-match the same blank-code existing row", () => {
    const existing = candidate({ id: 67, externalReservationCode: null });
    const stayA = validateBackfillRequest(
      { stays: [rawStay({ externalReservationCode: "CODEA1" })] },
      PROPERTIES
    ).stays[0];
    const stayB = validateBackfillRequest(
      { stays: [rawStay({ externalReservationCode: "CODEB1" })] },
      PROPERTIES
    ).stays[0];
    const plan = planDecember2026Backfill({
      stays: [stayA, stayB],
      airbnbCandidates: [existing],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    // Neither stay has a code match; both date-match the same blank-code row, which is eligible
    // for either — the ambiguity is flagged as a conflict for both instead of either silently winning.
    expect(plan.airbnbConflict).toHaveLength(2);
    expect(plan.airbnbEnrich).toHaveLength(0);
  });

  it("includes direct booking creates when requested, excludes them when not", () => {
    const directItem: DirectBookingCreateItem = {
      bookingId: 500,
      data: {
        sourceChannel: "hil",
        bookingId: 500,
        propertyId: 10,
        guestFirstName: "Guest",
        guestLastName: "B",
        guestPhone: "09170000000",
        guestEmail: "guest@example.com",
        guestCount: 3,
        checkInDate: new Date("2026-12-10T00:00:00Z"),
        checkOutDate: new Date("2026-12-12T00:00:00Z"),
        reservationStatus: "confirmed",
        dataCompletenessStatus: "complete",
        fieldProvenance: "{}",
        lastSyncedFromSourceAt: NOW,
      },
    };
    const withDirect = planDecember2026Backfill({
      stays: [],
      airbnbCandidates: [],
      directBookingCandidates: [directItem],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    expect(withDirect.directBookingCreate).toHaveLength(1);

    const withoutDirect = planDecember2026Backfill({
      stays: [],
      airbnbCandidates: [],
      directBookingCandidates: [directItem],
      includeDirectBookings: false,
      actorId: ACTOR_ID,
      now: NOW,
    });
    expect(withoutDirect.directBookingCreate).toHaveLength(0);
  });

  it("planHash is deterministic and unaffected by verifiedAt/lastSyncedFromSourceAt timing", () => {
    const planA = planDecember2026Backfill({
      stays: [validatedStay()],
      airbnbCandidates: [],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: new Date("2026-12-26T10:00:00Z"),
    });
    const planB = planDecember2026Backfill({
      stays: [validatedStay()],
      airbnbCandidates: [],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: new Date("2026-12-26T18:00:00Z"),
    });
    expect(planA.planHash).toBe(planB.planHash);
    expect(planA.planHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("planHash changes when the planned data actually differs", () => {
    const planA = planDecember2026Backfill({
      stays: [validatedStay()],
      airbnbCandidates: [],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    const planB = planDecember2026Backfill({
      stays: [validatedStay({ guestCount: 4 })],
      airbnbCandidates: [],
      directBookingCandidates: [],
      includeDirectBookings: true,
      actorId: ACTOR_ID,
      now: NOW,
    });
    expect(planA.planHash).not.toBe(planB.planHash);
  });
});
