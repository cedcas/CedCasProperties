import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { todayInManila } from "@/lib/dates";
import { HOUSE_CODES, type HouseCode } from "@/lib/property-house-hours";
import {
  API_ERROR,
  apiJson,
  authorizeApiClient,
  buildByHouseListing,
  buildByHousePayload,
  checkApiRateLimit,
  getApiRequestIpHash,
  houseMemberSlugs,
  resolvePropertyOccupancy,
  writeApiAccessLog,
} from "@/lib/guest-stay-api";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/guest-stays/by-house/{houseCode} — the current authorized stay(s) for one
 * physical house (B34 | B38), resolved to its member listings via the fixed
 * `HOUSE_SLUGS` mapping (docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md §7.2).
 *
 * An unknown house code and a real house the client has zero scoped members of both
 * return the IDENTICAL 403 response — never distinguished (§7.2/§7.9). When the client
 * is scoped to SOME but not all of a house's listings, the response includes only the
 * listings it is scoped to — never the others.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ houseCode: string }> }) {
  const ipHash = getApiRequestIpHash(req);
  let apiClientId: number | null = null;

  try {
    const { houseCode: rawHouseCode } = await params;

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

    const isValidHouseCode = (HOUSE_CODES as readonly string[]).includes(rawHouseCode);
    if (!isValidHouseCode) {
      await writeApiAccessLog({ apiClientId, propertyId: null, outcome: "forbidden_property", ipHash });
      return apiJson(API_ERROR.FORBIDDEN_PROPERTY, 403);
    }
    const houseCode = rawHouseCode as HouseCode;

    const memberSlugs = houseMemberSlugs(houseCode);
    const memberProperties = await prisma.property.findMany({
      where: { slug: { in: [...memberSlugs] } },
      select: { id: true, slug: true },
    });
    const scopedMembers = memberProperties.filter((p) => auth.client.scopedPropertyIds.has(p.id));

    if (scopedMembers.length === 0) {
      await writeApiAccessLog({ apiClientId, propertyId: null, outcome: "forbidden_property", ipHash });
      return apiJson(API_ERROR.FORBIDDEN_PROPERTY, 403);
    }

    const today = todayInManila();
    const scopedBySlug = new Map(scopedMembers.map((p) => [p.slug, p]));
    const listings = [];
    for (const slug of memberSlugs) {
      const property = scopedBySlug.get(slug);
      if (!property) continue; // not scoped to this member — never included
      const occupancy = await resolvePropertyOccupancy(property.id, today);
      listings.push(buildByHouseListing(slug, occupancy));
    }

    const payload = buildByHousePayload(houseCode, listings, new Date());

    await writeApiAccessLog({ apiClientId, propertyId: null, outcome: "ok", ipHash });
    return apiJson(payload, 200);
  } catch (err) {
    console.error("[guest-stay-api] by-house failed:", err);
    await writeApiAccessLog({ apiClientId, propertyId: null, outcome: "error", ipHash });
    return apiJson(API_ERROR.INTERNAL_ERROR, 500);
  }
}
