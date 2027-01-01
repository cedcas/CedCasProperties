/**
 * UGSR Phase 5 (P06) — classification/extraction pure functions. Every fixture below is
 * synthetic ("Guest A" / "HM00000001" style placeholders) — never real guest data, per the
 * hard privacy rule for this phase.
 */
import { describe, expect, it } from "vitest";
import {
  normalizeEmailText,
  classifyAirbnbEmail,
  extractReservationCodeFromEmail,
  mapListingTitleToPropertySlug,
  extractListingTitleBeforeEntireHomeApt,
  findListingSlugByScanningLines,
  extractGuestNameFromEmail,
  parseGuestCountLine,
  extractGuestCountFromBody,
  extractCheckInCheckOutDates,
  extractCancellationDateRange,
  extractAirbnbEmailFields,
  KNOWN_LISTING_SLUGS,
} from "../airbnb-email";

const CODE = "HM00000001";
const CODE_URL = `https://www.airbnb.com/hosting/reservations/details/${CODE}`;

function confirmationBody(listingTitle: string, dateLine: string, guestsLine: string, code = CODE): string {
  return [
    listingTitle,
    "Entire home/apt",
    "",
    "Check-in  Checkout",
    dateLine,
    "",
    "GUESTS",
    guestsLine,
    "",
    "CONFIRMATION CODE",
    code,
    "",
    `https://www.airbnb.com/hosting/reservations/details/${code}`,
  ].join("\n");
}

describe("normalizeEmailText", () => {
  it("strips invisible/zero-width characters and %opentrack%", () => {
    const dirty = "Reservation​ confirmed­ - Guest A%opentrack%﻿ arrives";
    expect(normalizeEmailText(dirty)).toBe("Reservation confirmed - GuestA arrives");
  });

  it("collapses runs of blank lines", () => {
    expect(normalizeEmailText("line1\n\n\n\nline2")).toBe("line1\n\nline2");
  });

  it("handles null/undefined/empty", () => {
    expect(normalizeEmailText(null)).toBe("");
    expect(normalizeEmailText(undefined)).toBe("");
    expect(normalizeEmailText("")).toBe("");
  });
});

describe("classifyAirbnbEmail", () => {
  it("classifies a confirmation", () => {
    expect(classifyAirbnbEmail("Reservation confirmed - Guest A arrives Mon Dec 28", "")).toBe("new_reservation");
  });

  it("classifies 'Reservation updated' as a modification", () => {
    expect(classifyAirbnbEmail("Reservation updated", "GUEST A AGREED TO CHANGE THEIR RESERVATION")).toBe("modification");
  });

  it("classifies 'Your reservation change was accepted' as a modification", () => {
    expect(classifyAirbnbEmail("Your reservation change was accepted", "")).toBe("modification");
  });

  it("classifies a body headline alteration as a modification even with a generic subject", () => {
    expect(classifyAirbnbEmail("A note from Airbnb", "GUEST A AGREED TO CHANGE THEIR RESERVATION")).toBe("modification");
  });

  it("classifies an alteration REQUEST (not applied) as unknown — never a write", () => {
    expect(classifyAirbnbEmail("Guest A wants to change their reservation", "ORIGINAL DATES\nREQUESTED DATES")).toBe("unknown");
  });

  it("classifies a declined alteration as unknown", () => {
    expect(classifyAirbnbEmail(`Declined: Request to alter reservation ${CODE}`, "")).toBe("unknown");
  });

  it("classifies cancellations", () => {
    expect(classifyAirbnbEmail("Canceled: Guest A's reservation", "")).toBe("cancellation");
    expect(classifyAirbnbEmail(`Reservation ${CODE} on Dec 25, 2026 Canceled`, "")).toBe("cancellation");
    expect(classifyAirbnbEmail("Reservation canceled: Guest A", "")).toBe("cancellation");
    expect(classifyAirbnbEmail("A note from Airbnb", "RESERVATION CANCELED\nListing #123")).toBe("cancellation");
  });

  it("classifies reminders, checked before confirmation's shared 'Reservation' prefix", () => {
    expect(classifyAirbnbEmail("Reservation reminder: Guest A is coming soon!", "")).toBe("reminder");
    expect(classifyAirbnbEmail("Reservation reminder - Dec 28, 2026", "")).toBe("reminder");
  });

  it("classifies pending/reminder-request subjects as unknown", () => {
    expect(classifyAirbnbEmail("Pending: Reservation Request from Guest A", "")).toBe("unknown");
    expect(classifyAirbnbEmail("Reminder: Reservation Request from Guest A", "")).toBe("unknown");
  });

  it("classifies an unrecognized subject/body as unknown", () => {
    expect(classifyAirbnbEmail("Your receipt from Airbnb", "Thanks for your payment")).toBe("unknown");
  });
});

