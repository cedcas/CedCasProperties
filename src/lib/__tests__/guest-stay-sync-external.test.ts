import { describe, expect, it } from "vitest";
import { reconcileGuestStaysFromExternalEvents } from "../guest-stay-sync";

/**
 * DEC-012: no sandbox/CI machine can reach a real database, so (same posture as every other
 * feature here, §10.1 of the UGSR spec) this is exercised against a minimal in-memory
 * stand-in implementing only the Prisma calls `reconcileGuestStaysFromExternalEvents`
 * actually makes.
 */

interface FakeGuestStayRow {
  id: number;
  sourceChannel: string;
  bookingId: number | null;
  externalCalendarEventId: number | null;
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

interface FakeExternalEventRow {
  id: number;
  propertyId: number;
  status: string;
}

class FakeDb {
  rows: FakeGuestStayRow[] = [];
  externalEvents: FakeExternalEventRow[] = [];
  private nextId = 1;

  seed(overrides: Partial<FakeGuestStayRow> = {}): FakeGuestStayRow {
    const row: FakeGuestStayRow = {
      id: this.nextId++,
      sourceChannel: "airbnb",
      bookingId: null,
      externalCalendarEventId: null,
      propertyId: 7,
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
    this.rows.push(row);
    return row;
  }

  /** Seeds a bare ExternalCalendarEvent row — only `status`/`propertyId` matter to the sweep. */
  seedExternalEvent(overrides: Partial<FakeExternalEventRow> = {}): FakeExternalEventRow {
    const row: FakeExternalEventRow = { id: this.nextId++, propertyId: 7, status: "active", ...overrides };
    this.externalEvents.push(row);
    return row;
  }

  guestStay = {
    findUnique: async ({ where }: { where: { externalCalendarEventId: number } }) =>
      this.rows.find((r) => r.externalCalendarEventId === where.externalCalendarEventId) ?? null,
    findMany: async ({
      where,
    }: {
      where: {
        propertyId: number;
        sourceChannel: string;
        externalCalendarEventId?: null | { in: number[] };
        reservationStatus: { not: string };
      };
    }) =>
      this.rows.filter((r) => {
        if (r.propertyId !== where.propertyId) return false;
        if (r.sourceChannel !== where.sourceChannel) return false;
        if (r.reservationStatus === where.reservationStatus.not) return false;
        const idFilter = where.externalCalendarEventId;
        if (idFilter === null) return r.externalCalendarEventId === null;
        if (idFilter && "in" in idFilter) {
          return r.externalCalendarEventId !== null && idFilter.in.includes(r.externalCalendarEventId);
        }
        return true;
      }),
    findFirst: async ({
      where,
    }: {
      where: {
        propertyId: number;
        sourceChannel: string;
        reservationStatus: string;
        externalReservationCode: string;
        externalCalendarEventId?: { not: number };
      };
    }) =>
      this.rows.find(
        (r) =>
          r.propertyId === where.propertyId &&
          r.sourceChannel === where.sourceChannel &&
          r.reservationStatus === where.reservationStatus &&
          r.externalReservationCode === where.externalReservationCode &&
          (where.externalCalendarEventId === undefined || r.externalCalendarEventId !== where.externalCalendarEventId.not)
      ) ?? null,
    create: async ({ data }: { data: Omit<FakeGuestStayRow, "id"> }) => {
      const row: FakeGuestStayRow = { id: this.nextId++, ...data };
      this.rows.push(row);
      return row;
    },
    update: async ({
      where,
      data,
    }: {
      where: { externalCalendarEventId: number };
      data: Partial<FakeGuestStayRow>;
    }) => {
      const row = this.rows.find((r) => r.externalCalendarEventId === where.externalCalendarEventId);
      if (!row) throw new Error("not found");
      Object.assign(row, data);
      return row;
    },
  };

  externalCalendarEvent = {
    findMany: async ({ where }: { where: { propertyId: number; status: string } }) =>
      this.externalEvents
        .filter((e) => e.propertyId === where.propertyId && e.status === where.status)
        .map((e) => ({ id: e.id })),
  };
}

const d = (s: string) => new Date(s);

function activeEvent(overrides: Partial<{ id: number; propertyId: number; summary: string | null; description: string | null; startDate: Date; endDate: Date }> = {}) {
  return {
    id: 501,
    propertyId: 7,
    summary: "Reserved",
    description: null,
    startDate: d("2026-12-20T00:00:00Z"),
    endDate: d("2026-12-23T00:00:00Z"),
    ...overrides,
  };
}

describe("reconcileGuestStaysFromExternalEvents", () => {
  it("creates exactly one confirmed GuestStay for a new active guest reservation", async () => {
    const db = new FakeDb();
    await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);

    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({
      sourceChannel: "airbnb",
      externalCalendarEventId: 501,
      reservationStatus: "confirmed",
    });
  });

  it("re-running the sync for the same event never creates a second row (idempotent)", async () => {
    const db = new FakeDb();
    await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);
    await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);
    await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);

