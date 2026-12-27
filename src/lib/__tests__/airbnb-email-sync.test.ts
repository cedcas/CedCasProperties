/**
 * UGSR Phase 5 (P06) — DB-backed orchestration (`processAirbnbSyncMessage`), exercised
 * against an in-memory stand-in for Prisma (DEC-012: no sandbox/CI machine can reach a real
 * database — same posture as every other feature in this codebase). Also proves the
 * out-of-order convergence acceptance criterion by driving the EXISTING Phase 2 iCal sync
 * hook (`reconcileGuestStaysFromExternalEvents`, guest-stay-sync.ts) against the same fake
 * store. Every fixture is synthetic — no real guest data anywhere in this file.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

const logActionCalls: Record<string, unknown>[] = [];
vi.mock("@/lib/log", () => ({
  logAction: vi.fn(async (params: Record<string, unknown>) => {
    logActionCalls.push(params);
  }),
}));

import { processAirbnbSyncMessage, type AirbnbSyncMessageInput } from "../airbnb-email-sync";
import { reconcileGuestStaysFromExternalEvents } from "../guest-stay-sync";
import { planMergeGuestStay } from "../guest-stay-admin";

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

interface FakeProcessedEmailRow {
  id: number;
  messageId: string;
  classification: string;
  outcome: string;
  matchedGuestStayId: number | null;
  processedAt: Date;
  rawExtract: string | null;
}

function matchesWhere(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR") {
      return (condition as Record<string, unknown>[]).some((sub) => matchesWhere(row, sub));
    }
    if (condition !== null && typeof condition === "object" && !(condition instanceof Date)) {
      const cond = condition as Record<string, unknown>;
      if ("not" in cond) return row[key] !== cond.not;
      if ("in" in cond) return (cond.in as unknown[]).includes(row[key]);
      throw new Error(`Unsupported where operator for ${key}: ${JSON.stringify(condition)}`);
    }
    return row[key] === condition;
  });
}

const PROPERTY_IDS: Record<string, number> = {
  "cozy-1-bedroom": 10,
  "spacious-2-bedroom": 11,
  "mickey-in-lipa--family-staycation--sleeps-7": 12,
  "mickey-in-lipa--family-house--sleeps-11": 13,
  "mickey-in-lipa--full-family-house--sleeps-15": 14,
};

class FakeDb {
  guestStays: FakeGuestStayRow[] = [];
  processedEmails: FakeProcessedEmailRow[] = [];
  externalEvents: { id: number; propertyId: number; status: string }[] = [];
  private nextStayId = 1;
  private nextEmailId = 1;

  seedStay(overrides: Partial<FakeGuestStayRow> = {}): FakeGuestStayRow {
    const row: FakeGuestStayRow = {
      id: this.nextStayId++,
      sourceChannel: "airbnb",
      bookingId: null,
      externalCalendarEventId: null,
      mergedIntoStayId: null,
      propertyId: 10,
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
      ...overrides,
    };
    this.guestStays.push(row);
    return row;
  }

  property = {
    findUnique: async ({ where }: { where: { slug: string } }) => {
      const id = PROPERTY_IDS[where.slug];
      return id ? { id } : null;
    },
  };

  processedAirbnbEmail = {
    findUnique: async ({ where }: { where: { messageId: string } }) =>
      this.processedEmails.find((r) => r.messageId === where.messageId) ?? null,
    create: async ({ data }: { data: Partial<FakeProcessedEmailRow> & { messageId: string; classification: string } }) => {
      const row: FakeProcessedEmailRow = {
        id: this.nextEmailId++,
        processedAt: new Date(),
        matchedGuestStayId: null,
        outcome: "recorded",
        rawExtract: null,
        ...data,
      };
      this.processedEmails.push(row);
      return row;
    },
  };

  guestStay = {
    findUnique: async ({ where }: { where: Record<string, unknown> }) =>
      this.guestStays.find((r) => matchesWhere(r as unknown as Record<string, unknown>, where)) ?? null,
    findMany: async ({ where }: { where: Record<string, unknown> }) =>
      this.guestStays.filter((r) => matchesWhere(r as unknown as Record<string, unknown>, where)),
    findFirst: async ({ where }: { where: Record<string, unknown> }) =>
      this.guestStays.find((r) => matchesWhere(r as unknown as Record<string, unknown>, where)) ?? null,
    create: async ({ data }: { data: Partial<FakeGuestStayRow> }) => {
      const row = {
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
        propertyId: 0,
        ...data,
      } as FakeGuestStayRow;
      this.guestStays.push(row);
      return row;
    },
    update: async ({ where, data }: { where: Record<string, unknown>; data: Partial<FakeGuestStayRow> }) => {
      const row = this.guestStays.find((r) => matchesWhere(r as unknown as Record<string, unknown>, where));
      if (!row) throw new Error("not found");
      Object.assign(row, data);
      return row;
    },
  };

  externalCalendarEvent = {
    findMany: async ({ where }: { where: Record<string, unknown> }) =>
      this.externalEvents.filter((r) => matchesWhere(r as unknown as Record<string, unknown>, where)),
  };
}

const CODE = "HM00000001";
const TRUSTED_HEADERS = {
  authenticationResults: [
    "mx.titan.email; dmarc=pass (p=REJECT sp=REJECT pct=100) header.from=airbnb.com",
    "mx.titan.email; dkim=pass header.d=email.airbnb.com",
  ],
  receivedSpf: ["pass (mx.titan.email: domain of airbnb.com designates 1.2.3.4 as permitted sender)"],
  dkimSignatureDomains: ["email.airbnb.com"],
};

function confirmationBody(listingTitle: string, dateLine: string, guestsLine: string, code = CODE): string {
  return [
    listingTitle,
    "Entire home/apt",
    "",
    "Check-in  Checkout",
    dateLine,
    "",
    "GUESTS",
    guestsLine,
    "",
    "CONFIRMATION CODE",
    code,
    "",
    `https://www.airbnb.com/hosting/reservations/details/${code}`,
  ].join("\n");
}

function message(overrides: Partial<AirbnbSyncMessageInput> = {}): AirbnbSyncMessageInput {
  return {
    messageId: `msg-${Math.random().toString(36).slice(2)}@mail.example.test`,
    emailDate: new Date("2026-12-20T09:00:00Z"),
    subject: "Reservation confirmed - Guest A arrives Mon Dec 28",
    bodyText: confirmationBody("Cozy 1BR Haven | Pool & Netflix", "Mon, Dec 28, 2026   Tue, Dec 29, 2026", "2 adults"),
    fromAddress: "Airbnb <automated@airbnb.com>",
    returnPath: "<automated@airbnb.com>",
    ...TRUSTED_HEADERS,
    originalFromAddress: null,
    ...overrides,
  };
}

const CONFIG = { mode: "direct" as const, allowedForwarders: [] };

beforeEach(() => {
  logActionCalls.length = 0;
});

describe("processAirbnbSyncMessage — dedupe / idempotency", () => {
  it("re-processing the same Message-ID never creates a second ProcessedAirbnbEmail row or a second write", async () => {
    const db = new FakeDb();
    const msg = message();

    const first = await processAirbnbSyncMessage(db as never, CONFIG, msg);
    expect(first.outcome).toBe("created");
    expect(db.guestStays).toHaveLength(1);
    expect(db.processedEmails).toHaveLength(1);

    const second = await processAirbnbSyncMessage(db as never, CONFIG, msg);
    expect(second.skippedAlreadyProcessed).toBe(true);
    expect(db.guestStays).toHaveLength(1);
    expect(db.processedEmails).toHaveLength(1);
  });

  it("derives a stable synthetic id when Message-ID is missing, never from the body", async () => {
    const db = new FakeDb();
    const msg = message({ messageId: null });
    const first = await processAirbnbSyncMessage(db as never, CONFIG, msg);
    expect(first.skippedAlreadyProcessed).toBe(false);
    expect(db.processedEmails).toHaveLength(1);
    expect(db.processedEmails[0].messageId.startsWith("synthetic:")).toBe(true);

    const second = await processAirbnbSyncMessage(db as never, CONFIG, msg);
    expect(second.skippedAlreadyProcessed).toBe(true);
    expect(db.processedEmails).toHaveLength(1);
  });
});

describe("processAirbnbSyncMessage — authenticity", () => {
  it("an untrusted email (failed DMARC) is recorded for manual review, never auto-trusted — no GuestStay write", async () => {
    const db = new FakeDb();
    const msg = message({ authenticationResults: ["mx.titan.email; dmarc=fail header.from=airbnb.com", "mx.titan.email; dkim=pass"] });

    const result = await processAirbnbSyncMessage(db as never, CONFIG, msg);
    expect(result.outcome).toBe("untrusted");
    expect(db.guestStays).toHaveLength(0);
    expect(db.processedEmails).toMatchObject([{ classification: "untrusted_source", outcome: "untrusted" }]);
    expect(logActionCalls).toHaveLength(0);
  });

  it("an email from an unauthorized forwarder (forwarded mode) is recorded for manual review, never auto-trusted", async () => {
    const db = new FakeDb();
    const msg = message({ fromAddress: "Someone <attacker@evil.test>", returnPath: "<attacker@evil.test>" });
    const result = await processAirbnbSyncMessage(db as never, { mode: "forwarded", allowedForwarders: ["reservations@hil-internal.test"] }, msg);
    expect(result.outcome).toBe("untrusted");
    expect(db.guestStays).toHaveLength(0);
  });

  it("trusts a direct-mode email using the real observed split Authentication-Results shape and processes it", async () => {
    const db = new FakeDb();
    const result = await processAirbnbSyncMessage(db as never, CONFIG, message());
    expect(result.outcome).toBe("created");
    expect(db.guestStays).toHaveLength(1);
  });
});

describe("processAirbnbSyncMessage — create / enrich / cancel / ambiguous", () => {
  it("creates a confirmed, unlinked airbnb GuestStay from a new_reservation email and logs one AdminLog entry", async () => {
    const db = new FakeDb();
    const result = await processAirbnbSyncMessage(db as never, CONFIG, message());
    expect(result.outcome).toBe("created");
    expect(db.guestStays).toMatchObject([
      { sourceChannel: "airbnb", externalCalendarEventId: null, reservationStatus: "confirmed", externalReservationCode: CODE, guestFirstName: "Guest", guestLastName: "A", guestCount: 2 },
    ]);
    expect(logActionCalls).toHaveLength(1);
    expect(logActionCalls[0]).toMatchObject({ actorRole: "system", module: "guestStays" });
  });

  it("enriches an existing stay matched by reservation code (e.g. iCal-linked) without creating a duplicate", async () => {
    const db = new FakeDb();
    db.seedStay({ externalCalendarEventId: 55, externalReservationCode: CODE, checkInDate: new Date("2026-12-28T00:00:00Z"), checkOutDate: new Date("2026-12-29T00:00:00Z") });

    const result = await processAirbnbSyncMessage(db as never, CONFIG, message());
    expect(result.outcome).toBe("enriched");
    expect(db.guestStays).toHaveLength(1);
    expect(db.guestStays[0]).toMatchObject({ externalCalendarEventId: 55, guestFirstName: "Guest", guestLastName: "A", guestCount: 2 });
  });

  it("cancels a matched stay from a cancellation email and never deletes it", async () => {
    const db = new FakeDb();
    db.seedStay({ externalReservationCode: CODE, checkInDate: new Date("2026-12-25T00:00:00Z"), checkOutDate: new Date("2026-12-27T00:00:00Z") });

    const cancelMsg = message({
      subject: `Canceled: Reservation ${CODE}`,
      bodyText: [
        "RESERVATION CANCELED",
        "Cozy 1BR Haven | Pool & Netflix",
        "Listing #12345678",
        "Dec 25 – 27, 3 guests",
        `Unfortunately, your guest Guest had to cancel reservation ${CODE} for Dec 25 – 27.`,
        `https://www.airbnb.com/hosting/reservations/details/${CODE}`,
      ].join("\n"),
    });
    const result = await processAirbnbSyncMessage(db as never, CONFIG, cancelMsg);
    expect(result.outcome).toBe("cancelled");
    expect(db.guestStays).toHaveLength(1);
    expect(db.guestStays[0].reservationStatus).toBe("cancelled");
  });

  it("a cancellation with no match is recorded, never creates a GuestStay", async () => {
    const db = new FakeDb();
    const cancelMsg = message({
      subject: `Canceled: Reservation ${CODE}`,
      bodyText: `RESERVATION CANCELED\nDec 25 – 27, 3 guests\nreservation ${CODE}`,
    });
    const result = await processAirbnbSyncMessage(db as never, CONFIG, cancelMsg);
    expect(result.outcome).toBe("no_match");
    expect(db.guestStays).toHaveLength(0);
  });

  it("flags needs_review when the same code matches more than one candidate, and never writes guest data to either", async () => {
    const db = new FakeDb();
    db.seedStay({ id: 1, externalReservationCode: CODE, externalCalendarEventId: null });
    db.seedStay({ id: 2, externalReservationCode: CODE, externalCalendarEventId: 99 });

    const result = await processAirbnbSyncMessage(db as never, CONFIG, message());
    expect(result.outcome).toBe("ambiguous");
    expect(result.needsReview).toBe(true);
    for (const row of db.guestStays) {
      expect(row.reservationStatus).toBe("needs_review");
      expect(row.guestFirstName).toBeNull(); // never written during an ambiguous flag
    }
  });
});

describe("processAirbnbSyncMessage — date-fallback matching (item 2)", () => {
  function confirmationBodyNoCode(listingTitle: string, dateLine: string, guestsLine: string): string {
    return [listingTitle, "Entire home/apt", "", "Check-in  Checkout", dateLine, "", "GUESTS", guestsLine].join("\n");
  }

  it("requires EXACT dates, not merely an overlap — an overlapping-but-inexact row is never matched", async () => {
    const db = new FakeDb();
    db.seedStay({
      sourceChannel: "airbnb",
      propertyId: 10,
      externalReservationCode: null,
      checkInDate: new Date("2026-12-27T00:00:00Z"),
      checkOutDate: new Date("2026-12-30T00:00:00Z"),
    });
    const msg = message({
      bodyText: confirmationBodyNoCode("Cozy 1BR Haven | Pool & Netflix", "Mon, Dec 28, 2026   Tue, Dec 29, 2026", "2 adults"),
    });

    const result = await processAirbnbSyncMessage(db as never, CONFIG, msg);
    expect(result.outcome).toBe("created"); // never enriched the overlapping-but-inexact row
    expect(db.guestStays).toHaveLength(2);
  });

  it("considers an iCal-linked codeless row too — enriches it rather than creating a duplicate", async () => {
    const db = new FakeDb();
    db.seedStay({
      sourceChannel: "airbnb",
      propertyId: 10,
      externalCalendarEventId: 777,
      externalReservationCode: null,
      checkInDate: new Date("2026-12-28T00:00:00Z"),
      checkOutDate: new Date("2026-12-29T00:00:00Z"),
    });
    const msg = message({
      bodyText: confirmationBodyNoCode("Cozy 1BR Haven | Pool & Netflix", "Mon, Dec 28, 2026   Tue, Dec 29, 2026", "2 adults"),
    });

    const result = await processAirbnbSyncMessage(db as never, CONFIG, msg);
    expect(result.outcome).toBe("enriched");
    expect(db.guestStays).toHaveLength(1);
    expect(db.guestStays[0]).toMatchObject({ externalCalendarEventId: 777, guestFirstName: "Guest", guestLastName: "A" });
  });

  it("a code matching nothing, with exactly one same-property/exact-date row storing a DIFFERENT code, is flagged — never creates a duplicate", async () => {
    const db = new FakeDb();
    const other = db.seedStay({
      sourceChannel: "airbnb",
      propertyId: 10,
      externalReservationCode: "HM99999999",
      checkInDate: new Date("2026-12-28T00:00:00Z"),
      checkOutDate: new Date("2026-12-29T00:00:00Z"),
    });

    const result = await processAirbnbSyncMessage(db as never, CONFIG, message()); // message()'s code (HM00000001) matches nothing
    expect(result.outcome).toBe("ambiguous");
    expect(result.needsReview).toBe(true);
    expect(db.guestStays).toHaveLength(1); // no new row created

    const row = db.guestStays.find((r) => r.id === other.id)!;
    expect(row.reservationStatus).toBe("needs_review");
    expect(row.guestFirstName).toBeNull(); // never written
    expect(row.externalReservationCode).toBe("HM99999999"); // unchanged
  });
});

describe("flagAmbiguousCandidates — skip rules (item 3)", () => {
  it("never flags a cancelled row even when it's part of an ambiguous code match", async () => {
    const db = new FakeDb();
    db.seedStay({ id: 1, externalReservationCode: CODE, reservationStatus: "cancelled" });
    db.seedStay({ id: 2, externalReservationCode: CODE });

    const result = await processAirbnbSyncMessage(db as never, CONFIG, message());
    expect(result.outcome).toBe("ambiguous");

    const cancelledRow = db.guestStays.find((r) => r.id === 1)!;
    const otherRow = db.guestStays.find((r) => r.id === 2)!;
    expect(cancelledRow.reservationStatus).toBe("cancelled");
    expect(cancelledRow.needsReviewReason).toBeNull();
    expect(otherRow.reservationStatus).toBe("needs_review");
  });

  it("never flags an admin-locked row (reservationStatus verified) even when ambiguous", async () => {
    const db = new FakeDb();
    db.seedStay({
      id: 1,
      externalReservationCode: CODE,
      reservationStatus: "confirmed",
      fieldProvenance: JSON.stringify({ reservationStatus: { source: "manual", verified: true, resolvedStatus: "confirmed" } }),
    });
    db.seedStay({ id: 2, externalReservationCode: CODE });

    const result = await processAirbnbSyncMessage(db as never, CONFIG, message());
    expect(result.outcome).toBe("ambiguous");

    const lockedRow = db.guestStays.find((r) => r.id === 1)!;
    const otherRow = db.guestStays.find((r) => r.id === 2)!;
    expect(lockedRow.reservationStatus).toBe("confirmed"); // untouched — admin-locked
    expect(otherRow.reservationStatus).toBe("needs_review");
  });

  it("never replaces an existing one-way-door ambiguity reason with a different one", async () => {
    const db = new FakeDb();
    const PRIOR_REASON = "Possible duplicate: an existing unlinked Airbnb stay on this property overlaps these dates";
    db.seedStay({ id: 1, externalReservationCode: CODE, reservationStatus: "needs_review", needsReviewReason: PRIOR_REASON });
    db.seedStay({ id: 2, externalReservationCode: CODE });

    const result = await processAirbnbSyncMessage(db as never, CONFIG, message());
    expect(result.outcome).toBe("ambiguous");

    const priorRow = db.guestStays.find((r) => r.id === 1)!;
    expect(priorRow.needsReviewReason).toBe(PRIOR_REASON); // one-way door preserved, not overwritten
  });
});

describe("processAirbnbSyncMessage — verified-field conflicts are recorded, not silently dropped (item 4)", () => {
  it("a conflicting email value against a verified field keeps the verified value and flags needs_review", async () => {
    const db = new FakeDb();
    db.seedStay({
      externalReservationCode: CODE,
      checkInDate: new Date("2026-12-28T00:00:00Z"),
      checkOutDate: new Date("2026-12-29T00:00:00Z"),
      guestFirstName: "Verified",
      guestLastName: "Guest",
      fieldProvenance: JSON.stringify({
        guestFirstName: { source: "manual", verified: true },
        guestLastName: { source: "manual", verified: true },
      }),
    });

    const result = await processAirbnbSyncMessage(db as never, CONFIG, message()); // message()'s guest is "Guest A" — conflicts
    expect(result.outcome).toBe("enriched");
    expect(result.needsReview).toBe(true);
    expect(db.guestStays[0]).toMatchObject({ guestFirstName: "Verified", guestLastName: "Guest", reservationStatus: "needs_review" });
  });
});

describe("processAirbnbSyncMessage — never leaks PII into rawExtract", () => {
  it("rawExtract never contains a phone-like digit run or the raw body text", async () => {
    const db = new FakeDb();
    const phoneLike = "09171234567";
    const bodySentence = "Please do not share your SmartLock code with anyone else.";
    const msg = message({ bodyText: confirmationBody("Cozy 1BR Haven", "Mon, Dec 28, 2026   Tue, Dec 29, 2026", "2 adults") + `\nPhone Number (Last 4 Digits): 4567\nCall ${phoneLike}\n${bodySentence}` });

    await processAirbnbSyncMessage(db as never, CONFIG, msg);
    const stored = db.processedEmails[0].rawExtract ?? "";
    expect(stored).not.toContain(phoneLike);
    expect(stored).not.toContain("4567");
    expect(stored).not.toContain(bodySentence);
  });
});

describe("Out-of-order convergence: email before iCal, and iCal before email", () => {
  it("iCal before email: email enriches the already-linked iCal row — a single row throughout, no duplicate", async () => {
    const db = new FakeDb();

    // iCal discovers the reservation first (Phase 2 behavior, unchanged).
    await reconcileGuestStaysFromExternalEvents(
      10,
      {
        active: [
          {
            id: 555,
            propertyId: 10,
            summary: "Reserved",
            description: `Reservation URL: https://www.airbnb.com/hosting/reservations/details/${CODE}`,
            startDate: new Date("2026-12-28T00:00:00Z"),
            endDate: new Date("2026-12-29T00:00:00Z"),
          },
        ],
        removedIds: [],
      },
      db as never
    );
    expect(db.guestStays).toHaveLength(1);
    expect(db.guestStays[0]).toMatchObject({ externalCalendarEventId: 555, reservationStatus: "confirmed", externalReservationCode: CODE, guestFirstName: null });

    // The confirmation email arrives afterwards and enriches the SAME row.
    const result = await processAirbnbSyncMessage(db as never, CONFIG, message());
    expect(result.outcome).toBe("enriched");
    expect(db.guestStays).toHaveLength(1); // still exactly one row
    expect(db.guestStays[0]).toMatchObject({ externalCalendarEventId: 555, guestFirstName: "Guest", guestLastName: "A", guestCount: 2 });
  });

  it("email before iCal: iCal's own ambiguity check flags the overlap, and an admin merge converges to one active row", async () => {
    const db = new FakeDb();

    // The confirmation email arrives first — creates an unlinked airbnb stay.
    const emailResult = await processAirbnbSyncMessage(db as never, CONFIG, message());
    expect(emailResult.outcome).toBe("created");
    expect(db.guestStays).toHaveLength(1);
    const emailRow = db.guestStays[0];
    expect(emailRow.externalCalendarEventId).toBeNull();
    expect(emailRow.reservationStatus).toBe("confirmed");

    // iCal sync later discovers the same reservation as its own event — Phase 2's existing
    // overlap-ambiguity check (guest-stay-sync.ts) must flag the new linked row, never
    // silently create a second, unflagged "confirmed" row.
    await reconcileGuestStaysFromExternalEvents(
      10,
      {
        active: [
          {
            id: 555,
            propertyId: 10,
            summary: "Reserved",
            description: `Reservation URL: https://www.airbnb.com/hosting/reservations/details/${CODE}`,
            startDate: new Date("2026-12-28T00:00:00Z"),
            endDate: new Date("2026-12-29T00:00:00Z"),
          },
        ],
        removedIds: [],
      },
      db as never
    );

    expect(db.guestStays).toHaveLength(2);
    const icalRow = db.guestStays.find((r) => r.externalCalendarEventId === 555)!;
    // Never two permanently separate UN-FLAGGED rows: the new linked row is needs_review.
    expect(icalRow.reservationStatus).toBe("needs_review");
    expect(icalRow.needsReviewReason).toMatch(/duplicate/i);

    // Admin resolves it: merges the duplicate email row into the iCal-linked survivor —
    // never a second, silently-diverging pair of rows.
    const survivor = icalRow;
    const duplicate = emailRow;
    const mergePlan = planMergeGuestStay({ fieldProvenance: duplicate.fieldProvenance }, survivor.id, /* actorId */ 1);
    Object.assign(duplicate, mergePlan);

    const active = db.guestStays.filter((r) => r.mergedIntoStayId === null && r.reservationStatus !== "cancelled");
    expect(active).toHaveLength(1);
    expect(active[0].id).toBe(survivor.id);
  });
});
