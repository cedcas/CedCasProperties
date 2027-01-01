/**
 * UGSR Phase 5 (P06) — pure matching/enrichment planner. All fixtures are synthetic.
 */
import { describe, expect, it } from "vitest";
import { planAirbnbEmailGuestStayAction, type AirbnbEmailCandidateRow } from "../airbnb-email-match";
import type { AirbnbEmailExtractedFields } from "../airbnb-email";

const NOW = new Date("2026-12-26T09:00:00Z");

function fields(overrides: Partial<AirbnbEmailExtractedFields> = {}): AirbnbEmailExtractedFields {
  return {
    reservationCode: "HM00000001",
    propertySlug: "cozy-1-bedroom",
    guestFirstName: "Guest",
    guestLastName: "A",
    guestCount: 2,
    checkInDate: new Date("2026-12-28T00:00:00Z"),
    checkOutDate: new Date("2026-12-29T00:00:00Z"),
    ...overrides,
  };
}

function candidate(overrides: Partial<AirbnbEmailCandidateRow> = {}): AirbnbEmailCandidateRow {
  return {
    id: 1,
    propertyId: 10,
    sourceChannel: "airbnb",
    externalCalendarEventId: null,
    mergedIntoStayId: null,
    reservationStatus: "confirmed",
    needsReviewReason: null,
    checkInDate: new Date("2026-12-28T00:00:00Z"),
    checkOutDate: new Date("2026-12-29T00:00:00Z"),
    externalReservationCode: "HM00000001",
    guestFirstName: null,
    guestLastName: null,
    guestPhone: null,
    guestEmail: null,
    guestCount: null,
    fieldProvenance: null,
    ...overrides,
  };
}

describe("planAirbnbEmailGuestStayAction — unknown / listing / no-match", () => {
  it("unknown classification is always ignored", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "unknown",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan).toEqual({ action: "ignore" });
  });

  it("an unmappable listing on a new_reservation never guesses — unknown_listing, no write", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "new_reservation",
      fields: fields(),
      propertyId: null,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan).toEqual({ action: "unknown_listing" });
  });

  it("cancellation with no match is recorded, never creates", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "cancellation",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan).toEqual({ action: "no_match" });
  });
});

describe("planAirbnbEmailGuestStayAction — ambiguity", () => {
  it("more than one code-matched candidate is ambiguous, never auto-merged", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "new_reservation",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [candidate({ id: 1 }), candidate({ id: 2 })],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("ambiguous");
    if (plan.action === "ambiguous") expect(plan.candidateIds.sort()).toEqual([1, 2]);
  });

  it("code match matching both an unlinked email row and a linked iCal row is ambiguous — never written to either", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "reminder",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [candidate({ id: 1, externalCalendarEventId: null }), candidate({ id: 2, externalCalendarEventId: 99 })],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("ambiguous");
  });

  it("date-fallback matching more than one unlinked codeless candidate is ambiguous", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "new_reservation",
      fields: fields({ reservationCode: null }),
      propertyId: 10,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [
        candidate({ id: 1, externalReservationCode: null }),
        candidate({ id: 2, externalReservationCode: null }),
      ],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("ambiguous");
  });

  it("date-fallback matching can include an iCal-linked codeless candidate (item 2) and still enrich it", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "new_reservation",
      fields: fields({ reservationCode: null }),
      propertyId: 10,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [
        candidate({ id: 1, externalReservationCode: null, externalCalendarEventId: 55, guestFirstName: null, guestLastName: null, guestCount: null }),
      ],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      expect(plan.guestStayId).toBe(1);
      expect(plan.payload.guestFirstName).toBe("Guest");
    }
  });
});

