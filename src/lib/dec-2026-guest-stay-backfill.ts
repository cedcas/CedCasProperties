/**
 * TEMPORARY December 2026 Airbnb GuestStay backfill — pure planning logic (DEC-048).
 *
 * Owner-approved, one-time reconciliation of Airbnb-sourced December 2026 reservations
 * (captured from confirmation emails, since iCal never carries guest identity) against the
 * existing `GuestStay` registry, plus a backfill of any December 2026 HIL direct `Booking`
 * still missing its `GuestStay` projection. No Prisma, no clock drift, no I/O — same testing
 * posture as `guest-stay.ts`/`guest-stay-admin.ts`. The route
 * (`src/app/api/admin/dev/backfill-dec-2026-guest-stays/route.ts`) does every DB read/write;
 * this module only validates the request body and computes the plan.
 *
 * DELETE both this file and the route once the December 2026 backfill is confirmed applied —
 * see the route's own header comment.
 */

import { createHash } from "node:crypto";
import { toUtcMidnight } from "@/lib/dates";
import {
  computeDataCompleteness,
  parseFieldProvenance,
  serializeFieldProvenance,
  type DataCompleteness,
  type FieldProvenanceMap,
  type GuestStayWritePayload,
  type ProvenanceField,
} from "@/lib/guest-stay";

export const DEC_2026_BACKFILL_CONFIRM = "APPLY-DEC-2026-GUEST-STAYS";
export const DEC_2026_WINDOW_START = "2026-12-01";
export const DEC_2026_WINDOW_END = "2026-12-31";
export const DEC_2026_WINDOW_START_UTC = toUtcMidnight(DEC_2026_WINDOW_START);
export const DEC_2026_WINDOW_END_UTC = toUtcMidnight(DEC_2026_WINDOW_END);
const MAX_STAYS = 100;
const MAX_NAME_LENGTH = 100;
const MAX_CODE_LENGTH = 32;

export class BackfillValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackfillValidationError";
  }
}

// ── Request validation (pure — property existence is looked up by the caller) ──────────────

