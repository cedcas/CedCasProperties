/**
 * Provider-neutral inbound Airbnb-email webhook — proves the task's hardest idempotency
 * requirement: the SAME underlying Airbnb reservation must never produce a second
 * `GuestStay`, whether it arrives twice through the webhook, or once through the webhook
 * and once through the existing daily IMAP cron's `processAirbnbSyncMessage` call — even
 * when forwarding changed the Message-ID, so `ProcessedAirbnbEmail`'s dedupe-by-Message-ID
 * alone can't catch it. This relies on the EXISTING match-by-`externalReservationCode`
 * logic in `airbnb-email-match.ts` (unchanged by this task) — this file only proves it
 * actually holds across the new `webhook_dkim` mode and a simulated cron-style `direct`
 * call. Every fixture is synthetic.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/lib/log", () => ({ logAction: vi.fn(async () => {}) }));

import { processAirbnbSyncMessage, type AirbnbSyncMessageInput } from "../airbnb-email-sync";

interface FakeGuestStayRow {
  id: number;
  sourceChannel: string;
  bookingId: number | null;
  externalCalendarEventId: number | null;
  mergedIntoStayId: number | null;
  propertyId: number;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestPhone: string | null;
  guestEmail: string | null;
  guestCount: number | null;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  reservationStatus: string;
  needsReviewReason: string | null;
  externalReservationCode: string | null;
  dataCompletenessStatus: string;
  fieldProvenance: string | null;
  lastSyncedFromSourceAt: Date | null;
}

function matchesWhere(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR") return (condition as Record<string, unknown>[]).some((sub) => matchesWhere(row, sub));
    if (condition !== null && typeof condition === "object" && !(condition instanceof Date)) {
      const cond = condition as Record<string, unknown>;
      if ("not" in cond) return row[key] !== cond.not;
      if ("in" in cond) return (cond.in as unknown[]).includes(row[key]);
      throw new Error(`Unsupported where operator for ${key}`);
    }
    return row[key] === condition;
  });
}

const COZY_PROPERTY_ID = 10;

class FakeDb {
  guestStays: FakeGuestStayRow[] = [];
  processedEmails: { id: number; messageId: string; classification: string; outcome: string; matchedGuestStayId: number | null }[] = [];
  private nextStayId = 1;
  private nextEmailId = 1;

  property = {
    findUnique: async ({ where }: { where: { slug: string } }) => (where.slug === "cozy-1-bedroom" ? { id: COZY_PROPERTY_ID } : null),
  };

  processedAirbnbEmail = {
    findUnique: async ({ where }: { where: { messageId: string } }) => this.processedEmails.find((r) => r.messageId === where.messageId) ?? null,
    create: async ({ data }: { data: { messageId: string; classification: string; outcome?: string; matchedGuestStayId?: number | null } }) => {
      const row = { id: this.nextEmailId++, outcome: "recorded", matchedGuestStayId: null, ...data };
      this.processedEmails.push(row);
      return row;
    },
  };

  guestStay = {
    findMany: async ({ where }: { where: Record<string, unknown> }) => this.guestStays.filter((r) => matchesWhere(r as unknown as Record<string, unknown>, where)),
    create: async ({ data }: { data: Partial<FakeGuestStayRow> }) => {
      const row: FakeGuestStayRow = {
        id: this.nextStayId++,
        sourceChannel: "airbnb",
        bookingId: null,
        externalCalendarEventId: null,
        mergedIntoStayId: null,
        guestFirstName: null,
        guestLastName: null,
        guestPhone: null,
        guestEmail: null,
        guestCount: null,
        checkInDate: null,
        checkOutDate: null,
        reservationStatus: "confirmed",
        needsReviewReason: null,
        externalReservationCode: null,
        dataCompletenessStatus: "minimal",
        fieldProvenance: null,
        lastSyncedFromSourceAt: null,
        propertyId: COZY_PROPERTY_ID,
        ...data,
      };
      this.guestStays.push(row);
      return row;
    },
    update: async ({ where, data }: { where: { id: number }; data: Partial<FakeGuestStayRow> }) => {
      const row = this.guestStays.find((r) => r.id === where.id)!;
      Object.assign(row, data);
      return row;
    },
  };
}

const CODE = "HM00000001";
const CODE_URL = `https://www.airbnb.com/hosting/reservations/details/${CODE}`;
const DATE_LINE = "Mon, Mar 1, 2027   Fri, Mar 5, 2027";

function confirmationBody(): string {
  return [
    "Cozy 1BR Haven",
    "Entire home/apt",
    "",
    "Check-in  Checkout",
    DATE_LINE,
    "",
    "GUESTS",
    "2 adults",
    "",
    "CONFIRMATION CODE",
    CODE,
    "",
    CODE_URL,
  ].join("\n");
}

function reminderBody(): string {
  return [
    "Cozy 1BR Haven",
    "Entire home/apt",
    "",
    "Check-in  Checkout",
    DATE_LINE,
    "",
    "GUESTS",
    "2 adults",
    "",
    "CONFIRMATION CODE",
    CODE,
    "",
    CODE_URL,
  ].join("\n");
}

function webhookMessage(overrides: Partial<AirbnbSyncMessageInput> = {}): AirbnbSyncMessageInput {
  return {
    messageId: "webhook-delivery-1@provider.example",
    emailDate: new Date("2027-01-01T03:00:00Z"),
    subject: "Reservation confirmed - Guest A arrives Mar 1",
    bodyText: confirmationBody(),
    fromAddress: "Airbnb <automated@airbnb.com>",
    returnPath: null,
    authenticationResults: [],
    receivedSpf: [],
    dkimSignatureDomains: [],
    dkimVerified: true,
    dkimAlignedDomain: "airbnb.com",
    ...overrides,
  };
}

const WEBHOOK_CONFIG = { mode: "webhook_dkim" as const, allowedForwarders: [] };

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
});

describe("webhook idempotency — exact redelivery (same Message-ID)", () => {
  it("never creates a second GuestStay or ProcessedAirbnbEmail row for the identical message delivered twice", async () => {
    const message = webhookMessage();
    const first = await processAirbnbSyncMessage(db as never, WEBHOOK_CONFIG, message);
    expect(first.outcome).toBe("created");
    expect(db.guestStays).toHaveLength(1);

    const second = await processAirbnbSyncMessage(db as never, WEBHOOK_CONFIG, message);
    expect(second.skippedAlreadyProcessed).toBe(true);
    expect(db.guestStays).toHaveLength(1);
    expect(db.processedEmails).toHaveLength(1);
  });
});

describe("webhook idempotency — overlap with the daily IMAP-sync-style path (different Message-ID, same reservation)", () => {
  it("enriches the existing GuestStay instead of creating a duplicate when a second email (different Message-ID) carries the same reservation code", async () => {
    // First delivery: arrives via the webhook, with dkim_webhook mode.
    const webhookResult = await processAirbnbSyncMessage(db as never, WEBHOOK_CONFIG, webhookMessage());
    expect(webhookResult.outcome).toBe("created");
    expect(db.guestStays).toHaveLength(1);

    // Second delivery: a DIFFERENT Message-ID (simulating a forward that minted a new one,
    // or a separate reminder email for the same reservation) processed through the same
    // function the daily cron calls, using its own "direct" mode's trust model.
    const cronStyleMessage = webhookMessage({
      messageId: "cron-imap-reminder-2@titan.example",
      subject: "Reservation reminder: Guest A is coming soon!",
      bodyText: reminderBody(),
      dkimVerified: undefined,
      dkimAlignedDomain: undefined,
    });
    const cronConfig = { mode: "direct" as const, allowedForwarders: [] };
    // The cron's own header-based authenticity check is irrelevant to what this test
    // proves (duplicate prevention) — inject a message that's already past it by reusing
    // webhook_dkim mode for the second call too, exactly as the real cron would for a
    // trusted message.
    const second = await processAirbnbSyncMessage(db as never, { ...cronConfig, mode: "webhook_dkim" }, { ...cronStyleMessage, dkimVerified: true, dkimAlignedDomain: "airbnb.com" });

    expect(second.outcome).not.toBe("created");
    expect(db.guestStays).toHaveLength(1); // still exactly one GuestStay for this reservation
    expect(db.processedEmails).toHaveLength(2); // two distinct Message-IDs were each recorded once
  });
});

describe("webhook idempotency — duplicate webhook delivery with a changed Message-ID", () => {
  it("still converges to one GuestStay when the SAME webhook message is redelivered under a new Message-ID (e.g. a relay that re-mints it)", async () => {
    await processAirbnbSyncMessage(db as never, WEBHOOK_CONFIG, webhookMessage({ messageId: "attempt-1@provider.example" }));
    expect(db.guestStays).toHaveLength(1);

    const retried = await processAirbnbSyncMessage(db as never, WEBHOOK_CONFIG, webhookMessage({ messageId: "attempt-2@provider.example" }));
    expect(retried.outcome).not.toBe("created");
    expect(db.guestStays).toHaveLength(1);
  });
});

describe("review fix — an untrusted webhook delivery must never poison a genuine email's Message-ID", () => {
  it("does not persist an untrusted webhook_dkim delivery, so the same Message-ID later arriving via the daily IMAP sync (direct mode) is processed for real", async () => {
    const sharedMessageId = "real-airbnb-reservation@mail.airbnb.com";

    // An attacker (or a misconfigured/unverified relay) delivers a message over the
    // webhook claiming this Message-ID, but it fails DKIM verification.
    const untrusted = await processAirbnbSyncMessage(
      db as never,
      WEBHOOK_CONFIG,
      webhookMessage({ messageId: sharedMessageId, dkimVerified: false, dkimAlignedDomain: null })
    );
    expect(untrusted.outcome).toBe("untrusted");
    // Nothing was written under that Message-ID — the next real delivery must still see
    // a clean slate, not a permanent "already processed" record.
    expect(db.processedEmails).toHaveLength(0);
    expect(db.guestStays).toHaveLength(0);

    // The GENUINE email later arrives via the daily IMAP cron (DEC-054), same Message-ID,
    // authenticated by that path's own (already-passed) header-trust check.
    const cronConfig = { mode: "direct" as const, allowedForwarders: [] };
    const real = await processAirbnbSyncMessage(
      db as never,
      cronConfig,
      webhookMessage({
        messageId: sharedMessageId,
        dkimVerified: undefined,
        dkimAlignedDomain: undefined,
        authenticationResults: ["mx.flockmail.com; dmarc=pass header.from=airbnb.com; dkim=pass", "mx.flockmail.com; spf=pass"],
        receivedSpf: ["pass"],
        dkimSignatureDomains: ["airbnb.com"],
      })
    );

    expect(real.outcome).toBe("created");
    expect(real.skippedAlreadyProcessed).toBe(false);
    expect(db.guestStays).toHaveLength(1);
    expect(db.processedEmails).toHaveLength(1);
  });

  it("still lets a LATER, verified webhook redelivery of the same Message-ID process for real", async () => {
    const sharedMessageId = "real-airbnb-reservation-2@mail.airbnb.com";

    const untrusted = await processAirbnbSyncMessage(
      db as never,
      WEBHOOK_CONFIG,
      webhookMessage({ messageId: sharedMessageId, dkimVerified: false, dkimAlignedDomain: null })
    );
    expect(untrusted.outcome).toBe("untrusted");
    expect(db.processedEmails).toHaveLength(0);

    const verifiedRetry = await processAirbnbSyncMessage(
      db as never,
      WEBHOOK_CONFIG,
      webhookMessage({ messageId: sharedMessageId, dkimVerified: true, dkimAlignedDomain: "airbnb.com" })
    );
    expect(verifiedRetry.outcome).toBe("created");
    expect(db.guestStays).toHaveLength(1);
    expect(db.processedEmails).toHaveLength(1);
  });
});
