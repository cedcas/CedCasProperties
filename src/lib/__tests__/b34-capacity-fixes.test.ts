import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  B34_PROPERTIES,
  CAPACITY_FIELDS,
  CAPACITY_RULES,
  STALE_CAPACITY,
  applyCapacityRulesToTextField,
  applyCapacityRulesToArrayField,
  applyCapacityRuleToHousePolicies,
  findStaleCapacityExcerpts,
  isStaleCapacitySentence,
  planB34CapacityFixes,
  type CapacityField,
  type PropertyContentRow,
} from "@/lib/b34-capacity-fixes";
import { UnexpectedContentError } from "@/lib/property-content-fixes";

// Frozen fixture: pre = the 9 capacity/bed-bearing fields of cozy-1-bedroom /
// spacious-2-bedroom at the pre-fix state production currently holds; post =
// only the fields this fix (2026-12-06) changed. See the fixture's own
// _comment for how it was generated.
type Fields = Record<CapacityField, string>;
const FX = JSON.parse(
  readFileSync(path.join(__dirname, "fixtures/b34-capacity-pre-post-120626.json"), "utf8")
) as { pre: Record<string, Fields>; post: Record<string, Partial<Fields>> };

const expectedPost = (slug: string): Fields => ({ ...FX.pre[slug], ...FX.post[slug] });

function rowsFrom(get: (slug: string) => Fields): PropertyContentRow[] {
  return B34_PROPERTIES.map((p) => ({ id: p.id, slug: p.slug, ...get(p.slug) }));
}

function applyPlan(rows: PropertyContentRow[]): PropertyContentRow[] {
  const plan = planB34CapacityFixes(rows);
  return rows.map((r) => ({ ...r, ...(plan.updates.find((u) => u.id === r.id)?.data ?? {}) }));
}

const preRows = () => rowsFrom((s) => ({ ...FX.pre[s] }));

