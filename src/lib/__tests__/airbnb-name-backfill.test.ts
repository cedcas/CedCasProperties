/**
 * UGSR Phase 5 extension (DEC-053) — pure selection/matching logic for the automatic
 * guest-name/guest-count backfill pass. No Prisma, no I/O. Only synthetic placeholder names
 * ("Guest A") and codes ("HM00000001") are used here, per the task's hard privacy rule.
 */
import { describe, expect, it } from "vitest";
import {
  emailMatchesCandidateCode,
  planNameBackfillFill,
  selectNameBackfillCandidates,
  type NameBackfillCandidateRow,
} from "../airbnb-name-backfill";

function candidate(overrides: Partial<NameBackfillCandidateRow> = {}): NameBackfillCandidateRow {
  return {
    id: 1,
    propertyId: 10,
    externalReservationCode: "HM00000001",
    checkInDate: new Date("2027-02-01T00:00:00Z"),
    checkOutDate: new Date("2027-02-03T00:00:00Z"),
    guestFirstName: null,
    guestLastName: null,
    guestCount: null,
    reservationStatus: "confirmed",
    sourceChannel: "airbnb",
    mergedIntoStayId: null,
    ...overrides,
  };
}

const TODAY = new Date("2027-01-01T00:00:00Z");

describe("selectNameBackfillCandidates", () => {
  it("selects a non-merged, non-cancelled, name-less Airbnb row with a reservation code", () => {
    const result = selectNameBackfillCandidates([candidate()], TODAY);
    expect(result).toHaveLength(1);
  });

  it("excludes a row with a non-blank name", () => {
    const result = selectNameBackfillCandidates([candidate({ guestFirstName: "Guest", guestLastName: "A" })], TODAY);
    expect(result).toHaveLength(0);
  });

  it("excludes a row where only one of first/last is blank — 'blank' means no name at all", () => {
    const result = selectNameBackfillCandidates([candidate({ guestFirstName: "Guest", guestLastName: null })], TODAY);
    expect(result).toHaveLength(0);
  });

  it("excludes a row with no reservation code — nothing to search for", () => {
    const result = selectNameBackfillCandidates([candidate({ externalReservationCode: null })], TODAY);
    expect(result).toHaveLength(0);
  });

  it("excludes a blank reservation code (whitespace-only)", () => {
    const result = selectNameBackfillCandidates([candidate({ externalReservationCode: "   " })], TODAY);
    expect(result).toHaveLength(0);
  });

  it("excludes a cancelled row", () => {
    const result = selectNameBackfillCandidates([candidate({ reservationStatus: "cancelled" })], TODAY);
    expect(result).toHaveLength(0);
  });

  it("excludes a merged-away row", () => {
    const result = selectNameBackfillCandidates([candidate({ mergedIntoStayId: 5 })], TODAY);
    expect(result).toHaveLength(0);
  });

  it("excludes a non-Airbnb row (manual/hil)", () => {
    const result = selectNameBackfillCandidates([candidate({ sourceChannel: "manual" })], TODAY);
    expect(result).toHaveLength(0);
  });

  it("always includes every upcoming/current stay, uncapped by limit", () => {
    const rows = Array.from({ length: 5 }, (_, i) =>
      candidate({ id: i + 1, externalReservationCode: `HM0000000${i}`, checkInDate: new Date(`2027-0${i + 2}-01T00:00:00Z`) })
    );
    const result = selectNameBackfillCandidates(rows, TODAY, 2);
    expect(result).toHaveLength(5);
  });

  it("orders upcoming stays soonest-arriving first", () => {
    const later = candidate({ id: 1, externalReservationCode: "HM0000000A", checkInDate: new Date("2027-03-01T00:00:00Z") });
    const sooner = candidate({ id: 2, externalReservationCode: "HM0000000B", checkInDate: new Date("2027-02-01T00:00:00Z") });
    const result = selectNameBackfillCandidates([later, sooner], TODAY);
    expect(result.map((r) => r.id)).toEqual([2, 1]);
  });

  it("a stay with no checkOutDate at all counts as current/upcoming, never truncated", () => {
    const row = candidate({ checkOutDate: null });
    const result = selectNameBackfillCandidates([row], TODAY, 0);
    expect(result).toHaveLength(1);
  });

  it("fills remaining limit budget with recently-ended stays, most-recently-ended first", () => {
    const recentlyEnded1 = candidate({
      id: 1,
      externalReservationCode: "HM0000000A",
      checkInDate: new Date("2026-12-20T00:00:00Z"),
      checkOutDate: new Date("2026-12-25T00:00:00Z"),
    });
    const recentlyEnded2 = candidate({
      id: 2,
      externalReservationCode: "HM0000000B",
      checkInDate: new Date("2026-12-28T00:00:00Z"),
      checkOutDate: new Date("2026-12-30T00:00:00Z"),
    });
    const result = selectNameBackfillCandidates([recentlyEnded1, recentlyEnded2], TODAY, 10);
    expect(result.map((r) => r.id)).toEqual([2, 1]);
  });

  it("excludes a stay that ended more than the recently-ended window ago", () => {
    const longAgo = candidate({
      checkInDate: new Date("2026-10-01T00:00:00Z"),
      checkOutDate: new Date("2026-10-03T00:00:00Z"),
    });
    const result = selectNameBackfillCandidates([longAgo], TODAY, 10);
    expect(result).toHaveLength(0);
  });

  it("caps the recently-ended tail once the limit is exhausted by upcoming stays", () => {
    const upcoming = candidate({ id: 1, externalReservationCode: "HM0000000A" });
    const recentlyEnded = candidate({
      id: 2,
      externalReservationCode: "HM0000000B",
      checkInDate: new Date("2026-12-28T00:00:00Z"),
      checkOutDate: new Date("2026-12-30T00:00:00Z"),
    });
    const result = selectNameBackfillCandidates([upcoming, recentlyEnded], TODAY, 1);
    expect(result.map((r) => r.id)).toEqual([1]);
  });
});

