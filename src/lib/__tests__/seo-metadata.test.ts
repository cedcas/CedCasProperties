import { describe, it, expect } from "vitest";
import {
  DEFAULT_OG_IMAGE,
  HOME_URL,
  SEO_FIELD_MAX,
  TITLE_SUFFIX,
  clampSeoTitle,
  normalizeSeoField,
  socialMetadata,
  stripBrandSuffix,
} from "@/lib/seo-metadata";

/**
 * Page-level title + social metadata contract (2026-09-30 SEO audit).
 *
 * - Seeded `Property.seoTitle` values end in "| Haven in Lipa" and the root layout's
 *   title template appends it again, so the property page must strip it first.
 * - Every public page must emit its OWN og:url (= canonical path) and a share image:
 *   App Router openGraph/twitter objects replace the root's instead of merging.
 */

describe("stripBrandSuffix", () => {
  it("removes a seeded '| Haven in Lipa' suffix", () => {
    expect(stripBrandSuffix("Spacious 2BR Vacation Rental in Lipa City, Batangas — Sleeps 9 | Haven in Lipa")).toBe(
      "Spacious 2BR Vacation Rental in Lipa City, Batangas — Sleeps 9"
    );
  });

  it("removes dash and em-dash forms, case-insensitively, with stray whitespace", () => {
    expect(stripBrandSuffix("Cozy 1BR — haven in lipa  ")).toBe("Cozy 1BR");
    expect(stripBrandSuffix("Cozy 1BR - Haven in Lipa")).toBe("Cozy 1BR");
  });

  it("cleans an already-doubled suffix completely", () => {
    expect(stripBrandSuffix("Mickey House — Sleeps 15 | Haven in Lipa | Haven in Lipa")).toBe("Mickey House — Sleeps 15");
  });

  it("leaves titles without a trailing brand untouched, including the brand mid-title", () => {
    expect(stripBrandSuffix("About Haven in Lipa")).toBe("About Haven in Lipa");
    expect(stripBrandSuffix("Become a Haven in Lipa Ambassador — Share Lipa, Earn Rewards")).toBe(
      "Become a Haven in Lipa Ambassador — Share Lipa, Earn Rewards"
    );
    // Hyphenated words must not be mistaken for a separator.
    expect(stripBrandSuffix("Mickey-Themed Family House in Lipa City")).toBe("Mickey-Themed Family House in Lipa City");
  });

  it("never strips a title down to nothing", () => {
    expect(stripBrandSuffix("| Haven in Lipa")).toBe("| Haven in Lipa");
  });
});

describe("clampSeoTitle", () => {
  it("leaves a title that already fits the rendered budget untouched", () => {
    expect(clampSeoTitle("Cozy 1BR Haven in Lipa City")).toBe("Cozy 1BR Haven in Lipa City");
  });

  it("caps the rendered title (title + ' | Haven in Lipa') at 60 chars, cutting at a segment separator", () => {
    // Budget is 60 - 16 (TITLE_SUFFIX) = 44 chars. "Cozy 1BR Haven, " is 16
    // chars, leaving the one comma well inside the 44-char window.
    const long = "Cozy 1BR Haven, " + "x".repeat(50);
    const clamped = clampSeoTitle(long);
    expect((clamped + TITLE_SUFFIX).length).toBeLessThanOrEqual(60);
    expect(clamped).toBe("Cozy 1BR Haven");
  });

  it("falls back to a word boundary when there's no segment separator to cut at", () => {
    const long = "A".repeat(10) + " " + "B".repeat(60);
    const clamped = clampSeoTitle(long);
    expect((clamped + TITLE_SUFFIX).length).toBeLessThanOrEqual(60);
    expect(clamped.endsWith("B")).toBe(false); // never mid-word
  });

  it("never leaves trailing punctuation or whitespace", () => {
    const clamped = clampSeoTitle(
      "Mickey in Lipa — Full Family House, Sleeps 15, Netflix, Wi-Fi, AC, Parking, Kitchen"
    );
    expect(clamped).not.toMatch(/[\s,;:–—-]$/);
  });

  it("never ends on a dangling preposition/article/conjunction after the word-boundary cut (2026-12 SEO review)", () => {
    // Reproduces the live bug: "Mickey-Themed Family Staycation House in Lipa
    // City — Sleeps 7" clamped to "...House in" because the word-boundary cut
    // landed right after "in", with no segment separator inside the budget.
    const clamped = clampSeoTitle("Mickey-Themed Family Staycation House in Lipa City — Sleeps 7");
    expect(clamped).toBe("Mickey-Themed Family Staycation House");
    expect((clamped + TITLE_SUFFIX).length).toBeLessThanOrEqual(60);
    expect(clamped.split(" ").pop()?.toLowerCase()).not.toMatch(
      /^(in|with|for|and|the|a|of|to|near)$/
    );
  });

  it("strips a chain of dangling trailing words, not just the last one", () => {
    const clamped = clampSeoTitle("A".repeat(30) + " House Near the " + "B".repeat(30));
    expect(clamped).toBe("A".repeat(30) + " House");
  });

  it("still cuts at a segment separator inside the budget without invoking the stop-word strip", () => {
    const long = "Cozy 1BR Haven, " + "x".repeat(50);
    expect(clampSeoTitle(long)).toBe("Cozy 1BR Haven");
  });

  it("leaves the other four live property titles unaffected by the stop-word fix", () => {
    expect(clampSeoTitle("Spacious 2BR Vacation Rental in Lipa City, Batangas — Sleeps 10")).toBe(
      "Spacious 2BR Vacation Rental in Lipa City"
    );
    expect(
      clampSeoTitle("Cozy 1BR Vacation Rental in Lipa City, Batangas — Fiber WiFi at 500+ Mbps")
    ).toBe("Cozy 1BR Vacation Rental in Lipa City");
    expect(clampSeoTitle("Mickey-Themed Family House in Lipa City — Sleeps 11, Bunk Room")).toBe(
      "Mickey-Themed Family House in Lipa City"
    );
    expect(clampSeoTitle("Mickey-Themed Full Family House in Lipa City — Sleeps 15")).toBe(
      "Mickey-Themed Full Family House in Lipa"
    );
  });
});

