/**
 * The Users admin routes must persist the new `guestStays` AdminPermission column the same
 * way they already persist `promoCodes` etc. (UGSR Phase 3/P04, §6.1). Prisma, auth and
 * bcrypt are mocked — no DB, no network.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

const { db, auth } = vi.hoisted(() => ({
  db: {
    adminUser: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    adminPermission: { update: vi.fn(), create: vi.fn() },
  },
  auth: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("@/lib/log", () => ({ logAction: vi.fn(), getIpFromRequest: () => "203.0.113.9" }));
vi.mock("bcryptjs", () => ({ default: { hash: async () => "hashed" } }));

import { POST } from "@/app/api/admin/users/route";
import { PATCH } from "@/app/api/admin/users/[id]/route";

const ADMIN_SESSION = { user: { id: "1", name: "Owner", role: "admin" } };

beforeEach(() => {
  auth.mockReset().mockResolvedValue(ADMIN_SESSION);
  db.adminUser.findUnique.mockReset();
  db.adminUser.create.mockReset().mockResolvedValue({ id: 2, email: "m@example.com", name: "Manager", role: "manager", createdAt: new Date(), permissions: {} });
  db.adminUser.update.mockReset().mockResolvedValue({ id: 2, email: "m@example.com", name: "Manager", role: "manager", createdAt: new Date() });
  db.adminPermission.update.mockReset();
  db.adminPermission.create.mockReset();
});

const post = (body: unknown) => POST(new Request("http://localhost/api/admin/users", { method: "POST", body: JSON.stringify(body) }) as unknown as NextRequest);
const patch = (body: unknown, id = "2") =>
  PATCH(new Request(`http://localhost/api/admin/users/${id}`, { method: "PATCH", body: JSON.stringify(body) }) as unknown as NextRequest, {
    params: Promise.resolve({ id }),
  });

describe("POST /api/admin/users persists guestStays", () => {
  it("defaults guestStays to false when omitted", async () => {
    db.adminUser.findUnique.mockResolvedValue(null);
    await post({ email: "m@example.com", name: "Manager", password: "longenoughpw" });
    const permissions = db.adminUser.create.mock.calls[0][0].data.permissions.create;
    expect(permissions.guestStays).toBe(false);
  });

  it("persists guestStays: true when requested", async () => {
    db.adminUser.findUnique.mockResolvedValue(null);
    await post({ email: "m@example.com", name: "Manager", password: "longenoughpw", permissions: { guestStays: true } });
    const permissions = db.adminUser.create.mock.calls[0][0].data.permissions.create;
    expect(permissions.guestStays).toBe(true);
  });
});

describe("PATCH /api/admin/users/[id] persists guestStays", () => {
  it("updates guestStays on an existing permissions row", async () => {
    db.adminUser.findUnique.mockResolvedValue({ id: 2, role: "manager", email: "m@example.com", permissions: { id: 1 } });
    await patch({ permissions: { guestStays: true } });
    expect(db.adminPermission.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ guestStays: true }) }));
  });

  it("creates a permissions row with guestStays when none existed yet", async () => {
    db.adminUser.findUnique.mockResolvedValue({ id: 2, role: "manager", email: "m@example.com", permissions: null });
    await patch({ permissions: { guestStays: true } });
    expect(db.adminPermission.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ guestStays: true, adminUserId: 2 }) }));
  });
});
