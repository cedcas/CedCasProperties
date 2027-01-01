import { describe, expect, it } from "vitest";
import {
  ARRIVAL_DEPARTURE_WINDOW_DAYS,
  CREDENTIAL_GRACE_PERIOD_HOURS,
  GUEST_STAY_VIEWS,
  GuestStayAdminError,
  canAssignCredential,
  credentialValidityEnd,
  effectiveCredentialStatus,
  filterGuestStays,
  matchesGuestStayView,
  planAdminGuestDetailsUpdate,
  planManualGuestStayCreate,
  planMergeGuestStay,
  planResolveNeedsReview,
  resolveGuestStaysPage,
  validateCredentialRef,
  validateMerge,
  type GuestStayFilterRow,
} from "../guest-stay-admin";
import { serializeFieldProvenance } from "../guest-stay";

const utc = (s: string) => new Date(s);

// ── Synthetic fixtures only — no real guest names/phones (spec §9). ────────
function row(overrides: Partial<GuestStayFilterRow> = {}): GuestStayFilterRow {
  return {
    reservationStatus: "confirmed",
    checkInDate: utc("2026-12-20T00:00:00Z"),
    checkOutDate: utc("2026-12-23T00:00:00Z"),
    actualCheckInAt: null,
    actualCheckOutAt: null,
    mergedIntoStayId: null,
    propertySlug: "cozy-1-bedroom", // B34
    sourceChannel: "hil",
    dataCompletenessStatus: "complete",
    ...overrides,
  };
}

const TODAY = utc("2026-12-20T00:00:00Z"); // == checkIn in the default fixture → arriving_today

describe("resolveGuestStaysPage", () => {
  it("defaults to page 1 when no page param is given", () => {
    expect(resolveGuestStaysPage(undefined, 52, 50)).toBe(1);
  });

  it("paginates a normal in-range page", () => {
    expect(resolveGuestStaysPage("2", 52, 50)).toBe(2);
  });

  it("clamps a fractional page number down to a whole page (truncates, doesn't round)", () => {
    expect(resolveGuestStaysPage("1.9", 150, 50)).toBe(1);
  });

  it("falls back to page 1 for a non-numeric value", () => {
    expect(resolveGuestStaysPage("not-a-number", 52, 50)).toBe(1);
  });

  it("falls back to page 1 for zero or negative values", () => {
    expect(resolveGuestStaysPage("0", 52, 50)).toBe(1);
    expect(resolveGuestStaysPage("-3", 52, 50)).toBe(1);
  });

  it("clamps an out-of-range page number down to the last valid page", () => {
    expect(resolveGuestStaysPage("999", 52, 50)).toBe(2);
  });

  it("is always page 1 when there are no rows at all", () => {
    expect(resolveGuestStaysPage("5", 0, 50)).toBe(1);
    expect(resolveGuestStaysPage(undefined, 0, 50)).toBe(1);
  });

  it("a total that divides evenly into pageSize has no trailing empty page", () => {
    expect(resolveGuestStaysPage("2", 100, 50)).toBe(2);
    expect(resolveGuestStaysPage("3", 100, 50)).toBe(2); // clamped — page 3 would be empty
  });
});

