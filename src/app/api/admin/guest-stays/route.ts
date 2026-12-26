import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { checkPermission, permissionDenied } from "@/lib/admin-permissions";
import { getIpFromRequest, logAction } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { todayInManila, rangesOverlap } from "@/lib/dates";
import { getHouseForSlug, HOUSE_CODES, type HouseCode } from "@/lib/property-house-hours";
import { computeOccupancyStatus } from "@/lib/guest-stay";
import {
  GUEST_STAY_VIEWS,
  GuestStayAdminError,
  filterGuestStays,
  planManualGuestStayCreate,
  type GuestStayFilterRow,
  type GuestStayView,
} from "@/lib/guest-stay-admin";

export const dynamic = "force-dynamic";

const GUEST_STAY_SELECT = {
  id: true,
  publicId: true,
  propertyId: true,
  property: { select: { slug: true, name: true } },
  sourceChannel: true,
  guestFirstName: true,
  guestLastName: true,
  checkInDate: true,
  checkOutDate: true,
  actualCheckInAt: true,
  actualCheckOutAt: true,
  reservationStatus: true,
  needsReviewReason: true,
  mergedIntoStayId: true,
  dataCompletenessStatus: true,
  lockAssignmentStatus: true,
  createdAt: true,
} as const;

type GuestStayRow = Awaited<ReturnType<typeof prisma.guestStay.findMany<{ select: typeof GUEST_STAY_SELECT }>>>[number];

/** Public-list shape: NEVER phone, email, or any credential reference (spec §6.2). */
function toListRow(row: GuestStayRow, todayManila: Date) {
  return {
    id: row.id,
    publicId: row.publicId,
    guestName: [row.guestFirstName, row.guestLastName].filter(Boolean).join(" ") || null,
    propertySlug: row.property.slug,
    propertyName: row.property.name,
    house: getHouseForSlug(row.property.slug),
    sourceChannel: row.sourceChannel,
    checkInDate: row.checkInDate,
    checkOutDate: row.checkOutDate,
    reservationStatus: row.reservationStatus,
    occupancyStatus: computeOccupancyStatus(row, todayManila),
    dataCompletenessStatus: row.dataCompletenessStatus,
    lockAssignmentStatus: row.lockAssignmentStatus,
    mergedIntoStayId: row.mergedIntoStayId,
  };
}

function toFilterRow(row: GuestStayRow): GuestStayFilterRow {
  return {
    reservationStatus: row.reservationStatus,
    checkInDate: row.checkInDate,
    checkOutDate: row.checkOutDate,
    actualCheckInAt: row.actualCheckInAt,
    actualCheckOutAt: row.actualCheckOutAt,
    mergedIntoStayId: row.mergedIntoStayId,
    propertySlug: row.property.slug,
    sourceChannel: row.sourceChannel,
    dataCompletenessStatus: row.dataCompletenessStatus,
  };
}

function parseDateParam(value: string | null): Date | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  return isNaN(d.getTime()) ? undefined : d;
}

// GET /api/admin/guest-stays?view=&house=&channel=&reservationStatus=&dateFrom=&dateTo=&page=
export async function GET(req: NextRequest) {
  const permission = await checkPermission("guestStays");
  if (!permission.ok) return permissionDenied(permission);

  const { searchParams } = new URL(req.url);
  const viewParam = searchParams.get("view");
  const view = viewParam && (GUEST_STAY_VIEWS as readonly string[]).includes(viewParam) ? (viewParam as GuestStayView) : undefined;
  if (viewParam && !view) return NextResponse.json({ error: "Unknown view." }, { status: 400 });

  const houseParam = searchParams.get("house");
  const house = houseParam && (HOUSE_CODES as readonly string[]).includes(houseParam) ? (houseParam as HouseCode) : undefined;
  if (houseParam && !house) return NextResponse.json({ error: "Unknown house." }, { status: 400 });

  const channel = searchParams.get("channel") ?? undefined;
  const reservationStatus = searchParams.get("reservationStatus") ?? undefined;
  const dateFrom = parseDateParam(searchParams.get("dateFrom"));
  const dateTo = parseDateParam(searchParams.get("dateTo"));
  const page = Math.max(1, parseInt(searchParams.get("page") ?? "1") || 1);
  const limit = 50;

  const rows = await prisma.guestStay.findMany({ select: GUEST_STAY_SELECT, orderBy: { checkInDate: "desc" } });
  const today = todayInManila();

  // Combine each DB row with its pure-filter projection so filterGuestStays (tested in
  // isolation against plain data) stays the single source of truth for view/filter logic —
  // the DB row rides along as an extra property so the match can be mapped back to a
  // display row afterward.
  type Combined = GuestStayFilterRow & { dbRow: GuestStayRow };
  const combined: Combined[] = rows.map((row) => ({ ...toFilterRow(row), dbRow: row }));

  const matchedWithView = filterGuestStays(combined, { view, house, channel, reservationStatus, dateFrom, dateTo }, today);

  const total = matchedWithView.length;
  const pageRows = matchedWithView.slice((page - 1) * limit, page * limit).map((r) => toListRow(r.dbRow, today));

  const counts: Record<GuestStayView, number> = {
    upcoming_arrivals: 0,
    current_stays: 0,
    upcoming_departures: 0,
    completed_stays: 0,
    cancelled_stays: 0,
    incomplete_records: 0,
    needs_review: 0,
  };
  for (const v of GUEST_STAY_VIEWS) {
    counts[v] = filterGuestStays(combined, { house, channel, reservationStatus, dateFrom, dateTo, view: v }, today).length;
  }

  return NextResponse.json({ stays: pageRows, total, page, limit, counts });
}

