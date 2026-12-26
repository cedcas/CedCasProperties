import { describe, expect, it } from "vitest";
import {
  CHECK_IN_TIME,
  CHECK_OUT_TIME,
  HOUSE_SLUGS,
  checkInInstant,
  checkOutInstant,
  getHouseForSlug,
  manilaWallClockToUtcInstant,
} from "../property-house-hours";

describe("getHouseForSlug", () => {
  it("maps both B34 slugs to B34", () => {
    expect(getHouseForSlug("cozy-1-bedroom")).toBe("B34");
    expect(getHouseForSlug("spacious-2-bedroom")).toBe("B34");
  });

  it("maps all three Mickey configurations to B38", () => {
    for (const slug of HOUSE_SLUGS.B38) {
      expect(getHouseForSlug(slug)).toBe("B38");
    }
  });

  it("returns null for an unknown slug", () => {
    expect(getHouseForSlug("not-a-real-listing")).toBeNull();
  });
});

describe("DEC-042 time facts", () => {
  it("B34 check-in is 2:00 PM, B38 check-in is 3:00 PM", () => {
    expect(CHECK_IN_TIME.B34.label).toBe("2:00 PM");
    expect(CHECK_IN_TIME.B34.hour12).toBe(2);
    expect(CHECK_IN_TIME.B38.label).toBe("3:00 PM");
    expect(CHECK_IN_TIME.B38.hour12).toBe(3);
  });

  it("checkout is 12:00 PM (noon) at both houses", () => {
    expect(CHECK_OUT_TIME.label).toBe("12:00 PM");
    expect(CHECK_OUT_TIME.hour).toBe(12);
  });
});

// These assertions are independent of the host process's TZ (vitest.config.ts runs this
// suite under America/Chicago, UTC and Asia/Manila) because the conversion is an explicit
// fixed-offset calculation, never `Date`'s local-time getters/setters.
describe("manilaWallClockToUtcInstant / checkInInstant / checkOutInstant", () => {
  const dec26 = new Date("2026-12-26T00:00:00Z"); // UTC-midnight calendar date convention

  it("2:00 PM Manila on Dec 26 is 06:00 UTC the same day", () => {
    expect(manilaWallClockToUtcInstant(dec26, { hour: 14, minute: 0 }).toISOString()).toBe(
      "2026-12-26T06:00:00.000Z"
    );
  });

  it("checkInInstant for B34 is 06:00 UTC", () => {
    expect(checkInInstant(dec26, "B34").toISOString()).toBe("2026-12-26T06:00:00.000Z");
  });

  it("checkInInstant for B38 is 07:00 UTC (3 PM Manila)", () => {
    expect(checkInInstant(dec26, "B38").toISOString()).toBe("2026-12-26T07:00:00.000Z");
  });

  it("checkOutInstant (noon Manila) is 04:00 UTC, same for both houses", () => {
    expect(checkOutInstant(dec26).toISOString()).toBe("2026-12-26T04:00:00.000Z");
  });

  it("midnight Manila wall-clock rolls back to the PREVIOUS UTC calendar day", () => {
    // 00:00 Manila on Dec 26 is 16:00 UTC on Dec 25 — the offset subtraction crossing a
    // day boundary is exactly the kind of off-by-one a naive same-day assumption would miss.
    expect(manilaWallClockToUtcInstant(dec26, { hour: 0, minute: 0 }).toISOString()).toBe(
      "2026-12-25T16:00:00.000Z"
    );
  });
});
