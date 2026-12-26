import { NextRequest, NextResponse } from "next/server";
import { checkPermission, permissionDenied } from "@/lib/admin-permissions";
import { getIpFromRequest, logAction } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { generateApiClientCredential } from "@/lib/guest-stay-api";

export const dynamic = "force-dynamic";

const MAX_NAME_LENGTH = 191;

// GET /api/admin/guest-stays/api-clients — list all API clients (never hashedSecret/secretSalt).
export async function GET() {
  const permission = await checkPermission("guestStays");
  if (!permission.ok) return permissionDenied(permission);

  const clients = await prisma.apiClient.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      clientKey: true,
      revokedAt: true,
      createdAt: true,
      createdById: true,
      properties: { select: { property: { select: { id: true, slug: true, name: true } } } },
      _count: { select: { accessLogs: true } },
    },
  });

  const res = NextResponse.json({
    clients: clients.map((c) => ({
      id: c.id,
      name: c.name,
      clientKey: c.clientKey,
      properties: c.properties.map((p) => p.property),
      revokedAt: c.revokedAt,
      createdAt: c.createdAt,
      createdById: c.createdById,
      accessLogCount: c._count.accessLogs,
    })),
  });
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

// POST /api/admin/guest-stays/api-clients — create a client. Returns the bearer token
// ONCE, in this response only — it is never persisted in plaintext or logged (§7.8).
export async function POST(req: NextRequest) {
  const permission = await checkPermission("guestStays");
  if (!permission.ok) return permissionDenied(permission);

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    body = parsed;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > MAX_NAME_LENGTH) {
    return NextResponse.json({ error: "A name is required." }, { status: 400 });
  }

  const rawPropertyIds = Array.isArray(body.propertyIds) ? body.propertyIds : [];
  const propertyIds = [...new Set(rawPropertyIds.filter((v): v is number => Number.isInteger(v) && v > 0))];
  if (propertyIds.length === 0) {
    return NextResponse.json({ error: "Select at least one property." }, { status: 400 });
  }

  const properties = await prisma.property.findMany({ where: { id: { in: propertyIds } }, select: { id: true } });
  if (properties.length !== propertyIds.length) {
    return NextResponse.json({ error: "One or more properties were not found." }, { status: 400 });
  }

  const credential = generateApiClientCredential();

  const created = await prisma.$transaction(async (tx) => {
    const client = await tx.apiClient.create({
      data: {
        name,
        clientKey: credential.clientKey,
        hashedSecret: credential.hashedSecret,
        secretSalt: credential.secretSalt,
        createdById: permission.actor.id,
      },
    });
    await tx.apiClientProperty.createMany({
      data: propertyIds.map((propertyId) => ({ apiClientId: client.id, propertyId })),
    });
    return client;
  });

  // Metadata never includes the secret or the token — only ids, same DEC-015 audit posture
  // as every other guestStays admin action.
  await logAction({
    actor: permission.actor.name,
    actorRole: permission.actor.role,
    actorId: permission.actor.id,
    action: `Created API client "${name}"`,
    module: "guestStays",
    target: `api-client-${created.id}`,
    ipAddress: getIpFromRequest(req),
    metadata: { clientId: created.id, propertyIds },
  });

  const res = NextResponse.json(
    {
      id: created.id,
      name: created.name,
      clientKey: created.clientKey,
      token: credential.token,
      createdAt: created.createdAt,
    },
    { status: 201 }
  );
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
