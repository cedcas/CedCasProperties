import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { createMailer, FROM_ADDRESS } from "@/lib/email";
import { STRIPE_FEE_RATE } from "@/lib/pricing";
import { logAction, getIpFromRequest } from "@/lib/log";
import { formatStayDate } from "@/lib/dates";
import {
  materializeScheduledMessagesForBooking,
  flushDueScheduledMessages,
  cancelScheduledMessagesForBooking,
} from "@/lib/scheduler";
import { reconcileBookingDerivedBlocks, reconcileSource } from "@/lib/inventory-groups";
import { syncGuestStayFromBooking } from "@/lib/guest-stay-sync";
import { bookingBlocksAvailability, canAdminSetStatus } from "@/lib/booking-status";
import {
  formatConflictRange,
  getInventoryScopeConflicts,
  refreshExternalFeedForBooking,
  type Conflict,
} from "@/lib/availability";
import { withInventoryLock } from "@/lib/inventory-lock";
import { sendBookingConfirmedMeasurementEvent } from "@/lib/ga4-measurement-protocol";

/** Thrown inside the reactivation transaction to roll it back and report why. */
class ReactivationConflict extends Error {
  constructor(readonly conflicts: Conflict[]) {
    super("reactivation conflict");
  }
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const { status } = await req.json();

  const prev = await prisma.booking.findUnique({
    where: { id: Number(id) },
    select: { status: true, propertyId: true },
  });
  if (!prev) return NextResponse.json({ error: "Booking not found." }, { status: 404 });

  // Only the listed changes are made here. A request is approved or declined through
  // /api/admin/bookings/[id]/request, and an approved request becomes pending or
  // confirmed only when the guest pays — never by an admin setting the status.
  if (typeof status !== "string" || !canAdminSetStatus(prev.status, status)) {
    return NextResponse.json(
      {
        error: `A booking that is ${prev.status} cannot be changed to "${String(status)}" here.`,
        code: "invalid_transition",
      },
      { status: 409 }
    );
  }

  // A booking that is NOT holding its dates (cancelled) being moved back to a status that
  // does (pending / confirmed) claims those nights again — exactly like a new booking. In
  // the meantime they may have been sold, blocked or booked on a sibling listing, so this
  // takes the same inventory lock and availability check as booking creation, and writes
  // the sibling blocks in the same transaction. Every other transition is unchanged.
  const reactivating = !bookingBlocksAvailability(prev.status) && bookingBlocksAvailability(status);

  let booking;
  if (reactivating) {
    await refreshExternalFeedForBooking(prev.propertyId);
    try {
      booking = await withInventoryLock([prev.propertyId], async (tx) => {
        await tx.$queryRaw`SELECT id FROM \`Booking\` WHERE id = ${Number(id)} FOR UPDATE`;
        const current = await tx.booking.findUniqueOrThrow({
          where: { id: Number(id) },
          select: { status: true, propertyId: true, checkIn: true, checkOut: true },
        });
        // Someone else reactivated it first — nothing left to claim.
        if (!bookingBlocksAvailability(current.status)) {
          const conflicts = await getInventoryScopeConflicts({
            propertyId: current.propertyId,
            start: current.checkIn,
            end: current.checkOut,
            excludeBookingId: Number(id),
            db: tx,
          });
          if (conflicts.length > 0) throw new ReactivationConflict(conflicts);
        }
        const updated = await tx.booking.update({
          where: { id: Number(id) },
          data: { status },
          include: { property: true },
        });
        await reconcileSource(
          {
            kind: "booking",
            id: updated.id,
            propertyId: updated.propertyId,
            start: updated.checkIn,
            end: updated.checkOut,
            isActive: true,
          },
          { db: tx }
        );
        return updated;
      });
    } catch (err) {
      if (err instanceof ReactivationConflict) {
        await logAction({
          actor: session.user.name ?? "Admin",
          actorRole: (session.user.role ?? "admin") as "admin" | "manager",
          actorId: parseInt(session.user.id),
          action: `Refused to change booking #${id} from "${prev.status}" to "${status}" — its dates are no longer available`,
          module: "bookings",
          target: `booking-${id}`,
          ipAddress: getIpFromRequest(req),
          metadata: { bookingId: id, conflicts: err.conflicts.map((c) => ({ label: c.label, range: formatConflictRange(c) })) },
        });
        return NextResponse.json(
          {
            error: `This booking's dates are no longer available, so it stays ${prev.status}.`,
            code: "conflict",
            conflicts: err.conflicts.map((c) => ({ label: c.label, range: formatConflictRange(c), kind: c.kind })),
          },
          { status: 409 }
        );
      }
      throw err;
    }
  } else {
    booking = await prisma.booking.update({
      where: { id: Number(id) },
      data: { status },
      include: { property: true },
    });
  }

