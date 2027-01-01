/**
 * Admin Reports — Payroll backfill (DEC-050 follow-up), Jan 2027. Pure planning logic —
 * no Prisma, no I/O. All fixtures are synthetic ("Guest A" / "HM00000001" / "Booking #900"
 * style placeholders) — never real guest data, per the hard privacy rule for this task.
 */
import { describe, expect, it } from "vitest";
import {
  PayrollBackfillValidationError,
  planPayrollBackfill,
  validatePayrollBackfillRequest,
  type PayrollBackfillAirbnbCandidateRow,
  type PayrollBackfillBookingRow,
} from "../backfill";
import type { BookingForGuestStay } from "@/lib/guest-stay";

const PROPERTY_SLUG = "cozy-1-bedroom";
const propertyIdBySlug = new Map([[PROPERTY_SLUG, 10]]);

function stayInput(overrides: Record<string, unknown> = {}) {
  return {
    confirmationCode: "HM00000001",
    bookingDate: "2026-12-06",
    startDate: "2026-12-08",
    endDate: "2026-12-09",
    guestName: "Guest A",
    propertySlug: PROPERTY_SLUG,
    guestCount: 2,
    ...overrides,
  };
}

describe("validatePayrollBackfillRequest", () => {
  it("accepts a well-formed Airbnb stay and splits the guest name", () => {
    const validated = validatePayrollBackfillRequest({ stays: [stayInput()] }, propertyIdBySlug);
    expect(validated.stays).toHaveLength(1);
    const stay = validated.stays[0];
    expect(stay.kind).toBe("airbnb");
    if (stay.kind === "airbnb") {
      expect(stay.guestFirstName).toBe("Guest");
      expect(stay.guestLastName).toBe("A");
      expect(stay.propertyId).toBe(10);
    }
  });

  it("recognizes a 'Booking #<n>' confirmationCode as a direct-booking item", () => {
    const validated = validatePayrollBackfillRequest(
      { stays: [stayInput({ confirmationCode: "Booking #900", propertySlug: undefined })] },
      propertyIdBySlug
    );
    expect(validated.stays[0]).toMatchObject({ kind: "direct", bookingId: 900 });
  });

  it("derives propertySlug from a listing title when propertySlug is absent", () => {
    const validated = validatePayrollBackfillRequest(
      { stays: [stayInput({ propertySlug: undefined, listing: "Cozy 1BR Haven | Solar Power•Netflix•Wi-Fi•5 Pax" })] },
      propertyIdBySlug
    );
    const stay = validated.stays[0];
    expect(stay.kind).toBe("airbnb");
    if (stay.kind === "airbnb") expect(stay.propertySlug).toBe(PROPERTY_SLUG);
  });

  it("rejects an unknown top-level key", () => {
    expect(() => validatePayrollBackfillRequest({ stays: [], bogus: true }, propertyIdBySlug)).toThrow(
      PayrollBackfillValidationError
    );
  });

  it("rejects an unknown per-stay key", () => {
    expect(() => validatePayrollBackfillRequest({ stays: [stayInput({ extra: 1 })] }, propertyIdBySlug)).toThrow(
      PayrollBackfillValidationError
    );
  });

  it("rejects more than 100 stays", () => {
    const stays = Array.from({ length: 101 }, (_, i) => stayInput({ confirmationCode: `HM0000${String(i).padStart(4, "0")}` }));
    expect(() => validatePayrollBackfillRequest({ stays }, propertyIdBySlug)).toThrow(PayrollBackfillValidationError);
  });

  it("rejects a confirmationCode that is neither an Airbnb code nor a Booking #<n>", () => {
    expect(() => validatePayrollBackfillRequest({ stays: [stayInput({ confirmationCode: "nonsense" })] }, propertyIdBySlug)).toThrow(
      PayrollBackfillValidationError
    );
  });

  it("rejects endDate not after startDate", () => {
    expect(() =>
      validatePayrollBackfillRequest({ stays: [stayInput({ startDate: "2026-12-09", endDate: "2026-12-09" })] }, propertyIdBySlug)
    ).toThrow(PayrollBackfillValidationError);
  });

  it("rejects a duplicate confirmationCode within the request", () => {
    expect(() => validatePayrollBackfillRequest({ stays: [stayInput(), stayInput({ startDate: "2026-12-10", endDate: "2026-12-11" })] }, propertyIdBySlug)).toThrow(
      PayrollBackfillValidationError
    );
  });

  it("rejects an unresolvable property (no propertySlug, no mappable listing)", () => {
    expect(() => validatePayrollBackfillRequest({ stays: [stayInput({ propertySlug: undefined, listing: undefined })] }, propertyIdBySlug)).toThrow(
      PayrollBackfillValidationError
    );
  });

  it("rejects an out-of-range guestCount", () => {
    expect(() => validatePayrollBackfillRequest({ stays: [stayInput({ guestCount: 0 })] }, propertyIdBySlug)).toThrow(
      PayrollBackfillValidationError
    );
  });

  it("rejects a malformed planHash", () => {
    expect(() => validatePayrollBackfillRequest({ stays: [], planHash: "not-hex" }, propertyIdBySlug)).toThrow(
      PayrollBackfillValidationError
    );
  });

  it("defaults includeMissingDirectBookings to true", () => {
    const validated = validatePayrollBackfillRequest({ stays: [] }, propertyIdBySlug);
    expect(validated.includeMissingDirectBookings).toBe(true);
  });
});