const ALLOWED_TOP_KEYS = new Set(["stays", "includeDirectBookings", "confirm", "planHash"]);
const ALLOWED_STAY_KEYS = new Set([
  "propertySlug",
  "externalReservationCode",
  "guestFirstName",
  "guestLastName",
  "checkInDate",
  "checkOutDate",
  "guestCount",
  "reservationStatus",
]);
const DATE_SHAPE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CODE_RE = /^[A-Za-z0-9]+$/;
const PLAN_HASH_RE = /^[0-9a-f]{64}$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isValidCalendarDate(s: string): boolean {
  if (!DATE_SHAPE_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export interface ValidatedBackfillStay {
  propertyId: number;
  propertySlug: string;
  externalReservationCode: string;
  guestFirstName: string;
  guestLastName: string | null;
  checkInDate: Date;
  checkOutDate: Date;
  guestCount: number;
  reservationStatus: "confirmed" | "cancelled";
}

export interface ValidatedBackfillRequest {
  stays: ValidatedBackfillStay[];
  includeDirectBookings: boolean;
  confirm: string | null;
  planHash: string | null;
}

/**
 * Validates and normalizes the POST body. `propertyIdBySlug` must be loaded by the caller
 * (a DB read) — this function never does I/O. Throws `BackfillValidationError` on the first
 * violation found; the route maps that to a 400.
 */
export function validateBackfillRequest(
  raw: unknown,
  propertyIdBySlug: ReadonlyMap<string, number>
): ValidatedBackfillRequest {
  if (!isPlainObject(raw)) throw new BackfillValidationError("Request body must be a JSON object.");
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_TOP_KEYS.has(key)) throw new BackfillValidationError(`Unknown field: "${key}".`);
  }

  const staysRaw = raw.stays;
  if (staysRaw !== undefined && !Array.isArray(staysRaw)) {
    throw new BackfillValidationError("stays must be an array.");
  }
  const staysArr = (staysRaw ?? []) as unknown[];
  if (staysArr.length > MAX_STAYS) {
    throw new BackfillValidationError(`stays may contain at most ${MAX_STAYS} items.`);
  }

  const includeDirectBookingsRaw = raw.includeDirectBookings;
  if (includeDirectBookingsRaw !== undefined && typeof includeDirectBookingsRaw !== "boolean") {
    throw new BackfillValidationError("includeDirectBookings must be a boolean.");
  }
  const includeDirectBookings = includeDirectBookingsRaw === undefined ? true : includeDirectBookingsRaw;

  if (raw.confirm !== undefined && typeof raw.confirm !== "string") {
    throw new BackfillValidationError("confirm must be a string.");
  }
  if (raw.planHash !== undefined && (typeof raw.planHash !== "string" || !PLAN_HASH_RE.test(raw.planHash))) {
    throw new BackfillValidationError("planHash must be a 64-character lowercase hex string.");
  }

  const seenCodes = new Set<string>();
  const stays: ValidatedBackfillStay[] = staysArr.map((item, index) => {
    if (!isPlainObject(item)) throw new BackfillValidationError(`stays[${index}] must be an object.`);
    for (const key of Object.keys(item)) {
      if (!ALLOWED_STAY_KEYS.has(key)) throw new BackfillValidationError(`stays[${index}]: unknown field "${key}".`);
    }

    const propertySlug = item.propertySlug;
    if (typeof propertySlug !== "string" || !propertyIdBySlug.has(propertySlug)) {
      throw new BackfillValidationError(`stays[${index}]: unknown propertySlug.`);
    }
    const propertyId = propertyIdBySlug.get(propertySlug)!;

    const codeRaw = item.externalReservationCode;
    if (typeof codeRaw !== "string") {
      throw new BackfillValidationError(`stays[${index}]: externalReservationCode is required.`);
    }
    const externalReservationCode = codeRaw.trim();
    if (!externalReservationCode || externalReservationCode.length > MAX_CODE_LENGTH || !CODE_RE.test(externalReservationCode)) {
      throw new BackfillValidationError(`stays[${index}]: invalid externalReservationCode.`);
    }
    const codeKey = externalReservationCode.toLowerCase();
    if (seenCodes.has(codeKey)) {
      throw new BackfillValidationError(`stays[${index}]: duplicate externalReservationCode within the request.`);
    }
    seenCodes.add(codeKey);

    const firstNameRaw = item.guestFirstName;
    if (typeof firstNameRaw !== "string" || !firstNameRaw.trim() || firstNameRaw.length > MAX_NAME_LENGTH) {
      throw new BackfillValidationError(`stays[${index}]: guestFirstName is required (max ${MAX_NAME_LENGTH} chars).`);
    }
    const guestFirstName = firstNameRaw.trim();

    const lastNameRaw = item.guestLastName;
    if (lastNameRaw !== undefined && lastNameRaw !== null && (typeof lastNameRaw !== "string" || lastNameRaw.length > MAX_NAME_LENGTH)) {
      throw new BackfillValidationError(`stays[${index}]: guestLastName must be a string or null (max ${MAX_NAME_LENGTH} chars).`);
    }
    const guestLastName = typeof lastNameRaw === "string" ? lastNameRaw.trim() || null : null;

    const checkInDateRaw = item.checkInDate;
    const checkOutDateRaw = item.checkOutDate;
    if (typeof checkInDateRaw !== "string" || !isValidCalendarDate(checkInDateRaw)) {
      throw new BackfillValidationError(`stays[${index}]: checkInDate must be a valid YYYY-MM-DD date.`);
    }
    if (typeof checkOutDateRaw !== "string" || !isValidCalendarDate(checkOutDateRaw)) {
      throw new BackfillValidationError(`stays[${index}]: checkOutDate must be a valid YYYY-MM-DD date.`);
    }
    if (checkOutDateRaw <= checkInDateRaw) {
      throw new BackfillValidationError(`stays[${index}]: checkOutDate must be after checkInDate.`);
    }
    if (checkInDateRaw > DEC_2026_WINDOW_END || checkOutDateRaw < DEC_2026_WINDOW_START) {
      throw new BackfillValidationError(`stays[${index}]: dates must overlap December 2026.`);
    }

    const guestCountRaw = item.guestCount;
    if (typeof guestCountRaw !== "number" || !Number.isInteger(guestCountRaw) || guestCountRaw < 1 || guestCountRaw > 30) {
      throw new BackfillValidationError(`stays[${index}]: guestCount must be a whole number between 1 and 30.`);
    }

    const reservationStatusRaw = item.reservationStatus;
    if (reservationStatusRaw !== "confirmed" && reservationStatusRaw !== "cancelled") {
      throw new BackfillValidationError(`stays[${index}]: reservationStatus must be "confirmed" or "cancelled".`);
    }

    return {
      propertyId,
      propertySlug,
      externalReservationCode,
      guestFirstName,
      guestLastName,
      checkInDate: toUtcMidnight(checkInDateRaw),
      checkOutDate: toUtcMidnight(checkOutDateRaw),
      guestCount: guestCountRaw,
      reservationStatus: reservationStatusRaw,
    };
  });

  return {
    stays,
    includeDirectBookings,
    confirm: typeof raw.confirm === "string" ? raw.confirm : null,
    planHash: typeof raw.planHash === "string" ? raw.planHash : null,
  };
}

