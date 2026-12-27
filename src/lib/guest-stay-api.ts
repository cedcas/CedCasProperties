/**
 * Secure Guest Stay v1 API (UGSR Phase 4/P05) — auth, hashing, scoping, occupancy
 * resolution, rate limiting and audit logging.
 *
 * docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md §7. This is the first versioned,
 * externally-authenticated API surface in this repo. Everything here is deliberately
 * boring: opaque bearer tokens (not OAuth), a single indexed Prisma lookup per request,
 * constant-time secret comparison, and a DB-backed rate limiter/audit log sharing one
 * table — the same `HavenChatUsage` dual-purpose precedent `src/lib/haven/rate-limit.ts`
 * already uses.
 *
 * Deliberate deviation from the spec's own §7.9 illustrative example: the task
 * authorization for this phase hardens §7.9's "revoked client gets a distinguishing
 * message" example into a single uniform 401 body for every auth failure (missing
 * header, malformed token, unknown clientKey, bad secret, revoked client) — never
 * revealing *why* a token was rejected. See `API_ERROR.UNAUTHORIZED`.
 */
import "server-only";
import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getClientIp, hashIp } from "@/lib/haven/rate-limit";
import { computeOccupancyStatus } from "@/lib/guest-stay";
import { utcDateKey } from "@/lib/dates";
import { HOUSE_SLUGS, MANILA_UTC_OFFSET_HOURS, type HouseCode } from "@/lib/property-house-hours";

// ── Token format (§7.3) ──────────────────────────────────────────────────────

export const API_TOKEN_PREFIX_LIVE = "hil_live_";
export const API_TOKEN_PREFIX_TEST = "hil_test_";

/**
 * Which prefix this running environment mints AND accepts. Vercel sets `VERCEL_ENV`
 * ("production" | "preview" | "development"); a plain Node/CI run only has `NODE_ENV`. When
 * `VERCEL_ENV` is set it decides alone — Next.js sets `NODE_ENV=production` for every Vercel
 * build INCLUDING Preview (`dev.haveninlipa.com`), so falling back to `NODE_ENV` whenever
 * `VERCEL_ENV` is already present would wrongly mint/accept `hil_live_` on Preview. `NODE_ENV`
 * is only consulted when `VERCEL_ENV` is unset (a plain Node/CI run). A token minted in one
 * environment is never valid in the other — a `hil_test_` token issued against dev never
 * works in production, and vice versa, which is the whole point of having two prefixes.
 */
export function activeApiTokenPrefix(): typeof API_TOKEN_PREFIX_LIVE | typeof API_TOKEN_PREFIX_TEST {
  const vercelEnv = process.env.VERCEL_ENV;
  const isProduction = vercelEnv ? vercelEnv === "production" : process.env.NODE_ENV === "production";
  return isProduction ? API_TOKEN_PREFIX_LIVE : API_TOKEN_PREFIX_TEST;
}

export interface ParsedApiToken {
  clientKey: string;
  secret: string;
}

/** Extracts the bearer token from an `Authorization` header value, or `null`. */
export function parseBearerToken(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  return match ? match[1].trim() : null;
}

/**
 * Parses `<activePrefix><clientKey>.<secret>`. Only ever accepts the CURRENT
 * environment's prefix (see {@link activeApiTokenPrefix}) — a wrong-environment prefix
 * is indistinguishable from "malformed" to the caller, by design (§7.3's uniform 401).
 */
export function parseApiToken(token: string): ParsedApiToken | null {
  const prefix = activeApiTokenPrefix();
  if (!token.startsWith(prefix)) return null;
  const rest = token.slice(prefix.length);
  const dot = rest.indexOf(".");
  if (dot <= 0 || dot === rest.length - 1) return null;
  const clientKey = rest.slice(0, dot);
  const secret = rest.slice(dot + 1);
  if (!clientKey || !secret) return null;
  return { clientKey, secret };
}

/** `sha256(secret + salt)`, hex — same "hash what doesn't need brute-force resistance" posture as `hashIp()`. */
export function hashApiSecret(secret: string, salt: string): string {
  return crypto.createHash("sha256").update(`${secret}${salt}`).digest("hex");
}

/** Constant-time hex comparison. Returns `false` (never throws) on a length mismatch. */
export function timingSafeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface GeneratedApiClientCredential {
  clientKey: string;
  secret: string;
  secretSalt: string;
  hashedSecret: string;
  /** Shown to the admin exactly once (API-client creation response) — never persisted. */
  token: string;
}

