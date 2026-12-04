import { describe, expect, it } from "vitest";
import { buildHavenSystemPrompt } from "../system-prompt";
import { SOCIAL_LINKS, SOCIAL_LINK_URLS } from "@/lib/social-links";

describe("buildHavenSystemPrompt", () => {
  it("always offers the https Messenger handoff link, never the scheme-less form alone", () => {
    const prompt = buildHavenSystemPrompt("en");
    expect(prompt).toContain("https://m.me/haveninlipa");
  });

  describe("terms of address", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("bans partner/pare/bro/sis/dude unless the guest used the word first", () => {
      expect(prompt).toMatch(/"partner".*"pare".*"bro".*"sis".*"dude"/);
      expect(prompt).toMatch(/guest used that exact word first/i);
    });

    it("gates parekoy/marekoy on a clear gender cue, with a gendered-name and a neutral-name example", () => {
      expect(prompt).toMatch(/parekoy.*male/i);
      expect(prompt).toMatch(/marekoy.*female/i);
      expect(prompt).toMatch(/clear gender cue/i);
      expect(prompt).toContain("Ako si Maria");
      expect(prompt).toContain("marekoy");
      expect(prompt).toContain("Ako si Juan");
      expect(prompt).toContain("Ako si Toni");
      expect(prompt).toMatch(/unisex or ambiguous name/i);
    });

    it("documents the neutral default terms", () => {
      expect(prompt).toContain("kabayan");
      expect(prompt).toContain("kaibigan");
      expect(prompt).toContain("ka-Haven");
    });
  });

  describe("pricing arithmetic ban", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("forbids multiplying or summing a nightly rate itself", () => {
      expect(prompt).toMatch(/never multiply, sum, or otherwise do arithmetic/i);
      expect(prompt).toMatch(/nights? ×.*nightly rate|nights.*rate/i);
    });

    it("says pricePerNight may only be stated as a 'from' figure, never multiplied", () => {
      expect(prompt).toMatch(/from ₱X\/night/);
    });

    it("says the only total allowed is the one get_quote/find_stay returned this turn", () => {
      expect(prompt).toMatch(/get_quote or find_stay returned THIS turn/);
    });

    it("requires a base/listing rate to always read 'from ₱X'/'simula ₱X', and exempts a dated quote line (Cedric, 2026-10-15)", () => {
      expect(prompt).toMatch(/simula ₱X kada gabi/);
      expect(prompt).toMatch(/rates\s*can change/i);
      expect(prompt).toMatch(/does NOT apply to an exact dated quote line/i);
    });
  });

  describe("stay-range end-date guard (DEC-029)", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("instructs the model to copy stayLabel verbatim, ending on the check-out date", () => {
      expect(prompt).toMatch(/always ends on the check-out date/i);
      expect(prompt).toMatch(/never.*on the last occupied\s*night/i);
      expect(prompt).toMatch(/stayLabel/);
      expect(prompt).toMatch(/copy the stayLabel matching your reply language verbatim/i);
    });
  });

  describe("local places / how things work (Cedric, 2026-10-15)", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("points to the printed Welcome Book, with Alfamart and minimarts as fixed facts", () => {
      expect(prompt).toMatch(/Welcome Book/);
      expect(prompt).toMatch(/Alfamart/);
      expect(prompt).toMatch(/minimarts/);
      expect(prompt).toMatch(/never look up or invent/i);
    });
  });

  describe("banned 'can you afford it' phrasing and booking nudge (Cedric, 2026-10-15)", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("bans the literal phrases and names the booking nudge in each language", () => {
      expect(prompt).toContain("Kaya mo na ba?");
      expect(prompt).toContain("Kaya n'yo ba?");
      expect(prompt).toContain("Can you afford it?");
      expect(prompt).toMatch(/within your budget/i);
      expect(prompt).toMatch(/kaya ba ng budget/i);
      expect(prompt).toContain("Want me to help you book it?");
      expect(prompt).toContain("Gusto n'yo na bang i-book?");
      expect(prompt).toContain("Gusto n'yo na ga i-book?");
    });
  });

  describe("Wi-Fi and physical-access guard (Cedric, 2026-10-15)", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("bans sharing Wi-Fi/password and door/gate/lock/keybox codes, pointing to Messenger", () => {
      expect(prompt).toMatch(/Never share a Wi-Fi name\/password/i);
      expect(prompt).toMatch(/door\/gate\/lock\/keybox code/i);
      expect(prompt).toMatch(/posted inside the property/i);
      expect(prompt).toMatch(/check-in instructions/i);
      expect(prompt).toContain("https://m.me/haveninlipa");
    });
  });

  describe("early check-in/late checkout fee", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("forbids computing a total for a specific number of hours, stating only the flat per-listing rate", () => {
      expect(prompt).toMatch(/never compute a total peso amount for a specific number of hours/i);
      expect(prompt).toMatch(/always state the flat per-hour rate/i);
    });

    it("states the flat ₱200/hour rate at both houses (DEC-043), never the old DEC-036 split", () => {
      expect(prompt).toMatch(/₱200\/hour at BOTH houses/i);
      expect(prompt).toMatch(/DEC-043/);
      expect(prompt).not.toMatch(/₱400\/hour/);
      expect(prompt).not.toMatch(/₱300\/hour/);
    });
  });

  describe("shortName + pre-resolved property context (DEC-029, 2026-10-15)", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("instructs the model to always use shortName over the raw name", () => {
      expect(prompt).toMatch(/shortName/);
      expect(prompt).toMatch(/never the raw `name` field/i);
    });

    it("instructs the model to trust a pre-resolved property context note and never claim a property is unknown", () => {
      expect(prompt).toMatch(/Context \(already resolved\/detected here/i);
      expect(prompt).toMatch(/never say a property is unknown, not in our system, or unrecognized/i);
    });
  });

  describe("btg mode", () => {
    const prompt = buildHavenSystemPrompt("btg");

    it("documents each Batangueño marker with its correct usage note", () => {
      expect(prompt).toMatch(/ala eh.*(?:filler|exclamation)/i);
      expect(prompt).toMatch(/aba'y.*(?:why|well then)/i);
      expect(prompt).toMatch(/\bga\b.*question particle/i);
      expect(prompt).toMatch(/\bnga\b.*(?:emphasis|request)/i);
      expect(prompt).toMatch(/(?:ari|are).*this\/here/i);
    });

    it("documents 'ire' alongside ari/are, and 'baga' alongside ga", () => {
      expect(prompt).toMatch(/\bire\b/);
      expect(prompt).toMatch(/\bbaga\b/);
    });

    it("warns that 'ga'/'baga' are question-only, with the 'Oo ga' misuse example", () => {
      expect(prompt).toMatch(/question particle ONLY/i);
      expect(prompt).toContain("Oo ga, may bakante");
      expect(prompt).toContain("Aba'y oo, may bakante!");
    });

    it("documents the vetted Batangueño and Filipino courtesy expression list", () => {
      expect(prompt).toContain("kapeng barako");
      expect(prompt).toContain("Tuloy po kayo");
      expect(prompt).toContain("Mabuhay");
      expect(prompt).toMatch(/at most 1–2 per reply/);
      expect(prompt).toMatch(/never profanity/i);
    });

    it("includes a placeholder-only few-shot block with no digit prices or exact calendar dates", () => {
      expect(prompt).toMatch(/placeholder/i);
      // Scoped to the few-shot block itself — the owner-approved facts that follow it in
      // the prompt legitimately state real prices (₱200/hour early check-in/late checkout;
      // ₱300/₱400 per guest per night).
      const fewshot = prompt.slice(prompt.indexOf("Example exchanges"), prompt.indexOf("Owner-approved facts"));
      expect(fewshot.length).toBeGreaterThan(0);
      expect(fewshot).not.toMatch(/₱\d/);
    });
  });

  // Owner rules 1 & 2, 2026-10-16: never re-question a resolved date range, never ask
  // what year.
  describe("date range confirmation / year-question rules", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("forbids re-confirming nights or re-asking which dates were meant once resolved", () => {
      expect(prompt).toMatch(/never\s+ask the guest to confirm the number of nights/i);
      expect(prompt).toMatch(/never re-ask which dates they meant/i);
      expect(prompt).toMatch(/never contradict that range/i);
    });

    it("states that a range means check-in the first date, check-out the second", () => {
      expect(prompt).toMatch(/check-in on the FIRST date and check-out on the SECOND/i);
    });

    it("forbids asking what year a guest means", () => {
      expect(prompt).toMatch(/never ask a guest what year they mean/i);
    });

    it("forbids offering or mentioning a past year as an option", () => {
      expect(prompt).toMatch(/never offer or mention a past year/i);
    });
  });

  // Owner rule, 2026-10-19: numeric dates are month-first; a single date with no
  // check-out defaults to 1 night and invites more nights; "next weekend" means the
  // Saturday after the coming one.
  describe("numeric month-first dates / single-date nudge / next weekend (Cedric, 2026-10-19)", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("states numeric dates are always month-first, never day-first", () => {
      expect(prompt).toMatch(/always month-first/i);
      expect(prompt).toMatch(/never day-first/i);
      expect(prompt).toContain('"10/24" is always October 24');
    });

    it("tells the model to trust the explicit date over a disagreeing weekday, never asking", () => {
      expect(prompt).toMatch(/trust the explicit numeric date/i);
      expect(prompt).toMatch(/never ask the guest to pick one/i);
    });

    it("instructs the single-date 1-night default and the add-more-nights invite per language", () => {
      expect(prompt).toMatch(/never ask "is that just 1 night\?"/i);
      expect(prompt).toContain("Want to add more nights? Just tell me.");
      expect(prompt).toContain("Pwede pong dagdagan ang gabi");
      expect(prompt).toContain("Pwede ga dagdagan ang gabi");
    });

    it("defines 'next weekend' as the Saturday after the coming one, 1 night", () => {
      expect(prompt).toMatch(/"next weekend" means the Saturday after the coming one/i);
      expect(prompt).toMatch(/1-night Saturday→Sunday/i);
    });
  });

  // Owner incident, 2026-10-22: a plain "what properties do you have?" sometimes got
  // answered from memory — only the two B34 units, with wrong capacities, and once an
  // invented price that the price guard replaced with the generic Messenger-fee fallback
  // inside a property bullet.
  describe("property overview rule (Cedric, 2026-10-22 incident)", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("forbids naming/counting/describing properties from memory, pointing to the listings note or list_properties", () => {
      expect(prompt).toMatch(/never name, count, or describe our properties\/inventory from memory/i);
      expect(prompt).toMatch(/Context \(public listings, authoritative/i);
      expect(prompt).toMatch(/call list_properties yourself/i);
    });

    it("requires every overview reply to list all listings with real capacity and 'from ₱X/night'", () => {
      expect(prompt).toMatch(/list EVERY public listing/i);
      expect(prompt).toMatch(/simula ₱X kada gabi/);
      expect(prompt).toMatch(/anong property\/properties/i);
    });

    // Owner correction, 2026-10-23: Haven had been saying "2 Bella Vita properties" / "two
    // in the Bella Vita subdivision", implying only some of the 5 listings are there. All 5
    // are, grouped as 3 Mickey in Lipa listings + 2 Original Haven in Lipa listings.
    it("groups all 5 listings as Mickey in Lipa (3) and Original Haven in Lipa (2), all in Bella Vita", () => {
      expect(prompt).toMatch(/ALL 5 listings are in the Bella Vita subdivision/i);
      expect(prompt).toMatch(/3 Mickey in Lipa listings/i);
      expect(prompt).toMatch(/2 Original Haven in Lipa listings/i);
      expect(prompt).toMatch(/must still name every one of the 5 listings individually/i);
    });

    it('never implies only some/2 of the 5 are in Bella Vita, and never calls a group "Bella Vita properties"', () => {
      expect(prompt).toMatch(/NEVER imply only some, or only 2, of the 5 are there/i);
      expect(prompt).toMatch(/NEVER call either group[\s\S]{0,60}"Bella Vita properties"/i);
      expect(prompt).not.toMatch(/\btwo\s+Bella Vita\b/i);
    });

    it('prefers "Mickey in Lipa listings"/"Original Haven in Lipa listings" over Block 34/38 in guest replies', () => {
      expect(prompt).toMatch(/prefer "Mickey in Lipa listings"\/"Original Haven in Lipa listings" over "Block 34"\/"Block 38"/i);
    });

    it("forbids the Messenger-fee fallback from standing in for a real property price", () => {
      expect(prompt).toMatch(/never let a hallucinated or unverified price inside a property-listing bullet/i);
    });
  });

  // Owner incident, 2026-10-16: Haven said "(provisional lang — tutuklasin ng tama sa
  // checkout)" — banned outright in favor of plain, conversational Tagalog/Batangueño.
  describe("plain-language rule / checkout caveat (Cedric, 2026-10-16)", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("gives the standard provisional/checkout caveat per language", () => {
      expect(prompt).toContain("This is provisional — confirmed at checkout.");
      expect(prompt).toContain("Provisional lang ito, kukumpirmahin sa checkout.");
    });

    it("bans 'tutuklasin' and its forms outright, naming the plain replacement", () => {
      expect(prompt).toMatch(/never say "tutuklasin", "tuklasin", or "matutuklasan"/i);
      expect(prompt).toMatch(/banned entirely/i);
      expect(prompt).toMatch(/kukumpirmahin/i);
    });

    it("instructs plain, conversational Tagalog/Batangueño and lists the other banned deep words", () => {
      expect(prompt).toMatch(/plain, conversational Tagalog\/Batangueño/i);
      expect(prompt).toMatch(/never deep or literary Tagalog/i);
      expect(prompt).toMatch(/"sukatin"/i);
      expect(prompt).toMatch(/"manatili"/i);
      expect(prompt).toMatch(/"nawa"/i);
      expect(prompt).toMatch(/"datapwat"\/"subalit"/i);
      expect(prompt).toMatch(/"marapat"/i);
      expect(prompt).toMatch(/"pagsapit"/i);
      expect(prompt).toMatch(/"tunay na"/i);
      expect(prompt).toMatch(/"maaari"\/"maaaring"/i);
    });

    it("the Batangueño few-shot block contains none of the banned deep words", () => {
      const btgPrompt = buildHavenSystemPrompt("btg");
      const fewshot = btgPrompt.slice(btgPrompt.indexOf("Example exchanges"), btgPrompt.indexOf("Owner-approved facts"));
      expect(fewshot.length).toBeGreaterThan(0);
      expect(fewshot).not.toMatch(/tuklas|sukatin|manatili|\bnawa\b|datapwat|subalit|marapat|pagsapit|tunay\s+na|maaari/i);
    });
  });

  // Owner incident, 2026-10-23: Haven said "Anong sikat sa inyo, o ilang guests ang
  // dadalhan ninyo?" — not a real Tagalog/Batangueño idiom.
  describe("'sikat sa inyo' ban (Cedric, 2026-10-23)", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("bans 'sikat sa inyo/iyo/'yo' and names the plain replacements", () => {
      expect(prompt).toMatch(/"sikat sa inyo"\/"sikat sa iyo"\/"sikat sa'yo"/i);
      expect(prompt).toMatch(/what appeals to you/i);
      expect(prompt).toMatch(/Ano ang type ninyo\?/);
      expect(prompt).toMatch(/Alin ang gusto ninyo\?/);
    });

    it("clarifies a standalone 'sikat' (e.g. a popular restaurant) is unaffected", () => {
      expect(prompt).toMatch(/sikat na kainan/i);
    });

    it("the Batangueño few-shot block contains no 'sikat sa' phrasing", () => {
      const btgPrompt = buildHavenSystemPrompt("btg");
      const fewshot = btgPrompt.slice(btgPrompt.indexOf("Example exchanges"), btgPrompt.indexOf("Owner-approved facts"));
      expect(fewshot).not.toMatch(/sikat\s+sa/i);
    });
  });

  // DEC-029 addendum, 2026-10-23: "5 listings" wording, "titigingan" typo, and "umabot sa N
  // guests" capacity phrasing.
  describe("'5 listings' / 'titingnan' / 'kasya hanggang N tao' wording (Cedric, 2026-10-23)", () => {
    const prompt = buildHavenSystemPrompt("en");

    it('always calls the full set of units "5 listings", never "5 properties"/"five properties"', () => {
      expect(prompt).toMatch(/Always call the full set of units "5 listings"/i);
      expect(prompt).toMatch(/never "5 properties" or "five properties"/i);
    });

    it('instructs the correct spelling "titingnan", never the typo "titigingan"', () => {
      expect(prompt).toMatch(/Spell "titingnan" \(will look at\/check\) correctly/i);
      expect(prompt).toMatch(/never the typo "titigingan"/i);
    });

    it('bans "umabot sa/ng N guests/tao" for max capacity, naming "kasya hanggang N tao"', () => {
      expect(prompt).toMatch(/kasya hanggang N tao/i);
      expect(prompt).toMatch(/never "umabot sa N guests" or "umabot ng N guests\/tao"/i);
    });

    it("the Batangueño few-shot block contains neither banned phrasing", () => {
      const btgPrompt = buildHavenSystemPrompt("btg");
      const fewshot = btgPrompt.slice(btgPrompt.indexOf("Example exchanges"), btgPrompt.indexOf("Owner-approved facts"));
      expect(fewshot).not.toMatch(/titigingan/i);
      expect(fewshot).not.toMatch(/umabot/i);
      expect(fewshot).not.toMatch(/5 properties/i);
    });
  });

  describe("guest-count wording (Cedric, 2026-11-13 incident)", () => {
    const prompt = buildHavenSystemPrompt("en");

    it('bans "dadalaw" AND "dadalo" when asking how many guests are staying', () => {
      expect(prompt).toMatch(/dadalaw.*dadalo|dadalo.*dadalaw/i);
    });

    it('asks the guest count in natural Tagalog ("Ilan po kayong bisita?"/"Ilang tao po kayo?"), never mixing in the English word "guests"', () => {
      expect(prompt).toMatch(/Ilan po kayong bisita/);
      expect(prompt).toMatch(/Ilang tao po kayo/);
      expect(prompt).toMatch(/never mix the English word "guests" into a Tagalog sentence/i);
    });

    it('bans stray English filler words ("guests", "meaning", "first") in a Tagalog\\/Batangueño reply', () => {
      expect(prompt).toMatch(/"guests", "meaning", or "first"/);
    });

    it("answers every part of a compound question (capacity AND availability) — never skips one", () => {
      expect(prompt).toMatch(/asks more than one question.*answer EVERY question asked/i);
    });
  });

  // Owner incident (Cedric, 2026-10-26): asked "San ang mga social medias nyo", Haven only
  // pointed to Messenger. The fix sources the social-profile list directly from
  // src/lib/social-links.ts — the SAME config Footer.tsx/the homepage CTA/the sameAs schema
  // read from (DEC-030) — so it can never drift from the footer's list.
  describe("social links rule (Cedric, 2026-10-26) — sourced from the shared footer config", () => {
    const prompt = buildHavenSystemPrompt("en");

    it("lists every URL from the shared SOCIAL_LINKS config (the same one Footer.tsx uses)", () => {
      for (const social of SOCIAL_LINKS) {
        expect(prompt).toContain(social.url);
        expect(prompt).toContain(social.name);
      }
    });

    it("never mentions Airbnb as a social channel — excluded from the shared config", () => {
      const socialRuleStart = prompt.indexOf("When a guest asks where to find us on social media");
      const socialRuleEnd = prompt.indexOf("Messenger is one of the channels above");
      const socialRuleText = prompt.slice(socialRuleStart, socialRuleEnd);
      expect(socialRuleText.toLowerCase()).not.toContain("airbnb");
      expect(SOCIAL_LINK_URLS.some((u) => u.toLowerCase().includes("airbnb"))).toBe(false);
    });

    it("tells the model Messenger is one of several channels, never the only answer", () => {
      expect(prompt).toMatch(/Messenger is one of the channels above, never the only answer/i);
    });

    it("bans inventing a profile or URL not in the list", () => {
      expect(prompt).toMatch(/never invent, guess, or state a profile on a platform not listed here/i);
    });

    it("the URL-in-reply-text ban now names the social links rule as a second exception, alongside Messenger", () => {
      expect(prompt).toMatch(/exceptions are the Messenger handoff rule and the official social links rule/i);
    });
  });

  // Owner incident (Cedric, 2026-11-13): a capacity question's answer was still being
  // skipped despite the capacity-question context note, "Libre" ("free of charge") was used
  // to mean "available", and a single-date default got an extra, contradictory "how long is
  // your stay" question.
  describe("capacity/availability/single-date wording (Cedric, 2026-11-13 follow-up)", () => {
    const prompt = buildHavenSystemPrompt("en");

    it('bans "libre" for availability, naming "available"/"bakante" as correct', () => {
      expect(prompt).toMatch(/never "libre," which means "free of charge"/i);
      expect(prompt).toMatch(/say "available" \(English\) or "bakante" \(Tagalog\/Batangueño\)/i);
    });

    it("requires a capacity question to always be answered, even in a compound question", () => {
      expect(prompt).toMatch(/ALWAYS state that listing's exact capacity in your reply/i);
    });

    it("bans asking how long the stay is when only a single date was given", () => {
      expect(prompt).toMatch(/never ALSO ask how long they're staying/i);
    });
  });
});