describe("extractReservationCodeFromEmail", () => {
  it("extracts the HM code from a reservation URL (preferred)", () => {
    expect(extractReservationCodeFromEmail(`See details: ${CODE_URL}`)).toBe(CODE);
  });

  it("falls back to a bare HM code in text when no URL is present", () => {
    expect(extractReservationCodeFromEmail(`Declined: Request to alter reservation ${CODE}`)).toBe(CODE);
  });

  it("returns null when no code is present", () => {
    expect(extractReservationCodeFromEmail("no code here")).toBeNull();
  });
});

describe("mapListingTitleToPropertySlug", () => {
  it("maps every one of the 5 known HIL slugs from a realistic title variant", () => {
    expect(mapListingTitleToPropertySlug("Cozy 1BR Haven | Pool & Netflix")).toBe("cozy-1-bedroom");
    expect(mapListingTitleToPropertySlug("Newly Built 1-BR Haven in Lipa City")).toBe("cozy-1-bedroom");
    expect(mapListingTitleToPropertySlug("Spacious 2BR Getaway | Family Friendly")).toBe("spacious-2-bedroom");
    expect(mapListingTitleToPropertySlug("Mickey in Lipa - Family Staycation (Sleeps 7)")).toBe(
      "mickey-in-lipa--family-staycation--sleeps-7"
    );
    expect(mapListingTitleToPropertySlug("Mickey in Lipa - Family House (Sleeps 11)")).toBe(
      "mickey-in-lipa--family-house--sleeps-11"
    );
    expect(mapListingTitleToPropertySlug("Mickey in Lipa - Full Family House (Sleeps 15)")).toBe(
      "mickey-in-lipa--full-family-house--sleeps-15"
    );
  });

  it("never guesses: returns null for an unrecognized title", () => {
    expect(mapListingTitleToPropertySlug("Beautiful Staycation House")).toBeNull();
  });

  it("returns null for a missing title", () => {
    expect(mapListingTitleToPropertySlug(null)).toBeNull();
    expect(mapListingTitleToPropertySlug(undefined)).toBeNull();
  });

  it("every known HIL slug is reachable by at least one matcher fixture above", () => {
    const reachable = new Set([
      mapListingTitleToPropertySlug("Cozy 1BR Haven | Pool & Netflix"),
      mapListingTitleToPropertySlug("Spacious 2BR Getaway | Family Friendly"),
      mapListingTitleToPropertySlug("Mickey in Lipa - Family Staycation (Sleeps 7)"),
      mapListingTitleToPropertySlug("Mickey in Lipa - Family House (Sleeps 11)"),
      mapListingTitleToPropertySlug("Mickey in Lipa - Full Family House (Sleeps 15)"),
    ]);
    for (const slug of KNOWN_LISTING_SLUGS) expect(reachable.has(slug)).toBe(true);
  });
});

describe("extractListingTitleBeforeEntireHomeApt", () => {
  it("pulls the line immediately before 'Entire home/apt'", () => {
    const body = ["Cozy 1BR Haven | Pool & Netflix", "Entire home/apt", "Check-in  Checkout"].join("\n");
    expect(extractListingTitleBeforeEntireHomeApt(body)).toBe("Cozy 1BR Haven | Pool & Netflix");
  });

  it("returns null when the anchor line is absent", () => {
    expect(extractListingTitleBeforeEntireHomeApt("no anchor here")).toBeNull();
  });
});

describe("findListingSlugByScanningLines (item 7 fallback)", () => {
  it("finds the one line that maps to a known listing", () => {
    const body = ["GUEST A AGREED TO CHANGE THEIR RESERVATION", "Cozy 1BR Haven | Pool & Netflix", "", CODE_URL].join("\n");
    expect(findListingSlugByScanningLines(body)).toBe("cozy-1-bedroom");
  });

  it("returns null when no line matches", () => {
    expect(findListingSlugByScanningLines("nothing listing-shaped here")).toBeNull();
  });

  it("returns null (never guesses) when two different lines match two different listings", () => {
    const body = ["Spacious 2BR Getaway | Family Friendly", "Mickey in Lipa - Family House (Sleeps 11)"].join("\n");
    expect(findListingSlugByScanningLines(body)).toBeNull();
  });
});

