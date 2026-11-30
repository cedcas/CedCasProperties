/**
 * Pure CTA readiness/label logic for the listing-page booking widget
 * (src/components/ui/BookingCard.tsx). Extracted so the DEC-034 behavior
 * change — the CTA no longer waits on a property-rules checkbox, only on
 * dates and availability — is unit-testable without a DOM/React renderer
 * (this repo has no component-rendering test harness; pure functions are the
 * established pattern for anything that needs CI coverage).
 *
 * Property-rules agreement moved to checkout (BookingForm.tsx's form and
 * payment steps already gate on it there) — notice there is no rules/agreed
 * parameter here at all, which is the fix: this function cannot reintroduce
 * that gate by accident.
 */
export type BookingAvailability = "idle" | "checking" | "available" | "unavailable";

export type BookingCtaState = {
  notPriced: boolean;
  availability: BookingAvailability;
  nights: number;
  stayTotal: number;
};

export function isBookingCtaDisabled(state: Pick<BookingCtaState, "notPriced" | "availability">): boolean {
  return state.notPriced || state.availability === "unavailable" || state.availability === "checking";
}

/**
 * True once the widget has a priced, available quote to show — dates picked,
 * availability confirmed, a known stay total. Added 2026-11-30 (DEC-039) to
 * drive the mobile sticky bar's quote-total + Book CTA variant and the
 * `view_quote` GA4 event, both gated on the same definition of "a quote is
 * showing" so they can't disagree.
 */
export function isQuoteReady(state: Pick<BookingCtaState, "notPriced" | "availability" | "nights">): boolean {
  return !state.notPriced && state.availability === "available" && state.nights > 0;
}

export function bookingCtaLabel(state: BookingCtaState): string {
  if (state.notPriced) return "Not Available Yet";
  if (state.availability === "unavailable") return "Dates Not Available";
  if (state.nights > 0) return `Book — ₱${Math.round(state.stayTotal).toLocaleString()}`;
  return "Continue to Book";
}
