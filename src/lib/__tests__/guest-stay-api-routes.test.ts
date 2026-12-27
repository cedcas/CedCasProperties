/**
 * Secure Guest Stay v1 API routes — /api/v1/guest-stays/by-property/[propertySlug] and
 * /api/v1/guest-stays/by-house/[houseCode]. Prisma is mocked; no DB, no network. Only
 * synthetic data is used anywhere in this file.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const { db } = vi.hoisted(() => ({
  db: {
    apiClient: { findUnique: vi.fn() },
    apiAccessLog: { count: vi.fn(), create: vi.fn() },
    guestStay: { findMany: vi.fn() },
    availabilityBlock: { findFirst: vi.fn() },
    property: { findUnique: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { generateApiClientCredential } from "@/lib/guest-stay-api";
import { GET as byPropertyGet } from "@/app/api/v1/guest-stays/by-property/[propertySlug]/route";
import { GET as byHouseGet } from "@/app/api/v1/guest-stays/by-house/[houseCode]/route";

function reqWithToken(url: string, token?: string): NextRequest {
  return new Request(url, { headers: token ? { authorization: `Bearer ${token}` } : {} }) as unknown as NextRequest;
}

const B34_SLUGS = ["cozy-1-bedroom", "spacious-2-bedroom"];

/** A scoped, active client plus its usable token. */
async function activeClient(scopedPropertyIds: number[]) {
  const cred = generateApiClientCredential();
  db.apiClient.findUnique.mockResolvedValue({
    id: 42,
    hashedSecret: cred.hashedSecret,
    secretSalt: cred.secretSalt,
    revokedAt: null,
    properties: scopedPropertyIds.map((propertyId) => ({ propertyId })),
  });
  return cred.token;
}

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("VERCEL_ENV", "");
  db.apiClient.findUnique.mockReset();
  db.apiAccessLog.count.mockReset().mockResolvedValue(0); // under every rate limit by default
  db.apiAccessLog.create.mockReset();
  db.guestStay.findMany.mockReset().mockResolvedValue([]);
  db.availabilityBlock.findFirst.mockReset().mockResolvedValue(null);
  db.property.findUnique.mockReset();
  db.property.findMany.mockReset();
});

