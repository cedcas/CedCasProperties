import { describe, it, expect } from "vitest";
import {
  HOURLY_FEE_RATE_MICKEY,
  HOURLY_FEE_RATE_ORIGINAL_HAVEN,
  HOURLY_FEE_RATES_DESCRIPTION,
  hourlyFeeRateFor,
  hourlyFeeLabelFor,
  buildHourlyFeeDescription,
  isHourlyFeeType,
  isValidHours,
} from "@/lib/hourly-fee";

describe("hourly-fee", () => {
  it("publishes a flat ₱200/hr for both Mickey in Lipa and Original Haven in Lipa (DEC-043)", () => {
    expect(HOURLY_FEE_RATE_MICKEY).toBe(200);
    expect(HOURLY_FEE_RATE_ORIGINAL_HAVEN).toBe(200);
  });

  describe("hourlyFeeRateFor", () => {
    it("returns ₱200 for every Mickey in Lipa (B38) slug", () => {
      expect(hourlyFeeRateFor("mickey-in-lipa--family-staycation--sleeps-7")).toBe(200);
      expect(hourlyFeeRateFor("mickey-in-lipa--family-house--sleeps-11")).toBe(200);
      expect(hourlyFeeRateFor("mickey-in-lipa--full-family-house--sleeps-15")).toBe(200);
      expect(hourlyFeeRateFor({ slug: "mickey-in-lipa--family-house--sleeps-11" })).toBe(200);
    });

    it("returns ₱200 for both Original Haven in Lipa (B34) slugs", () => {
      expect(hourlyFeeRateFor("cozy-1-bedroom")).toBe(200);
      expect(hourlyFeeRateFor("spacious-2-bedroom")).toBe(200);
      expect(hourlyFeeRateFor({ slug: "cozy-1-bedroom" })).toBe(200);
    });

    it("never silently defaults an unrecognized or missing listing to 200", () => {
      expect(hourlyFeeRateFor("some-future-listing")).toBeNull();
      expect(hourlyFeeRateFor(undefined)).toBeNull();
      expect(hourlyFeeRateFor(null)).toBeNull();
      expect(hourlyFeeRateFor({})).toBeNull();
      expect(hourlyFeeRateFor("some-future-listing")).not.toBe(200);
    });
  });

  describe("hourlyFeeLabelFor", () => {
    it("states ₱200/hour for any known listing", () => {
      expect(hourlyFeeLabelFor("mickey-in-lipa--family-house--sleeps-11")).toBe("₱200/hour");
      expect(hourlyFeeLabelFor("cozy-1-bedroom")).toBe("₱200/hour");
    });

    it("states the same flat ₱200/hour description when the listing is unknown — never the old per-listing split", () => {
      expect(hourlyFeeLabelFor(undefined)).toBe(HOURLY_FEE_RATES_DESCRIPTION);
      expect(HOURLY_FEE_RATES_DESCRIPTION).toContain("₱200/hour");
      expect(HOURLY_FEE_RATES_DESCRIPTION).not.toContain("₱400");
      expect(HOURLY_FEE_RATES_DESCRIPTION).not.toContain("₱300");
    });
  });

  it("accepts only the two known fee types", () => {
    expect(isHourlyFeeType("early_checkin")).toBe(true);
    expect(isHourlyFeeType("late_checkout")).toBe(true);
    expect(isHourlyFeeType("damage")).toBe(false);
    expect(isHourlyFeeType(undefined)).toBe(false);
    expect(isHourlyFeeType(null)).toBe(false);
  });

  it("accepts only whole positive hours", () => {
    expect(isValidHours(1)).toBe(true);
    expect(isValidHours(6)).toBe(true);
    expect(isValidHours(0)).toBe(false);
    expect(isValidHours(-2)).toBe(false);
    expect(isValidHours(1.5)).toBe(false);
    expect(isValidHours(NaN)).toBe(false);
    expect(isValidHours("3")).toBe(false); // must already be a number, not a numeric string
    expect(isValidHours(undefined)).toBe(false);
  });

  it("builds a description that includes the type, hours, and the given rate", () => {
    expect(buildHourlyFeeDescription("early_checkin", 3, 200)).toBe(
      "Early Check-In — 3 hours (₱200/hr)"
    );
    expect(buildHourlyFeeDescription("late_checkout", 1, 200)).toBe(
      "Late Checkout — 1 hour (₱200/hr)"
    );
  });
});
