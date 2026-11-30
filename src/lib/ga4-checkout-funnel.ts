/**
 * Pure helpers for the two checkout-funnel GA4 events added 2026-11-30
 * (DEC-039): `view_quote` (a priced quote is shown on the listing widget)
 * and `begin_checkout` (the guest clicks Book from that quote, starting
 * checkout). Kept separate from analytics.ts, following the ga4-purchase.ts
 * precedent, so param-building and the once-per-quote guard are
 * unit-testable without stubbing gtag.
 *
 * Both events share the same param shape (`property`, `value`, `currency`),
 * so one builder covers both — see
 * docs/HIL Website Technical Specification.md -> GA4 Analytics Events.
 */

// Intersected with Record<string, unknown> so this is directly assignable to
// track()'s GtagParams without a cast (same pattern as ga4-purchase.ts's PurchaseParams).
export type FunnelValueParams = Record<string, unknown> & {
  property: string;
  value: number;
  currency: "PHP";
};

/** Shared by `view_quote` and `begin_checkout` — same figure the CTA label shows. */
export function buildQuoteValueParams(propertySlug: string, stayTotal: number): FunnelValueParams {
  return {
    property: propertySlug,
    value: Math.round(stayTotal),
    currency: "PHP",
  };
}

export interface QuoteIdentity {
  checkIn: string;
  checkOut: string;
  guests: number;
  stayTotal: number;
}

/**
 * Identifies a distinct priced quote so `view_quote` fires once per quote,
 * not on every re-render while the same dates/guests/total are on screen.
 */
export function quoteKey(quote: QuoteIdentity): string {
  return `${quote.checkIn}|${quote.checkOut}|${quote.guests}|${Math.round(quote.stayTotal)}`;
}

/** True when `next` is a different quote from the last one that fired `view_quote`. */
export function shouldFireViewQuote(lastFiredKey: string | null, next: QuoteIdentity): boolean {
  return quoteKey(next) !== lastFiredKey;
}