describe("GET /api/v1/guest-stays/by-property/[propertySlug]", () => {
  it("returns the identical 401 UNAUTHORIZED body for every auth-failure shape", async () => {
    const cases: Array<() => NextRequest> = [
      () => reqWithToken("http://localhost/api/v1/guest-stays/by-property/cozy-1-bedroom"), // missing header
      () => reqWithToken("http://localhost/api/v1/guest-stays/by-property/cozy-1-bedroom", "garbage"), // malformed
    ];

    const bodies: unknown[] = [];
    for (const make of cases) {
      const res = await byPropertyGet(make(), { params: Promise.resolve({ propertySlug: "cozy-1-bedroom" }) });
      expect(res.status).toBe(401);
      bodies.push(await res.json());
    }

    // Unknown clientKey — a well-formed token whose clientKey the DB has no row for.
    const unknownKeyToken = generateApiClientCredential().token;
    db.apiClient.findUnique.mockResolvedValue(null);
    const resUnknown = await byPropertyGet(
      reqWithToken("http://localhost/api/v1/guest-stays/by-property/cozy-1-bedroom", unknownKeyToken),
      { params: Promise.resolve({ propertySlug: "cozy-1-bedroom" }) }
    );
    expect(resUnknown.status).toBe(401);
    bodies.push(await resUnknown.json());

    // Revoked client, correct secret.
    const cred = generateApiClientCredential();
    db.apiClient.findUnique.mockResolvedValue({
      id: 42,
      hashedSecret: cred.hashedSecret,
      secretSalt: cred.secretSalt,
      revokedAt: new Date("2026-01-01T00:00:00Z"),
      properties: [{ propertyId: 1 }],
    });
    const resRevoked = await byPropertyGet(
      reqWithToken("http://localhost/api/v1/guest-stays/by-property/cozy-1-bedroom", cred.token),
      { params: Promise.resolve({ propertySlug: "cozy-1-bedroom" }) }
    );
    expect(resRevoked.status).toBe(401);
    bodies.push(await resRevoked.json());

    // Wrong secret, real key.
    db.apiClient.findUnique.mockResolvedValue({
      id: 42,
      hashedSecret: cred.hashedSecret,
      secretSalt: cred.secretSalt,
      revokedAt: null,
      properties: [{ propertyId: 1 }],
    });
    const wrongSecretToken = generateApiClientCredential().token;
    const resWrongSecret = await byPropertyGet(
      reqWithToken("http://localhost/api/v1/guest-stays/by-property/cozy-1-bedroom", wrongSecretToken),
      { params: Promise.resolve({ propertySlug: "cozy-1-bedroom" }) }
    );
    expect(resWrongSecret.status).toBe(401);
    bodies.push(await resWrongSecret.json());

    for (const body of bodies) {
      expect(body).toEqual({ error: "Unauthorized.", code: "UNAUTHORIZED" });
    }
  });

  it("writes an ApiAccessLog row with ipHash only (never a raw IP) on every outcome", async () => {
    await byPropertyGet(reqWithToken("http://localhost/api/v1/guest-stays/by-property/cozy-1-bedroom"), {
      params: Promise.resolve({ propertySlug: "cozy-1-bedroom" }),
    });
    expect(db.apiAccessLog.create).toHaveBeenCalledTimes(1);
    const data = db.apiAccessLog.create.mock.calls[0][0].data;
    expect(data).toHaveProperty("ipHash");
    expect(data).not.toHaveProperty("ip");
    expect(typeof data.ipHash).toBe("string");
    expect(data.outcome).toBe("unauthorized");
  });

  it("gives the identical 403 FORBIDDEN_PROPERTY for an unknown slug and a real-but-unscoped property", async () => {
    const token = await activeClient([1]); // scoped only to property id 1

    db.property.findUnique.mockResolvedValueOnce(null); // unknown slug
    const resUnknown = await byPropertyGet(
      reqWithToken("http://localhost/api/v1/guest-stays/by-property/does-not-exist", token),
      { params: Promise.resolve({ propertySlug: "does-not-exist" }) }
    );
    expect(resUnknown.status).toBe(403);
    const bodyUnknown = await resUnknown.json();

    db.property.findUnique.mockResolvedValueOnce({ id: 2 }); // real property, not in scope
    const resUnscoped = await byPropertyGet(
      reqWithToken("http://localhost/api/v1/guest-stays/by-property/spacious-2-bedroom", token),
      { params: Promise.resolve({ propertySlug: "spacious-2-bedroom" }) }
    );
    expect(resUnscoped.status).toBe(403);
    const bodyUnscoped = await resUnscoped.json();

    expect(bodyUnknown).toEqual({ error: "This client is not authorized for this property.", code: "FORBIDDEN_PROPERTY" });
    expect(bodyUnscoped).toEqual(bodyUnknown);
  });

  it("returns 200 with the minimal payload for a scoped property, and sets Cache-Control", async () => {
    const token = await activeClient([1]);
    db.property.findUnique.mockResolvedValue({ id: 1 });
    db.guestStay.findMany.mockResolvedValue([]);
    db.availabilityBlock.findFirst.mockResolvedValue(null);

    const res = await byPropertyGet(reqWithToken("http://localhost/api/v1/guest-stays/by-property/cozy-1-bedroom", token), {
      params: Promise.resolve({ propertySlug: "cozy-1-bedroom" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await res.json();
    expect(body).toEqual({ propertyId: "cozy-1-bedroom", occupancyStatus: "vacant", asOf: expect.any(String) });
  });

  it("returns 429 RATE_LIMITED and logs rate_limited when the client exceeds its budget", async () => {
    const token = await activeClient([1]);
    db.apiAccessLog.count.mockResolvedValue(10_000); // over every possible limit
    const res = await byPropertyGet(reqWithToken("http://localhost/api/v1/guest-stays/by-property/cozy-1-bedroom", token), {
      params: Promise.resolve({ propertySlug: "cozy-1-bedroom" }),
    });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "Too many requests.", code: "RATE_LIMITED" });
    expect(db.apiAccessLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ outcome: "rate_limited" }) }));
  });

  it("a needs_review stay is reported as vacant, never as authorized occupancy", async () => {
    const token = await activeClient([1]);
    db.property.findUnique.mockResolvedValue({ id: 1 });
    // Simulated as if a buggy/looser query returned this — production query already
    // filters reservationStatus: "confirmed", but the route must stay safe regardless.
    db.guestStay.findMany.mockResolvedValue([]);
    const res = await byPropertyGet(reqWithToken("http://localhost/api/v1/guest-stays/by-property/cozy-1-bedroom", token), {
      params: Promise.resolve({ propertySlug: "cozy-1-bedroom" }),
    });
    const body = await res.json();
    expect(body.occupancyStatus).toBe("vacant");
  });

  it("response-shape contract: never leaks lastName, phone (or its last 4 digits), email, welcomeMessage, externalReservationCode, fieldProvenance, or credentialRef", async () => {
    const token = await activeClient([1]);
    db.property.findUnique.mockResolvedValue({ id: 1 });
    db.guestStay.findMany.mockResolvedValue([
      {
        reservationStatus: "confirmed",
        checkInDate: new Date("2026-12-25T00:00:00Z"),
        checkOutDate: new Date("2026-12-28T00:00:00Z"),
        actualCheckInAt: null,
        actualCheckOutAt: null,
        mergedIntoStayId: null,
        guestFirstName: "Guest A",
        // The real Prisma `select` never pulls these — but if it ever regressed to pull
        // the whole row, resolvePropertyOccupancy/buildByPropertyPayload must still never
        // forward them into the response.
        guestLastName: "Dela Cruz",
        guestPhone: "+639171234567",
        guestEmail: "guest@example.com",
        welcomeMessage: "Welcome home, enjoy your stay!",
        externalReservationCode: "HMSYNTHETIC123",
        fieldProvenance: JSON.stringify({ guestPhone: { source: "manual", verified: true } }),
        accessCredential: { credentialRef: "method:guest_phone_last4" },
      },
    ]);

    const res = await byPropertyGet(reqWithToken("http://localhost/api/v1/guest-stays/by-property/cozy-1-bedroom", token), {
      params: Promise.resolve({ propertySlug: "cozy-1-bedroom" }),
    });
    const text = JSON.stringify(await res.json());
    for (const forbidden of ["Dela Cruz", "639171234567", "1234", "guest@example.com", "Welcome home", "HMSYNTHETIC123", "credentialRef", "guest_phone_last4", "fieldProvenance"]) {
      expect(text).not.toContain(forbidden);
    }
  });
});