    expect(db.rows).toHaveLength(1);
  });

  it("does not write anything for an owner/maintenance block when no row exists yet", async () => {
    const db = new FakeDb();
    await reconcileGuestStaysFromExternalEvents(
      7,
      { active: [activeEvent({ summary: "Airbnb (Not available)" })], removedIds: [] },
      db as never
    );
    expect(db.rows).toHaveLength(0);
  });

  it("creates a needs_review row for an unclassified summary, never silently dropped", async () => {
    const db = new FakeDb();
    await reconcileGuestStaysFromExternalEvents(
      7,
      { active: [activeEvent({ summary: "Weird Custom Label" })], removedIds: [] },
      db as never
    );
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0].reservationStatus).toBe("needs_review");
    expect(db.rows[0].needsReviewReason).toBeTruthy();
  });

  it("cancels (never deletes) the GuestStay when its event is removed", async () => {
    const db = new FakeDb();
    await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);
    await reconcileGuestStaysFromExternalEvents(7, { active: [], removedIds: [501] }, db as never);

    expect(db.rows).toHaveLength(1);
    expect(db.rows[0].reservationStatus).toBe("cancelled");
  });

  it("restores a cancelled GuestStay to confirmed when its event reappears (revived)", async () => {
    const db = new FakeDb();
    await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);
    await reconcileGuestStaysFromExternalEvents(7, { active: [], removedIds: [501] }, db as never);
    expect(db.rows[0].reservationStatus).toBe("cancelled");

    await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0].reservationStatus).toBe("confirmed");
  });

  // A fetch-failure acceptance test belongs where the fetch actually happens — see
  // external-calendar-sync-fetch-safety.test.ts, which drives the real `syncPropertyFeed`
  // (mocked fetch + prisma) and asserts this hook is never called on fetch_failed/
  // parse_failed and existing rows are left untouched.

  it("captures the reservation code from DESCRIPTION and never the phone last-4 digits", async () => {
    const db = new FakeDb();
    await reconcileGuestStaysFromExternalEvents(
      7,
      {
        active: [
          activeEvent({
            description:
              "Reservation URL: https://www.airbnb.com/hosting/reservations/details/HMABC123\nPhone Number (Last 4 Digits): 9999",
          }),
        ],
        removedIds: [],
      },
      db as never
    );
    expect(db.rows[0].externalReservationCode).toBe("HMABC123");
    expect(JSON.stringify(db.rows)).not.toContain("9999");
  });

  it("never touches a sourceChannel: hil row (no externalCalendarEventId match)", async () => {
    const db = new FakeDb();
    const hilRow = db.seed({ sourceChannel: "hil", bookingId: 1, externalCalendarEventId: null, reservationStatus: "confirmed" });
    await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);

    expect(db.rows).toHaveLength(2);
    expect(hilRow.reservationStatus).toBe("confirmed");
  });

  it("flags needs_review (never auto-merges) when an unlinked Airbnb stay overlaps the new event's dates", async () => {
    const db = new FakeDb();
    db.seed({
      propertyId: 7,
      sourceChannel: "airbnb",
      externalCalendarEventId: null,
      reservationStatus: "confirmed",
      checkInDate: d("2026-12-19T00:00:00Z"),
      checkOutDate: d("2026-12-22T00:00:00Z"),
    });

    await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);

    const created = db.rows.find((r) => r.externalCalendarEventId === 501)!;
    expect(created.reservationStatus).toBe("needs_review");
    expect(created.needsReviewReason).toMatch(/duplicate/i);
  });

  it("flags needs_review (never auto-merges) when a cancelled Airbnb stay on this property shares the reservation code", async () => {
    const db = new FakeDb();
    db.seed({
      propertyId: 7,
      sourceChannel: "airbnb",
      externalCalendarEventId: 999,
      reservationStatus: "cancelled",
      externalReservationCode: "HMABC123",
    });

    await reconcileGuestStaysFromExternalEvents(
      7,
      {
        active: [
          activeEvent({
            description: "Reservation URL: https://www.airbnb.com/hosting/reservations/details/HMABC123",
          }),
        ],
        removedIds: [],
      },
      db as never
    );

    const created = db.rows.find((r) => r.externalCalendarEventId === 501)!;
    expect(created.reservationStatus).toBe("needs_review");
    expect(created.needsReviewReason).toMatch(/duplicate/i);
  });

  it("produces exactly one GuestStay for a reservation on one inventory-group member, unaffected by other properties", async () => {
    const db = new FakeDb();
    // Property 8 is a sibling listing in the same house — its own (unrelated) call must not
    // interact with property 7's rows at all.
    await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent({ id: 501, propertyId: 7 })], removedIds: [] }, db as never);
    await reconcileGuestStaysFromExternalEvents(8, { active: [activeEvent({ id: 502, propertyId: 8 })], removedIds: [] }, db as never);

    expect(db.rows).toHaveLength(2);
    expect(db.rows.filter((r) => r.propertyId === 7)).toHaveLength(1);
    expect(db.rows.filter((r) => r.propertyId === 8)).toHaveLength(1);
  });

  it("skips the update when nothing changed, so a repeated sync does not churn the row", async () => {
    const db = new FakeDb();
    await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);
    const before = { ...db.rows[0] };

    await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);
    expect(db.rows[0]).toEqual(before);
  });

  // ── Ambiguity flags are a one-way door (follow-up review fix) ──────────────────────────
  describe("a duplicate/ambiguity needs_review flag survives later syncs", () => {
    it("is not recomputed back to confirmed on the very next sync, once flagged on creation", async () => {
      const db = new FakeDb();
      db.seed({
        propertyId: 7,
        sourceChannel: "airbnb",
        externalCalendarEventId: null,
        reservationStatus: "confirmed",
        checkInDate: d("2026-12-19T00:00:00Z"),
        checkOutDate: d("2026-12-22T00:00:00Z"),
      });

      await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);
      const flagged = db.rows.find((r) => r.externalCalendarEventId === 501)!;
      expect(flagged.reservationStatus).toBe("needs_review");
      const reason = flagged.needsReviewReason;

      // Re-sync the same unchanged event. The classification alone would recompute
      // "confirmed" — the flag must survive anyway.
      await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);
      expect(flagged.reservationStatus).toBe("needs_review");
      expect(flagged.needsReviewReason).toBe(reason);
    });

    it("flags an existing confirmed, already-linked row when a conflicting candidate appears on a LATER sync", async () => {
      const db = new FakeDb();
      // First sync: no conflicting candidate yet, so the row is created confirmed.
      await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);
      const row = db.rows.find((r) => r.externalCalendarEventId === 501)!;
      expect(row.reservationStatus).toBe("confirmed");

      // An unlinked, overlapping Airbnb stay shows up afterwards (e.g. a separate manual or
      // re-imported row) — simulating a conflict that didn't exist when this row was first
      // created.
      db.seed({
        propertyId: 7,
        sourceChannel: "airbnb",
        externalCalendarEventId: null,
        reservationStatus: "confirmed",
        checkInDate: d("2026-12-19T00:00:00Z"),
        checkOutDate: d("2026-12-22T00:00:00Z"),
      });

      // Re-sync the same (otherwise unchanged) event — must move to needs_review now,
      // never silently stay confirmed just because it was already linked.
      await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);
      expect(row.reservationStatus).toBe("needs_review");
      expect(row.needsReviewReason).toMatch(/duplicate/i);
    });

    it("a cancelled-then-revived row keeps its prior duplicate flag instead of reviving to confirmed", async () => {
      const db = new FakeDb();
      const conflict = db.seed({
        propertyId: 7,
        sourceChannel: "airbnb",
        externalCalendarEventId: null,
        reservationStatus: "confirmed",
        checkInDate: d("2026-12-19T00:00:00Z"),
        checkOutDate: d("2026-12-22T00:00:00Z"),
      });

      await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);
      const row = db.rows.find((r) => r.externalCalendarEventId === 501)!;
      expect(row.reservationStatus).toBe("needs_review");
      const reason = row.needsReviewReason;

      // The event disappears from the feed — the row is cancelled (never deleted).
      await reconcileGuestStaysFromExternalEvents(7, { active: [], removedIds: [501] }, db as never);
      expect(row.reservationStatus).toBe("cancelled");
      expect(row.needsReviewReason).toBe(reason); // untouched by cancellation

      // The conflicting candidate is gone too (e.g. it was separately resolved) by the time
      // the event reappears — the ambiguity context this run would come back clean, but the
      // prior flag must still win.
      conflict.reservationStatus = "cancelled";

      await reconcileGuestStaysFromExternalEvents(7, { active: [activeEvent()], removedIds: [] }, db as never);
      expect(row.reservationStatus).toBe("needs_review");
      expect(row.needsReviewReason).toBe(reason);
    });
  });

  // ── Orphan sweep (follow-up review fix) ─────────────────────────────────────────────────
  describe("cancels an Airbnb GuestStay orphaned by an earlier removed event", () => {
    it("cancels a non-cancelled row whose linked event is already status: removed, even with no active/removedIds work this run", async () => {
      const db = new FakeDb();
      db.seedExternalEvent({ id: 999, propertyId: 7, status: "removed" });
      const orphan = db.seed({
        propertyId: 7,
        sourceChannel: "airbnb",
        externalCalendarEventId: 999,
        reservationStatus: "confirmed",
      });

      await reconcileGuestStaysFromExternalEvents(7, { active: [], removedIds: [] }, db as never);

      expect(orphan.reservationStatus).toBe("cancelled");
    });

    it("does not touch a row whose linked event is still active", async () => {
      const db = new FakeDb();
      db.seedExternalEvent({ id: 998, propertyId: 7, status: "active" });
      const row = db.seed({
        propertyId: 7,
        sourceChannel: "airbnb",
        externalCalendarEventId: 998,
        reservationStatus: "confirmed",
      });

      await reconcileGuestStaysFromExternalEvents(7, { active: [], removedIds: [] }, db as never);

      expect(row.reservationStatus).toBe("confirmed");
    });

    it("is idempotent — a second sweep does not write again to an already-cancelled row", async () => {
      const db = new FakeDb();
      db.seedExternalEvent({ id: 999, propertyId: 7, status: "removed" });
      const orphan = db.seed({
        propertyId: 7,
        sourceChannel: "airbnb",
        externalCalendarEventId: 999,
        reservationStatus: "confirmed",
      });

      await reconcileGuestStaysFromExternalEvents(7, { active: [], removedIds: [] }, db as never);
      expect(orphan.reservationStatus).toBe("cancelled");
      const before = { ...orphan };

      await reconcileGuestStaysFromExternalEvents(7, { active: [], removedIds: [] }, db as never);
      expect(orphan).toEqual(before);
    });

    it("never touches another property's orphaned row", async () => {
      const db = new FakeDb();
      db.seedExternalEvent({ id: 999, propertyId: 8, status: "removed" });
      const otherPropertyRow = db.seed({
        propertyId: 8,
        sourceChannel: "airbnb",
        externalCalendarEventId: 999,
        reservationStatus: "confirmed",
      });

      await reconcileGuestStaysFromExternalEvents(7, { active: [], removedIds: [] }, db as never);

      expect(otherPropertyRow.reservationStatus).toBe("confirmed");
    });
  });
});
