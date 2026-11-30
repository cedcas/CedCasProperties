"use client";
import { Fragment, useState } from "react";
import type { DiscountCode } from "@prisma/client";
import { parsePropertyIds, parseAllowedWeekdays, describeDiscountLimits } from "@/lib/promo";

interface PropertyOption {
  id: number;
  name: string;
}

interface Props {
  initialCodes: DiscountCode[];
  properties: PropertyOption[];
}

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** `YYYY-MM-DD` for a date input value from a Prisma `DateTime | string | null` (serialized as ISO over JSON). */
function toDateInputValue(d: Date | string | null): string {
  if (!d) return "";
  return (typeof d === "string" ? d : d.toISOString()).slice(0, 10);
}

export default function DiscountCodesClient({ initialCodes, properties }: Props) {
  const [codes, setCodes] = useState<DiscountCode[]>(initialCodes);
  const [form, setForm] = useState({
    code: "", type: "percentage", value: "", maxUses: "", notes: "",
    validFrom: "", validUntil: "", minNights: "",
  });
  const [allowedWeekdays, setAllowedWeekdays] = useState<number[]>([]);
  const [scope, setScope] = useState<"all" | "specific">("all");
  const [selectedPropertyIds, setSelectedPropertyIds] = useState<number[]>([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  // Per-row editable notes + limits
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [notesDraft, setNotesDraft] = useState("");
  const [limitsDraft, setLimitsDraft] = useState({ validFrom: "", validUntil: "", minNights: "" });
  const [weekdaysDraft, setWeekdaysDraft] = useState<number[]>([]);
  const [savingNotes, setSavingNotes] = useState(false);
  const [savedNotesId, setSavedNotesId] = useState<number | null>(null);
  const [limitsError, setLimitsError] = useState("");

  const toggleNotes = (code: DiscountCode) => {
    if (expandedId === code.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(code.id);
    setNotesDraft(code.notes ?? "");
    setLimitsDraft({
      validFrom: toDateInputValue(code.validFrom),
      validUntil: toDateInputValue(code.validUntil),
      minNights: code.minNights != null ? String(code.minNights) : "",
    });
    setWeekdaysDraft(parseAllowedWeekdays(code.allowedWeekdays));
    setSavedNotesId(null);
    setLimitsError("");
  };

  const toggleDraftWeekday = (d: number) =>
    setWeekdaysDraft((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]));

  const saveNotes = async (code: DiscountCode) => {
    setSavingNotes(true);
    setSavedNotesId(null);
    setLimitsError("");
    if (limitsDraft.validFrom && limitsDraft.validUntil && limitsDraft.validFrom > limitsDraft.validUntil) {
      setLimitsError("Valid-from date must not be after the valid-until date.");
      setSavingNotes(false);
      return;
    }
    if (limitsDraft.minNights && (!Number.isInteger(Number(limitsDraft.minNights)) || Number(limitsDraft.minNights) < 2)) {
      setLimitsError("Minimum nights must be a whole number of 2 or more.");
      setSavingNotes(false);
      return;
    }
    try {
      const res = await fetch(`/api/admin/discount-codes/${code.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          notes: notesDraft,
          validFrom: limitsDraft.validFrom || null,
          validUntil: limitsDraft.validUntil || null,
          allowedWeekdays: weekdaysDraft,
          minNights: limitsDraft.minNights ? parseInt(limitsDraft.minNights, 10) : null,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setCodes((prev) => prev.map((c) => (c.id === data.id ? data : c)));
        setSavedNotesId(code.id);
      } else {
        setLimitsError(data.error ?? "Failed to save");
      }
    } finally {
      setSavingNotes(false);
    }
  };

  const togglePropertyId = (id: number) =>
    setSelectedPropertyIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const propertyNameById = (id: number) => properties.find((p) => p.id === id)?.name;

  const scopeLabel = (code: DiscountCode) => {
    const ids = parsePropertyIds(code.propertyIds);
    if (ids.length === 0) return "All properties";
    const names = ids.map((id) => propertyNameById(id) ?? `#${id}`);
    return names.join(", ");
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError("");
    setSuccess("");
    if (scope === "specific" && selectedPropertyIds.length === 0) {
      setError("Select at least one property, or choose 'All properties'.");
      setCreating(false);
      return;
    }
    if (form.validFrom && form.validUntil && form.validFrom > form.validUntil) {
      setError("Valid-from date must not be after the valid-until date.");
      setCreating(false);
      return;
    }
    if (form.minNights && (!Number.isInteger(Number(form.minNights)) || Number(form.minNights) < 2)) {
      setError("Minimum nights must be a whole number of 2 or more.");
      setCreating(false);
      return;
    }
    try {
      const res = await fetch("/api/admin/discount-codes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: form.code,
          type: form.type,
          value: parseFloat(form.value),
          maxUses: form.maxUses ? parseInt(form.maxUses) : null,
          propertyIds: scope === "specific" ? selectedPropertyIds : null,
          notes: form.notes,
          validFrom: form.validFrom || null,
          validUntil: form.validUntil || null,
          allowedWeekdays,
          minNights: form.minNights ? parseInt(form.minNights, 10) : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to create code");
      setCodes([data, ...codes]);
      setForm({ code: "", type: "percentage", value: "", maxUses: "", notes: "", validFrom: "", validUntil: "", minNights: "" });
      setAllowedWeekdays([]);
      setScope("all");
      setSelectedPropertyIds([]);
      setSuccess(`Promo code "${data.code}" created successfully.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Error creating code");
    } finally {
      setCreating(false);
    }
  };

  const toggleActive = async (code: DiscountCode) => {
    const res = await fetch(`/api/admin/discount-codes/${code.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: !code.isActive }),
    });
    if (res.ok) {
      const updated = await res.json();
      setCodes(codes.map((c) => (c.id === updated.id ? updated : c)));
    }
  };

  const deleteCode = async (id: number) => {
    if (!confirm("Delete this promo code?")) return;
    const res = await fetch(`/api/admin/discount-codes/${id}`, { method: "DELETE" });
    if (res.ok) setCodes(codes.filter((c) => c.id !== id));
  };

  const inputCls = "w-full px-3 py-2 rounded-[8px] border border-black/10 text-[14px] text-gray-800 focus:outline-none focus:border-forest focus:ring-2 focus:ring-forest/10";
  const labelCls = "text-[11px] font-semibold text-gray-500 uppercase tracking-wide mb-1 block";

  return (
    <div className="max-w-4xl">
      <div className="mb-8">
        <h1 className="text-[1.6rem] font-serif font-semibold text-charcoal">Discount Codes</h1>
        <p className="text-gray-500 text-[14px] mt-1">Create and manage promo codes. Discounts apply to nightly rates only — not to Stripe transaction fees.</p>
      </div>

      {/* Create form */}
      <div className="bg-white rounded-[16px] p-6 border border-black/[.08] shadow-sm mb-8">
        <h2 className="font-semibold text-charcoal mb-4">Create New Code</h2>
        <form onSubmit={handleCreate} className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div className="col-span-2 sm:col-span-1">
            <label className={labelCls}>Code *</label>
            <input
              type="text"
              required
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
              placeholder="WELCOME10"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Type *</label>
            <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className={inputCls}>
              <option value="percentage">Percentage (%)</option>
              <option value="fixed">Fixed (₱)</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Value *</label>
            <input
              type="number"
              required
              min={0.01}
              step={0.01}
              max={form.type === "percentage" ? 100 : undefined}
              value={form.value}
              onChange={(e) => setForm({ ...form, value: e.target.value })}
              placeholder={form.type === "percentage" ? "10" : "500"}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Max Uses</label>
            <input
              type="number"
              min={1}
              value={form.maxUses}
              onChange={(e) => setForm({ ...form, maxUses: e.target.value })}
              placeholder="Unlimited"
              className={inputCls}
            />
          </div>
          <div className="col-span-2 sm:col-span-4">
            <label className={labelCls}>Applies to</label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setScope("all")}
                className={`px-4 py-2 rounded-[8px] text-[13px] font-semibold border transition-colors ${scope === "all" ? "bg-forest text-white border-forest" : "bg-white text-gray-600 border-black/10 hover:border-forest"}`}
              >
                All properties
              </button>
              <button
                type="button"
                onClick={() => setScope("specific")}
                className={`px-4 py-2 rounded-[8px] text-[13px] font-semibold border transition-colors ${scope === "specific" ? "bg-forest text-white border-forest" : "bg-white text-gray-600 border-black/10 hover:border-forest"}`}
              >
                Specific properties
              </button>
            </div>
            {scope === "specific" && (
              <div className="mt-3 flex flex-wrap gap-2">
                {properties.length === 0 && (
                  <p className="text-gray-400 text-[13px]">No active properties to choose from.</p>
                )}
                {properties.map((p) => (
                  <button
                    type="button"
                    key={p.id}
                    onClick={() => togglePropertyId(p.id)}
                    className={`px-3 py-1.5 rounded-full text-[13px] font-medium border transition-colors ${selectedPropertyIds.includes(p.id) ? "bg-forest text-white border-forest" : "bg-white text-gray-600 border-black/10 hover:border-forest"}`}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="col-span-2 sm:col-span-2">
            <label className={labelCls}>Valid From <span className="normal-case font-normal text-gray-400">(optional)</span></label>
            <input
              type="date"
              value={form.validFrom}
              onChange={(e) => setForm({ ...form, validFrom: e.target.value })}
              className={inputCls}
            />
          </div>
          <div className="col-span-2 sm:col-span-2">
            <label className={labelCls}>Valid Until <span className="normal-case font-normal text-gray-400">(optional, inclusive)</span></label>
            <input
              type="date"
              value={form.validUntil}
              onChange={(e) => setForm({ ...form, validUntil: e.target.value })}
              className={inputCls}
            />
          </div>
          <div className="col-span-2 sm:col-span-2">
            <label className={labelCls}>Minimum Nights <span className="normal-case font-normal text-gray-400">(optional — 2 or more)</span></label>
            <input
              type="number"
              min={2}
              step={1}
              value={form.minNights}
              onChange={(e) => setForm({ ...form, minNights: e.target.value })}
              placeholder="No minimum"
              className={inputCls}
            />
          </div>
          <div className="col-span-2 sm:col-span-4">
            <label className={labelCls}>Allowed Nights <span className="normal-case font-normal text-gray-400">(optional — leave all unchecked for every night)</span></label>
            <div className="flex flex-wrap gap-2">
              {WEEKDAY_LABELS.map((label, d) => (
                <button
                  type="button"
                  key={d}
                  onClick={() => setAllowedWeekdays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]))}
                  className={`px-3 py-1.5 rounded-full text-[13px] font-medium border transition-colors ${allowedWeekdays.includes(d) ? "bg-forest text-white border-forest" : "bg-white text-gray-600 border-black/10 hover:border-forest"}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="col-span-2 sm:col-span-4">
            <label className={labelCls}>Notes</label>
            <textarea
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Optional — e.g. campaign name, who it's for, expiry reminder. Editable anytime."
              rows={2}
              className={`${inputCls} resize-y`}
            />
          </div>
          <div className="col-span-2 sm:col-span-4 flex items-center gap-3">
            <button
              type="submit"
              disabled={creating}
              className="px-5 py-2 bg-forest text-white rounded-[8px] text-[14px] font-semibold hover:bg-forest/90 disabled:opacity-50 transition-colors"
            >
              {creating ? "Creating…" : "Create Code"}
            </button>
            {error && <p className="text-red-600 text-[13px]">{error}</p>}
            {success && <p className="text-green-600 text-[13px]">{success}</p>}
          </div>
        </form>
      </div>

      {/* Codes list */}
      <div className="bg-white rounded-[16px] border border-black/[.08] shadow-sm overflow-hidden">
        <table className="w-full text-[14px]">
          <thead>
            <tr className="border-b border-black/[.06] bg-gray-50">
              <th className="text-left px-5 py-3 text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Code</th>
              <th className="text-left px-4 py-3 text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Type</th>
              <th className="text-left px-4 py-3 text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Value</th>
              <th className="text-left px-4 py-3 text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Applies To</th>
              <th className="text-left px-4 py-3 text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Limits</th>
              <th className="text-left px-4 py-3 text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Uses</th>
              <th className="text-left px-4 py-3 text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Status</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody>
            {codes.length === 0 && (
              <tr><td colSpan={8} className="px-5 py-8 text-center text-gray-400 text-[13px]">No promo codes yet.</td></tr>
            )}
            {codes.map((code) => (
              <Fragment key={code.id}>
              <tr className={`border-b border-black/[.04] hover:bg-gray-50/50 ${expandedId === code.id ? "" : "last:border-none"}`}>
                <td className="px-5 py-4 font-mono font-bold text-forest">{code.code}</td>
                <td className="px-4 py-4 text-gray-600 capitalize">{code.type}</td>
                <td className="px-4 py-4 font-semibold text-charcoal">
                  {code.type === "percentage" ? `${Number(code.value)}%` : `₱${Number(code.value).toLocaleString()}`}
                </td>
                <td className="px-4 py-4 text-gray-600 max-w-[220px]">
                  {parsePropertyIds(code.propertyIds).length === 0 ? (
                    <span className="text-gray-400">All properties</span>
                  ) : (
                    scopeLabel(code)
                  )}
                </td>
                <td className="px-4 py-4 text-gray-600 max-w-[200px]">
                  {describeDiscountLimits({
                    validFrom: code.validFrom,
                    validUntil: code.validUntil,
                    allowedWeekdays: parseAllowedWeekdays(code.allowedWeekdays),
                    minNights: code.minNights,
                  })}
                </td>
                <td className="px-4 py-4 text-gray-500">
                  {code.usageCount}{code.maxUses !== null ? ` / ${code.maxUses}` : ""}
                </td>
                <td className="px-4 py-4">
                  <button
                    onClick={() => toggleActive(code)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors ${code.isActive ? "bg-green-100 text-green-700 hover:bg-green-200" : "bg-gray-100 text-gray-500 hover:bg-gray-200"}`}
                  >
                    {code.isActive ? "Active" : "Inactive"}
                  </button>
                </td>
                <td className="px-4 py-4 text-right whitespace-nowrap">
                  <button
                    onClick={() => toggleNotes(code)}
                    title="Edit notes, date range or allowed nights"
                    className={`mr-3 transition-colors text-[13px] ${code.notes ? "text-gold hover:text-gold/80" : "text-gray-300 hover:text-gray-500"}`}
                  >
                    <i className={code.notes ? "fa-solid fa-note-sticky" : "fa-regular fa-note-sticky"} />
                  </button>
                  <button onClick={() => deleteCode(code.id)} className="text-red-400 hover:text-red-600 transition-colors text-[13px]">
                    <i className="fa-solid fa-trash" />
                  </button>
                </td>
              </tr>
              {expandedId === code.id && (
                <tr className="border-b border-black/[.04] last:border-none bg-gray-50/60">
                  <td colSpan={8} className="px-5 py-4">
                    <label className={labelCls}>Edit limits for {code.code}</label>
                    <div className="grid grid-cols-2 gap-4 mb-3 sm:grid-cols-4">
                      <div className="col-span-2 sm:col-span-2">
                        <label className={labelCls}>Valid From <span className="normal-case font-normal text-gray-400">(optional)</span></label>
                        <input
                          type="date"
                          value={limitsDraft.validFrom}
                          onChange={(e) => setLimitsDraft((p) => ({ ...p, validFrom: e.target.value }))}
                          className={inputCls}
                        />
                      </div>
                      <div className="col-span-2 sm:col-span-2">
                        <label className={labelCls}>Valid Until <span className="normal-case font-normal text-gray-400">(inclusive)</span></label>
                        <input
                          type="date"
                          value={limitsDraft.validUntil}
                          onChange={(e) => setLimitsDraft((p) => ({ ...p, validUntil: e.target.value }))}
                          className={inputCls}
                        />
                      </div>
                      <div className="col-span-2 sm:col-span-2">
                        <label className={labelCls}>Minimum Nights <span className="normal-case font-normal text-gray-400">(optional — 2 or more)</span></label>
                        <input
                          type="number"
                          min={2}
                          step={1}
                          value={limitsDraft.minNights}
                          onChange={(e) => setLimitsDraft((p) => ({ ...p, minNights: e.target.value }))}
                          placeholder="No minimum"
                          className={inputCls}
                        />
                      </div>
                    </div>
                    <div className="mb-3">
                      <label className={labelCls}>Allowed Nights <span className="normal-case font-normal text-gray-400">(leave all unchecked for every night)</span></label>
                      <div className="flex flex-wrap gap-2">
                        {WEEKDAY_LABELS.map((label, d) => (
                          <button
                            type="button"
                            key={d}
                            onClick={() => toggleDraftWeekday(d)}
                            className={`px-3 py-1.5 rounded-full text-[13px] font-medium border transition-colors ${weekdaysDraft.includes(d) ? "bg-forest text-white border-forest" : "bg-white text-gray-600 border-black/10 hover:border-forest"}`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <label className={labelCls}>Notes for {code.code}</label>
                    <textarea
                      value={notesDraft}
                      onChange={(e) => setNotesDraft(e.target.value)}
                      rows={3}
                      placeholder="Add anything — campaign, recipient, why it exists, when to retire it…"
                      className={`${inputCls} resize-y`}
                    />
                    {limitsError && <p className="text-red-600 text-[13px] mt-2">{limitsError}</p>}
                    <div className="mt-2 flex items-center gap-3">
                      <button
                        onClick={() => saveNotes(code)}
                        disabled={savingNotes}
                        className="px-4 py-1.5 bg-forest text-white rounded-[8px] text-[13px] font-semibold hover:bg-forest/90 disabled:opacity-50 transition-colors"
                      >
                        {savingNotes ? "Saving…" : "Save changes"}
                      </button>
                      <button
                        onClick={() => setExpandedId(null)}
                        className="text-gray-500 hover:text-gray-700 text-[13px]"
                      >
                        Close
                      </button>
                      {savedNotesId === code.id && !savingNotes && (
                        <span className="text-green-600 text-[13px]"><i className="fa-solid fa-check mr-1" />Saved</span>
                      )}
                    </div>
                  </td>
                </tr>
              )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
