import { describe, it, expect } from "vitest";
import {
  buildQuoteValueParams,
  quoteKey,
  shouldFireViewQuote,
  type QuoteIdentity,
} from "@/lib/ga4-checkout-funnel";

describe("buildQuoteValueParams", () => {
  it("builds property/value/currency, rounding the total", () => {
    expect(buildQuoteValueParams("mickey-in-lipa", 3599.6)).toEqual({
      property: "mickey-in-lipa",
      value: 3600,
      currency: "PHP",
    });
  });

  it("is the same shape for both view_quote and begin_checkout — one builder, no drift", () => {
    const viewQuote = buildQuoteValueParams("cozy-1-bedroom", 5000);
    const beginCheckout = buildQuoteValueParams("cozy-1-bedroom", 5000);
    expect(viewQuote).toEqual(beginCheckout);
  });
});

describe("quoteKey / shouldFireViewQuote", () => {
  const base: QuoteIdentity = {
    checkIn: "2026-12-10",
    checkOut: "2026-12-12",
    guests: 2,
    stayTotal: 5000,
  };

  it("fires on the first quote (no prior key)", () => {
    expect(shouldFireViewQuote(null, base)).toBe(true);
  });

  it("does not re-fire for the identical quote on a re-render", () => {
    const key = quoteKey(base);
    expect(shouldFireViewQuote(key, base)).toBe(false);
  });

  it("fires again when check-in changes", () => {
    const key = quoteKey(base);
    expect(shouldFireViewQuote(key, { ...base, checkIn: "2026-12-11" })).toBe(true);
  });

  it("fires again when check-out changes", () => {
    const key = quoteKey(base);
    expect(shouldFireViewQuote(key, { ...base, checkOut: "2026-12-13" })).toBe(true);
  });

  it("fires again when guests changes", () => {
    const key = quoteKey(base);
    expect(shouldFireViewQuote(key, { ...base, guests: 3 })).toBe(true);
  });

  it("fires again when the total changes (e.g. a rate override loaded in)", () => {
    const key = quoteKey(base);
    expect(shouldFireViewQuote(key, { ...base, stayTotal: 5500 })).toBe(true);
  });

  it("treats a fractional total the same as its rounded value — no re-fire on rounding noise", () => {
    const key = quoteKey(base); // stayTotal: 5000
    expect(shouldFireViewQuote(key, { ...base, stayTotal: 5000.4 })).toBe(false);
  });
});
