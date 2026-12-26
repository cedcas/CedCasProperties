/**
 * Admin API-client management routes (UGSR Phase 4/P05, §7.8):
 * /api/admin/guest-stays/api-clients (GET/POST),
 * /api/admin/guest-stays/api-clients/[id]/revoke (POST),
 * /api/admin/guest-stays/api-clients/[id]/logs (GET).
 * Prisma, the audit log, and the permission check are mocked — no DB, no network. Only
 * synthetic data is used anywhere in this file.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const { db, logAction, permission } = vi.hoisted(() => ({
  db: {
    apiClient: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    apiClientProperty: { createMany: vi.fn() },
    apiAccessLog: { findMany: vi.fn() },
    property: { findMany: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: typeof db) => unknown) => fn(db)),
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

import { GET as listGet, POST as listPost } from "@/app/api/admin/guest-stays/api-clients/route";
import { POST as revokePost } from "@/app/api/admin/guest-stays/api-clients/[id]/revoke/route";
import { GET as logsGet } from "@/app/api/admin/guest-stays/api-clients/[id]/logs/route";

const ADMIN = { id: 1, name: "Owner", role: "admin" as const };
const MANAGER_NO_PERM = { ok: false, status: 403 as const, error: "You don't have permission to do this." };
const UNAUTH = { ok: false, status: 401 as const, error: "Unauthorized" };

const params = (id = "42") => Promise.resolve({ id });
const postJson = (url: string, body: unknown) =>
  new Request(url, { method: "POST", body: JSON.stringify(body) }) as unknown as NextRequest;

beforeEach(() => {
  permission.current = { ok: true, actor: ADMIN };
  db.apiClient.findMany.mockReset();
  db.apiClient.findUnique.mockReset();
  db.apiClient.update.mockReset();
  db.apiClient.create.mockReset();
  db.apiClientProperty.createMany.mockReset();
  db.apiAccessLog.findMany.mockReset();
  db.property.findMany.mockReset();
  logAction.mockReset();
});

describe("GET /api/admin/guest-stays/api-clients", () => {
  it("401/403 before touching the database", async () => {
    permission.current = UNAUTH;
    expect((await listGet()).status).toBe(401);
    permission.current = MANAGER_NO_PERM;
    expect((await listGet()).status).toBe(403);
    expect(db.apiClient.findMany).not.toHaveBeenCalled();
  });

  it("lists clients and never includes hashedSecret or secretSalt", async () => {
    db.apiClient.findMany.mockResolvedValue([
      {
        id: 1,
        name: "Lobby display",
        clientKey: "abc123",
        hashedSecret: "should-never-appear",
        secretSalt: "should-never-appear-either",
        revokedAt: null,
        createdAt: new Date("2026-12-01T00:00:00Z"),
        createdById: 1,
        properties: [{ property: { id: 5, slug: "cozy-1-bedroom", name: "Cozy 1BR" } }],
        _count: { accessLogs: 3 },
      },
    ]);
    const res = await listGet();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain("should-never-appear");
    expect(text).toContain("cozy-1-bedroom");
  });
});

describe("POST /api/admin/guest-stays/api-clients", () => {
  it("401/403 before touching the database", async () => {
    permission.current = UNAUTH;
    expect((await listPost(postJson("http://localhost/x", { name: "n", propertyIds: [1] }))).status).toBe(401);
    permission.current = MANAGER_NO_PERM;
    expect((await listPost(postJson("http://localhost/x", { name: "n", propertyIds: [1] }))).status).toBe(403);
    expect(db.property.findMany).not.toHaveBeenCalled();
  });

  it("rejects an empty name", async () => {
    const res = await listPost(postJson("http://localhost/x", { name: "  ", propertyIds: [1] }));
    expect(res.status).toBe(400);
  });

  it("rejects an empty propertyIds array", async () => {
    const res = await listPost(postJson("http://localhost/x", { name: "Lobby display", propertyIds: [] }));
    expect(res.status).toBe(400);
  });

  it("rejects an unknown property id", async () => {
    db.property.findMany.mockResolvedValue([{ id: 1 }]); // only 1 of 2 requested ids exists
    const res = await listPost(postJson("http://localhost/x", { name: "Lobby display", propertyIds: [1, 999] }));
    expect(res.status).toBe(400);
  });

  it("creates the client, returns the token ONCE, and never persists or logs the raw secret", async () => {
    db.property.findMany.mockResolvedValue([{ id: 1 }, { id: 2 }]);
    const createdClient = { id: 7, name: "Lobby display", clientKey: "generated-key", createdAt: new Date() };
    db.apiClient.create.mockResolvedValue(createdClient);

    const res = await listPost(postJson("http://localhost/x", { name: "Lobby display", propertyIds: [1, 2] }));
    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await res.json();
    expect(typeof body.token).toBe("string");
    expect(body.token.length).toBeGreaterThan(10);

    // The create() call persists hashedSecret/secretSalt, never the raw secret or token.
    const createCallArgs = db.apiClient.create.mock.calls[0][0];
    expect(createCallArgs.data).not.toHaveProperty("secret");
    expect(createCallArgs.data).not.toHaveProperty("token");
    expect(createCallArgs.data).toHaveProperty("hashedSecret");
    expect(createCallArgs.data).toHaveProperty("secretSalt");

    expect(db.apiClientProperty.createMany).toHaveBeenCalledWith({
      data: [
        { apiClientId: 7, propertyId: 1 },
        { apiClientId: 7, propertyId: 2 },
      ],
    });

    expect(logAction).toHaveBeenCalledTimes(1);
    const logged = logAction.mock.calls[0][0];
    expect(logged.module).toBe("guestStays");
    expect(JSON.stringify(logged)).not.toContain(body.token);
  });
});

describe("POST /api/admin/guest-stays/api-clients/[id]/revoke", () => {
  it("401/403 before touching the database", async () => {
    permission.current = UNAUTH;
    expect((await revokePost(postJson("http://localhost/x", {}), { params: params() })).status).toBe(401);
    permission.current = MANAGER_NO_PERM;
    expect((await revokePost(postJson("http://localhost/x", {}), { params: params() })).status).toBe(403);
    expect(db.apiClient.findUnique).not.toHaveBeenCalled();
  });

  it("404 for a missing client", async () => {
    db.apiClient.findUnique.mockResolvedValue(null);
    const res = await revokePost(postJson("http://localhost/x", {}), { params: params() });
    expect(res.status).toBe(404);
  });

  it("revokes an active client and writes one AdminLog row", async () => {
    db.apiClient.findUnique.mockResolvedValue({ id: 42, name: "Lobby display", revokedAt: null });
    const res = await revokePost(postJson("http://localhost/x", {}), { params: params() });
    expect(res.status).toBe(200);
    expect(db.apiClient.update).toHaveBeenCalledWith({ where: { id: 42 }, data: { revokedAt: expect.any(Date) } });
    expect(logAction).toHaveBeenCalledTimes(1);
    expect(logAction.mock.calls[0][0].module).toBe("guestStays");
  });

  it("409 when already revoked — idempotent, never a second AdminLog row", async () => {
    db.apiClient.findUnique.mockResolvedValue({ id: 42, name: "Lobby display", revokedAt: new Date("2026-01-01T00:00:00Z") });
    const res = await revokePost(postJson("http://localhost/x", {}), { params: params() });
    expect(res.status).toBe(409);
    expect(db.apiClient.update).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/guest-stays/api-clients/[id]/logs", () => {
  it("401/403 before touching the database", async () => {
    permission.current = UNAUTH;
    expect((await logsGet(postJson("http://localhost/x", {}), { params: params() })).status).toBe(401);
    permission.current = MANAGER_NO_PERM;
    expect((await logsGet(postJson("http://localhost/x", {}), { params: params() })).status).toBe(403);
  });

  it("404 for a missing client", async () => {
    db.apiClient.findUnique.mockResolvedValue(null);
    const res = await logsGet(postJson("http://localhost/x", {}), { params: params() });
    expect(res.status).toBe(404);
  });

  it("returns a read-only tail with resolved property slugs, never a raw IP", async () => {
    db.apiClient.findUnique.mockResolvedValue({ id: 42 });
    db.apiAccessLog.findMany.mockResolvedValue([
      { id: 1, propertyId: 5, outcome: "ok", createdAt: new Date("2026-12-26T01:00:00Z") },
      { id: 2, propertyId: null, outcome: "forbidden_property", createdAt: new Date("2026-12-26T00:00:00Z") },
    ]);
    db.property.findMany.mockResolvedValue([{ id: 5, slug: "cozy-1-bedroom" }]);
    const res = await logsGet(postJson("http://localhost/x", {}), { params: params() });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.logs).toEqual([
      { id: 1, propertySlug: "cozy-1-bedroom", outcome: "ok", createdAt: expect.any(String) },
      { id: 2, propertySlug: null, outcome: "forbidden_property", createdAt: expect.any(String) },
    ]);
    expect(JSON.stringify(body)).not.toMatch(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/); // no raw IPv4
  });
});
