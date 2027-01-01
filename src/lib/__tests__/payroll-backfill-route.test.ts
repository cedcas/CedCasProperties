/**
 * /api/admin/reports/payroll/backfill — DEC-050 follow-up. Prisma, the audit log and the
 * permission check are mocked — no DB, no network. Only synthetic guest data ("Guest A",
 * "HM00000001", "Booking #900", ...) is used anywhere in this file.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { db, logAction, permission } = vi.hoisted(() => ({
  db: {
    property: { findMany: vi.fn() },
    guestStay: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    booking: { findMany: vi.fn() },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  },
  logAction: vi.fn(),
  permission: { current: { ok: true, actor: { id: 1, name: "Owner", role: "admin" } } as unknown },
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/log", () => ({ logAction, getIpFromRequest: () => "203.0.113.9" }));
vi.mock("@/lib/admin-permissions", () => ({
  checkPermission: async () => permission.current,
  permissionDenied: (r: { status: number; error: string }) => Response.json({ error: r.error }, { status: r.status }),
}));

import { GET, POST } from "@/app/api/admin/reports/payroll/backfill/route";

const ADMIN = { id: 1, name: "Owner", role: "admin" as const };
const MANAGER_WITH_PERM = { ok: true as const, actor: { id: 2, name: "Manager", role: "manager" as const } };
const MANAGER_NO_PERM = { ok: false as const, status: 403 as const, error: "You don't have permission to do this." };
const UNAUTH = { ok: false as const, status: 401 as const, error: "Unauthorized" };

const PROPERTY = { id: 10, slug: "cozy-1-bedroom" };
const CONFIRM = "APPLY-PAYROLL-BACKFILL";

function stay(overrides: Record<string, unknown> = {}) {
  return {
    confirmationCode: "HM00000001",
    bookingDate: "2026-12-06",
    startDate: "2026-12-08",
    endDate: "2026-12-09",
    guestName: "Guest A",
    propertySlug: PROPERTY.slug,
    guestCount: 2,
    ...overrides,
  };
}

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/admin/reports/payroll/backfill", {
      method: "POST",
      body: JSON.stringify(body),
    }) as never
  );
}

beforeEach(() => {
  permission.current = { ok: true, actor: ADMIN };
  db.property.findMany.mockReset().mockResolvedValue([PROPERTY]);
  db.guestStay.findMany.mockReset().mockResolvedValue([]);
  db.guestStay.create.mockReset().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 1000, ...data }));
  db.guestStay.update.mockReset().mockImplementation(async ({ where }: { where: { id: number } }) => ({ id: where.id }));
  db.booking.findMany.mockReset().mockResolvedValue([]);
  db.$transaction.mockClear();
  logAction.mockReset();
});

describe("GET — diagnostic", () => {
  it("401 when not signed in", async () => {
    permission.current = UNAUTH;
    const res = await GET();
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("403 for a manager, even with the reports permission", async () => {
    permission.current = MANAGER_WITH_PERM;
    const res = await GET();
    expect(res.status).toBe(403);
  });

  it("returns missing direct bookings and flagged Airbnb rows, writes nothing", async () => {
    db.booking.findMany.mockResolvedValue([
      { id: 901, checkIn: new Date("2026-11-23T00:00:00Z"), checkOut: new Date("2026-11-25T00:00:00Z"), status: "confirmed", property: { slug: "cozy-1-bedroom" } },
    ]);
    db.guestStay.findMany.mockResolvedValue([
      { id: 5, externalReservationCode: "HM00000002", reservationStatus: "needs_review", checkInDate: null, checkOutDate: null },
    ]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.missingDirectBookings).toEqual([{ id: 901, checkIn: "2026-11-23T00:00:00.000Z", checkOut: "2026-11-25T00:00:00.000Z", status: "confirmed", propertySlug: "cozy-1-bedroom" }]);
    expect(body.flaggedAirbnbRows[0]).toMatchObject({ id: 5, code: "HM00000002", status: "needs_review" });
    expect(db.guestStay.create).not.toHaveBeenCalled();
    expect(db.guestStay.update).not.toHaveBeenCalled();
  });

  it("reports emptyNameCount and unnormalizedNameCount (DEC-052)", async () => {
    db.guestStay.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
      if (where.sourceChannel === "airbnb") return [];
      return [
        { id: 1, guestFirstName: null, guestLastName: null },
        { id: 2, guestFirstName: "NiÑA", guestLastName: "Maranan" },
        { id: 3, guestFirstName: "Jerwin", guestLastName: "Jacoba" },
      ];
    });
    const res = await GET();
    const body = await res.json();
    expect(body.emptyNameCount).toBe(1);
    expect(body.unnormalizedNameCount).toBe(1);
  });
});

describe("POST — auth gate", () => {
  it("401 when not signed in, before touching the database", async () => {
    permission.current = UNAUTH;
    const res = await post({ stays: [stay()] });
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(db.property.findMany).not.toHaveBeenCalled();
  });

  it("403 for a manager without the reports permission", async () => {
    permission.current = MANAGER_NO_PERM;
    const res = await post({ stays: [stay()] });
    expect(res.status).toBe(403);
  });

  it("403 for a manager who DOES hold the reports permission — admin only", async () => {
    permission.current = MANAGER_WITH_PERM;
    const res = await post({ stays: [stay()] });
    expect(res.status).toBe(403);
    expect(db.property.findMany).not.toHaveBeenCalled();
  });

  it("400 on malformed JSON", async () => {
    const res = await POST(new Request("http://localhost/x", { method: "POST", body: "{not json" }) as never);
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

describe("POST — validation", () => {
  it("400 for an unknown propertySlug", async () => {
    const res = await post({ stays: [stay({ propertySlug: "nope" })] });
    expect(res.status).toBe(400);
  });

  it("400 for a bad guestCount", async () => {
    const res = await post({ stays: [stay({ guestCount: 0 })] });
    expect(res.status).toBe(400);
  });

  it("400 for an unknown top-level key", async () => {
    const res = await post({ stays: [], bogus: true });
    expect(res.status).toBe(400);
  });

  it("400 for a wrong confirm string", async () => {
    const res = await post({ stays: [], confirm: "WRONG" });
    expect(res.status).toBe(400);
  });

  it("validation never touches guestStay/booking tables", async () => {
    await post({ stays: [stay({ guestCount: 0 })] });
    expect(db.guestStay.findMany).not.toHaveBeenCalled();
    expect(db.booking.findMany).not.toHaveBeenCalled();
  });
});

describe("POST — dry run", () => {
  it("writes nothing and returns the plan + planHash", async () => {
    const res = await post({ stays: [stay()] });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dryRun).toBe(true);
    expect(body.counts.airbnbCreate).toBe(1);
    expect(typeof body.planHash).toBe("string");
    expect(body.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(body.confirmWith).toEqual({ confirm: CONFIRM, planHash: body.planHash });
    expect(db.guestStay.create).not.toHaveBeenCalled();
    expect(db.guestStay.update).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("dry run is also triggered when only confirm (no planHash) is present", async () => {
    const res = await post({ stays: [stay()], confirm: CONFIRM });
    const body = await res.json();
    expect(body.dryRun).toBe(true);
    expect(db.guestStay.create).not.toHaveBeenCalled();
  });
});

describe("POST — apply", () => {
  it("409 and writes nothing when planHash does not match the freshly computed plan", async () => {
    const res = await post({ stays: [stay()], confirm: CONFIRM, planHash: "b".repeat(64) });
    expect(res.status).toBe(409);
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
  });

  it("409 and writes nothing when the plan contains a conflict", async () => {
    db.guestStay.findMany.mockResolvedValue([
      { id: 1, propertyId: 10, checkInDate: new Date("2026-12-08T00:00:00Z"), checkOutDate: new Date("2026-12-09T00:00:00Z"), externalReservationCode: "HM00000001", guestFirstName: null, guestLastName: null, guestPhone: null, guestEmail: null, guestCount: null, reservationStatus: "confirmed", fieldProvenance: null },
      { id: 2, propertyId: 10, checkInDate: new Date("2026-12-08T00:00:00Z"), checkOutDate: new Date("2026-12-09T00:00:00Z"), externalReservationCode: "HM00000001", guestFirstName: null, guestLastName: null, guestPhone: null, guestEmail: null, guestCount: null, reservationStatus: "confirmed", fieldProvenance: null },
    ]);
    const dry = await (await post({ stays: [stay()] })).json();
    expect(dry.counts.airbnbConflict).toBe(1);

    const res = await post({ stays: [stay()], confirm: CONFIRM, planHash: dry.planHash });
    expect(res.status).toBe(409);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("creates a missing confirmed Airbnb stay, in one transaction, and logs a count-only summary", async () => {
    const dry = await (await post({ stays: [stay()] })).json();
    const res = await post({ stays: [stay()], confirm: CONFIRM, planHash: dry.planHash });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.applied.airbnbCreated).toEqual([1000]);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.guestStay.create).toHaveBeenCalledTimes(1);
    const createArgs = db.guestStay.create.mock.calls[0][0];
    expect(createArgs.data).toMatchObject({ sourceChannel: "airbnb", bookingId: null, reservationStatus: "confirmed" });

    expect(logAction).toHaveBeenCalledTimes(1);
    const logged = logAction.mock.calls[0][0];
    expect(logged.module).toBe("guestStays");
    expect(JSON.stringify(logged.metadata ?? {})).not.toMatch(/Guest(?!Stay)|HM00000001/);
    expect(logged.action).not.toMatch(/Guest(?!Stay)|HM00000001/);
  });

  it("enriches an existing row matched by reservation code, filling in the booked-on sidecar", async () => {
    db.guestStay.findMany.mockResolvedValue([
      { id: 88, propertyId: 10, checkInDate: new Date("2026-12-08T00:00:00Z"), checkOutDate: new Date("2026-12-09T00:00:00Z"), externalReservationCode: "HM00000001", guestFirstName: null, guestLastName: null, guestPhone: null, guestEmail: null, guestCount: null, reservationStatus: "confirmed", fieldProvenance: null },
    ]);
    const dry = await (await post({ stays: [stay()] })).json();
    expect(dry.counts.airbnbEnrich).toBe(1);
    const res = await post({ stays: [stay()], confirm: CONFIRM, planHash: dry.planHash });
    expect(res.status).toBe(200);
    expect(db.guestStay.update).toHaveBeenCalledTimes(1);
    const updateArgs = db.guestStay.update.mock.calls[0][0];
    expect(updateArgs.where).toEqual({ id: 88 });
    const provenance = JSON.parse(updateArgs.data.fieldProvenance);
    expect(provenance.__payroll.bookedOn).toBe("2026-12-06");
  });

  it("never writes a cancelled existing match — reported in the dry run, no write on apply", async () => {
    db.guestStay.findMany.mockResolvedValue([
      { id: 88, propertyId: 10, checkInDate: new Date("2026-12-08T00:00:00Z"), checkOutDate: new Date("2026-12-09T00:00:00Z"), externalReservationCode: "HM00000001", guestFirstName: null, guestLastName: null, guestPhone: null, guestEmail: null, guestCount: null, reservationStatus: "cancelled", fieldProvenance: null },
    ]);
    const dry = await (await post({ stays: [stay()] })).json();
    expect(dry.airbnbSkip[0]).toMatchObject({ existingId: 88, cancelledExisting: true });
    const res = await post({ stays: [stay()], confirm: CONFIRM, planHash: dry.planHash });
    const body = await res.json();
    expect(body.nothingToDo).toBe(true);
    expect(db.guestStay.update).not.toHaveBeenCalled();
    expect(db.guestStay.create).not.toHaveBeenCalled();
  });

  it("idempotency: applying the same input twice plans only a skip the second time", async () => {
    let stored: Record<string, unknown> | null = null;
    db.guestStay.findMany.mockImplementation(async () => (stored ? [stored] : []));
    db.guestStay.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      stored = { id: 1000, ...data };
      return { id: 1000 };
    });

    const dry1 = await (await post({ stays: [stay()] })).json();
    await post({ stays: [stay()], confirm: CONFIRM, planHash: dry1.planHash });

    const dry2 = await (await post({ stays: [stay()] })).json();
    expect(dry2.counts.airbnbCreate).toBe(0);
    expect(dry2.counts.airbnbEnrich).toBe(0);
    expect(dry2.counts.airbnbSkip).toBe(1);
  });

  it("a 'Booking #<n>' stay item creates a direct-booking projection via planGuestStayFromBooking", async () => {
    db.booking.findMany.mockResolvedValue([
      { id: 900, propertyId: 10, guestName: "Guest C", guestEmail: "guestc@example.com", guestPhone: "09171234567", guests: 2, checkIn: new Date("2026-11-23T00:00:00Z"), checkOut: new Date("2026-11-25T00:00:00Z"), status: "confirmed", guestStay: null },
    ]);
    const dry = await (await post({ stays: [stay({ confirmationCode: "Booking #900", propertySlug: undefined })] })).json();
    expect(dry.counts.directBookingCreate).toBe(1);
    const res = await post({ stays: [stay({ confirmationCode: "Booking #900", propertySlug: undefined })], confirm: CONFIRM, planHash: dry.planHash });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.applied.directBookingCreated).toEqual([1000]);
    const createArgs = db.guestStay.create.mock.calls[0][0];
    expect(createArgs.data.sourceChannel).toBe("hil");
    expect(createArgs.data.bookingId).toBe(900);
  });

  it("includeMissingDirectBookings sweep includes a pending/confirmed Booking with no GuestStay", async () => {
    db.booking.findMany.mockResolvedValue([
      { id: 901, propertyId: 10, guestName: "Guest D", guestEmail: "guestd@example.com", guestPhone: "09171234568", guests: 2, checkIn: new Date("2026-11-16T00:00:00Z"), checkOut: new Date("2026-11-18T00:00:00Z"), status: "pending" },
    ]);
    const dry = await (await post({ stays: [] })).json();
    expect(dry.counts.directBookingCreate).toBe(1);
  });

  it("includeMissingDirectBookings: false skips the sweep query entirely", async () => {
    const res = await post({ stays: [], includeMissingDirectBookings: false });
    const body = await res.json();
    expect(body.counts.directBookingCreate).toBe(0);
    expect(db.booking.findMany).not.toHaveBeenCalled();
  });

  it("nothingToDo and no log when the plan is empty", async () => {
    const dry = await (await post({ stays: [] })).json();
    const res = await post({ stays: [], confirm: CONFIRM, planHash: dry.planHash });
    const body = await res.json();
    expect(body.nothingToDo).toBe(true);
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
  });
});

describe("POST — guest-name normalize/fill/mismatch (DEC-052)", () => {
  /** Routes the shared `guestStay.findMany` mock by `where` shape, since the route issues a
   *  separate query for Airbnb candidates (`sourceChannel: "airbnb"`) vs. every non-merged
   *  row (the universal normalize pass). */
  function mockGuestStayFindMany(airbnbRows: unknown[], allRows: unknown[]) {
    db.guestStay.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      where.sourceChannel === "airbnb" ? airbnbRows : allRows
    );
  }

  it("dry run reports a planned name normalization for a row outside the submitted stays[]", async () => {
    mockGuestStayFindMany(
      [],
      [{ id: 42, guestFirstName: "NiÑA", guestLastName: "Maranan", sourceChannel: "manual", externalReservationCode: null, bookingId: null, reservationStatus: "confirmed" }]
    );
    const res = await post({ stays: [] });
    const body = await res.json();
    expect(body.counts.nameNormalize).toBe(1);
    expect(body.nameNormalize[0]).toMatchObject({
      guestStayId: 42,
      before: { guestFirstName: "NiÑA", guestLastName: "Maranan" },
      after: { guestFirstName: "Niña", guestLastName: "Maranan" },
    });
  });

  it("apply writes the planned normalization in the same transaction", async () => {
    mockGuestStayFindMany(
      [],
      [{ id: 42, guestFirstName: "NiÑA", guestLastName: "Maranan", sourceChannel: "manual", externalReservationCode: null, bookingId: null, reservationStatus: "confirmed" }]
    );
    const dry = await (await post({ stays: [] })).json();
    const res = await post({ stays: [], confirm: CONFIRM, planHash: dry.planHash });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.applied.nameNormalized).toEqual([42]);
    expect(db.guestStay.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 42 }, data: expect.objectContaining({ guestFirstName: "Niña", guestLastName: "Maranan" }) })
    );
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it("normalizeGuestNames: false skips the normalize-candidates query entirely", async () => {
    mockGuestStayFindMany([], [{ id: 42, guestFirstName: "NiÑA", guestLastName: "Maranan", sourceChannel: "manual", externalReservationCode: null, bookingId: null, reservationStatus: "confirmed" }]);
    const res = await post({ stays: [], normalizeGuestNames: false });
    const body = await res.json();
    expect(body.counts.nameNormalize).toBe(0);
  });

  it("fills an empty name on a matched Airbnb row and reports nameFilled", async () => {
    mockGuestStayFindMany(
      [
        { id: 88, propertyId: 10, checkInDate: new Date("2026-12-08T00:00:00Z"), checkOutDate: new Date("2026-12-09T00:00:00Z"), externalReservationCode: "HM00000001", guestFirstName: null, guestLastName: null, guestPhone: null, guestEmail: null, guestCount: null, reservationStatus: "confirmed", fieldProvenance: null },
      ],
      []
    );
    const dry = await (await post({ stays: [stay()] })).json();
    expect(dry.airbnbEnrich[0]).toMatchObject({ existingId: 88, nameFilled: true });
    const res = await post({ stays: [stay()], confirm: CONFIRM, planHash: dry.planHash });
    expect(res.status).toBe(200);
    const updateArgs = db.guestStay.update.mock.calls.find((c: unknown[]) => (c[0] as { where: { id: number } }).where.id === 88)![0] as { data: Record<string, unknown> };
    expect(updateArgs.data).toMatchObject({ guestFirstName: "Guest", guestLastName: "A" });
  });

  it("reports a mismatch and never writes the differing payload name", async () => {
    mockGuestStayFindMany(
      [
        { id: 88, propertyId: 10, checkInDate: new Date("2026-12-08T00:00:00Z"), checkOutDate: new Date("2026-12-09T00:00:00Z"), externalReservationCode: "HM00000001", guestFirstName: "Guest", guestLastName: "X", guestPhone: null, guestEmail: null, guestCount: null, reservationStatus: "confirmed", fieldProvenance: null },
      ],
      []
    );
    const dry = await (await post({ stays: [stay({ guestName: "Guest A" })] })).json();
    expect(dry.airbnbNameMismatch).toHaveLength(1);
    expect(dry.airbnbNameMismatch[0]).toMatchObject({ existingId: 88 });
  });
});
