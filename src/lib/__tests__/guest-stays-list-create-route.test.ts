/**
 * /api/admin/guest-stays — GET (list) and POST (create manual stay). Prisma, the audit log
 * and the permission check are mocked — no DB, no network, same posture as
 * booking-requests.test.ts. Only synthetic guest data is used anywhere in this file.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { db, logAction, permission } = vi.hoisted(() => ({
  db: {
    guestStay: { findMany: vi.fn(), create: vi.fn() },
    property: { findUnique: vi.fn() },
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
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { GET, POST } from "@/app/api/admin/guest-stays/route";

const ADMIN = { id: 1, name: "Owner", role: "admin" as const };
const MANAGER_NO_PERM = { ok: false, status: 403 as const, error: "You don't have permission to do this." };
const UNAUTH = { ok: false, status: 401 as const, error: "Unauthorized" };

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    publicId: "pub1",
    propertyId: 10,
    property: { slug: "cozy-1-bedroom", name: "Cozy 1BR" },
    sourceChannel: "hil",
    guestFirstName: "Guest",
    guestLastName: "A",
    checkInDate: new Date("2026-12-25T00:00:00Z"),
    checkOutDate: new Date("2026-12-27T00:00:00Z"),
    actualCheckInAt: null,
    actualCheckOutAt: null,
    reservationStatus: "confirmed",
    needsReviewReason: null,
    mergedIntoStayId: null,
    dataCompletenessStatus: "complete",
    lockAssignmentStatus: "unassigned",
    createdAt: new Date(),
    ...overrides,
  };
}

const get = (url = "http://localhost/api/admin/guest-stays") => GET(new Request(url) as never);
const post = (body: unknown) =>
  POST(new Request("http://localhost/api/admin/guest-stays", { method: "POST", body: JSON.stringify(body) }) as never);

beforeEach(() => {
  permission.current = { ok: true, actor: ADMIN };
  db.guestStay.findMany.mockReset().mockResolvedValue([]);
  db.guestStay.create.mockReset();
  db.property.findUnique.mockReset();
  logAction.mockReset();
});

describe("GET /api/admin/guest-stays", () => {
  it("401 when not signed in", async () => {
    permission.current = UNAUTH;
    expect((await get()).status).toBe(401);
    expect(db.guestStay.findMany).not.toHaveBeenCalled();
  });

  it("403 for a manager without the guestStays permission", async () => {
    permission.current = MANAGER_NO_PERM;
    expect((await get()).status).toBe(403);
    expect(db.guestStay.findMany).not.toHaveBeenCalled();
  });

  it("200 for admin, with the public list shape — never phone/email/credential", async () => {
    db.guestStay.findMany.mockResolvedValue([row()]);
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.stays).toHaveLength(1);
    const stay = body.stays[0];
    expect(stay.guestName).toBe("Guest A");
    expect(stay).not.toHaveProperty("guestPhone");
    expect(stay).not.toHaveProperty("guestEmail");
    expect(stay).not.toHaveProperty("credential");
    expect(stay).not.toHaveProperty("credentialRef");
  });

  it("rejects an unknown view/house with 400", async () => {
    expect((await get("http://localhost/api/admin/guest-stays?view=bogus")).status).toBe(400);
    expect((await get("http://localhost/api/admin/guest-stays?house=B99")).status).toBe(400);
  });

  it("excludes merged-away rows from the default (no-view) list", async () => {
    db.guestStay.findMany.mockResolvedValue([row({ id: 1 }), row({ id: 2, mergedIntoStayId: 1, reservationStatus: "cancelled" })]);
    const body = await (await get()).json();
    expect(body.stays.map((s: { id: number }) => s.id)).toEqual([1]);
    expect(body.total).toBe(1);
  });

  it("house filter narrows to the requested house's listings", async () => {
    db.guestStay.findMany.mockResolvedValue([
      row({ id: 1, property: { slug: "cozy-1-bedroom", name: "Cozy 1BR" } }), // B34
      row({ id: 2, property: { slug: "mickey-in-lipa--family-staycation--sleeps-7", name: "Mickey" } }), // B38
    ]);
    const body = await (await get("http://localhost/api/admin/guest-stays?house=B34")).json();
    expect(body.stays.map((s: { id: number }) => s.id)).toEqual([1]);
  });

  it("returns per-view counts for the tab badges", async () => {
    db.guestStay.findMany.mockResolvedValue([row({ reservationStatus: "needs_review" })]);
    const body = await (await get()).json();
    expect(body.counts.needs_review).toBe(1);
    expect(body.counts.cancelled_stays).toBe(0);
  });
});

describe("POST /api/admin/guest-stays — create manual stay", () => {
  it("401/403 before touching the database", async () => {
    permission.current = UNAUTH;
    expect((await post({ propertyId: 1, checkInDate: "2026-12-20", checkOutDate: "2026-12-22" })).status).toBe(401);
    permission.current = MANAGER_NO_PERM;
    expect((await post({ propertyId: 1, checkInDate: "2026-12-20", checkOutDate: "2026-12-22" })).status).toBe(403);
    expect(db.property.findUnique).not.toHaveBeenCalled();
  });

  it("404 when the property doesn't exist", async () => {
    db.property.findUnique.mockResolvedValue(null);
    const res = await post({ propertyId: 999, checkInDate: "2026-12-20", checkOutDate: "2026-12-22" });
    expect(res.status).toBe(404);
  });

  it("creates a manual stay with both source FKs null, never touching Booking/AvailabilityBlock/ExternalCalendarEvent", async () => {
    db.property.findUnique.mockResolvedValue({ id: 1, name: "Cozy 1BR" });
    db.guestStay.findMany.mockResolvedValue([]); // no overlap candidates
    db.guestStay.create.mockResolvedValue({ id: 55, publicId: "pub55" });

    const res = await post({ propertyId: 1, checkInDate: "2026-12-20", checkOutDate: "2026-12-22", guestFirstName: "Guest" });
    expect(res.status).toBe(201);
    const createArgs = db.guestStay.create.mock.calls[0][0];
    expect(createArgs.data).toMatchObject({ sourceChannel: "manual", bookingId: null, externalCalendarEventId: null, reservationStatus: "confirmed" });
    expect(logAction).toHaveBeenCalledTimes(1);
    const logged = logAction.mock.calls[0][0];
    expect(logged.module).toBe("guestStays");
    expect(JSON.stringify(logged.metadata ?? {})).not.toMatch(/Guest/); // no PII in the audit log
  });

  it("validation errors return 400 (e.g. checkout before checkin)", async () => {
    db.property.findUnique.mockResolvedValue({ id: 1, name: "Cozy 1BR" });
    db.guestStay.findMany.mockResolvedValue([]);
    const res = await post({ propertyId: 1, checkInDate: "2026-12-22", checkOutDate: "2026-12-20" });
    expect(res.status).toBe(400);
    expect(db.guestStay.create).not.toHaveBeenCalled();
  });

  it("an overlap with an existing stay is flagged needs_review, never auto-merged", async () => {
    db.property.findUnique.mockResolvedValue({ id: 1, name: "Cozy 1BR" });
    db.guestStay.findMany.mockResolvedValue([{ checkInDate: new Date("2026-12-19T00:00:00Z"), checkOutDate: new Date("2026-12-21T00:00:00Z") }]);
    db.guestStay.create.mockResolvedValue({ id: 56, publicId: "pub56" });

    await post({ propertyId: 1, checkInDate: "2026-12-20", checkOutDate: "2026-12-22" });
    const createArgs = db.guestStay.create.mock.calls[0][0];
    expect(createArgs.data.reservationStatus).toBe("needs_review");
    expect(createArgs.data.mergedIntoStayId).toBeUndefined(); // never set on create — no auto-merge
  });
});
