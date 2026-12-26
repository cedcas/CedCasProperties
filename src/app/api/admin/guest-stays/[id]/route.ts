import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { checkPermission, permissionDenied } from "@/lib/admin-permissions";
import { getIpFromRequest, logAction } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { getHouseForSlug } from "@/lib/property-house-hours";
import { computeOccupancyStatus, parseFieldProvenance, type ProvenanceField } from "@/lib/guest-stay";
import { todayInManila } from "@/lib/dates";
import {
  GuestStayAdminError,
  planAdminGuestDetailsUpdate,
  planResolveNeedsReview,
  planMergeGuestStay,
  validateMerge,
  effectiveCredentialStatus,
  credentialMethodLabel,
  parseAdminActualTime,
} from "@/lib/guest-stay-admin";

export const dynamic = "force-dynamic";

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

const DETAIL_INCLUDE = {
  property: { select: { slug: true, name: true } },
  accessCredential: true,
} satisfies Prisma.GuestStayInclude;

type DetailRow = Prisma.GuestStayGetPayload<{ include: typeof DETAIL_INCLUDE }>;

async function toDetail(row: DetailRow) {
  const now = new Date();
  const today = todayInManila(now);
  const syncState = row.propertyId
    ? await prisma.externalCalendarSyncState.findUnique({
        where: { propertyId: row.propertyId },
        select: { lastSyncedAt: true, lastStatus: true, lastError: true },
      })
    : null;

  const credential = row.accessCredential
    ? {
        provider: row.accessCredential.provider,
        status: effectiveCredentialStatus(
          row.accessCredential,
          {
            checkOutDate: row.checkOutDate,
            actualCheckOutAt: row.actualCheckOutAt,
            reservationStatus: row.reservationStatus,
            mergedIntoStayId: row.mergedIntoStayId,
          },
          now
        ),
        methodLabel: credentialMethodLabel(row.accessCredential.credentialRef),
        assignedAt: row.accessCredential.assignedAt,
        revokedAt: row.accessCredential.revokedAt,
      }
    : null;

  return {
    id: row.id,
    publicId: row.publicId,
    propertyId: row.propertyId,
    propertySlug: row.property.slug,
    propertyName: row.property.name,
    house: getHouseForSlug(row.property.slug),
    sourceChannel: row.sourceChannel,
    bookingId: row.bookingId,
    externalCalendarEventId: row.externalCalendarEventId,
    guestFirstName: row.guestFirstName,
    guestLastName: row.guestLastName,
    guestPhone: row.guestPhone,
    guestEmail: row.guestEmail,
    guestCount: row.guestCount,
    checkInDate: row.checkInDate,
    checkOutDate: row.checkOutDate,
    actualCheckInAt: row.actualCheckInAt,
    actualCheckOutAt: row.actualCheckOutAt,
    reservationStatus: row.reservationStatus,
    needsReviewReason: row.needsReviewReason,
    externalReservationCode: row.externalReservationCode,
    welcomeMessage: row.welcomeMessage,
    lockAssignmentStatus: row.lockAssignmentStatus,
    dataCompletenessStatus: row.dataCompletenessStatus,
    fieldProvenance: parseFieldProvenance(row.fieldProvenance),
    lastSyncedFromSourceAt: row.lastSyncedFromSourceAt,
    mergedIntoStayId: row.mergedIntoStayId,
    occupancyStatus: computeOccupancyStatus(row, today),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    syncState,
    credential,
    /** Dates are read-only here for hil/airbnb stays — see spec §6.3 item "Source-controlled fields". */
    datesEditable: row.sourceChannel === "manual",
  };
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const permission = await checkPermission("guestStays");
  if (!permission.ok) return permissionDenied(permission);

  const id = parseId((await params).id);
  if (!id) return NextResponse.json({ error: "Guest stay not found." }, { status: 404 });

  const row = await prisma.guestStay.findUnique({ where: { id }, include: DETAIL_INCLUDE });
  if (!row) return NextResponse.json({ error: "Guest stay not found." }, { status: 404 });

  return NextResponse.json({ stay: await toDetail(row) });
}

