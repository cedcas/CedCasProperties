import { describe, expect, it } from "vitest";
import {
  buildBookingDate,
  buildConfirmationCode,
  buildGuestName,
  buildListing,
  buildPayrollRowsByRun,
  buildPayrollRowsForRun,
  isEligibleForPayroll,
  runKeysTouchedByStays,
  type PayrollSourceStay,
} from "../row-builder";

const utc = (s: string) => new Date(s);

function hilStay(overrides: Partial<PayrollSourceStay> = {}): PayrollSourceStay {
  return {
    id: 1,
    createdAt: utc("2027-01-01T00:00:00Z"),
    sourceChannel: "hil",
    checkInDate: utc("2027-01-05T00:00:00Z"),
    checkOutDate: utc("2027-01-08T00:00:00Z"),
    guestFirstName: "Guest",
    guestLastName: "A",
    externalReservationCode: null,
    fieldProvenance: null,
    property: { name: "Cozy 1BR Haven | Solar Power•Netflix•Wi-Fi•5 Pax", slug: "cozy-1-bedroom" },
    booking: { id: 144, guestName: "Guest A", createdAt: utc("2026-12-20T03:00:00Z") },
    externalCalendarEvent: null,
    ...overrides,
  };
}

function airbnbStay(overrides: Partial<PayrollSourceStay> = {}): PayrollSourceStay {
  return {
    id: 2,
    createdAt: utc("2027-01-01T00:00:00Z"),
    sourceChannel: "airbnb",
    checkInDate: utc("2027-01-05T00:00:00Z"),
    checkOutDate: utc("2027-01-08T00:00:00Z"),
    guestFirstName: null,
    guestLastName: null,
    externalReservationCode: "HM00000001",
    fieldProvenance: null,
    property: { name: "Mickey in Lipa | Family Staycation | Sleeps 7", slug: "mickey-in-lipa--family-staycation--sleeps-7" },
    booking: null,
    externalCalendarEvent: { firstSeenAt: utc("2026-12-18T09:00:00Z") },
    ...overrides,
  };
}

describe("buildConfirmationCode", () => {
  it("formats a HIL booking as 'Booking #<n>'", () => {
    expect(buildConfirmationCode(hilStay())).toBe("Booking #144");
  });

  it("uses the stored Airbnb code verbatim", () => {
    expect(buildConfirmationCode(airbnbStay())).toBe("HM00000001");
  });

  it("is empty when neither a booking nor a code is known (e.g. an un-enriched manual stay)", () => {
    expect(buildConfirmationCode(airbnbStay({ externalReservationCode: null }))).toBe("");
  });
});

describe("buildBookingDate", () => {
  it("HIL: Booking.createdAt", () => {
    const stay = hilStay();
    expect(buildBookingDate(stay)).toEqual(stay.booking!.createdAt);
  });

  it("Airbnb (iCal-sourced): ExternalCalendarEvent.firstSeenAt — the sync-detection date, not a true 'booked on' date", () => {
    const stay = airbnbStay();
    expect(buildBookingDate(stay)).toEqual(stay.externalCalendarEvent!.firstSeenAt);
  });

  it("manual stay with neither relation: falls back to GuestStay.createdAt", () => {
    const stay = airbnbStay({ externalCalendarEvent: null, createdAt: utc("2026-11-01T00:00:00Z") });
    expect(buildBookingDate(stay)).toEqual(utc("2026-11-01T00:00:00Z"));
  });

  it("Airbnb: the __payroll.bookedOn provenance sidecar takes priority over firstSeenAt (DEC-050 follow-up)", () => {
    const stay = airbnbStay({
      fieldProvenance: JSON.stringify({ __payroll: { bookedOn: "2026-12-06" } }),
    });
    expect(buildBookingDate(stay)).toEqual(utc("2026-12-06T00:00:00Z"));
  });

  it("a HIL stay always keeps Booking.createdAt even if a __payroll sidecar were somehow present", () => {
    const stay = hilStay({
      fieldProvenance: JSON.stringify({ __payroll: { bookedOn: "2026-12-06" } }),
    });
    expect(buildBookingDate(stay)).toEqual(stay.booking!.createdAt);
  });
});