// POST /api/admin/guest-stays — create a manual (walk-in/phone/manual-entry) stay. Never
// writes Booking/AvailabilityBlock/ExternalCalendarEvent and never affects availability.
export async function POST(req: NextRequest) {
  const permission = await checkPermission("guestStays");
  if (!permission.ok) return permissionDenied(permission);

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    body = parsed;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  try {
    const propertyId = Number(body.propertyId);
    if (!Number.isInteger(propertyId) || propertyId < 1) {
      return NextResponse.json({ error: "A property is required." }, { status: 400 });
    }
    const property = await prisma.property.findUnique({ where: { id: propertyId }, select: { id: true, name: true } });
    if (!property) return NextResponse.json({ error: "Property not found." }, { status: 404 });

    if (typeof body.checkInDate !== "string" || typeof body.checkOutDate !== "string") {
      return NextResponse.json({ error: "Enter valid check-in and check-out dates." }, { status: 400 });
    }
    if (body.guestCount !== undefined && body.guestCount !== null && typeof body.guestCount !== "number") {
      return NextResponse.json({ error: "Guest count must be a whole number between 1 and 50." }, { status: 400 });
    }
    const checkInDate = body.checkInDate;
    const checkOutDate = body.checkOutDate;

    const candidates = await prisma.guestStay.findMany({
      where: { propertyId, reservationStatus: { not: "cancelled" }, mergedIntoStayId: null },
      select: { checkInDate: true, checkOutDate: true },
    });
    const parsedIn = new Date(checkInDate);
    const parsedOut = new Date(checkOutDate);
    const hasOverlap =
      !isNaN(parsedIn.getTime()) &&
      !isNaN(parsedOut.getTime()) &&
      candidates.some((c) => c.checkInDate && c.checkOutDate && rangesOverlap(parsedIn, parsedOut, c.checkInDate, c.checkOutDate));

    const plan = planManualGuestStayCreate(
      {
        propertyId,
        checkInDate,
        checkOutDate,
        guestFirstName: body.guestFirstName as string | null | undefined,
        guestLastName: body.guestLastName as string | null | undefined,
        guestPhone: body.guestPhone as string | null | undefined,
        guestEmail: body.guestEmail as string | null | undefined,
        guestCount: body.guestCount != null ? Number(body.guestCount) : undefined,
        externalReservationCode: body.externalReservationCode as string | null | undefined,
        status: body.status === "needs_review" ? "needs_review" : undefined,
      },
      permission.actor.id,
      hasOverlap
    );

    const created = await prisma.guestStay.create({ data: plan });

    await logAction({
      actor: permission.actor.name,
      actorRole: permission.actor.role,
      actorId: permission.actor.id,
      action: `Created manual guest stay for ${property.name}${hasOverlap ? " (flagged — overlaps an existing stay)" : ""}`,
      module: "guestStays",
      target: `guest-stay-${created.id}`,
      ipAddress: getIpFromRequest(req),
      metadata: { propertyId, sourceChannel: "manual", hasOverlap },
    });

    try {
      revalidatePath("/admin/guest-stays");
    } catch {
      // Not in a request scope (tests) — nothing to refresh.
    }

    return NextResponse.json({ id: created.id, publicId: created.publicId }, { status: 201 });
  } catch (err) {
    if (err instanceof GuestStayAdminError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    console.error("[guest-stays] create failed:", err);
    return NextResponse.json({ error: "Could not create this stay." }, { status: 500 });
  }
}
