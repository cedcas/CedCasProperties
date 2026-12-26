import { NextRequest, NextResponse } from "next/server";
import { checkPermission, permissionDenied } from "@/lib/admin-permissions";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

const RECENT_LOG_LIMIT = 50;

// GET /api/admin/guest-stays/api-clients/[id]/logs — read-only tail of this client's
// ApiAccessLog rows (id, property, outcome, timestamp) — never a raw IP (§7.8).
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const permission = await checkPermission("guestStays");
  if (!permission.ok) return permissionDenied(permission);

  const id = parseId((await params).id);
  if (!id) return NextResponse.json({ error: "API client not found." }, { status: 404 });

  const client = await prisma.apiClient.findUnique({ where: { id }, select: { id: true } });
  if (!client) return NextResponse.json({ error: "API client not found." }, { status: 404 });

  const logs = await prisma.apiAccessLog.findMany({
    where: { apiClientId: id },
    orderBy: { createdAt: "desc" },
    take: RECENT_LOG_LIMIT,
    select: { id: true, propertyId: true, outcome: true, createdAt: true },
  });

  // ApiAccessLog.propertyId is a plain Int (no FK — a by-house call isn't one property),
  // so slugs are resolved with one small batch lookup rather than a join.
  const propertyIds = [...new Set(logs.map((l) => l.propertyId).filter((v): v is number => v !== null))];
  const properties = propertyIds.length
    ? await prisma.property.findMany({ where: { id: { in: propertyIds } }, select: { id: true, slug: true } })
    : [];
  const slugById = new Map(properties.map((p) => [p.id, p.slug]));

  return NextResponse.json({
    logs: logs.map((l) => ({
      id: l.id,
      propertySlug: l.propertyId !== null ? (slugById.get(l.propertyId) ?? null) : null,
      outcome: l.outcome,
      createdAt: l.createdAt,
    })),
  });
}
