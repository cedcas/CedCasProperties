"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toManilaDatetimeLocalValue } from "@/lib/guest-stay-admin";

export interface ProvenanceEntry {
  source: string;
  verified: boolean;
  verifiedAt?: string;
  verifiedBy?: number;
}

export interface GuestStayDetail {
  id: number;
  publicId: string;
  propertyName: string;
  house: string | null;
  sourceChannel: string;
  bookingId: number | null;
  externalCalendarEventId: number | null;
  guestFirstName: string | null;
  guestLastName: string | null;
  guestPhone: string | null;
  guestEmail: string | null;
  guestCount: number | null;
  checkInDate: string | null;
  checkOutDate: string | null;
  actualCheckInAt: string | null;
  actualCheckOutAt: string | null;
  reservationStatus: string;
  needsReviewReason: string | null;
  externalReservationCode: string | null;
  welcomeMessage: string | null;
  lockAssignmentStatus: string;
  dataCompletenessStatus: string;
  fieldProvenance: Record<string, ProvenanceEntry>;
  lastSyncedFromSourceAt: string | null;
  mergedIntoStayId: number | null;
  occupancyStatus: string;
  syncState: { lastSyncedAt: string | null; lastStatus: string | null; lastError: string | null } | null;
  credential: { provider: string; status: string; methodLabel: string; assignedAt: string | null; revokedAt: string | null } | null;
  datesEditable: boolean;
}

/** "This stay was found/updated by the system" vs. "an admin confirmed this" — same visual
 *  distinction GuestStayEditor already needs for amendment eligibility, reused here. */
function ProvenanceBadge({ entry }: { entry?: ProvenanceEntry }) {
  if (!entry) return null;
  return (
    <span
      className={`ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${entry.verified ? "bg-forest/15 text-forest" : "bg-black/[.06] text-charcoal/45"}`}
      title={entry.verifiedAt ? `Verified ${new Date(entry.verifiedAt).toLocaleString("en-PH")}` : undefined}
    >
      {entry.verified ? "admin-verified" : entry.source.replace(/_/g, " ")}
    </span>
  );
}

