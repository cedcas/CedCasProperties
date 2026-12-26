/**
 * Shared DEC-042 check-in/checkout time constants — single source of truth for the facts
 * previously duplicated across src/lib/haven/owner-facts.ts and
 * src/lib/kitchen-checkin-sanitizer.ts: B34 ("Original Haven") check-in is 2:00 PM, B38
 * ("Mickey in Lipa") check-in is 3:00 PM, and checkout is 12:00 PM (noon) at both houses —
 * all Asia/Manila, which is a fixed UTC+8 year-round (no DST). Also maps a listing slug to
 * its physical house, the same B34/B38 grouping documented in src/lib/listings.ts.
 *
 * UGSR (docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md §10/§12 item 11) needed this
 * fact a 4th time and the Owner approved centralizing it instead. Existing enforcement
 * layers were refactored to import from here rather than re-deriving the numbers locally —
 * their wording and regex behavior are unchanged, only where the "2"/"3"/B34-slug facts
 * come from.
 */

export const HOUSE_CODES = ["B34", "B38"] as const;
export type HouseCode = (typeof HOUSE_CODES)[number];

/** Manila is fixed UTC+8 year-round — no DST to account for (see src/lib/dates.ts). */
export const MANILA_UTC_OFFSET_HOURS = 8;

/** Listing slugs belonging to each physical house (DEC-001 shared-inventory grouping). */
export const HOUSE_SLUGS: Record<HouseCode, readonly string[]> = {
  B34: ["cozy-1-bedroom", "spacious-2-bedroom"],
  B38: [
    "mickey-in-lipa--family-staycation--sleeps-7",
    "mickey-in-lipa--family-house--sleeps-11",
    "mickey-in-lipa--full-family-house--sleeps-15",
  ],
};

const SLUG_TO_HOUSE = new Map<string, HouseCode>(
  HOUSE_CODES.flatMap((house) => HOUSE_SLUGS[house].map((slug) => [slug, house] as const))
);

/** The physical house (B34/B38) a listing slug belongs to, or `null` for an unknown slug. */
export function getHouseForSlug(slug: string): HouseCode | null {
  return SLUG_TO_HOUSE.get(slug) ?? null;
}

export interface HouseTime {
  /** 24-hour clock hour, Asia/Manila wall-clock time. */
  hour: number;
  minute: number;
  /** 12-hour clock hour (1-12) — the digit the DEC-042 text guards match/replace. */
  hour12: number;
  /** Guest-facing label, e.g. "2:00 PM". */
  label: string;
}

/** DEC-042: check-in time per house, Asia/Manila. Never 3 PM for B34, never 2 PM for B38. */
export const CHECK_IN_TIME: Record<HouseCode, HouseTime> = {
  B34: { hour: 14, minute: 0, hour12: 2, label: "2:00 PM" },
  B38: { hour: 15, minute: 0, hour12: 3, label: "3:00 PM" },
};

/** DEC-042: checkout is 12:00 PM (noon) at both houses, Asia/Manila. */
export const CHECK_OUT_TIME: HouseTime = { hour: 12, minute: 0, hour12: 12, label: "12:00 PM" };

/**
 * Converts an Asia/Manila wall-clock hour/minute, on a given UTC-midnight calendar date (the
 * stored Booking/GuestStay convention — see src/lib/dates.ts), into the exact UTC instant.
 * Manila has no DST, so this is a fixed offset subtraction.
 */
export function manilaWallClockToUtcInstant(
  calendarDateUtcMidnight: Date,
  time: { hour: number; minute: number }
): Date {
  return new Date(
    calendarDateUtcMidnight.getTime() + (time.hour - MANILA_UTC_OFFSET_HOURS) * 3_600_000 + time.minute * 60_000
  );
}

/** Exact check-in instant for a listing's house, given the stay's check-in calendar date. */
export function checkInInstant(calendarDateUtcMidnight: Date, house: HouseCode): Date {
  return manilaWallClockToUtcInstant(calendarDateUtcMidnight, CHECK_IN_TIME[house]);
}

/** Exact checkout instant (same for both houses) for the stay's check-out calendar date. */
export function checkOutInstant(calendarDateUtcMidnight: Date): Date {
  return manilaWallClockToUtcInstant(calendarDateUtcMidnight, CHECK_OUT_TIME);
}
