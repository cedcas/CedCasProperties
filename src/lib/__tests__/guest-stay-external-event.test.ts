import { describe, expect, it } from "vitest";
import {
  classifyExternalCalendarSummary,
  extractAirbnbReservationCode,
  computeDataCompleteness,
  planGuestStayFromExternalEvent,
  planGuestStayCancellationFromRemovedExternalEvent,
  serializeFieldProvenance,
  type ExistingGuestStayForExternalEvent,
  type ExternalEventForGuestStay,
} from "../guest-stay";

const utc = (s: string) => new Date(s);

describe("classifyExternalCalendarSummary", () => {
  it("classifies the real Airbnb SUMMARY (exactly 'Reserved') as a guest reservation", () => {
    expect(classifyExternalCalendarSummary("Reserved")).toEqual({ kind: "guest_reservation" });
  });

  it("is case-insensitive and trims whitespace", () => {
    expect(classifyExternalCalendarSummary("  reserved  ")).toEqual({ kind: "guest_reservation" });
    expect(classifyExternalCalendarSummary("RESERVED")).toEqual({ kind: "guest_reservation" });
  });

  it("accepts the older synthetic 'Reserved - <name>' form, without extracting the name", () => {
    const result = classifyExternalCalendarSummary("Reserved - Juan");
    expect(result).toEqual({ kind: "guest_reservation" });
    expect(JSON.stringify(result)).not.toContain("Juan");
  });

  it("classifies known owner/maintenance block conventions, case-insensitively", () => {
    expect(classifyExternalCalendarSummary("Airbnb (Not available)")).toEqual({ kind: "owner_block" });
    expect(classifyExternalCalendarSummary("not available")).toEqual({ kind: "owner_block" });
    expect(classifyExternalCalendarSummary("BLOCKED")).toEqual({ kind: "owner_block" });
    expect(classifyExternalCalendarSummary("  Blocked  ")).toEqual({ kind: "owner_block" });
  });

  it("classifies an unrecognized summary as unclassified, with a reason, never as a guest", () => {
    const result = classifyExternalCalendarSummary("Some Unrecognized Label");
    expect(result.kind).toBe("unclassified");
    expect((result as { reason: string }).reason).toBeTruthy();
  });

  it("classifies a null/empty summary as unclassified, never silently dropped", () => {
    expect(classifyExternalCalendarSummary(null).kind).toBe("unclassified");
    expect(classifyExternalCalendarSummary("").kind).toBe("unclassified");
    expect(classifyExternalCalendarSummary("   ").kind).toBe("unclassified");
  });
});

describe("extractAirbnbReservationCode", () => {
  it("extracts the HM code from a real-shaped reservation URL", () => {
    const description =
      "Reservation URL: https://www.airbnb.com/hosting/reservations/details/HMPLACEHOLDER01\nPhone Number (Last 4 Digits): 0000";
    expect(extractAirbnbReservationCode(description)).toBe("HMPLACEHOLDER01");
  });

  it("never extracts or returns anything from the phone-last-4 line", () => {
    const description = "Phone Number (Last 4 Digits): 1234";
    expect(extractAirbnbReservationCode(description)).toBeNull();
  });

  it("returns null for a missing or empty DESCRIPTION", () => {
    expect(extractAirbnbReservationCode(null)).toBeNull();
    expect(extractAirbnbReservationCode(undefined)).toBeNull();
    expect(extractAirbnbReservationCode("")).toBeNull();
  });

  it("returns null when the DESCRIPTION has no reservation URL", () => {
    expect(extractAirbnbReservationCode("Just some unrelated text")).toBeNull();
  });
});

describe("computeDataCompleteness with a captured reservation code", () => {
  const noContact = { guestFirstName: null, guestLastName: null, guestPhone: null, guestEmail: null, guestCount: null };

  it("is partial (not minimal) when no contact info is known but a code was captured", () => {
    expect(computeDataCompleteness({ ...noContact, hasReservationCode: true })).toBe("partial");
  });

  it("is still minimal when nothing at all is known", () => {
    expect(computeDataCompleteness({ ...noContact, hasReservationCode: false })).toBe("minimal");
    expect(computeDataCompleteness(noContact)).toBe("minimal");
  });
});

