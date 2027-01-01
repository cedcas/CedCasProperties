"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

interface Props {
  runKey: string;
  /** "not_generated" offers "Generate draft" + "Generate & lock"; "draft" offers "Regenerate draft" + "Lock this run". */
  status: "not_generated" | "draft";
}

export default function PayrollRunGenerateActions({ runKey, status }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState<"draft" | "lock" | null>(null);
  const [error, setError] = useState("");

  const run = async (lock: boolean) => {
    setBusy(lock ? "lock" : "draft");
    setError("");
    try {
      const res = await fetch(`/api/admin/reports/payroll/${runKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lock }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Could not generate this run.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not generate this run.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex items-center gap-2">
      {error && <span className="text-[12px] text-red-600">{error}</span>}
      <button
        onClick={() => run(false)}
        disabled={busy !== null}
        className="flex items-center gap-2 bg-white border border-black/[.1] text-charcoal px-4 py-2.5 rounded-[10px] text-[13.5px] font-medium hover:bg-black/[.03] transition-colors disabled:opacity-50"
      >
        <i className="fa-solid fa-arrows-rotate text-[12px]" />
        {status === "draft" ? (busy === "draft" ? "Regenerating…" : "Regenerate draft") : busy === "draft" ? "Generating…" : "Generate draft"}
      </button>
      <button
        onClick={() => run(true)}
        disabled={busy !== null}
        className="flex items-center gap-2 bg-forest text-white px-4 py-2.5 rounded-[10px] text-[13.5px] font-medium hover:bg-forest/90 transition-colors shadow-sm disabled:opacity-50"
      >
        <i className="fa-solid fa-lock text-[12px]" />
        {status === "draft" ? (busy === "lock" ? "Locking…" : "Lock this run") : busy === "lock" ? "Generating…" : "Generate & lock"}
      </button>
    </div>
  );
}
