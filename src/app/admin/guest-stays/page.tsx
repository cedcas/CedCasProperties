import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { checkPermission } from "@/lib/admin-permissions";
import { todayInManila, formatStayDate } from "@/lib/dates";
import { getHouseForSlug, HOUSE_CODES, type HouseCode } from "@/lib/property-house-hours";
import { computeOccupancyStatus } from "@/lib/guest-stay";
import {
  GUEST_STAY_VIEWS,
  GUEST_STAYS_PAGE_SIZE,
  filterGuestStays,
  resolveGuestStaysPage,
  type GuestStayFilterRow,
  type GuestStayView,
} from "@/lib/guest-stay-admin";

export const dynamic = "force-dynamic";

const VIEW_LABELS: Record<GuestStayView, string> = {
  upcoming_arrivals: "Upcoming Arrivals",
  current_stays: "Current Stays",
  upcoming_departures: "Upcoming Departures",
  completed_stays: "Completed Stays",
  cancelled_stays: "Cancelled Stays",
  incomplete_records: "Incomplete Records",
  needs_review: "Needs Review",
};

const OCCUPANCY_BADGE: Record<string, string> = {
  vacant: "bg-gray-100 text-gray-500",
  upcoming: "bg-blue-100 text-blue-700",
  arriving_today: "bg-amber-100 text-amber-700",
  in_house: "bg-forest/15 text-forest",
  departing_today: "bg-gold/20 text-gold",
  completed: "bg-gray-100 text-gray-500",
};

interface SearchParams {
  view?: string;
  house?: string;
  channel?: string;
  reservationStatus?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: string;
}

