/**
 * Unified Guest Stay Registry (UGSR) — Phase 3 (P04) admin decision logic.
 *
 * Everything here is a pure function over plain data: no Prisma, no clock drift, no I/O —
 * same testing posture as guest-stay.ts (see docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md
 * §10.1). The DB-backed orchestration (loading rows, running these functions, writing the
 * result) lives in the /api/admin/guest-stays routes, mirroring how booking-amendment.ts's
 * pure planning is separate from the amend route's I/O.
 *
 * This module is ADMIN-ONLY. It must never be imported by availability.ts,
 * booking-amendment.ts's eligibility logic, or external-calendar-sync.ts — see
 * src/lib/__tests__/guest-stay-one-way-invariant.test.ts, which this module does not touch
 * but must keep passing.
 */

import { toUtcMidnight } from "@/lib/dates";
import { normalizeGuestNamePair } from "@/lib/guest-name";
import { getHouseForSlug, checkOutInstant, MANILA_UTC_OFFSET_HOURS, type HouseCode } from "@/lib/property-house-hours";
import {
  computeOccupancyStatus,
  computeDataCompleteness,
  parseFieldProvenance,
  serializeFieldProvenance,
  type DataCompleteness,
  type FieldProvenanceMap,
  type GuestStayContactFields,
  type GuestStayOccupancyInput,
  type ProvenanceField,
} from "@/lib/guest-stay";

/** Thrown by every admin decision function below; routes catch this uniformly (like AmendmentError). */
export class GuestStayAdminError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string
  ) {
    super(message);
    this.name = "GuestStayAdminError";
  }
}

// ── List views (§6.2) ───────────────────────────────────────────────────────

export const GUEST_STAY_VIEWS = [
  "upcoming_arrivals",
  "current_stays",
  "upcoming_departures",
  "completed_stays",
  "cancelled_stays",
  "incomplete_records",
  "needs_review",
] as const;
export type GuestStayView = (typeof GUEST_STAY_VIEWS)[number];

/**
 * [Implementation choice] "Near future" window for the arrivals/departures views — the
 * spec table (§6.2) leaves the exact bound undefined. 14 days covers HIL's typical booking
 * lead time without turning the view into "every future stay."
 */
export const ARRIVAL_DEPARTURE_WINDOW_DAYS = 14;

export interface GuestStayFilterRow extends GuestStayOccupancyInput {
  propertySlug: string;
  sourceChannel: string;
  dataCompletenessStatus: DataCompleteness | string;
}

export interface GuestStayFilters {
  view?: GuestStayView;
  house?: HouseCode;
  channel?: string;
  reservationStatus?: string;
  /** Inclusive, matched against checkInDate (UTC midnight). */
  dateFrom?: Date;
  /** Inclusive, matched against checkInDate (UTC midnight). */
  dateTo?: Date;
}

function daysBetweenUtc(a: Date, b: Date): number {
  return Math.round((toUtcMidnight(b).getTime() - toUtcMidnight(a).getTime()) / 86_400_000);
}

/** One view's membership test — pure, driven entirely by computeOccupancyStatus (§4.1). */
export function matchesGuestStayView(row: GuestStayFilterRow, view: GuestStayView, todayManila: Date): boolean {
  const occupancy = computeOccupancyStatus(row, todayManila);
  switch (view) {
    case "upcoming_arrivals":
      return (
        row.mergedIntoStayId === null &&
        row.reservationStatus === "confirmed" &&
        (occupancy === "upcoming" || occupancy === "arriving_today") &&
        row.checkInDate !== null &&
        daysBetweenUtc(todayManila, row.checkInDate) <= ARRIVAL_DEPARTURE_WINDOW_DAYS
      );
    case "current_stays":
      return occupancy === "in_house";
    case "upcoming_departures":
      return (
        row.mergedIntoStayId === null &&
        row.reservationStatus === "confirmed" &&
        (occupancy === "in_house" || occupancy === "departing_today") &&
        row.checkOutDate !== null &&
        daysBetweenUtc(todayManila, row.checkOutDate) >= 0 &&
        daysBetweenUtc(todayManila, row.checkOutDate) <= ARRIVAL_DEPARTURE_WINDOW_DAYS
      );
    case "completed_stays":
      return occupancy === "completed";
    case "cancelled_stays":
      return row.reservationStatus === "cancelled";
    case "incomplete_records":
      return row.dataCompletenessStatus !== "complete";
    case "needs_review":
      return row.reservationStatus === "needs_review";
    default:
      return false;
  }
}

