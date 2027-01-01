/**
 * UGSR Phase 5 extension (DEC-053) — automatic guest-name/guest-count backfill for existing
 * name-less Airbnb `GuestStay` rows, sourced from the same Reservation mailbox the regular
 * `sync-airbnb-emails` cron already polls. Pure selection/decision logic only — no Prisma, no
 * IMAP; the DB + IMAP orchestration lives in airbnb-email-sync.ts / airbnb-email-imap.ts,
 * mirroring this codebase's existing pure/impure split (guest-stay.ts/guest-stay-sync.ts,
 * airbnb-email-match.ts/airbnb-email-sync.ts).
 *
 * Deliberately NARROWER than the regular email-sync write path (airbnb-email-match.ts):
 * fills ONLY a blank guestFirstName+guestLastName pair (and, incidentally, a blank
 * guestCount, from the same matched email) — matched by an EXACT confirmation-code equality
 * check, never a date fallback. Never creates or cancels a stay, never touches dates or
 * reservationStatus, and never overwrites an existing non-blank value.
 */

import { isBlankGuestName } from "@/lib/guest-name";

/** Hard cap on how many candidate rows one cron run will attempt — see
 *  `selectNameBackfillCandidates`'s header for how upcoming stays are exempted from it. */
export const NAME_BACKFILL_MAX_CANDIDATES = 25;

/** A stay that ended more than this many days ago is left for the admin UI, not this pass —
 *  it's not a general-purpose historical backlog processor. */
const RECENTLY_ENDED_WINDOW_DAYS = 14;

export interface NameBackfillCandidateRow {
  id: number;
  propertyId: number;
  externalReservationCode: string | null;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestCount: number | null;
  reservationStatus: string;
  sourceChannel: string;
  mergedIntoStayId: number | null;
}

function isEligible(row: NameBackfillCandidateRow): boolean {
  return (
    row.sourceChannel === "airbnb" &&
    row.mergedIntoStayId === null &&
    row.reservationStatus !== "cancelled" &&
    isBlankGuestName(row.guestFirstName) &&
    isBlankGuestName(row.guestLastName) &&
    row.externalReservationCode !== null &&
    row.externalReservationCode.trim() !== ""
  );
}

/**
 * Picks which name-less Airbnb rows to attempt this run.
 *
 * Every current/upcoming stay (no `checkOutDate` yet, or `checkOutDate` on/after `today`) is
 * ALWAYS included, uncapped by `limit` — an upcoming guest's name must never be starved out
 * by a backlog of older rows, and in practice the count of simultaneously-upcoming,
 * simultaneously-name-less Airbnb stays for a small property business is never large enough
 * for this to runaway. Whatever `limit` budget remains after that is filled with stays that
 * ended within the last `RECENTLY_ENDED_WINDOW_DAYS` days, most-recently-ended first, so a
 * fresh gap is reached quickly without the list growing across runs. Within each group, the
 * soonest-arriving (or most-recently-departed) stay goes first — a deterministic order, not a
 * persisted "last attempted" cursor, which keeps this pass free of any new schema/state: a
 * candidate that never finds a match simply gets re-tried, cheaply (one IMAP SEARCH per
 * candidate, see airbnb-email-imap.ts), every run, without blocking any other candidate in
 * the same run — there is no per-candidate budget to exhaust.
 */
export function selectNameBackfillCandidates<T extends NameBackfillCandidateRow>(
  rows: T[],
  today: Date,
  limit: number = NAME_BACKFILL_MAX_CANDIDATES
): T[] {
  const eligible = rows.filter(isEligible);
  const todayTime = today.getTime();
  const recentCutoff = todayTime - RECENTLY_ENDED_WINDOW_DAYS * 86_400_000;

  const upcoming = eligible
    .filter((r) => r.checkOutDate === null || r.checkOutDate.getTime() >= todayTime)
    .sort((a, b) => (a.checkInDate?.getTime() ?? 0) - (b.checkInDate?.getTime() ?? 0));

  const remainingBudget = Math.max(0, limit - upcoming.length);
  const recentlyEnded = eligible
    .filter((r) => r.checkOutDate !== null && r.checkOutDate.getTime() < todayTime && r.checkOutDate.getTime() >= recentCutoff)
    .sort((a, b) => (b.checkOutDate as Date).getTime() - (a.checkOutDate as Date).getTime())
    .slice(0, remainingBudget);

  return [...upcoming, ...recentlyEnded];
}

export interface NameBackfillEmailFields {
  reservationCode: string | null;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestCount: number | null;
}

/**
 * The only acceptable match rule for this pass: an exact, case-insensitive, trimmed
 * confirmation-code equality. No date fallback — every candidate here already carries a
 * reservation code by construction (`isEligible`), so there is no blank-code ambiguity for a
 * date-based match to resolve the way the main sync's date fallback does, and a date-based
 * match would risk landing an unrelated reservation's name on this row.
 */
export function emailMatchesCandidateCode(fields: NameBackfillEmailFields, candidateCode: string): boolean {
  const code = fields.reservationCode?.trim().toLowerCase();
  return !!code && code === candidateCode.trim().toLowerCase();
}

export interface NameBackfillFillPlan {
  guestFirstName?: string | null;
  guestLastName?: string | null;
  guestCount?: number | null;
}

/**
 * Builds the (at most) name + guestCount fill for one candidate from one matched email's
 * extracted fields. Only ever fills a field that is currently blank on the candidate — never
 * overwrites, per this pass's one rule (see the module header). Returns `null` when the email
 * has nothing fillable (e.g. it carried no name and the candidate's guestCount is already
 * set).
 */
export function planNameBackfillFill(
  candidate: Pick<NameBackfillCandidateRow, "guestFirstName" | "guestLastName" | "guestCount">,
  fields: NameBackfillEmailFields
): NameBackfillFillPlan | null {
  const plan: NameBackfillFillPlan = {};

  if (isBlankGuestName(candidate.guestFirstName) && isBlankGuestName(candidate.guestLastName)) {
    if (fields.guestFirstName !== null || fields.guestLastName !== null) {
      plan.guestFirstName = fields.guestFirstName;
      plan.guestLastName = fields.guestLastName;
    }
  }

  if ((candidate.guestCount === null || candidate.guestCount === undefined) && fields.guestCount !== null) {
    plan.guestCount = fields.guestCount;
  }

  return Object.keys(plan).length > 0 ? plan : null;
}
