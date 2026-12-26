/**
 * Settled facts (DEC-042): every listing's kitchen has an induction cooktop only — never a
 * gas stove, gas burner, or LPG — and B34 (Cozy 1BR, Spacious 2BR) check-in is 2:00 PM, never
 * 3:00 PM (that time is B38/Mickey only). Both facts are enforced independently in three
 * places: the owner-facts prompt (owner-facts.ts), a post-generation guard on Haven's own
 * reply text (post-process.ts), and this module — a render/tool-result-time rewrite of
 * stale DB-stored copy, so a deploy fixes the live property pages and Haven's tool results
 * even before the underlying production DB row is corrected by hand (same idea as
 * occupancy.ts's `normalizePricingProse`). Safe to run on a plain string or a
 * JSON.stringify'd field — these are substring replacements, not JSON parsing, so there is
 * no escaping concern as long as the replacement text itself never contains a `"` or `\`.
 */

import { CHECK_IN_TIME, getHouseForSlug } from "@/lib/property-house-hours";

// ── Stove (gas) → induction cooktop ─────────────────────────────────────────

/**
 * Ordered longest/most-specific first, so a later, more general rule never fires on text a
 * more specific rule already fully handles. Exact, testable literal patterns — not a
 * blanket `/stove/gi` — so unrelated English ("stay", "best") is never touched; every
 * pattern requires the literal word "stove" in a kitchen-appliance context.
 */
const STOVE_REPLACEMENTS: [RegExp, string][] = [
  [/Stove\s*\(\s*gas\s*\)\s*with\s+ventilation\s+hood/gi, "Induction cooktop with ventilation hood"],
  [/Stove\s*\(\s*gas\s*\)\s*with\s+ventilation/gi, "Induction cooktop with ventilation"],
  [/\bStove\s+with\s+ventilation\b/gi, "Induction cooktop with ventilation"],
  [/\bwith\s+stove\s+fridge\b/gi, "with induction cooktop, fridge"],
  [/\bStove\s+and\s+fridge\b/gi, "Induction cooktop and fridge"],
  [/\bFull\s+stove\b/gi, "Induction cooktop"],
  [/\bwith\s+stove\b/gi, "with an induction cooktop"],
];

/** Rewrites every known stale "gas stove"/bare-"stove" kitchen-appliance mention to
 * "induction cooktop" — slug-independent, since no listing has ever had a gas stove. */
export function rewriteStoveToInduction(text: string): string {
  let out = text;
  for (const [pattern, replacement] of STOVE_REPLACEMENTS) out = out.replace(pattern, replacement);
  return out;
}

// ── B34-only: stale 3 PM check-in → 2:00 PM ─────────────────────────────────

/** B34 = Original Haven in Lipa (Cozy 1BR, Spacious 2BR) — check-in 2:00 PM. Never B38/Mickey
 * (`mickey-in-lipa--*`), whose check-in genuinely is 3:00 PM. House/hour facts come from the
 * shared DEC-042 module (property-house-hours.ts) rather than being redeclared here. */
const THREE_PM_SOURCE = String.raw`${CHECK_IN_TIME.B38.hour12}(?::00)?\s*[Pp]\.?[Mm]\.?\b`;
const CHECKIN_WORD_SOURCE = String.raw`check-?in`;

/** "3:00 PM" -> "2:00 PM", "3 PM" -> "2 PM", "3pm" -> "2pm", "3PM" -> "2PM" — only the
 * leading digit changes, so the surrounding style (colon, spacing, case) is preserved. */
function normalizeThreeToTwo(match: string): string {
  return match.replace(new RegExp(`^${CHECK_IN_TIME.B38.hour12}`), String(CHECK_IN_TIME.B34.hour12));
}

// No trailing `\b` after `check-?in` — this must also match a JSON field key sitting right
// before its value (`"checkInTime":"3:00 PM onwards"`), where "in" runs straight into "Time"
// with no word-boundary between them.
const CHECKIN_BEFORE_3PM_RE = new RegExp(`(\\b${CHECKIN_WORD_SOURCE}[\\s\\S]{0,30}?)(${THREE_PM_SOURCE})`, "gi");
const THREE_PM_BEFORE_CHECKIN_RE = new RegExp(`(${THREE_PM_SOURCE})([\\s\\S]{0,30}?\\b${CHECKIN_WORD_SOURCE})`, "gi");

/**
 * Rewrites a stale "3:00 PM"/"3 PM"/"3pm" check-in mention to 2:00 PM, but ONLY for the two
 * B34 slugs — a no-op for every other slug (including Mickey/B38, whose 3 PM check-in is
 * correct and must never be touched). Matches "check-in" near the time token in either
 * order, so it catches both free-text prose ("Check-in is at 3pm") and a JSON field's key
 * sitting right before its value (`"checkInTime":"3:00 PM onwards"`).
 */
export function rewriteB34CheckInTime(text: string, slug: string): string {
  if (getHouseForSlug(slug) !== "B34") return text;
  return text
    .replace(CHECKIN_BEFORE_3PM_RE, (_m, lead: string, time: string) => `${lead}${normalizeThreeToTwo(time)}`)
    .replace(THREE_PM_BEFORE_CHECKIN_RE, (_m, time: string, tail: string) => `${normalizeThreeToTwo(time)}${tail}`);
}

/** Both rewrites in one call — the order they're applied in doesn't matter, since each
 * targets disjoint text (kitchen-appliance wording vs. a check-in time mention). */
export function sanitizeListingCopy(text: string, slug: string): string {
  return rewriteB34CheckInTime(rewriteStoveToInduction(text), slug);
}

/**
 * Deep version of `sanitizeListingCopy` for an already-parsed value (object/array/string) —
 * e.g. a Welcome Book entry's `houseRules`/`howTos`/`checkOutSteps` string arrays. Walks
 * every string found at any depth; non-string leaves (numbers, booleans, null) pass through
 * unchanged.
 */
export function sanitizeListingCopyDeep<T>(value: T, slug: string): T {
  if (typeof value === "string") return sanitizeListingCopy(value, slug) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => sanitizeListingCopyDeep(v, slug)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) out[key] = sanitizeListingCopyDeep(v, slug);
    return out as T;
  }
  return value;
}