/**
 * Applies a view plus the secondary filters (house/channel/status/date range) to a row set.
 * Merged-away rows (`mergedIntoStayId` set) are excluded from every view except
 * `cancelled_stays`, where they remain visible for history (spec §6.2) — this exclusion
 * is unconditional even when no `view` is requested at all, since "every stay, including
 * ones merged into another" is never the right default for an admin list.
 */
export function filterGuestStays<T extends GuestStayFilterRow>(
  rows: T[],
  filters: GuestStayFilters,
  todayManila: Date
): T[] {
  return rows.filter((row) => {
    if (row.mergedIntoStayId !== null && filters.view !== "cancelled_stays") return false;
    if (filters.view && !matchesGuestStayView(row, filters.view, todayManila)) return false;
    if (filters.house && getHouseForSlug(row.propertySlug) !== filters.house) return false;
    if (filters.channel && row.sourceChannel !== filters.channel) return false;
    if (filters.reservationStatus && row.reservationStatus !== filters.reservationStatus) return false;
    if (filters.dateFrom && (!row.checkInDate || toUtcMidnight(row.checkInDate).getTime() < toUtcMidnight(filters.dateFrom).getTime())) {
      return false;
    }
    if (filters.dateTo && (!row.checkInDate || toUtcMidnight(row.checkInDate).getTime() > toUtcMidnight(filters.dateTo).getTime())) {
      return false;
    }
    return true;
  });
}

// ── List pagination ──────────────────────────────────────────────────────────

export const GUEST_STAYS_PAGE_SIZE = 50;

/**
 * Resolves `/admin/guest-stays`'s `?page=` search param against the current filtered
 * row count. Any malformed value (missing, non-numeric, fractional, zero, negative, or past
 * the last page) falls back to the nearest valid page — 1 when `totalCount` is 0, 1 when the
 * raw value parses to less than 1, and the last page when it overshoots — so the page is
 * always renderable and never silently returns an empty table for a stale bookmark/link.
 * `Number.parseInt` (not `Number`) so a fractional string ("1.5") truncates to a whole page
 * number instead of producing a non-integer `page` that would slice the row array oddly.
 */
export function resolveGuestStaysPage(rawPage: string | undefined, totalCount: number, pageSize: number = GUEST_STAYS_PAGE_SIZE): number {
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const parsed = rawPage === undefined ? NaN : Number.parseInt(rawPage, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(parsed, totalPages);
}

// ── Admin guest-detail edits (§6.3 action 1, DEC-015 precedent) ─────────────

const ADMIN_EDITABLE_CONTACT_FIELDS = ["guestFirstName", "guestLastName", "guestPhone", "guestEmail", "guestCount"] as const;

export interface AdminGuestDetailsInput {
  guestFirstName?: string | null;
  guestLastName?: string | null;
  guestPhone?: string | null;
  guestEmail?: string | null;
  guestCount?: number | null;
  externalReservationCode?: string | null;
  /** Fields to explicitly revert to automatic sync — clears their provenance entry only. */
  unverifyFields?: ProvenanceField[];
}

export interface AdminGuestDetailsExisting extends GuestStayContactFields {
  externalReservationCode: string | null;
  fieldProvenance: string | null;
}

export interface AdminGuestDetailsPlan extends GuestStayContactFields {
  externalReservationCode: string | null;
  dataCompletenessStatus: DataCompleteness;
  fieldProvenance: string;
}

const MAX_TEXT_FIELD_LENGTH = 191;

const TEXT_FIELD_LABELS = [
  ["guestFirstName", "First name"],
  ["guestLastName", "Last name"],
  ["guestPhone", "Phone"],
  ["guestEmail", "Email"],
  ["externalReservationCode", "Reservation code"],
] as const;

/** Review fix: text fields must be a string, null, or absent — never an object/number/array. */
export function validateTextFieldType(value: unknown, label: string): void {
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw new GuestStayAdminError(`${label} must be text.`, 400, "invalid_field");
  }
}

