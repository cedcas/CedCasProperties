/**
 * UGSR Phase 5 (P06) — /api/cron/sync-airbnb-emails. IMAP and the message-level processor
 * are mocked; this file exercises only the route's own auth/config/aggregation logic.
 */
import { describe, expect, it, vi, beforeEach, afterAll } from "vitest";
import type { NextRequest } from "next/server";

const {
  isAirbnbSyncConfigured,
  loadAirbnbSyncEnvConfig,
  fetchAirbnbSyncMessages,
  searchAirbnbReservationEmailsByCodes,
  processAirbnbSyncMessage,
  runAirbnbNameBackfillPass,
  dbMock,
} = vi.hoisted(() => ({
  isAirbnbSyncConfigured: vi.fn(),
  loadAirbnbSyncEnvConfig: vi.fn(),
  fetchAirbnbSyncMessages: vi.fn(),
  searchAirbnbReservationEmailsByCodes: vi.fn(),
  processAirbnbSyncMessage: vi.fn(),
  runAirbnbNameBackfillPass: vi.fn(),
  dbMock: { processedAirbnbEmail: { findMany: vi.fn(async () => []) } },
}));

const NOOP_NAME_BACKFILL_OUTCOME = { candidatesConsidered: 0, filledFromStoredExtract: 0, filledFromEmailSearch: 0, noMatch: 0 };

vi.mock("@/lib/airbnb-email-imap", () => ({ isAirbnbSyncConfigured, loadAirbnbSyncEnvConfig, fetchAirbnbSyncMessages, searchAirbnbReservationEmailsByCodes }));
vi.mock("@/lib/airbnb-email-sync", () => ({ processAirbnbSyncMessage, runAirbnbNameBackfillPass }));
vi.mock("@/lib/prisma", () => ({ prisma: dbMock }));

import { GET } from "@/app/api/cron/sync-airbnb-emails/route";

function makeRequest(authHeader?: string): NextRequest {
  const headers = new Headers();
  if (authHeader !== undefined) headers.set("authorization", authHeader);
  return { headers } as unknown as NextRequest;
}

const ORIGINAL_CRON_SECRET = process.env.CRON_SECRET;

afterAll(() => {
  if (ORIGINAL_CRON_SECRET === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = ORIGINAL_CRON_SECRET;
});

beforeEach(() => {
  vi.clearAllMocks();
  dbMock.processedAirbnbEmail.findMany.mockResolvedValue([]);
  runAirbnbNameBackfillPass.mockResolvedValue(NOOP_NAME_BACKFILL_OUTCOME);
  process.env.CRON_SECRET = "test-cron-secret";
});

describe("GET /api/cron/sync-airbnb-emails — auth is fail-closed", () => {
  it("401s when the Authorization header is missing", async () => {
    const res = await GET(makeRequest());
    expect(res.status).toBe(401);
  });

  it("401s when the secret is wrong", async () => {
    const res = await GET(makeRequest("Bearer wrong-secret"));
    expect(res.status).toBe(401);
  });

  it("401s when CRON_SECRET is unset — unlike every other cron route in this repo, this one never skips the check", async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(makeRequest("Bearer anything"));
    expect(res.status).toBe(401);
  });

  it("passes auth with the correct bearer token", async () => {
    isAirbnbSyncConfigured.mockReturnValue(false);
    const res = await GET(makeRequest("Bearer test-cron-secret"));
    expect(res.status).toBe(200);
  });
});

