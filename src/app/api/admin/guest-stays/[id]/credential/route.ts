import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { checkPermission, permissionDenied } from "@/lib/admin-permissions";
import { getIpFromRequest, logAction } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { GuestStayAdminError, canAssignCredential, validateCredentialRef, validateCredentialProvider } from "@/lib/guest-stay-admin";

export const dynamic = "force-dynamic";

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function refresh(id: number) {
  try {
    revalidatePath(`/admin/guest-stays/${id}`);
  } catch {
    // Not in a request scope (tests) — nothing to refresh.
  }
}

// POST /api/admin/guest-stays/[id]/credential — assign a reference-only access credential.
// Writes ONLY GuestStayAccessCredential + GuestStay.lockAssignmentStatus — never mixed into
// the guest-details route (spec §6.3/§9). credentialRef is never echoed back, logged, or
// returned in any other response (never a PIN — see validateCredentialRef).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const permission = await checkPermission("guestStays");
  if (!permission.ok) return permissionDenied(permission);

  const id = parseId((await params).id);
  if (!id) return NextResponse.json({ error: "Guest stay not found." }, { status: 404 });

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    body = parsed;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  try {
    const stay = await prisma.guestStay.findUnique({ where: { id } });
    if (!stay) return NextResponse.json({ error: "Guest stay not found." }, { status: 404 });

    const eligibility = canAssignCredential(stay, new Date());
    if (!eligibility.ok) {
      return NextResponse.json({ error: eligibility.reason, code: "not_eligible" }, { status: 400 });
    }

    const credentialRef = typeof body.credentialRef === "string" ? body.credentialRef : "";
    validateCredentialRef(credentialRef, stay.guestPhone);
    if (body.provider !== undefined && body.provider !== null && typeof body.provider !== "string") {
      return NextResponse.json({ error: "Invalid provider." }, { status: 400 });
    }
    const provider = typeof body.provider === "string" && body.provider.trim() ? body.provider.trim() : "manual";
    validateCredentialProvider(provider, stay.guestPhone);

    const now = new Date();
    await prisma.$transaction([
      prisma.guestStayAccessCredential.upsert({
        where: { guestStayId: id },
        create: {
          guestStayId: id,
          provider,
          credentialRef: credentialRef.trim(),
          status: "assigned",
          assignedAt: now,
          assignedById: permission.actor.id,
        },
        update: {
          provider,
          credentialRef: credentialRef.trim(),
          status: "assigned",
          assignedAt: now,
          revokedAt: null,
          assignedById: permission.actor.id,
        },
      }),
      prisma.guestStay.update({ where: { id }, data: { lockAssignmentStatus: "assigned" } }),
    ]);

    // Never include credentialRef, phone, or any PIN-like value in the audit log.
    await logAction({
      actor: permission.actor.name,
      actorRole: permission.actor.role,
      actorId: permission.actor.id,
      action: "Assigned access credential to guest stay",
      module: "guestStays",
      target: `guest-stay-${id}`,
      ipAddress: getIpFromRequest(req),
      metadata: { provider },
    });

    refresh(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof GuestStayAdminError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    console.error(`[guest-stays] #${id} credential assignment failed:`, err);
    return NextResponse.json({ error: "Could not assign this credential." }, { status: 500 });
  }
}

// DELETE /api/admin/guest-stays/[id]/credential — revoke the stay's active credential.
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const permission = await checkPermission("guestStays");
  if (!permission.ok) return permissionDenied(permission);

  const id = parseId((await params).id);
  if (!id) return NextResponse.json({ error: "Guest stay not found." }, { status: 404 });

  const credential = await prisma.guestStayAccessCredential.findUnique({ where: { guestStayId: id } });
  if (!credential) return NextResponse.json({ error: "No credential is on file for this stay." }, { status: 404 });
  if (credential.status === "revoked") {
    return NextResponse.json({ error: "This credential is already revoked." }, { status: 400 });
  }

  const now = new Date();
  await prisma.$transaction([
    prisma.guestStayAccessCredential.update({ where: { guestStayId: id }, data: { status: "revoked", revokedAt: now } }),
    prisma.guestStay.update({ where: { id }, data: { lockAssignmentStatus: "revoked" } }),
  ]);

  await logAction({
    actor: permission.actor.name,
    actorRole: permission.actor.role,
    actorId: permission.actor.id,
    action: "Revoked access credential for guest stay",
    module: "guestStays",
    target: `guest-stay-${id}`,
    ipAddress: getIpFromRequest(req),
  });

  refresh(id);
  return NextResponse.json({ ok: true });
}
