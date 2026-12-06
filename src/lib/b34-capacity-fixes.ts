// Pure planning/assertion logic for the one-time Owner-approved correction of
// the B34 (Cozy 1-Bedroom / Spacious 2-Bedroom) guest-capacity and bed-setup
// wording stored in these 2 properties' seed-derived content fields.
// Cedric's spec (2026-12-06): Property.maxGuests is already correct in the
// database (Cozy 6, Spacious 10) — only the guest-facing TEXT written into
// these content fields still says the old "sleeps 5"/"up to 9" numbers and
// describes a sofa bed/roll-out that no longer exists. The real bed setup is
// now: Cozy — loft bedroom (queen + floor mattress, sleeps 3) plus a living
// room IKEA daybed (sleeps 3); Spacious — master (queen + floor mattress,
// sleeps 3), second bedroom (bunk bed + floor mattress, sleeps 4), plus a
// living room IKEA daybed (sleeps 3). B38/Mickey is untouched and out of
// scope for this module — see src/lib/b34-speed-fixes.ts's own note for why
// (it is never imported here).
//
// Caller: this module has no Prisma or database access so it can be unit
// tested offline against frozen fixtures (DEC-012/017) — a TEMPORARY DEC-012
// route (/api/admin/dev/fix-b34-capacity) does the Prisma I/O. Delete that
// route once the Owner's production run is confirmed; this module and its
// tests stay (same precedent as b34-speed-fixes.ts / drive-time-fixes.ts).
//
// Two replacement granularities, both exact-match-or-abort (never a guess,
// never a whole-field overwrite):
//   - Plain text fields (seoTitle, seoDescription, tagline, heroSummary,
//     description): exact OLD substring -> NEW substring, same shape as
//     src/lib/b34-speed-fixes.ts's Replacement table. An absent old substring
//     is "already fixed" and skipped; more than one match is ambiguous and
//     aborts.
//   - JSON array fields (bestForSegments, amenityDetails, propertyFaqs): the
//     affected array ELEMENT is replaced whole (matched by deep/structural
//     equality against the exact current element), because several of these
//     elements change bed-count structurally (e.g. two bullet lines collapse
//     into one "IKEA daybed" line) — a per-string substring table can't
//     express "remove this bullet, add that one." Any array element NOT
//     listed here is left completely untouched, so an unrelated admin edit to
//     a sibling section (e.g. Bathroom) survives. An old element not found
//     (by deep equality) in the current array is "already fixed" and
//     skipped; found more than once is ambiguous and aborts.
// `housePolicies` (a JSON OBJECT, not array) gets its own narrow rule: only
// its numeric `maxGuests` key may change, old -> new, nothing else in the
// object is touched.
import { createHash } from "node:crypto";
import { excerptDiff, UnexpectedContentError } from "./property-content-fixes";

export type Replacement = { old: string; new: string };
export type ElementReplacement = { old: unknown; new: unknown };

export type PropertyTarget = { id: number; slug: string };
export const B34_PROPERTIES: PropertyTarget[] = [
  { id: 1, slug: "cozy-1-bedroom" },
  { id: 2, slug: "spacious-2-bedroom" },
];

export type TextField = "seoTitle" | "seoDescription" | "tagline" | "heroSummary" | "description";
export const TEXT_FIELDS: TextField[] = ["seoTitle", "seoDescription", "tagline", "heroSummary", "description"];

export type ArrayField = "bestForSegments" | "amenityDetails" | "propertyFaqs";
export const ARRAY_FIELDS: ArrayField[] = ["bestForSegments", "amenityDetails", "propertyFaqs"];

export type CapacityField = TextField | ArrayField | "housePolicies";
export const CAPACITY_FIELDS: CapacityField[] = [...TEXT_FIELDS, ...ARRAY_FIELDS, "housePolicies"];

export type MaxGuestsRule = { old: number; new: number };

