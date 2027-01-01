/**
 * Unified Guest Stay Registry (UGSR) — Phase 5 (P06) pure email-enrichment helpers.
 *
 * Everything here is a pure function over plain strings/objects: no Prisma, no IMAP, no
 * clock drift — same testing posture as guest-stay.ts (see
 * docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md §10.1, §11). The DB-backed
 * orchestration (dedupe, matching against existing GuestStay rows, writing
 * ProcessedAirbnbEmail/GuestStay/AdminLog) lives in airbnb-email-sync.ts, which calls into
 * this module for every actual decision.
 *
 * ONE-WAY / ONE-DIRECTION INVARIANT (§11, DEC-049): this module and airbnb-email-sync.ts
 * read Property (for slug→id) only — never Booking, AvailabilityBlock, or
 * ExternalCalendarEvent — and must never be imported by availability.ts,
 * booking-amendment.ts's eligibility logic, or external-calendar-sync.ts. See
 * src/lib/__tests__/guest-stay-one-way-invariant.test.ts.
 *
 * PRIVACY (§9.2, hard rule): never extract, store, or log a phone number, email address,
 * SmartLock PIN, payment amount, or the guest's free-text message, from any Airbnb email,
 * anywhere in this module.
 */

import { toUtcMidnight } from "@/lib/dates";
import { extractAirbnbReservationCode } from "@/lib/guest-stay";
import { normalizeGuestName, splitGuestName } from "@/lib/guest-name";
import { HOUSE_SLUGS } from "@/lib/property-house-hours";

export { extractAirbnbReservationCode };

// ── Whitespace / invisible-character normalization ──────────────────────────
//
// Real Airbnb plain-text bodies carry zero-width/invisible characters (U+034F, U+200C,
// U+200B, U+FEFF, U+00AD, U+00A0, narrow no-break spaces) and a literal `%opentrack%`
// tracking token. Every classifier/extractor below normalizes through this first.

const INVISIBLE_CHARS_RE = /[͏​‌﻿­  ⁠]/g;
const OPENTRACK_RE = /%opentrack%/gi;

