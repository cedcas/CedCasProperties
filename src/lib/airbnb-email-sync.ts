/**
 * Unified Guest Stay Registry (UGSR) — Phase 5 (P06) DB-backed email orchestration.
 *
 * `processAirbnbSyncMessage` is the single entry point: dedupe, authenticity, classify,
 * extract, match, write. Called once per fetched email by the cron route
 * (src/app/api/cron/sync-airbnb-emails/route.ts), oldest message first.
 *
 * `runAirbnbNameBackfillPass` (DEC-053) is a SECOND, independent entry point the same cron
 * calls afterward: fills a blank guest name/guest count on an EXISTING name-less Airbnb
 * `GuestStay` row from an older reservation email the regular poll above will never revisit
 * (it's `since`-bounded; this isn't). See its own doc comment and src/lib/airbnb-name-backfill.ts.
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
import { toUtcMidnight, todayInManila } from "@/lib/dates";
import { logAction } from "@/lib/log";
import { computeDataCompleteness, isAmbiguityNeedsReviewReason, parseFieldProvenance, serializeFieldProvenance } from "@/lib/guest-stay";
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
import {
  emailMatchesCandidateCode,
  planNameBackfillFill,
  selectNameBackfillCandidates,
  type NameBackfillCandidateRow,
} from "@/lib/airbnb-name-backfill";
import type { AirbnbSyncRawMessage } from "@/lib/airbnb-email-imap";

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
  /** `config.mode === "webhook_dkim"` only — see `src/lib/airbnb-email-auth.ts`. */
  dkimVerified?: boolean;
  dkimAlignedDomain?: string | null;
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
    dkimVerified: message.dkimVerified,
    dkimAlignedDomain: message.dkimAlignedDomain,
  };
  const verdict = evaluateAirbnbEmailAuthenticity(authInput);

  if (!verdict.trusted) {
    // DEC-055 review fix: an untrusted WEBHOOK delivery must never be persisted under the
    // real Message-ID. Unlike `direct`/`forwarded` (IMAP-only, where a failed authenticity
    // check means THIS exact email failed it and re-fetching the same message would fail
    // identically), `webhook_dkim` messages arrive over HTTP from a source that hasn't been
    // chosen yet — an untrusted delivery today says nothing about whether the genuine Airbnb
    // email with this SAME Message-ID will later arrive via the daily IMAP cron (DEC-054) or
    // a later, properly-signed webhook redelivery. Persisting "untrusted" here would make
    // `ProcessedAirbnbEmail.messageId`'s unique index permanently skip that genuine email.
    // So: record nothing, and let the real message be processed for real when it arrives.
    if (config.mode === "webhook_dkim") {
      return { outcome: "untrusted", classification: "untrusted_source", skippedAlreadyProcessed: false, needsReview: false };
    }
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

// ── Automatic guest-name backfill (DEC-053) ─────────────────────────────────────────────────
//
// A second, independent entry point called by the same cron right after the regular poll
// above. Fills ONLY a blank guestFirstName+guestLastName pair (and, incidentally, a blank
// guestCount from the same matched email) on an EXISTING non-cancelled Airbnb GuestStay row
// that already carries a reservation code — never creates/cancels a stay, never touches dates
// or reservationStatus. See src/lib/airbnb-name-backfill.ts for the pure selection/matching
// rules this drives.

const NAME_BACKFILL_CANDIDATE_SELECT = {
  id: true,
  propertyId: true,
  externalReservationCode: true,
  checkInDate: true,
  checkOutDate: true,
  guestFirstName: true,
  guestLastName: true,
  guestPhone: true,
  guestEmail: true,
  guestCount: true,
  reservationStatus: true,
  sourceChannel: true,
  mergedIntoStayId: true,
  fieldProvenance: true,
} satisfies Prisma.GuestStaySelect;

type NameBackfillCandidateDbRow = NameBackfillCandidateRow & {
  guestPhone: string | null;
  guestEmail: string | null;
  fieldProvenance: string | null;
};

interface StoredAirbnbEmailExtract {
  auth?: string;
  reservationCode?: string | null;
  guestFirstName?: string | null;
  guestLastName?: string | null;
  guestCount?: number | null;
}

/** Same defensive contract as `parseFieldProvenance`/`safeParseProvenanceRaw` elsewhere in
 *  this module family — malformed/missing JSON is never a crash, just "nothing usable here." */
function parseStoredRawExtract(raw: string | null): StoredAirbnbEmailExtract | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as StoredAirbnbEmailExtract) : null;
  } catch {
    return null;
  }
}

