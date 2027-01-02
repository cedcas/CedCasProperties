import { describe, expect, it } from "vitest";
import {
  MAX_TOTAL_CAPACITY,
  OWNER_FACT_ALLOWED_AMOUNTS,
  BUSINESS_PHONE_INTL,
  BUSINESS_PHONE_LOCAL,
  buildOwnerFactsPrompt,
  stripBudgetQuestions,
  removeKidsFreeClaims,
  replaceBannedAffordPhrasing,
  needsCapacityHandoff,
  ensureCapacityHandoffLink,
  parseGuestCount,
  buildCapacityContextNote,
  isLargeGroupMessage,
  isLargeGroupToolCall,
  buildLargeGroupHandoffReply,
  fixGasStoveClaims,
  fixCheckoutElevenAmClaims,
  fixB34CheckIn3pmClaims,
  fixEarlyLateHourlyFeeClaims,
  fixCallAnytimeClaims,
} from "../owner-facts";
import { MESSENGER_HREF, type ToolExchange } from "../post-process";

describe("buildOwnerFactsPrompt", () => {
  const prompt = buildOwnerFactsPrompt();

  it("states the max combined capacity and that it counts adults", () => {
    expect(prompt).toContain(`${MAX_TOTAL_CAPACITY} guests`);
    expect(prompt).toMatch(/counts? adults|includes adults/i);
  });

  it("states full payment up front with no half payment or deposit", () => {
    expect(prompt).toMatch(/full payment/i);
    expect(prompt).toMatch(/no half payment/i);
    expect(prompt).toMatch(/no down payment\/deposit/i);
  });

  it("states the flat early check-in/late checkout rate at both houses (DEC-043), subject to availability", () => {
    expect(prompt).toContain("₱200 per hour");
    expect(prompt).not.toContain("₱400 per hour");
    expect(prompt).not.toContain("₱300 per hour");
    expect(prompt).toMatch(/subject to availability/i);
    expect(prompt).toMatch(/DEC-043/);
  });

  it("states quiet hours and the general house rules", () => {
    expect(prompt).toMatch(/10:00 PM to 8:00 AM/);
    expect(prompt).toMatch(/no pets/i);
    expect(prompt).toMatch(/no smoking inside/i);
    expect(prompt).toMatch(/no parties\/events without host approval/i);
  });

  it("instructs never to infer karaoke/amenities from marketing copy", () => {
    expect(prompt).toMatch(/amenities\/amenityDetails/);
    expect(prompt).toMatch(/karaoke-and-lechon dinner/);
    expect(prompt).toMatch(/never infer equipment/i);
  });

  it("instructs calling find_amenity across all properties instead of asking which house", () => {
    expect(prompt).toMatch(/find_amenity/);
    expect(prompt).toMatch(/never ask the guest which house first/i);
  });

  it("is sourced and dated to the Owner", () => {
    expect(prompt).toMatch(/Cedric, 2026-10-14/);
  });

  it("states induction-only / no gas stove, and 12 noon checkout, in English and Tagalog (DEC-042)", () => {
    expect(prompt).toMatch(/Cedric, 2026-12-02, DEC-042/);
    expect(prompt).toMatch(/induction cooktop only/i);
    expect(prompt).toMatch(/no gas stove/i);
    expect(prompt).toMatch(/Induction cooktop lang/i);
    expect(prompt).toMatch(/walang gas stove/i);
    expect(prompt).toMatch(/Checkout is 12 NOON at both houses/);
    expect(prompt).toMatch(/Alas-dose ng tanghali \(12 noon\)/);
    expect(prompt).toMatch(/never say 11 AM/i);
  });

  it("states B34 check-in is 2 PM and B38/Mickey is 3 PM, and never swaps them (DEC-042)", () => {
    expect(prompt).toMatch(/Check-in is 2:00 PM at Original Haven/);
    expect(prompt).toMatch(/3:00 PM at Mickey in Lipa/);
    expect(prompt).toMatch(/never say B34\/Cozy\/Spacious\/Original Haven check-in is 3 PM/i);
  });

  it("points local-places/how-things-work questions to the Welcome Book, with Alfamart + minimarts as fixed facts (Cedric, 2026-10-15)", () => {
    expect(prompt).toMatch(/Cedric, 2026-10-15/);
    expect(prompt).toMatch(/Welcome Book/);
    expect(prompt).toMatch(/Alfamart/);
    expect(prompt).toMatch(/minimarts/);
    expect(prompt).toMatch(/never look up or invent/i);
    expect(prompt).toMatch(/neighborhoodPlaces/);
  });

  it("makes the restaurants/things-to-do lists global, including for B38/Mickey listings", () => {
    expect(prompt).toMatch(/EVERY public listing/);
    expect(prompt).toMatch(/Mickey in Lipa \(B38\) houses/i);
    expect(prompt).toMatch(/get_local_guide/);
  });

  it("keeps house rules/how-tos/check-out steps scoped to the two B34 slugs only", () => {
    expect(prompt).toMatch(/HOUSE RULES, HOW-TOs, and CHECK-OUT STEPS stay scoped ONLY to the two B34 listings/i);
    expect(prompt).toMatch(/cozy-1-bedroom/);
    expect(prompt).toMatch(/spacious-2-bedroom/);
    expect(prompt).toMatch(/NEVER generalize those three to a Mickey in Lipa \(B38\) listing/i);
  });

  it("bans 'can you afford it' phrasing and instructs a booking nudge after a quote", () => {
    expect(prompt).toMatch(/Kaya mo na ba\?/);
    expect(prompt).toMatch(/Kaya n['’]yo ba\?/);
    expect(prompt).toMatch(/Can you afford it\?/);
    expect(prompt).toMatch(/within your budget/i);
    expect(prompt).toMatch(/kaya ba ng budget/i);
    expect(prompt).toMatch(/Want me to help you book it\?/);
  });

  it("bans sharing Wi-Fi or access codes, pointing to Messenger instead", () => {
    expect(prompt).toMatch(/Never share a Wi-Fi name\/password/i);
    expect(prompt).toMatch(/door\/gate\/lock\/keybox code/i);
    expect(prompt).toContain(MESSENGER_HREF);
  });

  it("states the public customer-service number directly and never refuses (DEC-056)", () => {
    expect(prompt).toContain(BUSINESS_PHONE_INTL);
    expect(prompt).toContain(BUSINESS_PHONE_LOCAL);
    expect(prompt).toMatch(/never say you have no number to give out/i);
    expect(prompt).toMatch(/never refuse/i);
    expect(prompt).toMatch(/DEC-056/);
  });

  it("never offers WhatsApp on the new number", () => {
    expect(prompt).toMatch(/do not offer or mention whatsapp/i);
  });

  it("never states the retired phone number", () => {
    expect(prompt).toMatch(/never state the retired number/i);
    expect(prompt).toContain("+63 906 655 4415");
    expect(prompt).toContain("0906 655 4415");
    expect(prompt).toContain("+639066554415");
  });

  it("derives the displayed numbers from BUSINESS_PHONE so they can't drift", () => {
    expect(BUSINESS_PHONE_INTL).toBe("+63 966 522 4975");
    expect(BUSINESS_PHONE_LOCAL).toBe("0966 522 4975");
  });

  it("states calls are answered 8 AM-5 PM Philippine time and bans 'anytime' call claims (DEC-057)", () => {
    expect(prompt).toMatch(/8:00 AM to 5:00 PM Philippine time/);
    expect(prompt).toMatch(/NEVER say or imply the team can be called "anytime"/);
    expect(prompt).toMatch(/anumang oras/);
    expect(prompt).toMatch(/DEC-057/);
  });

  it("says texts and email are welcome anytime, answered within call hours (DEC-057)", () => {
    expect(prompt).toMatch(/Texts to the same number, and email to customerservice@haveninlipa\.com, ARE welcome anytime/);
  });

  it("suggests texting for an urgent after-hours issue, never an invented emergency line (DEC-057)", () => {
    expect(prompt).toMatch(/suggest texting that same number/i);
    expect(prompt).toMatch(/do NOT invent, imply, or offer any separate emergency\/after-hours line/i);
  });

  it("never names Jeanelle or any other staff member to a guest (DEC-057)", () => {
    expect(prompt).toMatch(/Never name Jeanelle or any other staff member/i);
  });
});

describe("OWNER_FACT_ALLOWED_AMOUNTS", () => {
  it("allows the published flat early check-in/late checkout rate (DEC-043)", () => {
    expect(OWNER_FACT_ALLOWED_AMOUNTS.has(200)).toBe(true);
  });

  it("still allows 300/400 — the published extra-guest-per-night fees, unrelated to and unaffected by DEC-043", () => {
    expect(OWNER_FACT_ALLOWED_AMOUNTS.has(400)).toBe(true);
    expect(OWNER_FACT_ALLOWED_AMOUNTS.has(300)).toBe(true);
  });
});

describe("stripBudgetQuestions", () => {
  it("drops a sentence asking the guest's budget", () => {
    const result = stripBudgetQuestions("Sure thing! What's your budget for this stay?");
    expect(result).not.toMatch(/budget/i);
    expect(result).toBe("Sure thing!");
  });

  it("drops a Tagalog budget question (magkano ang budget)", () => {
    const result = stripBudgetQuestions("Sige lang. Magkano ang budget n'yo para dito?");
    expect(result).not.toMatch(/budget/i);
  });

  it("drops a 'how much are you willing to spend' question", () => {
    const result = stripBudgetQuestions("Got it. How much are you willing to spend for the group?");
    expect(result).not.toMatch(/willing to spend/i);
  });

  it("leaves a reply with no budget question untouched", () => {
    const input = "We have a 2BR available for those dates.";
    expect(stripBudgetQuestions(input)).toBe(input);
  });
});

describe("replaceBannedAffordPhrasing", () => {
  it("replaces 'Kaya mo na ba?' with the English booking nudge", () => {
    const result = replaceBannedAffordPhrasing("That'll be ₱5,600 total. Kaya mo na ba?", "en", "How much for two nights?");
    expect(result).not.toMatch(/kaya mo na ba/i);
    expect(result).toContain("Want me to help you book it?");
  });

  it("replaces \"Kaya n'yo ba?\" with the Tagalog booking nudge", () => {
    const result = replaceBannedAffordPhrasing("₱5,600 po lahat. Kaya n'yo ba?", "tl", "Magkano po?");
    expect(result).not.toMatch(/kaya n['’]yo ba/i);
    expect(result).toContain("Gusto n'yo na bang i-book?");
  });

  it("replaces 'Can you afford it?' with the booking nudge", () => {
    const result = replaceBannedAffordPhrasing("The total is ₱5,600. Can you afford it?", "en", "quote please");
    expect(result).not.toMatch(/afford/i);
    expect(result).toContain("Want me to help you book it?");
  });

  it("replaces 'within your budget' with the booking nudge instead of silently dropping it", () => {
    const result = replaceBannedAffordPhrasing("Is ₱5,600 within your budget?", "en", "quote please");
    expect(result).not.toMatch(/budget/i);
    expect(result).toContain("Want me to help you book it?");
  });

  it("replaces 'kaya ba ng budget n'yo' with the Tagalog booking nudge", () => {
    const result = replaceBannedAffordPhrasing("Kaya ba ng budget n'yo ang ₱5,600?", "tl", "magkano po");
    expect(result).not.toMatch(/budget/i);
    expect(result).toContain("Gusto n'yo na bang i-book?");
  });

  it("returns the fixed Batangueño nudge for lang 'btg' regardless of guest wording", () => {
    const result = replaceBannedAffordPhrasing("Kaya mo na ba?", "btg", "magkano po");
    expect(result).toBe("Gusto n'yo na ga i-book?");
  });

  it("leaves a reply with no banned phrasing untouched", () => {
    const input = "The total is ₱5,600 for two nights.";
    expect(replaceBannedAffordPhrasing(input, "en", "")).toBe(input);
  });
});

describe("removeKidsFreeClaims", () => {
  it("replaces a claim that kids don't count toward capacity", () => {
    const result = removeKidsFreeClaims("Sure! Kids don't count toward the capacity, so you're fine.", "en");
    expect(result).not.toMatch(/don'?t count/i);
    expect(result).toContain(MESSENGER_HREF);
  });

  it("replaces a claim that babies stay free of charge", () => {
    const result = removeKidsFreeClaims("Babies stay free of charge with us.", "en");
    expect(result).not.toMatch(/free of charge/i);
    expect(result).toContain(MESSENGER_HREF);
  });

  it("replaces a Tagalog claim that kids aren't counted in the headcount", () => {
    const result = removeKidsFreeClaims("Hindi kasama sa bilang ang mga bata.", "tl");
    expect(result).not.toMatch(/hindi kasama sa bilang/i);
    expect(result).toContain(MESSENGER_HREF);
  });

  it("leaves a reply with no such claim untouched", () => {
    const input = "We can host up to 15 guests at that property.";
    expect(removeKidsFreeClaims(input, "en")).toBe(input);
  });
});

describe("needsCapacityHandoff", () => {
  it("is true when find_stay was called for 24 or more guests", () => {
    const exchanges: ToolExchange[] = [
      { name: "find_stay", input: { checkIn: "2026-12-01", checkOut: "2026-12-02", guests: 24 }, result: { options: [] } },
    ];
    expect(needsCapacityHandoff("Can we fit 24 people?", exchanges)).toBe(true);
  });

  it("is true when get_quote was called for exactly 24 guests", () => {
    const exchanges: ToolExchange[] = [
      { name: "get_quote", input: { slug: "mickey-full", checkIn: "2026-12-01", checkOut: "2026-12-02", guests: 24 }, result: {} },
    ];
    expect(needsCapacityHandoff("quote please", exchanges)).toBe(true);
  });

  it("is false for a guest count under the cap", () => {
    const exchanges: ToolExchange[] = [
      { name: "find_stay", input: { checkIn: "2026-12-01", checkOut: "2026-12-02", guests: 10 }, result: { options: [] } },
    ];
    expect(needsCapacityHandoff("10 of us", exchanges)).toBe(false);
  });

  it("is true when the guest asks whether kids count toward capacity", () => {
    expect(needsCapacityHandoff("Do kids count toward the guest capacity?", [])).toBe(true);
  });

  it("is true for a Tagalog kids/bilang capacity question", () => {
    expect(needsCapacityHandoff("Kasama ba sa bilang ang mga bata namin?", [])).toBe(true);
  });

  it("is true when the guest asks about squeezing in extra people", () => {
    expect(needsCapacityHandoff("Can we squeeze in 2 more people?", [])).toBe(true);
  });

  it("is true when the guest asks for an extra mattress", () => {
    expect(needsCapacityHandoff("Can you add an extra mattress for one more?", [])).toBe(true);
  });

  it("is true for a Tagalog 'dagdag tao' question", () => {
    expect(needsCapacityHandoff("Pwede ba ng dagdag tao?", [])).toBe(true);
  });

  it("is false for an unrelated question", () => {
    expect(needsCapacityHandoff("Do you have WiFi?", [])).toBe(false);
  });
});

describe("ensureCapacityHandoffLink", () => {
  it("adds the Messenger button when forced and not already present", () => {
    const links = ensureCapacityHandoffLink([{ label: "Book Now", href: "/properties/a/book" }], true);
    expect(links).toEqual([
      { label: "Book Now", href: "/properties/a/book" },
      { label: "Message us on Messenger", href: MESSENGER_HREF },
    ]);
  });

  it("does not duplicate an existing Messenger button", () => {
    const existing = [{ label: "Message us on Messenger", href: MESSENGER_HREF }];
    expect(ensureCapacityHandoffLink(existing, true)).toEqual(existing);
  });

  it("leaves links untouched when not forced", () => {
    const links = [{ label: "Book Now", href: "/properties/a/book" }];
    expect(ensureCapacityHandoffLink(links, false)).toBe(links);
  });
});

describe("parseGuestCount", () => {
  it("parses the exact field-reported sentence ('Kami ay 24 na tao ...')", () => {
    expect(parseGuestCount("Kami ay 24 na tao sa ikalawang Sabado ng Nobyembre. Saan kami pwede?")).toBe(24);
  });

  it("parses '24 people'/'24 pax'/'24 guests'/'24 adults'", () => {
    expect(parseGuestCount("We are 24 people for that weekend.")).toBe(24);
    expect(parseGuestCount("24 pax po kami.")).toBe(24);
    expect(parseGuestCount("Can you fit 24 guests?")).toBe(24);
    expect(parseGuestCount("There will be 24 adults.")).toBe(24);
  });

  it("parses '24 katao' (Tagalog compound for 'people')", () => {
    expect(parseGuestCount("24 katao kami sa darating na Sabado.")).toBe(24);
  });

  it("parses a bare 'kami ay 24' idiom with no trailing noun", () => {
    expect(parseGuestCount("Kami ay 24, available ba kayo?")).toBe(24);
  });

  it("parses the number-leading '4 kami' idiom (Owner fixture, 2026-10-16)", () => {
    expect(parseGuestCount("Nobyembre 19 hanggang 21, 4 kami")).toBe(4);
  });

  it("parses '4 na kami'", () => {
    expect(parseGuestCount("4 na kami sa Nobyembre 19 hanggang 21")).toBe(4);
  });

  it("sums a split group like '8 adults + 4 kids'", () => {
    expect(parseGuestCount("We're 8 adults + 4 kids for that weekend.")).toBe(12);
  });

  it("ignores a bare number next to a date, time, or price with no people-noun adjacent", () => {
    expect(parseGuestCount("Pwede ba sa Nov 24? ₱2,800 per night, 9am check-in.")).toBeNull();
  });

  it("returns null when no guest count is mentioned", () => {
    expect(parseGuestCount("Do you have WiFi and parking?")).toBeNull();
  });
});

describe("needsCapacityHandoff — parsed guest count from the guest's own message", () => {
  it("is true for the exact field-reported sentence, with no tool call at all", () => {
    expect(
      needsCapacityHandoff("Kami ay 24 na tao sa ikalawang Sabado ng Nobyembre. Saan kami pwede?", [])
    ).toBe(true);
  });

  it("is true for '24 people' stated in plain English with no tool call", () => {
    expect(needsCapacityHandoff("Can we book for 24 people?", [])).toBe(true);
  });

  it("is false for a guest count under the cap parsed from the message alone", () => {
    expect(needsCapacityHandoff("We are 10 people for that weekend.", [])).toBe(false);
  });
});

describe("buildCapacityContextNote", () => {
  it("includes the parsed count and the Messenger handoff instruction for 24+", () => {
    const note = buildCapacityContextNote("Kami ay 24 na tao sa ikalawang Sabado ng Nobyembre. Saan kami pwede?");
    expect(note).toContain("24");
    expect(note).toContain(MESSENGER_HREF);
    expect(note).toMatch(/do not ask how many nights/i);
  });

  it("is empty when the guest count is under the cap", () => {
    expect(buildCapacityContextNote("We are 10 people for that weekend.")).toBe("");
  });

  it("is empty when no guest count is mentioned", () => {
    expect(buildCapacityContextNote("Do you have WiFi?")).toBe("");
  });
});

describe("isLargeGroupMessage", () => {
  it("is true for a split group that sums to 24 ('8 adults + 16 kids')", () => {
    expect(isLargeGroupMessage("We're 8 adults + 16 kids for that weekend.")).toBe(true);
  });

  it("is true for a plain '24 people' claim", () => {
    expect(isLargeGroupMessage("Can we book for 24 people?")).toBe(true);
  });

  it("is false under the cap", () => {
    expect(isLargeGroupMessage("We are 10 people for that weekend.")).toBe(false);
  });

  it("is false when no guest count is mentioned at all", () => {
    expect(isLargeGroupMessage("Do you have WiFi?")).toBe(false);
  });
});

describe("isLargeGroupToolCall", () => {
  it("is true for a find_stay call with guests >= cap", () => {
    const exchanges: ToolExchange[] = [{ name: "find_stay", input: { guests: 24 }, result: {} }];
    expect(isLargeGroupToolCall(exchanges)).toBe(true);
  });

  it("is true for a get_quote call with guests > cap", () => {
    const exchanges: ToolExchange[] = [{ name: "get_quote", input: { guests: 30 }, result: {} }];
    expect(isLargeGroupToolCall(exchanges)).toBe(true);
  });

  it("is false for a guest count under the cap", () => {
    const exchanges: ToolExchange[] = [{ name: "find_stay", input: { guests: 12 }, result: {} }];
    expect(isLargeGroupToolCall(exchanges)).toBe(false);
  });

  it("is false for an unrelated tool call", () => {
    const exchanges: ToolExchange[] = [{ name: "get_faq", input: { query: "parking" }, result: {} }];
    expect(isLargeGroupToolCall(exchanges)).toBe(false);
  });
});

describe("buildLargeGroupHandoffReply", () => {
  it("returns the fixed English script for lang 'en'", () => {
    expect(buildLargeGroupHandoffReply("en", "24 people please")).toBe(
      "What a big group! For 24 or more guests, our team will plan it with you personally — tap below to message us on Messenger."
    );
  });

  it("returns the fixed Tagalog script for lang 'tl'", () => {
    expect(buildLargeGroupHandoffReply("tl", "24 katao po kami")).toBe(
      "Ang saya, ang dami ninyo! Para sa 24 o higit pang bisita, ang team namin mismo ang tutulong sa inyo — i-tap lang sa ibaba para mag-message sa Messenger."
    );
  });

  it("returns the fixed Batangueño script for lang 'btg', regardless of guest wording", () => {
    expect(buildLargeGroupHandoffReply("btg", "24 people please")).toBe(
      "Aba'y ang dami ninyo, ala eh ang saya! Para sa 24 o higit pa, ang team namin mismo ang aasikaso sa inyo — pindutin lang sa ibaba para mag-message sa Messenger."
    );
  });

  it("auto-detects English from the guest's own message", () => {
    expect(buildLargeGroupHandoffReply("auto", "Can you fit 24 of us next weekend?")).toContain("What a big group!");
  });

  it("auto-detects Tagalog from the guest's own message", () => {
    expect(buildLargeGroupHandoffReply("auto", "Kami ay 24 na tao po, pwede ba kami?")).toContain("Ang saya, ang dami ninyo!");
  });
});

describe("fixGasStoveClaims", () => {
  it("replaces an English 'gas stove' claim with the induction-only fact", () => {
    const result = fixGasStoveClaims("Yes, we have a gas stove in the kitchen.", "en", "Do you have a stove?");
    expect(result).not.toMatch(/we have a gas stove/i);
    expect(result).toBe("Every kitchen has an induction cooktop only — there's no gas stove.");
  });

  it("replaces a Tagalog 'gas stove' claim with the Tagalog induction-only fact", () => {
    const result = fixGasStoveClaims("Oo po, gas stove po ang gamit sa kitchen.", "tl", "May gas stove po ba?");
    expect(result).not.toMatch(/gas stove po ang gamit/i);
    expect(result).toBe("Induction cooktop lang ang lutuan sa lahat ng unit namin — walang gas stove.");
  });

  it("returns the fixed Batangueño sentence for lang 'btg'", () => {
    const result = fixGasStoveClaims("May gas stove po kami.", "btg", "May gas stove po ba?");
    expect(result).toContain("Ala eh, induction cooktop lang ang lutuan sa lahat ng unit namin — walang gas stove.");
  });

  it("leaves a reply with no gas-stove claim untouched", () => {
    const input = "The kitchen has an induction cooktop, fridge, and full cookware.";
    expect(fixGasStoveClaims(input, "en", "")).toBe(input);
  });
});

describe("fixCheckoutElevenAmClaims", () => {
  it("replaces an English '11 AM checkout' claim with the 12 noon fact", () => {
    const result = fixCheckoutElevenAmClaims("Checkout is 11 AM for all our properties.", "en", "What time is checkout?");
    expect(result).not.toMatch(/11\s*(?:am|:00 am)/i);
    expect(result).toContain("Checkout is 12 noon at both houses.");
  });

  it("replaces a Tagalog 'alas-onse ang checkout' claim with the 12 noon fact", () => {
    const result = fixCheckoutElevenAmClaims("Alas-onse ang check-out namin.", "tl", "Anong oras ang check-out?");
    expect(result).not.toMatch(/alas-onse/i);
    expect(result).toContain("Alas-dose ng tanghali (12 noon) ang checkout sa parehong bahay.");
  });

  it("leaves a clean 12 noon reply untouched", () => {
    const input = "Checkout is 12 noon at both houses.";
    expect(fixCheckoutElevenAmClaims(input, "en", "")).toBe(input);
  });

  it("does not misfire on an unrelated '11' near checkout (e.g. a date or price)", () => {
    const input = "Checkout fee for extra guests is ₱300; dates like Nov 11 are open.";
    expect(fixCheckoutElevenAmClaims(input, "en", "")).toBe(input);
  });
});

describe("fixB34CheckIn3pmClaims", () => {
  it("replaces a B34/Cozy/Spacious check-in-is-3pm claim with the 2 PM fact", () => {
    const result = fixB34CheckIn3pmClaims(
      "Check-in at the Cozy 1BR is 3pm.",
      "en",
      "What time is check-in at the Cozy 1BR?"
    );
    expect(result).not.toMatch(/3\s*(?:pm|:00\s*pm)/i);
    expect(result).toContain("Check-in at Original Haven (Cozy 1BR, Spacious 2BR) is 2:00 PM.");
  });

  it("replaces an 'Original Haven' check-in-is-3pm claim in Tagalog", () => {
    const result = fixB34CheckIn3pmClaims(
      "Ang check-in po sa Original Haven ay 3:00 PM.",
      "tl",
      "Anong oras ang check-in sa Original Haven?"
    );
    expect(result).not.toMatch(/3:00\s*PM/);
    expect(result).toContain("2:00 PM ang check-in sa Original Haven (Cozy 1BR, Spacious 2BR).");
  });

  it("leaves a correct Mickey 3 PM check-in reply untouched", () => {
    const input = "Check-in at Mickey in Lipa is 3:00 PM.";
    expect(fixB34CheckIn3pmClaims(input, "en", "")).toBe(input);
  });

  it("leaves a correct B34 2 PM check-in reply untouched", () => {
    const input = "Check-in at the Spacious 2BR is 2:00 PM.";
    expect(fixB34CheckIn3pmClaims(input, "en", "")).toBe(input);
  });
});

describe("fixEarlyLateHourlyFeeClaims (Cedric, 2026-12-03, DEC-043)", () => {
  it("replaces an English ₱400/hour early-check-in claim with the flat ₱200/hour fact", () => {
    const result = fixEarlyLateHourlyFeeClaims(
      "Early check-in is ₱400/hour, subject to confirmation.",
      "en",
      "How much for early check-in?"
    );
    expect(result).not.toMatch(/₱400/);
    expect(result).toBe(
      "Early check-in and late checkout are ₱200 per hour at both houses, subject to availability and confirmation with the team."
    );
  });

  it("replaces an English ₱300/hour late-checkout claim with the flat ₱200/hour fact", () => {
    const result = fixEarlyLateHourlyFeeClaims(
      "Late checkout is ₱300 per hour for Original Haven.",
      "en",
      "How much for late checkout?"
    );
    expect(result).not.toMatch(/₱300/);
    expect(result).toContain("₱200 per hour at both houses");
  });

  it("replaces a Tagalog ₱400 kada oras early-check-in claim with the flat ₱200 fact", () => {
    const result = fixEarlyLateHourlyFeeClaims(
      "Ang early check-in ay ₱400 kada oras sa Mickey.",
      "tl",
      "Magkano ang early check-in?"
    );
    expect(result).not.toMatch(/₱400/);
    expect(result).toContain("₱200 kada oras");
  });

  it("returns the Batangueño-flavored sentence for lang 'btg'", () => {
    const result = fixEarlyLateHourlyFeeClaims(
      "Ang late checkout ay 300 pesos kada oras.",
      "btg",
      "Magkano ang late checkout?"
    );
    expect(result).toContain("Ala eh, ₱200 kada oras");
  });

  it("leaves a correct ₱200/hour early/late statement untouched", () => {
    const input = "Early check-in and late checkout are ₱200 per hour at both houses, subject to availability and confirmation with the team.";
    expect(fixEarlyLateHourlyFeeClaims(input, "en", "")).toBe(input);
  });

  it("never rewrites a ₱300/₱400 extra-guest-per-night statement", () => {
    const input300 = "There's an extra guest fee of ₱300 per guest per night at Original Haven.";
    expect(fixEarlyLateHourlyFeeClaims(input300, "en", "")).toBe(input300);
    const input400 = "There's an extra guest fee of ₱400 per guest per night at Mickey.";
    expect(fixEarlyLateHourlyFeeClaims(input400, "en", "")).toBe(input400);
  });

  it("leaves a reply with no 300/400 hourly-fee claim untouched", () => {
    const input = "Check-in is 2:00 PM and checkout is 12 noon.";
    expect(fixEarlyLateHourlyFeeClaims(input, "en", "")).toBe(input);
  });
});

describe("fixCallAnytimeClaims (Cedric, 2027-01-02, DEC-057)", () => {
  it("replaces an English 'call anytime' claim with the call-hours fact", () => {
    const result = fixCallAnytimeClaims("You can call us anytime.", "en", "When can I call you?");
    expect(result).not.toMatch(/call us anytime/i);
    expect(result).toBe(
      "Calls are answered 8 AM to 5 PM Philippine time, daily — texts and email are welcome anytime and are answered within those hours."
    );
  });

  it("replaces a Tagalog 'tumawag anumang oras' claim with the Tagalog call-hours fact", () => {
    const result = fixCallAnytimeClaims("Pwede kayong tumawag anumang oras.", "tl", "Kailan pwede tumawag?");
    expect(result).not.toMatch(/tumawag anumang oras/);
    expect(result).toContain("Sinasagot namin ang tawag mula 8 AM hanggang 5 PM");
  });

  it("returns the Batangueño-flavored sentence for lang 'btg'", () => {
    const result = fixCallAnytimeClaims("Pwede kayong tumawag kahit anong oras.", "btg", "Kailan pwede tumawag?");
    expect(result).toContain("Ala eh, sinasagot namin ang tawag mula 8 AM hanggang 5 PM");
  });

  it("leaves a correct call-hours statement untouched", () => {
    const input =
      "Calls are answered 8 AM to 5 PM Philippine time, daily — texts and email are welcome anytime and are answered within those hours.";
    expect(fixCallAnytimeClaims(input, "en", "")).toBe(input);
  });

  it("does not misfire on 'text anytime' alone with no call claim nearby", () => {
    const input = "You can text or email us anytime, and we'll reply within business hours.";
    expect(fixCallAnytimeClaims(input, "en", "")).toBe(input);
  });

  it("leaves a reply with no call-hours claim at all untouched", () => {
    const input = "Our number is +63 966 522 4975.";
    expect(fixCallAnytimeClaims(input, "en", "")).toBe(input);
  });
});
