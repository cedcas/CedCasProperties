import { describe, expect, it } from "vitest";
import { TWO_BR, ONE_BR } from "../../../prisma/property-content/b34-content";
import { SLEEPS_7, SLEEPS_11, SLEEPS_15 } from "../../../prisma/property-content/mickey-content";

/**
 * Owner incident (2026-12-02, DEC-042): the seed content for every listing still said
 * "Stove (gas)"/bare "Stove" in its kitchen amenity row — the root cause of Haven telling a
 * guest there's a gas stove. This locks in that the seed source (not just the runtime
 * sanitizer in kitchen-checkin-sanitizer.ts) says induction, for every listing.
 */
const ALL_LISTINGS = [TWO_BR, ONE_BR, SLEEPS_7, SLEEPS_11, SLEEPS_15];

function flatten(value: unknown): string {
  return JSON.stringify(value);
}

describe("property-content seed — no gas stove anywhere (DEC-042)", () => {
  it.each(ALL_LISTINGS.map((p) => [p.slug, p] as const))("%s: no 'gas stove' / 'Stove (gas)' / 'gas burner' / 'LPG'", (_slug, p) => {
    const haystack = flatten(p).toLowerCase();
    expect(haystack).not.toMatch(/gas stove|stove\s*\(\s*gas\s*\)|gas burner|\blpg\b/);
  });

  it.each(ALL_LISTINGS.map((p) => [p.slug, p] as const))("%s: every kitchen amenity item says induction cooktop, never a bare 'Stove'", (_slug, p) => {
    const kitchenSection = p.amenityDetails.find((s) => /kitchen/i.test(s.section));
    expect(kitchenSection, `${p.slug} has a Kitchen amenity section`).toBeTruthy();
    const items = kitchenSection!.items.join(" | ");
    expect(items).toMatch(/induction cooktop/i);
    expect(items).not.toMatch(/\bstove\b/i);
  });

  it("the Spacious 2BR cook FAQ says induction cooktop, not 'Full stove'", () => {
    const cookFaq = TWO_BR.propertyFaqs.find((f) => /cook/i.test(f.question));
    expect(cookFaq, `${TWO_BR.slug} has a 'cook' FAQ`).toBeTruthy();
    expect(cookFaq!.answer).toMatch(/induction cooktop/i);
    expect(cookFaq!.answer).not.toMatch(/\bstove\b/i);
  });

  it("Mickey's shared cook FAQ says induction cooktop, not a bare 'stove'", () => {
    for (const p of [SLEEPS_7, SLEEPS_11, SLEEPS_15]) {
      const cookFaq = p.propertyFaqs.find((f) => /cook/i.test(f.question));
      expect(cookFaq, `${p.slug} has a 'cook' FAQ`).toBeTruthy();
      expect(cookFaq!.answer).toMatch(/induction cooktop/i);
      expect(cookFaq!.answer).not.toMatch(/\bstove\b/i);
    }
  });
});
