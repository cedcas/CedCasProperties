import { NextRequest, NextResponse } from "next/server";
import { checkPermission, permissionDenied } from "@/lib/admin-permissions";
import { getIpFromRequest, logAction } from "@/lib/log";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// POST /api/admin/guest-stays/api-clients/[id]/revoke — sets revokedAt. Takes effect on
// the client's very next call: authorizeApiClient() re-checks revokedAt from the DB on
// EVERY request, so there is nothing to invalidate or expire (§7.8).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const permission = await checkPermission("guestStays");
  if (!permission.ok) return permissionDenied(permission);

  const id = parseId((await params).id);
  if (!id) return NextResponse.json({ error: "API client not found." }, { status: 404 });

  const client = await prisma.apiClient.findUnique({ where: { id }, select: { id: true, name: true, revokedAt: true } });
  if (!client) return NextResponse.json({ error: "API client not found." }, { status: 404 });
  if (client.revokedAt !== null) {
    return NextResponse.json({ error: "This API client is already revoked." }, { status: 409 });
  }

  await prisma.apiClient.update({ where: { id }, data: { revokedAt: new Date() } });

  await logAction({
    actor: permission.actor.name,
    actorRole: permission.actor.role,
    actorId: permission.actor.id,
    action: `Revoked API client "${client.name}"`,
    module: "guestStays",
    target: `api-client-${id}`,
    ipAddress: getIpFromRequest(req),
  });

  return NextResponse.json({ ok: true });
}