  const becameConfirmed = prev.status !== "confirmed" && status === "confirmed";
  const leftConfirmed = prev.status === "confirmed" && status !== "confirmed";

  await logAction({
    actor: session.user.name ?? "Admin",
    actorRole: (session.user.role ?? "admin") as "admin" | "manager",
    actorId: parseInt(session.user.id),
    action: `Updated booking #${id} status to "${status}"`,
    module: "bookings",
    target: `booking-${id}`,
    ipAddress: getIpFromRequest(req),
    metadata: { bookingId: id, previousStatus: prev.status, newStatus: status, propertyName: booking.property.name },
  });

  // Send confirmation email to guest when status moves to "confirmed"
  if (status === "confirmed") {
    const fmtDate = (d: Date) => formatStayDate(d, { weekday: "short", year: "numeric", month: "long", day: "numeric" });
    const nights = Math.ceil((booking.checkOut.getTime() - booking.checkIn.getTime()) / 86400000);

    // Build itemized price breakdown from stored booking fields
    const nightlyTotal = Number(booking.nightlyTotal ?? booking.totalPrice);
    const discountAmount = Number(booking.discountAmount ?? 0);
    const stripeFee = Number(booking.stripeFee ?? 0);
    const totalPrice = Number(booking.totalPrice);

    const nightlyRow = `<tr><td style="padding:4px 0;color:#888;font-size:13px">${nights} night${nights !== 1 ? "s" : ""} × ₱${(nightlyTotal / nights).toLocaleString(undefined, { maximumFractionDigits: 0 })}</td><td style="text-align:right;font-size:13px">₱${nightlyTotal.toLocaleString()}</td></tr>`;
    const discountRow = discountAmount > 0
      ? `<tr><td style="padding:4px 0;color:#2a7a2a;font-size:13px">Promo code (${booking.discountCode})</td><td style="text-align:right;font-size:13px;color:#2a7a2a">−₱${discountAmount.toLocaleString()}</td></tr>`
      : "";
    const stripeFeeRow = stripeFee > 0
      ? `<tr><td style="padding:4px 0;color:#888;font-size:13px">Stripe transaction fee (${(STRIPE_FEE_RATE * 100).toFixed(0)}%)</td><td style="text-align:right;font-size:13px">₱${stripeFee.toLocaleString()}</td></tr>`
      : "";
    const priceBreakdownHtml = `
      <table style="width:100%;font-size:14px;border-collapse:collapse;margin-top:8px">
        ${nightlyRow}
        ${discountRow}
        ${stripeFeeRow}
        <tr style="border-top:1px solid #e5e5e5">
          <td style="padding:8px 0 4px;font-weight:bold">Total</td>
          <td style="text-align:right;font-weight:bold;color:#335238">₱${totalPrice.toLocaleString()}</td>
        </tr>
      </table>`;

    try {
      const mailer = createMailer();
      await mailer.sendMail({
        from:    FROM_ADDRESS,
        to:      booking.guestEmail,
        subject: `Booking Confirmed – ${booking.property.name}`,
        html: `
          <div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;color:#335238">
            <div style="background:#335238;padding:24px 32px;border-radius:8px 8px 0 0;text-align:center">
              <h1 style="color:#fff;margin:0;font-size:22px">Your Stay is Confirmed! 🎉</h1>
              <p style="color:rgba(255,255,255,.75);margin:8px 0 0;font-size:14px">We look forward to welcoming you</p>
            </div>
            <div style="background:#fff;border:1px solid #e5e5e5;border-top:none;padding:28px 32px;border-radius:0 0 8px 8px">
              <p style="font-size:15px;margin-bottom:20px">Hi <strong>${booking.guestName}</strong>,</p>
              <p style="font-size:14px;color:#444;line-height:1.7;margin-bottom:24px">
                Great news! Your payment has been verified and your booking at <strong>${booking.property.name}</strong> is officially confirmed.
              </p>

              <div style="background:#FFF8FA;border-radius:8px;padding:20px 24px;margin-bottom:24px">
                <h2 style="margin:0 0 16px;font-size:15px;color:#335238">Booking Summary</h2>
                <table style="width:100%;font-size:14px;border-collapse:collapse">
                  <tr><td style="padding:5px 0;color:#666;width:130px">Property</td><td style="font-weight:bold">${booking.property.name}</td></tr>
                  <tr><td style="padding:5px 0;color:#666">Location</td><td>${booking.property.location}</td></tr>
                  <tr><td style="padding:5px 0;color:#666">Check-in</td><td><strong>${fmtDate(booking.checkIn)}</strong></td></tr>
                  <tr><td style="padding:5px 0;color:#666">Check-out</td><td><strong>${fmtDate(booking.checkOut)}</strong></td></tr>
                  <tr><td style="padding:5px 0;color:#666">Duration</td><td>${nights} night${nights !== 1 ? "s" : ""}</td></tr>
                  <tr><td style="padding:5px 0;color:#666">Guests</td><td>${booking.guests}</td></tr>
                </table>
                <div style="margin-top:12px;padding-top:12px;border-top:1px solid #f0e8f0">
                  <strong style="font-size:13px;color:#335238">Price Breakdown</strong>
                  ${priceBreakdownHtml}
                </div>
              </div>

              <p style="font-size:14px;color:#444;line-height:1.7;margin-bottom:20px">
                If you have any questions before your stay, don't hesitate to reach out to us:
              </p>
              <div style="font-size:14px;color:#444">
                📧 <a href="mailto:customerservice@haveninlipa.com" style="color:#335238">customerservice@haveninlipa.com</a><br/>
                📞 +639665224975
              </div>
              <div style="font-size:12px;color:#888;margin-top:4px">Calls 8 AM–5 PM (PH time); texts and email welcome anytime.</div>

              <div style="margin-top:28px;padding-top:20px;border-top:1px solid #e5e5e5;font-size:12px;color:#999;text-align:center">
                HavenInLipa — Stay in Style, Live in Comfort.<br/>
                Lipa City, Batangas, Philippines
              </div>
            </div>
          </div>
        `,
      });
    } catch (err) {
      console.error("Confirmation email failed:", err);
    }

    // Email to admin — confirmation summary
    try {
      const mailer = createMailer();
      await mailer.sendMail({
        from:    FROM_ADDRESS,
        to:      "customerservice@haveninlipa.com",
        subject: `Booking Confirmed – ${booking.property.name}`,
        html: `
          <div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;color:#335238">
            <div style="background:#335238;padding:24px 32px;border-radius:8px 8px 0 0">
              <h1 style="color:#fff;margin:0;font-size:20px">Booking Confirmed</h1>
              <p style="color:rgba(255,255,255,.7);margin:6px 0 0;font-size:13px">Payment verified — guest has been notified</p>
            </div>
            <div style="background:#fff;border:1px solid #e5e5e5;border-top:none;padding:28px 32px;border-radius:0 0 8px 8px">
              <table style="width:100%;font-size:14px;border-collapse:collapse">
                <tr><td style="padding:7px 0;color:#666;width:140px">Property</td><td style="font-weight:bold">${booking.property.name}</td></tr>
                <tr><td style="padding:7px 0;color:#666">Guest</td><td>${booking.guestName}</td></tr>
                <tr><td style="padding:7px 0;color:#666">Email</td><td><a href="mailto:${booking.guestEmail}">${booking.guestEmail}</a></td></tr>
                <tr><td style="padding:7px 0;color:#666">Phone</td><td>${booking.guestPhone}</td></tr>
                <tr><td style="padding:7px 0;color:#666">Check-in</td><td>${fmtDate(booking.checkIn)}</td></tr>
                <tr><td style="padding:7px 0;color:#666">Check-out</td><td>${fmtDate(booking.checkOut)}</td></tr>
                <tr><td style="padding:7px 0;color:#666">Duration</td><td>${nights} night${nights !== 1 ? "s" : ""}</td></tr>
                <tr><td style="padding:7px 0;color:#666">Guests</td><td>${booking.guests}</td></tr>
              </table>
              <div style="margin-top:16px;padding:14px;background:#F8FAF8;border-radius:6px;border:1px solid #e5e5e5">
                <strong style="font-size:13px">Price Breakdown</strong>
                ${priceBreakdownHtml}
              </div>
            </div>
          </div>
        `,
      });
    } catch (err) {
      console.error("Admin confirmation email failed:", err);
    }
  }

