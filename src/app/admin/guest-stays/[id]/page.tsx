import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { checkPermission } from "@/lib/admin-permissions";
import { getHouseForSlug } from "@/lib/property-house-hours";
import { computeOccupancyStatus, parseFieldProvenance } from "@/lib/guest-stay";
import { effectiveCredentialStatus, credentialMethodLabel } from "@/lib/guest-stay-admin";
import { todayInManila } from "@/lib/dates";
import GuestStayAdminEditor from "@/components/admin/GuestStayAdminEditor";

export const dynamic = "force-dynamic";

export default async function GuestStayDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const permission = await checkPermission("guestStays");

  if (!permission.ok) {
    return (
      <div className="p-6 lg:p-10 max-w-3xl mx-auto">
        <h1 className="font-serif font-semibold text-charcoal text-[1.8rem] mb-3">Guest Stay</h1>
        <div className="bg-white rounded-[16px] p-6 shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04]">
          <p className="text-[13.5px] text-charcoal/70">
            {permission.status === 403
              ? "Your account does not have the Guest Stays permission. An admin can switch it on for you under Users."
              : "Your sign-in could not be verified. Sign out and sign in again."}
          </p>
        </div>
      </div>
    );
  }

  const { id: idParam } = await params;
  const id = Number(idParam);
  if (!Number.isInteger(id) || id < 1) notFound();

  const row = await prisma.guestStay.findUnique({
    where: { id },
    include: { property: { select: { slug: true, name: true } }, accessCredential: true },
  });
  if (!row) notFound();

  const syncState = await prisma.externalCalendarSyncState.findUnique({
    where: { propertyId: row.propertyId },
    select: { lastSyncedAt: true, lastStatus: true, lastError: true },
  });

  const now = new Date();
  const detail = {
    id: row.id,
    publicId: row.publicId,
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
    checkInDate: row.checkInDate?.toISOString() ?? null,
    checkOutDate: row.checkOutDate?.toISOString() ?? null,
    actualCheckInAt: row.actualCheckInAt?.toISOString() ?? null,
    actualCheckOutAt: row.actualCheckOutAt?.toISOString() ?? null,
    reservationStatus: row.reservationStatus,
    needsReviewReason: row.needsReviewReason,
    externalReservationCode: row.externalReservationCode,
    welcomeMessage: row.welcomeMessage,
    lockAssignmentStatus: row.lockAssignmentStatus,
    dataCompletenessStatus: row.dataCompletenessStatus,
    fieldProvenance: parseFieldProvenance(row.fieldProvenance),
    lastSyncedFromSourceAt: row.lastSyncedFromSourceAt?.toISOString() ?? null,
    mergedIntoStayId: row.mergedIntoStayId,
    occupancyStatus: computeOccupancyStatus(row, todayInManila(now)),
    syncState: syncState
      ? { lastSyncedAt: syncState.lastSyncedAt?.toISOString() ?? null, lastStatus: syncState.lastStatus, lastError: syncState.lastError }
      : null,
    credential: row.accessCredential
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
          assignedAt: row.accessCredential.assignedAt?.toISOString() ?? null,
          revokedAt: row.accessCredential.revokedAt?.toISOString() ?? null,
        }
      : null,
    datesEditable: row.sourceChannel === "manual",
  };

  const guestName = [row.guestFirstName, row.guestLastName].filter(Boolean).join(" ") || "Guest Stay";

  return (
    <div className="p-6 lg:p-10 max-w-4xl mx-auto">
      <div className="mb-6">
        <Link href="/admin/guest-stays" className="text-[12.5px] text-charcoal/45 hover:text-forest transition-colors inline-flex items-center gap-1.5">
          <i className="fa-solid fa-arrow-left text-[11px]" /> Back to Guest Stays
        </Link>
      </div>
      <div className="mb-6">
        <h1 className="font-serif font-semibold text-charcoal text-[1.8rem]">{guestName}</h1>
        <p className="text-charcoal/45 text-[14px] mt-1">
          Stay #{row.id} · {row.property.name} {detail.house ? `· ${detail.house}` : ""}
        </p>
      </div>
      <GuestStayAdminEditor stay={detail} />
    </div>
  );
}
