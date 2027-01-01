import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  isAirbnbSyncConfigured,
  loadAirbnbSyncEnvConfig,
  fetchAirbnbSyncMessages,
  searchAirbnbReservationEmailsByCodes,
} from "@/lib/airbnb-email-imap";
import { processAirbnbSyncMessage, runAirbnbNameBackfillPass } from "@/lib/airbnb-email-sync";

/**
 * Unified Guest Stay Registry (UGSR) — Phase 5 (P06) Airbnb email enrichment cron.
 *
 * Polls a read-only IMAP mailbox (Cedric's Titan `INBOX/Airbnb/Reservation` folder today;
 * env-configurable switch to a dedicated forwarding mailbox later — see
 * src/lib/airbnb-email-imap.ts) for Airbnb reservation-notification emails, classifies and
 * extracts them, and enriches the Unified Guest Stay Registry — never Booking,
 * AvailabilityBlock, or ExternalCalendarEvent (DEC-049).
 *
 * AUTH IS FAIL-CLOSED, unlike every other cron route in this repo: this endpoint reads a
 * real mailbox, so a missing `CRON_SECRET` must never be treated as "no check needed" the
 * way sync-external-calendars/poll-email-replies do — it must always be 401 instead.
 *
 * Read-only, always: see src/lib/airbnb-email-imap.ts's header comment. Seen/unseen flags
 * are never altered; nothing is moved, deleted, or sent.
 *
 * Scheduled by Vercel Cron once daily at 6:00 AM Philippines time (22:00 UTC) via
 * `vercel.json`'s `crons` block (Owner decision, 2027-01-01, DEC-054; previously every 15
 * minutes, the same cadence as sync-external-calendars/poll-email-replies, since 2026-12-26).
 * Vercel Cron runs on the production deployment only and sends
 * `Authorization: Bearer $CRON_SECRET` itself.
 *
 * After the regular poll, this route also runs `runAirbnbNameBackfillPass` (DEC-053): fills a
 * blank guest name/guest count on an existing name-less Airbnb `GuestStay` row from an OLDER
 * reservation email the regular `since`-bounded poll will never revisit. It is isolated in
 * its own try/catch with its own IMAP connection — a failure there never turns a successful
 * regular sync into a 500, and a regular-sync failure never prevents this pass from still
 * being attempted (it runs on the next scheduled invocation regardless either way).
 */
export const maxDuration = 60;

// Leaves headroom under `maxDuration` for IMAP connect/search/fetch overhead and a clean
// logout — processing stops picking up new messages once this elapses, never mid-write.
const TIME_BUDGET_MS = 45_000;

// Hard ceiling (from request start) for the name-backfill pass — leaves 5s headroom under
// `maxDuration` for its own connect/search/fetch/logout after whatever the regular poll
// above already spent. If there's no budget left when the regular poll finishes, the pass is
// skipped entirely for this run (it'll get another chance on tomorrow's scheduled run) rather
// than risk a timeout mid-write.
const NAME_BACKFILL_DEADLINE_MS = 55_000;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;
  // Fail-closed: an unset CRON_SECRET is Unauthorized, not "skip the check" — this route
  // reads a real mailbox, unlike the existing crons' admin-session fallback.
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!isAirbnbSyncConfigured()) {
    return NextResponse.json({ skipped: true, reason: "not_configured" });
  }

  const config = loadAirbnbSyncEnvConfig();
  if (!config) {
    return NextResponse.json({ skipped: true, reason: "not_configured" });
  }

  const requestStart = Date.now();
  const counts = {
    fetched: 0,
    processed: 0,
    created: 0,
    enriched: 0,
    cancelled: 0,
    needsReview: 0,
    untrusted: 0,
    skippedAlreadyProcessed: 0,
    ignored: 0,
  };

  /** Never log/return `err.message`: for an IMAP or DB connection failure it can carry
   *  host/user/credential details. Only the error name and (string) code, if any. */
  function safeErrInfo(err: unknown): { name: string; code?: string } {
    const name = err instanceof Error ? err.name : "UnknownError";
    const code = typeof (err as { code?: unknown })?.code === "string" ? (err as { code: string }).code : undefined;
    return code ? { name, code } : { name };
  }

  let mainSyncFailed = false;
  try {
    const messages = await fetchAirbnbSyncMessages(config, async (messageIds) => {
      const rows = await prisma.processedAirbnbEmail.findMany({
        where: { messageId: { in: messageIds } },
        select: { messageId: true },
      });
      return new Set(rows.map((r) => r.messageId));
    });
    counts.fetched = messages.length;

    const deadline = Date.now() + TIME_BUDGET_MS;
    for (const message of messages) {
      if (Date.now() > deadline) break;

      const result = await processAirbnbSyncMessage(prisma, { mode: config.mode, allowedForwarders: config.allowedForwarders }, {
        messageId: message.messageId,
        emailDate: message.emailDate,
        subject: message.subject,
        bodyText: message.bodyText,
        fromAddress: message.fromAddress,
        returnPath: message.returnPath,
        authenticationResults: message.authenticationResults,
        receivedSpf: message.receivedSpf,
        dkimSignatureDomains: message.dkimSignatureDomains,
        originalFromAddress: message.originalFromAddress,
      });

      if (result.skippedAlreadyProcessed) {
        counts.skippedAlreadyProcessed++;
        continue;
      }
      counts.processed++;
      if (result.needsReview) counts.needsReview++;
      switch (result.outcome) {
        case "created":
          counts.created++;
          break;
        case "enriched":
          counts.enriched++;
          break;
        case "cancelled":
          counts.cancelled++;
          break;
        case "untrusted":
          counts.untrusted++;
          break;
        case "ignored":
          counts.ignored++;
          break;
        default:
          break;
      }
    }
  } catch (err) {
    mainSyncFailed = true;
    console.error("[cron] sync-airbnb-emails failed:", safeErrInfo(err));
  }

  // DEC-053: the name/guest-count backfill pass — isolated from the regular poll above. Its
  // own failure never turns a successful regular sync into a 500 (caught here, reported as
  // `nameBackfill.error`), and a regular-sync failure above never prevents this from still
  // being attempted — the two read/write entirely disjoint data (this pass never re-reads or
  // re-writes anything the loop above touched) so there's no ordering dependency between them.
  let nameBackfill: Record<string, unknown>;
  const remainingBudgetMs = requestStart + NAME_BACKFILL_DEADLINE_MS - Date.now();
  if (remainingBudgetMs <= 0) {
    nameBackfill = { skipped: true, reason: "time_budget" };
  } else {
    try {
      const outcome = await runAirbnbNameBackfillPass(
        prisma,
        { mode: config.mode, allowedForwarders: config.allowedForwarders },
        (codes, deadlineMs) => searchAirbnbReservationEmailsByCodes(config, codes, deadlineMs),
        new Date(),
        Date.now() + remainingBudgetMs
      );
      nameBackfill = { ...outcome };
    } catch (err) {
      console.error("[cron] sync-airbnb-emails name-backfill pass failed:", safeErrInfo(err));
      nameBackfill = { error: true };
    }
  }

  console.log("[cron] sync-airbnb-emails:", counts, "nameBackfill:", nameBackfill);

  if (mainSyncFailed) {
    return NextResponse.json({ error: "sync_failed", nameBackfill }, { status: 500 });
  }
  return NextResponse.json({ ...counts, nameBackfill });
}

export async function POST(req: NextRequest) {
  return GET(req);
}
