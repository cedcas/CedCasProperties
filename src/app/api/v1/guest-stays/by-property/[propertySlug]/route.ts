import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { todayInManila } from "@/lib/dates";
import {
  API_ERROR,
  apiJson,
  authorizeApiClient,
  buildByPropertyPayload,
  checkApiRateLimit,
  getApiRequestIpHash,
  resolvePropertyOccupancy,
  writeApiAccessLog,
} from "@/lib/guest-stay-api";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/guest-stays/by-property/{propertySlug} — the current authorized stay for
 * one booked listing (docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md §7.2/§7.4).
 *
 * An unknown slug and a real-but-out-of-scope slug return the IDENTICAL 403 response —
 * never distinguished — so a client can never enumerate valid property slugs it has no
 * access to (§7.9).
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ propertySlug: string }> }) {
  const ipHash = getApiRequestIpHash(req);
  let apiClientId: number | null = null;

  try {
    const { propertySlug } = await params;

    const auth = await authorizeApiClient(req);
    apiClientId = auth.ok ? auth.client.id : null;

    const withinLimit = await checkApiRateLimit({ apiClientId, ipHash });
    if (!withinLimit) {
      await writeApiAccessLog({ apiClientId, propertyId: null, outcome: "rate_limited", ipHash });
      return apiJson(API_ERROR.RATE_LIMITED, 429);
    }

    if (!auth.ok) {
      await writeApiAccessLog({ apiClientId: null, propertyId: null, outcome: "unauthorized", ipHash });
      return apiJson(API_ERROR.UNAUTHORIZED, 401);
    }

    const property = await prisma.property.findUnique({ where: { slug: propertySlug }, select: { id: true } });
    if (!property || !auth.client.scopedPropertyIds.has(property.id)) {
      await writeApiAccessLog({ apiClientId, propertyId: property?.id ?? null, outcome: "forbidden_property", ipHash });
      return apiJson(API_ERROR.FORBIDDEN_PROPERTY, 403);
    }

    const today = todayInManila();
    const occupancy = await resolvePropertyOccupancy(property.id, today);
    const payload = buildByPropertyPayload(propertySlug, occupancy, new Date());

    await writeApiAccessLog({ apiClientId, propertyId: property.id, outcome: "ok", ipHash });
    return apiJson(payload, 200);
  } catch (err) {
    console.error("[guest-stay-api] by-property failed:", err);
    await writeApiAccessLog({ apiClientId, propertyId: null, outcome: "error", ipHash });
    return apiJson(API_ERROR.INTERNAL_ERROR, 500);
  }
}