function validateTextField(value: string | null | undefined, label: string): void {
  if (value != null && value.length > MAX_TEXT_FIELD_LENGTH) {
    throw new GuestStayAdminError(`${label} is too long.`, 400, "invalid_field");
  }
}

/**
 * Server-side merge for admin-entered/corrected guest details — never accepts a
 * client-supplied `fieldProvenance` (the input type has no such field at all), same
 * DEC-015 precedent as Property.pricingNotes. Every field actually present in `input`
 * (including an explicit `null` to clear it) gets provenance
 * `{ source: "manual", verified: true, verifiedAt, verifiedBy: actorId }`, so later
 * Booking/iCal syncs never overwrite it (see the `verified: true` checks in
 * planGuestStayFromBooking / planGuestStayFromExternalEvent).
 */
export function planAdminGuestDetailsUpdate(
  existing: AdminGuestDetailsExisting,
  input: AdminGuestDetailsInput,
  actorId: number,
  now: Date = new Date()
): AdminGuestDetailsPlan {
  for (const [field, label] of TEXT_FIELD_LABELS) {
    validateTextFieldType((input as Record<string, unknown>)[field], label);
  }
  validateTextField(input.guestFirstName, "First name");
  validateTextField(input.guestLastName, "Last name");
  validateTextField(input.guestPhone, "Phone");
  validateTextField(input.guestEmail, "Email");
  validateTextField(input.externalReservationCode, "Reservation code");
  if (input.guestCount != null && (!Number.isInteger(input.guestCount) || input.guestCount < 1 || input.guestCount > 50)) {
    throw new GuestStayAdminError("Guest count must be a whole number between 1 and 50.", 400, "invalid_guest_count");
  }
  if (input.guestEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.guestEmail)) {
    throw new GuestStayAdminError("Enter a valid email address.", 400, "invalid_email");
  }

  const provenance = parseFieldProvenance(existing.fieldProvenance);
  const nowIso = now.toISOString();

  const next: GuestStayContactFields & { externalReservationCode: string | null } = {
    guestFirstName: existing.guestFirstName,
    guestLastName: existing.guestLastName,
    guestPhone: existing.guestPhone,
    guestEmail: existing.guestEmail,
    guestCount: existing.guestCount,
    externalReservationCode: existing.externalReservationCode,
  };

  const EDITABLE: readonly ProvenanceField[] = [...ADMIN_EDITABLE_CONTACT_FIELDS, "externalReservationCode"];
  for (const field of EDITABLE) {
    if (Object.prototype.hasOwnProperty.call(input, field)) {
      const value = (input as Record<string, unknown>)[field];
      if (value !== undefined) {
        (next as unknown as Record<string, unknown>)[field] = value;
        provenance[field] = { source: "manual", verified: true, verifiedAt: nowIso, verifiedBy: actorId };
      }
    }
  }

  for (const field of input.unverifyFields ?? []) {
    // Review fix: only the editable contact/code fields can be un-verified. Never the
    // `reservationStatus` lock (an admin resolution) or date provenance.
    if (!(EDITABLE as readonly string[]).includes(field)) {
      throw new GuestStayAdminError("That field cannot be un-verified.", 400, "invalid_unverify_field");
    }
    delete provenance[field];
  }

  // DEC-052: normalize the name on every write — every admin "updateDetails" save rewrites
  // the full contact-field set (changed or not), so this opportunistically fixes a stale
  // un-normalized value even on an edit that didn't touch the name itself. Provenance is
  // untouched here (only the stored casing/formatting changes, never the verified/source
  // facts set by the loop above).
  const normalizedName = normalizeGuestNamePair(next.guestFirstName, next.guestLastName);
  next.guestFirstName = normalizedName.firstName;
  next.guestLastName = normalizedName.lastName;

  return {
    ...next,
    dataCompletenessStatus: computeDataCompleteness({
      guestFirstName: next.guestFirstName,
      guestLastName: next.guestLastName,
      guestPhone: next.guestPhone,
      guestEmail: next.guestEmail,
      guestCount: next.guestCount,
      hasReservationCode: !!next.externalReservationCode,
    }),
    fieldProvenance: serializeFieldProvenance(provenance),
  };
}

