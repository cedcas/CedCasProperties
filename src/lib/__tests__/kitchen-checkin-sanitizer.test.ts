import { describe, expect, it } from "vitest";
import {
  rewriteStoveToInduction,
  rewriteB34CheckInTime,
  sanitizeListingCopy,
  sanitizeListingCopyDeep,
} from "../kitchen-checkin-sanitizer";

describe("rewriteStoveToInduction", () => {
  it("rewrites the exact live Spacious 2BR stale string", () => {
    expect(rewriteStoveToInduction("Stove (gas) with ventilation hood")).toBe(
      "Induction cooktop with ventilation hood"
    );
  });

  it("rewrites the exact live Cozy 1BR stale string", () => {
    expect(rewriteStoveToInduction("Stove (gas) with ventilation")).toBe("Induction cooktop with ventilation");
  });

  it("rewrites the exact live Mickey stale string", () => {
    expect(rewriteStoveToInduction("Stove with ventilation, refrigerator with freezer")).toBe(
      "Induction cooktop with ventilation, refrigerator with freezer"
    );
  });

  it("rewrites the B34 cook-FAQ 'Full stove' wording", () => {
    expect(rewriteStoveToInduction("Yes. Full stove, full kitchen, all cookware.")).toBe(
      "Yes. Induction cooktop, full kitchen, all cookware."
    );
  });

  it("rewrites the Mickey cook-FAQ 'kitchen with stove,' wording", () => {
    expect(
      rewriteStoveToInduction("Yes. Full kitchen with stove, fridge, and cookware, plus a large dining area.")
    ).toBe("Yes. Full kitchen with an induction cooktop, fridge, and cookware, plus a large dining area.");
  });

  it("rewrites the imageAlt 'with stove fridge' wording", () => {
    expect(rewriteStoveToInduction("Full kitchen with stove fridge and cookware at HavenInLipa")).toBe(
      "Full kitchen with induction cooktop, fridge and cookware at HavenInLipa"
    );
  });

  it("rewrites the bestForSegments 'Stove and fridge' wording", () => {
    expect(rewriteStoveToInduction("Stove and fridge mean snacks and milk on demand.")).toBe(
      "Induction cooktop and fridge mean snacks and milk on demand."
    );
  });

  it("works on a JSON.stringify'd amenityDetails string", () => {
    const raw = JSON.stringify([{ section: "Kitchen (full)", items: ["Stove (gas) with ventilation hood"] }]);
    const sanitized = rewriteStoveToInduction(raw);
    expect(JSON.parse(sanitized)).toEqual([
      { section: "Kitchen (full)", items: ["Induction cooktop with ventilation hood"] },
    ]);
  });

  it("never touches unrelated English containing similar letters ('stay', 'best')", () => {
    const input = "The best stay yet — stayed for a week, best decision.";
    expect(rewriteStoveToInduction(input)).toBe(input);
  });

  it("is a no-op on text with no stove/gas mention", () => {
    const input = "Induction cooktop with ventilation hood, refrigerator with freezer.";
    expect(rewriteStoveToInduction(input)).toBe(input);
  });
});

describe("rewriteB34CheckInTime", () => {
  it("rewrites a B34 (cozy-1-bedroom) '3pm check-in' prose mention to 2pm", () => {
    expect(rewriteB34CheckInTime("Check-in is at 3pm.", "cozy-1-bedroom")).toBe("Check-in is at 2pm.");
  });

  it("rewrites a B34 (spacious-2-bedroom) '3:00 PM' housePolicies-style field to 2:00 PM", () => {
    const raw = `{"checkInTime":"3:00 PM onwards","checkOutTime":"12:00 PM (noon)"}`;
    expect(rewriteB34CheckInTime(raw, "spacious-2-bedroom")).toBe(
      `{"checkInTime":"2:00 PM onwards","checkOutTime":"12:00 PM (noon)"}`
    );
  });

  it("never rewrites a Mickey/B38 slug's correct 3 PM check-in", () => {
    const raw = "Check-in is at 3:00 PM onwards.";
    expect(rewriteB34CheckInTime(raw, "mickey-in-lipa--family-staycation--sleeps-7")).toBe(raw);
  });

  it("leaves an unrelated slug's text untouched", () => {
    const raw = "Check-in is at 3:00 PM onwards.";
    expect(rewriteB34CheckInTime(raw, "some-other-slug")).toBe(raw);
  });

  it("does not touch a B34 checkout time (12 noon), only check-in", () => {
    const raw = "Check-out is 12:00 PM (noon). Check-in is at 3:00 PM.";
    expect(rewriteB34CheckInTime(raw, "cozy-1-bedroom")).toBe(
      "Check-out is 12:00 PM (noon). Check-in is at 2:00 PM."
    );
  });
});

describe("sanitizeListingCopy", () => {
  it("fixes both a gas-stove mention and a B34 3pm check-in mention in one pass", () => {
    const raw = "Check-in is at 3pm. Kitchen: Stove (gas) with ventilation hood.";
    expect(sanitizeListingCopy(raw, "cozy-1-bedroom")).toBe(
      "Check-in is at 2pm. Kitchen: Induction cooktop with ventilation hood."
    );
  });

  it("fixes the gas-stove mention but not check-in time for a Mickey slug", () => {
    const raw = "Check-in is at 3:00 PM. Kitchen: Stove with ventilation, refrigerator with freezer.";
    expect(sanitizeListingCopy(raw, "mickey-in-lipa--family-staycation--sleeps-7")).toBe(
      "Check-in is at 3:00 PM. Kitchen: Induction cooktop with ventilation, refrigerator with freezer."
    );
  });
});

describe("sanitizeListingCopyDeep", () => {
  it("walks an already-parsed amenityDetails array and rewrites every string leaf", () => {
    const value = [
      { section: "Kitchen (full)", items: ["Stove (gas) with ventilation hood", "Refrigerator with freezer"] },
    ];
    expect(sanitizeListingCopyDeep(value, "spacious-2-bedroom")).toEqual([
      { section: "Kitchen (full)", items: ["Induction cooktop with ventilation hood", "Refrigerator with freezer"] },
    ]);
  });

  it("leaves non-string leaves (numbers, booleans, null) unchanged", () => {
    const value = { maxGuests: 9, notes: null, active: true };
    expect(sanitizeListingCopyDeep(value, "spacious-2-bedroom")).toEqual(value);
  });
});
