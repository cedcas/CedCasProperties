/**
 * Canonical public display name + one-line "best for" per listing, keyed by
 * slug — not derived from `Property.name`, which still carries an
 * Airbnb-style keyword suffix in production (e.g. "Spacious 2BR Getaway |
 * Netflix•Wi-Fi•9Pax•Parking"). Keying by slug (stable across environments)
 * rather than by name means this renders the plain name on every public
 * surface immediately, with no DB write required — including on
 * `dev.haveninlipa.com`, where `Property.name` additionally carries a
 * "[DEVDB] " prefix.
 *
 * DEC-034 (2026-11-15): product-led positioning fix — plain names instead of
 * keyword-stuffed titles, each with a one-line "best for" so a visitor can
 * place themselves without reading five full descriptions. Admin screens
 * keep showing the raw stored `Property.name` (DEC-012 route below only
 * affects it, never this display layer).
 */
export type PropertyDisplay = {
  /** Plain public name — no pipe-delimited keyword suffix. */
  name: string;
  /** One-line "best for" shown near the title on cards and listing heroes. */
  bestFor: string;
};

// B34 capacity fix (2026-12-06): mirrors each slug's current Property.maxGuests
// (admin-managed DB field, already corrected) so the "sleeps N"/"up to N" number
// in `bestFor` is built from one place instead of being retyped into a literal
// sentence — the drift that produced the stale "sleeps 5"/"up to 9" wording this
// fix corrects. This module stays Prisma-free (DEC-012/017), so it's a local
// constant, not a live query; keep it in sync with Property.maxGuests by hand.
const B34_MAX_GUESTS: Record<string, number> = {
  "cozy-1-bedroom": 6,
  "spacious-2-bedroom": 10,
};

export const CANONICAL_PROPERTY_DISPLAY: Record<string, PropertyDisplay> = {
  "cozy-1-bedroom": {
    name: "Cozy 1BR Haven",
    bestFor: `For couples and remote workers — sleeps ${B34_MAX_GUESTS["cozy-1-bedroom"]}`,
  },
  "spacious-2-bedroom": {
    name: "Spacious 2BR Getaway",
    bestFor: `For barkadas and two families — up to ${B34_MAX_GUESTS["spacious-2-bedroom"]}`,
  },
  "mickey-in-lipa--family-staycation--sleeps-7": {
    name: "Mickey in Lipa — Family Staycation",
    bestFor: "For families with kids — up to 7",
  },
  "mickey-in-lipa--family-house--sleeps-11": {
    name: "Mickey in Lipa — Family House",
    bestFor: "For big groups — up to 11",
  },
  "mickey-in-lipa--full-family-house--sleeps-15": {
    name: "Mickey in Lipa — Full Family House",
    bestFor: "For everyone — up to 15",
  },
};

/** Plain public name for a slug, falling back to `fallbackName` for an unmapped slug. */
export function getDisplayName(slug: string, fallbackName: string): string {
  return CANONICAL_PROPERTY_DISPLAY[slug]?.name ?? fallbackName;
}

/** One-line "best for", or `undefined` for a slug with no canonical entry. */
export function getBestFor(slug: string): string | undefined {
  return CANONICAL_PROPERTY_DISPLAY[slug]?.bestFor;
}
