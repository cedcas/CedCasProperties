import Link from "next/link";
import { checkPermission } from "@/lib/admin-permissions";
import { listPayrollRuns } from "@/lib/payroll-admin";
import JumpToPayrollRunForm from "@/components/admin/JumpToPayrollRunForm";

export const dynamic = "force-dynamic";

const STATUS_BADGE: Record<string, string> = {
  locked: "bg-forest/15 text-forest",
  draft: "bg-amber-100 text-amber-700",
  not_generated: "bg-gray-100 text-gray-500",
};

const STATUS_LABEL: Record<string, string> = {
  locked: "Locked",
  draft: "Draft",
  not_generated: "Not generated",
};

function formatManila(date: Date | null): string {
  if (!date) return "—";
  return new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" }).format(date);
}

function halfLabel(half: number): string {
  return half === 1 ? "1st half (1–15)" : "2nd half (16–end)";
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export default async function PayrollReportPage() {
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

  const runs = await listPayrollRuns();

  return (
    <div className="p-6 lg:p-10 max-w-5xl mx-auto">
      <div className="mb-6">
        <h1 className="font-serif font-semibold text-charcoal text-[1.8rem]">Payroll</h1>
        <p className="text-charcoal/45 text-[14px] mt-1">
          Caretaker payroll, by 1st half (1st–15th) and 2nd half (16th–end of month) of each month, Asia/Manila.
        </p>
      </div>

      <div className="bg-white rounded-[16px] p-5 shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04] mb-6">
        <div className="text-[12px] font-semibold text-charcoal/50 uppercase tracking-wide mb-2">Jump to / backfill a run</div>
        <JumpToPayrollRunForm />
      </div>

      <div className="bg-white rounded-[16px] shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04] overflow-hidden">
        {runs.length === 0 ? (
          <div className="py-16 text-center">
            <i className="fa-solid fa-file-invoice-dollar text-charcoal/20 text-[3rem] mb-4 block" />
            <p className="text-charcoal/40 text-[15px]">No payroll runs yet — use the form above to generate one.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px]">
              <thead>
                <tr className="border-b border-black/[.06] bg-[#F8F9FA]">
                  {["Month", "Half", "Status", "Total Nights", "Generated", ""].map((h) => (
                    <th key={h} className="text-left px-5 py-3.5 text-[11px] font-semibold text-charcoal/50 uppercase tracking-wide">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[.05]">
                {runs.map((run) => (
                  <tr key={run.runKey} className="hover:bg-[#FAFAFA] transition-colors">
                    <td className="px-5 py-4 text-[13.5px] text-charcoal font-medium">{MONTH_NAMES[run.month - 1]} {run.year}</td>
                    <td className="px-5 py-4 text-[13px] text-charcoal/70">{halfLabel(run.half)}</td>
                    <td className="px-5 py-4">
                      <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${STATUS_BADGE[run.status]}`}>
                        {STATUS_LABEL[run.status]}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-[13px] text-charcoal/70">{run.totalNights}</td>
                    <td className="px-5 py-4 text-[12px] text-charcoal/55">
                      {run.lockedAt ? `Locked ${formatManila(run.lockedAt)}` : run.generatedAt ? formatManila(run.generatedAt) : "—"}
                    </td>
                    <td className="px-5 py-4">
                      <Link href={`/admin/reports/payroll/${run.runKey}`} className="text-[12px] font-semibold text-forest hover:underline">View</Link>
                    </td>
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
