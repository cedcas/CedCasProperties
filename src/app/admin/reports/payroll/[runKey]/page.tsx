import Link from "next/link";
import { checkPermission } from "@/lib/admin-permissions";
import { parseRunKey } from "@/lib/payroll/allocate-nights";
import { getPayrollRunDetail } from "@/lib/payroll-admin";
import { formatBookingDate, formatCalendarDate, PAYROLL_COLUMNS } from "@/lib/payroll/format";
import CopyPayrollTableButton from "@/components/admin/CopyPayrollTableButton";
import PayrollRunGenerateActions from "@/components/admin/PayrollRunGenerateActions";

export const dynamic = "force-dynamic";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export default async function PayrollRunDetailPage({ params }: { params: Promise<{ runKey: string }> }) {
  const { runKey } = await params;
  const permission = await checkPermission("reports");

  if (!permission.ok) {
    return (
      <div className="p-6 lg:p-10 max-w-3xl mx-auto">
        <h1 className="font-serif font-semibold text-charcoal text-[1.8rem] mb-3">Payroll</h1>
        <div className="bg-white rounded-[16px] p-6 shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04]">
          <p className="text-[13.5px] text-charcoal/70">
            {permission.status === 403
              ? "Your account does not have the Reports permission. An admin can switch it on for you under Users."
              : "Your sign-in could not be verified. Sign out and sign in again."}
          </p>
        </div>
      </div>
    );
  }

  let parts;
  try {
    parts = parseRunKey(runKey);
  } catch {
    return (
      <div className="p-6 lg:p-10 max-w-3xl mx-auto">
        <p className="text-charcoal/60 text-[14px]">Unknown run: {runKey}.</p>
        <Link href="/admin/reports/payroll" className="text-forest text-[13px] font-semibold hover:underline">← Back to Payroll</Link>
      </div>
    );
  }

  const detail = await getPayrollRunDetail(runKey);
  const halfLabel = parts.half === 1 ? "1st half (1–15)" : "2nd half (16–end)";

  return (
    <div className="p-6 lg:p-10 max-w-6xl mx-auto">
      <Link href="/admin/reports/payroll" className="text-charcoal/45 text-[13px] hover:text-charcoal mb-3 inline-block">← Payroll</Link>
      <div className="mb-6 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="font-serif font-semibold text-charcoal text-[1.8rem]">
            {MONTH_NAMES[parts.month - 1]} {parts.year} — {halfLabel}
          </h1>
          <p className="text-charcoal/45 text-[14px] mt-1">
            {detail.rows.length} row{detail.rows.length !== 1 ? "s" : ""} · {detail.totalNights} total night{detail.totalNights !== 1 ? "s" : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <CopyPayrollTableButton rows={detail.rows} />
          {detail.status !== "locked" && <PayrollRunGenerateActions runKey={runKey} status={detail.status} />}
        </div>
      </div>

      {detail.status === "locked" && (
        <div className="mb-4 px-4 py-2.5 rounded-[10px] bg-forest/10 text-forest text-[13px] font-medium flex items-center gap-2">
          <i className="fa-solid fa-lock text-[12px]" />
          Locked {detail.lockedAt ? `on ${new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" }).format(detail.lockedAt)}` : ""} Asia/Manila — this snapshot never changes when bookings are edited later.
        </div>
      )}
      {detail.status === "draft" && (
        <div className="mb-4 px-4 py-2.5 rounded-[10px] bg-amber-50 text-amber-700 text-[13px] font-medium flex items-center gap-2">
          <i className="fa-solid fa-pen text-[12px]" />
          Draft — saved, but not locked. Regenerating replaces these rows with current data.
        </div>
      )}
      {detail.status === "not_generated" && (
        <div className="mb-4 px-4 py-2.5 rounded-[10px] bg-gray-100 text-gray-600 text-[13px] font-medium flex items-center gap-2">
          <i className="fa-solid fa-eye text-[12px]" />
          Preview only — this run has not been generated or saved yet. Nothing below is stored.
        </div>
      )}

      <div className="bg-white rounded-[16px] shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04] overflow-hidden">
        {detail.rows.length === 0 ? (
          <div className="py-16 text-center">
            <i className="fa-solid fa-file-invoice-dollar text-charcoal/20 text-[3rem] mb-4 block" />
            <p className="text-charcoal/40 text-[15px]">No stays in this run.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px]">
              <thead>
                <tr className="border-b border-black/[.06] bg-[#F8F9FA]">
                  {PAYROLL_COLUMNS.map((h) => (
                    <th key={h} className="text-left px-5 py-3.5 text-[11px] font-semibold text-charcoal/50 uppercase tracking-wide">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[.05]">
                {detail.rows.map((row, i) => (
                  <tr key={i} className="hover:bg-[#FAFAFA] transition-colors">
                    <td className="px-5 py-4 text-[13px] text-charcoal font-medium whitespace-nowrap">{row.confirmationCode || "—"}</td>
                    <td className="px-5 py-4 text-[13px] text-charcoal/70 whitespace-nowrap">{formatBookingDate(row.bookingDate)}</td>
                    <td className="px-5 py-4 text-[13px] text-charcoal/70 whitespace-nowrap">{formatCalendarDate(row.startDate)}</td>
                    <td className="px-5 py-4 text-[13px] text-charcoal/70 whitespace-nowrap">{formatCalendarDate(row.endDate)}</td>
                    <td className="px-5 py-4 text-[13px] text-charcoal/70">{row.nights}</td>
                    <td className="px-5 py-4 text-[13px] text-charcoal/70">{row.guestName || "—"}</td>
                    <td className="px-5 py-4 text-[13px] text-charcoal/70">{row.listing}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