// ── Resolve needs_review (§6.3 action "Resolve ambiguous or duplicate records") ──────

export interface ResolveNeedsReviewExisting {
  sourceChannel: string;
  reservationStatus: string;
  needsReviewReason: string | null;
  fieldProvenance: string | null;
  mergedIntoStayId: number | null;
}

export interface ResolveNeedsReviewPlan {
  reservationStatus: "confirmed" | "cancelled";
  needsReviewReason: null;
  fieldProvenance: string;
}

/**
 * Resolves a `needs_review` stay to `confirmed` or `cancelled`. Locks `reservationStatus`
 * (via `fieldProvenance.reservationStatus.verified = true`) so the next Airbnb iCal sync
 * cannot silently recompute it back — see the `statusLocked` check in
 * planGuestStayFromExternalEvent (src/lib/guest-stay.ts). A genuinely new source fact (the
 * underlying calendar event being removed) still wins over this lock — that path is
 * `planGuestStayCancellationFromRemovedExternalEvent`, which this lock does not touch, so
 * "event removed → cancelled" stays correct per spec §6.3.
 *
 * Restricted to non-`hil` stays: a HIL direct booking's status is controlled by the
 * Booking record itself (resolve it via the Bookings/amend screen) — locking
 * `reservationStatus` here would just be silently undone the next time any write touches
 * that booking (`syncGuestStayFromBooking` always recomputes it fresh from
 * `Booking.status`, with no lock mechanism, by design — see src/lib/guest-stay.ts).
 */
export function planResolveNeedsReview(
  existing: ResolveNeedsReviewExisting,
  resolution: "confirmed" | "cancelled",
  actorId: number,
  now: Date = new Date()
): ResolveNeedsReviewPlan {
  if (existing.sourceChannel === "hil") {
    throw new GuestStayAdminError(
      "This is a HIL direct booking — change its status from the Bookings page, not here.",
      400,
      "hil_stay_not_resolvable_here"
    );
  }
  if (existing.mergedIntoStayId !== null) {
    throw new GuestStayAdminError("This stay was merged into another stay and cannot be resolved directly.", 400, "merged_away");
  }
  if (existing.reservationStatus !== "needs_review") {
    throw new GuestStayAdminError("This stay is not flagged for reconciliation.", 400, "not_needs_review");
  }

  const provenance = parseFieldProvenance(existing.fieldProvenance);
  provenance.reservationStatus = {
    source: "manual",
    verified: true,
    verifiedAt: now.toISOString(),
    verifiedBy: actorId,
    resolvedStatus: resolution,
  };

  return {
    reservationStatus: resolution,
    needsReviewReason: null,
    fieldProvenance: serializeFieldProvenance(provenance),
  };
}

// ── Manual duplicate merge (§6.3 action "merge", §12 item 12 — never auto-merge) ────

export interface MergeCandidate {
  id: number;
  mergedIntoStayId: number | null;
  /** Review fix: a duplicate can only be merged into a survivor on the same listing. */
  propertyId?: number;
}