describe("extractGuestNameFromEmail", () => {
  it("extracts from a confirmation subject", () => {
    expect(extractGuestNameFromEmail("Reservation confirmed - Guest A arrives Mon Dec 28", "")).toEqual({
      firstName: "Guest",
      lastName: "A",
    });
  });

  it("extracts from a reminder subject", () => {
    expect(extractGuestNameFromEmail("Reservation reminder: Guest A is coming soon!", "")).toEqual({
      firstName: "Guest",
      lastName: "A",
    });
  });

  it("extracts from a modification body headline, normalized (DEC-052) rather than left ALL-CAPS", () => {
    expect(extractGuestNameFromEmail("Reservation updated", "GUEST A AGREED TO CHANGE THEIR RESERVATION")).toEqual({
      firstName: "Guest",
      lastName: "A",
    });
  });

  it("never reads the guest's free-text message — returns nulls when nothing matches", () => {
    expect(extractGuestNameFromEmail("Receipt from Airbnb", "Thanks for staying!")).toEqual({
      firstName: null,
      lastName: null,
    });
  });

  it("single-token names have no last name", () => {
    expect(extractGuestNameFromEmail("Reservation confirmed - Cher arrives Mon Dec 28", "")).toEqual({
      firstName: "Cher",
      lastName: null,
    });
  });
});

describe("parseGuestCountLine / extractGuestCountFromBody", () => {
  it("adults only", () => {
    expect(parseGuestCountLine("9 adults")).toBe(9);
  });

  it("adults + children", () => {
    expect(parseGuestCountLine("2 adults, 3 children")).toBe(5);
  });

  it("adults + child + infant — infants excluded", () => {
    expect(parseGuestCountLine("4 adults, 1 child, 1 infant")).toBe(5);
  });

  it("returns null when nothing matches", () => {
    expect(parseGuestCountLine("not a guest line")).toBeNull();
  });

  it("extracts the line after a GUESTS anchor from a full body", () => {
    const body = confirmationBody("Cozy 1BR Haven", "Mon, Dec 28, 2026   Tue, Dec 29, 2026", "2 adults, 3 children");
    expect(extractGuestCountFromBody(body)).toBe(5);
  });

  it("skips a blank line between the GUESTS header and its value (real-body bug, DEC-050 follow-up)", () => {
    const body = ["GUESTS", "", "2 adults, 3 children"].join("\n");
    expect(extractGuestCountFromBody(body)).toBe(5);
  });
});