/** Writes the fill (if any) and logs a count-only AdminLog entry. Returns whether it actually
 *  wrote anything — a candidate whose matched email carried no fillable field (e.g. a
 *  cancellation with no name line at all) is not a "fill." */
async function applyNameBackfillFill(
  db: Db,
  candidate: NameBackfillCandidateDbRow,
  fields: { guestFirstName: string | null; guestLastName: string | null; guestCount: number | null },
  now: Date
): Promise<boolean> {
  const fillPlan = planNameBackfillFill(candidate, {
    reservationCode: candidate.externalReservationCode,
    guestFirstName: fields.guestFirstName,
    guestLastName: fields.guestLastName,
    guestCount: fields.guestCount,
  });
  if (!fillPlan) return false;

  const provenance = parseFieldProvenance(candidate.fieldProvenance);
  const verifiedEntry = { source: "airbnb_email" as const, verified: false };
  if (fillPlan.guestFirstName !== undefined) provenance.guestFirstName = verifiedEntry;
  if (fillPlan.guestLastName !== undefined) provenance.guestLastName = verifiedEntry;
  if (fillPlan.guestCount !== undefined) provenance.guestCount = verifiedEntry;

  const effectiveFirst = fillPlan.guestFirstName !== undefined ? fillPlan.guestFirstName : candidate.guestFirstName;
  const effectiveLast = fillPlan.guestLastName !== undefined ? fillPlan.guestLastName : candidate.guestLastName;
  const effectiveCount = fillPlan.guestCount !== undefined ? fillPlan.guestCount : candidate.guestCount;

  await db.guestStay.update({
    where: { id: candidate.id },
    data: {
      ...fillPlan,
      dataCompletenessStatus: computeDataCompleteness({
        guestFirstName: effectiveFirst,
        guestLastName: effectiveLast,
        guestPhone: candidate.guestPhone,
        guestEmail: candidate.guestEmail,
        guestCount: effectiveCount,
        hasReservationCode: !!candidate.externalReservationCode,
      }),
      fieldProvenance: serializeFieldProvenance(provenance),
      lastSyncedFromSourceAt: now,
    },
  });

  await logAction({
    actor: "system",
    actorRole: "system",
    action: "Filled guest name/guest count on an existing Airbnb stay from a reservation email (name backfill)",
    module: "guestStays",
    target: String(candidate.id),
    metadata: { source: "airbnb_email_name_backfill" },
  });

  return true;
}

export interface AirbnbNameBackfillOutcome {
  candidatesConsidered: number;
  filledFromStoredExtract: number;
  filledFromEmailSearch: number;
  noMatch: number;
}

/**
 * Runs the full name-backfill pass: selects candidates, tries the cheap DB-only
 * `ProcessedAirbnbEmail.rawExtract` shortcut first, then falls back to a targeted IMAP search
 * (`searchByCodes`, injected so this stays testable with a fake) for whatever's still blank.
 * Never throws on a single candidate's bad data — a malformed stored extract or an
 * unauthenticated/unmatched email is just "no fill for this one," not a reason to stop.
 */