/** Mints a brand-new client credential. The raw `secret`/`token` are never stored. */
export function generateApiClientCredential(): GeneratedApiClientCredential {
  const clientKey = crypto.randomBytes(8).toString("hex"); // 16 hex chars, non-secret lookup id
  const secret = crypto.randomBytes(32).toString("base64url");
  const secretSalt = crypto.randomBytes(16).toString("hex");
  const hashedSecret = hashApiSecret(secret, secretSalt);
  const token = `${activeApiTokenPrefix()}${clientKey}.${secret}`;
  return { clientKey, secret, secretSalt, hashedSecret, token };
}

// ── Authentication + property scoping (§7.3) ────────────────────────────────

export interface AuthorizedApiClient {
  id: number;
  scopedPropertyIds: Set<number>;
}

export type ApiAuthResult = { ok: true; client: AuthorizedApiClient } | { ok: false };

/**
 * Parses the bearer token, resolves the `ApiClient` by its indexed `clientKey` (one
 * lookup, O(1)), checks `revokedAt === null` on EVERY call (no caching anywhere), and
 * compares the computed hash against the stored one in constant time. Every failure
 * mode — missing header, malformed token, unknown key, wrong secret, revoked client —
 * collapses to the same `{ ok: false }`, so the caller can never produce a
 * distinguishing response even by accident.
 */
export async function authorizeApiClient(req: Request): Promise<ApiAuthResult> {
  const token = parseBearerToken(req.headers.get("authorization"));
  if (!token) return { ok: false };
  const parsed = parseApiToken(token);
  if (!parsed) return { ok: false };

  const client = await prisma.apiClient.findUnique({
    where: { clientKey: parsed.clientKey },
    select: {
      id: true,
      hashedSecret: true,
      secretSalt: true,
      revokedAt: true,
      properties: { select: { propertyId: true } },
    },
  });
  if (!client || client.revokedAt !== null) return { ok: false };

  const candidateHash = hashApiSecret(parsed.secret, client.secretSalt);
  if (!timingSafeEqualHex(candidateHash, client.hashedSecret)) return { ok: false };

  return { ok: true, client: { id: client.id, scopedPropertyIds: new Set(client.properties.map((p) => p.propertyId)) } };
}

// ── Rate limiting (§7.6) ─────────────────────────────────────────────────────

/** Per-authenticated-client budget — generous enough for a polling lobby display/smart lock. */
export const API_RATE_LIMIT_PER_CLIENT_PER_MINUTE = 60;
/** Per-IP budget for calls that never resolved to a client (bad/missing/wrong token) — guards brute force. */
export const API_RATE_LIMIT_PER_IP_PER_MINUTE = 30;
export const API_RATE_LIMIT_WINDOW_MS = 60_000;

/**
 * `true` = within budget. An authenticated call is metered by `apiClientId`; a call that
 * never resolved to a client (so there is no identity to trust) is metered by `ipHash`
 * instead — the same "unauthenticated/denied calls" bucket the spec calls for.
 */
export async function checkApiRateLimit(
  params: { apiClientId: number | null; ipHash: string },
  now: Date = new Date()
): Promise<boolean> {
  const windowStart = new Date(now.getTime() - API_RATE_LIMIT_WINDOW_MS);
  if (params.apiClientId !== null) {
    const count = await prisma.apiAccessLog.count({
      where: { apiClientId: params.apiClientId, createdAt: { gte: windowStart } },
    });
    return count < API_RATE_LIMIT_PER_CLIENT_PER_MINUTE;
  }
  const count = await prisma.apiAccessLog.count({
    where: { apiClientId: null, ipHash: params.ipHash, createdAt: { gte: windowStart } },
  });
  return count < API_RATE_LIMIT_PER_IP_PER_MINUTE;
}

// ── Audit log (§7.6) ─────────────────────────────────────────────────────────

export type ApiAccessOutcome = "ok" | "unauthorized" | "forbidden_property" | "rate_limited" | "error";

/** `hashIp()`'s raw IP never reaches this table — same salted-SHA-256 posture as Haven. */
export function getApiRequestIpHash(req: Request): string {
  return hashIp(getClientIp(req));
}

/** Never throws — an audit-log write failure must not break the response (same convention as `logAction`). */
export async function writeApiAccessLog(params: {
  apiClientId: number | null;
  propertyId: number | null;
  outcome: ApiAccessOutcome;
  ipHash: string;
}): Promise<void> {
  try {
    await prisma.apiAccessLog.create({ data: params });
  } catch (err) {
    console.error("[guest-stay-api] failed to write access log:", err);
  }
}