describe("GET /api/cron/sync-airbnb-emails — graceful no-op", () => {
  it("returns 200 { skipped: true, reason: 'not_configured' } without touching IMAP or the DB", async () => {
    isAirbnbSyncConfigured.mockReturnValue(false);
    const res = await GET(makeRequest("Bearer test-cron-secret"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ skipped: true, reason: "not_configured" });
    expect(fetchAirbnbSyncMessages).not.toHaveBeenCalled();
    expect(dbMock.processedAirbnbEmail.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/cron/sync-airbnb-emails — processing and counts", () => {
  it("aggregates per-message outcomes into the response counts", async () => {
    isAirbnbSyncConfigured.mockReturnValue(true);
    loadAirbnbSyncEnvConfig.mockReturnValue({
      host: "h",
      port: 993,
      user: "u",
      password: "p",
      folder: "INBOX/Airbnb/Reservation",
      mode: "direct",
      allowedForwarders: [],
      lookbackDays: 30,
      maxMessages: 50,
    });
    fetchAirbnbSyncMessages.mockResolvedValue([
      { messageId: "a@test", emailDate: new Date("2026-12-20T00:00:00Z") },
      { messageId: "b@test", emailDate: new Date("2026-12-21T00:00:00Z") },
      { messageId: "c@test", emailDate: new Date("2026-12-22T00:00:00Z") },
      { messageId: "d@test", emailDate: new Date("2026-12-23T00:00:00Z") },
    ]);
    processAirbnbSyncMessage
      .mockResolvedValueOnce({ outcome: "created", classification: "new_reservation", skippedAlreadyProcessed: false, needsReview: false })
      .mockResolvedValueOnce({ outcome: "cancelled", classification: "cancellation", skippedAlreadyProcessed: false, needsReview: false })
      .mockResolvedValueOnce({ outcome: "untrusted", classification: "untrusted_source", skippedAlreadyProcessed: false, needsReview: false })
      .mockResolvedValueOnce({ outcome: "recorded", classification: "unknown", skippedAlreadyProcessed: true, needsReview: false });

    const res = await GET(makeRequest("Bearer test-cron-secret"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      fetched: 4,
      processed: 3,
      created: 1,
      cancelled: 1,
      untrusted: 1,
      skippedAlreadyProcessed: 1,
    });
  });

  it("returns a generic 500 when IMAP/DB fails — never leaks the error message, host, or mailbox password (item 10)", async () => {
    isAirbnbSyncConfigured.mockReturnValue(true);
    loadAirbnbSyncEnvConfig.mockReturnValue({
      host: "h",
      port: 993,
      user: "u",
      password: "super-secret-password",
      folder: "INBOX/Airbnb/Reservation",
      mode: "direct",
      allowedForwarders: [],
      lookbackDays: 30,
      maxMessages: 50,
    });
    fetchAirbnbSyncMessages.mockRejectedValue(
      new Error("connect ECONNREFUSED h:993 for user u with password super-secret-password")
    );

    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await GET(makeRequest("Bearer test-cron-secret"));
      const body = await res.json();
      expect(res.status).toBe(500);
      expect(body).toEqual({ error: "sync_failed", nameBackfill: NOOP_NAME_BACKFILL_OUTCOME });
      expect(JSON.stringify(body)).not.toContain("super-secret-password");

      // The server-side log must never carry the raw error message either (it could contain
      // host/user/credential details) — only a generic name/code.
      const loggedText = consoleErrorSpy.mock.calls.map((call) => JSON.stringify(call)).join("\n");
      expect(loggedText).not.toContain("super-secret-password");
      expect(loggedText).not.toContain("ECONNREFUSED");
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("returns a generic 500 for a non-Error throw too", async () => {
    isAirbnbSyncConfigured.mockReturnValue(true);
    loadAirbnbSyncEnvConfig.mockReturnValue({
      host: "h",
      port: 993,
      user: "u",
      password: "p",
      folder: "INBOX/Airbnb/Reservation",
      mode: "direct",
      allowedForwarders: [],
      lookbackDays: 30,
      maxMessages: 50,
    });
    fetchAirbnbSyncMessages.mockRejectedValue("plain string failure");

    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await GET(makeRequest("Bearer test-cron-secret"));
      const body = await res.json();
      expect(res.status).toBe(500);
      expect(body).toEqual({ error: "sync_failed", nameBackfill: NOOP_NAME_BACKFILL_OUTCOME });
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});

describe("GET /api/cron/sync-airbnb-emails — name-backfill pass isolation (DEC-053)", () => {
  function configureHappyPath() {
    isAirbnbSyncConfigured.mockReturnValue(true);
    loadAirbnbSyncEnvConfig.mockReturnValue({
      host: "h",
      port: 993,
      user: "u",
      password: "p",
      folder: "INBOX/Airbnb/Reservation",
      mode: "direct",
      allowedForwarders: [],
      lookbackDays: 30,
      maxMessages: 50,
    });
    fetchAirbnbSyncMessages.mockResolvedValue([]);
  }

  it("includes the name-backfill pass's outcome in a successful response", async () => {
    configureHappyPath();
    runAirbnbNameBackfillPass.mockResolvedValue({ candidatesConsidered: 2, filledFromStoredExtract: 1, filledFromEmailSearch: 0, noMatch: 1 });
    const res = await GET(makeRequest("Bearer test-cron-secret"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.nameBackfill).toEqual({ candidatesConsidered: 2, filledFromStoredExtract: 1, filledFromEmailSearch: 0, noMatch: 1 });
  });

  it("a name-backfill pass failure never turns a successful regular sync into a 500", async () => {
    configureHappyPath();
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      runAirbnbNameBackfillPass.mockRejectedValue(new Error("boom"));
      const res = await GET(makeRequest("Bearer test-cron-secret"));
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.fetched).toBe(0);
      expect(body.nameBackfill).toEqual({ error: true });
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("a regular-sync failure never prevents the name-backfill pass from still being attempted", async () => {
    isAirbnbSyncConfigured.mockReturnValue(true);
    loadAirbnbSyncEnvConfig.mockReturnValue({
      host: "h",
      port: 993,
      user: "u",
      password: "p",
      folder: "INBOX/Airbnb/Reservation",
      mode: "direct",
      allowedForwarders: [],
      lookbackDays: 30,
      maxMessages: 50,
    });
    fetchAirbnbSyncMessages.mockRejectedValue(new Error("connect failed"));
    runAirbnbNameBackfillPass.mockResolvedValue({ candidatesConsidered: 1, filledFromStoredExtract: 0, filledFromEmailSearch: 1, noMatch: 0 });
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await GET(makeRequest("Bearer test-cron-secret"));
      const body = await res.json();
      expect(res.status).toBe(500);
      expect(runAirbnbNameBackfillPass).toHaveBeenCalled();
      expect(body.nameBackfill).toEqual({ candidatesConsidered: 1, filledFromStoredExtract: 0, filledFromEmailSearch: 1, noMatch: 0 });
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});
