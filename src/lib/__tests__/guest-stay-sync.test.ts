import { describe, expect, it } from "vitest";
import { planBackfillGuestStaysFromBookings, syncGuestStayFromBooking } from "../guest-stay-sync";
import { parseFieldProvenance } from "../guest-stay";

/**
 * DEC-012: no sandbox/CI machine can reliably reach a real database, so (same posture as
 * every other feature in this codebase, §10.1 of the UGSR spec) the sync layer is exercised
 * against a minimal in-memory stand-in that implements only the Prisma calls
 * `syncGuestStayFromBooking`/`planBackfillGuestStaysFromBookings` actually make —
 * `booking.findUnique`/`findMany` and `guestStay.findUnique`/`upsert`.
 */

interface FakeBookingRow {
  id: number;
  propertyId: number;
  guestName: string;
  guestEmail: string;
  guestPhone: string;
  guests: number;
  checkIn: Date;
  checkOut: Date;
  status: string;
}

interface FakeGuestStayRow {
  id: number;
  sourceChannel: string;
  bookingId: number;
  propertyId: number;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestPhone: string | null;
  guestEmail: string | null;
  guestCount: number | null;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  reservationStatus: string;
  dataCompletenessStatus: string;
  fieldProvenance: string | null;
  lastSyncedFromSourceAt: Date | null;
}

class FakeDb {
  bookings = new Map<number, FakeBookingRow>();
  guestStays: FakeGuestStayRow[] = [];
  private nextId = 1;

  booking = {
    findUnique: async ({ where }: { where: { id: number } }): Promise<FakeBookingRow | null> =>
      this.bookings.get(where.id) ?? null,
    findMany: async ({ where }: { where: { guestStay: null } }): Promise<FakeBookingRow[]> => {
      void where;
      const synced = new Set(this.guestStays.map((g) => g.bookingId));
      return [...this.bookings.values()].filter((b) => !synced.has(b.id));
    },
  };

  guestStay = {
    findUnique: async ({ where }: { where: { bookingId: number } }): Promise<FakeGuestStayRow | null> =>
      this.guestStays.find((g) => g.bookingId === where.bookingId) ?? null,
    upsert: async ({
      where,
      create,
      update,
    }: {
      where: { bookingId: number };
      create: Omit<FakeGuestStayRow, "id">;
      update: Partial<FakeGuestStayRow>;
    }): Promise<FakeGuestStayRow> => {
      const existing = this.guestStays.find((g) => g.bookingId === where.bookingId);
      if (!existing) {
        const row: FakeGuestStayRow = { id: this.nextId++, ...create };
        this.guestStays.push(row);
        return row;
      }
      Object.assign(existing, update);
      return existing;
    },
  };
}

function seedBooking(db: FakeDb, overrides: Partial<FakeBookingRow> = {}): FakeBookingRow {
  const booking: FakeBookingRow = {
    id: 1,
    propertyId: 7,
    guestName: "Jane Doe",
    guestEmail: "jane@example.test",
    guestPhone: "+639000000000",
    guests: 2,
    checkIn: new Date("2026-12-20T00:00:00Z"),
    checkOut: new Date("2026-12-23T00:00:00Z"),
    status: "pending",
    ...overrides,
  };
  db.bookings.set(booking.id, booking);
  return booking;
}

describe("syncGuestStayFromBooking — idempotency across create / amend / cancel", () => {
  it("creates exactly one GuestStay row for a new booking", async () => {
    const db = new FakeDb();
    seedBooking(db);

    await syncGuestStayFromBooking(db as never, 1);

    expect(db.guestStays).toHaveLength(1);
    expect(db.guestStays[0]).toMatchObject({
      sourceChannel: "hil",
      bookingId: 1,
      guestFirstName: "Jane",
      guestLastName: "Doe",
      reservationStatus: "confirmed",
    });
  });

  it("re-running the sync for the same booking never creates a second row", async () => {
    const db = new FakeDb();
    seedBooking(db);

    await syncGuestStayFromBooking(db as never, 1);
    await syncGuestStayFromBooking(db as never, 1);
    await syncGuestStayFromBooking(db as never, 1);

    expect(db.guestStays).toHaveLength(1);
  });

  it("amending the booking's dates/guests updates the SAME row, not a new one", async () => {
    const db = new FakeDb();
    seedBooking(db);
    await syncGuestStayFromBooking(db as never, 1);
    const idBefore = db.guestStays[0].id;

    const booking = db.bookings.get(1)!;
    booking.checkIn = new Date("2026-12-25T00:00:00Z");
    booking.checkOut = new Date("2026-12-28T00:00:00Z");
    booking.guests = 4;
    await syncGuestStayFromBooking(db as never, 1);

    expect(db.guestStays).toHaveLength(1);
    expect(db.guestStays[0].id).toBe(idBefore);
    expect(db.guestStays[0].checkInDate?.toISOString()).toBe("2026-12-25T00:00:00.000Z");
    expect(db.guestStays[0].guestCount).toBe(4);
  });

  it("cancelling the booking updates the same row's reservationStatus to cancelled", async () => {
    const db = new FakeDb();
    seedBooking(db, { status: "confirmed" });
    await syncGuestStayFromBooking(db as never, 1);
    const idBefore = db.guestStays[0].id;

    const booking = db.bookings.get(1)!;
    booking.status = "cancelled";
    await syncGuestStayFromBooking(db as never, 1);

    expect(db.guestStays).toHaveLength(1);
    expect(db.guestStays[0].id).toBe(idBefore);
    expect(db.guestStays[0].reservationStatus).toBe("cancelled");
  });

  it("preserves a manually-verified field across a later sync with conflicting Booking data", async () => {
    const db = new FakeDb();
    seedBooking(db);
    await syncGuestStayFromBooking(db as never, 1);

    // Simulate an admin manually correcting + verifying the guest's phone number directly
    // on the GuestStay row (outside this module, e.g. the Phase 3/P04 admin UI).
    const row = db.guestStays[0];
    row.guestPhone = "+639999999999";
    row.fieldProvenance = JSON.stringify({
      ...parseFieldProvenance(row.fieldProvenance),
      guestPhone: { source: "manual", verified: true },
    });

    // The booking's phone number changes (e.g. guest corrected it with the Owner by phone),
    // but the verified GuestStay field must not be silently overwritten.
    db.bookings.get(1)!.guestPhone = "+639000000001";
    await syncGuestStayFromBooking(db as never, 1);

    expect(db.guestStays).toHaveLength(1);
    expect(db.guestStays[0].guestPhone).toBe("+639999999999");
  });
});

describe("planBackfillGuestStaysFromBookings", () => {
  it("is read-only and only plans bookings missing a GuestStay row", async () => {
    const db = new FakeDb();
    seedBooking(db, { id: 1 });
    seedBooking(db, { id: 2, guestName: "Second Guest" });
    await syncGuestStayFromBooking(db as never, 1);

    const plan = await planBackfillGuestStaysFromBookings(db as never);

    expect(plan).toHaveLength(1);
    expect(plan[0].bookingId).toBe(2);
    // Confirms it wrote nothing — only booking #1 has a GuestStay row, same as before the call.
    expect(db.guestStays).toHaveLength(1);
  });
});
