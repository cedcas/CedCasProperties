/**
 * Unified Guest Stay Registry (UGSR) — Phase 5 (P06) pure matching/enrichment planner.
 *
 * Pure functions over plain data (no Prisma) — the DB orchestration (loading candidate
 * GuestStay rows, calling this module, writing the result) lives in airbnb-email-sync.ts,
 * mirroring guest-stay.ts/guest-stay-sync.ts's split (Phase 1/2).
 *
 * ONE-WAY INVARIANT (DEC-049): never reads/writes Booking, AvailabilityBlock, or
 * ExternalCalendarEvent — only GuestStay-shaped rows. Must never be imported by
 * availability.ts, booking-amendment.ts's eligibility logic, or external-calendar-sync.ts.
 */

import { toUtcMidnight, manilaTodayKey } from "@/lib/dates";
import {
  computeDataCompleteness,
  parseFieldProvenance,
  readPayrollProvenanceMeta,
  serializeFieldProvenance,
  type DataCompleteness,
  type FieldProvenanceMap,
  type PayrollProvenanceMeta,
  type ProvenanceField,
} from "@/lib/guest-stay";
import type { AirbnbEmailClassification, AirbnbEmailExtractedFields } from "@/lib/airbnb-email";

// ── The `__airbnbEmail` provenance sidecar (ordering guard, documented choice) ──
//
// fieldProvenance is stored as freeform JSON text; parseFieldProvenance/serializeFieldProvenance
// (guest-stay.ts) round-trip it through a typed `FieldProvenanceMap` but never strip unknown
// keys at runtime, so a sidecar key living alongside the typed per-field entries survives
// intact. Phase 5 uses this to track, per GuestStay, the Date of the last email whose fields
// were actually applied — guarding against an OLDER email (reprocessed, or delivered out of
// order across runs) overwriting values written by a NEWER one. This only guards field
// WRITES (contact/date enrichment); cancellation is a one-way terminal state applied
// unconditionally (modulo the admin reservationStatus lock) regardless of email ordering.
interface AirbnbEmailProvenanceMeta {
  lastMessageDate?: string; // ISO instant of the last email whose fields were applied
}

function readAirbnbEmailMeta(raw: Record<string, unknown>): AirbnbEmailProvenanceMeta {
  const meta = raw.__airbnbEmail;
  return meta && typeof meta === "object" ? (meta as AirbnbEmailProvenanceMeta) : {};
}

/** Never throws on malformed/missing JSON — same contract as guest-stay.ts's
 *  parseFieldProvenance, needed here too because this raw form keeps the `__airbnbEmail`
 *  sidecar key that the typed FieldProvenanceMap round-trip does not surface. */
