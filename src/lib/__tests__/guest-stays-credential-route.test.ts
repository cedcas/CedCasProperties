/**
 * /api/admin/guest-stays/[id]/credential — POST (assign) and DELETE (revoke). Prisma, the
 * audit log and the permission check are mocked — no DB, no network. Only synthetic guest
 * data is used anywhere in this file; credentialRef values here are deliberately fake and
 * never a real PIN.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

const { db, logAction, permission } = vi.hoisted(() => ({
  db: {
    guestStay: { findUnique: vi.fn(), update: vi.fn() },
    guestStayAccessCredential: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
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

import { POST, DELETE } from "@/app/api/admin/guest-stays/[id]/credential/route";

const ADMIN = { id: 1, name: "Owner", role: "admin" as const };
const MANAGER_NO_PERM = { ok: false, status: 403 as const, error: "You don't have permission to do this." };
const UNAUTH = { ok: false, status: 401 as const, error: "Unauthorized" };

const FUTURE_CHECKOUT = new Date("2099-01-03T00:00:00Z");

function confirmedStay(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    reservationStatus: "confirmed",
    mergedIntoStayId: null,
    checkOutDate: FUTURE_CHECKOUT,
    actualCheckOutAt: null,
    guestPhone: "+639171234567",
    ...overrides,
  };
}

const params = (id = "7") => Promise.resolve({ id });
const post = (body: unknown, id = "7") =>
  POST(new Request(`http://localhost/api/admin/guest-stays/${id}/credential`, { method: "POST", body: JSON.stringify(body) }) as unknown as NextRequest, {
    params: params(id),
  });
const del = (id = "7") =>
  DELETE(new Request(`http://localhost/api/admin/guest-stays/${id}/credential`, { method: "DELETE" }) as unknown as NextRequest, { params: params(id) });

beforeEach(() => {
  permission.current = { ok: true, actor: ADMIN };
  db.guestStay.findUnique.mockReset();
  db.guestStay.update.mockReset();
  db.guestStayAccessCredential.findUnique.mockReset();
  db.guestStayAccessCredential.upsert.mockReset();
  db.guestStayAccessCredential.update.mockReset();
  logAction.mockReset();
});

describe("POST /api/admin/guest-stays/[id]/credential", () => {
  it("401/403 before touching the database", async () => {
    permission.current = UNAUTH;
    expect((await post({ credentialRef: "method:guest_phone_last4" })).status).toBe(401);
    permission.current = MANAGER_NO_PERM;
    expect((await post({ credentialRef: "method:guest_phone_last4" })).status).toBe(403);
    expect(db.guestStay.findUnique).not.toHaveBeenCalled();
  });

  it("assigns a valid reference and logs it without ever including the ref itself", async () => {
    db.guestStay.findUnique.mockResolvedValue(confirmedStay());
    const res = await post({ credentialRef: "method:guest_phone_last4" });
    expect(res.status).toBe(200);
    expect(db.guestStayAccessCredential.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { guestStayId: 7 }, create: expect.objectContaining({ credentialRef: "method:guest_phone_last4", status: "assigned" }) })
    );
    expect(logAction).toHaveBeenCalledTimes(1);
    const logged = logAction.mock.calls[0][0];
    expect(JSON.stringify(logged)).not.toContain("method:guest_phone_last4");
    expect(JSON.stringify(logged)).not.toContain("639171234567");
  });

  it("rejects an all-digit (PIN-like) reference, never writing it", async () => {
    db.guestStay.findUnique.mockResolvedValue(confirmedStay());
    const res = await post({ credentialRef: "1234" });
    expect(res.status).toBe(400);
    expect(db.guestStayAccessCredential.upsert).not.toHaveBeenCalled();
  });

  it("rejects a reference containing the guest's own phone digits", async () => {
    db.guestStay.findUnique.mockResolvedValue(confirmedStay({ guestPhone: "+639171234567" }));
    const res = await post({ credentialRef: "code-4567" });
    expect(res.status).toBe(400);
  });

  it("rejects assignment to a non-confirmed stay", async () => {
    db.guestStay.findUnique.mockResolvedValue(confirmedStay({ reservationStatus: "needs_review" }));
    expect((await post({ credentialRef: "vendor-ref-1" })).status).toBe(400);
  });

  it("rejects assignment to a merged-away stay", async () => {
    db.guestStay.findUnique.mockResolvedValue(confirmedStay({ mergedIntoStayId: 1 }));
    expect((await post({ credentialRef: "vendor-ref-1" })).status).toBe(400);
  });

  it("rejects assignment past checkout + grace period", async () => {
    db.guestStay.findUnique.mockResolvedValue(confirmedStay({ checkOutDate: new Date("2020-01-01T00:00:00Z") }));
    expect((await post({ credentialRef: "vendor-ref-1" })).status).toBe(400);
  });

  it("rejects assignment after an actual checkout was recorded", async () => {
    db.guestStay.findUnique.mockResolvedValue(confirmedStay({ actualCheckOutAt: new Date("2026-01-01T00:00:00Z") }));
    expect((await post({ credentialRef: "vendor-ref-1" })).status).toBe(400);
  });

  it("404 for a missing stay", async () => {
    db.guestStay.findUnique.mockResolvedValue(null);
    expect((await post({ credentialRef: "vendor-ref-1" })).status).toBe(404);
  });
});

describe("DELETE /api/admin/guest-stays/[id]/credential", () => {
  it("401/403 before touching the database", async () => {
    permission.current = UNAUTH;
    expect((await del()).status).toBe(401);
    permission.current = MANAGER_NO_PERM;
    expect((await del()).status).toBe(403);
  });

  it("revokes an active credential", async () => {
    db.guestStayAccessCredential.findUnique.mockResolvedValue({ status: "assigned" });
    const res = await del();
    expect(res.status).toBe(200);
    expect(db.guestStayAccessCredential.update).toHaveBeenCalledWith({ where: { guestStayId: 7 }, data: { status: "revoked", revokedAt: expect.any(Date) } });
    expect(db.guestStay.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { lockAssignmentStatus: "revoked" } });
    expect(logAction).toHaveBeenCalledTimes(1);
  });

  it("404 when no credential is on file", async () => {
    db.guestStayAccessCredential.findUnique.mockResolvedValue(null);
    expect((await del()).status).toBe(404);
  });

  it("400 when already revoked", async () => {
    db.guestStayAccessCredential.findUnique.mockResolvedValue({ status: "revoked" });
    expect((await del()).status).toBe(400);
  });
});
