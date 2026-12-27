/**
 * UGSR Phase 5 (P06) — /api/cron/sync-airbnb-emails. IMAP and the message-level processor
 * are mocked; this file exercises only the route's own auth/config/aggregation logic.
 */
import { describe, expect, it, vi, beforeEach, afterAll } from "vitest";
import type { NextRequest } from "next/server";

const { isAirbnbSyncConfigured, loadAirbnbSyncEnvConfig, fetchAirbnbSyncMessages, processAirbnbSyncMessage, dbMock } = vi.hoisted(() => ({
  isAirbnbSyncConfigured: vi.fn(),
  loadAirbnbSyncEnvConfig: vi.fn(),
  fetchAirbnbSyncMessages: vi.fn(),
  processAirbnbSyncMessage: vi.fn(),
  dbMock: { processedAirbnbEmail: { findMany: vi.fn(async () => []) } },
}));

vi.mock("@/lib/airbnb-email-imap", () => ({ isAirbnbSyncConfigured, loadAirbnbSyncEnvConfig, fetchAirbnbSyncMessages }));
vi.mock("@/lib/airbnb-email-sync", () => ({ processAirbnbSyncMessage }));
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

  it("returns 500 with only the error message when IMAP/DB fails — never leaks the mailbox password", async () => {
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
    fetchAirbnbSyncMessages.mockRejectedValue(new Error("mailbox unreachable"));

    const res = await GET(makeRequest("Bearer test-cron-secret"));
    const body = await res.json();
    expect(res.status).toBe(500);
    expect(body).toEqual({ error: "mailbox unreachable" });
    expect(JSON.stringify(body)).not.toContain("super-secret-password");
  });
});