describe("emailMatchesCandidateCode", () => {
  it("matches exactly, case-insensitively and trimmed", () => {
    expect(emailMatchesCandidateCode({ reservationCode: "hm00000001", guestFirstName: null, guestLastName: null, guestCount: null }, "HM00000001")).toBe(true);
    expect(emailMatchesCandidateCode({ reservationCode: "  HM00000001  ", guestFirstName: null, guestLastName: null, guestCount: null }, "HM00000001")).toBe(true);
  });

  it("never matches a different code", () => {
    expect(emailMatchesCandidateCode({ reservationCode: "HM00000002", guestFirstName: null, guestLastName: null, guestCount: null }, "HM00000001")).toBe(false);
  });

  it("never matches when the email carries no code at all", () => {
    expect(emailMatchesCandidateCode({ reservationCode: null, guestFirstName: "Guest", guestLastName: "A", guestCount: null }, "HM00000001")).toBe(false);
  });
});

describe("planNameBackfillFill", () => {
  it("fills both name fields when the candidate has no name at all", () => {
    const plan = planNameBackfillFill(
      { guestFirstName: null, guestLastName: null, guestCount: null },
      { reservationCode: "HM00000001", guestFirstName: "Guest", guestLastName: "A", guestCount: null }
    );
    expect(plan).toEqual({ guestFirstName: "Guest", guestLastName: "A" });
  });

  it("fills guestCount independently of the name fill", () => {
    const plan = planNameBackfillFill(
      { guestFirstName: null, guestLastName: null, guestCount: null },
      { reservationCode: "HM00000001", guestFirstName: "Guest", guestLastName: "A", guestCount: 4 }
    );
    expect(plan).toEqual({ guestFirstName: "Guest", guestLastName: "A", guestCount: 4 });
  });

  it("never overwrites an existing non-blank name", () => {
    const plan = planNameBackfillFill(
      { guestFirstName: "Guest", guestLastName: "A", guestCount: null },
      { reservationCode: "HM00000001", guestFirstName: "Guest", guestLastName: "B", guestCount: null }
    );
    expect(plan).toBeNull();
  });

  it("never overwrites an existing non-null guestCount", () => {
    const plan = planNameBackfillFill(
      { guestFirstName: null, guestLastName: null, guestCount: 2 },
      { reservationCode: "HM00000001", guestFirstName: "Guest", guestLastName: "A", guestCount: 6 }
    );
    expect(plan).toEqual({ guestFirstName: "Guest", guestLastName: "A" });
  });

  it("returns null when the email has nothing fillable", () => {
    const plan = planNameBackfillFill(
      { guestFirstName: null, guestLastName: null, guestCount: 2 },
      { reservationCode: "HM00000001", guestFirstName: null, guestLastName: null, guestCount: null }
    );
    expect(plan).toBeNull();
  });
});
