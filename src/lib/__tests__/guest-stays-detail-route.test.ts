/**
 * /api/admin/guest-stays/[id] — GET (detail) and PATCH (updateDetails/welcomeMessage/
 * actualTimes/resolve/merge). Prisma, the audit log and the permission check are mocked —
 * no DB, no network. Only synthetic guest data is used anywhere in this file.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

const { db, logAction, permission } = vi.hoisted(() => ({
  db: {
    guestStay: { findUnique: vi.fn(), update: vi.fn() },
    guestStayAccessCredential: { findUnique: vi.fn(), update: vi.fn() },
    externalCalendarSyncState: { findUnique: vi.fn() },
    $transaction: vi.fn(async (arg: unknown) => {
      if (typeof arg === "function") return (arg as (tx: typeof db) => unknown)(db);
      return Promise.all(arg as Promise<unknown>[]);
    }),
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

import { GET, PATCH } from "@/app/api/admin/guest-stays/[id]/route";

const ADMIN = { id: 1, name: "Owner", role: "admin" as const };
const MANAGER_NO_PERM = { ok: false, status: 403 as const, error: "You don't have permission to do this." };
const UNAUTH = { ok: false, status: 401 as const, error: "Unauthorized" };

function baseStay(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    publicId: "pub7",
    propertyId: 10,
    property: { slug: "cozy-1-bedroom", name: "Cozy 1BR" },
    sourceChannel: "airbnb",
    bookingId: null,
    externalCalendarEventId: 99,
    guestFirstName: null,
    guestLastName: null,
    guestPhone: null,
    guestEmail: null,
    guestCount: null,
    checkInDate: new Date("2026-12-20T00:00:00Z"),
    checkOutDate: new Date("2026-12-23T00:00:00Z"),
    actualCheckInAt: null,
    actualCheckOutAt: null,
    reservationStatus: "needs_review",
    needsReviewReason: "Unrecognized calendar event summary — needs manual classification",
    externalReservationCode: null,
    welcomeMessage: null,
    lockAssignmentStatus: "unassigned",
    dataCompletenessStatus: "minimal",
    fieldProvenance: null,
    lastSyncedFromSourceAt: null,
    mergedIntoStayId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    accessCredential: null,
    ...overrides,
  };
}

const params = (id = "7") => Promise.resolve({ id });
const get = (id = "7") => GET(new Request(`http://localhost/api/admin/guest-stays/${id}`) as unknown as NextRequest, { params: params(id) });
const patch = (body: unknown, id = "7") =>
  PATCH(new Request(`http://localhost/api/admin/guest-stays/${id}`, { method: "PATCH", body: JSON.stringify(body) }) as unknown as NextRequest, {
    params: params(id),
  });

beforeEach(() => {
  permission.current = { ok: true, actor: ADMIN };
  db.guestStay.findUnique.mockReset();
  db.guestStay.update.mockReset().mockResolvedValue({});
  db.guestStayAccessCredential.findUnique.mockReset().mockResolvedValue(null);
  db.guestStayAccessCredential.update.mockReset();
  db.externalCalendarSyncState.findUnique.mockReset().mockResolvedValue(null);
  logAction.mockReset();
});

describe("GET /api/admin/guest-stays/[id]", () => {
  it("401/403 before querying the database", async () => {
    permission.current = UNAUTH;
    expect((await get()).status).toBe(401);
    permission.current = MANAGER_NO_PERM;
    expect((await get()).status).toBe(403);
    expect(db.guestStay.findUnique).not.toHaveBeenCalled();
  });

  it("404 for a missing stay", async () => {
    db.guestStay.findUnique.mockResolvedValue(null);
    expect((await get()).status).toBe(404);
  });

  it("200 with provenance parsed and no credentialRef anywhere in the response", async () => {
    db.guestStay.findUnique.mockResolvedValue(
      baseStay({
        checkInDate: new Date("2099-01-01T00:00:00Z"), // safely in the future so the credential isn't expired
        checkOutDate: new Date("2099-01-03T00:00:00Z"),
        fieldProvenance: JSON.stringify({ guestFirstName: { source: "manual", verified: true } }),
        accessCredential: { provider: "manual", credentialRef: "method:guest_phone_last4", status: "assigned", assignedAt: new Date(), revokedAt: null },
      })
    );
    const body = await (await get()).json();
    expect(body.stay.fieldProvenance.guestFirstName.verified).toBe(true);
    expect(body.stay.credential).toMatchObject({ provider: "manual", status: "assigned", methodLabel: "guest phone last four" });
    expect(JSON.stringify(body)).not.toContain("method:guest_phone_last4");
  });
});

describe("PATCH /api/admin/guest-stays/[id] — updateDetails", () => {
  it("403 for a manager without permission, no write attempted", async () => {
    permission.current = MANAGER_NO_PERM;
    expect((await patch({ action: "updateDetails", guestFirstName: "Guest" })).status).toBe(403);
    expect(db.guestStay.update).not.toHaveBeenCalled();
  });

  it("404 for a missing stay", async () => {
    db.guestStay.findUnique.mockResolvedValue(null);
    expect((await patch({ action: "updateDetails", guestFirstName: "Guest" })).status).toBe(404);
  });

  it("merges admin-verified provenance and writes exactly one AdminLog row with no PII in metadata", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    const res = await patch({ action: "updateDetails", guestFirstName: "Guest", guestPhone: "+639170000000" });
    expect(res.status).toBe(200);
    const data = db.guestStay.update.mock.calls[0][0].data;
    expect(data.guestFirstName).toBe("Guest");
    expect(JSON.parse(data.fieldProvenance).guestFirstName).toMatchObject({ source: "manual", verified: true, verifiedBy: 1 });
    expect(logAction).toHaveBeenCalledTimes(1);
    expect(logAction.mock.calls[0][0].module).toBe("guestStays");
    expect(JSON.stringify(logAction.mock.calls[0][0].metadata ?? {})).not.toMatch(/Guest|639170000000/);
  });

  it("a client-supplied fieldProvenance in the body is ignored, never trusted", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    await patch({ action: "updateDetails", guestFirstName: "Guest", fieldProvenance: '{"guestFirstName":{"source":"manual","verified":true,"verifiedBy":999}}' });
    const data = db.guestStay.update.mock.calls[0][0].data;
    expect(JSON.parse(data.fieldProvenance).guestFirstName.verifiedBy).toBe(1); // the real actor, not 999
  });
});

describe("PATCH /api/admin/guest-stays/[id] — welcomeMessage / actualTimes", () => {
  it("saves a welcome message and logs it", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    const res = await patch({ action: "welcomeMessage", welcomeMessage: "Welcome!" });
    expect(res.status).toBe(200);
    expect(db.guestStay.update.mock.calls[0][0].data).toEqual({ welcomeMessage: "Welcome!" });
    expect(logAction).toHaveBeenCalledTimes(1);
  });

  it("records actual check-in/check-out", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    const res = await patch({ action: "actualTimes", actualCheckInAt: "2026-12-20T14:00:00Z" });
    expect(res.status).toBe(200);
    expect(db.guestStay.update.mock.calls[0][0].data.actualCheckInAt).toBeInstanceOf(Date);
  });

  it("rejects an invalid date", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    const res = await patch({ action: "actualTimes", actualCheckInAt: "not-a-date" });
    expect(res.status).toBe(400);
  });
});

describe("PATCH /api/admin/guest-stays/[id] — resolve", () => {
  it("resolves to confirmed and exactly one AdminLog row is written", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    const res = await patch({ action: "resolve", resolution: "confirmed" });
    expect(res.status).toBe(200);
    expect(db.guestStay.update).toHaveBeenCalledTimes(1);
    expect(db.guestStay.update.mock.calls[0][0].data.reservationStatus).toBe("confirmed");
    expect(logAction).toHaveBeenCalledTimes(1);
  });

  it("resolving to cancelled also revokes an active credential in the same transaction", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    db.guestStayAccessCredential.findUnique.mockResolvedValue({ status: "assigned" });
    const res = await patch({ action: "resolve", resolution: "cancelled" });
    expect(res.status).toBe(200);
    expect(db.guestStayAccessCredential.update).toHaveBeenCalledWith({ where: { guestStayId: 7 }, data: { status: "revoked", revokedAt: expect.any(Date) } });
  });

  it("rejects resolving a HIL-channel stay", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay({ sourceChannel: "hil" }));
    const res = await patch({ action: "resolve", resolution: "confirmed" });
    expect(res.status).toBe(400);
  });

  it("rejects an invalid resolution value", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    expect((await patch({ action: "resolve", resolution: "maybe" })).status).toBe(400);
  });
});

describe("PATCH /api/admin/guest-stays/[id] — merge", () => {
  it("soft-cancels the duplicate and points mergedIntoStayId at the survivor, never deleting", async () => {
    db.guestStay.findUnique.mockImplementation(({ where }: { where: { id: number } }) =>
      where.id === 7 ? baseStay() : { id: 20, mergedIntoStayId: null }
    );
    const res = await patch({ action: "merge", survivorId: 20 });
    expect(res.status).toBe(200);
    const data = db.guestStay.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ reservationStatus: "cancelled", mergedIntoStayId: 20 });
    expect(logAction.mock.calls[0][0].metadata).toEqual({ survivorId: 20 });
  });

  it("rejects self-merge", async () => {
    db.guestStay.findUnique.mockImplementation(({ where }: { where: { id: number } }) => (where.id === 7 ? baseStay() : { id: 7, mergedIntoStayId: null }));
    expect((await patch({ action: "merge", survivorId: 7 })).status).toBe(400);
  });

  it("rejects merging into a survivor that doesn't exist", async () => {
    db.guestStay.findUnique.mockImplementation(({ where }: { where: { id: number } }) => (where.id === 7 ? baseStay() : null));
    expect((await patch({ action: "merge", survivorId: 404 })).status).toBe(404);
  });

  it("rejects merging a stay that's already merged away", async () => {
    db.guestStay.findUnique.mockImplementation(({ where }: { where: { id: number } }) =>
      where.id === 7 ? baseStay({ mergedIntoStayId: 1 }) : { id: 20, mergedIntoStayId: null }
    );
    expect((await patch({ action: "merge", survivorId: 20 })).status).toBe(400);
  });

  it("revokes the duplicate's active credential on merge", async () => {
    db.guestStay.findUnique.mockImplementation(({ where }: { where: { id: number } }) =>
      where.id === 7 ? baseStay() : { id: 20, mergedIntoStayId: null }
    );
    db.guestStayAccessCredential.findUnique.mockResolvedValue({ status: "assigned" });
    await patch({ action: "merge", survivorId: 20 });
    expect(db.guestStayAccessCredential.update).toHaveBeenCalled();
  });
});

describe("PATCH /api/admin/guest-stays/[id] — unknown action", () => {
  it("400s cleanly", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    expect((await patch({ action: "bogus" })).status).toBe(400);
  });
});