describe("matchesGuestStayView", () => {
  it("upcoming_arrivals: confirmed + upcoming/arriving_today within the window", () => {
    const r = row({ checkInDate: utc("2026-12-25T00:00:00Z"), checkOutDate: utc("2026-12-27T00:00:00Z") });
    expect(matchesGuestStayView(r, "upcoming_arrivals", TODAY)).toBe(true);
  });

  it("upcoming_arrivals excludes a check-in beyond the window", () => {
    const farOut = new Date(TODAY.getTime() + (ARRIVAL_DEPARTURE_WINDOW_DAYS + 1) * 86_400_000);
    const r = row({ checkInDate: farOut, checkOutDate: new Date(farOut.getTime() + 2 * 86_400_000) });
    expect(matchesGuestStayView(r, "upcoming_arrivals", TODAY)).toBe(false);
  });

  it("upcoming_arrivals excludes needs_review and cancelled", () => {
    expect(matchesGuestStayView(row({ reservationStatus: "needs_review" }), "upcoming_arrivals", TODAY)).toBe(false);
    expect(matchesGuestStayView(row({ reservationStatus: "cancelled" }), "upcoming_arrivals", TODAY)).toBe(false);
  });

  it("current_stays: occupancy in_house only", () => {
    const r = row({ checkInDate: utc("2026-12-18T00:00:00Z"), checkOutDate: utc("2026-12-23T00:00:00Z") });
    expect(matchesGuestStayView(r, "current_stays", TODAY)).toBe(true);
    expect(matchesGuestStayView(row({ checkInDate: TODAY }), "current_stays", TODAY)).toBe(false); // arriving_today, not in_house
  });

  it("upcoming_departures: checkout within the window, not yet past", () => {
    const r = row({ checkInDate: utc("2026-12-18T00:00:00Z"), checkOutDate: utc("2026-12-22T00:00:00Z") });
    expect(matchesGuestStayView(r, "upcoming_departures", TODAY)).toBe(true);
    expect(matchesGuestStayView(row({ checkOutDate: utc("2026-12-01T00:00:00Z"), checkInDate: utc("2026-11-28T00:00:00Z") }), "upcoming_departures", TODAY)).toBe(false);
  });

  it("completed_stays: occupancy completed", () => {
    const r = row({ checkInDate: utc("2026-12-01T00:00:00Z"), checkOutDate: utc("2026-12-05T00:00:00Z") });
    expect(matchesGuestStayView(r, "completed_stays", TODAY)).toBe(true);
  });

  it("cancelled_stays: reservationStatus cancelled regardless of dates", () => {
    expect(matchesGuestStayView(row({ reservationStatus: "cancelled" }), "cancelled_stays", TODAY)).toBe(true);
    expect(matchesGuestStayView(row({ reservationStatus: "confirmed" }), "cancelled_stays", TODAY)).toBe(false);
  });

  it("incomplete_records: anything not 'complete'", () => {
    expect(matchesGuestStayView(row({ dataCompletenessStatus: "partial" }), "incomplete_records", TODAY)).toBe(true);
    expect(matchesGuestStayView(row({ dataCompletenessStatus: "minimal" }), "incomplete_records", TODAY)).toBe(true);
    expect(matchesGuestStayView(row({ dataCompletenessStatus: "complete" }), "incomplete_records", TODAY)).toBe(false);
  });

  it("needs_review: reservationStatus needs_review", () => {
    expect(matchesGuestStayView(row({ reservationStatus: "needs_review" }), "needs_review", TODAY)).toBe(true);
    expect(matchesGuestStayView(row({ reservationStatus: "confirmed" }), "needs_review", TODAY)).toBe(false);
  });
});

describe("filterGuestStays — seeded mixed-status dataset against the 7 views", () => {
  const dataset: GuestStayFilterRow[] = [
    row({ reservationStatus: "confirmed", checkInDate: utc("2026-12-25T00:00:00Z"), checkOutDate: utc("2026-12-27T00:00:00Z") }), // upcoming arrival
    row({ reservationStatus: "confirmed", checkInDate: utc("2026-12-18T00:00:00Z"), checkOutDate: utc("2026-12-23T00:00:00Z") }), // in house + upcoming departure
    row({ reservationStatus: "confirmed", checkInDate: utc("2026-12-01T00:00:00Z"), checkOutDate: utc("2026-12-05T00:00:00Z") }), // completed
    row({ reservationStatus: "cancelled" }), // cancelled
    row({ reservationStatus: "needs_review" }), // needs review
    row({ dataCompletenessStatus: "minimal" }), // incomplete
    row({ mergedIntoStayId: 999, reservationStatus: "cancelled" }), // merged-away, counts in cancelled only
  ];

  for (const view of GUEST_STAY_VIEWS) {
    it(`"${view}" excludes merged-away rows except cancelled_stays`, () => {
      const result = filterGuestStays(dataset, { view }, TODAY);
      const mergedIncluded = result.some((r) => r.mergedIntoStayId !== null);
      expect(mergedIncluded).toBe(view === "cancelled_stays");
    });
  }

  it("cancelled_stays includes both the plain-cancelled and the merged-away row", () => {
    const result = filterGuestStays(dataset, { view: "cancelled_stays" }, TODAY);
    expect(result.length).toBe(2);
  });

  it("house filter narrows to B34 slugs only", () => {
    const mixed = [row({ propertySlug: "cozy-1-bedroom" }), row({ propertySlug: "mickey-in-lipa--family-staycation--sleeps-7" })];
    expect(filterGuestStays(mixed, { house: "B34" }, TODAY)).toHaveLength(1);
    expect(filterGuestStays(mixed, { house: "B38" }, TODAY)).toHaveLength(1);
  });

  it("channel filter", () => {
    const mixed = [row({ sourceChannel: "hil" }), row({ sourceChannel: "airbnb" }), row({ sourceChannel: "manual" })];
    expect(filterGuestStays(mixed, { channel: "airbnb" }, TODAY)).toHaveLength(1);
  });

  it("reservationStatus filter layers on top of a view", () => {
    expect(filterGuestStays(dataset, { reservationStatus: "cancelled" }, TODAY).length).toBeGreaterThan(0);
  });

  it("date range filter (checkInDate inclusive bounds)", () => {
    const mixed = [row({ checkInDate: utc("2026-12-10T00:00:00Z") }), row({ checkInDate: utc("2026-12-30T00:00:00Z") })];
    const result = filterGuestStays(mixed, { dateFrom: utc("2026-12-01T00:00:00Z"), dateTo: utc("2026-12-15T00:00:00Z") }, TODAY);
    expect(result).toHaveLength(1);
  });

  it("with no view requested, merged-away rows are still excluded by default", () => {
    const result = filterGuestStays(dataset, {}, TODAY);
    expect(result.some((r) => r.mergedIntoStayId !== null)).toBe(false);
  });
});

