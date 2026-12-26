import { describe, expect, it } from "vitest";
import {
  computeDataCompleteness,
  computeOccupancyStatus,
  parseFieldProvenance,
  planGuestStayFromBooking,
  reservationStatusFromBookingStatus,
  serializeFieldProvenance,
  stayCheckInInstant,
  stayCheckOutInstant,
  stayNights,
  type GuestStayOccupancyInput,
} from "../guest-stay";

const utc = (s: string) => new Date(s);

function stay(overrides: Partial<GuestStayOccupancyInput> = {}): GuestStayOccupancyInput {
  return {
    reservationStatus: "confirmed",
    checkInDate: utc("2026-12-20T00:00:00Z"),
    checkOutDate: utc("2026-12-23T00:00:00Z"),
    actualCheckInAt: null,
    actualCheckOutAt: null,
    mergedIntoStayId: null,
    ...overrides,
  };
}

describe("computeOccupancyStatus", () => {
  it("upcoming: today before check-in", () => {
    expect(computeOccupancyStatus(stay(), utc("2026-12-18T00:00:00Z"))).toBe("upcoming");
  });

  it("arriving_today: today == check-in", () => {
    expect(computeOccupancyStatus(stay(), utc("2026-12-20T00:00:00Z"))).toBe("arriving_today");
  });

  it("in_house: today strictly between check-in and check-out", () => {
    expect(computeOccupancyStatus(stay(), utc("2026-12-21T00:00:00Z"))).toBe("in_house");
  });

  it("departing_today: today == check-out", () => {
    expect(computeOccupancyStatus(stay(), utc("2026-12-23T00:00:00Z"))).toBe("departing_today");
  });

  it("completed: today after check-out", () => {
    expect(computeOccupancyStatus(stay(), utc("2026-12-30T00:00:00Z"))).toBe("completed");
  });

  it("needs_review is never reported as occupied — always vacant", () => {
    expect(computeOccupancyStatus(stay({ reservationStatus: "needs_review" }), utc("2026-12-21T00:00:00Z"))).toBe(
      "vacant"
    );
  });

  it("cancelled is always vacant, regardless of dates", () => {
    expect(computeOccupancyStatus(stay({ reservationStatus: "cancelled" }), utc("2026-12-21T00:00:00Z"))).toBe(
      "vacant"
    );
  });

  it("a merged-away stay is always vacant, even if otherwise confirmed and in-range", () => {
    expect(computeOccupancyStatus(stay({ mergedIntoStayId: 99 }), utc("2026-12-21T00:00:00Z"))).toBe("vacant");
  });

  it("missing dates on an otherwise-confirmed stay is vacant", () => {
    expect(computeOccupancyStatus(stay({ checkInDate: null }), utc("2026-12-21T00:00:00Z"))).toBe("vacant");
  });

  it("actualCheckInAt set (no checkout yet) reports in_house even after the calendar checkout date", () => {
    expect(
      computeOccupancyStatus(stay({ actualCheckInAt: utc("2026-12-20T06:00:00Z") }), utc("2026-12-30T00:00:00Z"))
    ).toBe("in_house");
  });

  it("actualCheckOutAt set reports completed even before the calendar checkout date", () => {
    expect(
      computeOccupancyStatus(
        stay({ actualCheckInAt: utc("2026-12-20T06:00:00Z"), actualCheckOutAt: utc("2026-12-21T04:00:00Z") }),
        utc("2026-12-21T00:00:00Z")
      )
    ).toBe("completed");
  });
});

describe("stayNights", () => {
  it("computes nights between check-in and check-out", () => {
    expect(stayNights({ checkInDate: utc("2026-12-20T00:00:00Z"), checkOutDate: utc("2026-12-23T00:00:00Z") })).toBe(3);
  });

  it("returns null when either date is missing", () => {
    expect(stayNights({ checkInDate: null, checkOutDate: utc("2026-12-23T00:00:00Z") })).toBeNull();
    expect(stayNights({ checkInDate: utc("2026-12-20T00:00:00Z"), checkOutDate: null })).toBeNull();
  });
});

describe("stayCheckInInstant / stayCheckOutInstant", () => {
  it("resolves B34's 2 PM Manila check-in instant for a B34 slug", () => {
    const instant = stayCheckInInstant({ checkInDate: utc("2026-12-26T00:00:00Z") }, "cozy-1-bedroom");
    expect(instant?.toISOString()).toBe("2026-12-26T06:00:00.000Z");
  });

  it("resolves B38's 3 PM Manila check-in instant for a Mickey slug", () => {
    const instant = stayCheckInInstant(
      { checkInDate: utc("2026-12-26T00:00:00Z") },
      "mickey-in-lipa--family-house--sleeps-11"
    );
    expect(instant?.toISOString()).toBe("2026-12-26T07:00:00.000Z");
  });

  it("returns null for an unknown slug", () => {
    expect(stayCheckInInstant({ checkInDate: utc("2026-12-26T00:00:00Z") }, "unknown-slug")).toBeNull();
  });

  it("checkout instant is the same for both houses", () => {
    expect(stayCheckOutInstant({ checkOutDate: utc("2026-12-26T00:00:00Z") })?.toISOString()).toBe(
      "2026-12-26T04:00:00.000Z"
    );
  });
});