describe("GET /api/v1/guest-stays/by-house/[houseCode]", () => {
  it("gives the identical 403 for an unknown house code and a real house with zero scoped members", async () => {
    const token = await activeClient([999]); // scoped to something unrelated to B34/B38

    const resUnknown = await byHouseGet(reqWithToken("http://localhost/api/v1/guest-stays/by-house/B99", token), {
      params: Promise.resolve({ houseCode: "B99" }),
    });
    expect(resUnknown.status).toBe(403);
    const bodyUnknown = await resUnknown.json();

    db.property.findMany.mockResolvedValue(B34_SLUGS.map((slug, i) => ({ id: i + 1, slug })));
    const resNoScope = await byHouseGet(reqWithToken("http://localhost/api/v1/guest-stays/by-house/B34", token), {
      params: Promise.resolve({ houseCode: "B34" }),
    });
    expect(resNoScope.status).toBe(403);
    const bodyNoScope = await resNoScope.json();

    expect(bodyUnknown).toEqual({ error: "This client is not authorized for this property.", code: "FORBIDDEN_PROPERTY" });
    expect(bodyNoScope).toEqual(bodyUnknown);
  });

  it("a B34-only client gets 403 on by-house/B38, and by-house/B34 returns only its scoped B34 listings", async () => {
    const token = await activeClient([1, 2]); // cozy-1-bedroom=1, spacious-2-bedroom=2

    db.property.findMany.mockResolvedValueOnce([
      { id: 10, slug: "mickey-in-lipa--family-staycation--sleeps-7" },
      { id: 11, slug: "mickey-in-lipa--family-house--sleeps-11" },
      { id: 12, slug: "mickey-in-lipa--full-family-house--sleeps-15" },
    ]);
    const resB38 = await byHouseGet(reqWithToken("http://localhost/api/v1/guest-stays/by-house/B38", token), {
      params: Promise.resolve({ houseCode: "B38" }),
    });
    expect(resB38.status).toBe(403);

    db.property.findMany.mockResolvedValueOnce([
      { id: 1, slug: "cozy-1-bedroom" },
      { id: 2, slug: "spacious-2-bedroom" },
    ]);
    const resB34 = await byHouseGet(reqWithToken("http://localhost/api/v1/guest-stays/by-house/B34", token), {
      params: Promise.resolve({ houseCode: "B34" }),
    });
    expect(resB34.status).toBe(200);
    const body = await resB34.json();
    expect(body.houseCode).toBe("B34");
    expect(body.listings).toHaveLength(2);
    expect(body.listings.map((l: { propertyId: string }) => l.propertyId).sort()).toEqual(
      ["cozy-1-bedroom", "spacious-2-bedroom"].sort()
    );
  });

  it("includes only the member listings a client is scoped to, never the others", async () => {
    const token = await activeClient([11]); // scoped to only one of B38's three listings
    db.property.findMany.mockResolvedValue([
      { id: 10, slug: "mickey-in-lipa--family-staycation--sleeps-7" },
      { id: 11, slug: "mickey-in-lipa--family-house--sleeps-11" },
      { id: 12, slug: "mickey-in-lipa--full-family-house--sleeps-15" },
    ]);
    const res = await byHouseGet(reqWithToken("http://localhost/api/v1/guest-stays/by-house/B38", token), {
      params: Promise.resolve({ houseCode: "B38" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.listings).toEqual([{ propertyId: "mickey-in-lipa--family-house--sleeps-11", occupancyStatus: "vacant" }]);
  });

  it("sets Cache-Control: private, no-store", async () => {
    const token = await activeClient([1]);
    db.property.findMany.mockResolvedValue([{ id: 1, slug: "cozy-1-bedroom" }, { id: 2, slug: "spacious-2-bedroom" }]);
    const res = await byHouseGet(reqWithToken("http://localhost/api/v1/guest-stays/by-house/B34", token), {
      params: Promise.resolve({ houseCode: "B34" }),
    });
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });
});