function safeParseProvenanceRaw(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ── Candidate rows (loaded by the DB layer, shaped here) ───────────────────

export interface AirbnbEmailCandidateRow {
  id: number;
  propertyId: number;
  sourceChannel: string;
  externalCalendarEventId: number | null;
  mergedIntoStayId: number | null;
  reservationStatus: string;
  needsReviewReason: string | null;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  externalReservationCode: string | null;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestPhone: string | null;
  guestEmail: string | null;
  guestCount: number | null;
  fieldProvenance: string | null;
}

// ── Plan result ───────────────────────────────────────────────────────────

export interface GuestStayCreateFromEmailPayload {
  sourceChannel: "airbnb";
  propertyId: number;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestCount: number | null;
  externalReservationCode: string | null;
  reservationStatus: "confirmed" | "needs_review";
  needsReviewReason: string | null;
  dataCompletenessStatus: DataCompleteness;
  fieldProvenance: string;
  lastSyncedFromSourceAt: Date;
}

export interface GuestStayUpdateFromEmailPayload {
  checkInDate?: Date;
  checkOutDate?: Date;
  guestFirstName?: string | null;
  guestLastName?: string | null;
  guestCount?: number | null;
  externalReservationCode?: string | null;
  reservationStatus?: string;
  needsReviewReason?: string | null;
  dataCompletenessStatus: DataCompleteness;
  fieldProvenance: string;
  lastSyncedFromSourceAt: Date;
}

export type AirbnbEmailPlan =
  | { action: "ignore" }
  | { action: "unknown_listing" }
  | { action: "no_match" }
  | { action: "ambiguous"; candidateIds: number[]; reason: string }
  | { action: "code_conflict"; candidateId: number; reason: string }
  | { action: "status_locked"; guestStayId: number }
  | { action: "none"; guestStayId: number }
  | { action: "create"; payload: GuestStayCreateFromEmailPayload }
  | { action: "update"; guestStayId: number; payload: GuestStayUpdateFromEmailPayload }
  | { action: "cancel"; guestStayId: number; payload: { reservationStatus: "cancelled"; lastSyncedFromSourceAt: Date } };

export interface AirbnbEmailPlanInput {
  classification: AirbnbEmailClassification;
  fields: AirbnbEmailExtractedFields;
  /** Resolved from fields.propertySlug by the DB layer; null = unmappable listing. */
  propertyId: number | null;
  /** Non-merged-away rows whose stored externalReservationCode matches the email's code. */
  candidatesByCode: AirbnbEmailCandidateRow[];
  /** `sourceChannel:"airbnb"` rows on `propertyId` (unlinked or iCal-linked, never
   *  merged-away) whose checkInDate/checkOutDate EXACTLY equal the email's dates and whose
   *  stored externalReservationCode is null/blank — the date-fallback strategy, only
   *  consulted when candidatesByCode is empty (spec: "Else match ... only when the stored
   *  code is null/blank"). */
  candidatesByPropertyAndDates: AirbnbEmailCandidateRow[];
  /** Set by the DB layer when the email carries a code that matched nothing, and exactly one
   *  same-property/exact-date Airbnb row already stores a DIFFERENT non-empty code (so it was
   *  excluded from `candidatesByPropertyAndDates` above). Writing a new row in that situation
   *  would create a duplicate — see the `code_conflict` plan action. */
  conflictingCodeCandidateId?: number | null;
  emailMessageDate: Date;
  now: Date;
}

const AMBIGUOUS_REASON = "Possible duplicate: more than one existing stay matches this email";
const CODE_CONFLICT_REASON =
  "Possible duplicate: an existing Airbnb stay on this property for these exact dates stores a different reservation code";
const MODIFICATION_PROVISIONAL_REASON =
  "Modification email received before a matching reservation was found on this listing";
const ICAL_DATE_CONFLICT_REASON = "Email-reported dates disagree with the linked calendar event's dates";
const VERIFIED_FIELD_CONFLICT_REASON = "Email-reported value conflicts with a manually-verified field";

function isVerified(provenance: FieldProvenanceMap, field: string): boolean {
  return (provenance as Record<string, { verified?: boolean } | undefined>)[field]?.verified === true;
}

/**
 * Builds the single write plan for one authenticated, classified, extracted Airbnb email —
 * pure, no DB. The DB layer (airbnb-email-sync.ts) loads `candidatesByCode`/
 * `candidatesByPropertyAndDates` and performs whatever write this returns.
 */
export function planAirbnbEmailGuestStayAction(input: AirbnbEmailPlanInput): AirbnbEmailPlan {
  const { classification, fields } = input;

  if (classification === "unknown") return { action: "ignore" };

  // Matcher: code first; date-fallback only when no code match was found (spec §5.3-style
  // rule applied to email). Both candidate lists are already de-duplicated by the DB layer.
  const matched = input.candidatesByCode.length > 0 ? input.candidatesByCode : input.candidatesByPropertyAndDates;

  if (matched.length > 1) {
    return { action: "ambiguous", candidateIds: matched.map((c) => c.id), reason: AMBIGUOUS_REASON };
  }

  // §5.3-style conflicting-code guard: the email's code matched nothing, and exactly one
  // same-property/exact-date Airbnb row already stores a DIFFERENT non-empty code. Writing a
  // new row (or enriching some other row) here would duplicate that existing stay under a
  // second code — flag for admin review instead, never write guest data.
  if (matched.length === 0 && input.conflictingCodeCandidateId != null) {
    return { action: "code_conflict", candidateId: input.conflictingCodeCandidateId, reason: CODE_CONFLICT_REASON };
  }

  if (classification === "cancellation") {
    if (matched.length === 0) return { action: "no_match" };
    const candidate = matched[0];
    const provenance = parseFieldProvenance(candidate.fieldProvenance);
    if (isVerified(provenance, "reservationStatus")) return { action: "status_locked", guestStayId: candidate.id };
    if (candidate.reservationStatus === "cancelled") return { action: "none", guestStayId: candidate.id };
    return {
      action: "cancel",
      guestStayId: candidate.id,
      payload: { reservationStatus: "cancelled", lastSyncedFromSourceAt: input.now },
    };
  }

  // new_reservation | modification | reminder — enrichment classifications.
  if (matched.length === 0) {
    if (input.propertyId === null) return { action: "unknown_listing" };

    if (classification === "modification") {
      // §8.4: a modification implies SOME reservation exists; create a provisional
      // placeholder rather than silently dropping it, even with little/no extracted data.
      const provenance: FieldProvenanceMap = {};
      if (fields.reservationCode) {
        provenance.externalReservationCode = { source: "airbnb_email", verified: false };
      }
      return {
        action: "create",
        payload: {
          sourceChannel: "airbnb",
          propertyId: input.propertyId,
          checkInDate: fields.checkInDate,
          checkOutDate: fields.checkOutDate,
          guestFirstName: fields.guestFirstName,
          guestLastName: fields.guestLastName,
          guestCount: fields.guestCount,
          externalReservationCode: fields.reservationCode,
          reservationStatus: "needs_review",
          needsReviewReason: MODIFICATION_PROVISIONAL_REASON,
          dataCompletenessStatus: computeDataCompleteness({
            guestFirstName: fields.guestFirstName,
            guestLastName: fields.guestLastName,
            guestPhone: null,
            guestEmail: null,
            guestCount: fields.guestCount,
            hasReservationCode: !!fields.reservationCode,
          }),
          fieldProvenance: JSON.stringify({
            ...provenance,
            __airbnbEmail: { lastMessageDate: input.emailMessageDate.toISOString() },
          }),
          lastSyncedFromSourceAt: input.now,
        },
      };
    }

    // new_reservation | reminder: email is a trusted, authenticated confirmation of an
    // active reservation — create it confirmed (source "airbnb_email").
    const provenance: FieldProvenanceMap = {};
    const newRowFields: readonly [ProvenanceField, unknown][] = [
      ["guestFirstName", fields.guestFirstName],
      ["guestLastName", fields.guestLastName],
      ["guestCount", fields.guestCount],
    ];
    for (const [field, value] of newRowFields) {
      if (value !== null) provenance[field] = { source: "airbnb_email", verified: false };
    }
    if (fields.reservationCode) {
      provenance.externalReservationCode = { source: "airbnb_email", verified: false };
    }

    // Admin Reports — Payroll (DEC-050 follow-up): only a `new_reservation` confirmation
    // email counts as the real Airbnb "booked on" fact — a reminder creating this row (no
    // confirmation was ever seen) has nothing trustworthy to record here.
    const payrollMeta: PayrollProvenanceMeta = {};
    if (classification === "new_reservation") {
      payrollMeta.bookedOn = manilaTodayKey(input.emailMessageDate);
    }

    return {
      action: "create",
      payload: {
        sourceChannel: "airbnb",
        propertyId: input.propertyId,
        checkInDate: fields.checkInDate,
        checkOutDate: fields.checkOutDate,
        guestFirstName: fields.guestFirstName,
        guestLastName: fields.guestLastName,
        guestCount: fields.guestCount,
        externalReservationCode: fields.reservationCode,
        reservationStatus: "confirmed",
        needsReviewReason: null,
        dataCompletenessStatus: computeDataCompleteness({
          guestFirstName: fields.guestFirstName,
          guestLastName: fields.guestLastName,
          guestPhone: null,
          guestEmail: null,
          guestCount: fields.guestCount,
          hasReservationCode: !!fields.reservationCode,
        }),
        fieldProvenance: JSON.stringify({
          ...provenance,
          __airbnbEmail: { lastMessageDate: input.emailMessageDate.toISOString() },
          ...(Object.keys(payrollMeta).length > 0 ? { __payroll: payrollMeta } : {}),
        }),
        lastSyncedFromSourceAt: input.now,
      },
    };
  }

  // Exactly one matched existing row — enrich it (never a second write path for the same
  // stay; never creates a duplicate).
  const candidate = matched[0];
  // Malformed/non-JSON fieldProvenance must never crash a run — same contract as
  // parseFieldProvenance below (review fix: this used to be a bare JSON.parse).
  const rawProvenance = safeParseProvenanceRaw(candidate.fieldProvenance);
  const provenance = parseFieldProvenance(candidate.fieldProvenance);
  const meta = readAirbnbEmailMeta(rawProvenance);

  const isStale = meta.lastMessageDate !== undefined && input.emailMessageDate.getTime() < new Date(meta.lastMessageDate).getTime();
  if (isStale) return { action: "none", guestStayId: candidate.id };

  const isIcalLinked = candidate.externalCalendarEventId !== null;
  const statusLocked = isVerified(provenance, "reservationStatus");
  const isCancelled = candidate.reservationStatus === "cancelled";
  // §4 review fix: a conflicting automated value against a verified field is recorded for
  // review, UNLESS the stay's status is admin-locked or already cancelled — in either of
  // those cases the verified value is kept and nothing is flagged (there is nothing further
  // for an admin to resolve).
  const skipConflictFlagging = statusLocked || isCancelled;
  const conflictFields: string[] = [];

  let nextReservationStatus: string | undefined;
  let nextNeedsReviewReason: string | null | undefined;
  let applyDates = fields.checkInDate !== null && fields.checkOutDate !== null;
  let icalDateConflict = false;

  if (applyDates && isIcalLinked && candidate.checkInDate && candidate.checkOutDate) {
    const disagrees =
      toUtcMidnight(fields.checkInDate as Date).getTime() !== toUtcMidnight(candidate.checkInDate).getTime() ||
      toUtcMidnight(fields.checkOutDate as Date).getTime() !== toUtcMidnight(candidate.checkOutDate).getTime();
    if (disagrees) {
      applyDates = false;
      icalDateConflict = true;
      if (!statusLocked && candidate.reservationStatus !== "needs_review") {
        nextReservationStatus = "needs_review";
        nextNeedsReviewReason = ICAL_DATE_CONFLICT_REASON;
      }
    }
  }

  // A manually-verified date is never overwritten; if the email disagrees with it, that's a
  // verified-field conflict to flag (distinct from the iCal-ownership conflict above, which
  // already produced its own reason and is never re-flagged here).
  if (!icalDateConflict && applyDates) {
    const checkInVerified = isVerified(provenance, "checkInDate");
    const checkOutVerified = isVerified(provenance, "checkOutDate");
    if (checkInVerified || checkOutVerified) {
      applyDates = false;
      if (candidate.checkInDate && candidate.checkOutDate) {
        const emailInTime = toUtcMidnight(fields.checkInDate as Date).getTime();
        const emailOutTime = toUtcMidnight(fields.checkOutDate as Date).getTime();
        const curInTime = toUtcMidnight(candidate.checkInDate).getTime();
        const curOutTime = toUtcMidnight(candidate.checkOutDate).getTime();
        if ((checkInVerified && emailInTime !== curInTime) || (checkOutVerified && emailOutTime !== curOutTime)) {
          conflictFields.push("dates");
        }
      }
    }
  }

  const nextContact: Record<string, string | number | null> = {};
  let contactChanged = false;
  const contactFieldUpdates: readonly [ProvenanceField, string | number | null][] = [
    ["guestFirstName", fields.guestFirstName],
    ["guestLastName", fields.guestLastName],
    ["guestCount", fields.guestCount],
  ];
  for (const [field, value] of contactFieldUpdates) {
    if (value === null) continue; // never clear a field the email simply didn't mention
    const existingValue = field === "guestFirstName" ? candidate.guestFirstName : field === "guestLastName" ? candidate.guestLastName : candidate.guestCount;
    if (isVerified(provenance, field)) {
      // Never overwrite a manually-verified field — but a differing email value is a conflict
      // worth flagging for review (§4), not silently dropped.
      if (existingValue !== value) conflictFields.push(field);
      continue;
    }
    if (existingValue !== value) {
      nextContact[field] = value;
      contactChanged = true;
      provenance[field] = { source: "airbnb_email", verified: false };
    }
  }

  const codeVerified = isVerified(provenance, "externalReservationCode");
  let nextCode: string | undefined;
  if (fields.reservationCode && fields.reservationCode !== candidate.externalReservationCode) {
    if (codeVerified) {
      conflictFields.push("externalReservationCode");
    } else {
      nextCode = fields.reservationCode;
      provenance.externalReservationCode = { source: "airbnb_email", verified: false };
    }
  }

  if (conflictFields.length > 0 && !skipConflictFlagging) {
    nextReservationStatus = "needs_review";
    nextNeedsReviewReason = `${VERIFIED_FIELD_CONFLICT_REASON}: ${conflictFields.join(", ")}`;
  }

  // Admin Reports — Payroll (DEC-050 follow-up): a `new_reservation` confirmation email sets
  // the "booked on" fact the first time one is seen for this stay — never overwritten by a
  // later reminder/modification email, and never overwritten once set.
  const existingPayrollMeta = readPayrollProvenanceMeta(rawProvenance);
  const bookedOnChanged = classification === "new_reservation" && existingPayrollMeta.bookedOn === undefined;

  const nothingChanged =
    !contactChanged &&
    nextCode === undefined &&
    !applyDates &&
    nextReservationStatus === undefined &&
    nextNeedsReviewReason === undefined &&
    !bookedOnChanged;

  if (nothingChanged) return { action: "none", guestStayId: candidate.id };

  const mergedProvenance = {
    ...rawProvenance,
    ...provenance,
    __airbnbEmail: { lastMessageDate: input.emailMessageDate.toISOString() },
    ...(bookedOnChanged
      ? { __payroll: { ...existingPayrollMeta, bookedOn: manilaTodayKey(input.emailMessageDate) } }
      : {}),
  };

  const effectiveFirstName = (nextContact.guestFirstName as string | undefined) ?? candidate.guestFirstName;
  const effectiveLastName = (nextContact.guestLastName as string | undefined) ?? candidate.guestLastName;
  const effectiveGuestCount = (nextContact.guestCount as number | undefined) ?? candidate.guestCount;
  const effectiveCode = nextCode ?? candidate.externalReservationCode;

  const payload: GuestStayUpdateFromEmailPayload = {
    dataCompletenessStatus: computeDataCompleteness({
      guestFirstName: effectiveFirstName,
      guestLastName: effectiveLastName,
      // Review fix: these were hardcoded null, which could DOWNGRADE dataCompletenessStatus
      // on a row that already had a phone/email on file (e.g. a HIL-collected contact added
      // after the Airbnb stay was created). Phone/email are never read anywhere else in this
      // module — never written, never logged — only passed through unchanged here so
      // completeness reflects what's actually stored.
      guestPhone: candidate.guestPhone,
      guestEmail: candidate.guestEmail,
      guestCount: effectiveGuestCount,
      hasReservationCode: !!effectiveCode,
    }),
    fieldProvenance: serializeFieldProvenance(mergedProvenance as FieldProvenanceMap),
    lastSyncedFromSourceAt: input.now,
  };
  if (applyDates) {
    payload.checkInDate = toUtcMidnight(fields.checkInDate as Date);
    payload.checkOutDate = toUtcMidnight(fields.checkOutDate as Date);
  }
  if (contactChanged) {
    if ("guestFirstName" in nextContact) payload.guestFirstName = nextContact.guestFirstName as string | null;
    if ("guestLastName" in nextContact) payload.guestLastName = nextContact.guestLastName as string | null;
    if ("guestCount" in nextContact) payload.guestCount = nextContact.guestCount as number | null;
  }
  if (nextCode !== undefined) payload.externalReservationCode = nextCode;
  if (nextReservationStatus !== undefined) payload.reservationStatus = nextReservationStatus;
  if (nextNeedsReviewReason !== undefined) payload.needsReviewReason = nextNeedsReviewReason;

  return { action: "update", guestStayId: candidate.id, payload };
}
