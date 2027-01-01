/**
 * Admin Reports — Payroll (Phase 1), Jan 2027. Pure date/run-key math only: no Prisma, no
 * I/O — same testing posture as guest-stay.ts. See docs/claude/HIL_FEAT_Admin_Payroll_Report.md
 * and DEC-050.
 *
 * A payroll "run" is either the 1st–15th or the 16th–end of a calendar month, Asia/Manila.
 * `allocateNights` is the Owner's final (Jan 1, 2027) rule for how a stay's nights are
 * attributed to one or more runs:
 *
 *   - Under 15 total nights: the WHOLE stay (every night) goes to the run containing its
 *     START date, even if the stay crosses into the next run's window. Never split.
 *   - 15 or more total nights: split by NIGHT DATE — each run gets exactly the nights whose
 *     calendar date falls inside that run's window. This can touch more than 2 runs for a
 *     long enough stay; there is no cap.
 *
 * These two rules are genuinely different algorithms, not one rule with a cutoff applied
 * after the fact: a 14-night Jan 10 → Jan 24 stay must stay whole in the Jan 1–15 run despite
 * 9 of its nights falling after the 15th, while a 16-night Jan 1 → Jan 17 stay must split
 * 15/1. Swapping the branch order or trying to express both with a single per-night loop
 * reintroduces the bug this rule was written to avoid.
 */

import { toUtcMidnight, nightsBetween, eachNightUtc } from "@/lib/dates";

/** A stay is split into a second (or third, …) run starting at this many total nights. */
const SPLIT_THRESHOLD_NIGHTS = 15;

export interface RunKeyParts {
  year: number;
  month: number; // 1-12
  half: 1 | 2;
}

/** `"2027-01-H1"` — sorts chronologically as a plain string (4-digit year, zero-padded month). */
export function formatRunKey({ year, month, half }: RunKeyParts): string {
  return `${year}-${String(month).padStart(2, "0")}-H${half}`;
}

const RUN_KEY_RE = /^(\d{4})-(\d{2})-H([12])$/;

/** Inverse of {@link formatRunKey}. Throws on a malformed key — callers control the format. */
export function parseRunKey(runKey: string): RunKeyParts {
  const match = RUN_KEY_RE.exec(runKey);
  if (!match) throw new Error(`Invalid payroll run key: ${runKey}`);
  return { year: Number(match[1]), month: Number(match[2]), half: Number(match[3]) as 1 | 2 };
}

/** Last calendar day of a month (28/29/30/31), leap years included. `month` is 1-12. */
export function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Which run (1st–15th or 16th–end) a UTC-midnight calendar date falls in. */
export function runKeyForDate(date: Date): string {
  const d = toUtcMidnight(date);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  return formatRunKey({ year, month, half: day <= 15 ? 1 : 2 });
}

/** The run immediately following `parts` — H1 → H2 same month; H2 → H1 next month (with year rollover). */
export function nextRunKeyParts({ year, month, half }: RunKeyParts): RunKeyParts {
  if (half === 1) return { year, month, half: 2 };
  if (month === 12) return { year: year + 1, month: 1, half: 1 };
  return { year, month: month + 1, half: 1 };
}

/** The run immediately before `parts` — inverse of {@link nextRunKeyParts}. */
export function previousRunKeyParts({ year, month, half }: RunKeyParts): RunKeyParts {
  if (half === 2) return { year, month, half: 1 };
  if (month === 1) return { year: year - 1, month: 12, half: 2 };
  return { year, month: month - 1, half: 2 };
}

/** `[start, end)` UTC-midnight window covered by a run — `end` is the first day of the next run. */
export function runWindow({ year, month, half }: RunKeyParts): { start: Date; end: Date } {
  const start = new Date(Date.UTC(year, month - 1, half === 1 ? 1 : 16));
  const end =
    half === 1
      ? new Date(Date.UTC(year, month - 1, 16))
      : new Date(Date.UTC(year, month, 1)); // day 1 of next month — Date.UTC normalizes month=12
  return { start, end };
}

export interface NightAllocation {
  runKey: string;
  nights: number;
}

export interface AllocatableStay {
  checkInDate: Date;
  checkOutDate: Date; // exclusive
}

/**
 * Splits one stay's nights across one or more payroll runs per the Owner's Jan 1, 2027
 * rule (see module doc comment). Returns allocations sorted chronologically by run key.
 * Returns `[]` for a non-positive-length stay (checkOut <= checkIn) — nothing to allocate.
 */
export function allocateNights(stay: AllocatableStay): NightAllocation[] {
  const checkIn = toUtcMidnight(stay.checkInDate);
  const checkOut = toUtcMidnight(stay.checkOutDate);
  const totalNights = nightsBetween(checkIn, checkOut);
  if (totalNights <= 0) return [];

  if (totalNights < SPLIT_THRESHOLD_NIGHTS) {
    return [{ runKey: runKeyForDate(checkIn), nights: totalNights }];
  }

  const counts = new Map<string, number>();
  for (const night of eachNightUtc(checkIn, checkOut)) {
    const key = runKeyForDate(night);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([runKey, nights]) => ({ runKey, nights }));
}

/**
 * Which run (if any) the auto-save cron should generate and lock for a given Manila "today"
 * — the 15th locks that month's 1st-half run (it has just ended), and the last day of the
 * month locks that month's 2nd-half run. Returns `null` on every other day. Pure: the caller
 * passes in Manila "today" (see src/lib/dates.ts's `todayInManila`) rather than this module
 * computing a timezone itself.
 */
export function runToGenerateForManilaToday(manilaToday: Date): RunKeyParts | null {
  const d = toUtcMidnight(manilaToday);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  if (day === 15) return { year, month, half: 1 };
  if (day === lastDayOfMonth(year, month)) return { year, month, half: 2 };
  return null;
}
