"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

type Property = { id: number; name: string };
type ScopedProperty = { id: number; slug: string; name: string };
type ApiClient = {
  id: number;
  name: string;
  clientKey: string;
  properties: ScopedProperty[];
  revokedAt: string | null;
  createdAt: string;
  accessLogCount: number;
};
type LogRow = { id: number; propertySlug: string | null; outcome: string; createdAt: string };

const inputCls =
  "w-full px-4 py-2.5 rounded-[10px] border border-black/[.10] bg-[#F8F9FA] text-[14px] focus:outline-none focus:border-forest focus:ring-2 focus:ring-forest/10 transition-all duration-200";

const OUTCOME_BADGE: Record<string, string> = {
  ok: "bg-forest/15 text-forest",
  unauthorized: "bg-red-100 text-red-700",
  forbidden_property: "bg-amber-100 text-amber-700",
  rate_limited: "bg-amber-100 text-amber-700",
  error: "bg-red-100 text-red-700",
};

export default function ApiClientsManager({ properties, initialClients }: { properties: Property[]; initialClients: ApiClient[] }) {
  const router = useRouter();
  const [clients] = useState(initialClients);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [selectedPropertyIds, setSelectedPropertyIds] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [copyLabel, setCopyLabel] = useState("Copy");
  const [revokingId, setRevokingId] = useState<number | null>(null);
  const [logsForId, setLogsForId] = useState<number | null>(null);
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);

  const togglePropertyId = (id: number) =>
    setSelectedPropertyIds((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || selectedPropertyIds.length === 0) return;
    setSaving(true);
    try {
      const res = await fetch("/api/admin/guest-stays/api-clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), propertyIds: selectedPropertyIds }),
      });
      if (res.ok) {
        const data = await res.json();
        setIssuedToken(data.token as string);
        setName("");
        setSelectedPropertyIds([]);
        router.refresh();
      }
    } finally {
      setSaving(false);
    }
  };

  const copyToken = async () => {
    if (!issuedToken) return;
    try {
      await navigator.clipboard.writeText(issuedToken);
      setCopyLabel("Copied!");
      setTimeout(() => setCopyLabel("Copy"), 2000);
    } catch {
      // Clipboard API unavailable — the token is still visible to select/copy manually.
    }
  };

  const revokeClient = async (id: number) => {
    setRevokingId(null);
    await fetch(`/api/admin/guest-stays/api-clients/${id}/revoke`, { method: "POST" });
    router.refresh();
  };

  const viewLogs = async (id: number) => {
    setLogsForId(id);
    setLogsLoading(true);
    try {
      const res = await fetch(`/api/admin/guest-stays/api-clients/${id}/logs`);
      const data = await res.json();
      setLogs(res.ok ? data.logs : []);
    } finally {
      setLogsLoading(false);
    }
  };

  return (
    <div>
      {/* Create client */}
      <div className="bg-white rounded-[16px] shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04] overflow-hidden mb-6">
        <button
          onClick={() => setCreateOpen(!createOpen)}
          className="w-full flex items-center justify-between px-6 py-4 text-left hover:bg-[#FAFAFA] transition-colors"
        >
          <span className="font-serif font-semibold text-charcoal">Create API Client</span>
          <i className={`fa-solid fa-chevron-${createOpen ? "up" : "down"} text-charcoal/40 text-[12px]`} />
        </button>
        {createOpen && (
          <form onSubmit={handleCreate} className="px-6 pb-6 border-t border-black/[.06] pt-5">
            <div className="mb-4">
              <label className="text-[11px] font-semibold text-charcoal/50 uppercase tracking-wide mb-1.5 block">Name *</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Lobby display — B34"
                className={inputCls}
                required
              />
            </div>
            <div className="mb-5">
              <label className="text-[11px] font-semibold text-charcoal/50 uppercase tracking-wide mb-1.5 block">Properties *</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {properties.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-[13.5px] text-charcoal/80">
                    <input
                      type="checkbox"
                      checked={selectedPropertyIds.includes(p.id)}
                      onChange={() => togglePropertyId(p.id)}
                      className="accent-forest"
                    />
                    {p.name}
                  </label>
                ))}
              </div>
            </div>
            <button
              type="submit"
              disabled={saving || !name.trim() || selectedPropertyIds.length === 0}
              className="px-6 py-2.5 rounded-full text-[13px] font-semibold text-white bg-forest hover:bg-forest/90 disabled:opacity-60 transition-colors"
            >
              {saving ? "Creating…" : "Create Client"}
            </button>
          </form>
        )}
      </div>

      {/* Issued-once token */}
      {issuedToken && (
        <div className="bg-amber-50 border border-amber-200 rounded-[16px] p-5 mb-6">
          <p className="text-[13px] font-semibold text-amber-900 mb-1">
            <i className="fa-solid fa-triangle-exclamation mr-1.5" />
            Copy this token now — it will never be shown again
          </p>
          <p className="text-[12.5px] text-amber-800/80 mb-3">
            This is the only time the bearer token is displayed. If lost, revoke this client and create a new one.
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 bg-white border border-amber-200 rounded-[8px] px-3 py-2 text-[12.5px] break-all">{issuedToken}</code>
            <button
              onClick={copyToken}
              className="shrink-0 px-4 py-2 rounded-[8px] text-[12.5px] font-semibold bg-amber-900 text-white hover:bg-amber-800 transition-colors"
            >
              {copyLabel}
            </button>
          </div>
          <button onClick={() => setIssuedToken(null)} className="mt-3 text-[12px] text-amber-800/70 hover:underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Client list */}
      <div className="bg-white rounded-[16px] shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04] overflow-hidden">
        {clients.length === 0 ? (
          <div className="py-16 text-center">
            <i className="fa-solid fa-key text-charcoal/20 text-[3rem] mb-4 block" />
            <p className="text-charcoal/40 text-[15px]">No API clients yet.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[800px]">
              <thead>
                <tr className="border-b border-black/[.06] bg-[#F8F9FA]">
                  {["Name", "Client Key", "Properties", "Status", "Created", ""].map((h) => (
                    <th key={h} className="text-left px-5 py-3.5 text-[11px] font-semibold text-charcoal/50 uppercase tracking-wide">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[.05]">
                {clients.map((c) => (
                  <tr key={c.id} className="hover:bg-[#FAFAFA] transition-colors">
                    <td className="px-5 py-4 text-[13.5px] text-charcoal font-medium">{c.name}</td>
                    <td className="px-5 py-4 text-[12px] text-charcoal/60 font-mono">{c.clientKey}</td>
                    <td className="px-5 py-4 text-[12.5px] text-charcoal/60">{c.properties.map((p) => p.name).join(", ")}</td>
                    <td className="px-5 py-4">
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                          c.revokedAt ? "bg-red-100 text-red-700" : "bg-forest/15 text-forest"
                        }`}
                      >
                        {c.revokedAt ? "Revoked" : "Active"}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-[12px] text-charcoal/55">{new Date(c.createdAt).toLocaleDateString()}</td>
                    <td className="px-5 py-4">
                      <div className="flex items-center gap-3 justify-end">
                        <button onClick={() => viewLogs(c.id)} className="text-[12px] font-semibold text-forest hover:underline">
                          View Logs
                        </button>
                        {!c.revokedAt &&
                          (revokingId === c.id ? (
                            <span className="flex items-center gap-1.5">
                              <button onClick={() => revokeClient(c.id)} className="text-[12px] font-semibold text-red-600 hover:underline">
                                Confirm
                              </button>
                              <span className="text-charcoal/20">|</span>
                              <button onClick={() => setRevokingId(null)} className="text-[12px] text-charcoal/45 hover:underline">
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button onClick={() => setRevokingId(c.id)} className="text-[12px] font-semibold text-red-500 hover:underline">
                              Revoke
                            </button>
                          ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Logs drawer */}
      {logsForId !== null && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50 p-4" onClick={() => setLogsForId(null)}>
          <div
            className="bg-white rounded-[16px] shadow-xl max-w-lg w-full max-h-[80vh] overflow-y-auto p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-serif font-semibold text-charcoal text-[16px]">Recent Access Log</h3>
              <button onClick={() => setLogsForId(null)} className="text-charcoal/40 hover:text-charcoal">
                <i className="fa-solid fa-xmark" />
              </button>
            </div>
            {logsLoading ? (
              <p className="text-[13px] text-charcoal/50">Loading…</p>
            ) : logs.length === 0 ? (
              <p className="text-[13px] text-charcoal/50">No calls recorded yet.</p>
            ) : (
              <div className="space-y-2">
                {logs.map((l) => (
                  <div key={l.id} className="flex items-center justify-between text-[12.5px] border-b border-black/[.05] pb-2">
                    <span className="text-charcoal/70">{l.propertySlug ?? "—"}</span>
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${OUTCOME_BADGE[l.outcome] ?? "bg-gray-100 text-gray-500"}`}>
                      {l.outcome.replace(/_/g, " ")}
                    </span>
                    <span className="text-charcoal/40">{new Date(l.createdAt).toLocaleString()}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