export type CapacityRules = {
  text?: Partial<Record<TextField, Replacement[]>>;
  arrays?: Partial<Record<ArrayField, ElementReplacement[]>>;
  housePolicies?: MaxGuestsRule;
};

// ── The reviewed replacement table ─────────────────────────────────────────
export const CAPACITY_RULES: Record<string, CapacityRules> = {
  "cozy-1-bedroom": {
    text: {
      seoDescription: [
        {
          old: "Cozy 1-bedroom vacation rental in Lipa City. Sleeps 5, full kitchen",
          new: "Cozy 1-bedroom vacation rental in Lipa City. Sleeps 6, full kitchen",
        },
      ],
      tagline: [
        {
          old: "For couples and remote workers — sleeps 5",
          new: "For couples and remote workers — sleeps 6",
        },
      ],
      heroSummary: [
        {
          old: "small group stays. Sleeps up to 5, full kitchen",
          new: "small group stays. Sleeps up to 6, full kitchen",
        },
      ],
    },
    arrays: {
      bestForSegments: [
        {
          old: {
            title: "Small groups (up to 5)",
            body:
              "Three friends on a long weekend, a small family with one or two kids, a couple plus parents visiting from the province. The unit sleeps 5 across the bedroom (queen bed) and the living room (sofa bed and an extra single bed). For groups of 6+, the 2BR is the better fit.",
            internalLinkLabel: "See the Spacious 2BR",
            internalLinkUrl: "/properties/spacious-2-bedroom",
          },
          new: {
            title: "Small groups (up to 6)",
            body:
              "Three friends on a long weekend, a small family with one or two kids, a couple plus parents visiting from the province. The unit sleeps 6: the loft bedroom (queen bed + floor mattress, sleeps 3) and the living room's IKEA daybed (sleeps 3). For groups of 7+, the 2BR is the better fit.",
            internalLinkLabel: "See the Spacious 2BR",
            internalLinkUrl: "/properties/spacious-2-bedroom",
          },
        },
      ],
      amenityDetails: [
        {
          old: {
            section: "Bedroom (sleeps 2 in primary bed)",
            items: [
              "Queen-size bed, freshly made per stay",
              "Blackout curtains for late sleepers and shift workers",
              "AC, fan",
              "Bedside lamps and outlets on both sides",
              "Closet with hangers",
            ],
          },
          new: {
            section: "Loft bedroom (sleeps 3)",
            items: [
              "Queen-size bed plus a floor mattress, freshly made per stay",
              "Blackout curtains for late sleepers and shift workers",
              "AC, fan",
              "Bedside lamps and outlets on both sides",
              "Closet with hangers",
              "All beds, mattresses and furniture are from IKEA",
            ],
          },
        },
        {
          old: {
            section: "Living + sleeping area extension (additional 3 guests)",
            items: [
              "Sofa bed (sleeps 2 comfortably)",
              "Single roll-out bed available on request (sleeps 1 more)",
              "Coffee table, smart TV with Netflix Premium",
              "Floor space for yoga mat or kid play",
            ],
          },
          new: {
            section: "Living + sleeping area extension (additional 3 guests)",
            items: [
              "IKEA daybed (sleeps 3)",
              "Coffee table, smart TV with Netflix Premium",
              "Floor space for yoga mat or kid play",
            ],
          },
        },
        {
          old: {
            section: "Kitchen (full)",
            items: [
              "Induction cooktop with ventilation",
              "Refrigerator with freezer",
              "Microwave, electric kettle, drip coffee maker, rice cooker",
              "Pots, pans, knives, chopping board, cooking utensils",
              "Plates, glasses, mugs, cutlery for 5",
              "Dish soap, sponge, dish rack",
              "Compact dining table (seats 4)",
            ],
          },
          new: {
            section: "Kitchen (full)",
            items: [
              "Induction cooktop with ventilation",
              "Refrigerator with freezer",
              "Microwave, electric kettle, drip coffee maker, rice cooker",
              "Pots, pans, knives, chopping board, cooking utensils",
              "Plates, glasses, mugs, cutlery for 6",
              "Dish soap, sponge, dish rack",
              "Compact dining table (seats 4)",
            ],
          },
        },
      ],
      propertyFaqs: [
        {
          old: {
            question: "Can two couples share the unit?",
            answer:
              "The unit can sleep four (queen bed + sofa bed) plus a fifth on a roll-out. Two couples is workable for a short stay, but most couples prefer the privacy of separate rooms — for that, the 2BR is the better fit.",
          },
          new: {
            question: "Can two couples share the unit?",
            answer:
              "Yes — the unit sleeps six: the queen bed and floor mattress in the loft bedroom (3) plus the IKEA daybed in the living room (3). Two couples is workable for a short stay, but most couples prefer the privacy of separate rooms — for that, the 2BR is the better fit.",
          },
        },
      ],
    },
    housePolicies: { old: 5, new: 6 },
  },
  "spacious-2-bedroom": {
    text: {
      seoTitle: [
        {
          old: "Spacious 2BR Vacation Rental in Lipa City, Batangas — Sleeps 9 | Haven in Lipa",
          new: "Spacious 2BR Vacation Rental in Lipa City, Batangas — Sleeps 10 | Haven in Lipa",
        },
      ],
      seoDescription: [
        {
          old: "Family-friendly 2-bedroom vacation rental in Lipa City. Sleeps 9, full kitchen",
          new: "Family-friendly 2-bedroom vacation rental in Lipa City. Sleeps 10, full kitchen",
        },
      ],
      tagline: [
        {
          old: "For barkadas and two families — up to 9",
          new: "For barkadas and two families — up to 10",
        },
      ],
      heroSummary: [
        {
          old: "Sleeps up to 9 across two private bedrooms, a full kitchen",
          new: "Sleeps up to 10 across two private bedrooms and a living-room daybed, a full kitchen",
        },
      ],
    },
    arrays: {
      bestForSegments: [
        {
          old: {
            title: "Barkada trips, 6 to 9 people",
            body:
              "Sleeping nine in this unit is comfortable, not crammed. The configuration handles a group split across the two bedrooms plus the living room (sofa bed). Cook breakfast as a team, drive to Taal Heritage Town for the afternoon, regroup at the unit for a karaoke-and-lechon dinner. The kitchen has the cookware to actually pull this off.",
            internalLinkLabel: "Taal Volcano day trip guide",
            internalLinkUrl: "https://blog.haveninlipa.com/taal-volcano-day-trip-from-lipa-city-2026-updated-guide/",
          },
          new: {
            title: "Barkada trips, 6 to 10 people",
            body:
              "Sleeping ten in this unit is comfortable, not crammed. The group splits across the two bedrooms plus the living room's IKEA daybed (sleeps 3). Cook breakfast as a team, drive to Taal Heritage Town for the afternoon, regroup at the unit for a karaoke-and-lechon dinner. The kitchen has the cookware to actually pull this off.",
            internalLinkLabel: "Taal Volcano day trip guide",
            internalLinkUrl: "https://blog.haveninlipa.com/taal-volcano-day-trip-from-lipa-city-2026-updated-guide/",
          },
        },
      ],
      amenityDetails: [
        {
          old: {
            section: "Bedrooms (sleeps 9)",
            items: [
              "Master bedroom — queen bed, blackout curtains, AC, ample closet space",
              "Second bedroom — double bed plus a single bed (or bunk configuration depending on dates), AC, closet",
              "Living room — fold-out sofa bed for additional guests",
              "All linens, pillows, blankets provided fresh per stay",
              "Bedside lamps and outlets for phone charging on both sides of each bed",
            ],
          },
          new: {
            section: "Bedrooms (sleeps 10)",
            items: [
              "Master bedroom — queen bed plus a floor mattress (sleeps 3), blackout curtains, AC, ample closet space",
              "Second bedroom — bunk bed plus a floor mattress (sleeps 4), AC, closet",
              "Living room — IKEA daybed (sleeps 3)",
              "All linens, pillows, blankets provided fresh per stay",
              "Bedside lamps and outlets for phone charging on both sides of each bed",
              "All beds, mattresses and furniture are from IKEA",
            ],
          },
        },
        {
          old: {
            section: "Kitchen (full)",
            body:
              "You can cook a full Filipino breakfast (tapsilog, longsilog, hot sinigang) without buying a single piece of equipment. Bring the groceries, that's it.",
            items: [
              "Induction cooktop with ventilation hood",
              "Refrigerator with freezer",
              "Microwave, electric kettle, rice cooker, drip coffee maker",
              "Pots, pans, cooking utensils, knives, chopping board",
              "Plates, glasses, mugs, cutlery for 9",
              "Dish soap, sponge, dish rack",
              "Dining table that seats 6 (additional folding chairs available)",
            ],
          },
          new: {
            section: "Kitchen (full)",
            body:
              "You can cook a full Filipino breakfast (tapsilog, longsilog, hot sinigang) without buying a single piece of equipment. Bring the groceries, that's it.",
            items: [
              "Induction cooktop with ventilation hood",
              "Refrigerator with freezer",
              "Microwave, electric kettle, rice cooker, drip coffee maker",
              "Pots, pans, cooking utensils, knives, chopping board",
              "Plates, glasses, mugs, cutlery for 10",
              "Dish soap, sponge, dish rack",
              "Dining table that seats 6 (additional folding chairs available)",
            ],
          },
        },
      ],
      propertyFaqs: [
        {
          old: {
            question: "How many guests can sleep here comfortably?",
            answer:
              "Nine guests fit comfortably across the two bedrooms plus the sofa bed. We strictly cap at 9 — beyond that the unit is uncomfortable and we won't accept the booking.",
          },
          new: {
            question: "How many guests can sleep here comfortably?",
            answer:
              "Ten guests fit comfortably: the master (queen + floor mattress, 3), the bunk room (bunk bed + floor mattress, 4) and the IKEA daybed in the living room (3). We strictly cap at 10.",
          },
        },
      ],
    },
    housePolicies: { old: 9, new: 10 },
  },
};