const BASE_EVENT: ExternalEventForGuestStay = {
  id: 501,
  propertyId: 7,
  summary: "Reserved",
  description: "Reservation URL: https://www.airbnb.com/hosting/reservations/details/HMABC123\nPhone Number (Last 4 Digits): 4321",
  startDate: utc("2026-12-20T00:00:00Z"),
  endDate: utc("2026-12-23T00:00:00Z"),
};

function existingRow(overrides: Partial<ExistingGuestStayForExternalEvent> = {}): ExistingGuestStayForExternalEvent {
  return {
    reservationStatus: "confirmed",
    checkInDate: utc("2026-12-20T00:00:00Z"),
    checkOutDate: utc("2026-12-23T00:00:00Z"),
    externalReservationCode: null,
    needsReviewReason: null,
    fieldProvenance: null,
    guestFirstName: null,
    guestLastName: null,
    guestPhone: null,
    guestEmail: null,
    guestCount: null,
    ...overrides,
  };
}

describe("planGuestStayFromExternalEvent", () => {
  it("creates a confirmed GuestStay for a new guest reservation, with the reservation code captured", () => {
    const plan = planGuestStayFromExternalEvent(BASE_EVENT, null);
    expect(plan.action).toBe("create");
    if (plan.action !== "create") throw new Error("expected create");
    expect(plan.payload.sourceChannel).toBe("airbnb");
    expect(plan.payload.externalCalendarEventId).toBe(501);
    expect(plan.payload.reservationStatus).toBe("confirmed");
    expect(plan.payload.externalReservationCode).toBe("HMABC123");
    expect(plan.payload.dataCompletenessStatus).toBe("partial");
    // Never carries guest identity — iCal has none.
    expect(plan.payload).not.toHaveProperty("guestFirstName");
  });

  it("never stores the phone-last-4 digits anywhere in the payload", () => {
    const plan = planGuestStayFromExternalEvent(BASE_EVENT, null);
    expect(JSON.stringify(plan)).not.toContain("4321");
  });

  it("creates a needs_review row (never silently dropped) for an unclassified summary", () => {
    const plan = planGuestStayFromExternalEvent({ ...BASE_EVENT, summary: "Something Weird", description: null }, null);
    expect(plan.action).toBe("create");
    if (plan.action !== "create") throw new Error("expected create");
    expect(plan.payload.reservationStatus).toBe("needs_review");
    expect(plan.payload.needsReviewReason).toBeTruthy();
  });

  it("creates no GuestStay for an owner/maintenance block when none exists yet", () => {
    const plan = planGuestStayFromExternalEvent({ ...BASE_EVENT, summary: "Airbnb (Not available)" }, null);
    expect(plan).toEqual({ action: "none" });
  });

  it("flags an existing confirmed GuestStay needs_review when its event's summary changes to an owner block", () => {
    const plan = planGuestStayFromExternalEvent({ ...BASE_EVENT, summary: "Blocked" }, existingRow());
    expect(plan.action).toBe("update");
    if (plan.action !== "update") throw new Error("expected update");
    expect(plan.payload.reservationStatus).toBe("needs_review");
    expect(plan.payload.needsReviewReason).toMatch(/owner|maintenance/i);
  });

  it("leaves an already-cancelled GuestStay alone when its event reads as an owner block", () => {
    const plan = planGuestStayFromExternalEvent(
      { ...BASE_EVENT, summary: "Blocked" },
      existingRow({ reservationStatus: "cancelled" })
    );
    expect(plan).toEqual({ action: "none" });
  });

  it("merges a date change onto the existing row without touching guest-identity fields", () => {
    const moved = { ...BASE_EVENT, startDate: utc("2026-12-25T00:00:00Z"), endDate: utc("2026-12-28T00:00:00Z") };
    const plan = planGuestStayFromExternalEvent(moved, existingRow());
    expect(plan.action).toBe("update");
    if (plan.action !== "update") throw new Error("expected update");
    expect(plan.payload.checkInDate.toISOString()).toBe("2026-12-25T00:00:00.000Z");
    expect(plan.payload.checkOutDate.toISOString()).toBe("2026-12-28T00:00:00.000Z");
    expect(plan.payload).not.toHaveProperty("guestFirstName");
  });

  it("is idempotent: re-planning an unchanged event against its own current row is a no-op", () => {
    const existing = existingRow({ externalReservationCode: "HMABC123" });
    const plan = planGuestStayFromExternalEvent(BASE_EVENT, existing);
    expect(plan).toEqual({ action: "none" });
  });

  it("restores a previously-cancelled row to confirmed when the event is active again (revived)", () => {
    const plan = planGuestStayFromExternalEvent(BASE_EVENT, existingRow({ reservationStatus: "cancelled" }));
    expect(plan.action).toBe("update");
    if (plan.action !== "update") throw new Error("expected update");
    expect(plan.payload.reservationStatus).toBe("confirmed");
  });

  it("never overwrites a manually-verified reservation code", () => {
    const existing = existingRow({
      externalReservationCode: "HM-MANUALLY-CORRECTED",
      fieldProvenance: serializeFieldProvenance({ externalReservationCode: { source: "manual", verified: true } }),
    });
    const plan = planGuestStayFromExternalEvent(BASE_EVENT, existing);
    // Dates/status are unchanged too, so this converges to a no-op — proving the verified
    // code was preserved rather than overwritten with the event's own HMABC123.
    expect(plan).toEqual({ action: "none" });
  });

  it("never overwrites a stored code with null when a later payload lacks one", () => {
    const existing = existingRow({ externalReservationCode: "HM-PREVIOUSLY-CAPTURED" });
    const plan = planGuestStayFromExternalEvent({ ...BASE_EVENT, description: null }, existing);
    expect(plan.action).toBe("none"); // code preserved, nothing else changed => no-op
  });

  it("flags needs_review (never auto-merges) when an unlinked Airbnb stay overlaps on creation", () => {
    const plan = planGuestStayFromExternalEvent(BASE_EVENT, null, {
      hasOverlappingUnlinkedCandidate: true,
      hasRemovedCandidateWithSameCode: false,
    });
    expect(plan.action).toBe("create");
    if (plan.action !== "create") throw new Error("expected create");
    expect(plan.payload.reservationStatus).toBe("needs_review");
    expect(plan.payload.needsReviewReason).toMatch(/duplicate/i);
  });

  it("flags needs_review (never auto-merges) when the same reservation code was previously cancelled on this property", () => {
    const plan = planGuestStayFromExternalEvent(BASE_EVENT, null, {
      hasOverlappingUnlinkedCandidate: false,
      hasRemovedCandidateWithSameCode: true,
    });
    expect(plan.action).toBe("create");
    if (plan.action !== "create") throw new Error("expected create");
    expect(plan.payload.reservationStatus).toBe("needs_review");
    expect(plan.payload.needsReviewReason).toMatch(/duplicate/i);
  });

  it("recomputes dataCompletenessStatus from existing contact fields on merge-update, never reverting enrichment", () => {
    const existing = existingRow({
      guestFirstName: "Enriched",
      guestLastName: "Guest",
      guestPhone: "+639000000000",
      guestEmail: "guest@example.test",
      guestCount: 2,
    });
    const moved = { ...BASE_EVENT, startDate: utc("2026-12-26T00:00:00Z"), endDate: utc("2026-12-29T00:00:00Z") };
    const plan = planGuestStayFromExternalEvent(moved, existing);
    expect(plan.action).toBe("update");
    if (plan.action !== "update") throw new Error("expected update");
    expect(plan.payload.dataCompletenessStatus).toBe("complete");
  });
});

describe("planGuestStayCancellationFromRemovedExternalEvent", () => {
  it("cancels an existing confirmed GuestStay, keeping the row", () => {
    const plan = planGuestStayCancellationFromRemovedExternalEvent({ reservationStatus: "confirmed" });
    expect(plan).toEqual({ action: "cancel", payload: { reservationStatus: "cancelled", lastSyncedFromSourceAt: expect.any(Date) } });
  });

  it("is a no-op when there is no GuestStay for the removed event", () => {
    expect(planGuestStayCancellationFromRemovedExternalEvent(null)).toEqual({ action: "none" });
  });

  it("is idempotent: a second cancellation of an already-cancelled row is a no-op", () => {
    expect(planGuestStayCancellationFromRemovedExternalEvent({ reservationStatus: "cancelled" })).toEqual({
      action: "none",
    });
  });
});
