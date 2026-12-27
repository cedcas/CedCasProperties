/**
 * Unified Guest Stay Registry (UGSR) — Phase 5 (P06) DB-backed email orchestration.
 *
 * `processAirbnbSyncMessage` is the single entry point: dedupe, authenticity, classify,
 * extract, match, write. Called once per fetched email by the cron route
 * (src/app/api/cron/sync-airbnb-emails/route.ts), oldest message first.
 *
 * ONE-WAY INVARIANT (DEC-049): reads/writes only `GuestStay` and `ProcessedAirbnbEmail`,
 * plus a read-only `Property.slug` lookup — never `Booking`, `AvailabilityBlock`, or
 * `ExternalCalendarEvent`. Must never be imported by availability.ts,
 * booking-amendment.ts's eligibility logic, or external-calendar-sync.ts — see
 * src/lib/__tests__/guest-stay-one-way-invariant.test.ts.
 */

import "server-only";
import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { toUtcMidnight } from "@/lib/dates";
import { logAction } from "@/lib/log";
import { isAmbiguityNeedsReviewReason, parseFieldProvenance } from "@/lib/guest-stay";
import { classifyAirbnbEmail, extractAirbnbEmailFields, type AirbnbEmailClassification } from "@/lib/airbnb-email";
import {
  evaluateAirbnbEmailAuthenticity,
  type AirbnbEmailAuthInput,
  type AirbnbSyncMode,
} from "@/lib/airbnb-email-auth";
import {
  planAirbnbEmailGuestStayAction,
  type AirbnbEmailCandidateRow,
  type AirbnbEmailPlan,
} from "@/lib/airbnb-email-match";

type Db = Prisma.TransactionClient | typeof prisma;

export interface AirbnbSyncConfig {
  mode: AirbnbSyncMode;
  allowedForwarders: string[]; // lowercased, trimmed
}

export interface AirbnbSyncMessageInput {
  messageId: string | null;
  emailDate: Date;
  subject: string;
  bodyText: string;
  fromAddress: string | null;
  returnPath: string | null;
  authenticationResults: string[];
  receivedSpf: string[];
  dkimSignatureDomains: string[];
  originalFromAddress?: string | null;
}

export interface AirbnbSyncMessageOutcome {
  outcome: string; // mirrors ProcessedAirbnbEmail.outcome
  classification: string; // mirrors ProcessedAirbnbEmail.classification
  skippedAlreadyProcessed: boolean;
  needsReview: boolean;
}

const CANDIDATE_SELECT = {
  id: true,
  propertyId: true,
  sourceChannel: true,
  externalCalendarEventId: true,
  mergedIntoStayId: true,
  reservationStatus: true,
  needsReviewReason: true,
  checkInDate: true,
  checkOutDate: true,
  externalReservationCode: true,
  guestFirstName: true,
  guestLastName: true,
  guestPhone: true,
  guestEmail: true,
  guestCount: true,
  fieldProvenance: true,
} satisfies Prisma.GuestStaySelect;

/** Never stores the raw body, phone numbers, PINs, or email addresses — see schema comment. */
function buildRawExtract(params: {
  classification: string;
  outcome: string;
  authTrusted: boolean;
  propertySlug: string | null;
  reservationCode: string | null;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestCount: number | null;
  checkInDate: Date | null;
  checkOutDate: Date | null;
}): string {
  return JSON.stringify({
    classification: params.classification,
    outcome: params.outcome,
    auth: params.authTrusted ? "trusted" : "untrusted",
    propertySlug: params.propertySlug,
    reservationCode: params.reservationCode,
    guestFirstName: params.guestFirstName,
    guestLastName: params.guestLastName,
    guestCount: params.guestCount,
    checkInDate: params.checkInDate ? params.checkInDate.toISOString().slice(0, 10) : null,
    checkOutDate: params.checkOutDate ? params.checkOutDate.toISOString().slice(0, 10) : null,
  });
}

/** Message-ID, sans angle brackets, or a sha256-derived synthetic id (never from the body). */
export function resolveDedupeKey(message: Pick<AirbnbSyncMessageInput, "messageId" | "subject" | "emailDate" | "fromAddress">): string {
  if (message.messageId) return message.messageId;
  const hash = crypto
    .createHash("sha256")
    .update(`${message.subject}|${message.emailDate.toISOString()}|${message.fromAddress ?? ""}`)
    .digest("hex");
  return `synthetic:${hash}`;
}

function outcomeForAction(action: AirbnbEmailPlan["action"]): string {
  switch (action) {
    case "ignore":
      return "ignored";
    case "unknown_listing":
      return "unknown_listing";
    case "no_match":
      return "no_match";
    case "ambiguous":
    case "code_conflict":
      return "ambiguous";
    case "status_locked":
      return "status_locked";
    case "none":
      return "recorded";
    case "create":
      return "created";
    case "update":
      return "enriched";
    case "cancel":
      return "cancelled";
  }
}

function needsReviewForAction(plan: AirbnbEmailPlan): boolean {
  if (plan.action === "ambiguous" || plan.action === "code_conflict") return true;
  if (plan.action === "create") return plan.payload.reservationStatus === "needs_review";
  if (plan.action === "update") return plan.payload.reservationStatus === "needs_review";
  return false;
}