/** Strips invisible/zero-width characters and the `%opentrack%` token, collapses whitespace. */
export function normalizeEmailText(text: string | null | undefined): string {
  if (!text) return "";
  return text
    .replace(INVISIBLE_CHARS_RE, "")
    .replace(OPENTRACK_RE, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ── Classification (§8.3 step 2, spec body) ─────────────────────────────────

export type AirbnbEmailClassification =
  | "new_reservation"
  | "modification"
  | "cancellation"
  | "reminder"
  | "unknown";

/**
 * Classifies an already-authenticated Airbnb email by subject (primary signal) and, where
 * the subject is ambiguous, body headline. Alteration REQUESTS (not yet applied) and
 * declined alterations are deliberately "unknown" — recorded, never written as a change,
 * per the spec's explicit "do NOT apply requested dates" instruction. Pending-request and
 * payment-notice/reply subjects are "unknown" too.
 */
export function classifyAirbnbEmail(subject: string, body: string): AirbnbEmailClassification {
  const s = normalizeEmailText(subject);
  const b = normalizeEmailText(body);

  // Alteration REQUESTED (not applied) / declined — never a write, classify as unknown
  // before the broader "wants to change"/"updated" patterns below can misfire.
  if (/\bwants to change (their|your) reservation\b/i.test(s)) return "unknown";
  if (/^declined:\s*request to alter reservation\b/i.test(s)) return "unknown";
  if (/\bpending:\s*reservation request\b/i.test(s)) return "unknown";
  if (/\breminder:\s*reservation request\b/i.test(s)) return "unknown";

  // Cancellation
  if (/^canceled:/i.test(s)) return "cancellation";
  if (/\bcanceled\s*$/i.test(s) && /\breservation\s+HM[A-Z0-9]{8}\b/i.test(s)) return "cancellation";
  if (/^reservation canceled:/i.test(s)) return "cancellation";
  if (/\bRESERVATION CANCELED\b/i.test(b)) return "cancellation";

  // Reminder (check before confirmation — both share "Reservation" prefix)
  if (/^reservation reminder[:\s-]/i.test(s)) return "reminder";
  if (/\bis coming soon!?\s*$/i.test(s)) return "reminder";

  // Confirmation (new reservation)
  if (/^reservation confirmed\s*-/i.test(s)) return "new_reservation";

  // Alteration APPLIED
  if (/^reservation updated\s*$/i.test(s)) return "modification";
  if (/your reservation change was accepted/i.test(s)) return "modification";
  if (/\bAGREED TO CHANGE THEIR RESERVATION\b/i.test(b)) return "modification";

  return "unknown";
}

// ── Reservation code extraction ──────────────────────────────────────────────
//
// `extractAirbnbReservationCode` is re-exported above (from guest-stay.ts, Phase 2/P03) —
// it already extracts only the trailing code from a `hosting/reservations/details/HM…` URL
// and never the adjacent guest PII lines, so Phase 5 reuses it unmodified rather than
// duplicating the regex. Email subjects/bodies also mention the code directly (e.g.
// "Reservation HM12345678 on …", "Declined: … reservation HM12345678") — this second
// pattern covers that case.

const BARE_CODE_RE = /\bHM[A-Z0-9]{8}\b/;

/** Extracts an HM-prefixed confirmation code from a URL (preferred) or bare subject/body text. */
export function extractReservationCodeFromEmail(text: string): string | null {
  const fromUrl = extractAirbnbReservationCode(text);
  if (fromUrl) return fromUrl;
  const bare = BARE_CODE_RE.exec(text);
  return bare ? bare[0] : null;
}

// ── Listing (Property) mapping ───────────────────────────────────────────────

/** The 5 HIL listing slugs this registry knows about, flattened from the house grouping. */
export const KNOWN_LISTING_SLUGS: readonly string[] = [...HOUSE_SLUGS.B34, ...HOUSE_SLUGS.B38];

type ListingMatcher = { slug: string; test: (lower: string) => boolean };

// Case-insensitive keyword matching on distinctive fragments — titles have changed over
// time ("1-BR Haven …" / "Newly Built 1-BR Haven in Lipa City" / "Cozy 1BR Haven | …";
// "Spacious 2BR Getaway | …"; Mickey titles distinguished by Staycation/Sleeps 7,
// Family House/Sleeps 11, Full Family House/Sleeps 15). An ambiguous or unrecognized title
// returns null — never guessed (spec's explicit instruction).
const LISTING_MATCHERS: ListingMatcher[] = [
  {
    slug: "mickey-in-lipa--family-staycation--sleeps-7",
    test: (t) => t.includes("mickey") && (t.includes("staycation") || t.includes("sleeps 7") || t.includes("sleeps-7")),
  },
  {
    slug: "mickey-in-lipa--family-house--sleeps-11",
    test: (t) =>
      t.includes("mickey") &&
      !t.includes("full family") &&
      (t.includes("family house") || t.includes("sleeps 11") || t.includes("sleeps-11")),
  },
  {
    slug: "mickey-in-lipa--full-family-house--sleeps-15",
    test: (t) => t.includes("mickey") && (t.includes("full family") || t.includes("sleeps 15") || t.includes("sleeps-15")),
  },
  {
    slug: "spacious-2-bedroom",
    test: (t) => t.includes("spacious") && (t.includes("2br") || t.includes("2-br") || t.includes("2 bedroom") || t.includes("2br getaway")),
  },
  {
    slug: "cozy-1-bedroom",
    test: (t) =>
      (t.includes("1br") || t.includes("1-br") || t.includes("1 bedroom")) &&
      !t.includes("spacious") &&
      !t.includes("mickey"),
  },
];

/**
 * Maps an Airbnb listing title fragment to one of the 5 HIL Property slugs. Returns null
 * for an unrecognized or ambiguous title — never a guess (spec's explicit requirement).
 */
export function mapListingTitleToPropertySlug(listingTitle: string | null | undefined): string | null {
  if (!listingTitle) return null;
  const lower = normalizeEmailText(listingTitle).toLowerCase();
  const matches = LISTING_MATCHERS.filter((m) => m.test(lower));
  if (matches.length !== 1) return null; // zero or ambiguous (>1) — never guess
  return matches[0].slug;
}

/**
 * Pulls the listing title line out of a confirmation/reminder body: the line immediately
 * before "Entire home/apt". Alteration emails carry the listing name on its own line too,
 * without that anchor — see `findListingSlugByScanningLines` below for that shape.
 */
export function extractListingTitleBeforeEntireHomeApt(body: string): string | null {
  const normalized = normalizeEmailText(body);
  const lines = normalized.split("\n").map((l) => l.trim());
  const idx = lines.findIndex((l) => /^entire home\/apt$/i.test(l));
  if (idx <= 0) return null;
  for (let i = idx - 1; i >= 0; i--) {
    if (lines[i]) return lines[i];
  }
  return null;
}

/**
 * Fallback listing lookup for bodies with no "Entire home/apt" anchor — alteration-applied
 * emails ("Reservation updated", "Your reservation change was accepted") carry the listing
 * title on its own line but never that anchor. Scans every body line through
 * `mapListingTitleToPropertySlug` and uses the result only if EXACTLY ONE distinct slug
 * matched across the whole body — never a guess. A body that happens to match two different
 * listings (or none) returns null, same as the anchor-based extractor.
 */
export function findListingSlugByScanningLines(body: string): string | null {
  const normalized = normalizeEmailText(body);
  const lines = normalized.split("\n").map((l) => l.trim()).filter(Boolean);
  const slugs = new Set<string>();
  for (const line of lines) {
    const slug = mapListingTitleToPropertySlug(line);
    if (slug) slugs.add(slug);
  }
  return slugs.size === 1 ? [...slugs][0] : null;
}

// ── Guest name extraction ────────────────────────────────────────────────────

export interface GuestNameParts {
  firstName: string | null;
  lastName: string | null;
}

/**
 * Splits "Jane Doe" into { firstName: "Jane", lastName: "Doe" }; one token → first name only.
 * DEC-052: the name is normalized (proper-cased, invisible characters stripped, a trailing
 * pronoun parenthetical removed) before splitting, so a real Airbnb body's ALL-CAPS headline
 * ("GUEST A AGREED TO CHANGE THEIR RESERVATION") never lands in the registry shouting.
 */
function splitName(name: string): GuestNameParts {
  const normalized = normalizeGuestName(normalizeEmailText(name));
  if (!normalized) return { firstName: null, lastName: null };
  const { first, last } = splitGuestName(normalized);
  return { firstName: first, lastName: last };
}

/**
 * Extracts a guest name from a subject line ("Reservation confirmed - <Name> arrives …",
 * "Reservation reminder: <Name> is coming soon!") or a modification body headline
 * ("<NAME> AGREED TO CHANGE THEIR RESERVATION"). Never pulls from the guest's free-text
 * message (there is none in this input — the caller must never pass that text in).
 */
export function extractGuestNameFromEmail(subject: string, body: string): GuestNameParts {
  const s = normalizeEmailText(subject);
  const b = normalizeEmailText(body);

  const confirmed = /^reservation confirmed\s*-\s*(.+?)\s+arrives\b/i.exec(s);
  if (confirmed) return splitName(confirmed[1]);

  const reminder = /^reservation reminder:\s*(.+?)\s+is coming soon!?\s*$/i.exec(s);
  if (reminder) return splitName(reminder[1]);

  const headline = /^(.+?)\s+AGREED TO CHANGE THEIR RESERVATION\b/im.exec(b);
  if (headline) return splitName(headline[1]);

  return { firstName: null, lastName: null };
}

// ── Guest count extraction ───────────────────────────────────────────────────

/**
 * Parses a "GUESTS" line value, e.g. "9 adults", "2 adults, 3 children",
 * "4 adults, 1 child, 1 infant" — count = adults + children, EXCLUDING infants (spec's
 * explicit rule). Returns null if nothing matches.
 */
export function parseGuestCountLine(line: string): number | null {
  const normalized = normalizeEmailText(line).toLowerCase();
  const adultsMatch = /(\d+)\s+adults?/.exec(normalized);
  const childrenMatch = /(\d+)\s+child(?:ren)?/.exec(normalized);
  const adults = adultsMatch ? Number(adultsMatch[1]) : 0;
  const children = childrenMatch ? Number(childrenMatch[1]) : 0;
  if (!adultsMatch && !childrenMatch) return null;
  return adults + children;
}

/**
 * Index of the next non-blank line at or after `fromIdx`, or `lines.length` if none remain.
 * A real Airbnb body sometimes carries a blank line between a block header ("Check-in
 * Checkout", "GUESTS") and its value line — the header/value pair is never actually adjacent
 * by assumption alone, so every line-based extractor below scans forward over blank lines
 * instead of reading `lines[idx + 1]` directly.
 */
function nextNonBlankLineIndex(lines: string[], fromIdx: number): number {
  let i = fromIdx;
  while (i < lines.length && lines[i] === "") i++;
  return i;
}

/** Finds and parses the "GUESTS" block value out of a confirmation/reminder body. */
export function extractGuestCountFromBody(body: string): number | null {
  const normalized = normalizeEmailText(body);
  const lines = normalized.split("\n").map((l) => l.trim());
  const idx = lines.findIndex((l) => /^GUESTS$/i.test(l));
  if (idx === -1) return null;
  const valueIdx = nextNonBlankLineIndex(lines, idx + 1);
  if (valueIdx >= lines.length) return null;
  return parseGuestCountLine(lines[valueIdx]);
}

// ── Date extraction ───────────────────────────────────────────────────────────

const MONTH_NAMES: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

function monthIndex(name: string): number | null {
  const key = name.slice(0, 3).toLowerCase();
  return key in MONTH_NAMES ? MONTH_NAMES[key] : null;
}

/**
 * Builds a UTC-midnight Date from a month/day, inferring the year from `emailDate` when
 * none is given (reminder bodies often omit it, e.g. "Mon, Dec 28"). Tries the email's own
 * year plus one year on either side and picks whichever lands CLOSEST in absolute time to
 * `emailDate` — correctly handles both the common case (a reminder a few days before an
 * imminent stay) and a December/January year-boundary wrap in either direction, without
 * guessing a "forward-only" bias that would misfire on the wrap.
 */
function resolveYearlessDate(month: number, day: number, emailDate: Date): Date {
  const emailYear = emailDate.getUTCFullYear();
  const candidates = [emailYear - 1, emailYear, emailYear + 1].map((year) => Date.UTC(year, month, day));
  let best = candidates[1];
  let bestDiff = Math.abs(candidates[1] - emailDate.getTime());
  for (const candidate of [candidates[0], candidates[2]]) {
    const diff = Math.abs(candidate - emailDate.getTime());
    if (diff < bestDiff) {
      best = candidate;
      bestDiff = diff;
    }
  }
  return toUtcMidnight(new Date(best));
}

export interface ExtractedDateRange {
  checkInDate: Date | null;
  checkOutDate: Date | null;
}

/**
 * Extracts the Check-in/Checkout block from a confirmation/reminder body:
 *   Check-in  Checkout
 *   Mon, Dec 28   Tue, Dec 29
 * The year is optional on either side; `, yyyy` is read if present, otherwise inferred from
 * `emailDate`. Checkout is stored exclusive, same convention as everywhere else — the parsed
 * checkout day itself is the exclusive end, so no +1 is applied (Airbnb's "Checkout" date is
 * already the departure day, matching Booking.checkOut's convention).
 */
export function extractCheckInCheckOutDates(body: string, emailDate: Date): ExtractedDateRange {
  const normalized = normalizeEmailText(body);
  const lines = normalized.split("\n").map((l) => l.trim());
  const idx = lines.findIndex((l) => /^check-?in\s+checkout$/i.test(l));
  if (idx === -1) return { checkInDate: null, checkOutDate: null };

  const valueIdx = nextNonBlankLineIndex(lines, idx + 1);
  if (valueIdx >= lines.length) return { checkInDate: null, checkOutDate: null };

  const dateLine = lines[valueIdx];
  const re = /([A-Za-z]{3,9})\s+(\d{1,2})(?:,\s*(\d{4}))?/g;
  const matches = [...dateLine.matchAll(re)];
  if (matches.length < 2) return { checkInDate: null, checkOutDate: null };

  const toDate = ([, monthName, dayStr, yearStr]: RegExpMatchArray): Date | null => {
    const month = monthIndex(monthName);
    const day = Number(dayStr);
    if (month === null || !day) return null;
    if (yearStr) return toUtcMidnight(new Date(Date.UTC(Number(yearStr), month, day)));
    return resolveYearlessDate(month, day, emailDate);
  };

  return {
    checkInDate: toDate(matches[0]),
    checkOutDate: toDate(matches[1]),
  };
}

/**
 * Extracts a cancellation-email date range, e.g. "Dec 25 – 27, 3 guests" (same month) or
 * "Dec 30 – Jan 2, 2027, 2 guests" (spans months/years) immediately after a "Listing #<id>"
 * line. Checkout is exclusive, matching the "Dec 25 – 27" meaning nights of the 25th/26th,
 * departing the 27th.
 */
export function extractCancellationDateRange(body: string, emailDate: Date): ExtractedDateRange {
  const normalized = normalizeEmailText(body);
  const re =
    /([A-Za-z]{3,9})\s+(\d{1,2})\s*[–-]\s*(?:([A-Za-z]{3,9})\s+)?(\d{1,2})(?:,\s*(\d{4}))?\s*,\s*\d+\s+guests?/i;
  const match = re.exec(normalized);
  if (!match) return { checkInDate: null, checkOutDate: null };

  const [, startMonthName, startDayStr, endMonthName, endDayStr, yearStr] = match;
  const startMonth = monthIndex(startMonthName);
  const endMonth = endMonthName ? monthIndex(endMonthName) : startMonth;
  const startDay = Number(startDayStr);
  const endDay = Number(endDayStr);
  if (startMonth === null || endMonth === null || !startDay || !endDay) {
    return { checkInDate: null, checkOutDate: null };
  }

  if (yearStr) {
    // The single captured year belongs to the LATER (checkout) side of the range. A
    // month-spanning range ("Dec 30 – Jan 2, 2027") means the earlier (check-in) side is
    // the year before — detected by the month number going backwards (Dec > Jan).
    const year = Number(yearStr);
    const wraps = endMonth < startMonth;
    const checkInDate = toUtcMidnight(new Date(Date.UTC(wraps ? year - 1 : year, startMonth, startDay)));
    const checkOutDate = toUtcMidnight(new Date(Date.UTC(year, endMonth, endDay)));
    return { checkInDate, checkOutDate };
  }

  // No explicit year at all: resolveYearlessDate's "closest absolute instant to emailDate"
  // rule independently rolls a month-spanning range ("Dec 30 – Jan 2") into the next year on
  // the checkout side — Jan 2 of the FOLLOWING year is nearer a late-December emailDate than
  // Jan 2 of the same or previous year — with no separate special case needed.
  return {
    checkInDate: resolveYearlessDate(startMonth, startDay, emailDate),
    checkOutDate: resolveYearlessDate(endMonth, endDay, emailDate),
  };
}

// ── Structured extraction (ties the above together per classification) ─────

export interface AirbnbEmailExtractedFields {
  reservationCode: string | null;
  propertySlug: string | null;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestCount: number | null;
  checkInDate: Date | null;
  checkOutDate: Date | null;
}

/**
 * Extracts every field this registry cares about from one classified email. Never extracts
 * or returns a phone number, email address, PIN, payment amount, or free-text message —
 * those fields simply do not exist on this type.
 */
export function extractAirbnbEmailFields(
  classification: AirbnbEmailClassification,
  subject: string,
  body: string,
  emailDate: Date
): AirbnbEmailExtractedFields {
  const normalizedSubject = normalizeEmailText(subject);
  const normalizedBody = normalizeEmailText(body);
  const reservationCode =
    extractReservationCodeFromEmail(normalizedBody) || extractReservationCodeFromEmail(normalizedSubject);

  const listingTitle = extractListingTitleBeforeEntireHomeApt(normalizedBody);
  // Alteration-applied emails have no "Entire home/apt" anchor (§7 review fix) — fall back to
  // scanning every body line, used only when exactly one listing slug matches. Scoped to
  // `modification` only: a cancellation body's free-form "Unfortunately, your guest ..."
  // sentence is guest free-text that must never be scanned for a listing match, and a
  // confirmation/reminder body always carries the anchor, so neither needs this fallback.
  const propertySlug =
    mapListingTitleToPropertySlug(listingTitle) ??
    (classification === "modification" ? findListingSlugByScanningLines(normalizedBody) : null);

  const { firstName, lastName } = extractGuestNameFromEmail(normalizedSubject, normalizedBody);

  if (classification === "cancellation") {
    const { checkInDate, checkOutDate } = extractCancellationDateRange(normalizedBody, emailDate);
    return {
      reservationCode,
      propertySlug,
      guestFirstName: firstName,
      guestLastName: lastName,
      guestCount: null,
      checkInDate,
      checkOutDate,
    };
  }

  const { checkInDate, checkOutDate } = extractCheckInCheckOutDates(normalizedBody, emailDate);
  const guestCount = extractGuestCountFromBody(normalizedBody);

  return {
    reservationCode,
    propertySlug,
    guestFirstName: firstName,
    guestLastName: lastName,
    guestCount,
    checkInDate,
    checkOutDate,
  };
}