export default function GuestStayAdminEditor({ stay }: { stay: GuestStayDetail }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState("");

  const [details, setDetails] = useState({
    guestFirstName: stay.guestFirstName ?? "",
    guestLastName: stay.guestLastName ?? "",
    guestPhone: stay.guestPhone ?? "",
    guestEmail: stay.guestEmail ?? "",
    guestCount: stay.guestCount != null ? String(stay.guestCount) : "",
    externalReservationCode: stay.externalReservationCode ?? "",
  });
  const [welcomeMessage, setWelcomeMessage] = useState(stay.welcomeMessage ?? "");
  // Stored instants are shown as Asia/Manila wall-clock time; the API parses them back as Manila.
  const [actualCheckInAt, setActualCheckInAt] = useState(toManilaDatetimeLocalValue(stay.actualCheckInAt));
  const [actualCheckOutAt, setActualCheckOutAt] = useState(toManilaDatetimeLocalValue(stay.actualCheckOutAt));
  const [survivorId, setSurvivorId] = useState("");
  const [credentialRef, setCredentialRef] = useState("");

  const patch = async (payload: Record<string, unknown>) => {
    setError("");
    setSaving(String(payload.action));
    try {
      const res = await fetch(`/api/admin/guest-stays/${stay.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? "Could not save this change.");
        return false;
      }
      router.refresh();
      return true;
    } catch {
      setError("A network error occurred. Please try again.");
      return false;
    } finally {
      setSaving("");
    }
  };

  const saveDetails = () =>
    patch({
      action: "updateDetails",
      guestFirstName: details.guestFirstName || null,
      guestLastName: details.guestLastName || null,
      guestPhone: details.guestPhone || null,
      guestEmail: details.guestEmail || null,
      guestCount: details.guestCount ? Number(details.guestCount) : null,
      externalReservationCode: details.externalReservationCode || null,
    });

  const saveWelcome = () => patch({ action: "welcomeMessage", welcomeMessage: welcomeMessage || null });

  const saveActualTimes = () =>
    patch({
      action: "actualTimes",
      actualCheckInAt: actualCheckInAt || null,
      actualCheckOutAt: actualCheckOutAt || null,
    });

  const resolve = (resolution: "confirmed" | "cancelled") => patch({ action: "resolve", resolution });

  const merge = async () => {
    const id = Number(survivorId);
    if (!Number.isInteger(id) || id < 1) {
      setError("Enter a valid surviving stay id.");
      return;
    }
    if (!confirm(`Merge this stay into stay #${id}? This stay will be cancelled and cannot be undone from here.`)) return;
    await patch({ action: "merge", survivorId: id });
  };

  const assignCredential = async () => {
    setError("");
    setSaving("credential-assign");
    try {
      const res = await fetch(`/api/admin/guest-stays/${stay.id}/credential`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credentialRef, provider: "manual" }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? "Could not assign this credential.");
        return;
      }
      setCredentialRef("");
      router.refresh();
    } catch {
      setError("A network error occurred. Please try again.");
    } finally {
      setSaving("");
    }
  };

  const revokeCredential = async () => {
    if (!confirm("Revoke this stay's access credential?")) return;
    setSaving("credential-revoke");
    try {
      const res = await fetch(`/api/admin/guest-stays/${stay.id}/credential`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? "Could not revoke this credential.");
        return;
      }
      router.refresh();
    } finally {
      setSaving("");
    }
  };

  const fp = stay.fieldProvenance;

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-700 text-[13px] px-4 py-3 rounded-[10px]">
          {error}
        </div>
      )}

      {stay.mergedIntoStayId !== null && (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 text-[13px] px-4 py-3 rounded-[10px]">
          This stay was merged into guest stay #{stay.mergedIntoStayId} and is read-only.
        </div>
      )}

      {/* Guest details */}
      <section className="bg-white rounded-[16px] p-6 shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04]">
        <h2 className="font-serif font-semibold text-charcoal text-[1rem] mb-4">Guest Details</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="First name" provenance={fp.guestFirstName}>
            <input value={details.guestFirstName} onChange={(e) => setDetails((d) => ({ ...d, guestFirstName: e.target.value }))} className={inputCls} />
          </Field>
          <Field label="Last name" provenance={fp.guestLastName}>
            <input value={details.guestLastName} onChange={(e) => setDetails((d) => ({ ...d, guestLastName: e.target.value }))} className={inputCls} />
          </Field>
          <Field label="Phone" provenance={fp.guestPhone}>
            <input type="tel" value={details.guestPhone} onChange={(e) => setDetails((d) => ({ ...d, guestPhone: e.target.value }))} className={inputCls} />
          </Field>
          <Field label="Email" provenance={fp.guestEmail}>
            <input type="email" value={details.guestEmail} onChange={(e) => setDetails((d) => ({ ...d, guestEmail: e.target.value }))} className={inputCls} />
          </Field>
          <Field label="Guests" provenance={fp.guestCount}>
            <input type="number" min={1} max={50} value={details.guestCount} onChange={(e) => setDetails((d) => ({ ...d, guestCount: e.target.value }))} className={inputCls} />
          </Field>
          <Field label="External reservation code" provenance={fp.externalReservationCode}>
            <input value={details.externalReservationCode} onChange={(e) => setDetails((d) => ({ ...d, externalReservationCode: e.target.value }))} className={inputCls} />
          </Field>
        </div>
        <button onClick={saveDetails} disabled={!!saving || stay.mergedIntoStayId !== null} className={btnPrimary}>
          {saving === "updateDetails" ? "Saving…" : "Save Guest Details"}
        </button>
      </section>

      {/* Dates */}
      <section className="bg-white rounded-[16px] p-6 shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04]">
        <h2 className="font-serif font-semibold text-charcoal text-[1rem] mb-4">Stay Dates</h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
          <ReadOnlyValue label="Scheduled check-in" value={stay.checkInDate?.slice(0, 10) ?? "—"} />
          <ReadOnlyValue label="Scheduled check-out" value={stay.checkOutDate?.slice(0, 10) ?? "—"} />
        </div>

        {!stay.datesEditable ? (
          <p className="text-[13px] text-charcoal/60">
            {stay.sourceChannel === "hil" ? (
              <>
                Scheduled dates for a HIL direct booking are controlled by its{" "}
                <a href={`/admin/bookings/${stay.bookingId}`} className="text-forest font-semibold hover:underline">booking record</a>
                , not here.
              </>
            ) : (
              "Scheduled dates for a calendar-synced stay are controlled by its Airbnb calendar event, not here."
            )}
          </p>
        ) : (
          <p className="text-[13px] text-charcoal/60">A manual stay&apos;s dates can be corrected by cancelling and re-creating it.</p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
          <Field label="Actual check-in (optional)">
            <input type="datetime-local" value={actualCheckInAt} onChange={(e) => setActualCheckInAt(e.target.value)} className={inputCls} aria-describedby="actual-times-help" />
          </Field>
          <Field label="Actual check-out (optional)">
            <input type="datetime-local" value={actualCheckOutAt} onChange={(e) => setActualCheckOutAt(e.target.value)} className={inputCls} aria-describedby="actual-times-help" />
          </Field>
        </div>
        <p id="actual-times-help" className="text-[12px] text-charcoal/45 mt-2">
          Leave blank for standard check-in/checkout times. Set only to log an early check-in, early checkout, or late checkout (updates the active guest window).
        </p>
        <button onClick={saveActualTimes} disabled={!!saving || stay.mergedIntoStayId !== null} className={btnPrimary}>
          {saving === "actualTimes" ? "Saving…" : "Save Actual Times"}
        </button>
      </section>

      {/* Reconciliation */}
      {stay.reservationStatus === "needs_review" && stay.sourceChannel !== "hil" && stay.mergedIntoStayId === null && (
        <section className="bg-white rounded-[16px] p-6 shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-amber-200">
          <h2 className="font-serif font-semibold text-charcoal text-[1rem] mb-2">Needs Review</h2>
          <p className="text-[13.5px] text-charcoal/70 mb-4">{stay.needsReviewReason ?? "This stay needs manual reconciliation."}</p>
          <div className="flex gap-3">
            <button onClick={() => resolve("confirmed")} disabled={!!saving} className={btnPrimary}>
              {saving === "resolve" ? "Saving…" : "Mark Confirmed"}
            </button>
            <button onClick={() => resolve("cancelled")} disabled={!!saving} className={btnDanger}>
              Mark Cancelled
            </button>
          </div>

          <div className="mt-5 pt-4 border-t border-black/[.06]">
            <div className="text-[11px] font-semibold text-charcoal/50 uppercase tracking-wide mb-2">Merge into another stay</div>
            <p className="text-[12.5px] text-charcoal/55 mb-2">If this is a duplicate, enter the id of the stay that should survive. This stay will be cancelled, never deleted.</p>
            <div className="flex gap-2">
              <input value={survivorId} onChange={(e) => setSurvivorId(e.target.value)} placeholder="Surviving stay id" className={`${inputCls} max-w-[180px]`} />
              <button onClick={merge} disabled={!!saving} className={btnSecondary}>Merge</button>
            </div>
          </div>
        </section>
      )}

      {/* Welcome message */}
      <section className="bg-white rounded-[16px] p-6 shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04]">
        <h2 className="font-serif font-semibold text-charcoal text-[1rem] mb-4">Welcome Message</h2>
        <textarea
          value={welcomeMessage}
          onChange={(e) => setWelcomeMessage(e.target.value)}
          rows={3}
          maxLength={2000}
          placeholder="Shown to a future display/kiosk consumer — not sent by email or SMS."
          className={`${inputCls} resize-y`}
        />
        <button onClick={saveWelcome} disabled={!!saving || stay.mergedIntoStayId !== null} className={btnPrimary}>
          {saving === "welcomeMessage" ? "Saving…" : "Save Welcome Message"}
        </button>
      </section>

      {/* Access credential */}
      <section className="bg-white rounded-[16px] p-6 shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04]">
        <h2 className="font-serif font-semibold text-charcoal text-[1rem] mb-4">Access Credential</h2>
        {stay.credential ? (
          <dl className="space-y-2 text-[13.5px] mb-4">
            <Row label="Provider" value={stay.credential.provider} />
            <Row label="Status" value={<span className="capitalize">{stay.credential.status}</span>} />
            <Row label="Method" value={stay.credential.methodLabel} />
            {stay.credential.assignedAt && <Row label="Assigned" value={new Date(stay.credential.assignedAt).toLocaleString("en-PH")} />}
            {stay.credential.revokedAt && <Row label="Revoked" value={new Date(stay.credential.revokedAt).toLocaleString("en-PH")} />}
          </dl>
        ) : (
          <p className="text-[13px] text-charcoal/55 mb-4">No credential on file for this stay.</p>
        )}
        {stay.credential && stay.credential.status !== "revoked" && (
          <button onClick={revokeCredential} disabled={!!saving} className={btnDanger}>
            {saving === "credential-revoke" ? "Revoking…" : "Revoke Credential"}
          </button>
        )}
        <div className="mt-5 pt-4 border-t border-black/[.06]">
          <div className="text-[11px] font-semibold text-charcoal/50 uppercase tracking-wide mb-2">Assign / Replace</div>
          <p className="text-[12.5px] text-charcoal/55 mb-2">
            A reference only — e.g. <code>method:guest_phone_last4</code> to record that the lock code was set to the guest&apos;s phone last 4 digits, or a vendor reservation id. Never the PIN itself.
          </p>
          <div className="flex gap-2">
            <input value={credentialRef} onChange={(e) => setCredentialRef(e.target.value)} placeholder="method:guest_phone_last4" className={inputCls} />
            <button onClick={assignCredential} disabled={!!saving} className={btnSecondary}>
              {saving === "credential-assign" ? "Saving…" : "Assign"}
            </button>
          </div>
        </div>
      </section>

      {/* Sync status (read-only) */}
      <section className="bg-white rounded-[16px] p-6 shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04]">
        <h2 className="font-serif font-semibold text-charcoal text-[1rem] mb-4">Sync Status</h2>
        <dl className="space-y-2 text-[13.5px]">
          <Row label="Source" value={<span className="capitalize">{stay.sourceChannel}</span>} />
          <Row label="Last synced" value={stay.lastSyncedFromSourceAt ? new Date(stay.lastSyncedFromSourceAt).toLocaleString("en-PH") : "Never (manual stay)"} />
          {stay.bookingId && <Row label="Linked booking" value={<a href={`/admin/bookings/${stay.bookingId}`} className="text-forest hover:underline">#{stay.bookingId}</a>} />}
          {stay.externalCalendarEventId && <Row label="Linked calendar event" value={`#${stay.externalCalendarEventId}`} />}
          {stay.syncState && (
            <>
              <Row label="Feed status" value={stay.syncState.lastStatus ?? "—"} />
              <Row label="Feed last synced" value={stay.syncState.lastSyncedAt ? new Date(stay.syncState.lastSyncedAt).toLocaleString("en-PH") : "—"} />
            </>
          )}
        </dl>
      </section>
    </div>
  );
}

const inputCls = "w-full border border-black/[.1] rounded-[9px] px-3 py-2.5 text-[13.5px] text-charcoal focus:outline-none focus:ring-2 focus:ring-forest/30";
const btnPrimary = "mt-4 px-4 py-2.5 rounded-[10px] bg-forest text-white text-[13.5px] font-medium hover:bg-forest/90 disabled:opacity-40 transition-colors";
const btnSecondary = "px-4 py-2.5 rounded-[10px] border border-black/[.12] text-charcoal/70 text-[13.5px] font-medium hover:bg-black/[.03] disabled:opacity-40 transition-colors";
const btnDanger = "px-4 py-2.5 rounded-[10px] bg-red-500 text-white text-[13.5px] font-medium hover:bg-red-600 disabled:opacity-40 transition-colors";

function Field({ label, provenance, children }: { label: string; provenance?: ProvenanceEntry; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="flex items-center text-[12px] font-semibold text-charcoal/60 uppercase tracking-wide mb-1.5">
        {label}
        <ProvenanceBadge entry={provenance} />
      </span>
      {children}
    </label>
  );
}

function ReadOnlyValue({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span className="block text-[12px] font-semibold text-charcoal/60 uppercase tracking-wide mb-1.5">{label}</span>
      <div className="text-[13.5px] font-semibold text-charcoal px-3 py-2.5 rounded-[9px] bg-black/[.03] border border-black/[.06]">{value}</div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="text-charcoal/45 flex-shrink-0">{label}</dt>
      <dd className="text-charcoal/80 text-right">{value}</dd>
    </div>
  );
}