/**
 * Flags every ambiguous candidate needs_review. Never touches:
 *  - a merged-away row (mergedIntoStayId set);
 *  - a `cancelled` row — a cancellation is a terminal state, not something to re-review;
 *  - an admin-locked row (`fieldProvenance.reservationStatus.verified === true`) — the
 *    Owner's explicit resolve/merge decision is never silently overridden by an automated
 *    ambiguity flag;
 *  - a row already carrying a DIFFERENT ambiguity reason that Phase 2 treats as a one-way
 *    door (`isAmbiguityNeedsReviewReason`) — that reason is never replaced, only ever cleared
 *    by an admin action.
 * A row already flagged with this exact reason is left alone too (no-op, avoids churning
 * `lastSyncedFromSourceAt` on every re-run).
 */
async function flagAmbiguousCandidates(db: Db, candidateIds: number[], reason: string, now: Date): Promise<void> {
  const rows = await db.guestStay.findMany({
    where: { id: { in: candidateIds } },
    select: { id: true, reservationStatus: true, needsReviewReason: true, mergedIntoStayId: true, fieldProvenance: true },
  });
  for (const row of rows) {
    if (row.mergedIntoStayId !== null) continue;
    if (row.reservationStatus === "cancelled") continue;
    const provenance = parseFieldProvenance(row.fieldProvenance);
    if (provenance.reservationStatus?.verified === true) continue;
    if (row.reservationStatus === "needs_review" && row.needsReviewReason === reason) continue;
    if (isAmbiguityNeedsReviewReason(row.needsReviewReason) && row.needsReviewReason !== reason) continue;
    await db.guestStay.update({
      where: { id: row.id },
      data: { reservationStatus: "needs_review", needsReviewReason: reason, lastSyncedFromSourceAt: now },
    });
  }
}

/**
 * Processes one already-parsed Airbnb reservation email end to end: dedupe → authenticity →
 * classify → extract → match → write. Idempotent by construction (ProcessedAirbnbEmail's
 * unique messageId index) — never produces a second write for the same Message-ID.
 */