describe("planAirbnbEmailGuestStayAction — conflicting-code guard (item 2)", () => {
  it("a code that matches nothing, with exactly one same-property/exact-date row storing a DIFFERENT code, is flagged — never creates a duplicate", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "new_reservation",
      fields: fields({ reservationCode: "HM00000001" }),
      propertyId: 10,
      candidatesByCode: [], // the email's code matched nothing
      candidatesByPropertyAndDates: [], // the one exact-date row isn't codeless, so excluded here
      conflictingCodeCandidateId: 42,
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan).toEqual({
      action: "code_conflict",
      candidateId: 42,
      reason: expect.stringMatching(/different reservation code/i),
    });
  });

  it("without a conflicting candidate, an empty match set still creates normally", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "new_reservation",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [],
      conflictingCodeCandidateId: null,
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("create");
  });
});

describe("planAirbnbEmailGuestStayAction — create (no existing match)", () => {
  it("new_reservation creates a confirmed, unlinked airbnb stay", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "new_reservation",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("create");
    if (plan.action === "create") {
      expect(plan.payload).toMatchObject({
        sourceChannel: "airbnb",
        propertyId: 10,
        reservationStatus: "confirmed",
        needsReviewReason: null,
        guestFirstName: "Guest",
        guestLastName: "A",
        guestCount: 2,
        externalReservationCode: "HM00000001",
      });
    }
  });

  it("reminder with no match also creates confirmed (same shape as a confirmation)", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "reminder",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("create");
    if (plan.action === "create") expect(plan.payload.reservationStatus).toBe("confirmed");
  });

  it("modification with no match creates a provisional needs_review placeholder, not confirmed", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "modification",
      fields: fields({ checkInDate: null, checkOutDate: null, guestCount: null }),
      propertyId: 10,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("create");
    if (plan.action === "create") {
      expect(plan.payload.reservationStatus).toBe("needs_review");
      expect(plan.payload.needsReviewReason).toMatch(/modification/i);
      expect(plan.payload.externalReservationCode).toBe("HM00000001");
    }
  });
});

describe("planAirbnbEmailGuestStayAction — cancellation on a matched stay", () => {
  it("cancels a confirmed matched stay", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "cancellation",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [candidate({ id: 7 })],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan).toEqual({ action: "cancel", guestStayId: 7, payload: { reservationStatus: "cancelled", lastSyncedFromSourceAt: NOW } });
  });

  it("is a no-op when already cancelled", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "cancellation",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [candidate({ id: 7, reservationStatus: "cancelled" })],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan).toEqual({ action: "none", guestStayId: 7 });
  });

  it("respects an admin-locked reservationStatus — never auto-cancels a verified lock", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "cancellation",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [
        candidate({
          id: 7,
          reservationStatus: "confirmed",
          fieldProvenance: JSON.stringify({ reservationStatus: { source: "manual", verified: true, resolvedStatus: "confirmed" } }),
        }),
      ],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan).toEqual({ action: "status_locked", guestStayId: 7 });
  });
});