describe("b34-capacity-fixes", () => {
  describe("pre-fix production content → the 2026-12-06 capacity/IKEA-bed wording", () => {
    it("the fixture really has a capacity change for both B34 slugs", () => {
      for (const p of B34_PROPERTIES) {
        expect(Object.keys(FX.post[p.slug]).length).toBeGreaterThan(0);
      }
    });

    it.each(B34_PROPERTIES)("$slug: every field ends up byte-equal to the target wording", ({ id, slug }) => {
      const after = applyPlan(preRows()).find((r) => r.id === id)!;
      const want = expectedPost(slug);
      for (const field of CAPACITY_FIELDS) expect(after[field], `${slug}.${field}`).toBe(want[field]);
    });

    it("touches exactly the fields the fix changed (the expected dry-run list)", () => {
      const plan = planB34CapacityFixes(preRows());
      const touched = plan.changes.map((c) => `${c.id}:${c.slug}.${c.field}`);
      const expected = B34_PROPERTIES.flatMap((p) =>
        CAPACITY_FIELDS.filter((f) => f in FX.post[p.slug]).map((f) => `${p.id}:${p.slug}.${f}`)
      );
      expect(touched.sort()).toEqual(expected.sort());
      for (const c of plan.changes) {
        expect(CAPACITY_FIELDS).toContain(c.field);
        expect(c.fragments.length).toBeGreaterThan(0);
        expect(c.excerpt.old).not.toBe("(unchanged)");
      }
    });

    it("is idempotent: a second pass proposes nothing", () => {
      const once = applyPlan(preRows());
      const second = planB34CapacityFixes(once);
      expect(second.changes).toEqual([]);
      expect(second.updates).toEqual([]);
      // The actual current content module (what this fix already wrote to the
      // seed) is also a no-op when run through the plan.
      expect(planB34CapacityFixes(rowsFrom(expectedPost)).changes).toEqual([]);
    });

    it("finds no residual stale capacity wording in post-fix content, and finds it in pre-fix", () => {
      for (const p of B34_PROPERTIES) {
        const post = expectedPost(p.slug);
        for (const f of CAPACITY_FIELDS) expect(findStaleCapacityExcerpts(f, post[f]), `${p.slug}.${f}`).toEqual([]);
      }
      // cozy's stale fields: seoDescription, tagline, heroSummary, bestForSegments,
      // amenityDetails, propertyFaqs, housePolicies (no sofa/roll-out leftover in
      // seoTitle/description for cozy — those two never mentioned a guest count)
      expect(findStaleCapacityExcerpts("tagline", FX.pre["cozy-1-bedroom"].tagline).length).toBeGreaterThan(0);
      expect(findStaleCapacityExcerpts("amenityDetails", FX.pre["cozy-1-bedroom"].amenityDetails).length).toBeGreaterThan(0);
      // spacious's stale fields include seoTitle this time
      expect(findStaleCapacityExcerpts("seoTitle", FX.pre["spacious-2-bedroom"].seoTitle).length).toBeGreaterThan(0);
      expect(findStaleCapacityExcerpts("amenityDetails", FX.pre["spacious-2-bedroom"].amenityDetails).length).toBeGreaterThan(0);
    });

    it("re-serializes JSON fields in the seed's JSON.stringify format", () => {
      for (const c of planB34CapacityFixes(preRows()).changes) {
        if (!["bestForSegments", "amenityDetails", "propertyFaqs", "housePolicies"].includes(c.field)) continue;
        expect(JSON.stringify(JSON.parse(c.after))).toBe(c.after);
      }
    });

    it("writes the real Property.maxGuests-matching numbers into housePolicies only (6 / 10)", () => {
      const after = applyPlan(preRows());
      const cozy = JSON.parse(after.find((r) => r.id === 1)!.housePolicies!);
      const spacious = JSON.parse(after.find((r) => r.id === 2)!.housePolicies!);
      expect(cozy.maxGuests).toBe(6);
      expect(spacious.maxGuests).toBe(10);
    });
  });

  describe("STALE_CAPACITY / isStaleCapacitySentence", () => {
    it("matches the old wording", () => {
      expect(STALE_CAPACITY.test("sleeps up to 5")).toBe(true);
      expect(STALE_CAPACITY.test("up to 9")).toBe(true);
      expect(STALE_CAPACITY.test("Sofa bed (sleeps 2 comfortably)")).toBe(true);
      expect(STALE_CAPACITY.test("Single roll-out bed available on request")).toBe(true);
      expect(STALE_CAPACITY.test("cutlery for 5")).toBe(true);
      expect(STALE_CAPACITY.test("cutlery for 9")).toBe(true);
      expect(isStaleCapacitySentence("Sleeping nine in this unit is comfortable.")).toBe(true);
    });

    it("never flags the new wording as stale", () => {
      expect(STALE_CAPACITY.test("sleeps up to 6")).toBe(false);
      expect(STALE_CAPACITY.test("up to 10")).toBe(false);
      expect(STALE_CAPACITY.test("IKEA daybed (sleeps 3)")).toBe(false);
      expect(STALE_CAPACITY.test("cutlery for 6")).toBe(false);
      expect(STALE_CAPACITY.test("cutlery for 10")).toBe(false);
      expect(isStaleCapacitySentence("Sleeping ten in this unit is comfortable.")).toBe(false);
    });

    it("never matches Mickey/B38's own capacity numbers (7/11/15)", () => {
      expect(STALE_CAPACITY.test("sleeps up to 7")).toBe(false);
      expect(STALE_CAPACITY.test("sleeps up to 11")).toBe(false);
      expect(STALE_CAPACITY.test("sleeps up to 15")).toBe(false);
      expect(STALE_CAPACITY.test("up to 7")).toBe(false);
      expect(STALE_CAPACITY.test("up to 11")).toBe(false);
      expect(STALE_CAPACITY.test("up to 15")).toBe(false);
    });
  });

  describe("preserves unrelated text byte-for-byte", () => {
    it("survives a synthetic admin edit elsewhere in a text field", () => {
      const rows = preRows();
      const cozy = rows.find((r) => r.id === 1)!;
      cozy.heroSummary = `ADMIN NOTE: repainted 2026.\n\n${cozy.heroSummary}\n\nNew line from admin — great stay overall.`;
      const after = applyPlan(rows).find((r) => r.id === 1)!;
      expect(after.heroSummary).toBe(
        `ADMIN NOTE: repainted 2026.\n\n${expectedPost("cozy-1-bedroom").heroSummary}\n\nNew line from admin — great stay overall.`
      );
    });

    it("survives a synthetic admin edit to an unrelated amenityDetails section (Bathroom)", () => {
      const rows = preRows();
      const spacious = rows.find((r) => r.id === 2)!;
      const sections = JSON.parse(spacious.amenityDetails!) as { section: string; items: string[] }[];
      const bathroom = sections.find((s) => s.section === "Bathroom")!;
      bathroom.items.push("Admin-added: extra towels on request");
      spacious.amenityDetails = JSON.stringify(sections);
      const after = applyPlan(rows).find((r) => r.id === 2)!;
      const wantSections = JSON.parse(expectedPost("spacious-2-bedroom").amenityDetails) as { section: string; items: string[] }[];
      const wantBathroom = wantSections.find((s) => s.section === "Bathroom")!;
      wantBathroom.items.push("Admin-added: extra towels on request");
      expect(JSON.parse(after.amenityDetails!)).toEqual(wantSections);
    });

    it("survives a synthetic admin edit elsewhere in a JSON field (propertyFaqs)", () => {
      const rows = preRows();
      const two = rows.find((r) => r.id === 2)!;
      const faqs = JSON.parse(two.propertyFaqs!) as { question: string; answer: string }[];
      faqs.push({ question: "Admin-added?", answer: "Yes — \"quoted\" and unicode ₱ é." });
      two.propertyFaqs = JSON.stringify(faqs);
      const after = applyPlan(rows).find((r) => r.id === 2)!;
      const want = JSON.parse(expectedPost("spacious-2-bedroom").propertyFaqs) as unknown[];
      want.push({ question: "Admin-added?", answer: "Yes — \"quoted\" and unicode ₱ é." });
      expect(after.propertyFaqs).toBe(JSON.stringify(want));
    });

    it("leaves housePolicies' other keys (smoking/parties/pets/notes) untouched", () => {
      const after = applyPlan(preRows()).find((r) => r.id === 1)!;
      const parsed = JSON.parse(after.housePolicies!);
      const pre = JSON.parse(FX.pre["cozy-1-bedroom"].housePolicies);
      expect(parsed.smoking).toBe(pre.smoking);
      expect(parsed.parties).toBe(pre.parties);
      expect(parsed.pets).toBe(pre.pets);
      expect(parsed.notes).toEqual(pre.notes);
      expect(parsed.checkInTime).toBe(pre.checkInTime);
      expect(parsed.checkOutTime).toBe(pre.checkOutTime);
    });

    it("leaves a field without capacity rules untouched (cozy's description)", () => {
      const rows = preRows();
      const cozy = rows.find((r) => r.id === 1)!;
      const before = cozy.description;
      expect(applyPlan(rows).find((r) => r.id === 1)!.description).toBe(before);
    });
  });

  describe("unexpected content aborts the whole run", () => {
    it("throws on a residual stale phrase the table doesn't cover, listing property/field/excerpt", () => {
      const rows = preRows();
      const two = rows.find((r) => r.id === 2)!;
      two.seoDescription = `${two.seoDescription} Also mentions up to 9 again in a side note.`;
      expect(() => planB34CapacityFixes(rows)).toThrow(UnexpectedContentError);
      expect(() => planB34CapacityFixes(rows)).toThrow(/id=2 spacious-2-bedroom\.seoDescription/);
    });

    it("throws when an admin rewrote a targeted amenityDetails section into something unexpected (not the old, not the new)", () => {
      const rows = preRows();
      const cozy = rows.find((r) => r.id === 1)!;
      const sections = JSON.parse(cozy.amenityDetails!) as { section: string; items: string[] }[];
      const idx = sections.findIndex((s) => s.section === "Bedroom (sleeps 2 in primary bed)");
      sections[idx] = { section: "Bedroom (admin rewrote this, sleeps 5 still)", items: ["Queen bed only"] };
      cozy.amenityDetails = JSON.stringify(sections);
      // Not found by deep equality -> treated as "already fixed/edited", not an
      // abort — the residual scan is what catches genuinely-stale leftovers.
      // This admin rewrite still contains "sleeps 5", which the residual scan
      // must catch.
      expect(() => planB34CapacityFixes(rows)).toThrow(UnexpectedContentError);
      expect(() => planB34CapacityFixes(rows)).toThrow(/amenityDetails/);
    });

    it("throws rather than reformat JSON not stored in JSON.stringify format", () => {
      const rows = preRows();
      const cozy = rows.find((r) => r.id === 1)!;
      cozy.amenityDetails = JSON.stringify(JSON.parse(cozy.amenityDetails!), null, 2);
      expect(() => planB34CapacityFixes(rows)).toThrow(/not in JSON\.stringify format/);
    });

    it("throws on an ambiguous (repeated) old text substring", () => {
      expect(() =>
        applyCapacityRulesToTextField(
          "cozy-1-bedroom",
          "heroSummary",
          "x small group stays. Sleeps up to 5, full kitchen y small group stays. Sleeps up to 5, full kitchen"
        )
      ).toThrow(/ambiguous/);
    });

    it("throws on an ambiguous (duplicated) old array element", () => {
      const dup = [
        { question: "Can two couples share the unit?", answer: "The unit can sleep four (queen bed + sofa bed) plus a fifth on a roll-out. Two couples is workable for a short stay, but most couples prefer the privacy of separate rooms — for that, the 2BR is the better fit." },
        { question: "Can two couples share the unit?", answer: "The unit can sleep four (queen bed + sofa bed) plus a fifth on a roll-out. Two couples is workable for a short stay, but most couples prefer the privacy of separate rooms — for that, the 2BR is the better fit." },
      ];
      expect(() => applyCapacityRulesToArrayField("cozy-1-bedroom", "propertyFaqs", JSON.stringify(dup))).toThrow(/ambiguous/);
    });

    it("keeps the {id, slug} assertions for exactly the 2 B34 properties", () => {
      expect(() => planB34CapacityFixes(preRows().slice(0, 1))).toThrow(/exactly 2/);
      const wrongSlug = preRows();
      wrongSlug[1] = { ...wrongSlug[1], slug: "something-else" };
      expect(() => planB34CapacityFixes(wrongSlug)).toThrow(/slug mismatch/);
      const dupId = preRows();
      dupId[1] = { ...dupId[1], id: 1 };
      expect(() => planB34CapacityFixes(dupId)).toThrow(/id=1/);
    });

    it("never touches Mickey/B38 — not in B34_PROPERTIES or CAPACITY_RULES", () => {
      expect(B34_PROPERTIES.map((p) => p.slug)).toEqual(["cozy-1-bedroom", "spacious-2-bedroom"]);
      expect(CAPACITY_RULES["mickey-in-lipa--family-staycation--sleeps-7"]).toBeUndefined();
      expect(CAPACITY_RULES["mickey-in-lipa--family-house--sleeps-11"]).toBeUndefined();
      expect(CAPACITY_RULES["mickey-in-lipa--full-family-house--sleeps-15"]).toBeUndefined();
    });
  });

  describe("housePolicies: never touches a maxGuests value it doesn't recognize", () => {
    it("leaves the value alone (not an abort) if maxGuests already differs from the expected old number", () => {
      const raw = JSON.stringify({ checkInTime: "2 PM", checkOutTime: "12 PM", maxGuests: 8, smoking: "no", parties: "no", pets: "no" });
      const { value, fragments } = applyCapacityRuleToHousePolicies("cozy-1-bedroom", raw);
      expect(value).toBe(raw);
      expect(fragments).toEqual([]);
    });
  });

  describe("replacement table", () => {
    it("covers exactly the 2 expected properties", () => {
      expect(Object.keys(CAPACITY_RULES).sort()).toEqual(B34_PROPERTIES.map((p) => p.slug).sort());
    });

    it("no new text-field phrase contains stale capacity wording", () => {
      for (const rules of Object.values(CAPACITY_RULES)) {
        for (const list of Object.values(rules.text ?? {})) {
          for (const r of list) expect(isStaleCapacitySentence(r.new), r.new).toBe(false);
        }
      }
    });

    it("no new array-element replacement contains stale capacity wording", () => {
      for (const rules of Object.values(CAPACITY_RULES)) {
        for (const list of Object.values(rules.arrays ?? {})) {
          for (const r of list) {
            const strings: string[] = [];
            (function collect(v: unknown) {
              if (typeof v === "string") strings.push(v);
              else if (Array.isArray(v)) v.forEach(collect);
              else if (v && typeof v === "object") Object.values(v).forEach(collect);
            })(r.new);
            for (const s of strings) expect(isStaleCapacitySentence(s), s).toBe(false);
          }
        }
      }
    });

    it("housePolicies rules target exactly Property.maxGuests' real value (6 / 10)", () => {
      expect(CAPACITY_RULES["cozy-1-bedroom"].housePolicies).toEqual({ old: 5, new: 6 });
      expect(CAPACITY_RULES["spacious-2-bedroom"].housePolicies).toEqual({ old: 9, new: 10 });
    });
  });

  describe("planHash", () => {
    it("is stable for the same input and changes when the rows change", () => {
      const a = planB34CapacityFixes(preRows()).planHash;
      expect(a).toMatch(/^[0-9a-f]{16}$/);
      expect(planB34CapacityFixes(preRows()).planHash).toBe(a);
      const edited = preRows();
      edited[0] = { ...edited[0], heroSummary: `${edited[0].heroSummary} (edited)` };
      expect(planB34CapacityFixes(edited).planHash).not.toBe(a);
    });
  });
});
