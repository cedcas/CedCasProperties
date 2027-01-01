/**
 * UGSR Phase 5 extension (DEC-053) — `runAirbnbNameBackfillPass` DB orchestration, exercised
 * against an in-memory stand-in for Prisma and a fake `searchByCodes` IMAP dependency (no
 * sandbox/CI machine can reach a real database or mailbox — same posture as every other
 * feature in this codebase). All fixtures are synthetic ("Guest A" / "HM00000001" style
 * placeholders) — never real guest data, per the task's hard privacy rule.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

const logActionCalls: Record<string, unknown>[] = [];
vi.mock("@/lib/log", () => ({
  logAction: vi.fn(async (params: Record<string, unknown>) => {
    logActionCalls.push(params);
  }),
}));

import { runAirbnbNameBackfillPass } from "../airbnb-email-sync";
import type { AirbnbSyncRawMessage } from "../airbnb-email-imap";

interface FakeGuestStayRow {
  id: number;
  propertyId: number;
  externalReservationCode: string | null;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestPhone: string | null;
  guestEmail: string | null;
  guestCount: number | null;
  reservationStatus: string;
  sourceChannel: string;
  mergedIntoStayId: number | null;
  fieldProvenance: string | null;
  lastSyncedFromSourceAt: Date | null;
}

function matchesWhere(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR") {
      return (condition as Record<string, unknown>[]).some((sub) => matchesWhere(row, sub));
    }
    if (condition !== null && typeof condition === "object" && !(condition instanceof Date)) {
      const cond = condition as Record<string, unknown>;
      if ("not" in cond) return row[key] !== cond.not;
      if ("contains" in cond) return typeof row[key] === "string" && (row[key] as string).includes(cond.contains as string);
      throw new Error(`Unsupported where operator for ${key}: ${JSON.stringify(condition)}`);
    }
    return row[key] === condition;
  });
}

class FakeDb {
  guestStays: FakeGuestStayRow[] = [];
  processedEmails: { rawExtract: string | null }[] = [];

  seedStay(overrides: Partial<FakeGuestStayRow> = {}): FakeGuestStayRow {
    const row: FakeGuestStayRow = {
      id: overrides.id ?? this.guestStays.length + 1,
      propertyId: 10,
      externalReservationCode: "HM00000001",
      checkInDate: new Date("2027-02-01T00:00:00Z"),
      checkOutDate: new Date("2027-02-03T00:00:00Z"),
      guestFirstName: null,
      guestLastName: null,
      guestPhone: null,
      guestEmail: null,
      guestCount: null,
      reservationStatus: "confirmed",
      sourceChannel: "airbnb",
      mergedIntoStayId: null,
      fieldProvenance: null,
      lastSyncedFromSourceAt: null,
      ...overrides,
    };
    this.guestStays.push(row);
    return row;
  }

  guestStay = {
    findMany: async ({ where }: { where: Record<string, unknown> }) =>
      this.guestStays.filter((r) => matchesWhere(r as unknown as Record<string, unknown>, where)),
    update: async ({ where, data }: { where: Record<string, unknown>; data: Partial<FakeGuestStayRow> }) => {
      const row = this.guestStays.find((r) => matchesWhere(r as unknown as Record<string, unknown>, where));
      if (!row) throw new Error("not found");
      Object.assign(row, data);
      return row;
    },
  };

  processedAirbnbEmail = {
    findMany: async ({ where }: { where: Record<string, unknown> }) =>
      this.processedEmails.filter((r) => matchesWhere(r as unknown as Record<string, unknown>, where)),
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

function confirmationBody(dateLine: string, guestsLine: string, code = CODE): string {
  return [
    "Cozy 1BR Haven | Pool & Netflix",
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

function trustedMessage(overrides: Partial<AirbnbSyncRawMessage> = {}): AirbnbSyncRawMessage {
  return {
    uid: 1,
    messageId: "msg-1@airbnb.com",
    emailDate: new Date("2026-10-15T00:00:00Z"),
    subject: "Reservation confirmed - Guest A arrives Mon Feb 1",
    bodyText: confirmationBody("Mon, Feb 1, 2027   Wed, Feb 3, 2027", "2 adults"),
    fromAddress: "Airbnb <automated@airbnb.com>",
    returnPath: "<bounce@airbnb.com>",
    originalFromAddress: null,
    ...TRUSTED_HEADERS,
    ...overrides,
  };
}

const NOW = new Date("2027-01-01T00:00:00Z");
const CONFIG = { mode: "direct" as const, allowedForwarders: [] as string[] };

beforeEach(() => {
  logActionCalls.length = 0;
});

describe("runAirbnbNameBackfillPass", () => {
  it("does nothing and never touches IMAP when there are no eligible candidates", async () => {
    const db = new FakeDb();
    db.seedStay({ guestFirstName: "Guest", guestLastName: "A" }); // already has a name
    const searchByCodes = vi.fn();
    const outcome = await runAirbnbNameBackfillPass(db as never, CONFIG, searchByCodes, NOW, Date.now() + 10_000);
    expect(outcome).toEqual({ candidatesConsidered: 0, filledFromStoredExtract: 0, filledFromEmailSearch: 0, noMatch: 0 });
    expect(searchByCodes).not.toHaveBeenCalled();
  });

  it("Phase A: fills from a stored, trusted ProcessedAirbnbEmail.rawExtract without touching IMAP", async () => {
    const db = new FakeDb();
    const stay = db.seedStay();
    db.processedEmails.push({
      rawExtract: JSON.stringify({
        classification: "new_reservation",
        outcome: "created",
        auth: "trusted",
        propertySlug: "cozy-1-bedroom",
        reservationCode: CODE,
        guestFirstName: "Guest",
        guestLastName: "A",
        guestCount: 2,
        checkInDate: "2027-02-01",
        checkOutDate: "2027-02-03",
      }),
    });
    const searchByCodes = vi.fn();
    const outcome = await runAirbnbNameBackfillPass(db as never, CONFIG, searchByCodes, NOW, Date.now() + 10_000);
    expect(outcome).toEqual({ candidatesConsidered: 1, filledFromStoredExtract: 1, filledFromEmailSearch: 0, noMatch: 0 });
    expect(searchByCodes).not.toHaveBeenCalled();
    expect(stay.guestFirstName).toBe("Guest");
    expect(stay.guestLastName).toBe("A");
    expect(stay.guestCount).toBe(2);
    expect(logActionCalls).toHaveLength(1);
    expect(JSON.stringify(logActionCalls[0])).not.toMatch(/Guest A|HM00000001/);
  });

  it("Phase A: an untrusted stored extract is never used to fill — falls through to IMAP search", async () => {
    const db = new FakeDb();
    const stay = db.seedStay();
    db.processedEmails.push({
      rawExtract: JSON.stringify({ auth: "untrusted", reservationCode: CODE, guestFirstName: null, guestLastName: null }),
    });
    const searchByCodes = vi.fn(async () => new Map<string, AirbnbSyncRawMessage[]>([[CODE, []]]));
    const outcome = await runAirbnbNameBackfillPass(db as never, CONFIG, searchByCodes, NOW, Date.now() + 10_000);
    expect(searchByCodes).toHaveBeenCalled();
    expect(outcome.filledFromStoredExtract).toBe(0);
    expect(stay.guestFirstName).toBeNull();
  });

  it("Phase B: fills name + guestCount from a matched, authenticated email found by targeted IMAP search", async () => {
    const db = new FakeDb();
    const stay = db.seedStay();
    const searchByCodes = vi.fn(async (codes: string[]) => {
      expect(codes).toEqual([CODE]);
      return new Map([[CODE, [trustedMessage()]]]);
    });
    const outcome = await runAirbnbNameBackfillPass(db as never, CONFIG, searchByCodes, NOW, Date.now() + 10_000);
    expect(outcome).toEqual({ candidatesConsidered: 1, filledFromStoredExtract: 0, filledFromEmailSearch: 1, noMatch: 0 });
    expect(stay.guestFirstName).toBe("Guest");
    expect(stay.guestLastName).toBe("A");
    expect(stay.guestCount).toBe(2);
    expect(stay.lastSyncedFromSourceAt).toEqual(NOW);
    // Never touches dates or reservationStatus.
    expect(stay.checkInDate?.toISOString()).toBe("2027-02-01T00:00:00.000Z");
    expect(stay.reservationStatus).toBe("confirmed");
  });

  it("Phase B: an unauthenticated (untrusted) message is never used to fill", async () => {
    const db = new FakeDb();
    const stay = db.seedStay();
    const untrusted = trustedMessage({ authenticationResults: ["mx.titan.email; dmarc=fail header.from=airbnb.com"] });
    const searchByCodes = vi.fn(async () => new Map([[CODE, [untrusted]]]));
    const outcome = await runAirbnbNameBackfillPass(db as never, CONFIG, searchByCodes, NOW, Date.now() + 10_000);
    expect(outcome).toEqual({ candidatesConsidered: 1, filledFromStoredExtract: 0, filledFromEmailSearch: 0, noMatch: 1 });
    expect(stay.guestFirstName).toBeNull();
  });

  it("Phase B: a message whose extracted code does not exactly match the candidate's code is never used", async () => {
    const db = new FakeDb();
    const stay = db.seedStay();
    const wrongCode = trustedMessage({ bodyText: confirmationBody("Mon, Feb 1, 2027   Wed, Feb 3, 2027", "2 adults", "HM99999999") });
    const searchByCodes = vi.fn(async () => new Map([[CODE, [wrongCode]]]));
    const outcome = await runAirbnbNameBackfillPass(db as never, CONFIG, searchByCodes, NOW, Date.now() + 10_000);
    expect(outcome.noMatch).toBe(1);
    expect(stay.guestFirstName).toBeNull();
  });

  it("never overwrites an existing name — a row with a non-blank name is never even selected as a candidate", async () => {
    const db = new FakeDb();
    db.seedStay({ guestFirstName: "Existing", guestLastName: "Guest" });
    const searchByCodes = vi.fn();
    const outcome = await runAirbnbNameBackfillPass(db as never, CONFIG, searchByCodes, NOW, Date.now() + 10_000);
    expect(outcome.candidatesConsidered).toBe(0);
    expect(searchByCodes).not.toHaveBeenCalled();
  });

  it("never writes to ProcessedAirbnbEmail from this pass", async () => {
    const db = new FakeDb();
    db.seedStay();
    const searchByCodes = vi.fn(async () => new Map([[CODE, [trustedMessage()]]]));
    await runAirbnbNameBackfillPass(db as never, CONFIG, searchByCodes, NOW, Date.now() + 10_000);
    expect(db.processedEmails).toHaveLength(0);
  });

  it("a candidate with no match in stored extracts or the targeted search is reported noMatch, never blocking other candidates", async () => {
    const db = new FakeDb();
    const noEmail = db.seedStay({ id: 1, externalReservationCode: "HM00000001" });
    const hasEmail = db.seedStay({ id: 2, externalReservationCode: "HM00000002" });
    const searchByCodes = vi.fn(async () => {
      const map = new Map<string, AirbnbSyncRawMessage[]>();
      map.set("HM00000001", []);
      map.set("HM00000002", [trustedMessage({ bodyText: confirmationBody("Mon, Feb 1, 2027   Wed, Feb 3, 2027", "2 adults", "HM00000002") })]);
      return map;
    });
    const outcome = await runAirbnbNameBackfillPass(db as never, CONFIG, searchByCodes, NOW, Date.now() + 10_000);
    expect(outcome.noMatch).toBe(1);
    expect(outcome.filledFromEmailSearch).toBe(1);
    expect(noEmail.guestFirstName).toBeNull();
    expect(hasEmail.guestFirstName).toBe("Guest");
  });
});