describe("planAdminGuestDetailsUpdate", () => {
  const existing = {
    guestFirstName: null,
    guestLastName: null,
    guestPhone: null,
    guestEmail: null,
    guestCount: null,
    externalReservationCode: null,
    fieldProvenance: null,
  };

  it("writes admin-verified provenance for every field actually present in the input", () => {
    const now = utc("2026-12-20T09:00:00Z");
    const plan = planAdminGuestDetailsUpdate(existing, { guestFirstName: "Guest", guestPhone: "+639170000000" }, 7, now);
    expect(plan.guestFirstName).toBe("Guest");
    expect(plan.guestPhone).toBe("+639170000000");
    expect(plan.guestLastName).toBeNull();
    const prov = JSON.parse(plan.fieldProvenance);
    expect(prov.guestFirstName).toEqual({ source: "manual", verified: true, verifiedAt: now.toISOString(), verifiedBy: 7 });
    expect(prov.guestPhone.verified).toBe(true);
    expect(prov.guestLastName).toBeUndefined();
  });

  it("ignores any client-supplied fieldProvenance — the input type has no such field", () => {
    const plan = planAdminGuestDetailsUpdate(existing, { guestFirstName: "Guest" } as never, 1);
    const prov = JSON.parse(plan.fieldProvenance);
    expect(prov.guestFirstName.source).toBe("manual"); // always server-assigned, never client-controlled
  });

  it("recomputes dataCompletenessStatus", () => {
    const plan = planAdminGuestDetailsUpdate(
      existing,
      { guestFirstName: "Guest", guestLastName: "A", guestPhone: "1", guestEmail: "a@b.com", guestCount: 2 },
      1
    );
    expect(plan.dataCompletenessStatus).toBe("complete");
  });

  it("unverifyFields clears provenance for named fields", () => {
    const withProv = {
      ...existing,
      guestFirstName: "Guest",
      fieldProvenance: serializeFieldProvenance({ guestFirstName: { source: "manual", verified: true } }),
    };
    const plan = planAdminGuestDetailsUpdate(withProv, { unverifyFields: ["guestFirstName"] }, 1);
    const prov = JSON.parse(plan.fieldProvenance);
    expect(prov.guestFirstName).toBeUndefined();
  });

  it("rejects an invalid email and an out-of-range guest count", () => {
    expect(() => planAdminGuestDetailsUpdate(existing, { guestEmail: "not-an-email" }, 1)).toThrow(GuestStayAdminError);
    expect(() => planAdminGuestDetailsUpdate(existing, { guestCount: 0 }, 1)).toThrow(GuestStayAdminError);
    expect(() => planAdminGuestDetailsUpdate(existing, { guestCount: 51 }, 1)).toThrow(GuestStayAdminError);
  });
});