describe("buildListing", () => {
  it("a HIL direct stay always keeps Property.name, regardless of channel-like fields", () => {
    const stay = hilStay({ property: { name: "Cozy 1BR Haven", slug: "cozy-1-bedroom" } });
    expect(buildListing(stay)).toBe("Cozy 1BR Haven");
  });

  it("an Airbnb stay with no listingTitle sidecar falls back to the per-slug Airbnb title map", () => {
    const stay = airbnbStay({ property: { name: "Internal Unit Name", slug: "spacious-2-bedroom" } });
    expect(buildListing(stay)).toBe("Spacious 2BR Getaway | Netflix•Wi-Fi•9Pax•Parking");
  });

  it("an Airbnb stay on an unmapped slug falls back to Property.name", () => {
    const stay = airbnbStay({ property: { name: "Some Future Listing", slug: "some-future-listing" } });
    expect(buildListing(stay)).toBe("Some Future Listing");
  });

  it("the __payroll.listingTitle sidecar beats the per-slug title map", () => {
    const stay = airbnbStay({
      property: { name: "Internal Unit Name", slug: "spacious-2-bedroom" },
      fieldProvenance: JSON.stringify({ __payroll: { listingTitle: "Owner's Exact Sheet Title" } }),
    });
    expect(buildListing(stay)).toBe("Owner's Exact Sheet Title");
  });

  it("a manual stay with an externalReservationCode and no booking is treated as Airbnb-channel", () => {
    const stay = airbnbStay({
      sourceChannel: "manual",
      externalReservationCode: "HM00000002",
      property: { name: "Internal Unit Name", slug: "cozy-1-bedroom" },
    });
    expect(buildListing(stay)).toBe("Cozy 1BR Haven | Solar Power•Netflix•Wi-Fi•5 Pax");
  });

  it("a manual stay with no externalReservationCode is not Airbnb-channel — keeps Property.name", () => {
    const stay = airbnbStay({
      sourceChannel: "manual",
      externalReservationCode: null,
      property: { name: "Internal Unit Name", slug: "cozy-1-bedroom" },
    });
    expect(buildListing(stay)).toBe("Internal Unit Name");
  });
});

describe("buildGuestName", () => {
  it("HIL: the Booking's own guestName string, not a re-split/joined version", () => {
    expect(buildGuestName(hilStay({ booking: { id: 1, guestName: "Guest  A  Extra", createdAt: utc("2027-01-01T00:00:00Z") } }))).toBe(
      "Guest  A  Extra"
    );
  });

  it("Airbnb: joins guestFirstName/guestLastName", () => {
    expect(buildGuestName(airbnbStay({ guestFirstName: "Guest", guestLastName: "B" }))).toBe("Guest B");
  });

  it("is empty when no guest identity is known at all", () => {
    expect(buildGuestName(airbnbStay())).toBe("");
  });
});