// ── Residual (stale) detection ─────────────────────────────────────────────
// Narrow on purpose, same precedent as b34-speed-fixes.ts's STALE_340: matches
// only the literal old capacity/bed phrases this fix exists to remove. Never
// matches the new wording it writes, and never matches Mickey/B38's own
// capacity numbers (7/11/15), which this module never touches.
export const STALE_CAPACITY =
  /\bsleeps?\s+(?:up\s+to\s+)?5\b|\bup\s+to\s+5\b|\bsleeps?\s+(?:up\s+to\s+)?9\b|\bup\s+to\s+9\b|sofa\s*bed|roll-?out\s*bed|fold-?out\s*sofa|cutlery for 5\b|cutlery for 9\b|sleeping nine\b|nine guests\b/i;

function sentences(text: string): string[] {
  return text.split("\n").flatMap((line) => line.split(/(?<=[.!?])\s+/));
}

export function isStaleCapacitySentence(s: string): boolean {
  return STALE_CAPACITY.test(s);
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => collectStrings(v, out));
}

function textsOf(field: CapacityField, raw: string): string[] {
  if ((TEXT_FIELDS as string[]).includes(field)) return [raw];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [raw];
  }
  const out: string[] = [];
  collectStrings(parsed, out);
  return out;
}

export function findStaleCapacityExcerpts(field: CapacityField, raw: string): string[] {
  return textsOf(field, raw).flatMap((t) => sentences(t).filter(isStaleCapacitySentence));
}