  // Guest Messaging: materialize auto QuickReplies when booking becomes confirmed,
  // then inline-flush any with sendAt already in the past (handles last-minute bookings).
  if (becameConfirmed) {
    try {
      await materializeScheduledMessagesForBooking(booking.id);
      await flushDueScheduledMessages({ bookingId: booking.id });
    } catch (err) {
      console.error("Scheduled message materialize/flush failed:", err);
    }

    // GA4 server-side reconciliation (off by default — see src/lib/ga4-measurement-protocol.ts).
    await sendBookingConfirmedMeasurementEvent({
      bookingId: booking.id,
      propertySlug: booking.property.slug,
      total: Number(booking.totalPrice),
      propertyName: booking.property.name,
      nights: Math.ceil((booking.checkOut.getTime() - booking.checkIn.getTime()) / 86400000),
    });
  }

  // If booking is no longer confirmed, cancel any pending scheduled sends.
  if (leftConfirmed) {
    try {
      await cancelScheduledMessagesForBooking(booking.id);
    } catch (err) {
      console.error("Scheduled message cancel failed:", err);
    }
  }

  // Shared inventory: re-derive this booking's sibling blocks against its NEW status.
  // Handles both directions — a booking that starts blocking creates sibling blocks, one
  // that stops blocking (cancelled) removes only its own. Unrelated overlapping blocks,
  // including manual maintenance on the same dates, are left untouched.
  // Runs unconditionally rather than only on the confirmed transitions, because pending
  // also blocks availability (see src/lib/booking-status.ts).
  try {
    await reconcileBookingDerivedBlocks(booking.id);
  } catch (err) {
    console.error("Inventory-group reconciliation failed:", err);
  }

