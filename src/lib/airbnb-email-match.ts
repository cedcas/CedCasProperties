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

import { toUtcMidnight } from "@/lib/dates";
import {
  computeDataCompleteness,
  parseFieldProvenance,
  serializeFieldProvenance,
  type DataCompleteness,
  type FieldProvenanceMap,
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
  /** Unlinked, code-less `sourceChannel:"airbnb"` rows on `propertyId` overlapping the
   *  email's dates — the date-fallback strategy, only consulted when candidatesByCode is
   *  empty (spec: "Else match ... only when the stored code is null/blank"). */
  candidatesByPropertyAndDates: AirbnbEmailCandidateRow[];
  emailMessageDate: Date;
  now: Date;
}

const AMBIGUOUS_REASON = "Possible duplicate: more than one existing stay matches this email";
const MODIFICATION_PROVISIONAL_REASON =
  "Modification email received before a matching reservation was found on this listing";
const ICAL_DATE_CONFLICT_REASON = "Email-reported dates disagree with the linked calendar event's dates";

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
        }),
        lastSyncedFromSourceAt: input.now,
      },
    };
  }

  // Exactly one matched existing row — enrich it (never a second write path for the same
  // stay; never creates a duplicate).
  const candidate = matched[0];
  const rawProvenance: Record<string, unknown> = JSON.parse(candidate.fieldProvenance ?? "{}");
  const provenance = parseFieldProvenance(candidate.fieldProvenance);
  const meta = readAirbnbEmailMeta(rawProvenance);

  const isStale = meta.lastMessageDate !== undefined && input.emailMessageDate.getTime() < new Date(meta.lastMessageDate).getTime();
  if (isStale) return { action: "none", guestStayId: candidate.id };

  const isIcalLinked = candidate.externalCalendarEventId !== null;
  const statusLocked = isVerified(provenance, "reservationStatus");

  let nextReservationStatus: string | undefined;
  let nextNeedsReviewReason: string | null | undefined;
  let applyDates = fields.checkInDate !== null && fields.checkOutDate !== null;

  if (applyDates && isIcalLinked && candidate.checkInDate && candidate.checkOutDate) {
    const disagrees =
      toUtcMidnight(fields.checkInDate as Date).getTime() !== toUtcMidnight(candidate.checkInDate).getTime() ||
      toUtcMidnight(fields.checkOutDate as Date).getTime() !== toUtcMidnight(candidate.checkOutDate).getTime();
    if (disagrees) {
      applyDates = false;
      if (!statusLocked && candidate.reservationStatus !== "needs_review") {
        nextReservationStatus = "needs_review";
        nextNeedsReviewReason = ICAL_DATE_CONFLICT_REASON;
      }
    }
  }
  if (applyDates && isVerified(provenance, "checkInDate")) applyDates = false; // a manually-verified date is never overwritten
  if (applyDates && isVerified(provenance, "checkOutDate")) applyDates = false;

  const nextContact: Record<string, string | number | null> = {};
  let contactChanged = false;
  const contactFieldUpdates: readonly [ProvenanceField, string | number | null][] = [
    ["guestFirstName", fields.guestFirstName],
    ["guestLastName", fields.guestLastName],
    ["guestCount", fields.guestCount],
  ];
  for (const [field, value] of contactFieldUpdates) {
    if (value === null) continue; // never clear a field the email simply didn't mention
    if (isVerified(provenance, field)) continue; // never overwrite a manually-verified field
    const existingValue = field === "guestFirstName" ? candidate.guestFirstName : field === "guestLastName" ? candidate.guestLastName : candidate.guestCount;
    if (existingValue !== value) {
      nextContact[field] = value;
      contactChanged = true;
      provenance[field] = { source: "airbnb_email", verified: false };
    }
  }

  const codeVerified = isVerified(provenance, "externalReservationCode");
  let nextCode: string | undefined;
  if (!codeVerified && fields.reservationCode && fields.reservationCode !== candidate.externalReservationCode) {
    nextCode = fields.reservationCode;
    provenance.externalReservationCode = { source: "airbnb_email", verified: false };
  }

  const nothingChanged =
    !contactChanged &&
    nextCode === undefined &&
    !applyDates &&
    nextReservationStatus === undefined &&
    nextNeedsReviewReason === undefined;

  if (nothingChanged) return { action: "none", guestStayId: candidate.id };

  const mergedProvenance = {
    ...rawProvenance,
    ...provenance,
    __airbnbEmail: { lastMessageDate: input.emailMessageDate.toISOString() },
  };

  const effectiveFirstName = (nextContact.guestFirstName as string | undefined) ?? candidate.guestFirstName;
  const effectiveLastName = (nextContact.guestLastName as string | undefined) ?? candidate.guestLastName;
  const effectiveGuestCount = (nextContact.guestCount as number | undefined) ?? candidate.guestCount;
  const effectiveCode = nextCode ?? candidate.externalReservationCode;

  const payload: GuestStayUpdateFromEmailPayload = {
    dataCompletenessStatus: computeDataCompleteness({
      guestFirstName: effectiveFirstName,
      guestLastName: effectiveLastName,
      guestPhone: null,
      guestEmail: null,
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
