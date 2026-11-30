"use client";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

/**
 * Shares the listing-page quote (dates/guests/total, once priced and
 * available) between BookingCard (the single state owner) and
 * StickyBookingBar (mobile-only), without mounting a second BookingCard or
 * threading quote state through page.tsx — a server component that cannot
 * hold the state itself. Added 2026-11-30 (DEC-039) so the sticky bar can
 * show the stay total and a Book CTA instead of "Check Availability" once a
 * quote is ready, fixing the mobile fold issue (quote total + CTA buried
 * below the property-details list, with no always-visible fallback once the
 * default sticky bar hides itself under #book).
 */
export interface BookingQuote {
  checkIn: string;
  checkOut: string;
  guests: number;
  nights: number;
  stayTotal: number;
}

interface BookingQuoteContextValue {
  quote: BookingQuote | null;
  setQuote: (quote: BookingQuote | null) => void;
}

const noop = () => {};

const BookingQuoteContext = createContext<BookingQuoteContextValue | null>(null);

export function BookingQuoteProvider({ children }: { children: ReactNode }) {
  const [quote, setQuote] = useState<BookingQuote | null>(null);
  const value = useMemo(() => ({ quote, setQuote }), [quote]);
  return <BookingQuoteContext.Provider value={value}>{children}</BookingQuoteContext.Provider>;
}

/** Falls back to an inert no-op outside a provider, so neither consumer can crash the page. */
export function useBookingQuote(): BookingQuoteContextValue {
  const ctx = useContext(BookingQuoteContext);
  if (!ctx) return { quote: null, setQuote: noop };
  return ctx;
}
