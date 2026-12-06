import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { TWO_BR, ONE_BR } from "../../../prisma/property-content/b34-content";
import { CANONICAL_PROPERTY_DISPLAY } from "@/lib/property-display";
import { faqs } from "@/lib/faqs";
import { getWelcomeBook } from "@/lib/haven/welcome-book";
import { STALE_CAPACITY, isStaleCapacitySentence } from "@/lib/b34-capacity-fixes";

/**
 * Cedric's B34 capacity fix (2026-12-06): Property.maxGuests is already
 * correct in the database (Cozy 6, Spacious 10) — this locks in that the
 * guest-facing TEXT across the codebase agrees, so the "sleeps 5"/"up to 9"/
 * sofa-bed/roll-out drift this fix corrects can't silently reappear. Scoped
 * to live source — never a guest review/testimonial (neither module here
 * reads either), and never B38/Mickey, whose own capacity numbers (7/11/15)
 * STALE_CAPACITY is deliberately built to never match.
 */
function flatten(value: unknown): string {
  return JSON.stringify(value);
}

describe("B34 capacity/bed wording — no stale 'sleeps 5/9', 'up to 5/9', sofa bed, or roll-out anywhere live", () => {
  it("prisma/property-content/b34-content.ts (seed source for both B34 listings)", () => {
    for (const p of [ONE_BR, TWO_BR]) {
      const haystack = flatten(p);
      expect(STALE_CAPACITY.test(haystack), `${p.slug}: ${haystack.match(STALE_CAPACITY)?.[0]}`).toBe(false);
    }
  });

  it("src/lib/property-display.ts — CANONICAL_PROPERTY_DISPLAY bestFor lines", () => {
    for (const slug of ["cozy-1-bedroom", "spacious-2-bedroom"]) {
      const bestFor = CANONICAL_PROPERTY_DISPLAY[slug].bestFor;
      expect(isStaleCapacitySentence(bestFor), `${slug}: "${bestFor}"`).toBe(false);
    }
    // the real numbers this fix wires in
    expect(CANONICAL_PROPERTY_DISPLAY["cozy-1-bedroom"].bestFor).toContain("6");
    expect(CANONICAL_PROPERTY_DISPLAY["spacious-2-bedroom"].bestFor).toContain("10");
  });

  it("src/lib/faqs.ts — site-wide FAQ content", () => {
    const haystack = flatten(faqs);
    // STALE_CAPACITY never matches "up to 24" (the DEC-001 combined-house
    // figure) or Mickey's own 7/11/15 numbers — only the B34-specific stale
    // phrases are banned here, and both survive untouched.
    expect(STALE_CAPACITY.test(haystack), haystack.match(STALE_CAPACITY)?.[0]).toBe(false);
    expect(haystack).toContain("up to 24 guests total");
    expect(haystack).toContain("sleeps up to 6");
    expect(haystack).toContain("sleeps up to 10");
  });

  it("src/lib/haven/welcome-book.ts — HOUSE_RULES max-occupancy line (B34-only)", () => {
    const book = getWelcomeBook("cozy-1-bedroom");
    const occupancyLine = book.houseRules!.find((r) => /max occupancy/i.test(r))!;
    expect(occupancyLine).toBeTruthy();
    expect(STALE_CAPACITY.test(occupancyLine)).toBe(false);
    expect(occupancyLine).toContain("1-Bedroom listing 6");
    expect(occupancyLine).toContain("2-Bedroom listing 10");
  });

  it("src/components/admin/PropertyForm.tsx — SEO title placeholder example", () => {
    const source = readFileSync(
      path.join(__dirname, "../../../src/components/admin/PropertyForm.tsx"),
      "utf8"
    );
    expect(source).not.toMatch(/Sleeps 5\b/);
    expect(source).toContain("Sleeps 6");
  });
});
