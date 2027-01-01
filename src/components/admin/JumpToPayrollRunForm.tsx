"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

/** Navigates to any run's detail page (e.g. to backfill a past run not in the list below). */
export default function JumpToPayrollRunForm() {
  const router = useRouter();
  const [month, setMonth] = useState("");
  const [half, setHalf] = useState<"1" | "2">("1");

  const go = () => {
    if (!/^\d{4}-\d{2}$/.test(month)) return;
    router.push(`/admin/reports/payroll/${month}-H${half}`);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <input
        type="month"
        value={month}
        onChange={(e) => setMonth(e.target.value)}
        required
        className="border border-black/[.1] rounded-[8px] px-2.5 py-1.5 text-[12.5px]"
      />
      <select
        value={half}
        onChange={(e) => setHalf(e.target.value as "1" | "2")}
        className="border border-black/[.1] rounded-[8px] px-2.5 py-1.5 text-[12.5px] bg-white"
      >
        <option value="1">1st half (1–15)</option>
        <option value="2">2nd half (16–end)</option>
      </select>
      <button type="submit" className="px-3 py-1.5 rounded-[8px] text-[12.5px] font-medium bg-charcoal/90 text-white hover:bg-charcoal transition-colors">
        Go
      </button>
    </form>
  );
}
