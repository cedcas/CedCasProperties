/**
 * Secure Guest Stay v1 API (UGSR Phase 4/P05) — unit tests for src/lib/guest-stay-api.ts.
 * Prisma is mocked; no DB, no network. Only synthetic data is used anywhere in this file
 * — any guest name, phone, email, or credential value here is fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({
  db: {
    apiClient: { findUnique: vi.fn() },
    apiAccessLog: { count: vi.fn(), create: vi.fn() },
    guestStay: { findMany: vi.fn() },
    availabilityBlock: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));

import {
  API_RATE_LIMIT_PER_CLIENT_PER_MINUTE,
  API_RATE_LIMIT_PER_IP_PER_MINUTE,
  API_TOKEN_PREFIX_LIVE,
  API_TOKEN_PREFIX_TEST,
  activeApiTokenPrefix,
  authorizeApiClient,
  buildByHouseListing,
  buildByHousePayload,
  buildByPropertyPayload,
  checkApiRateLimit,
  formatManilaIso,
  generateApiClientCredential,
  hashApiSecret,
  parseApiToken,
  parseBearerToken,
  resolvePropertyOccupancy,
  timingSafeEqualHex,
  writeApiAccessLog,
} from "@/lib/guest-stay-api";

function req(authorization?: string): Request {
  return new Request("http://localhost/api/v1/guest-stays/by-property/x", {
    headers: authorization ? { authorization } : {},
  });
}

beforeEach(() => {
  db.apiClient.findUnique.mockReset();
  db.apiAccessLog.count.mockReset();
  db.apiAccessLog.create.mockReset();
  db.guestStay.findMany.mockReset();
  db.availabilityBlock.findFirst.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("activeApiTokenPrefix", () => {
  it("is hil_test_ outside production", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("VERCEL_ENV", "");
    expect(activeApiTokenPrefix()).toBe(API_TOKEN_PREFIX_TEST);
  });

  it("is hil_live_ when VERCEL_ENV=production", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    expect(activeApiTokenPrefix()).toBe(API_TOKEN_PREFIX_LIVE);
  });

  it("is hil_test_ on a Vercel Preview deploy even though NODE_ENV=production", () => {
    // Next.js sets NODE_ENV=production for every Vercel build, including Preview
    // (dev.haveninlipa.com) — VERCEL_ENV must be the sole decider whenever it's set.
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("NODE_ENV", "production");
    expect(activeApiTokenPrefix()).toBe(API_TOKEN_PREFIX_TEST);
  });

  it("is hil_live_ when VERCEL_ENV=production regardless of NODE_ENV", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("NODE_ENV", "production");
    expect(activeApiTokenPrefix()).toBe(API_TOKEN_PREFIX_LIVE);
  });

  it("falls back to NODE_ENV when VERCEL_ENV is unset (plain Node/CI run)", () => {
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(activeApiTokenPrefix()).toBe(API_TOKEN_PREFIX_LIVE);
  });
});

describe("parseBearerToken / parseApiToken", () => {
  it("rejects a missing header", () => {
    expect(parseBearerToken(null)).toBeNull();
  });

  it("rejects a non-Bearer scheme", () => {
    expect(parseBearerToken("Basic abc123")).toBeNull();
  });

  it("round-trips a generated token", () => {
    vi.stubEnv("NODE_ENV", "test");
    const cred = generateApiClientCredential();
    const token = parseBearerToken(`Bearer ${cred.token}`);
    expect(token).toBe(cred.token);
    const parsed = parseApiToken(token!);
    expect(parsed).toEqual({ clientKey: cred.clientKey, secret: cred.secret });
  });

  it("rejects a token with the wrong-environment prefix", () => {
    vi.stubEnv("NODE_ENV", "test");
    const cred = generateApiClientCredential(); // minted as hil_test_
    vi.stubEnv("VERCEL_ENV", "production"); // now verifying as if in production
    expect(parseApiToken(cred.token)).toBeNull();
  });

  it("rejects malformed tokens (no dot, empty clientKey, empty secret)", () => {
    vi.stubEnv("NODE_ENV", "test");
    expect(parseApiToken(`${API_TOKEN_PREFIX_TEST}noDotHere`)).toBeNull();
    expect(parseApiToken(`${API_TOKEN_PREFIX_TEST}.secretonly`)).toBeNull();
    expect(parseApiToken(`${API_TOKEN_PREFIX_TEST}keyonly.`)).toBeNull();
  });
});

describe("hashApiSecret / timingSafeEqualHex", () => {
  it("hashes deterministically and compares correctly", () => {
    const hash = hashApiSecret("my-secret", "my-salt");
    expect(timingSafeEqualHex(hash, hashApiSecret("my-secret", "my-salt"))).toBe(true);
    expect(timingSafeEqualHex(hash, hashApiSecret("wrong-secret", "my-salt"))).toBe(false);
  });

  it("never throws on mismatched lengths", () => {
    expect(timingSafeEqualHex("ab", "abcd")).toBe(false);
  });
});

describe("authorizeApiClient", () => {
  async function activeClientRow(overrides: Record<string, unknown> = {}) {
    vi.stubEnv("NODE_ENV", "test");
    const cred = generateApiClientCredential();
    const row = {
      id: 42,
      hashedSecret: cred.hashedSecret,
      secretSalt: cred.secretSalt,
      revokedAt: null as Date | null,
      properties: [{ propertyId: 1 }, { propertyId: 2 }],
      ...overrides,
    };
    return { cred, row };
  }

  it("fails with no Authorization header — no DB lookup at all", async () => {
    const result = await authorizeApiClient(req());
    expect(result.ok).toBe(false);
    expect(db.apiClient.findUnique).not.toHaveBeenCalled();
  });

  it("fails on a malformed token — no DB lookup", async () => {
    vi.stubEnv("NODE_ENV", "test");
    const result = await authorizeApiClient(req("Bearer not-a-real-token"));
    expect(result.ok).toBe(false);
    expect(db.apiClient.findUnique).not.toHaveBeenCalled();
  });

  it("fails on an unknown clientKey", async () => {
    const { cred } = await activeClientRow();
    db.apiClient.findUnique.mockResolvedValue(null);
    const result = await authorizeApiClient(req(`Bearer ${cred.token}`));
    expect(result.ok).toBe(false);
  });

  it("fails on a revoked client even with the correct secret", async () => {
    const { cred, row } = await activeClientRow({ revokedAt: new Date("2026-01-01T00:00:00Z") });
    db.apiClient.findUnique.mockResolvedValue(row);
    const result = await authorizeApiClient(req(`Bearer ${cred.token}`));
    expect(result.ok).toBe(false);
  });

  it("fails on a wrong secret for a real clientKey", async () => {
    const { row } = await activeClientRow();
    db.apiClient.findUnique.mockResolvedValue(row);
    // A different, freshly generated token never matches this row's hashedSecret/salt.
    const otherToken = generateApiClientCredential().token;
    const result = await authorizeApiClient(req(`Bearer ${otherToken}`));
    expect(result.ok).toBe(false);
  });

  it("succeeds for a correct, active client and exposes its scoped property ids", async () => {
    const { cred, row } = await activeClientRow();
    db.apiClient.findUnique.mockResolvedValue(row);
    const result = await authorizeApiClient(req(`Bearer ${cred.token}`));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.client.id).toBe(42);
      expect(result.client.scopedPropertyIds).toEqual(new Set([1, 2]));
    }
  });

  it("looks the client up by a single indexed clientKey lookup", async () => {
    const { cred, row } = await activeClientRow();
    db.apiClient.findUnique.mockResolvedValue(row);
    await authorizeApiClient(req(`Bearer ${cred.token}`));
    expect(db.apiClient.findUnique).toHaveBeenCalledTimes(1);
    expect(db.apiClient.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { clientKey: cred.clientKey } }));
  });
});

describe("checkApiRateLimit", () => {
  it("allows a client under its per-client budget", async () => {
    db.apiAccessLog.count.mockResolvedValue(API_RATE_LIMIT_PER_CLIENT_PER_MINUTE - 1);
    expect(await checkApiRateLimit({ apiClientId: 7, ipHash: "irrelevant" })).toBe(true);
    expect(db.apiAccessLog.count).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ apiClientId: 7 }) }));
  });

  it("blocks a client at or over its per-client budget", async () => {
    db.apiAccessLog.count.mockResolvedValue(API_RATE_LIMIT_PER_CLIENT_PER_MINUTE);
    expect(await checkApiRateLimit({ apiClientId: 7, ipHash: "irrelevant" })).toBe(false);
  });

  it("falls back to the per-ip budget when there is no resolved client", async () => {
    db.apiAccessLog.count.mockResolvedValue(API_RATE_LIMIT_PER_IP_PER_MINUTE - 1);
    expect(await checkApiRateLimit({ apiClientId: null, ipHash: "hash-abc" })).toBe(true);
    expect(db.apiAccessLog.count).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ apiClientId: null, ipHash: "hash-abc" }) })
    );
  });

  it("blocks by ip at or over the per-ip budget", async () => {
    db.apiAccessLog.count.mockResolvedValue(API_RATE_LIMIT_PER_IP_PER_MINUTE);
    expect(await checkApiRateLimit({ apiClientId: null, ipHash: "hash-abc" })).toBe(false);
  });
});

describe("writeApiAccessLog", () => {
  it("writes ipHash only — never a raw IP field", async () => {
    await writeApiAccessLog({ apiClientId: 1, propertyId: 2, outcome: "ok", ipHash: "hashed-value" });
    expect(db.apiAccessLog.create).toHaveBeenCalledWith({
      data: { apiClientId: 1, propertyId: 2, outcome: "ok", ipHash: "hashed-value" },
    });
  });

  it("never throws when the write fails", async () => {
    db.apiAccessLog.create.mockRejectedValue(new Error("db down"));
    await expect(
      writeApiAccessLog({ apiClientId: null, propertyId: null, outcome: "error", ipHash: "h" })
    ).resolves.toBeUndefined();
  });
});

describe("resolvePropertyOccupancy", () => {
  const TODAY = new Date("2026-12-26T00:00:00Z");

  it("reports in_house with the guest's first name and checkout date", async () => {
    db.guestStay.findMany.mockResolvedValue([
      {
        reservationStatus: "confirmed",
        checkInDate: new Date("2026-12-25T00:00:00Z"),
        checkOutDate: new Date("2026-12-28T00:00:00Z"),
        actualCheckInAt: null,
        actualCheckOutAt: null,
        mergedIntoStayId: null,
        guestFirstName: "Guest A",
      },
    ]);
    db.availabilityBlock.findFirst.mockResolvedValue(null);
    const result = await resolvePropertyOccupancy(1, TODAY);
    expect(result.status).toBe("in_house");
    if (result.status === "in_house" || result.status === "arriving_today" || result.status === "departing_today") {
      expect(result.guestFirstName).toBe("Guest A");
      expect(result.checkOutDate).toEqual(new Date("2026-12-28T00:00:00Z"));
    }
  });

  it("reports maintenance when no stay is occupying and a maintenance-family block is active", async () => {
    db.guestStay.findMany.mockResolvedValue([]);
    db.availabilityBlock.findFirst.mockResolvedValue({ id: 99 });
    const result = await resolvePropertyOccupancy(1, TODAY);
    expect(result.status).toBe("maintenance");
  });

  it("reports vacant when no stay and no maintenance block", async () => {
    db.guestStay.findMany.mockResolvedValue([]);
    db.availabilityBlock.findFirst.mockResolvedValue(null);
    const result = await resolvePropertyOccupancy(1, TODAY);
    expect(result.status).toBe("vacant");
  });

  it("an active authorized stay takes precedence over a maintenance block", async () => {
    db.guestStay.findMany.mockResolvedValue([
      {
        reservationStatus: "confirmed",
        checkInDate: new Date("2026-12-25T00:00:00Z"),
        checkOutDate: new Date("2026-12-28T00:00:00Z"),
        actualCheckInAt: null,
        actualCheckOutAt: null,
        mergedIntoStayId: null,
        guestFirstName: "Guest A",
      },
    ]);
    db.availabilityBlock.findFirst.mockResolvedValue({ id: 99 }); // would resolve "maintenance" if it ran
    const result = await resolvePropertyOccupancy(1, TODAY);
    expect(result.status).toBe("in_house");
  });

  it("defense-in-depth: a needs_review/cancelled/merged-away row returned by a buggy query is still never reported as occupied", async () => {
    db.guestStay.findMany.mockResolvedValue([
      {
        reservationStatus: "needs_review",
        checkInDate: new Date("2026-12-25T00:00:00Z"),
        checkOutDate: new Date("2026-12-28T00:00:00Z"),
        actualCheckInAt: null,
        actualCheckOutAt: null,
        mergedIntoStayId: null,
        guestFirstName: "Guest A",
      },
      {
        reservationStatus: "confirmed",
        checkInDate: new Date("2026-12-25T00:00:00Z"),
        checkOutDate: new Date("2026-12-28T00:00:00Z"),
        actualCheckInAt: null,
        actualCheckOutAt: null,
        mergedIntoStayId: 5, // merged away
        guestFirstName: "Guest B",
      },
    ]);
    db.availabilityBlock.findFirst.mockResolvedValue(null);
    const result = await resolvePropertyOccupancy(1, TODAY);
    expect(result.status).toBe("vacant");
  });

  it("queries only confirmed, non-merged-away stays, ordered for a deterministic scan", async () => {
    db.guestStay.findMany.mockResolvedValue([]);
    db.availabilityBlock.findFirst.mockResolvedValue(null);
    await resolvePropertyOccupancy(1, TODAY);
    expect(db.guestStay.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ reservationStatus: "confirmed", mergedIntoStayId: null }),
        orderBy: [{ checkInDate: "asc" }, { id: "asc" }],
      })
    );
  });

  it("same-day turnover: an in_house guest deterministically outranks a departing_today guest", async () => {
    const departing = {
      reservationStatus: "confirmed",
      checkInDate: new Date("2026-12-23T00:00:00Z"),
      checkOutDate: TODAY, // departing today
      actualCheckInAt: null,
      actualCheckOutAt: null,
      mergedIntoStayId: null,
      guestFirstName: "Departing Guest",
    };
    const inHouse = {
      reservationStatus: "confirmed",
      checkInDate: new Date("2026-12-24T00:00:00Z"),
      checkOutDate: new Date("2026-12-30T00:00:00Z"), // in house through today
      actualCheckInAt: null,
      actualCheckOutAt: null,
      mergedIntoStayId: null,
      guestFirstName: "In House Guest",
    };
    // Row order deliberately has the departing guest first to prove priority, not row
    // order, decides the winner.
    db.guestStay.findMany.mockResolvedValue([departing, inHouse]);
    db.availabilityBlock.findFirst.mockResolvedValue(null);
    const result = await resolvePropertyOccupancy(1, TODAY);
    expect(result.status).toBe("in_house");
    if (result.status === "in_house" || result.status === "arriving_today" || result.status === "departing_today") {
      expect(result.guestFirstName).toBe("In House Guest");
    }
  });

  it("same-day turnover: an arriving_today guest deterministically outranks a departing_today guest", async () => {
    const departing = {
      reservationStatus: "confirmed",
      checkInDate: new Date("2026-12-20T00:00:00Z"),
      checkOutDate: TODAY, // departing today
      actualCheckInAt: null,
      actualCheckOutAt: null,
      mergedIntoStayId: null,
      guestFirstName: "Departing Guest",
    };
    const arriving = {
      reservationStatus: "confirmed",
      checkInDate: TODAY, // arriving today
      checkOutDate: new Date("2026-12-29T00:00:00Z"),
      actualCheckInAt: null,
      actualCheckOutAt: null,
      mergedIntoStayId: null,
      guestFirstName: "Arriving Guest",
    };
    // Row order deliberately has the departing guest first to prove priority, not row
    // order, decides the winner.
    db.guestStay.findMany.mockResolvedValue([departing, arriving]);
    db.availabilityBlock.findFirst.mockResolvedValue(null);
    const result = await resolvePropertyOccupancy(1, TODAY);
    expect(result.status).toBe("arriving_today");
    if (result.status === "in_house" || result.status === "arriving_today" || result.status === "departing_today") {
      expect(result.guestFirstName).toBe("Arriving Guest");
    }
  });
});

describe("payload builders — minimal shape, no PII leak", () => {
  it("by-property: vacant/maintenance omit guest and checkOutDate entirely", () => {
    const payload = buildByPropertyPayload("cozy-1-bedroom", { status: "vacant" }, new Date("2026-12-26T01:00:00Z"));
    expect(payload).toEqual({ propertyId: "cozy-1-bedroom", occupancyStatus: "vacant", asOf: "2026-12-26T09:00:00+08:00" });
    expect("guest" in payload).toBe(false);
    expect("checkOutDate" in payload).toBe(false);
  });

  it("by-property: occupied includes only firstName + checkOutDate", () => {
    const payload = buildByPropertyPayload(
      "spacious-2-bedroom",
      { status: "in_house", guestFirstName: "Guest A", checkOutDate: new Date("2026-12-28T00:00:00Z") },
      new Date("2026-12-26T01:00:00Z")
    );
    expect(payload).toEqual({
      propertyId: "spacious-2-bedroom",
      occupancyStatus: "in_house",
      guest: { firstName: "Guest A" },
      checkOutDate: "2026-12-28",
      asOf: "2026-12-26T09:00:00+08:00",
    });
  });

  it("by-house listing + payload shape", () => {
    const vacant = buildByHouseListing("mickey-in-lipa--family-staycation--sleeps-7", { status: "vacant" });
    const occupied = buildByHouseListing("mickey-in-lipa--family-house--sleeps-11", {
      status: "in_house",
      guestFirstName: "Guest A",
      checkOutDate: new Date("2026-12-28T00:00:00Z"),
    });
    const payload = buildByHousePayload("B38", [vacant, occupied], new Date("2026-12-26T01:00:00Z"));
    expect(payload).toEqual({
      houseCode: "B38",
      listings: [
        { propertyId: "mickey-in-lipa--family-staycation--sleeps-7", occupancyStatus: "vacant" },
        {
          propertyId: "mickey-in-lipa--family-house--sleeps-11",
          occupancyStatus: "in_house",
          guest: { firstName: "Guest A" },
          checkOutDate: "2026-12-28",
        },
      ],
      asOf: "2026-12-26T09:00:00+08:00",
    });
  });
});

describe("formatManilaIso", () => {
  it("renders a fixed +08:00 offset", () => {
    expect(formatManilaIso(new Date("2026-12-26T01:00:00Z"))).toBe("2026-12-26T09:00:00+08:00");
  });

  it("rolls the calendar date forward across the UTC/Manila midnight boundary", () => {
    expect(formatManilaIso(new Date("2026-12-25T20:00:00Z"))).toBe("2026-12-26T04:00:00+08:00");
  });
});
