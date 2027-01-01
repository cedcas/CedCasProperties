import Link from "next/link";
import { checkPermission } from "@/lib/admin-permissions";

export const dynamic = "force-dynamic";

/**
 * Admin Reports landing page. Phase 1 (Jan 2027, DEC-050) ships exactly one report —
 * Payroll — so this page is a thin index; a future report lives here as another card,
 * gated by the same `reports` permission module.
 */
export default async function ReportsPage() {
  const permission = await checkPermission("reports");

  if (!permission.ok) {
    return (
      <div className="p-6 lg:p-10 max-w-3xl mx-auto">
        <h1 className="font-serif font-semibold text-charcoal text-[1.8rem] mb-3">Reports</h1>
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

  return (
    <div className="p-6 lg:p-10 max-w-3xl mx-auto">
      <h1 className="font-serif font-semibold text-charcoal text-[1.8rem] mb-6">Reports</h1>
      <Link
        href="/admin/reports/payroll"
        className="flex items-center justify-between bg-white rounded-[16px] p-6 shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04] hover:border-forest/30 transition-colors"
      >
        <div>
          <div className="font-semibold text-charcoal text-[15px]">Payroll</div>
          <p className="text-charcoal/50 text-[13px] mt-1">Caretaker payroll table, by 1st/2nd half of the month.</p>
        </div>
        <i className="fa-solid fa-chevron-right text-charcoal/30" />
      </Link>
    </div>
  );
}
