"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

interface PropertyOption {
  id: number;
  name: string;
}

export default function NewGuestStayForm({ properties }: { properties: PropertyOption[] }) {
  const router = useRouter();
  const [form, setForm] = useState({
    propertyId: properties[0]?.id ?? 0,
    checkInDate: "",
    checkOutDate: "",
    guestFirstName: "",
    guestLastName: "",
    guestPhone: "",
    guestEmail: "",
    guestCount: "",
    externalReservationCode: "",
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setError("");
    setSaving(true);
    try {
      const res = await fetch("/api/admin/guest-stays", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          propertyId: form.propertyId,
          checkInDate: form.checkInDate,
          checkOutDate: form.checkOutDate,
          guestFirstName: form.guestFirstName || null,
          guestLastName: form.guestLastName || null,
          guestPhone: form.guestPhone || null,
          guestEmail: form.guestEmail || null,
          guestCount: form.guestCount ? Number(form.guestCount) : null,
          externalReservationCode: form.externalReservationCode || null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? "Could not create this stay.");
        return;
      }
      router.push(`/admin/guest-stays/${body.id}`);
      router.refresh();
    } catch {
      setError("A network error occurred. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white rounded-[16px] p-6 shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04] space-y-4">
      <p className="text-[13px] text-charcoal/55 bg-cream/40 rounded-[10px] px-4 py-2.5">
        For a walk-in, phone booking, or manual Airbnb entry. This does <strong>not</strong> block the calendar or
        affect availability — it is a registry record only.
      </p>

      {error && <div role="alert" className="bg-red-50 border border-red-200 text-red-700 text-[13px] px-4 py-3 rounded-[10px]">{error}</div>}

      <div>
        <label className={labelCls}>Property</label>
        <select value={form.propertyId} onChange={(e) => setForm((f) => ({ ...f, propertyId: Number(e.target.value) }))} className={`${inputCls} bg-white`}>
          {properties.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className={labelCls}>Check-in</label>
          <input type="date" value={form.checkInDate} onChange={(e) => setForm((f) => ({ ...f, checkInDate: e.target.value }))} className={inputCls} />
        </div>
        <div>
          <label className={labelCls}>Check-out</label>
          <input type="date" value={form.checkOutDate} onChange={(e) => setForm((f) => ({ ...f, checkOutDate: e.target.value }))} className={inputCls} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className={labelCls}>First name</label>
          <input value={form.guestFirstName} onChange={(e) => setForm((f) => ({ ...f, guestFirstName: e.target.value }))} className={inputCls} />
        </div>
        <div>
          <label className={labelCls}>Last name</label>
          <input value={form.guestLastName} onChange={(e) => setForm((f) => ({ ...f, guestLastName: e.target.value }))} className={inputCls} />
        </div>
        <div>
          <label className={labelCls}>Phone</label>
          <input type="tel" value={form.guestPhone} onChange={(e) => setForm((f) => ({ ...f, guestPhone: e.target.value }))} className={inputCls} />
        </div>
        <div>
          <label className={labelCls}>Email</label>
          <input type="email" value={form.guestEmail} onChange={(e) => setForm((f) => ({ ...f, guestEmail: e.target.value }))} className={inputCls} />
        </div>
        <div>
          <label className={labelCls}>Guests</label>
          <input type="number" min={1} max={50} value={form.guestCount} onChange={(e) => setForm((f) => ({ ...f, guestCount: e.target.value }))} className={inputCls} />
        </div>
        <div>
          <label className={labelCls}>Reservation code</label>
          <input value={form.externalReservationCode} onChange={(e) => setForm((f) => ({ ...f, externalReservationCode: e.target.value }))} className={inputCls} />
        </div>
      </div>

      <button
        onClick={submit}
        disabled={saving || !form.propertyId || !form.checkInDate || !form.checkOutDate}
        className="px-4 py-2.5 rounded-[10px] bg-forest text-white text-[13.5px] font-medium hover:bg-forest/90 disabled:opacity-40 transition-colors"
      >
        {saving ? "Creating…" : "Create Guest Stay"}
      </button>
    </div>
  );
}

const inputCls = "w-full border border-black/[.1] rounded-[9px] px-3 py-2.5 text-[13.5px] text-charcoal focus:outline-none focus:ring-2 focus:ring-forest/30";
const labelCls = "block text-[12px] font-semibold text-charcoal/60 uppercase tracking-wide mb-1.5";