describe("extractCheckInCheckOutDates", () => {
  it("reads explicit years", () => {
    const body = confirmationBody("Cozy 1BR Haven", "Mon, Dec 28, 2026   Tue, Dec 29, 2026", "2 adults");
    const { checkInDate, checkOutDate } = extractCheckInCheckOutDates(body, new Date("2026-12-20T00:00:00Z"));
    expect(checkInDate?.toISOString()).toBe("2026-12-28T00:00:00.000Z");
    expect(checkOutDate?.toISOString()).toBe("2026-12-29T00:00:00.000Z");
  });

  it("infers the year when absent, close to the email's send date", () => {
    const body = confirmationBody("Cozy 1BR Haven", "Mon, Dec 28   Tue, Dec 29", "2 adults");
    const { checkInDate, checkOutDate } = extractCheckInCheckOutDates(body, new Date("2026-12-26T09:00:00Z"));
    expect(checkInDate?.toISOString()).toBe("2026-12-28T00:00:00.000Z");
    expect(checkOutDate?.toISOString()).toBe("2026-12-29T00:00:00.000Z");
  });

  it("rolls a yearless date across a year boundary towards whichever year is closest to the email date", () => {
    const body = confirmationBody("Cozy 1BR Haven", "Mon, Dec 30   Fri, Jan 2", "2 adults");
    const { checkInDate, checkOutDate } = extractCheckInCheckOutDates(body, new Date("2026-12-26T09:00:00Z"));
    expect(checkInDate?.toISOString()).toBe("2026-12-30T00:00:00.000Z");
    expect(checkOutDate?.toISOString()).toBe("2027-01-02T00:00:00.000Z");
  });

  it("returns nulls when the Check-in/Checkout anchor is missing", () => {
    expect(extractCheckInCheckOutDates("no anchor here", new Date())).toEqual({ checkInDate: null, checkOutDate: null });
  });

  it("normalizes invisible characters before matching", () => {
    const body = confirmationBody("Cozy​ 1BR Haven", "Mon, Dec 28, 2026   Tue, Dec 29, 2026", "2 adults");
    const { checkInDate, checkOutDate } = extractCheckInCheckOutDates(body, new Date("2026-12-20T00:00:00Z"));
    expect(checkInDate?.toISOString()).toBe("2026-12-28T00:00:00.000Z");
    expect(checkOutDate?.toISOString()).toBe("2026-12-29T00:00:00.000Z");
  });

  it("reads the date line when a blank line separates it from the Check-in/Checkout header (real-body bug, DEC-050 follow-up)", () => {
    const body = [
      "Cozy 1BR Haven",
      "Entire home/apt",
      "",
      "Check-in     Checkout",
      "",
      "Tue, Dec 8   Wed, Dec 9",
      "",
      "GUESTS",
      "2 adults",
    ].join("\n");
    const { checkInDate, checkOutDate } = extractCheckInCheckOutDates(body, new Date("2026-12-08T09:00:00Z"));
    expect(checkInDate?.toISOString()).toBe("2026-12-08T00:00:00.000Z");
    expect(checkOutDate?.toISOString()).toBe("2026-12-09T00:00:00.000Z");
  });

  it("still returns nulls when only blank lines follow the header (no value line at all)", () => {
    const body = ["Check-in     Checkout", "", ""].join("\n");
    expect(extractCheckInCheckOutDates(body, new Date())).toEqual({ checkInDate: null, checkOutDate: null });
  });
});

describe("extractCancellationDateRange", () => {
  it("reads a same-month range with no year, inferring from the email date", () => {
    const body = [
      "RESERVATION CANCELED",
      "Cozy 1BR Haven | Pool & Netflix",
      "Listing #12345678",
      "",
      "Dec 25 – 27, 3 guests",
      "",
      "Unfortunately, your guest Guest had to cancel.",
    ].join("\n");
    const { checkInDate, checkOutDate } = extractCancellationDateRange(body, new Date("2026-12-26T09:00:00Z"));
    expect(checkInDate?.toISOString()).toBe("2026-12-25T00:00:00.000Z");
    expect(checkOutDate?.toISOString()).toBe("2026-12-27T00:00:00.000Z");
  });

  it("reads a month-spanning range with an explicit year", () => {
    const body = "RESERVATION CANCELED\nDec 30 – Jan 2, 2027, 2 guests";
    const { checkInDate, checkOutDate } = extractCancellationDateRange(body, new Date("2026-12-26T00:00:00Z"));
    expect(checkInDate?.toISOString()).toBe("2026-12-30T00:00:00.000Z");
    expect(checkOutDate?.toISOString()).toBe("2027-01-02T00:00:00.000Z");
  });

  it("returns nulls when no range is present", () => {
    expect(extractCancellationDateRange("no range here", new Date())).toEqual({ checkInDate: null, checkOutDate: null });
  });
});