/** Validates a merge request against both loaded rows. Throws on any unsafe combination. */
export function validateMerge(duplicate: MergeCandidate, survivor: MergeCandidate): void {
  if (duplicate.id === survivor.id) {
    throw new GuestStayAdminError("A stay cannot be merged into itself.", 400, "self_merge");
  }
  if (duplicate.mergedIntoStayId !== null) {
    throw new GuestStayAdminError("This stay has already been merged into another stay.", 400, "already_merged");
  }
  if (
    duplicate.propertyId !== undefined &&
    survivor.propertyId !== undefined &&
    duplicate.propertyId !== survivor.propertyId
  ) {
    throw new GuestStayAdminError(
      "Both stays must be on the same listing to be merged.",
      400,
      "merge_property_mismatch"
    );
  }
  if (survivor.mergedIntoStayId !== null) {
    throw new GuestStayAdminError(
      "The selected surviving stay has itself been merged into another stay — pick the final surviving stay instead.",
      400,
      "survivor_merged_away"
    );
  }
}

export interface MergeGuestStayPlan {
  reservationStatus: "cancelled";
  needsReviewReason: null;
  mergedIntoStayId: number;
  fieldProvenance: string;
}

/**
 * Soft-cancels the duplicate, pointing it at the survivor — never a hard delete (§12 item
 * 12). Locks `reservationStatus` the same way `planResolveNeedsReview` does, so a sync
 * cannot revive the duplicate as "confirmed" if its own linked calendar event is still
 * active. Contact fields are deliberately NOT copied from the duplicate onto the survivor
 * here — the spec allows it only "if safe," and cross-record provenance (whose
 * `verifiedBy`/`verifiedAt` would a copied field even carry?) is not safe to improvise; an
 * admin can copy any needed detail onto the survivor manually via the ordinary edit action.
 */
export function planMergeGuestStay(
  duplicate: { fieldProvenance: string | null },
  survivorId: number,
  actorId: number,
  now: Date = new Date()
): MergeGuestStayPlan {
  const provenance = parseFieldProvenance(duplicate.fieldProvenance);
  provenance.reservationStatus = {
    source: "manual",
    verified: true,
    verifiedAt: now.toISOString(),
    verifiedBy: actorId,
    resolvedStatus: "cancelled",
  };
  return {
    reservationStatus: "cancelled",
    needsReviewReason: null,
    mergedIntoStayId: survivorId,
    fieldProvenance: serializeFieldProvenance(provenance),
  };
}

// ── Manual stay creation (§12 item 7) ───────────────────────────────────────

export interface ManualGuestStayInput {
  propertyId: number;
  checkInDate: string | Date;
  checkOutDate: string | Date;
  guestFirstName?: string | null;
  guestLastName?: string | null;
  guestPhone?: string | null;
  guestEmail?: string | null;
  guestCount?: number | null;
  externalReservationCode?: string | null;
  /** [Implementation choice] defaults to "confirmed" — an admin creating this record is
   *  asserting it's a real stay; an overlap with an existing stay always forces
   *  `needs_review` regardless of what's requested here (never auto-merged, §12 item 12). */
  status?: "confirmed" | "needs_review";
}

export interface ManualGuestStayPlan {
  sourceChannel: "manual";
  propertyId: number;
  bookingId: null;
  externalCalendarEventId: null;
  checkInDate: Date;
  checkOutDate: Date;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestPhone: string | null;
  guestEmail: string | null;
  guestCount: number | null;
  externalReservationCode: string | null;
  reservationStatus: "confirmed" | "needs_review";
  needsReviewReason: string | null;
  dataCompletenessStatus: DataCompleteness;
  fieldProvenance: string;
  createdById: number;
  lastSyncedFromSourceAt: null;
}

/**
 * Pure plan for a walk-in/phone/manual-Airbnb-entry stay — no Booking, no
 * ExternalCalendarEvent, both source FKs null (spec §3.1/§3.2's "manual" convention). The
 * caller (route) is responsible for checking the overlap condition against the DB and
 * passing the result in as `hasOverlap`; this function never queries anything.
 */