describe("planAirbnbEmailGuestStayAction — enrichment of an existing stay", () => {
  it("fills empty contact fields on an unlinked, iCal-created-less stay (iCal-before-email convergence path)", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "new_reservation",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [candidate({ id: 7, externalCalendarEventId: 55, guestFirstName: null, guestLastName: null, guestCount: null })],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      expect(plan.guestStayId).toBe(7);
      expect(plan.payload.guestFirstName).toBe("Guest");
      expect(plan.payload.guestLastName).toBe("A");
      expect(plan.payload.guestCount).toBe(2);
    }
  });

  it("never overwrites a manually-verified contact field", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "reminder",
      fields: fields({ guestFirstName: "Conflicting", guestLastName: "Name" }),
      propertyId: 10,
      candidatesByCode: [
        candidate({
          id: 7,
          guestFirstName: "Verified",
          guestLastName: "Guest",
          fieldProvenance: JSON.stringify({
            guestFirstName: { source: "manual", verified: true },
            guestLastName: { source: "manual", verified: true },
          }),
        }),
      ],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    // Only guestCount is free to change (not locked) — contact names stay untouched, but the
    // conflicting verified names are flagged for review (§4 review fix).
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      expect(plan.payload.guestFirstName).toBeUndefined();
      expect(plan.payload.guestLastName).toBeUndefined();
      expect(plan.payload.reservationStatus).toBe("needs_review");
      expect(plan.payload.needsReviewReason).toMatch(/conflicts with a manually-verified field/i);
      expect(plan.payload.needsReviewReason).toMatch(/guestFirstName/);
      expect(plan.payload.needsReviewReason).toMatch(/guestLastName/);
    }
  });

  it("enrich → verify a field → re-run with a conflicting email value → verified field unchanged, and now needs_review (acceptance criterion, §4)", () => {
    const afterFirstEnrich = candidate({
      id: 7,
      guestFirstName: "Guest",
      guestLastName: "A",
      guestCount: 2,
      fieldProvenance: JSON.stringify({
        guestFirstName: { source: "manual", verified: true, verifiedAt: "2026-12-26T00:00:00Z", verifiedBy: 1 },
      }),
    });
    const plan = planAirbnbEmailGuestStayAction({
      classification: "modification",
      fields: fields({ guestFirstName: "Someone", guestLastName: "Else", checkInDate: null, checkOutDate: null, guestCount: 3 }),
      propertyId: 10,
      candidatesByCode: [afterFirstEnrich],
      candidatesByPropertyAndDates: [],
      emailMessageDate: new Date(NOW.getTime() + 1000),
      now: NOW,
    });
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      expect(plan.payload.guestFirstName).toBeUndefined(); // verified — untouched
      expect(plan.payload.guestCount).toBe(3); // unverified field still updates
      expect(plan.payload.reservationStatus).toBe("needs_review");
      expect(plan.payload.needsReviewReason).toMatch(/conflicts with a manually-verified field/i);
    }
  });

  it("a verified field's conflict is never flagged when the stay is admin-locked (reservationStatus verified)", () => {
    const locked = candidate({
      id: 7,
      guestFirstName: "Verified",
      reservationStatus: "confirmed",
      fieldProvenance: JSON.stringify({
        guestFirstName: { source: "manual", verified: true },
        reservationStatus: { source: "manual", verified: true, resolvedStatus: "confirmed" },
      }),
    });
    const plan = planAirbnbEmailGuestStayAction({
      classification: "reminder",
      fields: fields({ guestFirstName: "Conflicting", guestLastName: null, checkInDate: null, checkOutDate: null, guestCount: 9 }),
      propertyId: 10,
      candidatesByCode: [locked],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      expect(plan.payload.guestFirstName).toBeUndefined(); // kept
      expect(plan.payload.guestCount).toBe(9); // unrelated unverified field still updates
      expect(plan.payload.reservationStatus).toBeUndefined(); // never flagged — admin-locked
      expect(plan.payload.needsReviewReason).toBeUndefined();
    }
  });

  it("a verified field's conflict is never flagged on a cancelled row", () => {
    const cancelled = candidate({
      id: 7,
      guestFirstName: "Verified",
      reservationStatus: "cancelled",
      fieldProvenance: JSON.stringify({ guestFirstName: { source: "manual", verified: true } }),
    });
    const plan = planAirbnbEmailGuestStayAction({
      classification: "reminder",
      fields: fields({ guestFirstName: "Conflicting", guestLastName: null, checkInDate: null, checkOutDate: null, guestCount: 9 }),
      propertyId: 10,
      candidatesByCode: [cancelled],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      expect(plan.payload.guestFirstName).toBeUndefined();
      expect(plan.payload.reservationStatus).toBeUndefined();
      expect(plan.payload.needsReviewReason).toBeUndefined();
    }
  });

  it("never clears a stored, verified reservation code when the email simply has none", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "modification",
      fields: fields({ reservationCode: null, checkInDate: null, checkOutDate: null, guestCount: null, guestFirstName: null, guestLastName: null }),
      propertyId: 10,
      candidatesByCode: [
        candidate({
          id: 7,
          externalReservationCode: "HM00000001",
          fieldProvenance: JSON.stringify({ externalReservationCode: { source: "manual", verified: true } }),
        }),
      ],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    // Nothing else changed and the code is locked — this is a true no-op.
    expect(plan).toEqual({ action: "none", guestStayId: 7 });
  });

  it("a conflicting value against a verified reservation code is flagged needs_review, code unchanged (§4)", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "modification",
      fields: fields({ reservationCode: "HM99999999", checkInDate: null, checkOutDate: null, guestCount: null, guestFirstName: null, guestLastName: null }),
      propertyId: 10,
      candidatesByCode: [
        candidate({
          id: 7,
          externalReservationCode: "HM00000001",
          fieldProvenance: JSON.stringify({ externalReservationCode: { source: "manual", verified: true } }),
        }),
      ],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      expect(plan.payload.externalReservationCode).toBeUndefined(); // verified — untouched
      expect(plan.payload.reservationStatus).toBe("needs_review");
      expect(plan.payload.needsReviewReason).toMatch(/conflicts with a manually-verified field/i);
      expect(plan.payload.needsReviewReason).toMatch(/externalReservationCode/);
    }
  });

  it("does not overwrite dates on an iCal-linked row when the email's dates disagree — flags needs_review instead", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "reminder",
      fields: fields({ checkInDate: new Date("2026-12-30T00:00:00Z"), checkOutDate: new Date("2026-12-31T00:00:00Z"), guestFirstName: null, guestLastName: null, guestCount: null }),
      propertyId: 10,
      candidatesByCode: [
        candidate({
          id: 7,
          externalCalendarEventId: 55,
          checkInDate: new Date("2026-12-28T00:00:00Z"),
          checkOutDate: new Date("2026-12-29T00:00:00Z"),
        }),
      ],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      expect(plan.payload.checkInDate).toBeUndefined();
      expect(plan.payload.checkOutDate).toBeUndefined();
      expect(plan.payload.reservationStatus).toBe("needs_review");
      expect(plan.payload.needsReviewReason).toMatch(/disagree/i);
    }
  });

  it("updates dates on an unlinked (non-iCal) row when the email's dates differ", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "modification",
      fields: fields({ checkInDate: new Date("2026-12-30T00:00:00Z"), checkOutDate: new Date("2026-12-31T00:00:00Z"), guestFirstName: null, guestLastName: null, guestCount: null }),
      propertyId: 10,
      candidatesByCode: [candidate({ id: 7, externalCalendarEventId: null })],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      expect(plan.payload.checkInDate?.toISOString()).toBe("2026-12-30T00:00:00.000Z");
      expect(plan.payload.checkOutDate?.toISOString()).toBe("2026-12-31T00:00:00.000Z");
    }
  });

  it("an older email arriving after a newer one was already applied is a no-op (out-of-order guard)", () => {
    const enriched = candidate({
      id: 7,
      guestCount: 5,
      fieldProvenance: JSON.stringify({ __airbnbEmail: { lastMessageDate: NOW.toISOString() } }),
    });
    const olderEmailDate = new Date(NOW.getTime() - 3600_000);
    const plan = planAirbnbEmailGuestStayAction({
      classification: "modification",
      fields: fields({ guestCount: 1, checkInDate: null, checkOutDate: null, guestFirstName: null, guestLastName: null }),
      propertyId: 10,
      candidatesByCode: [enriched],
      candidatesByPropertyAndDates: [],
      emailMessageDate: olderEmailDate,
      now: NOW,
    });
    expect(plan).toEqual({ action: "none", guestStayId: 7 });
  });

  it("a newer email after an older one is applied normally", () => {
    const enriched = candidate({
      id: 7,
      guestCount: 5,
      fieldProvenance: JSON.stringify({ __airbnbEmail: { lastMessageDate: new Date(NOW.getTime() - 3600_000).toISOString() } }),
    });
    const plan = planAirbnbEmailGuestStayAction({
      classification: "modification",
      fields: fields({ guestCount: 1, checkInDate: null, checkOutDate: null, guestFirstName: null, guestLastName: null }),
      propertyId: 10,
      candidatesByCode: [enriched],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("update");
    if (plan.action === "update") expect(plan.payload.guestCount).toBe(1);
  });

  it("is a true no-op when nothing would actually change", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "reminder",
      fields: fields({ guestFirstName: null, guestLastName: null, guestCount: null, reservationCode: null, checkInDate: null, checkOutDate: null }),
      propertyId: 10,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [candidate({ id: 7, externalReservationCode: null })],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan).toEqual({ action: "none", guestStayId: 7 });
  });

  it("dataCompletenessStatus reflects the row's already-stored phone/email, not a hardcoded null (item 5)", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "new_reservation",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [
        candidate({
          id: 7,
          guestFirstName: null,
          guestLastName: null,
          guestCount: null,
          guestPhone: "0917-synthetic-0000",
          guestEmail: "synthetic-guest@example.test",
        }),
      ],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      // Name + count now come from the email; phone + email were already on file — all 5
      // contact fields present means "complete", which would be impossible if phone/email
      // were treated as null.
      expect(plan.payload.dataCompletenessStatus).toBe("complete");
    }
  });

  it("a new_reservation confirmation sets the __payroll.bookedOn sidecar to the email's Manila calendar date (DEC-050 follow-up)", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "new_reservation",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [],
      emailMessageDate: new Date("2026-12-06T23:30:00Z"), // 2026-12-07 07:30 Manila
      now: NOW,
    });
    expect(plan.action).toBe("create");
    if (plan.action === "create") {
      const provenance = JSON.parse(plan.payload.fieldProvenance);
      expect(provenance.__payroll).toEqual({ bookedOn: "2026-12-07" });
    }
  });

  it("a reminder creating a new row never sets bookedOn — only a real confirmation counts", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "reminder",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("create");
    if (plan.action === "create") {
      const provenance = JSON.parse(plan.payload.fieldProvenance);
      expect(provenance.__payroll).toBeUndefined();
    }
  });

  it("enriching a matched row with a new_reservation email sets bookedOn for the first time, even when nothing else changes", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "new_reservation",
      fields: fields({ guestFirstName: null, guestLastName: null, guestCount: null, reservationCode: null, checkInDate: null, checkOutDate: null }),
      propertyId: 10,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [candidate({ id: 7, externalReservationCode: null })],
      emailMessageDate: new Date("2026-12-06T00:00:00Z"),
      now: NOW,
    });
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      const provenance = JSON.parse(plan.payload.fieldProvenance);
      expect(provenance.__payroll.bookedOn).toBe("2026-12-06");
    }
  });

  it("never overwrites an already-stored bookedOn with a later new_reservation/reminder email's date", () => {
    const alreadyBooked = candidate({
      id: 7,
      externalReservationCode: null,
      fieldProvenance: JSON.stringify({ __payroll: { bookedOn: "2026-12-01" } }),
    });
    const plan = planAirbnbEmailGuestStayAction({
      classification: "new_reservation",
      fields: fields({ guestCount: 9 }),
      propertyId: 10,
      candidatesByCode: [],
      candidatesByPropertyAndDates: [alreadyBooked],
      emailMessageDate: new Date("2026-12-20T00:00:00Z"),
      now: NOW,
    });
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      const provenance = JSON.parse(plan.payload.fieldProvenance);
      expect(provenance.__payroll.bookedOn).toBe("2026-12-01");
    }
  });

  it("malformed fieldProvenance JSON never crashes the planner — treated as no provenance (item 6)", () => {
    const plan = planAirbnbEmailGuestStayAction({
      classification: "new_reservation",
      fields: fields(),
      propertyId: 10,
      candidatesByCode: [candidate({ id: 7, fieldProvenance: "{not valid json", guestFirstName: null, guestLastName: null, guestCount: null })],
      candidatesByPropertyAndDates: [],
      emailMessageDate: NOW,
      now: NOW,
    });
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      expect(plan.payload.guestFirstName).toBe("Guest");
    }
  });
});