// ── Reconciliation against existing Airbnb GuestStay rows (pure) ───────────────────────────

export interface AirbnbCandidateRow {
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
  dataCompletenessStatus: string;
  fieldProvenance: string | null;
}

export interface AirbnbGuestStayCreateData {
  sourceChannel: "airbnb";
  externalCalendarEventId: null;
  bookingId: null;
  propertyId: number;
  guestFirstName: string;
  guestLastName: string | null;
  guestCount: number;
  checkInDate: Date;
  checkOutDate: Date;
  externalReservationCode: string;
  reservationStatus: "confirmed" | "cancelled";
  needsReviewReason: null;
  dataCompletenessStatus: DataCompleteness;
  fieldProvenance: string;
  lastSyncedFromSourceAt: Date;
}

export interface AirbnbCreateItem {
  type: "create";
  stayIndex: number;
  propertySlug: string;
  externalReservationCode: string;
  data: AirbnbGuestStayCreateData;
}

export interface AirbnbEnrichItem {
  type: "enrich";
  stayIndex: number;
  existingId: number;
  propertySlug: string;
  externalReservationCode: string;
  dateMismatch: boolean;
  data: Record<string, unknown>;
}

export interface AirbnbSkipItem {
  type: "skip";
  stayIndex: number;
  existingId: number;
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

export interface BackfillPlan {
  airbnbCreate: AirbnbCreateItem[];
  airbnbEnrich: AirbnbEnrichItem[];
  airbnbSkip: AirbnbSkipItem[];
  airbnbConflict: AirbnbConflictItem[];
  directBookingCreate: DirectBookingCreateItem[];
  planHash: string;
}

export interface BackfillPlanInput {
  stays: ValidatedBackfillStay[];
  airbnbCandidates: AirbnbCandidateRow[];
  directBookingCandidates: DirectBookingCreateItem[];
  includeDirectBookings: boolean;
  actorId: number;
  now?: Date;
}

type MatchResult =
  | { kind: "none" }
  | { kind: "match"; candidate: AirbnbCandidateRow }
  | { kind: "conflict"; reason: string; candidateIds: number[] };

function isBlankCode(code: string | null): boolean {
  return code === null || code.trim() === "";
}

/** True when `code` is non-blank and equals `codeNorm` (already lowercased, trimmed). */
function codeEqualsNorm(code: string | null, codeNorm: string): boolean {
  return !isBlankCode(code) && code!.trim().toLowerCase() === codeNorm;
}

/**
 * A date match may only be used to enrich a row that doesn't already carry someone else's
 * reservation code — otherwise one reservation's guest details could land on a different
 * reservation that happens to share the same property and exact dates (e.g. a cancelled stay
 * and a later confirmed one). A row is eligible when its stored code is null/blank or equals
 * the input code (the latter can't actually occur here since an exact code match is handled
 * before this is ever called).
 */
function isEligibleDateMatch(c: AirbnbCandidateRow, codeNorm: string): boolean {
  return isBlankCode(c.externalReservationCode) || codeEqualsNorm(c.externalReservationCode, codeNorm);
}

/** Code match first (exact, trimmed, case-insensitive), then (propertyId, dates) among the rest. */
function findMatch(stay: ValidatedBackfillStay, candidates: AirbnbCandidateRow[]): MatchResult {
  const codeNorm = stay.externalReservationCode.toLowerCase();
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
      return {
        kind: "conflict",
        reason: "This reservation code is linked to a different property.",
        candidateIds: [match.id],
      };
    }
    return { kind: "match", candidate: match };
  }

  const dateMatches = candidates.filter(
    (c) =>
      c.propertyId === stay.propertyId &&
      c.checkInDate !== null &&
      c.checkOutDate !== null &&
      c.checkInDate.getTime() === stay.checkInDate.getTime() &&
      c.checkOutDate.getTime() === stay.checkOutDate.getTime()
  );
  if (dateMatches.length === 0) return { kind: "none" };

  if (dateMatches.length === 1) {
    const match = dateMatches[0];
    if (!isEligibleDateMatch(match, codeNorm)) {
      return {
        kind: "conflict",
        reason: "This date match already stores a different reservation code.",
        candidateIds: [match.id],
      };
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

function buildCreateItem(stay: ValidatedBackfillStay, stayIndex: number, actorId: number, now: Date): AirbnbCreateItem {
  const nowIso = now.toISOString();
  const verifiedEntry = { source: "airbnb_email" as const, verified: true, verifiedAt: nowIso, verifiedBy: actorId };
  const provenance: FieldProvenanceMap = {
    guestFirstName: verifiedEntry,
    guestCount: verifiedEntry,
    externalReservationCode: verifiedEntry,
  };
  if (stay.guestLastName !== null) provenance.guestLastName = verifiedEntry;
  if (stay.reservationStatus === "cancelled") {
    provenance.reservationStatus = { ...verifiedEntry, resolvedStatus: "cancelled" };
  }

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
    stayIndex,
    propertySlug: stay.propertySlug,
    externalReservationCode: stay.externalReservationCode,
    data: {
      sourceChannel: "airbnb",
      externalCalendarEventId: null,
      bookingId: null,
      propertyId: stay.propertyId,
      guestFirstName: stay.guestFirstName,
      guestLastName: stay.guestLastName,
      guestCount: stay.guestCount,
      checkInDate: stay.checkInDate,
      checkOutDate: stay.checkOutDate,
      externalReservationCode: stay.externalReservationCode,
      reservationStatus: stay.reservationStatus,
      needsReviewReason: null,
      dataCompletenessStatus,
      fieldProvenance: serializeFieldProvenance(provenance),
      lastSyncedFromSourceAt: now,
    },
  };
}

/**
 * Builds the enrich write (if anything actually needs writing) for a matched existing row.
 * `noChange: true` means every target field already equals the planned value AND its
 * provenance is already verified — the caller records this as a skip, not an enrich, so a
 * repeated run never churns `updatedAt`.
 */
function buildEnrichItem(
  stay: ValidatedBackfillStay,
  stayIndex: number,
  existing: AirbnbCandidateRow,
  actorId: number,
  now: Date
): { noChange: boolean; item: AirbnbEnrichItem } {
  const nowIso = now.toISOString();
  const existingProvenance = parseFieldProvenance(existing.fieldProvenance);
  const nextProvenance: FieldProvenanceMap = { ...existingProvenance };
  const verifiedEntry = { source: "airbnb_email" as const, verified: true, verifiedAt: nowIso, verifiedBy: actorId };
  const isVerified = (field: ProvenanceField) => existingProvenance[field]?.verified === true;

  const data: Record<string, unknown> = {};
  let needsWrite = false;

  if (existing.guestFirstName !== stay.guestFirstName || !isVerified("guestFirstName")) needsWrite = true;
  data.guestFirstName = stay.guestFirstName;
  nextProvenance.guestFirstName = verifiedEntry;

  let lastNameTouched = false;
  if (stay.guestLastName !== null) {
    lastNameTouched = true;
    if (existing.guestLastName !== stay.guestLastName || !isVerified("guestLastName")) needsWrite = true;
    data.guestLastName = stay.guestLastName;
    nextProvenance.guestLastName = verifiedEntry;
  }

  if (existing.guestCount !== stay.guestCount || !isVerified("guestCount")) needsWrite = true;
  data.guestCount = stay.guestCount;
  nextProvenance.guestCount = verifiedEntry;

  const existingCodeNorm = (existing.externalReservationCode ?? "").trim().toLowerCase();
  if (existingCodeNorm !== stay.externalReservationCode.toLowerCase() || !isVerified("externalReservationCode")) needsWrite = true;
  data.externalReservationCode = stay.externalReservationCode;
  nextProvenance.externalReservationCode = verifiedEntry;

  if (stay.reservationStatus === "cancelled") {
    const resolvedAlready =
      existingProvenance.reservationStatus?.verified === true && existingProvenance.reservationStatus?.resolvedStatus === "cancelled";
    if (existing.reservationStatus !== "cancelled" || !resolvedAlready) needsWrite = true;
    data.reservationStatus = "cancelled";
    nextProvenance.reservationStatus = { ...verifiedEntry, resolvedStatus: "cancelled" };
  }

  const dateMismatch =
    existing.checkInDate !== null &&
    existing.checkOutDate !== null &&
    (existing.checkInDate.getTime() !== stay.checkInDate.getTime() || existing.checkOutDate.getTime() !== stay.checkOutDate.getTime());

  const baseItem = {
    type: "enrich" as const,
    stayIndex,
    existingId: existing.id,
    propertySlug: stay.propertySlug,
    externalReservationCode: stay.externalReservationCode,
    dateMismatch,
  };

  if (!needsWrite) {
    return { noChange: true, item: { ...baseItem, data: {} } };
  }

  const dataCompletenessStatus = computeDataCompleteness({
    guestFirstName: stay.guestFirstName,
    guestLastName: lastNameTouched ? stay.guestLastName : existing.guestLastName,
    guestPhone: existing.guestPhone,
    guestEmail: existing.guestEmail,
    guestCount: stay.guestCount,
    hasReservationCode: true,
  });
  data.dataCompletenessStatus = dataCompletenessStatus;
  data.fieldProvenance = serializeFieldProvenance(nextProvenance);

  return { noChange: false, item: { ...baseItem, data } };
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
      const parsed = JSON.parse(rest.fieldProvenance) as FieldProvenanceMap;
      const stripped: FieldProvenanceMap = {};
      for (const [key, entry] of Object.entries(parsed)) {
        if (!entry) continue;
        const { verifiedAt: _va, ...entryRest } = entry;
        void _va;
        stripped[key as ProvenanceField] = entryRest;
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
  ].sort((a, b) => (a.action === b.action ? a.key.localeCompare(b.key) : a.action.localeCompare(b.action)));

  return createHash("sha256").update(JSON.stringify(canonicalize(entries))).digest("hex");
}

/**
 * Computes the full plan: for each input stay, match/enrich/create against the loaded Airbnb
 * candidates (never read-for-write against Booking/AvailabilityBlock/ExternalCalendarEvent),
 * plus the December 2026 direct-booking backfill when requested. Two input stays that would
 * both land on the same existing row are both flagged `conflict` instead of either one
 * silently winning.
 */
export function planDecember2026Backfill(input: BackfillPlanInput): BackfillPlan {
  const now = input.now ?? new Date();

  type Resolved =
    | { stayIndex: number; kind: "create" }
    | { stayIndex: number; kind: "match"; candidate: AirbnbCandidateRow }
    | { stayIndex: number; kind: "conflict"; reason: string; candidateIds: number[] };

  const resolved: Resolved[] = input.stays.map((stay, stayIndex) => {
    const m = findMatch(stay, input.airbnbCandidates);
    if (m.kind === "none") return { stayIndex, kind: "create" };
    if (m.kind === "match") return { stayIndex, kind: "match", candidate: m.candidate };
    return { stayIndex, kind: "conflict", reason: m.reason, candidateIds: m.candidateIds };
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

  for (const r of resolved) {
    const stay = input.stays[r.stayIndex];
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
      airbnbCreate.push(buildCreateItem(stay, r.stayIndex, input.actorId, now));
      continue;
    }
    const enriched = buildEnrichItem(stay, r.stayIndex, r.candidate, input.actorId, now);
    if (enriched.noChange) {
      airbnbSkip.push({ type: "skip", stayIndex: r.stayIndex, existingId: r.candidate.id });
    } else {
      airbnbEnrich.push(enriched.item);
    }
  }

  const directBookingCreate = input.includeDirectBookings ? input.directBookingCandidates : [];

  return {
    airbnbCreate,
    airbnbEnrich,
    airbnbSkip,
    airbnbConflict,
    directBookingCreate,
    planHash: computeBackfillPlanHash({ airbnbCreate, airbnbEnrich, directBookingCreate }),
  };
}
