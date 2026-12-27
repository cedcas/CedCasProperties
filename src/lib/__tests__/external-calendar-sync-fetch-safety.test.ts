/**
 * Drives the real `syncPropertyFeed` (src/lib/external-calendar-sync.ts) with a mocked
 * `fetch` and a mocked Prisma client — follow-up to a review finding that the old
 * "fetch-failure" acceptance test in guest-stay-sync-external.test.ts proved nothing (it
 * never called anything). Spec §11 Phase 2: "A simulated feed fetch failure leaves all
 * existing GuestStay rows' reservationStatus unchanged." Proven here by asserting the UGSR
 * registry hook (`reconcileGuestStaysFromExternalEvents`) is never invoked on fetch_failed/
 * parse_failed, and that no ExternalCalendarEvent write happens either — exactly the "last
 * known-good state is left completely intact" contract this module documents.
 *
 * This file mocks "@/lib/guest-stay-sync" (unlike guest-stay-sync-external.test.ts, which
 * exercises the real implementation) — kept in a separate file so the two mocking postures
 * never collide within one module graph.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, logAction, reconcileExternalEventDerivedBlocks, reconcileGuestStaysFromExternalEvents } = vi.hoisted(
  () => ({
    db: {
      property: { findUnique: vi.fn() },
      externalCalendarSyncState: { upsert: vi.fn(), findUnique: vi.fn() },
      externalCalendarEvent: { findMany: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
    },
    logAction: vi.fn(),
    reconcileExternalEventDerivedBlocks: vi.fn(),
    reconcileGuestStaysFromExternalEvents: vi.fn(),
  })
);

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/log", () => ({ logAction }));
vi.mock("@/lib/inventory-groups", () => ({ reconcileExternalEventDerivedBlocks }));
vi.mock("@/lib/guest-stay-sync", () => ({ reconcileGuestStaysFromExternalEvents }));

import { syncPropertyFeed } from "@/lib/external-calendar-sync";

const PROPERTY = { id: 7, name: "Haven Suite", slug: "haven-suite", airbnbIcsUrl: "https://example.com/feed.ics" };

beforeEach(() => {
  vi.clearAllMocks();
  db.property.findUnique.mockResolvedValue(PROPERTY);
  db.externalCalendarSyncState.upsert.mockResolvedValue({});
  db.externalCalendarEvent.findMany.mockResolvedValue([]);
  reconcileExternalEventDerivedBlocks.mockResolvedValue({ created: 0, updated: 0, cancelled: 0 });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("syncPropertyFeed — fetch-failure safety", () => {
  it("an HTTP error response is fetch_failed, writes nothing, and never calls the registry hook", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 503, text: async () => "" })
    );

    const result = await syncPropertyFeed(7);

    expect(result.status).toBe("fetch_failed");
    expect(result).toMatchObject({ events: 0, created: 0, updated: 0, removed: 0 });
    expect(db.externalCalendarEvent.upsert).not.toHaveBeenCalled();
    expect(db.externalCalendarEvent.updateMany).not.toHaveBeenCalled();
    expect(reconcileExternalEventDerivedBlocks).not.toHaveBeenCalled();
    expect(reconcileGuestStaysFromExternalEvents).not.toHaveBeenCalled();
  });

  it("a network error (fetch throws) is fetch_failed, writes nothing, and never calls the registry hook", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("fetch failed: ECONNRESET")));

    const result = await syncPropertyFeed(7);

    expect(result.status).toBe("fetch_failed");
    expect(db.externalCalendarEvent.upsert).not.toHaveBeenCalled();
    expect(db.externalCalendarEvent.updateMany).not.toHaveBeenCalled();
    expect(reconcileGuestStaysFromExternalEvents).not.toHaveBeenCalled();
  });

  it("a non-calendar (HTML) 200 response is parse_failed, writes nothing, and never calls the registry hook", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, text: async () => "<html><body>login required</body></html>" })
    );

    const result = await syncPropertyFeed(7);

    expect(result.status).toBe("parse_failed");
    expect(db.externalCalendarEvent.upsert).not.toHaveBeenCalled();
    expect(db.externalCalendarEvent.updateMany).not.toHaveBeenCalled();
    expect(reconcileGuestStaysFromExternalEvents).not.toHaveBeenCalled();
  });

  it("recordSyncState still records the failure (status visible in admin) even though nothing else is written", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500, text: async () => "" }));

    await syncPropertyFeed(7);

    expect(db.externalCalendarSyncState.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { propertyId: 7 },
        update: expect.objectContaining({ lastStatus: "fetch_failed" }),
      })
    );
  });
});

describe("syncPropertyFeed — registry reconciliation isolation", () => {
  it("a throwing registry hook does not fail the sync and does not change its normal ok result", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, text: async () => "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n" })
    );
    reconcileGuestStaysFromExternalEvents.mockRejectedValue(new Error("boom"));

    const result = await syncPropertyFeed(7);

    expect(result).toMatchObject({
      status: "ok",
      events: 0,
      created: 0,
      updated: 0,
      removed: 0,
      blocksCreated: 0,
      blocksUpdated: 0,
      blocksCancelled: 0,
    });
    expect(reconcileGuestStaysFromExternalEvents).toHaveBeenCalledTimes(1);
  });
});