describe("HOME_URL", () => {
  it("is an absolute URL with exactly one trailing slash (matches the sitemap's home entry)", () => {
    expect(HOME_URL).toMatch(/^https?:\/\/[^/]+\/$/);
    expect(HOME_URL.endsWith("//")).toBe(false);
  });
});

describe("socialMetadata", () => {
  it("sets og:url to the page's own path and restates siteName", () => {
    const meta = socialMetadata({ title: "FAQ", description: "d", path: "/faq" });
    expect(meta.openGraph).toMatchObject({ title: "FAQ", description: "d", url: "/faq", siteName: "Haven in Lipa" });
    expect(meta.twitter).toMatchObject({ card: "summary_large_image", title: "FAQ", description: "d" });
  });

  it("falls back to the 1200×630 default image when no page image is given", () => {
    for (const image of [undefined, null, { url: "" }]) {
      const meta = socialMetadata({ title: "t", description: "d", path: "/x", image });
      expect(meta.openGraph).toMatchObject({ images: [DEFAULT_OG_IMAGE] });
      expect(meta.twitter).toMatchObject({ images: [DEFAULT_OG_IMAGE.url] });
    }
    expect(DEFAULT_OG_IMAGE).toMatchObject({ width: 1200, height: 630 });
  });

  it("uses the page's own image when provided", () => {
    const image = { url: "https://example.public.blob.vercel-storage.com/a.jpg", alt: "Cozy 1BR" };
    const meta = socialMetadata({ title: "t", description: "d", path: "/properties/cozy-1-bedroom", image });
    expect(meta.openGraph).toMatchObject({ images: [image] });
    expect(meta.twitter).toMatchObject({ images: [image.url] });
  });
});

describe("normalizeSeoField (admin SEO title/description)", () => {
  it("trims and collapses whitespace", () => {
    expect(normalizeSeoField("  Cozy 1BR\n in   Lipa  ")).toEqual({ value: "Cozy 1BR in Lipa" });
  });

  it("maps blank or null to null so the page falls back to generated copy", () => {
    expect(normalizeSeoField("   ")).toEqual({ value: null });
    expect(normalizeSeoField(null)).toEqual({ value: null });
  });

  it("rejects non-strings and over-long values", () => {
    expect(normalizeSeoField(42)).toHaveProperty("error");
    expect(normalizeSeoField("x".repeat(SEO_FIELD_MAX + 1))).toHaveProperty("error");
    expect(normalizeSeoField("x".repeat(SEO_FIELD_MAX))).toEqual({ value: "x".repeat(SEO_FIELD_MAX) });
  });
});