// ── Error shapes (§7.6, §7.9) ────────────────────────────────────────────────

export const API_ERROR = {
  UNAUTHORIZED: { error: "Unauthorized.", code: "UNAUTHORIZED" as const },
  FORBIDDEN_PROPERTY: { error: "This client is not authorized for this property.", code: "FORBIDDEN_PROPERTY" as const },
  RATE_LIMITED: { error: "Too many requests.", code: "RATE_LIMITED" as const },
  NOT_FOUND: { error: "Not found.", code: "NOT_FOUND" as const },
  INTERNAL_ERROR: { error: "Something went wrong.", code: "INTERNAL_ERROR" as const },
};

/** Every response from this API — success or error — is `private, no-store` (§7.6: access-sensitive, unlike `properties.json`'s public CDN cache). */
export function apiJson(body: unknown, status: number): NextResponse {
  const res = NextResponse.json(body, { status });
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

// ── Occupancy resolution (§7.4, §7.5, §9.2) ─────────────────────────────────

/**
 * Reuses `AvailabilityBlock.reason` to distinguish `maintenance` from `vacant` (§7.5) —
 * no new enum invented. Only this subset of the existing reason family maps to
 * `maintenance` for the EXTERNAL api; every other reason (`owner_use`, `temporary_hold`,
 * `personal_reservation`, `other`, `inventory_group`) reports as `vacant` to an external
 * consumer — none of them mean "an authorized guest is present," and the API's
 * `occupancyStatus` enum (§7.4) has no slot for them beyond vacant/maintenance.
 */
export const MAINTENANCE_BLOCK_REASONS = new Set(["maintenance", "repair", "deep_cleaning", "pest_control"]);

export type ApiOccupancyStatus = "vacant" | "arriving_today" | "in_house" | "departing_today" | "maintenance";

export type ResolvedOccupancy =
  | { status: "vacant" | "maintenance" }
  | { status: "arriving_today" | "in_house" | "departing_today"; guestFirstName: string | null; checkOutDate: Date };

interface GuestStayOccupancyCandidate {
  reservationStatus: string;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  actualCheckInAt: Date | null;
  actualCheckOutAt: Date | null;
  mergedIntoStayId: number | null;
  guestFirstName: string | null;
}

/**
 * On a same-day turnover (one stay departing today, another arriving or already in house on
 * the same property), an arriving/in-house guest always deterministically outranks a departing
 * one — higher number wins in {@link resolvePropertyOccupancy}'s candidate scan, regardless of
 * DB row order.
 */
const OCCUPIED_STATUS_PRIORITY = { in_house: 3, arriving_today: 2, departing_today: 1 } as const;

/**
 * Resolves one property's current `occupancyStatus` for the external API (§4.1's
 * derivation table, extended with the maintenance-block precedence rule). An active
 * authorized stay ALWAYS takes precedence over a maintenance block — the stay is checked
 * first and returned immediately when occupied; the block is only consulted when no
 * stay is occupying the property right now. On a same-day turnover, the highest-priority
 * candidate wins (see {@link OCCUPIED_STATUS_PRIORITY}) rather than whichever row the DB
 * query happens to return first — the query itself is still ordered
 * (`checkInDate asc, id asc`) for a stable, reproducible scan order.
 *
 * `needs_review`, `cancelled`, and merged-away stays are excluded by the DB query itself
 * (`reservationStatus: "confirmed", mergedIntoStayId: null`) — they can never reach
 * `computeOccupancyStatus` here, so they can never be reported as authorized (§7.4,
 * §9/§9.2's hard requirement).
 */
export async function resolvePropertyOccupancy(propertyId: number, todayManila: Date): Promise<ResolvedOccupancy> {
  const [candidates, maintenanceBlock] = await Promise.all([
    prisma.guestStay.findMany({
      where: {
        propertyId,
        reservationStatus: "confirmed",
        mergedIntoStayId: null,
        OR: [
          { checkInDate: { lte: todayManila }, checkOutDate: { gte: todayManila } },
          { actualCheckInAt: { not: null }, actualCheckOutAt: null },
        ],
      },
      select: {
        reservationStatus: true,
        checkInDate: true,
        checkOutDate: true,
        actualCheckInAt: true,
        actualCheckOutAt: true,
        mergedIntoStayId: true,
        guestFirstName: true,
      },
      orderBy: [{ checkInDate: "asc" }, { id: "asc" }],
    }),
    prisma.availabilityBlock.findFirst({
      where: {
        propertyId,
        status: "active",
        reason: { in: [...MAINTENANCE_BLOCK_REASONS] },
        startDate: { lte: todayManila },
        endDate: { gt: todayManila },
      },
      select: { id: true },
    }),
  ]);

  let best: { priority: number; occupancy: ResolvedOccupancy } | null = null;
  for (const stay of candidates as GuestStayOccupancyCandidate[]) {
    const occupancy = computeOccupancyStatus(stay, todayManila);
    const priority = OCCUPIED_STATUS_PRIORITY[occupancy as keyof typeof OCCUPIED_STATUS_PRIORITY];
    if (!priority) continue;
    if (!best || priority > best.priority) {
      // checkOutDate is guaranteed non-null here: computeOccupancyStatus only reaches
      // these branches after confirming both checkInDate and checkOutDate are set.
      best = {
        priority,
        occupancy: { status: occupancy as "arriving_today" | "in_house" | "departing_today", guestFirstName: stay.guestFirstName, checkOutDate: stay.checkOutDate! },
      };
    }
  }
  if (best) return best.occupancy;
  if (maintenanceBlock) return { status: "maintenance" };
  return { status: "vacant" };
}

// ── Minimal response payloads (§7.4) ─────────────────────────────────────────

/** Asia/Manila wall-clock ISO string with a fixed `+08:00` offset (Manila has no DST). */
export function formatManilaIso(instant: Date): string {
  const shifted = new Date(instant.getTime() + MANILA_UTC_OFFSET_HOURS * 3_600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const y = shifted.getUTCFullYear();
  const mo = pad(shifted.getUTCMonth() + 1);
  const d = pad(shifted.getUTCDate());
  const h = pad(shifted.getUTCHours());
  const mi = pad(shifted.getUTCMinutes());
  const s = pad(shifted.getUTCSeconds());
  return `${y}-${mo}-${d}T${h}:${mi}:${s}+08:00`;
}

export interface ByPropertyPayload {
  propertyId: string;
  occupancyStatus: ApiOccupancyStatus;
  guest?: { firstName: string | null };
  checkOutDate?: string;
  asOf: string;
}

/**
 * The guest-display default payload (§7.4) — first name + occupancy + checkout date,
 * nothing else, ever: no last name, phone, email, financial data, admin notes, or any
 * lock-credential field. When occupied with no `guestFirstName` on file, `guest.firstName`
 * is `null` rather than omitting the key — a clean, predictable shape for every consumer,
 * and still never a placeholder or any other guest PII.
 */
export function buildByPropertyPayload(propertySlug: string, occupancy: ResolvedOccupancy, asOf: Date): ByPropertyPayload {
  const asOfIso = formatManilaIso(asOf);
  if (occupancy.status === "arriving_today" || occupancy.status === "in_house" || occupancy.status === "departing_today") {
    return {
      propertyId: propertySlug,
      occupancyStatus: occupancy.status,
      guest: { firstName: occupancy.guestFirstName },
      checkOutDate: utcDateKey(occupancy.checkOutDate),
      asOf: asOfIso,
    };
  }
  return { propertyId: propertySlug, occupancyStatus: occupancy.status, asOf: asOfIso };
}

export interface ByHouseListing {
  propertyId: string;
  occupancyStatus: ApiOccupancyStatus;
  guest?: { firstName: string | null };
  checkOutDate?: string;
}

export function buildByHouseListing(propertySlug: string, occupancy: ResolvedOccupancy): ByHouseListing {
  if (occupancy.status === "arriving_today" || occupancy.status === "in_house" || occupancy.status === "departing_today") {
    return {
      propertyId: propertySlug,
      occupancyStatus: occupancy.status,
      guest: { firstName: occupancy.guestFirstName },
      checkOutDate: utcDateKey(occupancy.checkOutDate),
    };
  }
  return { propertyId: propertySlug, occupancyStatus: occupancy.status };
}

export interface ByHousePayload {
  houseCode: HouseCode;
  listings: ByHouseListing[];
  asOf: string;
}

export function buildByHousePayload(houseCode: HouseCode, listings: ByHouseListing[], asOf: Date): ByHousePayload {
  return { houseCode, listings, asOf: formatManilaIso(asOf) };
}

/** Member listing slugs for a house, in the fixed order defined by `HOUSE_SLUGS`. */
export function houseMemberSlugs(houseCode: HouseCode): readonly string[] {
  return HOUSE_SLUGS[houseCode];
}
