import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isAirbnbSyncConfigured, loadAirbnbSyncEnvConfig, fetchAirbnbSyncMessages } from "@/lib/airbnb-email-imap";
import { processAirbnbSyncMessage } from "@/lib/airbnb-email-sync";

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
 * NOT wired into vercel.json's `crons` or a GitHub Actions workflow by this PR — scheduling
 * is enabled later by the Owner. Recommended schedule once enabled: every 15 minutes
 * (the same cadence as sync-external-calendars/poll-email-replies), triggered the same way
 * (cron-job.org primary, optionally a GitHub Actions backstop calling this URL with an
 * `Authorization: Bearer` header carrying CRON_SECRET).
 */
export const maxDuration = 60;

// Leaves headroom under `maxDuration` for IMAP connect/search/fetch overhead and a clean
// logout — processing stops picking up new messages once this elapses, never mid-write.
const TIME_BUDGET_MS = 45_000;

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

    console.log("[cron] sync-airbnb-emails:", counts);
    return NextResponse.json(counts);
  } catch (err) {
    // Never log/return err.message: for an IMAP or DB connection failure it can carry
    // host/user/credential details. Log only the error name and (string) code, if any.
    const name = err instanceof Error ? err.name : "UnknownError";
    const code = typeof (err as { code?: unknown })?.code === "string" ? (err as { code: string }).code : undefined;
    console.error("[cron] sync-airbnb-emails failed:", { name, code });
    return NextResponse.json({ error: "sync_failed" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}