// ── Applying text-field rules ───────────────────────────────────────────────
function countOccurrences(haystack: string, needle: string): number {
  let n = 0;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) n++;
  return n;
}

export type Fragment = { old: string; new: string };

function applyTextReplacements(where: string, text: string, rules: Replacement[], fragments: Fragment[]): string {
  let out = text;
  for (const r of rules) {
    const n = countOccurrences(out, r.old);
    if (n === 0) continue;
    if (n > 1) {
      throw new UnexpectedContentError(`${where}: "${r.old}" occurs ${n} times — ambiguous. Refusing to write.`);
    }
    out = out.replace(r.old, () => r.new);
    fragments.push({ old: r.old, new: r.new });
  }
  return out;
}

// ── Applying array-field (whole-element) rules ──────────────────────────────
function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function applyArrayElementReplacements(
  where: string,
  arr: unknown[],
  rules: ElementReplacement[],
  fragments: Fragment[]
): unknown[] {
  let out = arr;
  for (const rule of rules) {
    const matches = out.filter((el) => deepEqual(el, rule.old));
    if (matches.length === 0) continue; // already fixed, or an admin rewrote it — residual scan decides
    if (matches.length > 1) {
      throw new UnexpectedContentError(`${where}: an element matching the expected old value occurs ${matches.length} times — ambiguous. Refusing to write.`);
    }
    out = out.map((el) => (deepEqual(el, rule.old) ? rule.new : el));
    fragments.push({ old: JSON.stringify(rule.old), new: JSON.stringify(rule.new) });
  }
  return out;
}