function airbnbCandidate(overrides: Partial<PayrollBackfillAirbnbCandidateRow> = {}): PayrollBackfillAirbnbCandidateRow {
  return {
    id: 1,
    propertyId: 10,
    checkInDate: new Date("2026-12-08T00:00:00Z"),
    checkOutDate: new Date("2026-12-09T00:00:00Z"),
    externalReservationCode: null,
    guestFirstName: null,
    guestLastName: null,
    guestPhone: null,
    guestEmail: null,
    guestCount: null,
    reservationStatus: "confirmed",
    fieldProvenance: null,
    ...overrides,
  };
}

function plan(stays: ReturnType<typeof validatePayrollBackfillRequest>["stays"], overrides: Record<string, unknown> = {}) {
  return planPayrollBackfill({
    stays,
    airbnbCandidates: [],
    bookingLookup: new Map(),
    missingDirectBookingCandidates: [],
    includeMissingDirectBookings: true,
    actorId: 1,
    now: new Date("2027-01-01T00:00:00Z"),
    ...overrides,
  });
}

function validate(stays: Record<string, unknown>[]) {
  return validatePayrollBackfillRequest({ stays }, propertyIdBySlug).stays;
}

describe("planPayrollBackfill — Airbnb create", () => {
  it("creates a new confirmed Airbnb stay with verified provenance and the booked-on/listing sidecar", () => {
    const stays = validate([stayInput({ listing: "Cozy 1BR Haven | Solar Power•Netflix•Wi-Fi•5 Pax" })]);
    const result = plan(stays);
    expect(result.airbnbCreate).toHaveLength(1);
    const item = result.airbnbCreate[0];
    expect(item.data).toMatchObject({ sourceChannel: "airbnb", bookingId: null, reservationStatus: "confirmed" });
    const provenance = JSON.parse(item.data.fieldProvenance);
    expect(provenance.externalReservationCode).toMatchObject({ source: "payroll_backfill", verified: true });
    expect(provenance.__payroll).toEqual({ bookedOn: "2026-12-06", listingTitle: "Cozy 1BR Haven | Solar Power•Netflix•Wi-Fi•5 Pax" });
  });

  it("produces a deterministic planHash that ignores timestamps", () => {
    const stays = validate([stayInput()]);
    const a = plan(stays, { now: new Date("2027-01-01T00:00:00Z") });
    const b = plan(stays, { now: new Date("2027-06-01T00:00:00Z") });
    expect(a.planHash).toBe(b.planHash);
    expect(a.planHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("planPayrollBackfill — Airbnb enrich / skip / conflict", () => {
  it("fills a blank externalReservationCode on a date-matched row", () => {
    const stays = validate([stayInput()]);
    const existing = airbnbCandidate({ id: 77, externalReservationCode: null });
    const result = plan(stays, { airbnbCandidates: [existing] });
    expect(result.airbnbEnrich).toHaveLength(1);
    expect(result.airbnbEnrich[0].data.externalReservationCode).toBe("HM00000001");
  });

  it("fills null dates from the input on a code-matched row", () => {
    const stays = validate([stayInput()]);
    const existing = airbnbCandidate({ id: 77, externalReservationCode: "HM00000001", checkInDate: null, checkOutDate: null });
    const result = plan(stays, { airbnbCandidates: [existing] });
    expect(result.airbnbEnrich).toHaveLength(1);
    expect(result.airbnbEnrich[0].data.checkInDate).toEqual(new Date("2026-12-08T00:00:00Z"));
    expect(result.airbnbEnrich[0].data.checkOutDate).toEqual(new Date("2026-12-09T00:00:00Z"));
  });

  it("never changes non-null dates that disagree — flags dateMismatch instead", () => {
    const stays = validate([stayInput()]);
    const existing = airbnbCandidate({
      id: 77,
      externalReservationCode: "HM00000001",
      checkInDate: new Date("2026-12-10T00:00:00Z"),
      checkOutDate: new Date("2026-12-11T00:00:00Z"),
    });
    const result = plan(stays, { airbnbCandidates: [existing] });
    // Code-matched, so this goes through the enrich path even though dates disagree —
    // nothing else to write except possibly booked-on/listing, so confirm dateMismatch is set
    // and the stored dates are untouched.
    const item = result.airbnbEnrich[0] ?? result.airbnbSkip[0];
    expect("dateMismatch" in item ? item.dateMismatch : false).toBe(true);
    if ("data" in item) expect(item.data).not.toHaveProperty("checkInDate");
  });

  it("sets booked-on only the first time — never overwrites an already-stored fact", () => {
    const stays = validate([stayInput({ bookingDate: "2026-12-20" })]);
    const existing = airbnbCandidate({
      id: 77,
      externalReservationCode: "HM00000001",
      fieldProvenance: JSON.stringify({ __payroll: { bookedOn: "2026-12-01" } }),
    });
    const result = plan(stays, { airbnbCandidates: [existing] });
    // Nothing else to change (code matches, dates match, booked-on already set, no listing) —
    // a true no-op skip.
    expect(result.airbnbSkip).toHaveLength(1);
    expect(result.airbnbEnrich).toHaveLength(0);
  });

  it("resolves a matched needs_review row to confirmed when dates agree (statusFixed)", () => {
    const stays = validate([stayInput()]);
    const existing = airbnbCandidate({ id: 77, externalReservationCode: "HM00000001", reservationStatus: "needs_review" });
    const result = plan(stays, { airbnbCandidates: [existing] });
    expect(result.airbnbEnrich).toHaveLength(1);
    expect(result.airbnbEnrich[0].statusFixed).toBe(true);
    expect(result.airbnbEnrich[0].data.reservationStatus).toBe("confirmed");
  });

  it("never resolves needs_review when the dates disagree (mismatch blocks the status fix)", () => {
    const stays = validate([stayInput()]);
    const existing = airbnbCandidate({
      id: 77,
      externalReservationCode: "HM00000001",
      reservationStatus: "needs_review",
      checkInDate: new Date("2026-12-20T00:00:00Z"),
      checkOutDate: new Date("2026-12-21T00:00:00Z"),
    });
    const result = plan(stays, { airbnbCandidates: [existing] });
    const item = result.airbnbEnrich[0];
    expect(item).toBeDefined();
    expect(item.statusFixed).toBe(false);
    expect(item.data).not.toHaveProperty("reservationStatus");
  });

  it("never touches a cancelled row — reports it, writes nothing", () => {
    const stays = validate([stayInput()]);
    const existing = airbnbCandidate({ id: 77, externalReservationCode: "HM00000001", reservationStatus: "cancelled" });
    const result = plan(stays, { airbnbCandidates: [existing] });
    expect(result.airbnbEnrich).toHaveLength(0);
    expect(result.airbnbSkip).toHaveLength(1);
    expect(result.airbnbSkip[0]).toMatchObject({ existingId: 77, existingStatus: "cancelled", cancelledExisting: true });
  });

  it("skip: idempotent re-run with an already-fully-enriched row plans nothing", () => {
    const stays = validate([stayInput({ listing: undefined, bookingDate: undefined })]);
    const existing = airbnbCandidate({ id: 77, externalReservationCode: "HM00000001" });
    const result = plan(stays, { airbnbCandidates: [existing] });
    expect(result.airbnbCreate).toHaveLength(0);
    expect(result.airbnbEnrich).toHaveLength(0);
    expect(result.airbnbSkip).toHaveLength(1);
    expect(result.airbnbSkip[0].existingStatus).toBe("confirmed");
  });

  it("a code that matches two existing rows is a conflict, never written", () => {
    const stays = validate([stayInput()]);
    const result = plan(stays, {
      airbnbCandidates: [
        airbnbCandidate({ id: 1, externalReservationCode: "HM00000001" }),
        airbnbCandidate({ id: 2, externalReservationCode: "HM00000001" }),
      ],
    });
    expect(result.airbnbConflict).toHaveLength(1);
    expect(result.airbnbConflict[0].candidateIds.sort()).toEqual([1, 2]);
  });

  it("two input stays resolving to the same existing row are both flagged conflict", () => {
    const stays = validate([
      stayInput({ confirmationCode: "HM00000001" }),
      stayInput({ confirmationCode: "HM00000002", startDate: "2026-12-08", endDate: "2026-12-09" }),
    ]);
    const existing = airbnbCandidate({ id: 77, externalReservationCode: null });
    const result = plan(stays, { airbnbCandidates: [existing] });
    expect(result.airbnbConflict).toHaveLength(2);
    expect(result.airbnbEnrich).toHaveLength(0);
  });
});

function bookingRow(overrides: Partial<PayrollBackfillBookingRow> = {}): PayrollBackfillBookingRow {
  return {
    id: 900,
    propertyId: 10,
    guestName: "Guest A",
    guestEmail: "guesta@example.test",
    guestPhone: "+639000000000",
    guests: 2,
    checkIn: new Date("2026-11-23T00:00:00Z"),
    checkOut: new Date("2026-11-25T00:00:00Z"),
    status: "confirmed",
    hasGuestStay: false,
    ...overrides,
  };
}

describe("planPayrollBackfill — direct HIL bookings", () => {
  it("an explicit 'Booking #<n>' item with no GuestStay plans a directBookingCreate via planGuestStayFromBooking", () => {
    const stays = validate([stayInput({ confirmationCode: "Booking #900", propertySlug: undefined })]);
    const row = bookingRow();
    const result = plan(stays, { bookingLookup: new Map([[900, row]]), missingDirectBookingCandidates: [] });
    expect(result.directBookingCreate).toHaveLength(1);
    expect(result.directBookingCreate[0]).toMatchObject({ bookingId: 900, data: { sourceChannel: "hil", bookingId: 900 } });
  });

  it("an explicit item whose Booking already has a GuestStay is skipped, not created", () => {
    const stays = validate([stayInput({ confirmationCode: "Booking #900", propertySlug: undefined })]);
    const row = bookingRow({ hasGuestStay: true });
    const result = plan(stays, { bookingLookup: new Map([[900, row]]) });
    expect(result.directBookingCreate).toHaveLength(0);
    expect(result.directBookingSkip).toEqual([{ bookingId: 900 }]);
  });

  it("an explicit item for a Booking that does not exist is reported invalid", () => {
    const stays = validate([stayInput({ confirmationCode: "Booking #999", propertySlug: undefined })]);
    const result = plan(stays, { bookingLookup: new Map() });
    expect(result.directBookingInvalid).toHaveLength(1);
    expect(result.directBookingInvalid[0]).toMatchObject({ bookingId: 999, reason: expect.stringMatching(/not found/i) });
  });

  it("an explicit item for a Booking that is not pending/confirmed is reported invalid", () => {
    const stays = validate([stayInput({ confirmationCode: "Booking #900", propertySlug: undefined })]);
    const row = bookingRow({ status: "cancelled" });
    const result = plan(stays, { bookingLookup: new Map([[900, row]]) });
    expect(result.directBookingInvalid).toHaveLength(1);
    expect(result.directBookingInvalid[0].reason).toMatch(/cancelled/i);
  });

  it("includeMissingDirectBookings sweep creates a projection for each missing booking", () => {
    const result = plan([], {
      missingDirectBookingCandidates: [{ bookingId: 901, booking: toBookingForGuestStay(bookingRow({ id: 901 })) }],
    });
    expect(result.directBookingCreate).toEqual([
      expect.objectContaining({ bookingId: 901, data: expect.objectContaining({ bookingId: 901 }) }),
    ]);
  });

  it("never double-counts a booking present in both an explicit item and the sweep list", () => {
    const stays = validate([stayInput({ confirmationCode: "Booking #900", propertySlug: undefined })]);
    const row = bookingRow();
    const result = plan(stays, {
      bookingLookup: new Map([[900, row]]),
      missingDirectBookingCandidates: [{ bookingId: 900, booking: toBookingForGuestStay(row) }],
    });
    expect(result.directBookingCreate).toHaveLength(1);
  });

  it("includeMissingDirectBookings: false means the sweep list (already empty per the caller) contributes nothing", () => {
    const result = plan([], { missingDirectBookingCandidates: [], includeMissingDirectBookings: false });
    expect(result.directBookingCreate).toHaveLength(0);
  });
});

function toBookingForGuestStay(row: PayrollBackfillBookingRow): BookingForGuestStay {
  const { hasGuestStay: _omit, ...rest } = row;
  void _omit;
  return rest;
}
