/**
 * Admin Reports — Payroll (DEC-050 follow-up), Jan 2027. Pure planning logic for the
 * admin-only payroll backfill route: reconciles the Owner's caretaker-sheet rows against the
 * `GuestStay` registry (missing Airbnb stays, missing HIL direct Booking projections) without
 * writing anything. No Prisma, no I/O — the DB orchestration (loading candidates, running
 * this module, writing the result) lives in
 * src/app/api/admin/reports/payroll/backfill/route.ts, mirroring row-builder.ts/
 * payroll-admin.ts's split.
 *
 * Same dry-run/apply/planHash safety pattern as the now-removed TEMPORARY December 2026
 * GuestStay backfill (DEC-048, `src/lib/dec-2026-guest-stay-backfill.ts`, recovered from git
 * history for this reuse) — generalized: no date-window restriction, richer per-item
 * reporting (existing status always reported, a `needs_review` match can be resolved to
 * `confirmed` under stated conditions, a `cancelled` match is reported but never written),
 * and enrichment additionally fills the booked-on date and listing title sidecar (DEC-050
 * follow-up — see src/lib/guest-stay.ts's `__payroll` provenance sidecar).
 *
 * Only `GuestStay` is ever planned to be written here. `Booking`, `AvailabilityBlock`, and
 * `ExternalCalendarEvent` are never written by this module or its caller.
 */

import { createHash } from "node:crypto";
import { toUtcMidnight } from "@/lib/dates";
import { mapListingTitleToPropertySlug } from "@/lib/airbnb-email";
import { isBlankGuestName, normalizeGuestName, normalizeGuestNamePair, splitGuestName } from "@/lib/guest-name";
import {
  computeDataCompleteness,
  parseFieldProvenance,
  planGuestStayFromBooking,
  readPayrollProvenanceMeta,
  serializeFieldProvenance,
  type BookingForGuestStay,
  type DataCompleteness,
  type FieldProvenanceMap,
  type GuestStayWritePayload,
  type PayrollProvenanceMeta,
} from "@/lib/guest-stay";

export const PAYROLL_BACKFILL_CONFIRM = "APPLY-PAYROLL-BACKFILL";
const MAX_STAYS = 100;
const MAX_TEXT_LENGTH = 191;
const AIRBNB_CODE_RE = /^HM[A-Za-z0-9]+$/;
const DIRECT_BOOKING_CODE_RE = /^Booking #(\d+)$/;
const DATE_SHAPE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PLAN_HASH_RE = /^[0-9a-f]{64}$/;

export class PayrollBackfillValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PayrollBackfillValidationError";
  }
}

// ── Request validation (pure — property/booking existence is looked up by the caller) ──────

