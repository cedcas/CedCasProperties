"use client";
import { useState } from "react";
import { toPayrollTsv, type PayrollRowFields } from "@/lib/payroll/format";

/** Copies the run's table as tab-separated values (header + rows) for pasting into a spreadsheet. */
export default function CopyPayrollTableButton({ rows }: { rows: PayrollRowFields[] }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const tsv = toPayrollTsv(rows);
    try {
      await navigator.clipboard.writeText(tsv);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      console.error("[payroll] clipboard copy failed");
    }
  };

  return (
    <button
      onClick={handleCopy}
      className="flex items-center gap-2 bg-white border border-black/[.1] text-charcoal px-4 py-2.5 rounded-[10px] text-[13.5px] font-medium hover:bg-black/[.03] transition-colors"
    >
      <i className={`fa-solid ${copied ? "fa-check" : "fa-copy"} text-[12px]`} />
      {copied ? "Copied" : "Copy table"}
    </button>
  );
}