/** Revokes a stay's active (assigned/pending) credential as part of a cancellation/merge. */
async function revokeActiveCredentialTx(tx: Prisma.TransactionClient, guestStayId: number, now: Date) {
  const credential = await tx.guestStayAccessCredential.findUnique({ where: { guestStayId } });
  if (!credential || credential.status === "revoked") return;
  await tx.guestStayAccessCredential.update({
    where: { guestStayId },
    data: { status: "revoked", revokedAt: now },
  });
  await tx.guestStay.update({ where: { id: guestStayId }, data: { lockAssignmentStatus: "revoked" } });
}

// PATCH /api/admin/guest-stays/[id] — action-based, mirroring the amend route's shape:
//   { action: "updateDetails", ... }        → guest contact + reservation code merge
//   { action: "welcomeMessage", welcomeMessage }
//   { action: "actualTimes", actualCheckInAt?, actualCheckOutAt? }
//   { action: "resolve", resolution: "confirmed" | "cancelled" }
//   { action: "merge", survivorId }
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const permission = await checkPermission("guestStays");
  if (!permission.ok) return permissionDenied(permission);

  const id = parseId((await params).id);
  if (!id) return NextResponse.json({ error: "Guest stay not found." }, { status: 404 });

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    body = parsed;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  try {
    const existing = await prisma.guestStay.findUnique({ where: { id } });
    if (!existing) return NextResponse.json({ error: "Guest stay not found." }, { status: 404 });

    // Review fix: a merged-away stay is read-only (the UI says so; enforce it server-side).
    if (
      existing.mergedIntoStayId !== null &&
      ["updateDetails", "welcomeMessage", "actualTimes", "resolve"].includes(String(body.action))
    ) {
      return NextResponse.json(
        { error: "This stay was merged into another stay and is read-only.", code: "merged_away" },
        { status: 400 }
      );
    }

    if (body.action === "updateDetails") {
      // Never accept a client-supplied fieldProvenance or sourceChannel/status override —
      // only the allow-listed contact fields below are ever read from the body.
      if (body.unverifyFields !== undefined) {
        if (!Array.isArray(body.unverifyFields) || body.unverifyFields.some((f) => typeof f !== "string")) {
          return NextResponse.json({ error: "Invalid request." }, { status: 400 });
        }
      }
      if (body.guestCount !== undefined && body.guestCount !== null && typeof body.guestCount !== "number") {
        return NextResponse.json({ error: "Guest count must be a whole number between 1 and 50." }, { status: 400 });
      }
      const plan = planAdminGuestDetailsUpdate(
        existing,
        {
          guestFirstName: body.guestFirstName as string | null | undefined,
          guestLastName: body.guestLastName as string | null | undefined,
          guestPhone: body.guestPhone as string | null | undefined,
          guestEmail: body.guestEmail as string | null | undefined,
          guestCount: body.guestCount != null ? Number(body.guestCount) : undefined,
          externalReservationCode: body.externalReservationCode as string | null | undefined,
          unverifyFields: Array.isArray(body.unverifyFields) ? (body.unverifyFields as ProvenanceField[]) : undefined,
        },
        permission.actor.id
      );
      await prisma.guestStay.update({ where: { id }, data: plan });
      await logAction({
        actor: permission.actor.name,
        actorRole: permission.actor.role,
        actorId: permission.actor.id,
        action: "Updated guest stay details",
        module: "guestStays",
        target: `guest-stay-${id}`,
        ipAddress: getIpFromRequest(req),
        metadata: { fieldsChanged: Object.keys(body).filter((k) => k !== "action") },
      });
      refresh(id);
      return NextResponse.json({ ok: true });
    }

    if (body.action === "welcomeMessage") {
      if (body.welcomeMessage !== null && typeof body.welcomeMessage !== "string") {
        return NextResponse.json({ error: "Welcome message must be text." }, { status: 400 });
      }
      const welcomeMessage =
        typeof body.welcomeMessage === "string" && body.welcomeMessage.trim() ? body.welcomeMessage.slice(0, 2000) : null;
      await prisma.guestStay.update({ where: { id }, data: { welcomeMessage } });
      await logAction({
        actor: permission.actor.name,
        actorRole: permission.actor.role,
        actorId: permission.actor.id,
        action: "Updated guest stay welcome message",
        module: "guestStays",
        target: `guest-stay-${id}`,
        ipAddress: getIpFromRequest(req),
      });
      refresh(id);
      return NextResponse.json({ ok: true });
    }

    if (body.action === "actualTimes") {
      const data: { actualCheckInAt?: Date | null; actualCheckOutAt?: Date | null } = {};
      for (const key of ["actualCheckInAt", "actualCheckOutAt"] as const) {
        if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
        const raw = body[key];
        if (raw === null || raw === "") {
          data[key] = null;
          continue;
        }
        // datetime-local values are Asia/Manila wall-clock time (review fix).
        const parsed = typeof raw === "string" ? parseAdminActualTime(raw) : null;
        if (!parsed) return NextResponse.json({ error: "Invalid date." }, { status: 400 });
        data[key] = parsed;
      }
      await prisma.guestStay.update({ where: { id }, data });
      await logAction({
        actor: permission.actor.name,
        actorRole: permission.actor.role,
        actorId: permission.actor.id,
        action: "Recorded actual check-in/check-out for guest stay",
        module: "guestStays",
        target: `guest-stay-${id}`,
        ipAddress: getIpFromRequest(req),
      });
      refresh(id);
      return NextResponse.json({ ok: true });
    }

    if (body.action === "resolve") {
      const resolution = body.resolution === "confirmed" || body.resolution === "cancelled" ? body.resolution : null;
      if (!resolution) return NextResponse.json({ error: "resolution must be 'confirmed' or 'cancelled'." }, { status: 400 });
      const plan = planResolveNeedsReview(existing, resolution, permission.actor.id);
      await prisma.$transaction(async (tx) => {
        await tx.guestStay.update({ where: { id }, data: plan });
        if (resolution === "cancelled") await revokeActiveCredentialTx(tx, id, new Date());
      });
      await logAction({
        actor: permission.actor.name,
        actorRole: permission.actor.role,
        actorId: permission.actor.id,
        action: `Resolved guest stay reconciliation as ${resolution}`,
        module: "guestStays",
        target: `guest-stay-${id}`,
        ipAddress: getIpFromRequest(req),
      });
      refresh(id);
      return NextResponse.json({ ok: true });
    }

    if (body.action === "merge") {
      const survivorId = Number(body.survivorId);
      if (!Number.isInteger(survivorId) || survivorId < 1) {
        return NextResponse.json({ error: "A surviving stay is required." }, { status: 400 });
      }
      const survivor = await prisma.guestStay.findUnique({
        where: { id: survivorId },
        select: { id: true, mergedIntoStayId: true, propertyId: true },
      });
      if (!survivor) return NextResponse.json({ error: "Surviving stay not found." }, { status: 404 });
      validateMerge(
        { id: existing.id, mergedIntoStayId: existing.mergedIntoStayId, propertyId: existing.propertyId },
        survivor
      );

      const plan = planMergeGuestStay(existing, survivor.id, permission.actor.id);
      await prisma.$transaction(async (tx) => {
        await tx.guestStay.update({ where: { id }, data: plan });
        await revokeActiveCredentialTx(tx, id, new Date());
      });
      await logAction({
        actor: permission.actor.name,
        actorRole: permission.actor.role,
        actorId: permission.actor.id,
        action: `Merged guest stay into #${survivor.id}`,
        module: "guestStays",
        target: `guest-stay-${id}`,
        ipAddress: getIpFromRequest(req),
        metadata: { survivorId: survivor.id },
      });
      refresh(id);
      refresh(survivor.id);
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (err) {
    if (err instanceof GuestStayAdminError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    console.error(`[guest-stays] #${id} action failed:`, err);
    return NextResponse.json({ error: "The change could not be saved." }, { status: 500 });
  }
}

function refresh(id: number) {
  try {
    revalidatePath(`/admin/guest-stays/${id}`);
    revalidatePath("/admin/guest-stays");
  } catch {
    // Not in a request scope (tests) — nothing to refresh.
  }
}