describe("computeDataCompleteness", () => {
  it("complete when every contact field is present", () => {
    expect(
      computeDataCompleteness({
        guestFirstName: "Jane",
        guestLastName: "Doe",
        guestPhone: "+639000000000",
        guestEmail: "jane@example.test",
        guestCount: 2,
      })
    ).toBe("complete");
  });

  it("minimal when nothing is present", () => {
    expect(
      computeDataCompleteness({
        guestFirstName: null,
        guestLastName: null,
        guestPhone: null,
        guestEmail: null,
        guestCount: null,
      })
    ).toBe("minimal");
  });

  it("partial when some but not all fields are present", () => {
    expect(
      computeDataCompleteness({
        guestFirstName: "Jane",
        guestLastName: null,
        guestPhone: null,
        guestEmail: null,
        guestCount: null,
      })
    ).toBe("partial");
  });
});

describe("reservationStatusFromBookingStatus", () => {
  it("maps pending/confirmed to confirmed", () => {
    expect(reservationStatusFromBookingStatus("pending")).toBe("confirmed");
    expect(reservationStatusFromBookingStatus("confirmed")).toBe("confirmed");
  });

  it("maps cancelled/declined/expired to cancelled", () => {
    expect(reservationStatusFromBookingStatus("cancelled")).toBe("cancelled");
    expect(reservationStatusFromBookingStatus("declined")).toBe("cancelled");
    expect(reservationStatusFromBookingStatus("expired")).toBe("cancelled");
  });

  it("maps requested/approved (no dates held yet) to needs_review", () => {
    expect(reservationStatusFromBookingStatus("requested")).toBe("needs_review");
    expect(reservationStatusFromBookingStatus("approved")).toBe("needs_review");
  });
});

describe("parseFieldProvenance / serializeFieldProvenance", () => {
  it("round-trips a provenance map", () => {
    const map = { guestPhone: { source: "manual" as const, verified: true, verifiedBy: 1 } };
    expect(parseFieldProvenance(serializeFieldProvenance(map))).toEqual(map);
  });

  it("treats null/malformed JSON as an empty map rather than throwing", () => {
    expect(parseFieldProvenance(null)).toEqual({});
    expect(parseFieldProvenance("{not json")).toEqual({});
    expect(parseFieldProvenance("[1,2,3]")).toEqual({});
  });
});

const BASE_BOOKING = {
  id: 42,
  propertyId: 7,
  guestName: "Jane Doe",
  guestEmail: "jane@example.test",
  guestPhone: "+639000000000",
  guests: 3,
  checkIn: utc("2026-12-20T00:00:00Z"),
  checkOut: utc("2026-12-23T00:00:00Z"),
  status: "confirmed",
};

describe("planGuestStayFromBooking", () => {
  it("splits the guest name and copies contact fields when there is no existing stay", () => {
    const payload = planGuestStayFromBooking(BASE_BOOKING, null, utc("2026-12-01T00:00:00Z"));
    expect(payload.guestFirstName).toBe("Jane");
    expect(payload.guestLastName).toBe("Doe");
    expect(payload.guestPhone).toBe("+639000000000");
    expect(payload.guestEmail).toBe("jane@example.test");
    expect(payload.guestCount).toBe(3);
    expect(payload.sourceChannel).toBe("hil");
    expect(payload.bookingId).toBe(42);
    expect(payload.reservationStatus).toBe("confirmed");
    expect(payload.dataCompletenessStatus).toBe("complete");
    expect(payload.checkInDate.toISOString()).toBe("2026-12-20T00:00:00.000Z");
    expect(payload.checkOutDate.toISOString()).toBe("2026-12-23T00:00:00.000Z");
  });

  it("handles a single-word guest name (no last name)", () => {
    const payload = planGuestStayFromBooking({ ...BASE_BOOKING, guestName: "Madonna" }, null);
    expect(payload.guestFirstName).toBe("Madonna");
    expect(payload.guestLastName).toBeNull();
  });

  it("never overwrites a manually-verified field with the fresh Booking value", () => {
    const existing = {
      guestFirstName: "Corrected",
      guestLastName: "Name",
      guestPhone: "+639111111111",
      guestEmail: "jane@example.test",
      guestCount: 3,
      fieldProvenance: JSON.stringify({
        guestFirstName: { source: "manual", verified: true },
        guestPhone: { source: "manual", verified: true },
      }),
    };
    const payload = planGuestStayFromBooking(BASE_BOOKING, existing);
    // Verified fields keep the existing (manually-corrected) value...
    expect(payload.guestFirstName).toBe("Corrected");
    expect(payload.guestPhone).toBe("+639111111111");
    // ...but an unverified field still syncs fresh from the Booking.
    expect(payload.guestLastName).toBe("Doe");
    expect(payload.guestEmail).toBe("jane@example.test");

    const provenance = parseFieldProvenance(payload.fieldProvenance);
    expect(provenance.guestFirstName).toEqual({ source: "manual", verified: true });
    expect(provenance.guestPhone).toEqual({ source: "manual", verified: true });
    expect(provenance.guestLastName).toEqual({ source: "hil_booking", verified: false });
  });

  it("maps a cancelled booking to a cancelled reservationStatus", () => {
    const payload = planGuestStayFromBooking({ ...BASE_BOOKING, status: "cancelled" }, null);
    expect(payload.reservationStatus).toBe("cancelled");
  });
});
