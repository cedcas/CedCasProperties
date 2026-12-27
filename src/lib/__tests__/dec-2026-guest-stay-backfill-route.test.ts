/**
 * /api/admin/dev/backfill-dec-2026-guest-stays — the TEMPORARY DEC-048 route. Prisma, the
 * audit log and the permission check are mocked — no DB, no network. Only synthetic guest
 * data ("Guest A", "HM00000001", ...) is used anywhere in this file.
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

import { GET, POST } from "@/app/api/admin/dev/backfill-dec-2026-guest-stays/route";

const ADMIN = { id: 1, name: "Owner", role: "admin" as const };
const MANAGER_WITH_PERM = { ok: true as const, actor: { id: 2, name: "Manager", role: "manager" as const } };
const MANAGER_NO_PERM = { ok: false as const, status: 403 as const, error: "You don't have permission to do this." };
const UNAUTH = { ok: false as const, status: 401 as const, error: "Unauthorized" };

const PROPERTY = { id: 10, slug: "example-cozy-1br" };
const CONFIRM = "APPLY-DEC-2026-GUEST-STAYS";

function stay(overrides: Record<string, unknown> = {}) {
  return {
    propertySlug: PROPERTY.slug,
    externalReservationCode: "HM00000001",
    guestFirstName: "Guest",
    guestLastName: "A",
    checkInDate: "2026-12-20",
    checkOutDate: "2026-12-22",
    guestCount: 2,
    reservationStatus: "confirmed",
    ...overrides,
  };
}

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/admin/dev/backfill-dec-2026-guest-stays", {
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

describe("GET", () => {
  it("401 when not signed in", async () => {
    permission.current = UNAUTH;
    const res = await GET();
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("405 usage hint for an authenticated admin", async () => {
    const res = await GET();
    expect(res.status).toBe(405);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.error).toMatch(/POST/);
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

  it("403 for a manager without the guestStays permission", async () => {
    permission.current = MANAGER_NO_PERM;
    const res = await post({ stays: [stay()] });
    expect(res.status).toBe(403);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("403 for a manager who DOES hold the guestStays permission — admin only", async () => {
    permission.current = MANAGER_WITH_PERM;
    const res = await post({ stays: [stay()] });
    expect(res.status).toBe(403);
    expect(db.property.findMany).not.toHaveBeenCalled();
  });

  it("400 on malformed JSON", async () => {
    const res = await POST(
      new Request("http://localhost/x", { method: "POST", body: "{not json" }) as never
    );
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

describe("POST — validation", () => {
  it("400 for an unknown propertySlug", async () => {
    const res = await post({ stays: [stay({ propertySlug: "nope" })] });
    expect(res.status).toBe(400);
  });

  it("400 for a date outside December 2026", async () => {
    const res = await post({ stays: [stay({ checkInDate: "2026-11-01", checkOutDate: "2026-11-03" })] });
    expect(res.status).toBe(400);
  });

  it("400 for a bad guestCount", async () => {
    const res = await post({ stays: [stay({ guestCount: 0 })] });
    expect(res.status).toBe(400);
  });

  it("400 for a bad reservationStatus", async () => {
    const res = await post({ stays: [stay({ reservationStatus: "pending" })] });
    expect(res.status).toBe(400);
  });

  it("400 for duplicate externalReservationCode within the request", async () => {
    const res = await post({
      stays: [stay(), stay({ checkInDate: "2026-12-05", checkOutDate: "2026-12-06" })],
    });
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
      { id: 1, propertyId: 10, checkInDate: new Date("2026-12-20T00:00:00Z"), checkOutDate: new Date("2026-12-22T00:00:00Z"), externalReservationCode: "HM00000001", guestFirstName: null, guestLastName: null, guestPhone: null, guestEmail: null, guestCount: null, reservationStatus: "confirmed", dataCompletenessStatus: "minimal", fieldProvenance: null },
      { id: 2, propertyId: 10, checkInDate: new Date("2026-12-20T00:00:00Z"), checkOutDate: new Date("2026-12-22T00:00:00Z"), externalReservationCode: "HM00000001", guestFirstName: null, guestLastName: null, guestPhone: null, guestEmail: null, guestCount: null, reservationStatus: "confirmed", dataCompletenessStatus: "minimal", fieldProvenance: null },
    ]);
    const dry = await (await post({ stays: [stay()] })).json();
    expect(dry.counts.airbnbConflict).toBe(1);

    const res = await post({ stays: [stay()], confirm: CONFIRM, planHash: dry.planHash });
    expect(res.status).toBe(409);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("409 and writes nothing when a date match already stores a different reservation code", async () => {
    db.guestStay.findMany.mockResolvedValue([
      { id: 3, propertyId: 10, checkInDate: new Date("2026-12-20T00:00:00Z"), checkOutDate: new Date("2026-12-22T00:00:00Z"), externalReservationCode: "DIFFERENTCODE", guestFirstName: null, guestLastName: null, guestPhone: null, guestEmail: null, guestCount: null, reservationStatus: "confirmed", dataCompletenessStatus: "minimal", fieldProvenance: null },
    ]);
    const dry = await (await post({ stays: [stay()] })).json();
    expect(dry.counts.airbnbConflict).toBe(1);
    expect(dry.counts.airbnbEnrich).toBe(0);

    const res = await post({ stays: [stay()], confirm: CONFIRM, planHash: dry.planHash });
    expect(res.status).toBe(409);
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.guestStay.create).not.toHaveBeenCalled();
    expect(db.guestStay.update).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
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
    expect(createArgs.data).toMatchObject({ sourceChannel: "airbnb", bookingId: null, externalCalendarEventId: null, reservationStatus: "confirmed" });

    expect(logAction).toHaveBeenCalledTimes(1);
    const logged = logAction.mock.calls[0][0];
    expect(logged.module).toBe("guestStays");
    expect(JSON.stringify(logged.metadata ?? {})).not.toMatch(/Guest(?!Stay)|HM00000001/);
    expect(logged.action).not.toMatch(/Guest(?!Stay)|HM00000001/);
  });

  it("creates a missing cancelled Airbnb stay", async () => {
    const cancelledStay = stay({ reservationStatus: "cancelled" });
    const dry = await (await post({ stays: [cancelledStay] })).json();
    await post({ stays: [cancelledStay], confirm: CONFIRM, planHash: dry.planHash });
    const createArgs = db.guestStay.create.mock.calls[0][0];
    expect(createArgs.data.reservationStatus).toBe("cancelled");
  });

  it("enriches an existing iCal-linked Airbnb row matched by dates without touching externalCalendarEventId", async () => {
    db.guestStay.findMany.mockResolvedValue([
      {
        id: 77,
        propertyId: 10,
        checkInDate: new Date("2026-12-20T00:00:00Z"),
        checkOutDate: new Date("2026-12-22T00:00:00Z"),
        externalReservationCode: null,
        guestFirstName: null,
        guestLastName: null,
        guestPhone: null,
        guestEmail: null,
        guestCount: null,
        reservationStatus: "confirmed",
        dataCompletenessStatus: "minimal",
        fieldProvenance: null,
      },
    ]);
    const dry = await (await post({ stays: [stay()] })).json();
    expect(dry.counts.airbnbEnrich).toBe(1);
    const res = await post({ stays: [stay()], confirm: CONFIRM, planHash: dry.planHash });
    expect(res.status).toBe(200);
    expect(db.guestStay.update).toHaveBeenCalledTimes(1);
    const updateArgs = db.guestStay.update.mock.calls[0][0];
    expect(updateArgs.where).toEqual({ id: 77 });
    expect(updateArgs.data).not.toHaveProperty("externalCalendarEventId");
    expect(updateArgs.data).not.toHaveProperty("checkInDate");
    const provenance = JSON.parse(updateArgs.data.fieldProvenance);
    expect(provenance.guestFirstName.verified).toBe(true);
  });

  it("enriches an existing row matched by reservation code", async () => {
    db.guestStay.findMany.mockResolvedValue([
      {
        id: 88,
        propertyId: 10,
        checkInDate: new Date("2026-01-01T00:00:00Z"),
        checkOutDate: new Date("2026-01-03T00:00:00Z"),
        externalReservationCode: "HM00000001",
        guestFirstName: null,
        guestLastName: null,
        guestPhone: null,
        guestEmail: null,
        guestCount: null,
        reservationStatus: "confirmed",
        dataCompletenessStatus: "minimal",
        fieldProvenance: null,
      },
    ]);
    const dry = await (await post({ stays: [stay()] })).json();
    expect(dry.airbnbEnrich[0].dateMismatch).toBe(true);
    const res = await post({ stays: [stay()], confirm: CONFIRM, planHash: dry.planHash });
    expect(res.status).toBe(200);
    const updateArgs = db.guestStay.update.mock.calls[0][0];
    expect(updateArgs.where).toEqual({ id: 88 });
  });

  it("idempotency: applying the same input twice plans only a skip the second time", async () => {
    let stored: Record<string, unknown> | null = null;
    db.guestStay.findMany.mockImplementation(async () => (stored ? [stored] : []));
    db.guestStay.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      stored = { id: 1000, externalCalendarEventId: null, ...data };
      return { id: 1000 };
    });

    const dry1 = await (await post({ stays: [stay()] })).json();
    await post({ stays: [stay()], confirm: CONFIRM, planHash: dry1.planHash });

    const dry2 = await (await post({ stays: [stay()] })).json();
    expect(dry2.counts.airbnbCreate).toBe(0);
    expect(dry2.counts.airbnbEnrich).toBe(0);
    expect(dry2.counts.airbnbSkip).toBe(1);
  });

  it("includes the December 2026 direct HIL booking backfill via planGuestStayFromBooking", async () => {
    db.booking.findMany.mockResolvedValue([
      {
        id: 900,
        propertyId: 10,
        guestName: "Guest C",
        guestEmail: "guestc@example.com",
        guestPhone: "09171234567",
        guests: 2,
        checkIn: new Date("2026-12-10T00:00:00Z"),
        checkOut: new Date("2026-12-12T00:00:00Z"),
        status: "confirmed",
      },
    ]);
    const dry = await (await post({ stays: [] })).json();
    expect(dry.counts.directBookingCreate).toBe(1);
    const res = await post({ stays: [], confirm: CONFIRM, planHash: dry.planHash });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.applied.directBookingCreated).toEqual([1000]);
    const createArgs = db.guestStay.create.mock.calls[0][0];
    expect(createArgs.data.sourceChannel).toBe("hil");
    expect(createArgs.data.bookingId).toBe(900);
  });

  it("includeDirectBookings: false skips the direct-booking backfill and the Booking query entirely", async () => {
    const res = await post({ stays: [], includeDirectBookings: false });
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