export async function runAirbnbNameBackfillPass(
  db: Db,
  config: AirbnbSyncConfig,
  searchByCodes: (codes: string[], deadlineMs: number) => Promise<Map<string, AirbnbSyncRawMessage[]>>,
  now: Date,
  deadlineMs: number
): Promise<AirbnbNameBackfillOutcome> {
  const outcome: AirbnbNameBackfillOutcome = {
    candidatesConsidered: 0,
    filledFromStoredExtract: 0,
    filledFromEmailSearch: 0,
    noMatch: 0,
  };

  const rows = (await db.guestStay.findMany({
    where: { sourceChannel: "airbnb", mergedIntoStayId: null, reservationStatus: { not: "cancelled" } },
    select: NAME_BACKFILL_CANDIDATE_SELECT,
  })) as NameBackfillCandidateDbRow[];

  const candidates = selectNameBackfillCandidates(rows, todayInManila(now));
  outcome.candidatesConsidered = candidates.length;
  if (candidates.length === 0) return outcome;

  // Phase A — cheap, IMAP-free: a trusted email for this exact code may already be recorded
  // (e.g. it was within the lookback window at some point but never carried a match at the
  // time). `rawExtract` is freeform text, not JSON-queryable — `contains` is a LIKE scan, fine
  // at this table's real-world size.
  const codes = candidates.map((c) => c.externalReservationCode!.trim());
  const remembered = await db.processedAirbnbEmail.findMany({
    where: { OR: codes.map((code) => ({ rawExtract: { contains: code } })) },
    select: { rawExtract: true },
  });
  const extractByCode = new Map<string, StoredAirbnbEmailExtract>();
  for (const row of remembered) {
    const extract = parseStoredRawExtract(row.rawExtract);
    if (!extract || extract.auth !== "trusted" || !extract.reservationCode) continue;
    if (!extract.guestFirstName && !extract.guestLastName) continue;
    const key = extract.reservationCode.trim().toLowerCase();
    if (!extractByCode.has(key)) extractByCode.set(key, extract);
  }

  const stillNeeded: NameBackfillCandidateDbRow[] = [];
  for (const candidate of candidates) {
    const key = candidate.externalReservationCode!.trim().toLowerCase();
    const extract = extractByCode.get(key);
    const didFill =
      extract &&
      (await applyNameBackfillFill(
        db,
        candidate,
        { guestFirstName: extract.guestFirstName ?? null, guestLastName: extract.guestLastName ?? null, guestCount: extract.guestCount ?? null },
        now
      ));
    if (didFill) {
      outcome.filledFromStoredExtract++;
    } else {
      stillNeeded.push(candidate);
    }
  }
  if (stillNeeded.length === 0) return outcome;

  // Phase B — targeted IMAP search, no lookback limit, no ProcessedAirbnbEmail dedupe
  // consultation (see airbnb-email-imap.ts's searchAirbnbReservationEmailsByCodes comment).
  const searchCodes = stillNeeded.map((c) => c.externalReservationCode!.trim());
  const messagesByCode = await searchByCodes(searchCodes, deadlineMs);

  for (const candidate of stillNeeded) {
    const code = candidate.externalReservationCode!.trim();
    const messages = messagesByCode.get(code) ?? [];
    let filled = false;

    for (const message of messages) {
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
      if (!evaluateAirbnbEmailAuthenticity(authInput).trusted) continue;

      const classification = classifyAirbnbEmail(message.subject, message.bodyText);
      if (classification === "unknown") continue;
      const fields = extractAirbnbEmailFields(classification, message.subject, message.bodyText, message.emailDate);
      if (
        !emailMatchesCandidateCode(
          { reservationCode: fields.reservationCode, guestFirstName: fields.guestFirstName, guestLastName: fields.guestLastName, guestCount: fields.guestCount },
          code
        )
      ) {
        continue;
      }

      if (await applyNameBackfillFill(db, candidate, fields, now)) {
        filled = true;
        break;
      }
    }

    if (filled) outcome.filledFromEmailSearch++;
    else outcome.noMatch++;
  }

  return outcome;
}