function parseRoundTrip(where: string, raw: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new UnexpectedContentError(`${where}: not valid JSON. Refusing to write.`);
  }
  if (JSON.stringify(parsed) !== raw) {
    throw new UnexpectedContentError(
      `${where}: stored JSON is not in JSON.stringify format; re-serializing would reformat it. Refusing to write.`
    );
  }
  return parsed;
}

export function applyCapacityRulesToTextField(slug: string, field: TextField, raw: string): { value: string; fragments: Fragment[] } {
  const rules = CAPACITY_RULES[slug]?.text?.[field];
  const fragments: Fragment[] = [];
  if (!rules) return { value: raw, fragments };
  return { value: applyTextReplacements(`${slug}.${field}`, raw, rules, fragments), fragments };
}

export function applyCapacityRulesToArrayField(slug: string, field: ArrayField, raw: string): { value: string; fragments: Fragment[] } {
  const rules = CAPACITY_RULES[slug]?.arrays?.[field];
  const fragments: Fragment[] = [];
  if (!rules) return { value: raw, fragments };
  const where = `${slug}.${field}`;
  const parsed = parseRoundTrip(where, raw);
  if (!Array.isArray(parsed)) {
    throw new UnexpectedContentError(`${where}: expected a JSON array. Refusing to write.`);
  }
  const next = applyArrayElementReplacements(where, parsed, rules, fragments);
  return { value: fragments.length > 0 ? JSON.stringify(next) : raw, fragments };
}

export function applyCapacityRuleToHousePolicies(slug: string, raw: string): { value: string; fragments: Fragment[] } {
  const rule = CAPACITY_RULES[slug]?.housePolicies;
  const fragments: Fragment[] = [];
  if (!rule) return { value: raw, fragments };
  const where = `${slug}.housePolicies`;
  const parsed = parseRoundTrip(where, raw) as Record<string, unknown>;
  if (parsed.maxGuests !== rule.old) {
    return { value: raw, fragments }; // already fixed, or an admin edited it — residual scan decides
  }
  const next = { ...parsed, maxGuests: rule.new };
  fragments.push({ old: `maxGuests: ${rule.old}`, new: `maxGuests: ${rule.new}` });
  return { value: JSON.stringify(next), fragments };
}

// ── Whole-run planning ───────────────────────────────────────────────────────
export type PropertyContentRow = { id: number; slug: string } & Partial<Record<CapacityField, string | null>>;

export type CapacityFieldChange = {
  id: number;
  slug: string;
  field: CapacityField;
  before: string;
  after: string;
  fragments: Fragment[];
  excerpt: { old: string; new: string };
};

