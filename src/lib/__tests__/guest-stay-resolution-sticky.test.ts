import { describe, expect, it } from "vitest";
import { planGuestStayFromExternalEvent, serializeFieldProvenance, type ExistingGuestStayForExternalEvent, type ExternalEventForGuestStay } from "../guest-stay";
import { planResolveNeedsReview, planMergeGuestStay } from "../guest-stay-admin";

/**
 * UGSR Phase 3 (P04) acceptance: an admin's resolution (confirmed/cancelled, or a merge
 * cancellation) must survive a subsequent iCal sync — the same one-way-door mechanism the
 * ambiguity flag already used in Phase 2 (P03), now generalized via
 * fieldProvenance.reservationStatus.verified. "Event removed → cancelled" must still win,
 * since that's a genuine source change, not a reconciliation re-guess.
 */

const utc = (s: string) => new Date(s);

function existingRow(overrides: Partial<ExistingGuestStayForExternalEvent> = {}): ExistingGuestStayForExternalEvent {
  return {
    reservationStatus: "needs_review",
    checkInDate: utc("2026-12-20T00:00:00Z"),
    checkOutDate: utc("2026-12-23T00:00:00Z"),
    externalReservationCode: null,
    needsReviewReason: "Unrecognized calendar event summary — needs manual classification",
    fieldProvenance: null,
    guestFirstName: null,
    guestLastName: null,
    guestPhone: null,
    guestEmail: null,
    guestCount: null,
    ...overrides,
  };
}

/** The shape planResolveNeedsReview/planMergeGuestStay need — a superset of existingRow's. */
function resolvableRow(overrides: Partial<ExistingGuestStayForExternalEvent> = {}) {
  return {
    ...existingRow(overrides),
    sourceChannel: "airbnb",
    mergedIntoStayId: null as number | null,
  };
}

describe("admin resolution sticks across a subsequent sync", () => {
  it("owner_block classification: a confirmed resolution is NOT flipped back to needs_review next sync", () => {
    const resolved = planResolveNeedsReview(resolvableRow(), "confirmed", 9, utc("2026-12-20T09:00:00Z"));
    const existingAfterResolve = existingRow({
      reservationStatus: resolved.reservationStatus,
      needsReviewReason: resolved.needsReviewReason,
      fieldProvenance: resolved.fieldProvenance,
    });

    const ownerBlockEvent: ExternalEventForGuestStay = {
      id: 501,
      propertyId: 7,
      summary: "Airbnb (Not available)", // still classifies as owner_block this run
      description: null,
      startDate: utc("2026-12-20T00:00:00Z"),
      endDate: utc("2026-12-23T00:00:00Z"),
    };

    const plan = planGuestStayFromExternalEvent(ownerBlockEvent, existingAfterResolve);
    expect(plan.action).toBe("none"); // nothing changed — status/reason/dates are all identical
  });

  it("unclassified summary: a cancelled resolution is NOT recomputed back to needs_review next sync", () => {
    const resolved = planResolveNeedsReview(resolvableRow(), "cancelled", 9, utc("2026-12-20T09:00:00Z"));
    const existingAfterResolve = existingRow({
      reservationStatus: resolved.reservationStatus,
      needsReviewReason: resolved.needsReviewReason,
      fieldProvenance: resolved.fieldProvenance,
      checkInDate: utc("2026-12-20T00:00:00Z"),
      checkOutDate: utc("2026-12-23T00:00:00Z"),
    });

    const unclassifiedEvent: ExternalEventForGuestStay = {
      id: 501,
      propertyId: 7,
      summary: "", // still unclassified this run
      description: null,
      startDate: utc("2026-12-20T00:00:00Z"),
      endDate: utc("2026-12-23T00:00:00Z"),
    };

    const plan = planGuestStayFromExternalEvent(unclassifiedEvent, existingAfterResolve);
    expect(plan.action).toBe("none");
    expect(existingAfterResolve.reservationStatus).toBe("cancelled");
  });

  it("guest_reservation classification: a confirmed resolution stays confirmed (would have matched anyway, but the lock doesn't break it)", () => {
    const resolved = planResolveNeedsReview(resolvableRow(), "confirmed", 9);
    const existingAfterResolve = existingRow({
      reservationStatus: resolved.reservationStatus,
      needsReviewReason: resolved.needsReviewReason,
      fieldProvenance: resolved.fieldProvenance,
    });
    const event: ExternalEventForGuestStay = {
      id: 501,
      propertyId: 7,
      summary: "Reserved",
      description: null,
      startDate: utc("2026-12-20T00:00:00Z"),
      endDate: utc("2026-12-23T00:00:00Z"),
    };
    const plan = planGuestStayFromExternalEvent(event, existingAfterResolve);
    expect(plan.action).toBe("none");
  });

  it("dates still merge-update under the lock — only reservationStatus/needsReviewReason are pinned", () => {
    const resolved = planResolveNeedsReview(resolvableRow(), "confirmed", 9);
    const existingAfterResolve = existingRow({
      reservationStatus: resolved.reservationStatus,
      needsReviewReason: resolved.needsReviewReason,
      fieldProvenance: resolved.fieldProvenance,
    });
    const movedEvent: ExternalEventForGuestStay = {
      id: 501,
      propertyId: 7,
      summary: "Airbnb (Not available)", // classification doesn't matter while locked
      description: null,
      startDate: utc("2026-12-21T00:00:00Z"), // dates changed
      endDate: utc("2026-12-24T00:00:00Z"),
    };
    const plan = planGuestStayFromExternalEvent(movedEvent, existingAfterResolve);
    expect(plan.action).toBe("update");
    if (plan.action === "update") {
      expect(plan.payload.reservationStatus).toBe("confirmed"); // still pinned
      expect(plan.payload.checkInDate).toEqual(utc("2026-12-21T00:00:00Z"));
    }
  });

  it("a merge's cancellation lock also survives a subsequent sync", () => {
    const merged = planMergeGuestStay({ fieldProvenance: null }, 42, 9, utc("2026-12-20T09:00:00Z"));
    const existingAfterMerge = existingRow({
      reservationStatus: merged.reservationStatus,
      needsReviewReason: merged.needsReviewReason,
      fieldProvenance: merged.fieldProvenance,
    });
    const event: ExternalEventForGuestStay = {
      id: 501,
      propertyId: 7,
      summary: "Reserved", // its own calendar event is still "active" per the feed
      description: null,
      startDate: utc("2026-12-20T00:00:00Z"),
      endDate: utc("2026-12-23T00:00:00Z"),
    };
    const plan = planGuestStayFromExternalEvent(event, existingAfterMerge);
    expect(plan.action).toBe("none"); // never silently revived to "confirmed"
  });

  it("without the lock, the pre-existing behavior is unchanged: an unclassified→owner_block flip still happens", () => {
    // Control case: no fieldProvenance.reservationStatus set at all (the status quo before
    // Phase 3) — the owner_block branch still recomputes exactly as before.
    const existingPlain = existingRow({ reservationStatus: "confirmed", needsReviewReason: null, fieldProvenance: serializeFieldProvenance({}) });
    const ownerBlockEvent: ExternalEventForGuestStay = {
      id: 501,
      propertyId: 7,
      summary: "Blocked",
      description: null,
      startDate: utc("2026-12-20T00:00:00Z"),
      endDate: utc("2026-12-23T00:00:00Z"),
    };
    const plan = planGuestStayFromExternalEvent(ownerBlockEvent, existingPlain);
    expect(plan.action).toBe("update");
    if (plan.action === "update") expect(plan.payload.reservationStatus).toBe("needs_review");
  });
});