describe("extractAirbnbEmailFields — full templates", () => {
  const emailDate = new Date("2026-12-20T00:00:00Z");

  it("confirmation: every field", () => {
    const subject = "Reservation confirmed - Guest A arrives Mon Dec 28";
    const body = confirmationBody("Cozy 1BR Haven | Pool & Netflix", "Mon, Dec 28, 2026   Tue, Dec 29, 2026", "2 adults, 1 child");
    const fields = extractAirbnbEmailFields("new_reservation", subject, body, emailDate);
    expect(fields).toMatchObject({
      reservationCode: CODE,
      propertySlug: "cozy-1-bedroom",
      guestFirstName: "Guest",
      guestLastName: "A",
      guestCount: 3,
    });
    expect(fields.checkInDate?.toISOString()).toBe("2026-12-28T00:00:00.000Z");
    expect(fields.checkOutDate?.toISOString()).toBe("2026-12-29T00:00:00.000Z");
  });

  it("modification applied: usually only a code, no dates/guest count", () => {
    const subject = "Reservation updated";
    const body = ["GUEST A AGREED TO CHANGE THEIR RESERVATION", "Cozy 1BR Haven | Pool & Netflix", "", CODE_URL].join("\n");
    const fields = extractAirbnbEmailFields("modification", subject, body, emailDate);
    expect(fields.reservationCode).toBe(CODE);
    expect(fields.guestFirstName).toBe("Guest"); // normalized from ALL-CAPS (DEC-052)
    expect(fields.checkInDate).toBeNull();
    expect(fields.checkOutDate).toBeNull();
    expect(fields.guestCount).toBeNull();
  });

  it("modification applied: recovers the listing by scanning body lines when there's no 'Entire home/apt' anchor (item 7)", () => {
    const subject = "Reservation updated";
    const body = ["GUEST A AGREED TO CHANGE THEIR RESERVATION", "Spacious 2BR Getaway | Family Friendly", "", CODE_URL].join("\n");
    const fields = extractAirbnbEmailFields("modification", subject, body, emailDate);
    expect(fields.propertySlug).toBe("spacious-2-bedroom");
  });

  it("modification applied: never guesses when the body scan matches more than one distinct listing", () => {
    const subject = "Your reservation change was accepted";
    const body = [
      "GUEST A AGREED TO CHANGE THEIR RESERVATION",
      "Spacious 2BR Getaway | Family Friendly",
      "Mickey in Lipa - Family Staycation (Sleeps 7)",
      "",
      CODE_URL,
    ].join("\n");
    const fields = extractAirbnbEmailFields("modification", subject, body, emailDate);
    expect(fields.propertySlug).toBeNull();
  });

  it("modification applied: null when nothing in the body scan maps to a known listing", () => {
    const subject = "Reservation updated";
    const body = ["GUEST A AGREED TO CHANGE THEIR RESERVATION", "", CODE_URL].join("\n");
    const fields = extractAirbnbEmailFields("modification", subject, body, emailDate);
    expect(fields.propertySlug).toBeNull();
  });

  it("cancellation: code, dates, no guest-identity requirement for matching", () => {
    const subject = `Canceled: Reservation ${CODE} on Dec 25, 2026`;
    const body = [
      "RESERVATION CANCELED",
      "Cozy 1BR Haven | Pool & Netflix",
      "Listing #12345678",
      "Dec 25 – 27, 3 guests",
      `Unfortunately, your guest Guest had to cancel reservation ${CODE} for Dec 25 – 27.`,
    ].join("\n");
    const fields = extractAirbnbEmailFields("cancellation", subject, body, emailDate);
    expect(fields.reservationCode).toBe(CODE);
    expect(fields.propertySlug).toBeNull(); // no "Entire home/apt" anchor in a cancellation body
    expect(fields.checkInDate?.toISOString()).toBe("2026-12-25T00:00:00.000Z");
    expect(fields.checkOutDate?.toISOString()).toBe("2026-12-27T00:00:00.000Z");
  });

  it("reminder: full fields, year inferred", () => {
    const subject = "Reservation reminder: Guest A is coming soon!";
    const body = confirmationBody("Mickey in Lipa - Family Staycation (Sleeps 7)", "Mon, Dec 28   Tue, Dec 29", "9 adults");
    const fields = extractAirbnbEmailFields("reminder", subject, body, new Date("2026-12-26T09:00:00Z"));
    expect(fields).toMatchObject({
      reservationCode: CODE,
      propertySlug: "mickey-in-lipa--family-staycation--sleeps-7",
      guestFirstName: "Guest",
      guestLastName: "A",
      guestCount: 9,
    });
  });

  it("never extracts a phone number, email address, or payment amount — those fields don't exist on the output", () => {
    const subject = "Reservation confirmed - Guest A arrives Mon Dec 28";
    const body = confirmationBody("Cozy 1BR Haven", "Mon, Dec 28, 2026   Tue, Dec 29, 2026", "2 adults") + "\nPhone Number (Last 4 Digits): 1234\nguest@example.test";
    const fields = extractAirbnbEmailFields("new_reservation", subject, body, emailDate);
    const serialized = JSON.stringify(fields);
    expect(serialized).not.toContain("1234");
    expect(serialized).not.toContain("guest@example.test");
  });
});