export async function processAirbnbSyncMessage(
  db: Db,
  config: AirbnbSyncConfig,
  message: AirbnbSyncMessageInput,
  now: Date = new Date()
): Promise<AirbnbSyncMessageOutcome> {
  const dedupeKey = resolveDedupeKey(message);

  const already = await db.processedAirbnbEmail.findUnique({ where: { messageId: dedupeKey } });
  if (already) {
    return {
      outcome: already.outcome,
      classification: already.classification,
      skippedAlreadyProcessed: true,
      needsReview: already.outcome === "needs_review" || already.outcome === "ambiguous",
    };
  }

  const authInput: AirbnbEmailAuthInput = {
    mode: config.mode,
    fromAddress: message.fromAddress,
    returnPath: message.returnPath,
    authenticationResults: message.authenticationResults,
    receivedSpf: message.receivedSpf,
    dkimSignatureDomains: message.dkimSignatureDomains,
    originalFromAddress: message.originalFromAddress,
    allowedForwarders: config.allowedForwarders,
  };
  const verdict = evaluateAirbnbEmailAuthenticity(authInput);

  if (!verdict.trusted) {
    await db.processedAirbnbEmail.create({
      data: {
        messageId: dedupeKey,
        classification: "untrusted_source",
        outcome: "untrusted",
        rawExtract: buildRawExtract({
          classification: "untrusted_source",
          outcome: "untrusted",
          authTrusted: false,
          propertySlug: null,
          reservationCode: null,
          guestFirstName: null,
          guestLastName: null,
          guestCount: null,
          checkInDate: null,
          checkOutDate: null,
        }),
      },
    });
    return { outcome: "untrusted", classification: "untrusted_source", skippedAlreadyProcessed: false, needsReview: false };
  }

  const classification: AirbnbEmailClassification = classifyAirbnbEmail(message.subject, message.bodyText);
  const fields = extractAirbnbEmailFields(classification, message.subject, message.bodyText, message.emailDate);

  let propertyId: number | null = null;
  if (fields.propertySlug) {
    const property = await db.property.findUnique({ where: { slug: fields.propertySlug }, select: { id: true } });
    propertyId = property?.id ?? null;
  }

  const code = fields.reservationCode?.trim() || null;
  const candidatesByCode: AirbnbEmailCandidateRow[] = code
    ? await db.guestStay.findMany({
        where: { externalReservationCode: code, mergedIntoStayId: null },
        select: CANDIDATE_SELECT,
      })
    : [];

  // Date-fallback matching (only consulted when no code match exists, spec §5.3-style rule):
  // EXACT dates only (checkInDate AND checkOutDate equal the email's, at UTC midnight) —
  // never an overlap. Considers every non-merged, non-cancelled `sourceChannel:"airbnb"` row
  // on the property, whether unlinked OR already iCal-linked (`externalCalendarEventId` set;
  // never changed here — covers an iCal-before-email row whose iCal DESCRIPTION carried no
  // code, so it still gets enriched by its email). Filtered down to codeless rows for
  // matching; a same-dates row that already stores a DIFFERENT non-empty code is deliberately
  // excluded from `candidatesByPropertyAndDates` (see `conflictingCodeCandidateId` below) —
  // creating a new row against it would duplicate that stay under a second code.
  let candidatesByPropertyAndDates: AirbnbEmailCandidateRow[] = [];
  let conflictingCodeCandidateId: number | null = null;
  if (candidatesByCode.length === 0 && propertyId !== null && fields.checkInDate && fields.checkOutDate) {
    const emailCheckIn = toUtcMidnight(fields.checkInDate).getTime();
    const emailCheckOut = toUtcMidnight(fields.checkOutDate).getTime();
    const sameDatesAirbnbRows = (
      await db.guestStay.findMany({
        where: {
          propertyId,
          sourceChannel: "airbnb",
          mergedIntoStayId: null,
          reservationStatus: { not: "cancelled" },
        },
        select: CANDIDATE_SELECT,
      })
    ).filter(
      (c) =>
        c.checkInDate &&
        c.checkOutDate &&
        toUtcMidnight(c.checkInDate).getTime() === emailCheckIn &&
        toUtcMidnight(c.checkOutDate).getTime() === emailCheckOut
    );

    candidatesByPropertyAndDates = sameDatesAirbnbRows.filter(
      (c) => !c.externalReservationCode || c.externalReservationCode.trim() === ""
    );

    if (code && candidatesByPropertyAndDates.length === 0 && sameDatesAirbnbRows.length === 1) {
      const only = sameDatesAirbnbRows[0];
      if (only.externalReservationCode && only.externalReservationCode.trim() !== "" && only.externalReservationCode !== code) {
        conflictingCodeCandidateId = only.id;
      }
    }
  }

  const plan = planAirbnbEmailGuestStayAction({
    classification,
    fields,
    propertyId,
    candidatesByCode,
    candidatesByPropertyAndDates,
    conflictingCodeCandidateId,
    emailMessageDate: message.emailDate,
    now,
  });

  let matchedGuestStayId: number | null = null;

  switch (plan.action) {
    case "create": {
      const created = await db.guestStay.create({ data: plan.payload });
      matchedGuestStayId = created.id;
      await logAction({
        actor: "system",
        actorRole: "system",
        action:
          classification === "modification"
            ? "Created provisional Airbnb stay from a modification email"
            : "Created Airbnb stay from email",
        module: "guestStays",
        target: String(created.id),
        metadata: { source: "airbnb_email", classification },
      });
      break;
    }
    case "update": {
      await db.guestStay.update({ where: { id: plan.guestStayId }, data: plan.payload });
      matchedGuestStayId = plan.guestStayId;
      await logAction({
        actor: "system",
        actorRole: "system",
        action: "Enriched Airbnb stay from email",
        module: "guestStays",
        target: String(plan.guestStayId),
        metadata: { source: "airbnb_email", classification },
      });
      break;
    }
    case "cancel": {
      await db.guestStay.update({ where: { id: plan.guestStayId }, data: plan.payload });
      matchedGuestStayId = plan.guestStayId;
      await logAction({
        actor: "system",
        actorRole: "system",
        action: "Cancelled Airbnb stay from email",
        module: "guestStays",
        target: String(plan.guestStayId),
        metadata: { source: "airbnb_email", classification },
      });
      break;
    }
    case "ambiguous": {
      await flagAmbiguousCandidates(db, plan.candidateIds, plan.reason, now);
      await logAction({
        actor: "system",
        actorRole: "system",
        action: "Flagged possible duplicate Airbnb stays from email",
        module: "guestStays",
        target: plan.candidateIds.join(","),
        metadata: { source: "airbnb_email", classification },
      });
      break;
    }
    case "code_conflict": {
      await flagAmbiguousCandidates(db, [plan.candidateId], plan.reason, now);
      await logAction({
        actor: "system",
        actorRole: "system",
        action: "Flagged possible duplicate Airbnb stay (conflicting reservation code) from email",
        module: "guestStays",
        target: String(plan.candidateId),
        metadata: { source: "airbnb_email", classification },
      });
      break;
    }
    case "status_locked":
    case "none":
      matchedGuestStayId = plan.guestStayId;
      break;
    default:
      break;
  }

  const outcome = outcomeForAction(plan.action);
  await db.processedAirbnbEmail.create({
    data: {
      messageId: dedupeKey,
      classification,
      outcome,
      matchedGuestStayId,
      rawExtract: buildRawExtract({
        classification,
        outcome,
        authTrusted: true,
        propertySlug: fields.propertySlug,
        reservationCode: fields.reservationCode,
        guestFirstName: fields.guestFirstName,
        guestLastName: fields.guestLastName,
        guestCount: fields.guestCount,
        checkInDate: fields.checkInDate,
        checkOutDate: fields.checkOutDate,
      }),
    },
  });

  return { outcome, classification, skippedAlreadyProcessed: false, needsReview: needsReviewForAction(plan) };
}
