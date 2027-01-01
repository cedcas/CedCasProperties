import { describe, expect, it } from "vitest";
import { fetchEligiblePayrollStays } from "../payroll-admin";

/**
 * Admin Reports — Payroll (DEC-050 follow-up), Jan 2027. No sandbox/CI machine can reliably
 * reach a real database (same posture as every other feature in this codebase), so
 * `fetchEligiblePayrollStays` is exercised against a minimal in-memory stand-in implementing
 * only the Prisma calls it actually makes — `guestStay.findMany` and `booking.findMany`.
 */

interface FakeGuestStayRow {
  id: number;
  createdAt: Date;
  sourceChannel: string;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  guestFirstName: string | null;
  guestLastName: string | null;
  externalReservationCode: string | null;
  fieldProvenance: string | null;
  reservationStatus: string;
  mergedIntoStayId: number | null;
  property: { slug: string; name: string };
  booking: { id: number; guestName: string; createdAt: Date } | null;
  externalCalendarEvent: { firstSeenAt: Date } | null;
}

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
  createdAt: Date;
  property: { slug: string; name: string };
}

class FakeDb {
  guestStays: FakeGuestStayRow[] = [];
  bookings: FakeBookingRow[] = [];

  guestStay = {
    findMany: async (): Promise<FakeGuestStayRow[]> => [...this.guestStays],
  };

  booking = {
    findMany: async (): Promise<FakeBookingRow[]> => {
      const linkedBookingIds = new Set(this.guestStays.map((g) => g.booking?.id).filter((id): id is number => id != null));
      return this.bookings.filter((b) => (b.status === "pending" || b.status === "confirmed") && !linkedBookingIds.has(b.id));
    },
  };
}

const PROPERTY = { slug: "cozy-1-bedroom", name: "Cozy 1BR Haven" };

function seedGuestStay(db: FakeDb, overrides: Partial<FakeGuestStayRow> = {}): FakeGuestStayRow {
  const row: FakeGuestStayRow = {
    id: 1,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    sourceChannel: "hil",
    checkInDate: new Date("2026-12-10T00:00:00Z"),
    checkOutDate: new Date("2026-12-12T00:00:00Z"),
    guestFirstName: "Guest",
    guestLastName: "A",
    externalReservationCode: null,
    fieldProvenance: null,
    reservationStatus: "confirmed",
    mergedIntoStayId: null,
    property: PROPERTY,
    booking: { id: 900, guestName: "Guest A", createdAt: new Date("2026-12-01T00:00:00Z") },
    externalCalendarEvent: null,
    ...overrides,
  };
  db.guestStays.push(row);
  return row;
}

function seedBooking(db: FakeDb, overrides: Partial<FakeBookingRow> = {}): FakeBookingRow {
  const row: FakeBookingRow = {
    id: 901,
    propertyId: 1,
    guestName: "Guest B",
    guestEmail: "guestb@example.test",
    guestPhone: "+639000000001",
    guests: 2,
    checkIn: new Date("2026-11-23T00:00:00Z"),
    checkOut: new Date("2026-11-25T00:00:00Z"),
    status: "confirmed",
    createdAt: new Date("2026-11-21T00:00:00Z"),
    property: PROPERTY,
    ...overrides,
  };
  db.bookings.push(row);
  return row;
}

describe("fetchEligiblePayrollStays — missing direct-booking projection (DEC-050 follow-up)", () => {
  it("a pending/confirmed Booking with no GuestStay row at all is projected into payroll", async () => {
    const db = new FakeDb();
    seedBooking(db);

    const stays = await fetchEligiblePayrollStays(db as never);

    expect(stays).toHaveLength(1);
    expect(stays[0]).toMatchObject({
      sourceChannel: "hil",
      checkInDate: new Date("2026-11-23T00:00:00Z"),
      checkOutDate: new Date("2026-11-25T00:00:00Z"),
      booking: { id: 901, guestName: "Guest B" },
    });
  });

  it("a Booking that already has a real GuestStay is never double-counted", async () => {
    const db = new FakeDb();
    const booking = seedBooking(db, { id: 902 });
    seedGuestStay(db, { id: 5, booking: { id: booking.id, guestName: booking.guestName, createdAt: booking.createdAt } });

    const stays = await fetchEligiblePayrollStays(db as never);

    expect(stays).toHaveLength(1);
    expect(stays[0].id).toBe(5); // the real GuestStay row, not a second projected one
  });

  it("a cancelled/declined/expired Booking is never projected", async () => {
    const db = new FakeDb();
    seedBooking(db, { id: 903, status: "cancelled" });
    seedBooking(db, { id: 904, status: "declined" });
    seedBooking(db, { id: 905, status: "expired" });

    const stays = await fetchEligiblePayrollStays(db as never);

    expect(stays).toHaveLength(0);
  });

  it("a projected Booking outside the B34/B38 house scope is excluded, same as a real GuestStay row", async () => {
    const db = new FakeDb();
    seedBooking(db, { property: { slug: "some-future-listing", name: "Future Listing" } });

    const stays = await fetchEligiblePayrollStays(db as never);

    expect(stays).toHaveLength(0);
  });

  it("combines real GuestStay rows and projected missing bookings in one list", async () => {
    const db = new FakeDb();
    seedGuestStay(db, { id: 1 });
    seedBooking(db, { id: 906 });

    const stays = await fetchEligiblePayrollStays(db as never);

    // The projected booking uses a negative, synthetic id (−Booking.id) so it's never
    // confused with a real GuestStay.id — see payroll-admin.ts's projectMissingDirectBooking.
    expect(stays.map((s) => s.id).sort((a, b) => a - b)).toEqual([-906, 1]);
  });
});