const ALLOWED_TOP_KEYS = new Set([
  "stays",
  "includeMissingDirectBookings",
  "directBookingFrom",
  "directBookingTo",
  "normalizeGuestNames",
  "confirm",
  "planHash",
]);
const ALLOWED_STAY_KEYS = new Set([
  "confirmationCode",
  "bookingDate",
  "startDate",
  "endDate",
  "guestName",
  "listing",
  "propertySlug",
  "guestCount",
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isValidCalendarDate(s: string): boolean {
  if (!DATE_SHAPE_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export interface ValidatedAirbnbStay {
  kind: "airbnb";
  stayIndex: number;
  confirmationCode: string; // trimmed, original case preserved for storage
  bookingDate: string | null; // YYYY-MM-DD
  startDate: Date; // UTC midnight
  endDate: Date; // UTC midnight, exclusive
  guestFirstName: string | null;
  guestLastName: string | null;
  guestCount: number | null;
  listing: string | null;
  propertyId: number;
  propertySlug: string;
}

export interface ValidatedDirectStay {
  kind: "direct";
  stayIndex: number;
  bookingId: number;
}

export type ValidatedPayrollStay = ValidatedAirbnbStay | ValidatedDirectStay;

export interface ValidatedPayrollBackfillRequest {
  stays: ValidatedPayrollStay[];
  includeMissingDirectBookings: boolean;
  directBookingFrom: Date | null;
  directBookingTo: Date | null;
  /** Default `true` — see the module header. `false` disables both the universal name-
   *  normalization pass and the fill-empty-name/guest-count/mismatch checks on a matched
   *  Airbnb row, leaving the pre-existing code/dates/booked-on/listing/status behavior
   *  unaffected either way. */
  normalizeGuestNames: boolean;
  confirm: string | null;
  planHash: string | null;
}

/**
 * Validates and normalizes the POST body. `propertyIdBySlug` must be loaded by the caller (a
 * DB read) — this function never does I/O. Throws `PayrollBackfillValidationError` on the
 * first violation found; the route maps that to a 400.
 */
export function validatePayrollBackfillRequest(
  raw: unknown,
  propertyIdBySlug: ReadonlyMap<string, number>
): ValidatedPayrollBackfillRequest {
  if (!isPlainObject(raw)) throw new PayrollBackfillValidationError("Request body must be a JSON object.");
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_TOP_KEYS.has(key)) throw new PayrollBackfillValidationError(`Unknown field: "${key}".`);
  }

  const staysRaw = raw.stays;
  if (staysRaw !== undefined && !Array.isArray(staysRaw)) {
    throw new PayrollBackfillValidationError("stays must be an array.");
  }
  const staysArr = (staysRaw ?? []) as unknown[];
  if (staysArr.length > MAX_STAYS) {
    throw new PayrollBackfillValidationError(`stays may contain at most ${MAX_STAYS} items.`);
  }

  const includeRaw = raw.includeMissingDirectBookings;
  if (includeRaw !== undefined && typeof includeRaw !== "boolean") {
    throw new PayrollBackfillValidationError("includeMissingDirectBookings must be a boolean.");
  }
  const includeMissingDirectBookings = includeRaw === undefined ? true : includeRaw;

  const normalizeGuestNamesRaw = raw.normalizeGuestNames;
  if (normalizeGuestNamesRaw !== undefined && typeof normalizeGuestNamesRaw !== "boolean") {
    throw new PayrollBackfillValidationError("normalizeGuestNames must be a boolean.");
  }
  const normalizeGuestNames = normalizeGuestNamesRaw === undefined ? true : normalizeGuestNamesRaw;

  function parseOptionalDateField(key: "directBookingFrom" | "directBookingTo"): Date | null {
    const v = (raw as Record<string, unknown>)[key];
    if (v === undefined) return null;
    if (typeof v !== "string" || !isValidCalendarDate(v)) {
      throw new PayrollBackfillValidationError(`${key} must be a valid YYYY-MM-DD date.`);
    }
    return toUtcMidnight(v);
  }
  const directBookingFrom = parseOptionalDateField("directBookingFrom");
  const directBookingTo = parseOptionalDateField("directBookingTo");
  if (directBookingFrom && directBookingTo && directBookingTo.getTime() < directBookingFrom.getTime()) {
    throw new PayrollBackfillValidationError("directBookingTo must not be before directBookingFrom.");
  }

  if (raw.confirm !== undefined && typeof raw.confirm !== "string") {
    throw new PayrollBackfillValidationError("confirm must be a string.");
  }
  if (raw.planHash !== undefined && (typeof raw.planHash !== "string" || !PLAN_HASH_RE.test(raw.planHash))) {
    throw new PayrollBackfillValidationError("planHash must be a 64-character lowercase hex string.");
  }

  const seenCodes = new Set<string>();
  const stays: ValidatedPayrollStay[] = staysArr.map((item, stayIndex) => {
    if (!isPlainObject(item)) throw new PayrollBackfillValidationError(`stays[${stayIndex}] must be an object.`);
    for (const key of Object.keys(item)) {
      if (!ALLOWED_STAY_KEYS.has(key)) throw new PayrollBackfillValidationError(`stays[${stayIndex}]: unknown field "${key}".`);
    }

    const codeRaw = item.confirmationCode;
    if (typeof codeRaw !== "string" || !codeRaw.trim()) {
      throw new PayrollBackfillValidationError(`stays[${stayIndex}]: confirmationCode is required.`);
    }
    const confirmationCode = codeRaw.trim();
    const codeKey = confirmationCode.toLowerCase();
    if (seenCodes.has(codeKey)) {
      throw new PayrollBackfillValidationError(`stays[${stayIndex}]: duplicate confirmationCode within the request.`);
    }
    seenCodes.add(codeKey);

    const bookingDateRaw = item.bookingDate;
    let bookingDate: string | null = null;
    if (bookingDateRaw !== undefined) {
      if (typeof bookingDateRaw !== "string" || !isValidCalendarDate(bookingDateRaw)) {
        throw new PayrollBackfillValidationError(`stays[${stayIndex}]: bookingDate must be a valid YYYY-MM-DD date.`);
      }
      bookingDate = bookingDateRaw;
    }

    const startDateRaw = item.startDate;
    const endDateRaw = item.endDate;
    if (typeof startDateRaw !== "string" || !isValidCalendarDate(startDateRaw)) {
      throw new PayrollBackfillValidationError(`stays[${stayIndex}]: startDate must be a valid YYYY-MM-DD date.`);
    }
    if (typeof endDateRaw !== "string" || !isValidCalendarDate(endDateRaw)) {
      throw new PayrollBackfillValidationError(`stays[${stayIndex}]: endDate must be a valid YYYY-MM-DD date.`);
    }
    if (endDateRaw <= startDateRaw) {
      throw new PayrollBackfillValidationError(`stays[${stayIndex}]: endDate must be after startDate.`);
    }

    const guestNameRaw = item.guestName;
    if (typeof guestNameRaw !== "string" || !guestNameRaw.trim() || guestNameRaw.length > MAX_TEXT_LENGTH) {
      throw new PayrollBackfillValidationError(`stays[${stayIndex}]: guestName is required (max ${MAX_TEXT_LENGTH} chars).`);
    }
    // DEC-052: normalize before splitting, so a pasted caretaker-sheet name (any casing,
    // stray invisible characters, a pronoun suffix) lands in the registry proper-cased.
    const normalizedGuestName = normalizeGuestName(guestNameRaw);
    if (!normalizedGuestName) {
      throw new PayrollBackfillValidationError(`stays[${stayIndex}]: guestName is required (max ${MAX_TEXT_LENGTH} chars).`);
    }

    const listingRaw = item.listing;
    if (listingRaw !== undefined && (typeof listingRaw !== "string" || listingRaw.length > MAX_TEXT_LENGTH)) {
      throw new PayrollBackfillValidationError(`stays[${stayIndex}]: listing must be a string (max ${MAX_TEXT_LENGTH} chars).`);
    }
    const listing = typeof listingRaw === "string" ? listingRaw.trim() || null : null;

    const guestCountRaw = item.guestCount;
    if (
      guestCountRaw !== undefined &&
      (typeof guestCountRaw !== "number" || !Number.isInteger(guestCountRaw) || guestCountRaw < 1 || guestCountRaw > 50)
    ) {
      throw new PayrollBackfillValidationError(`stays[${stayIndex}]: guestCount must be a whole number between 1 and 50.`);
    }
    const guestCount = typeof guestCountRaw === "number" ? guestCountRaw : null;

    const directMatch = DIRECT_BOOKING_CODE_RE.exec(confirmationCode);
    if (directMatch) {
      return { kind: "direct", stayIndex, bookingId: Number(directMatch[1]) };
    }

    if (!AIRBNB_CODE_RE.test(confirmationCode)) {
      throw new PayrollBackfillValidationError(
        `stays[${stayIndex}]: confirmationCode must be an Airbnb code ("HM...") or a direct booking ("Booking #<n>").`
      );
    }

    const propertySlugRaw = item.propertySlug;
    let propertySlug: string | null = null;
    if (propertySlugRaw !== undefined) {
      if (typeof propertySlugRaw !== "string" || !propertyIdBySlug.has(propertySlugRaw)) {
        throw new PayrollBackfillValidationError(`stays[${stayIndex}]: unknown propertySlug.`);
      }
      propertySlug = propertySlugRaw;
    }
    if (!propertySlug && listing) {
      propertySlug = mapListingTitleToPropertySlug(listing);
    }
    if (!propertySlug) {
      throw new PayrollBackfillValidationError(
        `stays[${stayIndex}]: could not determine a property — pass propertySlug, or a listing title that maps to exactly one known listing.`
      );
    }

    const { first, last } = splitGuestName(normalizedGuestName);

    return {
      kind: "airbnb",
      stayIndex,
      confirmationCode,
      bookingDate,
      startDate: toUtcMidnight(startDateRaw),
      endDate: toUtcMidnight(endDateRaw),
      guestFirstName: first,
      guestLastName: last,
      guestCount,
      listing,
      propertyId: propertyIdBySlug.get(propertySlug)!,
      propertySlug,
    };
  });

  return {
    stays,
    includeMissingDirectBookings,
    directBookingFrom,
    directBookingTo,
    normalizeGuestNames,
    confirm: typeof raw.confirm === "string" ? raw.confirm : null,
    planHash: typeof raw.planHash === "string" ? raw.planHash : null,
  };
}

// ── Reconciliation against existing Airbnb GuestStay rows (pure) ───────────────────────────

export interface PayrollBackfillAirbnbCandidateRow {
  id: number;
  propertyId: number;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  externalReservationCode: string | null;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestPhone: string | null;
  guestEmail: string | null;
  guestCount: number | null;
  reservationStatus: string;
  fieldProvenance: string | null;
}

export interface PayrollAirbnbCreateData {
  sourceChannel: "airbnb";
  externalCalendarEventId: null;
  bookingId: null;
  propertyId: number;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestCount: number | null;
  checkInDate: Date;
  checkOutDate: Date;
  externalReservationCode: string;
  reservationStatus: "confirmed";
  needsReviewReason: null;
  dataCompletenessStatus: DataCompleteness;
  fieldProvenance: string;
  lastSyncedFromSourceAt: Date;
}

export interface AirbnbCreateItem {
  type: "create";
  stayIndex: number;
  confirmationCode: string;
  data: PayrollAirbnbCreateData;
}

export interface AirbnbEnrichItem {
  type: "enrich";
  stayIndex: number;
  existingId: number;
  existingStatus: string;
  dateMismatch: boolean;
  statusFixed: boolean;
  /** DEC-052: the row's first/last name was empty and got filled from the payload's guestName. */
  nameFilled: boolean;
  /** DEC-052: the row's guestCount was empty and got filled from the payload's guestCount. */
  countFilled: boolean;
  /** DEC-052: the row already had a non-empty name that disagrees with the payload's —
   *  reported, never written. */
  nameMismatch: boolean;
  data: Record<string, unknown>;
}

export interface AirbnbSkipItem {
  type: "skip";
  stayIndex: number;
  existingId: number;
  existingStatus: string;
  cancelledExisting: boolean;
  /** DEC-052: same meaning as on AirbnbEnrichItem — a skip can still carry a reportable
   *  name mismatch even though nothing else needed a write. */
  nameMismatch: boolean;
}

export interface AirbnbConflictItem {
  type: "conflict";
  stayIndex: number;
  reason: string;
  candidateIds: number[];
}

export interface DirectBookingCreateItem {
  bookingId: number;
  data: GuestStayWritePayload;
}

export interface DirectBookingSkipItem {
  bookingId: number;
}

export interface DirectBookingInvalidItem {
  stayIndex: number | null;
  bookingId: number | null;
  reason: string;
}

// ── Universal guest-name normalization pass (DEC-052) ───────────────────────────────────────
//
// Separate from the stays[]-driven reconciliation above: this walks EVERY non-merged
// GuestStay row (all channels — hil/airbnb/manual), regardless of whether it's referenced in
// the request, and plans a write wherever normalizing the stored first/last name would change
// it. Only the name columns are written — no provenance/completeness recompute, since
// normalization changes formatting only, never the underlying source/verification facts.

export interface NameNormalizeCandidateRow {
  id: number;
  guestFirstName: string | null;
  guestLastName: string | null;
  sourceChannel: string;
  externalReservationCode: string | null;
  bookingId: number | null;
  reservationStatus: string;
}

export interface NameNormalizeItem {
  guestStayId: number;
  confirmationCode: string | null;
  channel: string;
  status: string;
  before: { guestFirstName: string | null; guestLastName: string | null };
  after: { guestFirstName: string | null; guestLastName: string | null };
  data: { guestFirstName: string | null; guestLastName: string | null; lastSyncedFromSourceAt: Date };
}

function confirmationCodeForNormalizeRow(row: NameNormalizeCandidateRow): string | null {
  if (row.bookingId !== null) return `Booking #${row.bookingId}`;
  return row.externalReservationCode ?? null;
}

/**
 * Plans a name-only update for every row whose normalized name differs from what's stored.
 * Reports every row's status/channel/confirmation code for the dry-run display even though
 * only the name columns are ever written. Idempotent: re-running against already-normalized
 * data plans nothing (normalizeGuestNamePair is idempotent — see guest-name.ts).
 */
export function planGuestNameNormalization(
  rows: NameNormalizeCandidateRow[],
  now: Date = new Date()
): NameNormalizeItem[] {
  const items: NameNormalizeItem[] = [];
  for (const row of rows) {
    const { firstName, lastName } = normalizeGuestNamePair(row.guestFirstName, row.guestLastName);
    if (firstName === row.guestFirstName && lastName === row.guestLastName) continue;
    items.push({
      guestStayId: row.id,
      confirmationCode: confirmationCodeForNormalizeRow(row),
      channel: row.sourceChannel,
      status: row.reservationStatus,
      before: { guestFirstName: row.guestFirstName, guestLastName: row.guestLastName },
      after: { guestFirstName: firstName, guestLastName: lastName },
      data: { guestFirstName: firstName, guestLastName: lastName, lastSyncedFromSourceAt: now },
    });
  }
  return items;
}

// ── Airbnb name mismatch reporting (DEC-052) ────────────────────────────────────────────────

export interface AirbnbNameMismatchItem {
  stayIndex: number;
  existingId: number;
  existingName: { guestFirstName: string | null; guestLastName: string | null };
  payloadName: { guestFirstName: string | null; guestLastName: string | null };
}

export interface PayrollBackfillPlan {
  airbnbCreate: AirbnbCreateItem[];
  airbnbEnrich: AirbnbEnrichItem[];
  airbnbSkip: AirbnbSkipItem[];
  airbnbConflict: AirbnbConflictItem[];
  airbnbNameMismatch: AirbnbNameMismatchItem[];
  nameNormalize: NameNormalizeItem[];
  directBookingCreate: DirectBookingCreateItem[];
  directBookingSkip: DirectBookingSkipItem[];
  directBookingInvalid: DirectBookingInvalidItem[];
  planHash: string;
}

/** Booking row shape needed to plan an explicit `Booking #<n>` stay item. */
export interface PayrollBackfillBookingRow extends BookingForGuestStay {
  hasGuestStay: boolean;
}

export interface PayrollBackfillPlanInput {
  stays: ValidatedPayrollStay[];
  /** Non-merged `sourceChannel: "airbnb"` GuestStay rows — the full candidate pool. */
  airbnbCandidates: PayrollBackfillAirbnbCandidateRow[];
  /** Keyed by `Booking.id`, loaded by the caller for exactly the `Booking #<n>` ids referenced
   *  by `stays` — absent means "not found." */
  bookingLookup: ReadonlyMap<number, PayrollBackfillBookingRow>;
  /** Pending/confirmed Bookings with no GuestStay in the requested date window — already
   *  filtered by the caller; empty when `includeMissingDirectBookings` is false (the caller
   *  skips the query entirely in that case). */
  missingDirectBookingCandidates: { bookingId: number; booking: BookingForGuestStay }[];
  includeMissingDirectBookings: boolean;
  /** Default `true`. When `true`, every non-merged GuestStay row is loaded by the caller into
   *  `nameNormalizeCandidates`, and a matched Airbnb row additionally gets the fill-empty-
   *  name/guest-count/mismatch checks below. `false` disables both and leaves
   *  `nameNormalizeCandidates` ignored (the caller should pass `[]` to skip the query). */
  normalizeGuestNames: boolean;
  /** Every non-merged GuestStay row, loaded by the caller — only consulted when
   *  `normalizeGuestNames` is true. */
  nameNormalizeCandidates: NameNormalizeCandidateRow[];
  actorId: number;
  now?: Date;
}

type MatchResult =
  | { kind: "none" }
  | { kind: "match"; candidate: PayrollBackfillAirbnbCandidateRow }
  | { kind: "conflict"; reason: string; candidateIds: number[] };

function isBlankCode(code: string | null): boolean {
  return code === null || code.trim() === "";
}

function codeEqualsNorm(code: string | null, codeNorm: string): boolean {
  return !isBlankCode(code) && code!.trim().toLowerCase() === codeNorm;
}

/**
 * A date match may only be used to enrich a row that doesn't already carry someone else's
 * reservation code — same DEC-048 safety rule, preventing one reservation's facts landing on
 * a different reservation that happens to share the same property and exact dates.
 */
function isEligibleDateMatch(c: PayrollBackfillAirbnbCandidateRow, codeNorm: string): boolean {
  return isBlankCode(c.externalReservationCode) || codeEqualsNorm(c.externalReservationCode, codeNorm);
}

/** Code match first (exact, trimmed, case-insensitive), then (property, exact dates) among codeless rows. */
function findAirbnbMatch(stay: ValidatedAirbnbStay, candidates: PayrollBackfillAirbnbCandidateRow[]): MatchResult {
  const codeNorm = stay.confirmationCode.toLowerCase();
  const codeMatches = candidates.filter((c) => (c.externalReservationCode ?? "").trim().toLowerCase() === codeNorm);
  if (codeMatches.length > 1) {
    return {
      kind: "conflict",
      reason: "Multiple existing Airbnb stays share this reservation code.",
      candidateIds: codeMatches.map((c) => c.id),
    };
  }
  if (codeMatches.length === 1) {
    const match = codeMatches[0];
    if (match.propertyId !== stay.propertyId) {
      return { kind: "conflict", reason: "This reservation code is linked to a different property.", candidateIds: [match.id] };
    }
    return { kind: "match", candidate: match };
  }

  const dateMatches = candidates.filter(
    (c) =>
      c.propertyId === stay.propertyId &&
      c.checkInDate !== null &&
      c.checkOutDate !== null &&
      c.checkInDate.getTime() === stay.startDate.getTime() &&
      c.checkOutDate.getTime() === stay.endDate.getTime()
  );
  if (dateMatches.length === 0) return { kind: "none" };

  if (dateMatches.length === 1) {
    const match = dateMatches[0];
    if (!isEligibleDateMatch(match, codeNorm)) {
      return { kind: "conflict", reason: "This date match already stores a different reservation code.", candidateIds: [match.id] };
    }
    return { kind: "match", candidate: match };
  }

  const eligible = dateMatches.filter((c) => isEligibleDateMatch(c, codeNorm));
  if (eligible.length === 1) return { kind: "match", candidate: eligible[0] };
  if (eligible.length === 0) {
    return {
      kind: "conflict",
      reason: "Multiple existing Airbnb stays match these dates on this property, each with a different reservation code.",
      candidateIds: dateMatches.map((c) => c.id),
    };
  }
  return {
    kind: "conflict",
    reason: "Multiple existing Airbnb stays match these dates on this property.",
    candidateIds: eligible.map((c) => c.id),
  };
}

function buildAirbnbCreateItem(stay: ValidatedAirbnbStay, actorId: number, now: Date): AirbnbCreateItem {
  const nowIso = now.toISOString();
  const verifiedEntry = { source: "payroll_backfill" as const, verified: true, verifiedAt: nowIso, verifiedBy: actorId };
  const provenance: FieldProvenanceMap = { externalReservationCode: verifiedEntry };
  if (stay.guestFirstName !== null) provenance.guestFirstName = verifiedEntry;
  if (stay.guestLastName !== null) provenance.guestLastName = verifiedEntry;
  if (stay.guestCount !== null) provenance.guestCount = verifiedEntry;

  const payrollMeta: PayrollProvenanceMeta = {};
  if (stay.bookingDate) payrollMeta.bookedOn = stay.bookingDate;
  if (stay.listing) payrollMeta.listingTitle = stay.listing;

  const dataCompletenessStatus = computeDataCompleteness({
    guestFirstName: stay.guestFirstName,
    guestLastName: stay.guestLastName,
    guestPhone: null,
    guestEmail: null,
    guestCount: stay.guestCount,
    hasReservationCode: true,
  });

  return {
    type: "create",
    stayIndex: stay.stayIndex,
    confirmationCode: stay.confirmationCode,
    data: {
      sourceChannel: "airbnb",
      externalCalendarEventId: null,
      bookingId: null,
      propertyId: stay.propertyId,
      guestFirstName: stay.guestFirstName,
      guestLastName: stay.guestLastName,
      guestCount: stay.guestCount,
      checkInDate: stay.startDate,
      checkOutDate: stay.endDate,
      externalReservationCode: stay.confirmationCode,
      reservationStatus: "confirmed",
      needsReviewReason: null,
      dataCompletenessStatus,
      fieldProvenance: JSON.stringify({
        ...provenance,
        ...(Object.keys(payrollMeta).length > 0 ? { __payroll: payrollMeta } : {}),
      }),
      lastSyncedFromSourceAt: now,
    },
  };
}

/** `true` when both fields are "no name on file at all" — null, empty, or whitespace/
 *  invisible-only (DEC-053; delegates to the shared `isBlankGuestName` so this agrees with
 *  every other write path's definition of blank, instead of each one drifting on its own
 *  `=== ""` check). */
function isBlankName(first: string | null, last: string | null): boolean {
  return isBlankGuestName(first) && isBlankGuestName(last);
}

/**
 * Builds the enrich (or skip/report) item for a matched existing row — see this module's
 * header comment for the exact rules. Never changes `reservationStatus` except the one
 * `needs_review` → `confirmed` fix path; never touches a `cancelled` row at all.
 */
function buildAirbnbMatchItem(
  stay: ValidatedAirbnbStay,
  existing: PayrollBackfillAirbnbCandidateRow,
  actorId: number,
  now: Date,
  normalizeGuestNames: boolean
): { item: AirbnbEnrichItem | AirbnbSkipItem; mismatch?: AirbnbNameMismatchItem } {
  if (existing.reservationStatus === "cancelled") {
    return {
      item: {
        type: "skip",
        stayIndex: stay.stayIndex,
        existingId: existing.id,
        existingStatus: "cancelled",
        cancelledExisting: true,
        nameMismatch: false,
      },
    };
  }

  const nowIso = now.toISOString();
  const verifiedEntry = { source: "payroll_backfill" as const, verified: true, verifiedAt: nowIso, verifiedBy: actorId };
  const existingProvenance = parseFieldProvenance(existing.fieldProvenance);
  const nextProvenance: FieldProvenanceMap = { ...existingProvenance };
  const existingPayrollMeta = readPayrollProvenanceMeta(existingProvenance);
  const nextPayrollMeta: PayrollProvenanceMeta = { ...existingPayrollMeta };

  const data: Record<string, unknown> = {};
  let needsWrite = false;

  if (isBlankCode(existing.externalReservationCode)) {
    data.externalReservationCode = stay.confirmationCode;
    nextProvenance.externalReservationCode = verifiedEntry;
    needsWrite = true;
  }

  // Dates: fill only when null; never change a non-null date. A non-null/non-null pair that
  // disagrees is reported as `dateMismatch`, never written.
  let dateMismatch = false;
  if (existing.checkInDate === null && existing.checkOutDate === null) {
    data.checkInDate = stay.startDate;
    data.checkOutDate = stay.endDate;
    nextProvenance.checkInDate = verifiedEntry;
    nextProvenance.checkOutDate = verifiedEntry;
    needsWrite = true;
  } else if (existing.checkInDate !== null && existing.checkOutDate !== null) {
    dateMismatch =
      existing.checkInDate.getTime() !== stay.startDate.getTime() || existing.checkOutDate.getTime() !== stay.endDate.getTime();
  } else {
    // One of the two is null and the other isn't — GuestStay never actually writes dates this
    // way, but treat it conservatively as a mismatch rather than guessing a partial fill.
    dateMismatch = true;
  }

  // Booked-on: only stored the first time (never overwrites an existing fact).
  if (stay.bookingDate && existingPayrollMeta.bookedOn === undefined) {
    nextPayrollMeta.bookedOn = stay.bookingDate;
    needsWrite = true;
  }

  // Listing title: refreshed unconditionally whenever the request supplies one.
  if (stay.listing && existingPayrollMeta.listingTitle !== stay.listing) {
    nextPayrollMeta.listingTitle = stay.listing;
    needsWrite = true;
  }

  // needs_review -> confirmed, only when the dates are null or agree (never on a mismatch).
  let statusFixed = false;
  if (existing.reservationStatus === "needs_review" && !dateMismatch) {
    data.reservationStatus = "confirmed";
    statusFixed = true;
    needsWrite = true;
  }

  // DEC-052: fill an empty name/guest count from the payload, or report a mismatch against a
  // non-empty existing name — never overwrite a non-empty name.
  let nameFilled = false;
  let countFilled = false;
  let mismatch: AirbnbNameMismatchItem | undefined;
  if (normalizeGuestNames) {
    const payloadHasName = stay.guestFirstName !== null || stay.guestLastName !== null;
    if (isBlankName(existing.guestFirstName, existing.guestLastName)) {
      if (payloadHasName) {
        data.guestFirstName = stay.guestFirstName;
        data.guestLastName = stay.guestLastName;
        nextProvenance.guestFirstName = verifiedEntry;
        nextProvenance.guestLastName = verifiedEntry;
        nameFilled = true;
        needsWrite = true;
      }
    } else if (payloadHasName) {
      // Both sides already normalized (the existing row via this same pass/pipeline, the
      // payload at request-validation time) — compare case-insensitively as a defensive
      // second check, never written either way.
      const existingFull = `${existing.guestFirstName ?? ""} ${existing.guestLastName ?? ""}`.trim().toLowerCase();
      const payloadFull = `${stay.guestFirstName ?? ""} ${stay.guestLastName ?? ""}`.trim().toLowerCase();
      if (existingFull !== payloadFull) {
        mismatch = {
          stayIndex: stay.stayIndex,
          existingId: existing.id,
          existingName: { guestFirstName: existing.guestFirstName, guestLastName: existing.guestLastName },
          payloadName: { guestFirstName: stay.guestFirstName, guestLastName: stay.guestLastName },
        };
      }
    }

    if ((existing.guestCount === null || existing.guestCount === undefined) && stay.guestCount !== null) {
      data.guestCount = stay.guestCount;
      nextProvenance.guestCount = verifiedEntry;
      countFilled = true;
      needsWrite = true;
    }
  }

  if (!needsWrite) {
    return {
      item: {
        type: "skip",
        stayIndex: stay.stayIndex,
        existingId: existing.id,
        existingStatus: existing.reservationStatus,
        cancelledExisting: false,
        nameMismatch: mismatch !== undefined,
      },
      mismatch,
    };
  }

  const effectiveFirstName = (data.guestFirstName as string | null | undefined) ?? existing.guestFirstName;
  const effectiveLastName = (data.guestLastName as string | null | undefined) ?? existing.guestLastName;
  const effectiveGuestCount = (data.guestCount as number | null | undefined) ?? existing.guestCount;
  const hasReservationCode = !isBlankCode(existing.externalReservationCode) || "externalReservationCode" in data;
  data.dataCompletenessStatus = computeDataCompleteness({
    guestFirstName: effectiveFirstName,
    guestLastName: effectiveLastName,
    guestPhone: existing.guestPhone,
    guestEmail: existing.guestEmail,
    guestCount: effectiveGuestCount,
    hasReservationCode,
  });
  const mergedProvenance = {
    ...nextProvenance,
    ...(Object.keys(nextPayrollMeta).length > 0 ? { __payroll: nextPayrollMeta } : {}),
  };
  data.fieldProvenance = serializeFieldProvenance(mergedProvenance as FieldProvenanceMap);
  data.lastSyncedFromSourceAt = now;

  return {
    item: {
      type: "enrich",
      stayIndex: stay.stayIndex,
      existingId: existing.id,
      existingStatus: existing.reservationStatus,
      dateMismatch,
      statusFixed,
      nameFilled,
      countFilled,
      nameMismatch: mismatch !== undefined,
      data,
    },
    mismatch,
  };
}

function canonicalize(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Strips `lastSyncedFromSourceAt` and every provenance entry's `verifiedAt` so the same
 *  planned data yields the same hash regardless of exactly when dry-run vs apply ran. */
function stripTimestamps(data: Record<string, unknown>): Record<string, unknown> {
  const { lastSyncedFromSourceAt: _omit, ...rest } = data;
  void _omit;
  if (typeof rest.fieldProvenance === "string") {
    try {
      const parsed = JSON.parse(rest.fieldProvenance) as Record<string, unknown>;
      const stripped: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(parsed)) {
        if (entry && typeof entry === "object" && "verifiedAt" in (entry as Record<string, unknown>)) {
          const { verifiedAt: _va, ...entryRest } = entry as Record<string, unknown>;
          void _va;
          stripped[key] = entryRest;
        } else {
          stripped[key] = entry;
        }
      }
      rest.fieldProvenance = JSON.stringify(stripped);
    } catch {
      // Malformed provenance never happens for plan-generated data; leave as-is defensively.
    }
  }
  return rest;
}

function computeBackfillPlanHash(plan: {
  airbnbCreate: AirbnbCreateItem[];
  airbnbEnrich: AirbnbEnrichItem[];
  directBookingCreate: DirectBookingCreateItem[];
  nameNormalize: NameNormalizeItem[];
}): string {
  const entries = [
    ...plan.airbnbCreate.map((i) => ({
      action: "airbnbCreate",
      key: `stay:${i.stayIndex}`,
      data: stripTimestamps(i.data as unknown as Record<string, unknown>),
    })),
    ...plan.airbnbEnrich.map((i) => ({
      action: "airbnbEnrich",
      key: `existing:${i.existingId}`,
      data: stripTimestamps(i.data),
    })),
    ...plan.directBookingCreate.map((i) => ({
      action: "directBookingCreate",
      key: `booking:${i.bookingId}`,
      data: stripTimestamps(i.data as unknown as Record<string, unknown>),
    })),
    ...plan.nameNormalize.map((i) => ({
      action: "nameNormalize",
      key: `existing:${i.guestStayId}`,
      data: stripTimestamps(i.data as unknown as Record<string, unknown>),
    })),
  ].sort((a, b) => (a.action === b.action ? a.key.localeCompare(b.key) : a.action.localeCompare(b.action)));

  return createHash("sha256").update(JSON.stringify(canonicalize(entries))).digest("hex");
}

/**
 * Computes the full plan: for each input stay, match/enrich/create against the loaded Airbnb
 * candidates or the looked-up Booking, plus the missing-direct-booking sweep when requested.
 * Two input stays that would both land on the same existing Airbnb row are both flagged
 * `conflict` instead of either one silently winning (same DEC-048 safety net).
 */
export function planPayrollBackfill(input: PayrollBackfillPlanInput): PayrollBackfillPlan {
  const now = input.now ?? new Date();

  type Resolved =
    | { stayIndex: number; kind: "create" }
    | { stayIndex: number; kind: "match"; candidate: PayrollBackfillAirbnbCandidateRow }
    | { stayIndex: number; kind: "conflict"; reason: string; candidateIds: number[] };

  const airbnbStays = input.stays.filter((s): s is ValidatedAirbnbStay => s.kind === "airbnb");
  const directStays = input.stays.filter((s): s is ValidatedDirectStay => s.kind === "direct");

  const resolved: Resolved[] = airbnbStays.map((stay) => {
    const m = findAirbnbMatch(stay, input.airbnbCandidates);
    if (m.kind === "none") return { stayIndex: stay.stayIndex, kind: "create" };
    if (m.kind === "match") return { stayIndex: stay.stayIndex, kind: "match", candidate: m.candidate };
    return { stayIndex: stay.stayIndex, kind: "conflict", reason: m.reason, candidateIds: m.candidateIds };
  });

  const claimants = new Map<number, number[]>();
  for (const r of resolved) {
    if (r.kind === "match") claimants.set(r.candidate.id, [...(claimants.get(r.candidate.id) ?? []), r.stayIndex]);
  }
  const collidedCandidateIds = new Set([...claimants.entries()].filter(([, idxs]) => idxs.length > 1).map(([id]) => id));

  const airbnbCreate: AirbnbCreateItem[] = [];
  const airbnbEnrich: AirbnbEnrichItem[] = [];
  const airbnbSkip: AirbnbSkipItem[] = [];
  const airbnbConflict: AirbnbConflictItem[] = [];
  const airbnbNameMismatch: AirbnbNameMismatchItem[] = [];

  const byIndex = new Map(airbnbStays.map((s) => [s.stayIndex, s]));
  for (const r of resolved) {
    const stay = byIndex.get(r.stayIndex)!;
    if (r.kind === "conflict") {
      airbnbConflict.push({ type: "conflict", stayIndex: r.stayIndex, reason: r.reason, candidateIds: r.candidateIds });
      continue;
    }
    if (r.kind === "match" && collidedCandidateIds.has(r.candidate.id)) {
      airbnbConflict.push({
        type: "conflict",
        stayIndex: r.stayIndex,
        reason: "Another stay in this request matches the same existing Airbnb record.",
        candidateIds: [r.candidate.id],
      });
      continue;
    }
    if (r.kind === "create") {
      airbnbCreate.push(buildAirbnbCreateItem(stay, input.actorId, now));
      continue;
    }
    const { item, mismatch } = buildAirbnbMatchItem(stay, r.candidate, input.actorId, now, input.normalizeGuestNames);
    if (item.type === "skip") airbnbSkip.push(item);
    else airbnbEnrich.push(item);
    if (mismatch) airbnbNameMismatch.push(mismatch);
  }

  // ── Universal guest-name normalization pass (DEC-052/DEC-053) ───────────────
  //
  // `nameNormalizeCandidates` is loaded by the caller BEFORE this plan runs, so its rows
  // reflect the pre-write DB state — in particular, a row the loop above just planned to
  // name-FILL (airbnbEnrich with `nameFilled: true`) still shows its OLD blank name here. If
  // that old value happens to be a non-null blank (`""`, whitespace, or invisible-only —
  // `isBlankGuestName` treats all of these as blank, but `normalizeGuestNamePair` on an empty
  // string actually returns `null`), the normalize pass would see a "diff" (old `""` vs.
  // normalized `null`) and plan a SECOND write for the same row that sets the name back to
  // `null` — landing after the enrich write in the same `$transaction` and silently erasing
  // the name this very run just filled. Excluding every row already name-filled by the
  // enrich loop above closes that window: the enrich value is already the product of
  // `normalizeGuestName` (via `validatePayrollBackfillRequest`), so it needs no further
  // normalization, and skipping it here is equivalent to (not a degraded version of) merging
  // the two writes into one.
  const namesFilledThisRun = new Set(airbnbEnrich.filter((item) => item.nameFilled).map((item) => item.existingId));
  const nameNormalizeCandidates = input.nameNormalizeCandidates.filter((row) => !namesFilledThisRun.has(row.id));
  const nameNormalize = input.normalizeGuestNames ? planGuestNameNormalization(nameNormalizeCandidates, now) : [];

  // ── Direct HIL bookings ────────────────────────────────────────────────────
  const directBookingCreate: DirectBookingCreateItem[] = [];
  const directBookingSkip: DirectBookingSkipItem[] = [];
  const directBookingInvalid: DirectBookingInvalidItem[] = [];
  const handledBookingIds = new Set<number>();

  for (const stay of directStays) {
    const row = input.bookingLookup.get(stay.bookingId);
    if (!row) {
      directBookingInvalid.push({ stayIndex: stay.stayIndex, bookingId: stay.bookingId, reason: "Booking not found." });
      continue;
    }
    if (row.status !== "pending" && row.status !== "confirmed") {
      directBookingInvalid.push({
        stayIndex: stay.stayIndex,
        bookingId: stay.bookingId,
        reason: `Booking status is "${row.status}", not pending or confirmed.`,
      });
      continue;
    }
    handledBookingIds.add(stay.bookingId);
    if (row.hasGuestStay) {
      directBookingSkip.push({ bookingId: stay.bookingId });
      continue;
    }
    directBookingCreate.push({ bookingId: stay.bookingId, data: planGuestStayFromBooking(row, null, now) });
  }

  if (input.includeMissingDirectBookings) {
    for (const { bookingId, booking } of input.missingDirectBookingCandidates) {
      if (handledBookingIds.has(bookingId)) continue; // avoid double counting vs. an explicit "Booking #n" item
      handledBookingIds.add(bookingId);
      directBookingCreate.push({ bookingId, data: planGuestStayFromBooking(booking, null, now) });
    }
  }

  return {
    airbnbCreate,
    airbnbEnrich,
    airbnbSkip,
    airbnbConflict,
    airbnbNameMismatch,
    nameNormalize,
    directBookingCreate,
    directBookingSkip,
    directBookingInvalid,
    planHash: computeBackfillPlanHash({ airbnbCreate, airbnbEnrich, directBookingCreate, nameNormalize }),
  };
}