  // UGSR one-way sync (Phase 1/P02): best-effort, covers every admin status transition
  // (confirm, cancel, reactivate) on the same booking row.
  try {
    await syncGuestStayFromBooking(prisma, booking.id);
  } catch (err) {
    console.error("Guest-stay sync failed:", err);
  }

  return NextResponse.json(booking);
}

// Lightweight field edits (admin notes). Kept separate from PUT, which carries the
// heavy status-transition side effects (confirmation emails, scheduler).
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const body = await req.json();

  // `notes` is the guest's own booking request — intentionally NOT editable here.
  const data: { adminNotes?: string | null; chargesNotes?: string | null } = {};
  if ("adminNotes" in body) {
    data.adminNotes = typeof body.adminNotes === "string" && body.adminNotes.trim() ? body.adminNotes.trim() : null;
  }
  if ("chargesNotes" in body) {
    data.chargesNotes = typeof body.chargesNotes === "string" && body.chargesNotes.trim() ? body.chargesNotes.trim() : null;
  }
  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "No editable fields provided" }, { status: 400 });
  }

  const booking = await prisma.booking.update({ where: { id: Number(id) }, data });

  await logAction({
    actor: session.user.name ?? "Admin",
    actorRole: (session.user.role ?? "admin") as "admin" | "manager",
    actorId: parseInt(session.user.id),
    action: `Updated booking #${id} notes`,
    module: "bookings",
    target: `booking-${id}`,
    ipAddress: getIpFromRequest(req),
    metadata: { fields: Object.keys(data) },
  });

  return NextResponse.json(booking);
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;

  // Count the sibling blocks this booking generated before they cascade away with it, so
  // the audit log records that those dates were reopened on the other listings.
  const derivedBlocks = await prisma.availabilityBlock.findMany({
    where: { sourceBookingId: Number(id), isSystemGenerated: true },
    select: { id: true, propertyId: true },
  });

  await prisma.booking.delete({ where: { id: Number(id) } });

  await logAction({
    actor: session.user.name ?? "Admin",
    actorRole: (session.user.role ?? "admin") as "admin" | "manager",
    actorId: parseInt(session.user.id),
    action: `Deleted booking #${id}${derivedBlocks.length > 0 ? ` (also removed ${derivedBlocks.length} shared-inventory block${derivedBlocks.length === 1 ? "" : "s"})` : ""}`,
    module: "bookings",
    target: `booking-${id}`,
    ipAddress: getIpFromRequest(req),
    ...(derivedBlocks.length > 0
      ? { metadata: { derivedBlockIds: derivedBlocks.map((b) => b.id), affectedPropertyIds: derivedBlocks.map((b) => b.propertyId) } }
      : {}),
  });

  return NextResponse.json({ success: true });
}
