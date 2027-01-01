/**
 * GuestStay guest-name normalizer (DEC-052). Pure function tests — no Prisma, no I/O. Only
 * synthetic placeholder names are used here, per the task's hard privacy rule.
 */
import { describe, expect, it } from "vitest";
import { isBlankGuestName, normalizeGuestName, normalizeGuestNamePair, splitGuestName } from "@/lib/guest-name";

describe("isBlankGuestName (DEC-053)", () => {
  it("treats null, undefined, and empty string as blank", () => {
    expect(isBlankGuestName(null)).toBe(true);
    expect(isBlankGuestName(undefined)).toBe(true);
    expect(isBlankGuestName("")).toBe(true);
  });

  it("treats whitespace-only and invisible-character-only strings as blank", () => {
    expect(isBlankGuestName("   ")).toBe(true);
    expect(isBlankGuestName("​")).toBe(true);
    expect(isBlankGuestName("⁨⁩")).toBe(true);
  });

  it("treats any real name as not blank", () => {
    expect(isBlankGuestName("Guest A")).toBe(false);
    expect(isBlankGuestName("A")).toBe(false);
  });
});

describe("normalizeGuestName", () => {
  it("returns null for null/undefined/empty input", () => {
    expect(normalizeGuestName(null)).toBeNull();
    expect(normalizeGuestName(undefined)).toBeNull();
    expect(normalizeGuestName("")).toBeNull();
    expect(normalizeGuestName("   ")).toBeNull();
  });

  it("returns null when the input is only invisible/bidi control characters", () => {
    expect(normalizeGuestName("​⁦⁩﻿")).toBeNull();
  });

  it("strips invisible and bidi isolate characters wrapping a name", () => {
    expect(normalizeGuestName("⁨Niña⁩")).toBe("Niña");
  });

  it("collapses internal whitespace (including NBSP) and trims", () => {
    expect(normalizeGuestName("  Guest  A  ")).toBe("Guest A");
  });

  it("removes a trailing pronoun parenthetical, case-insensitive", () => {
    expect(normalizeGuestName("Jesh (She/Her)")).toBe("Jesh");
    expect(normalizeGuestName("Guest A (he/him)")).toBe("Guest A");
    expect(normalizeGuestName("Guest A (THEY/THEM)")).toBe("Guest A");
    expect(normalizeGuestName("Guest A (she/they)")).toBe("Guest A");
  });

  it("strips invisible characters wrapping a pronoun parenthetical (the stored 'Jesh' case)", () => {
    expect(normalizeGuestName("Jesh ⁨(She/Her)⁩")).toBe("Jesh");
  });

  it("never strips a single-word trailing parenthetical (no slash, not pronoun-like)", () => {
    expect(normalizeGuestName("Guest A (Jr)")).toMatch(/^Guest A \(.*jr.*\)$/i);
  });

  it("proper-cases ALL-CAPS and lowercase names, Unicode-aware", () => {
    expect(normalizeGuestName("JERWIN JACOBA")).toBe("Jerwin Jacoba");
    expect(normalizeGuestName("niña maranan")).toBe("Niña Maranan");
    expect(normalizeGuestName("NiÑA Maranan")).toBe("Niña Maranan");
  });

  it("capitalizes each part of a hyphenated name", () => {
    expect(normalizeGuestName("mary-ann")).toBe("Mary-Ann");
    expect(normalizeGuestName("MARY-ANN SANTOS")).toBe("Mary-Ann Santos");
  });

  it("capitalizes each part of an apostrophe name (both ' and ’)", () => {
    expect(normalizeGuestName("o'neil")).toBe("O'Neil");
    expect(normalizeGuestName("o’neil")).toBe("O’Neil");
  });

  it("capitalizes Filipino particles", () => {
    expect(normalizeGuestName("jerwin del rosario")).toBe("Jerwin Del Rosario");
    expect(normalizeGuestName("jerwin de vera")).toBe("Jerwin De Vera");
    expect(normalizeGuestName("maria dela cruz")).toBe("Maria Dela Cruz");
    expect(normalizeGuestName("maria delos santos")).toBe("Maria Delos Santos");
    expect(normalizeGuestName("juan de la cruz")).toBe("Juan De La Cruz");
    expect(normalizeGuestName("sta. maria")).toBe("Sta. Maria");
    expect(normalizeGuestName("sto. domingo")).toBe("Sto. Domingo");
  });

  it("lowercases a connector when it is not the first word", () => {
    expect(normalizeGuestName("Cristina Et Alain Castro")).toBe("Cristina et Alain Castro");
    expect(normalizeGuestName("cristina ET alain castro")).toBe("Cristina et Alain Castro");
    expect(normalizeGuestName("maria y jose")).toBe("Maria y Jose");
    expect(normalizeGuestName("guest a and guest b")).toBe("Guest A and Guest B");
  });

  it("keeps a single initial's case and period", () => {
    expect(normalizeGuestName("Arki A.")).toBe("Arki A.");
    expect(normalizeGuestName("arki a.")).toBe("Arki A.");
    expect(normalizeGuestName("nikki f")).toBe("Nikki F");
  });

  it("is idempotent", () => {
    const cases = [
      "Niña Maranan",
      "Jesh",
      "Jerwin Jacoba",
      "Mary-Ann Santos",
      "O'Neil",
      "Jerwin Del Rosario",
      "Juan De La Cruz",
      "Cristina et Alain Castro",
      "Arki A.",
      "Nikki F",
      "Sta. Maria",
    ];
    for (const value of cases) {
      const once = normalizeGuestName(value);
      expect(normalizeGuestName(once)).toBe(once);
    }
  });
});

