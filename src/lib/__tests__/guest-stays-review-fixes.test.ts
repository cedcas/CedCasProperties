/**
 * UGSR Phase 3 (P04) review follow-up fixes. Prisma, the audit log and the permission check
 * are mocked — no DB, no network. Only synthetic guest data is used.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";
import {
  planGuestStayFromExternalEvent,
  serializeFieldProvenance,
  type ExistingGuestStayForExternalEvent,
  type ExternalEventForGuestStay,
} from "@/lib/guest-stay";
import {
  planResolveNeedsReview,
  planMergeGuestStay,
  planAdminGuestDetailsUpdate,
  validateMerge,
  validateCredentialRef,
  validateCredentialProvider,
  credentialMethodLabel,
  effectiveCredentialStatus,
  toManilaDatetimeLocalValue,
  parseAdminActualTime,
  GuestStayAdminError,
} from "@/lib/guest-stay-admin";

const { db, logAction, permission } = vi.hoisted(() => ({
  db: {
    guestStay: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), create: vi.fn() },
    guestStayAccessCredential: { findUnique: vi.fn(), update: vi.fn() },
    externalCalendarSyncState: { findUnique: vi.fn() },
    property: { findUnique: vi.fn() },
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
import { POST as CREATE } from "@/app/api/admin/guest-stays/route";
import { POST as ASSIGN } from "@/app/api/admin/guest-stays/[id]/credential/route";

const utc = (s: string) => new Date(s);
const params = (id = "7") => Promise.resolve({ id });
const patch = (body: unknown, id = "7") =>
  PATCH(new Request(`http://localhost/api/admin/guest-stays/${id}`, { method: "PATCH", body: JSON.stringify(body) }) as unknown as NextRequest, {
    params: params(id),
  });
const get = (id = "7") => GET(new Request(`http://localhost/api/admin/guest-stays/${id}`) as unknown as NextRequest, { params: params(id) });
const create = (body: unknown) =>
  CREATE(new Request("http://localhost/api/admin/guest-stays", { method: "POST", body: JSON.stringify(body) }) as unknown as NextRequest);
const assign = (body: unknown, id = "7") =>
  ASSIGN(new Request(`http://localhost/api/admin/guest-stays/${id}/credential`, { method: "POST", body: JSON.stringify(body) }) as unknown as NextRequest, {
    params: params(id),
  });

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
    checkInDate: utc("2026-12-20T00:00:00Z"),
    checkOutDate: utc("2026-12-23T00:00:00Z"),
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

beforeEach(() => {
  permission.current = { ok: true, actor: { id: 1, name: "Owner", role: "admin" } };
  db.guestStay.findUnique.mockReset();
  db.guestStay.findMany.mockReset().mockResolvedValue([]);
  db.guestStay.update.mockReset().mockResolvedValue({});
  db.guestStay.create.mockReset().mockResolvedValue({ id: 8, publicId: "pub8" });
  db.guestStayAccessCredential.findUnique.mockReset().mockResolvedValue(null);
  db.guestStayAccessCredential.update.mockReset();
  db.externalCalendarSyncState.findUnique.mockReset().mockResolvedValue(null);
  db.property.findUnique.mockReset().mockResolvedValue({ id: 1, name: "Cozy 1BR" });
  logAction.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

// ── Fix 1 ──────────────────────────────────────────────────────────────────

describe("Fix 1 — admin status lock vs. revival after the event was removed", () => {
  const reserved: ExternalEventForGuestStay = {
    id: 501,
    propertyId: 7,
    summary: "Reserved",
    description: null,
    startDate: utc("2026-12-20T00:00:00Z"),
    endDate: utc("2026-12-23T00:00:00Z"),
  };
  const resolvable = {
    sourceChannel: "airbnb",
    reservationStatus: "needs_review",
    needsReviewReason: "x",
    fieldProvenance: null,
    mergedIntoStayId: null,
  };
  function row(overrides: Partial<ExistingGuestStayForExternalEvent>): ExistingGuestStayForExternalEvent {
    return {
      reservationStatus: "cancelled",
      checkInDate: reserved.startDate,
      checkOutDate: reserved.endDate,
      externalReservationCode: null,
      needsReviewReason: null,
      fieldProvenance: null,
      guestFirstName: null,
      guestLastName: null,
      guestPhone: null,
      guestEmail: null,
      guestCount: null,
      ...overrides,
    };
  }

  it("resolved-confirmed → removed → revived: restored to confirmed", () => {
    const resolved = planResolveNeedsReview(resolvable, "confirmed", 9);
    const plan = planGuestStayFromExternalEvent(reserved, row({ reservationStatus: "cancelled", fieldProvenance: resolved.fieldProvenance }));
    expect(plan.action).toBe("update");
    if (plan.action === "update") expect(plan.payload.reservationStatus).toBe("confirmed");
  });

  it("admin-cancelled → event still active: stays cancelled", () => {
    const resolved = planResolveNeedsReview(resolvable, "cancelled", 9);
    const plan = planGuestStayFromExternalEvent(reserved, row({ reservationStatus: "cancelled", fieldProvenance: resolved.fieldProvenance }));
    expect(plan.action).toBe("none");
  });

  it("admin-cancelled → removed → revived: stays cancelled", () => {
    const resolved = planResolveNeedsReview(resolvable, "cancelled", 9);
    const plan = planGuestStayFromExternalEvent(reserved, row({ reservationStatus: "cancelled", fieldProvenance: resolved.fieldProvenance }));
    if (plan.action === "update") expect(plan.payload.reservationStatus).toBe("cancelled");
    else expect(plan.action).toBe("none");
  });

  it("merged-away → revived: stays cancelled", () => {
    const merged = planMergeGuestStay({ fieldProvenance: null }, 42, 9);
    const plan = planGuestStayFromExternalEvent(reserved, row({ reservationStatus: "cancelled", fieldProvenance: merged.fieldProvenance }));
    if (plan.action === "update") expect(plan.payload.reservationStatus).toBe("cancelled");
    else expect(plan.action).toBe("none");
  });

  it("legacy lock without resolvedStatus on a cancelled row is treated as a system cancellation (restored)", () => {
    const legacy = serializeFieldProvenance({ reservationStatus: { source: "manual", verified: true } });
    const plan = planGuestStayFromExternalEvent(reserved, row({ reservationStatus: "cancelled", fieldProvenance: legacy }));
    expect(plan.action).toBe("update");
    if (plan.action === "update") expect(plan.payload.reservationStatus).toBe("confirmed");
  });

  it("resolved-confirmed stays pinned while the event is active and classified as an owner block", () => {
    const resolved = planResolveNeedsReview(resolvable, "confirmed", 9);
    const plan = planGuestStayFromExternalEvent(
      { ...reserved, summary: "Blocked" },
      row({ reservationStatus: "confirmed", fieldProvenance: resolved.fieldProvenance })
    );
    expect(plan.action).toBe("none");
  });
});

// ── Fix 2 ──────────────────────────────────────────────────────────────────

describe("Fix 2 — detail occupancy uses Manila 'today'", () => {
  it("at 01:00 Manila on the checkout day the stay is departing_today, not in_house", async () => {
    // 2026-12-22 17:00 UTC == 2026-12-23 01:00 Manila. Checkout date 2026-12-23.
    vi.useFakeTimers();
    vi.setSystemTime(utc("2026-12-22T17:00:00Z"));
    db.guestStay.findUnique.mockResolvedValue(baseStay({ reservationStatus: "confirmed", needsReviewReason: null }));
    const body = await (await get()).json();
    expect(body.stay.occupancyStatus).toBe("departing_today");
  });
});

// ── Fix 3 ──────────────────────────────────────────────────────────────────

describe("Fix 3 — merged-away stays are read-only through the API", () => {
  for (const body of [
    { action: "updateDetails", guestFirstName: "Guest" },
    { action: "welcomeMessage", welcomeMessage: "Hi" },
    { action: "actualTimes", actualCheckInAt: "2026-12-20T14:00" },
    { action: "resolve", resolution: "confirmed" },
  ]) {
    it(`rejects ${body.action} on a merged-away stay`, async () => {
      db.guestStay.findUnique.mockResolvedValue(baseStay({ mergedIntoStayId: 3, reservationStatus: "cancelled" }));
      const res = await patch(body);
      expect(res.status).toBe(400);
      expect(db.guestStay.update).not.toHaveBeenCalled();
    });
  }
});

// ── Fix 4 ──────────────────────────────────────────────────────────────────

describe("Fix 4 — input validation", () => {
  it("rejects a non-string text field with 400", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    expect((await patch({ action: "updateDetails", guestFirstName: { evil: true } })).status).toBe(400);
    expect((await patch({ action: "updateDetails", guestPhone: 12345 })).status).toBe(400);
    expect(db.guestStay.update).not.toHaveBeenCalled();
  });

  it("unverifyFields cannot remove the reservationStatus lock or date provenance", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    expect((await patch({ action: "updateDetails", unverifyFields: ["reservationStatus"] })).status).toBe(400);
    expect((await patch({ action: "updateDetails", unverifyFields: ["checkInDate"] })).status).toBe(400);
    expect((await patch({ action: "updateDetails", unverifyFields: "guestPhone" })).status).toBe(400);
    expect(db.guestStay.update).not.toHaveBeenCalled();
  });

  it("unverifyFields still allows editable contact fields", () => {
    const plan = planAdminGuestDetailsUpdate(
      {
        guestFirstName: "Guest",
        guestLastName: null,
        guestPhone: null,
        guestEmail: null,
        guestCount: null,
        externalReservationCode: null,
        fieldProvenance: serializeFieldProvenance({ guestFirstName: { source: "manual", verified: true } }),
      },
      { unverifyFields: ["guestFirstName"] },
      1
    );
    expect(JSON.parse(plan.fieldProvenance).guestFirstName).toBeUndefined();
  });

  it("welcomeMessage that is neither string nor null is rejected", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    expect((await patch({ action: "welcomeMessage", welcomeMessage: 42 })).status).toBe(400);
    expect((await patch({ action: "welcomeMessage" })).status).toBe(400);
    expect(db.guestStay.update).not.toHaveBeenCalled();
  });

  it("actualTimes rejects non-string, non-null values", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    expect((await patch({ action: "actualTimes", actualCheckInAt: 123 })).status).toBe(400);
    expect((await patch({ action: "actualTimes", actualCheckOutAt: { x: 1 } })).status).toBe(400);
  });

  it("manual create rejects non-string dates and non-string text fields", async () => {
    expect((await create({ propertyId: 1, checkInDate: 20261220, checkOutDate: "2026-12-22" })).status).toBe(400);
    expect(
      (await create({ propertyId: 1, checkInDate: "2026-12-20", checkOutDate: "2026-12-22", guestFirstName: ["x"] })).status
    ).toBe(400);
    expect(db.guestStay.create).not.toHaveBeenCalled();
  });

  it("merge rejects stays on different properties", async () => {
    db.guestStay.findUnique.mockImplementation(({ where }: { where: { id: number } }) =>
      where.id === 7 ? baseStay({ propertyId: 10 }) : { id: 20, mergedIntoStayId: null, propertyId: 11 }
    );
    expect((await patch({ action: "merge", survivorId: 20 })).status).toBe(400);
    expect(() => validateMerge({ id: 1, mergedIntoStayId: null, propertyId: 1 }, { id: 2, mergedIntoStayId: null, propertyId: 2 })).toThrow(
      GuestStayAdminError
    );
  });

  it("merge still works for stays on the same property", async () => {
    db.guestStay.findUnique.mockImplementation(({ where }: { where: { id: number } }) =>
      where.id === 7 ? baseStay({ propertyId: 10 }) : { id: 20, mergedIntoStayId: null, propertyId: 10 }
    );
    expect((await patch({ action: "merge", survivorId: 20 })).status).toBe(200);
  });

  it("credential provider is validated like a reference", async () => {
    db.guestStay.findUnique.mockResolvedValue(
      baseStay({ reservationStatus: "confirmed", checkOutDate: utc("2099-01-03T00:00:00Z") })
    );
    expect((await assign({ credentialRef: "method:guest_phone_last4", provider: "1234" })).status).toBe(400);
    expect((await assign({ credentialRef: "method:guest_phone_last4", provider: "pin 12" })).status).toBe(400);
    expect((await assign({ credentialRef: "method:guest_phone_last4", provider: 7 })).status).toBe(400);
    expect(() => validateCredentialProvider("manual")).not.toThrow();
  });
});

// ── Fix 5 ──────────────────────────────────────────────────────────────────

describe("Fix 5 — standalone 4-digit runs are rejected", () => {
  it("rejects pin:1234 and 1234x even with no phone on file", () => {
    expect(() => validateCredentialRef("pin:1234")).toThrow(GuestStayAdminError);
    expect(() => validateCredentialRef("1234x")).toThrow(GuestStayAdminError);
    expect(() => validateCredentialRef("vendor-8871")).toThrow(GuestStayAdminError);
  });

  it("allows 5+ digit runs and the operational method reference", () => {
    expect(() => validateCredentialRef("vendor-88710")).not.toThrow();
    expect(() => validateCredentialRef("method:guest_phone_last4")).not.toThrow();
  });

  it("route rejects pin:1234 on a stay without a phone", async () => {
    db.guestStay.findUnique.mockResolvedValue(
      baseStay({ reservationStatus: "confirmed", guestPhone: null, checkOutDate: utc("2099-01-03T00:00:00Z") })
    );
    expect((await assign({ credentialRef: "pin:1234" })).status).toBe(400);
  });

  it("method label never displays digits", () => {
    expect(credentialMethodLabel("method:guest_phone_last4")).toBe("guest phone last four");
    expect(credentialMethodLabel("method:code_1234")).toBe("Manual method on file");
    expect(credentialMethodLabel("vendor-abc")).toBe("Vendor reference on file");
  });
});

// ── Fix 6 ──────────────────────────────────────────────────────────────────

describe("Fix 6 — cancelled/merged stays never show an active credential", () => {
  const stay = { checkOutDate: utc("2099-01-03T00:00:00Z"), actualCheckOutAt: null };
  it("cancelled stay → revoked", () => {
    expect(effectiveCredentialStatus({ status: "assigned" }, { ...stay, reservationStatus: "cancelled" }, utc("2026-12-21T00:00:00Z"))).toBe("revoked");
  });
  it("merged-away stay → revoked", () => {
    expect(
      effectiveCredentialStatus({ status: "assigned" }, { ...stay, reservationStatus: "confirmed", mergedIntoStayId: 4 }, utc("2026-12-21T00:00:00Z"))
    ).toBe("revoked");
  });
  it("confirmed stay unaffected", () => {
    expect(
      effectiveCredentialStatus({ status: "assigned" }, { ...stay, reservationStatus: "confirmed", mergedIntoStayId: null }, utc("2026-12-21T00:00:00Z"))
    ).toBe("assigned");
  });
  it("detail API shows revoked for a stay cancelled by the calendar sync", async () => {
    db.guestStay.findUnique.mockResolvedValue(
      baseStay({
        reservationStatus: "cancelled",
        checkInDate: utc("2099-01-01T00:00:00Z"),
        checkOutDate: utc("2099-01-03T00:00:00Z"),
        accessCredential: { provider: "manual", credentialRef: "method:guest_phone_last4", status: "assigned", assignedAt: new Date(), revokedAt: null },
      })
    );
    const body = await (await get()).json();
    expect(body.stay.credential.status).toBe("revoked");
  });
});

// ── Fix 7 ──────────────────────────────────────────────────────────────────

describe("Fix 7 — actual times round-trip in Asia/Manila", () => {
  it("formats a stored instant as Manila wall clock", () => {
    expect(toManilaDatetimeLocalValue(utc("2026-12-20T06:00:00Z"))).toBe("2026-12-20T14:00");
    expect(toManilaDatetimeLocalValue("2026-12-20T18:30:00Z")).toBe("2026-12-21T02:30");
    expect(toManilaDatetimeLocalValue(null)).toBe("");
  });

  it("parses datetime-local as Manila wall clock and zoned ISO as absolute", () => {
    expect(parseAdminActualTime("2026-12-20T14:00")?.toISOString()).toBe("2026-12-20T06:00:00.000Z");
    expect(parseAdminActualTime("2026-12-20T14:00:00Z")?.toISOString()).toBe("2026-12-20T14:00:00.000Z");
    expect(parseAdminActualTime("not-a-date")).toBeNull();
    expect(parseAdminActualTime("2026-02-31T10:00")).toBeNull();
  });

  it("route stores a datetime-local value as the Manila instant", async () => {
    db.guestStay.findUnique.mockResolvedValue(baseStay());
    const res = await patch({ action: "actualTimes", actualCheckInAt: "2026-12-20T14:00" });
    expect(res.status).toBe(200);
    expect((db.guestStay.update.mock.calls[0][0].data.actualCheckInAt as Date).toISOString()).toBe("2026-12-20T06:00:00.000Z");
  });
});