export function planManualGuestStayCreate(
  input: ManualGuestStayInput,
  actorId: number,
  hasOverlap: boolean,
  now: Date = new Date()
): ManualGuestStayPlan {
  if (!Number.isInteger(input.propertyId) || input.propertyId < 1) {
    throw new GuestStayAdminError("A property is required.", 400, "invalid_property");
  }
  const checkInDate = toUtcMidnight(input.checkInDate);
  const checkOutDate = toUtcMidnight(input.checkOutDate);
  if (isNaN(checkInDate.getTime()) || isNaN(checkOutDate.getTime())) {
    throw new GuestStayAdminError("Enter valid check-in and check-out dates.", 400, "invalid_dates");
  }
  if (checkOutDate.getTime() <= checkInDate.getTime()) {
    throw new GuestStayAdminError("Check-out must be after check-in.", 400, "invalid_dates");
  }
  if (input.guestCount != null && (!Number.isInteger(input.guestCount) || input.guestCount < 1 || input.guestCount > 50)) {
    throw new GuestStayAdminError("Guest count must be a whole number between 1 and 50.", 400, "invalid_guest_count");
  }
  for (const [field, label] of TEXT_FIELD_LABELS) {
    validateTextFieldType((input as unknown as Record<string, unknown>)[field], label);
  }
  validateTextField(input.guestFirstName, "First name");
  validateTextField(input.guestLastName, "Last name");
  validateTextField(input.guestPhone, "Phone");
  validateTextField(input.guestEmail, "Email");
  validateTextField(input.externalReservationCode, "Reservation code");

  const nowIso = now.toISOString();
  const provenance: FieldProvenanceMap = {};
  const normalizedManualName = normalizeGuestNamePair(input.guestFirstName, input.guestLastName);
  const contact: GuestStayContactFields = {
    guestFirstName: normalizedManualName.firstName,
    guestLastName: normalizedManualName.lastName,
    guestPhone: input.guestPhone ?? null,
    guestEmail: input.guestEmail ?? null,
    guestCount: input.guestCount ?? null,
  };
  for (const field of ADMIN_EDITABLE_CONTACT_FIELDS) {
    if (contact[field] !== null) {
      provenance[field] = { source: "manual", verified: true, verifiedAt: nowIso, verifiedBy: actorId };
    }
  }
  if (input.externalReservationCode) {
    provenance.externalReservationCode = { source: "manual", verified: true, verifiedAt: nowIso, verifiedBy: actorId };
  }

  const reservationStatus = hasOverlap ? "needs_review" : (input.status ?? "confirmed");
  const needsReviewReason = hasOverlap
    ? "Possible duplicate: overlaps an existing stay on this property"
    : null;
  if (hasOverlap) {
    provenance.reservationStatus = { source: "manual", verified: true, verifiedAt: nowIso, verifiedBy: actorId };
  }

  return {
    sourceChannel: "manual",
    propertyId: input.propertyId,
    bookingId: null,
    externalCalendarEventId: null,
    checkInDate,
    checkOutDate,
    guestFirstName: contact.guestFirstName,
    guestLastName: contact.guestLastName,
    guestPhone: contact.guestPhone,
    guestEmail: contact.guestEmail,
    guestCount: contact.guestCount,
    externalReservationCode: input.externalReservationCode ?? null,
    reservationStatus,
    needsReviewReason,
    dataCompletenessStatus: computeDataCompleteness({ ...contact, hasReservationCode: !!input.externalReservationCode }),
    fieldProvenance: serializeFieldProvenance(provenance),
    createdById: actorId,
    lastSyncedFromSourceAt: null,
  };
}

// ── Access credentials / SmartLock (§6.3, §9, §9.2, §12 item 1) ─────────────

/**
 * [Implementation choice] Grace period after checkout during which an already-assigned
 * credential is still considered valid, before it's treated as expired. The spec (§9)
 * calls for "a short grace period" without naming a number; 2 hours covers a late
 * checkout/cleaning handoff without leaving a code live for the rest of the day.
 */
export const CREDENTIAL_GRACE_PERIOD_HOURS = 2;

/** Exact instant after which an assigned credential is considered expired. */
export function credentialValidityEnd(checkOutDate: Date): Date {
  return new Date(checkOutInstant(checkOutDate).getTime() + CREDENTIAL_GRACE_PERIOD_HOURS * 3_600_000);
}