describe("isEligibleForPayroll", () => {
  const base = {
    reservationStatus: "confirmed",
    mergedIntoStayId: null,
    checkInDate: utc("2027-01-05T00:00:00Z"),
    checkOutDate: utc("2027-01-08T00:00:00Z"),
    propertySlug: "cozy-1-bedroom",
  };

  it("confirmed and completed are included", () => {
    expect(isEligibleForPayroll(base)).toBe(true);
    expect(isEligibleForPayroll({ ...base, reservationStatus: "completed" })).toBe(true);
  });

  it("cancelled and needs_review are excluded", () => {
    expect(isEligibleForPayroll({ ...base, reservationStatus: "cancelled" })).toBe(false);
    expect(isEligibleForPayroll({ ...base, reservationStatus: "needs_review" })).toBe(false);
  });

  it("a merged-away stay is excluded regardless of its own status", () => {
    expect(isEligibleForPayroll({ ...base, mergedIntoStayId: 99 })).toBe(false);
  });

  it("missing dates are excluded", () => {
    expect(isEligibleForPayroll({ ...base, checkInDate: null })).toBe(false);
    expect(isEligibleForPayroll({ ...base, checkOutDate: null })).toBe(false);
  });

  it("an unrecognized listing slug outside B34/B38 is excluded", () => {
    expect(isEligibleForPayroll({ ...base, propertySlug: "some-future-listing" })).toBe(false);
  });

  it("a confirmed manual stay is included exactly like any other confirmed stay", () => {
    expect(isEligibleForPayroll({ ...base, propertySlug: "mickey-in-lipa--family-house--sleeps-11" })).toBe(true);
  });
});

describe("buildPayrollRowsByRun / buildPayrollRowsForRun", () => {
  it("never counts a stay twice — a non-split stay appears in exactly one run", () => {
    const stay = hilStay({ checkInDate: utc("2027-01-05T00:00:00Z"), checkOutDate: utc("2027-01-08T00:00:00Z") });
    const byRun = buildPayrollRowsByRun([stay]);
    expect([...byRun.keys()]).toEqual(["2027-01-H1"]);
    expect(byRun.get("2027-01-H1")).toHaveLength(1);
  });

  it("a split stay appears once per touched run, each with the run's own night count, full start/end dates", () => {
    const stay = hilStay({ id: 9, checkInDate: utc("2027-01-01T00:00:00Z"), checkOutDate: utc("2027-01-17T00:00:00Z") });
    const byRun = buildPayrollRowsByRun([stay]);
    expect([...byRun.keys()].sort()).toEqual(["2027-01-H1", "2027-01-H2"]);
    const h1 = byRun.get("2027-01-H1")![0];
    const h2 = byRun.get("2027-01-H2")![0];
    expect(h1.nights).toBe(15);
    expect(h2.nights).toBe(1);
    expect(h1.startDate).toEqual(utc("2027-01-01T00:00:00Z"));
    expect(h1.endDate).toEqual(utc("2027-01-17T00:00:00Z"));
    expect(h2.startDate).toEqual(h1.startDate);
    expect(h2.endDate).toEqual(h1.endDate);
  });

  it("sorts rows within a run by start date, then listing, then guest, deterministically", () => {
    const stayLate = hilStay({ id: 1, checkInDate: utc("2027-01-10T00:00:00Z"), checkOutDate: utc("2027-01-12T00:00:00Z"), property: { name: "Z Listing", slug: "cozy-1-bedroom" } });
    const stayEarly = hilStay({ id: 2, checkInDate: utc("2027-01-02T00:00:00Z"), checkOutDate: utc("2027-01-04T00:00:00Z"), property: { name: "A Listing", slug: "cozy-1-bedroom" } });
    const rows = buildPayrollRowsForRun([stayLate, stayEarly], "2027-01-H1");
    expect(rows.map((r) => r.guestStayId)).toEqual([2, 1]);
  });

  it("runKeysTouchedByStays returns every run a set of stays touches, long or short", () => {
    const short = hilStay({ id: 1, checkInDate: utc("2027-01-05T00:00:00Z"), checkOutDate: utc("2027-01-07T00:00:00Z") });
    const long = hilStay({ id: 2, checkInDate: utc("2026-11-18T00:00:00Z"), checkOutDate: utc("2026-12-24T00:00:00Z") });
    expect(runKeysTouchedByStays([short, long]).sort()).toEqual(["2026-11-H2", "2026-12-H1", "2026-12-H2", "2027-01-H1"]);
  });

  it("buildPayrollRowsForRun returns [] for a run nothing touches", () => {
    const stay = hilStay();
    expect(buildPayrollRowsForRun([stay], "2099-01-H1")).toEqual([]);
  });
});