describe("splitGuestName", () => {
  it("splits a two-word name", () => {
    expect(splitGuestName("Jane Doe")).toEqual({ first: "Jane", last: "Doe" });
  });

  it("a single word has no last name", () => {
    expect(splitGuestName("Madonna")).toEqual({ first: "Madonna", last: null });
  });

  it("keeps a single-initial last name intact", () => {
    expect(splitGuestName("Arki A.")).toEqual({ first: "Arki", last: "A." });
  });

  it("returns nulls for an empty string", () => {
    expect(splitGuestName("   ")).toEqual({ first: null, last: null });
  });
});

describe("normalizeGuestNamePair", () => {
  it("normalizes both sides together when both are present", () => {
    expect(normalizeGuestNamePair("NiÑA", "Maranan")).toEqual({ firstName: "Niña", lastName: "Maranan" });
  });

  it("normalizes only the side that is present, never moving a lone last name into first", () => {
    expect(normalizeGuestNamePair(null, "maranan")).toEqual({ firstName: null, lastName: "Maranan" });
    expect(normalizeGuestNamePair("jerwin", null)).toEqual({ firstName: "Jerwin", lastName: null });
  });

  it("returns nulls when both are null/empty", () => {
    expect(normalizeGuestNamePair(null, null)).toEqual({ firstName: null, lastName: null });
    expect(normalizeGuestNamePair("", "")).toEqual({ firstName: null, lastName: null });
  });

  it("a single-initial last name survives the join/re-split round trip", () => {
    expect(normalizeGuestNamePair("arki", "a.")).toEqual({ firstName: "Arki", lastName: "A." });
  });

  it("handles a pronoun-parenthetical-wrapped stored name across the pair", () => {
    expect(normalizeGuestNamePair("Jesh ⁨(She/Her)⁩", null)).toEqual({ firstName: "Jesh", lastName: null });
  });

  it("is idempotent", () => {
    const once = normalizeGuestNamePair("NiÑA", "Maranan");
    const twice = normalizeGuestNamePair(once.firstName, once.lastName);
    expect(twice).toEqual(once);
  });
});