export interface CredentialAssignmentCandidate {
  reservationStatus: string;
  mergedIntoStayId: number | null;
  checkOutDate: Date | null;
  actualCheckOutAt: Date | null;
}

/** Whether a stay is currently eligible to receive a new access credential (§9's time-bounded rule). */
export function canAssignCredential(
  stay: CredentialAssignmentCandidate,
  now: Date
): { ok: true } | { ok: false; reason: string } {
  if (stay.mergedIntoStayId !== null) {
    return { ok: false, reason: "This stay was merged into another stay and cannot receive a credential." };
  }
  if (stay.reservationStatus !== "confirmed") {
    return { ok: false, reason: "Only a confirmed stay can receive an access credential." };
  }
  if (stay.actualCheckOutAt !== null) {
    return { ok: false, reason: "This guest has already checked out." };
  }
  if (!stay.checkOutDate) {
    return { ok: false, reason: "This stay has no checkout date on file yet." };
  }
  if (now.getTime() > credentialValidityEnd(stay.checkOutDate).getTime()) {
    return { ok: false, reason: "This stay's checkout window, plus the grace period, has already passed." };
  }
  return { ok: true };
}

export type EffectiveCredentialStatus = "unassigned" | "pending" | "assigned" | "revoked" | "expired";

/**
 * Computes the credential's status as of `now`, including lazily-derived `expired` — never
 * persisted by a cron (§9: "Do not add a cron"), only reflected when something reads/writes
 * the stay. `actualCheckOutAt` being set is treated as checked out for this purpose even
 * before the scheduled checkout date/grace period elapses (spec §9.2's explicit choice).
 */
export function effectiveCredentialStatus(
  credential: { status: string },
  stay: {
    checkOutDate: Date | null;
    actualCheckOutAt: Date | null;
    /** Review fix: a cancelled or merged-away stay never shows an active credential. */
    reservationStatus?: string;
    mergedIntoStayId?: number | null;
  },
  now: Date
): EffectiveCredentialStatus {
  if (credential.status === "revoked") return "revoked";
  if (stay.reservationStatus === "cancelled" || (stay.mergedIntoStayId ?? null) !== null) return "revoked";
  if (credential.status !== "assigned" && credential.status !== "pending") {
    return credential.status as EffectiveCredentialStatus;
  }
  if (stay.actualCheckOutAt !== null) return "expired";
  if (stay.checkOutDate && now.getTime() > credentialValidityEnd(stay.checkOutDate).getTime()) return "expired";
  return credential.status as EffectiveCredentialStatus;
}

/**
 * Validates a `credentialRef` (§9.2, §12 item 1): bounded length, safe charset, and never a
 * raw PIN or phone number.
 *
 * [Implementation choice] Rule chosen: reject if the whole value is nothing but digits
 * (the classic PIN/phone shape), and reject if it contains the guest's own phone's last 4
 * digits as a standalone digit run. Deliberately NOT a blanket "contains any run of 4+
 * digits" rule — that would also reject ordinary vendor reservation/credential ids that
 * legitimately contain long digit runs (dates, sequence numbers), which the spec's own
 * examples (§3.2) expect to be valid. The required operational convention
 * `"method:guest_phone_last4"` (recording the METHOD, never the digits) passes this rule.
 */