export type CapacityPlan = {
  changes: CapacityFieldChange[];
  updates: { id: number; slug: string; data: Partial<Record<CapacityField, string>> }[];
  planHash: string;
};

export function assertExpectedPropertyRows(rows: { id: number; slug: string }[]): void {
  if (rows.length !== B34_PROPERTIES.length) {
    throw new UnexpectedContentError(`Expected exactly ${B34_PROPERTIES.length} properties, found ${rows.length}.`);
  }
  for (const expected of B34_PROPERTIES) {
    const matches = rows.filter((r) => r.id === expected.id);
    if (matches.length !== 1) {
      throw new UnexpectedContentError(`Expected exactly 1 record for id=${expected.id}, found ${matches.length}.`);
    }
    if (matches[0].slug !== expected.slug) {
      throw new UnexpectedContentError(
        `id=${expected.id} slug mismatch: expected "${expected.slug}", found "${matches[0].slug}". Refusing to proceed.`
      );
    }
    if (!CAPACITY_RULES[expected.slug]) {
      throw new UnexpectedContentError(`No B34 capacity rules defined for slug "${expected.slug}".`);
    }
  }
}

export function computePlanHash(changes: CapacityFieldChange[]): string {
  const canonical = changes.map((c) => [c.id, c.slug, c.field, c.before, c.after]);
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 16);
}

function applyFieldRules(slug: string, field: CapacityField, before: string): { value: string; fragments: Fragment[] } {
  if (field === "housePolicies") return applyCapacityRuleToHousePolicies(slug, before);
  if ((ARRAY_FIELDS as string[]).includes(field)) return applyCapacityRulesToArrayField(slug, field as ArrayField, before);
  return applyCapacityRulesToTextField(slug, field as TextField, before);
}

// Builds the full plan or throws UnexpectedContentError. After the targeted
// replacements, every capacity-bearing field of both B34 properties is
// re-scanned; any stale "sleeps 5/9" / "up to 5/9" / sofa-bed / roll-out
// wording left anywhere aborts the whole run with a property/field/excerpt
// list for a human to fix by hand — never Property.maxGuests, price,
// includedGuests, extra-guest fee, or any booking field; never a review or
// testimonial (this module has no access to either).
export function planB34CapacityFixes(rows: PropertyContentRow[]): CapacityPlan {
  assertExpectedPropertyRows(rows);
  const ordered = B34_PROPERTIES.map((p) => rows.find((r) => r.id === p.id)!);

  const changes: CapacityFieldChange[] = [];
  const updates: CapacityPlan["updates"] = [];
  const residual: string[] = [];

  for (const row of ordered) {
    const data: Partial<Record<CapacityField, string>> = {};
    for (const field of CAPACITY_FIELDS) {
      const before = row[field];
      if (before == null) continue;
      const { value, fragments } = applyFieldRules(row.slug, field, before);
      if (value === before) continue;
      data[field] = value;
      changes.push({
        id: row.id,
        slug: row.slug,
        field,
        before,
        after: value,
        fragments,
        excerpt: excerptDiff(before, value),
      });
    }
    for (const field of CAPACITY_FIELDS) {
      const value = data[field] ?? row[field];
      if (value == null) continue;
      for (const s of findStaleCapacityExcerpts(field, value)) {
        residual.push(`id=${row.id} ${row.slug}.${field}: "${s.length > 200 ? `${s.slice(0, 200)}…` : s}"`);
      }
    }
    if (Object.keys(data).length > 0) updates.push({ id: row.id, slug: row.slug, data });
  }

  if (residual.length > 0) {
    throw new UnexpectedContentError(
      `Stale B34 capacity/bed wording not covered by the reviewed replacement table — fix by hand in admin, then re-run. Nothing was written.\n  ${residual.join("\n  ")}`
    );
  }

  return { changes, updates, planHash: computePlanHash(changes) };
}
