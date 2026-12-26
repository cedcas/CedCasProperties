import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { checkPermission } from "@/lib/admin-permissions";
import ApiClientsManager from "@/components/admin/ApiClientsManager";

export const dynamic = "force-dynamic";

export default async function ApiClientsPage() {
  const permission = await checkPermission("guestStays");

  if (!permission.ok) {
    return (
      <div className="p-6 lg:p-10 max-w-3xl mx-auto">
        <h1 className="font-serif font-semibold text-charcoal text-[1.8rem] mb-3">API Clients</h1>
        <div className="bg-white rounded-[16px] p-6 shadow-[0_2px_12px_rgba(44,44,44,.07)] border border-black/[.04]">
          <p className="text-[13.5px] text-charcoal/70">
            {permission.status === 403
              ? "Your account does not have the Guest Stays permission. An admin can switch it on for you under Users."
              : "Your sign-in could not be verified. Sign out and sign in again."}
          </p>
        </div>
      </div>
    );
  }

  const [properties, clients] = await Promise.all([
    prisma.property.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.apiClient.findMany({
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        clientKey: true,
        revokedAt: true,
        createdAt: true,
        properties: { select: { property: { select: { id: true, slug: true, name: true } } } },
        _count: { select: { accessLogs: true } },
      },
    }),
  ]);

  const clientRows = clients.map((c) => ({
    id: c.id,
    name: c.name,
    clientKey: c.clientKey,
    properties: c.properties.map((p) => p.property),
    revokedAt: c.revokedAt ? c.revokedAt.toISOString() : null,
    createdAt: c.createdAt.toISOString(),
    accessLogCount: c._count.accessLogs,
  }));

  return (
    <div className="p-6 lg:p-10 max-w-5xl mx-auto">
      <div className="mb-6">
        <Link href="/admin/guest-stays" className="text-[12.5px] text-charcoal/50 hover:text-charcoal mb-2 inline-block">
          <i className="fa-solid fa-arrow-left mr-1.5" />
          Back to Guest Stays
        </Link>
        <h1 className="font-serif font-semibold text-charcoal text-[1.8rem]">API Clients</h1>
        <p className="text-charcoal/45 text-[14px] mt-1">
          Manage credentials for external applications reading the Secure Guest Stay API.
        </p>
      </div>
      <ApiClientsManager properties={properties} initialClients={clientRows} />
    </div>
  );
}