export function validateCredentialRef(ref: string, guestPhone?: string | null): void {
  const trimmed = ref.trim();
  if (!trimmed) {
    throw new GuestStayAdminError("A credential reference is required.", 400, "invalid_credential_ref");
  }
  if (trimmed.length > 191) {
    throw new GuestStayAdminError("Credential reference is too long.", 400, "invalid_credential_ref");
  }
  if (!/^[A-Za-z0-9:_.-]+$/.test(trimmed)) {
    throw new GuestStayAdminError(
      "Credential reference may only contain letters, numbers, colons, underscores, periods, and hyphens.",
      400,
      "invalid_credential_ref"
    );
  }
  if (STANDALONE_FOUR_DIGITS.test(trimmed)) {
    throw new GuestStayAdminError(
      "Credential reference cannot contain a 4-digit code — it must be a reference, never a PIN.",
      400,
      "invalid_credential_ref_pin_like"
    );
  }
  if (/^\d+$/.test(trimmed)) {
    throw new GuestStayAdminError(
      "Credential reference cannot be all digits — it must be a reference, never a PIN or phone number.",
      400,
      "invalid_credential_ref_pin_like"
    );
  }
  if (guestPhone) {
    const last4 = guestPhone.replace(/\D/g, "").slice(-4);
    if (last4.length === 4 && new RegExp(`(?:^|\\D)${last4}(?:\\D|$)`).test(trimmed)) {
      throw new GuestStayAdminError(
        "Credential reference cannot contain this guest's phone digits.",
        400,
        "invalid_credential_ref_pin_like"
      );
    }
  }
}

/**
 * Review fix: a standalone run of exactly 4 digits (bounded by non-digits or the string
 * ends) is the shape of the operational SmartLock code, so it is rejected in
 * `credentialRef` and `provider` even when the stay has no phone on file. Longer runs
 * (5+ digits) inside vendor ids stay allowed.
 */
const STANDALONE_FOUR_DIGITS = /(?:^|\D)\d{4}(?:\D|$)/;

/**
 * Validates the credential `provider` the same way as `credentialRef` — it is stored and
 * written to AdminLog metadata, so it must never carry a PIN or phone digits.
 */
export function validateCredentialProvider(provider: string, guestPhone?: string | null): void {
  if (provider.length > 64) {
    throw new GuestStayAdminError("Provider is too long.", 400, "invalid_provider");
  }
  try {
    validateCredentialRef(provider, guestPhone);
  } catch (err) {
    if (err instanceof GuestStayAdminError) {
      throw new GuestStayAdminError("Provider must be a short label, never a PIN or phone number.", 400, "invalid_provider");
    }
    throw err;
  }
}

/**
 * Display label for a stored credential reference. Never shows the reference itself unless
 * it is a `method:` label, and never shows digits even then.
 */
export function credentialMethodLabel(credentialRef: string): string {
  if (credentialRef.startsWith("method:")) {
    const label = credentialRef.slice("method:".length).replace(/_/g, " ");
    if (!/\d/.test(label)) return label;
    // Known operational method: spell the digit out so the label never displays digits.
    if (credentialRef === "method:guest_phone_last4") return "guest phone last four";
    return "Manual method on file";
  }
  return "Vendor reference on file";
}

/**
 * Review fix (Asia/Manila wall clock for admin-recorded actual times).
 * Formats a stored UTC instant as a `datetime-local` value in Manila wall-clock time.
 */
export function toManilaDatetimeLocalValue(instant: Date | string | null): string {
  if (!instant) return "";
  const d = typeof instant === "string" ? new Date(instant) : instant;
  if (isNaN(d.getTime())) return "";
  return new Date(d.getTime() + MANILA_UTC_OFFSET_HOURS * 3_600_000).toISOString().slice(0, 16);
}

/**
 * Parses an admin-submitted actual check-in/out value into a UTC instant.
 * - `YYYY-MM-DDTHH:mm` (datetime-local, optional seconds) is Manila wall-clock time.
 * - An ISO string with an explicit zone (`Z` or `±HH:mm`) is an absolute instant.
 * Returns null for anything else.
 */
export function parseAdminActualTime(value: string): Date | null {
  const local = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (local) {
    const [, y, mo, d, h, mi, s] = local;
    const ms = Date.UTC(+y, +mo - 1, +d, +h - MANILA_UTC_OFFSET_HOURS, +mi, s ? +s : 0);
    const parsed = new Date(ms);
    // Reject overflow dates such as 2026-02-31.
    const back = new Date(ms + MANILA_UTC_OFFSET_HOURS * 3_600_000).toISOString();
    if (!back.startsWith(`${y}-${mo}-${d}T${h}:${mi}`)) return null;
    return parsed;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    const parsed = new Date(value);
    return isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}
