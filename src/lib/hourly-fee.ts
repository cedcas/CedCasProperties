// Early Check-In / Late Checkout are billed through the existing AdditionalCharge
// flow as a specialized creation mode — same model, same routes, no parallel system.
// Single source of truth for the published rate so the admin API, the admin UI, and Haven
// can't drift from each other or from one another's listing group.
//
// Flat ₱200/hour for every listing (DEC-043, Cedric, 2026-12-03, superseding DEC-036's
// per-listing ₱400/hour Mickey in Lipa / ₱300/hour Original Haven in Lipa split — the
// Owner's own correction: he had been wrong about the per-listing split). There is still
// no flat/default fallback for an UNRECOGNIZED listing — `hourlyFeeRateFor` returns `null`
// for one rather than guessing 200.

export type HourlyFeeType = "early_checkin" | "late_checkout";

export const HOURLY_FEE_LABELS: Record<HourlyFeeType, string> = {
  early_checkin: "Early Check-In",
  late_checkout: "Late Checkout",
};

/** Every Mickey in Lipa (B38) listing's slug begins with this prefix. */
const MICKEY_SLUG_PREFIX = "mickey-in-lipa";
/** The two Original Haven in Lipa (B34) listings. */
const ORIGINAL_HAVEN_SLUGS = new Set(["cozy-1-bedroom", "spacious-2-bedroom"]);

/** Flat rate for every known listing (DEC-043) — kept as two named aliases so existing
 * call sites that import either constant don't need to change. */
export const HOURLY_FEE_RATE_MICKEY = 200;
export const HOURLY_FEE_RATE_ORIGINAL_HAVEN = 200;

/** Guest-facing phrase for when the listing isn't known yet — same flat rate either way. */
export const HOURLY_FEE_RATES_DESCRIPTION = `₱${HOURLY_FEE_RATE_MICKEY}/hour at both houses`;

export type PropertyLike = { slug?: string | null } | string | null | undefined;

function slugOf(property: PropertyLike): string | null {
  if (typeof property === "string") return property;
  return property?.slug ?? null;
}

/**
 * The published early check-in / late checkout hourly rate for a specific listing — the
 * same flat ₱200/hour for every known listing (DEC-043). Returns `null` for an
 * unrecognized or missing listing — callers must never substitute 200 (or anything else)
 * as a default for a listing this function doesn't recognize; fall back to
 * `HOURLY_FEE_RATES_DESCRIPTION` instead.
 */
export function hourlyFeeRateFor(property: PropertyLike): number | null {
  const slug = slugOf(property);
  if (!slug) return null;
  if (slug.startsWith(MICKEY_SLUG_PREFIX)) return HOURLY_FEE_RATE_MICKEY;
  if (ORIGINAL_HAVEN_SLUGS.has(slug)) return HOURLY_FEE_RATE_ORIGINAL_HAVEN;
  return null;
}

/** "₱200/hour" for a known listing, or the same flat-rate description when the listing is unknown. */
export function hourlyFeeLabelFor(property: PropertyLike): string {
  const rate = hourlyFeeRateFor(property);
  return rate !== null ? `₱${rate}/hour` : HOURLY_FEE_RATES_DESCRIPTION;
}

export function isHourlyFeeType(value: unknown): value is HourlyFeeType {
  return value === "early_checkin" || value === "late_checkout";
}

// Whole hours only — no fractional-quantity precedent exists elsewhere in this
// codebase's pricing logic (nights/guests are always integers).
export function isValidHours(hours: unknown): hours is number {
  return typeof hours === "number" && Number.isInteger(hours) && hours > 0;
}

/**
 * Admin-charge description text. `rate` must be resolved by the caller from the booking's
 * own property (via `hourlyFeeRateFor`) — never a flat default, since the rate depends on
 * which listing the booking is for.
 */
export function buildHourlyFeeDescription(feeType: HourlyFeeType, hours: number, rate: number): string {
  return `${HOURLY_FEE_LABELS[feeType]} — ${hours} hour${hours === 1 ? "" : "s"} (₱${rate}/hr)`;
}