export default async function GuestStaysPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const permission = await checkPermission("guestStays");

  if (!permission.ok) {
    return (
      <div className="p-6 lg:p-10 max-w-3xl mx-auto">
        <h1 className="font-serif font-semibold text-charcoal text-[1.8rem] mb-3">Guest Stays</h1>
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

  const params = await searchParams;
  const view = params.view && (GUEST_STAY_VIEWS as readonly string[]).includes(params.view) ? (params.view as GuestStayView) : undefined;
  const house = params.house && (HOUSE_CODES as readonly string[]).includes(params.house) ? (params.house as HouseCode) : undefined;
  const channel = params.channel || undefined;
  const reservationStatus = params.reservationStatus || undefined;
  const dateFrom = params.dateFrom ? new Date(params.dateFrom) : undefined;
  const dateTo = params.dateTo ? new Date(params.dateTo) : undefined;
  const PAGE_SIZE = GUEST_STAYS_PAGE_SIZE;

  const rows = await prisma.guestStay.findMany({
    include: { property: { select: { slug: true, name: true } } },
    orderBy: { checkInDate: "desc" },
  });
  const today = todayInManila();

  type Combined = GuestStayFilterRow & { dbRow: (typeof rows)[number] };
  const combined: Combined[] = rows.map((row) => ({
    reservationStatus: row.reservationStatus,
    checkInDate: row.checkInDate,
    checkOutDate: row.checkOutDate,
    actualCheckInAt: row.actualCheckInAt,
    actualCheckOutAt: row.actualCheckOutAt,
    mergedIntoStayId: row.mergedIntoStayId,
    propertySlug: row.property.slug,
    sourceChannel: row.sourceChannel,
    dataCompletenessStatus: row.dataCompletenessStatus,
    dbRow: row,
  }));

  const filters = { view, house, channel, reservationStatus, dateFrom, dateTo };
  const matched = filterGuestStays(combined, filters, today);
  const total = matched.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = resolveGuestStaysPage(params.page, total, PAGE_SIZE);
  const pageRows = matched.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const rangeStart = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(page * PAGE_SIZE, total);

  const counts: Record<GuestStayView, number> = Object.fromEntries(
    GUEST_STAY_VIEWS.map((v) => [v, filterGuestStays(combined, { ...filters, view: v }, today).length])
  ) as Record<GuestStayView, number>;

  const qs = (overrides: Partial<SearchParams>) => {
    const next = { ...params, ...overrides, page: undefined };
    const sp = new URLSearchParams(Object.entries(next).filter(([, v]) => v) as [string, string][]);
    return `/admin/guest-stays${sp.toString() ? `?${sp.toString()}` : ""}`;
  };

  /** Preserves the current view/filters, overriding only `page` — unlike `qs` above, which
   *  always drops `page` (the right behavior when a filter itself changes, resetting to
   *  page 1). */
  const pageHref = (targetPage: number) => {
    const next = { ...params, page: targetPage > 1 ? String(targetPage) : undefined };
    const sp = new URLSearchParams(Object.entries(next).filter(([, v]) => v) as [string, string][]);
    return `/admin/guest-stays${sp.toString() ? `?${sp.toString()}` : ""}`;
  };

  return (
    <div className="p-6 lg:p-10 max-w-7xl mx-auto">
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="font-serif font-semibold text-charcoal text-[1.8rem]">Guest Stays</h1>
          <p className="text-charcoal/45 text-[14px] mt-1">{total} stay{total !== 1 ? "s" : ""} in this view</p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/admin/guest-stays/api-clients"
            className="flex items-center gap-2 bg-white border border-black/[.1] text-charcoal px-4 py-2.5 rounded-[10px] text-[13.5px] font-medium hover:bg-black/[.03] transition-colors"
          >
            <i className="fa-solid fa-key text-[12px]" />
            API Clients
          </Link>
          <Link
            href="/admin/guest-stays/new"
            className="flex items-center gap-2 bg-forest text-white px-4 py-2.5 rounded-[10px] text-[13.5px] font-medium hover:bg-forest/90 transition-colors shadow-sm"
          >
            <i className="fa-solid fa-plus text-[12px]" />
            Add Manual Stay
          </Link>
        </div>
      </div>

      {/* View tabs */}
      <div className="flex flex-wrap gap-2 mb-5">
        <Link
          href={qs({ view: undefined })}
          className={`px-3 py-1.5 rounded-full text-[12.5px] font-medium transition-colors ${!view ? "bg-charcoal text-white" : "bg-white border border-black/[.08] text-charcoal/60 hover:bg-black/[.03]"}`}
        >
          All
        </Link>
        {GUEST_STAY_VIEWS.map((v) => (
          <Link
            key={v}
            href={qs({ view: v })}
            className={`px-3 py-1.5 rounded-full text-[12.5px] font-medium transition-colors ${view === v ? "bg-charcoal text-white" : "bg-white border border-black/[.08] text-charcoal/60 hover:bg-black/[.03]"}`}
          >
            {VIEW_LABELS[v]} <span className="opacity-60">({counts[v]})</span>
          </Link>
        ))}
      </div>

      {/* Secondary filters */}
      <form className="flex flex-wrap gap-2 mb-6 items-center" action="/admin/guest-stays" method="get">
        {view && <input type="hidden" name="view" value={view} />}
        <select name="house" defaultValue={house ?? ""} className="border border-black/[.1] rounded-[8px] px-2.5 py-1.5 text-[12.5px] bg-white">
          <option value="">All houses</option>
          {HOUSE_CODES.map((h) => (
            <option key={h} value={h}>{h}</option>
          ))}
        </select>
        <select name="channel" defaultValue={channel ?? ""} className="border border-black/[.1] rounded-[8px] px-2.5 py-1.5 text-[12.5px] bg-white">
          <option value="">All channels</option>
          <option value="hil">HIL direct</option>
          <option value="airbnb">Airbnb</option>
          <option value="manual">Manual</option>
        </select>
        <input type="date" name="dateFrom" defaultValue={params.dateFrom ?? ""} className="border border-black/[.1] rounded-[8px] px-2.5 py-1.5 text-[12.5px]" />
        <span className="text-charcoal/30 text-[12px]">to</span>
        <input type="date" name="dateTo" defaultValue={params.dateTo ?? ""} className="border border-black/[.1] rounded-[8px] px-2.5 py-1.5 text-[12.5px]" />
        <button type="submit" className="px-3 py-1.5 rounded-[8px] text-[12.5px] font-medium bg-charcoal/90 text-white hover:bg-charcoal transition-colors">
          Apply
        </button>
      </form>

      <div className="bg-white rounded-[16px] shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04] overflow-hidden">
        {pageRows.length === 0 ? (
          <div className="py-16 text-center">
            <i className="fa-solid fa-door-open text-charcoal/20 text-[3rem] mb-4 block" />
            <p className="text-charcoal/40 text-[15px]">No guest stays match this view.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px]">
              <thead>
                <tr className="border-b border-black/[.06] bg-[#F8F9FA]">
                  {["Guest", "Listing", "House", "Channel", "Dates", "Status", "Occupancy", "Completeness", "Lock", ""].map((h) => (
                    <th key={h} className="text-left px-5 py-3.5 text-[11px] font-semibold text-charcoal/50 uppercase tracking-wide">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[.05]">
                {pageRows.map(({ dbRow: row }) => {
                  const occupancy = computeOccupancyStatus(row, today);
                  const house2 = getHouseForSlug(row.property.slug);
                  const guestName = [row.guestFirstName, row.guestLastName].filter(Boolean).join(" ") || "—";
                  return (
                    <tr key={row.id} className="hover:bg-[#FAFAFA] transition-colors">
                      <td className="px-5 py-4 text-[13.5px] text-charcoal font-medium">{guestName}</td>
                      <td className="px-5 py-4 text-[13px] text-charcoal/70">{row.property.name}</td>
                      <td className="px-5 py-4 text-[12.5px] text-charcoal/60">{house2 ?? "—"}</td>
                      <td className="px-5 py-4 text-[12.5px] text-charcoal/60 capitalize">{row.sourceChannel}</td>
                      <td className="px-5 py-4 text-[12px] text-charcoal/60">
                        {row.checkInDate ? formatStayDate(row.checkInDate, { month: "numeric", day: "numeric", year: "numeric" }) : "—"} →{" "}
                        {row.checkOutDate ? formatStayDate(row.checkOutDate, { month: "numeric", day: "numeric", year: "numeric" }) : "—"}
                      </td>
                      <td className="px-5 py-4">
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-black/[.05] text-charcoal/70">{row.reservationStatus}</span>
                      </td>
                      <td className="px-5 py-4">
                        <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${OCCUPANCY_BADGE[occupancy] ?? "bg-gray-100 text-gray-500"}`}>
                          {occupancy.replace(/_/g, " ")}
                        </span>
                      </td>
                      <td className="px-5 py-4 text-[12px] text-charcoal/55 capitalize">{row.dataCompletenessStatus}</td>
                      <td className="px-5 py-4 text-[12px] text-charcoal/55 capitalize">{row.lockAssignmentStatus}</td>
                      <td className="px-5 py-4">
                        <Link href={`/admin/guest-stays/${row.id}`} className="text-[12px] font-semibold text-forest hover:underline">View</Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {total > 0 && (
        <div className="flex items-center justify-between mt-4 text-[12.5px] text-charcoal/60">
          <span>
            Showing {rangeStart}–{rangeEnd} of {total} · Page {page} of {totalPages}
          </span>
          <div className="flex items-center gap-2">
            {page > 1 ? (
              <Link href={pageHref(page - 1)} className="px-3 py-1.5 rounded-[7px] border border-black/[.1] text-charcoal/70 hover:bg-black/[.03] transition-colors">
                Previous
              </Link>
            ) : (
              <span className="px-3 py-1.5 rounded-[7px] border border-black/[.1] text-charcoal/30 cursor-not-allowed">Previous</span>
            )}
            {page < totalPages ? (
              <Link href={pageHref(page + 1)} className="px-3 py-1.5 rounded-[7px] border border-black/[.1] text-charcoal/70 hover:bg-black/[.03] transition-colors">
                Next
              </Link>
            ) : (
              <span className="px-3 py-1.5 rounded-[7px] border border-black/[.1] text-charcoal/30 cursor-not-allowed">Next</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