describe("planResolveNeedsReview", () => {
  const base = { sourceChannel: "airbnb", reservationStatus: "needs_review", needsReviewReason: "x", fieldProvenance: null, mergedIntoStayId: null };

  it("resolves to confirmed/cancelled and locks reservationStatus provenance", () => {
    const plan = planResolveNeedsReview(base, "confirmed", 3, utc("2026-12-20T00:00:00Z"));
    expect(plan.reservationStatus).toBe("confirmed");
    expect(plan.needsReviewReason).toBeNull();
    const prov = JSON.parse(plan.fieldProvenance);
    expect(prov.reservationStatus).toEqual({ source: "manual", verified: true, verifiedAt: "2026-12-20T00:00:00.000Z", verifiedBy: 3, resolvedStatus: "confirmed" });
  });

  it("rejects a HIL-channel stay — status comes from the Booking record", () => {
    expect(() => planResolveNeedsReview({ ...base, sourceChannel: "hil" }, "confirmed", 1)).toThrow(GuestStayAdminError);
  });

  it("rejects a stay that isn't actually needs_review", () => {
    expect(() => planResolveNeedsReview({ ...base, reservationStatus: "confirmed" }, "confirmed", 1)).toThrow(GuestStayAdminError);
  });

  it("rejects a merged-away stay", () => {
    expect(() => planResolveNeedsReview({ ...base, mergedIntoStayId: 5 }, "confirmed", 1)).toThrow(GuestStayAdminError);
  });
});

describe("validateMerge", () => {
  it("rejects self-merge", () => {
    expect(() => validateMerge({ id: 1, mergedIntoStayId: null }, { id: 1, mergedIntoStayId: null })).toThrow(GuestStayAdminError);
  });
  it("rejects an already-merged duplicate", () => {
    expect(() => validateMerge({ id: 1, mergedIntoStayId: 9 }, { id: 2, mergedIntoStayId: null })).toThrow(GuestStayAdminError);
  });
  it("rejects a survivor that was itself merged away (would create a cycle/chain)", () => {
    expect(() => validateMerge({ id: 1, mergedIntoStayId: null }, { id: 2, mergedIntoStayId: 3 })).toThrow(GuestStayAdminError);
  });
  it("allows a clean merge", () => {
    expect(() => validateMerge({ id: 1, mergedIntoStayId: null }, { id: 2, mergedIntoStayId: null })).not.toThrow();
  });
});

describe("planMergeGuestStay", () => {
  it("soft-cancels and points at the survivor, locking reservationStatus", () => {
    const plan = planMergeGuestStay({ fieldProvenance: null }, 42, 9, utc("2026-12-20T00:00:00Z"));
    expect(plan).toMatchObject({ reservationStatus: "cancelled", needsReviewReason: null, mergedIntoStayId: 42 });
    const prov = JSON.parse(plan.fieldProvenance);
    expect(prov.reservationStatus.verified).toBe(true);
  });
});

describe("planManualGuestStayCreate", () => {
  it("creates a manual stay with both source FKs null and admin-verified provenance", () => {
    const plan = planManualGuestStayCreate(
      { propertyId: 1, checkInDate: "2026-12-20", checkOutDate: "2026-12-22", guestFirstName: "Guest" },
      5,
      false,
      utc("2026-12-19T00:00:00Z")
    );
    expect(plan.sourceChannel).toBe("manual");
    expect(plan.bookingId).toBeNull();
    expect(plan.externalCalendarEventId).toBeNull();
    expect(plan.reservationStatus).toBe("confirmed");
    expect(plan.createdById).toBe(5);
    const prov = JSON.parse(plan.fieldProvenance);
    expect(prov.guestFirstName.verified).toBe(true);
  });

  it("defaults to confirmed, but an overlap always forces needs_review (never auto-merged)", () => {
    const plan = planManualGuestStayCreate({ propertyId: 1, checkInDate: "2026-12-20", checkOutDate: "2026-12-22" }, 1, true);
    expect(plan.reservationStatus).toBe("needs_review");
    expect(plan.needsReviewReason).toMatch(/duplicate/i);
  });

  it("rejects checkout <= checkin", () => {
    expect(() => planManualGuestStayCreate({ propertyId: 1, checkInDate: "2026-12-22", checkOutDate: "2026-12-20" }, 1, false)).toThrow(
      GuestStayAdminError
    );
    expect(() => planManualGuestStayCreate({ propertyId: 1, checkInDate: "2026-12-20", checkOutDate: "2026-12-20" }, 1, false)).toThrow(
      GuestStayAdminError
    );
  });

  it("rejects a missing/invalid property id", () => {
    expect(() => planManualGuestStayCreate({ propertyId: 0, checkInDate: "2026-12-20", checkOutDate: "2026-12-22" }, 1, false)).toThrow(
      GuestStayAdminError
    );
  });

  it("rejects an invalid guest count", () => {
    expect(() =>
      planManualGuestStayCreate({ propertyId: 1, checkInDate: "2026-12-20", checkOutDate: "2026-12-22", guestCount: 0 }, 1, false)
    ).toThrow(GuestStayAdminError);
  });
});

describe("credential assignment eligibility and expiry", () => {
  const checkOutDate = utc("2026-12-22T00:00:00Z");

  it("eligible only when confirmed, not merged, not checked out, within the checkout+grace window", () => {
    const within = new Date(credentialValidityEnd(checkOutDate).getTime() - 1000);
    expect(canAssignCredential({ reservationStatus: "confirmed", mergedIntoStayId: null, checkOutDate, actualCheckOutAt: null }, within)).toEqual({
      ok: true,
    });
  });

  it("rejects a merged-away stay", () => {
    expect(canAssignCredential({ reservationStatus: "confirmed", mergedIntoStayId: 1, checkOutDate, actualCheckOutAt: null }, new Date()).ok).toBe(
      false
    );
  });

  it("rejects a non-confirmed stay", () => {
    expect(
      canAssignCredential({ reservationStatus: "needs_review", mergedIntoStayId: null, checkOutDate, actualCheckOutAt: null }, new Date()).ok
    ).toBe(false);
  });

  it("rejects an already-checked-out stay", () => {
    expect(
      canAssignCredential(
        { reservationStatus: "confirmed", mergedIntoStayId: null, checkOutDate, actualCheckOutAt: utc("2026-12-22T01:00:00Z") },
        new Date()
      ).ok
    ).toBe(false);
  });

  it("rejects past the checkout + grace window", () => {
    const after = new Date(credentialValidityEnd(checkOutDate).getTime() + 1000);
    expect(canAssignCredential({ reservationStatus: "confirmed", mergedIntoStayId: null, checkOutDate, actualCheckOutAt: null }, after).ok).toBe(
      false
    );
  });

  it("grace period is exactly the documented constant", () => {
    expect(CREDENTIAL_GRACE_PERIOD_HOURS).toBeGreaterThan(0);
    const expected = new Date(checkOutDate.getTime() + 12 * 3_600_000 + CREDENTIAL_GRACE_PERIOD_HOURS * 3_600_000);
    // checkOutInstant is noon Manila (UTC+8) == 04:00 UTC on the calendar date.
    expect(credentialValidityEnd(checkOutDate).getTime()).toBe(utc("2026-12-22T04:00:00Z").getTime() + CREDENTIAL_GRACE_PERIOD_HOURS * 3_600_000);
    void expected;
  });

  it("effectiveCredentialStatus: expired after grace window even if DB status is still 'assigned'", () => {
    const after = new Date(credentialValidityEnd(checkOutDate).getTime() + 1000);
    expect(effectiveCredentialStatus({ status: "assigned" }, { checkOutDate, actualCheckOutAt: null }, after)).toBe("expired");
  });

  it("effectiveCredentialStatus: an actual checkout is treated as expired immediately", () => {
    expect(effectiveCredentialStatus({ status: "assigned" }, { checkOutDate, actualCheckOutAt: utc("2026-12-21T00:00:00Z") }, utc("2026-12-21T01:00:00Z"))).toBe(
      "expired"
    );
  });

  it("effectiveCredentialStatus: revoked always wins", () => {
    expect(effectiveCredentialStatus({ status: "revoked" }, { checkOutDate, actualCheckOutAt: null }, new Date())).toBe("revoked");
  });
});

describe("validateCredentialRef", () => {
  it("accepts the documented method-label convention", () => {
    expect(() => validateCredentialRef("method:guest_phone_last4")).not.toThrow();
  });

  it("accepts a vendor reservation id even with digits, as long as it isn't all-digit", () => {
    expect(() => validateCredentialRef("vendor-res-88710")).not.toThrow();
  });

  it("rejects an all-digit value (classic PIN/phone shape)", () => {
    expect(() => validateCredentialRef("1234")).toThrow(GuestStayAdminError);
    expect(() => validateCredentialRef("09171234567")).toThrow(GuestStayAdminError);
  });

  it("rejects a value containing the guest's own phone last-4 digits, but allows an unrelated reference", () => {
    const guestPhone = "+639171234567"; // last 4 = "4567"
    expect(() => validateCredentialRef("vendor-ref-99110", guestPhone)).not.toThrow();
    expect(() => validateCredentialRef("code-4567", guestPhone)).toThrow(GuestStayAdminError);
  });

  it("rejects unsafe characters and empty/too-long values", () => {
    expect(() => validateCredentialRef("")).toThrow(GuestStayAdminError);
    expect(() => validateCredentialRef("has spaces")).toThrow(GuestStayAdminError);
    expect(() => validateCredentialRef("a".repeat(192))).toThrow(GuestStayAdminError);
  });
});
