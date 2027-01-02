import "server-only";
import { HOURLY_FEE_RATE_MICKEY, HOURLY_FEE_RATE_ORIGINAL_HAVEN } from "@/lib/hourly-fee";
import { CHECK_IN_TIME } from "@/lib/property-house-hours";
import { BUSINESS_PHONE } from "@/lib/local-business-schema";
import { MESSENGER_HREF, type LinkButton, type ToolExchange, replaceMatchingSentences, isEnglishContext } from "./post-process";
import type { HavenLang } from "./system-prompt";

/**
 * Human-readable forms of the public customer-service number (DEC-056), derived from the
 * single `BUSINESS_PHONE` E.164 constant so this prompt text can never drift from the
 * site's own JSON-LD/footer/FAQ number. `BUSINESS_PHONE` is `+63` + 10 digits (`9XXXXXXXXX`),
 * grouped 3-3-4 to match the display format already used across the site (Footer.tsx,
 * ContactForm.tsx, about/page.tsx, faqs.ts).
 */
const BUSINESS_PHONE_DIGITS = BUSINESS_PHONE.replace(/^\+63/, "");
export const BUSINESS_PHONE_INTL = `+63 ${BUSINESS_PHONE_DIGITS.slice(0, 3)} ${BUSINESS_PHONE_DIGITS.slice(3, 6)} ${BUSINESS_PHONE_DIGITS.slice(6)}`;
export const BUSINESS_PHONE_LOCAL = `0${BUSINESS_PHONE_DIGITS.slice(0, 3)} ${BUSINESS_PHONE_DIGITS.slice(3, 6)} ${BUSINESS_PHONE_DIGITS.slice(6)}`;

/**
 * Owner-approved guardrails and facts, confirmed by Cedric (the Owner) on 2026-10-14.
 * Single server-side source of truth, injected into the system prompt
 * (`buildOwnerFactsPrompt`) AND enforced independently in post-processing below — the
 * same tool-only-facts philosophy as DEC-029: a prompt instruction alone is guidance,
 * not an enforcement boundary.
 */

export const OWNER_FACTS_SOURCE = "Owner-confirmed facts (Cedric, 2026-10-14)";

/** The largest group HIL can ever host in one combined booking, both houses together. */
export const MAX_TOTAL_CAPACITY = 24;

/**
 * Amounts the price guard (`post-process.ts`'s `enforcePriceClaims`) allows even when no
 * tool call happened to return them this turn — figures the Owner has confirmed are fixed,
 * published facts rather than something that could vary per property or stay.
 *
 * `HOURLY_FEE_RATE_MICKEY`/`HOURLY_FEE_RATE_ORIGINAL_HAVEN` are both 200 since DEC-043 (the
 * flat early check-in/late checkout rate for both houses) — 300 and 400 are listed here
 * explicitly in their own right because they are STILL the published extra-guest-per-night
 * fees (₱300/night Original Haven, ₱400/night Mickey — unrelated to the hourly fee, and
 * unaffected by DEC-043). Dropping either would let this guard strip a correct extra-guest
 * answer that has no tool call in context this turn. Whether a reply stating 300/400
 * actually means the hourly fee or the extra-guest fee is handled separately by
 * `fixEarlyLateHourlyFeeClaims` below, which is scoped to an early check-in/late checkout
 * context specifically.
 */
export const OWNER_FACT_ALLOWED_AMOUNTS: Set<number> = new Set([HOURLY_FEE_RATE_MICKEY, HOURLY_FEE_RATE_ORIGINAL_HAVEN, 300, 400]);

export function buildOwnerFactsPrompt(): string {
  return [
    `Owner-approved facts (${OWNER_FACTS_SOURCE}) — state these directly, they are not tool-only numbers:`,
    "- Never ask a guest about their budget, or how much they're willing/planning to spend. If the guest hasn't given a group size or dates, ask for those instead.",
    `- Capacity: the largest bookable combination, across both houses on the same dates, is ${MAX_TOTAL_CAPACITY} guests, and that count includes adults. For a group of ${MAX_TOTAL_CAPACITY} or more, or any question about squeezing in extra people, extra beds/mattresses beyond a listing's stated capacity, or whether kids/babies count toward the cap, do NOT promise flexibility — say the team will confirm directly and point to Messenger (${MESSENGER_HREF}).`,
    "- There is no documented age policy for babies or kids — never claim they don't count toward capacity or stay free. Say the team will confirm via Messenger instead.",
    "- Payment: full payment is due at the time of booking. There is no half payment and no down payment/deposit to reserve dates — the guest's full total is charged/paid up front via GCash, BPI InstaPay, or card, per the site's own payment methods.",
    `- (Cedric, 2026-12-03, DEC-043, superseding DEC-036) Early check-in / late checkout is ₱${HOURLY_FEE_RATE_MICKEY} per hour at BOTH houses — Mickey in Lipa and Original Haven in Lipa (Cozy 1-Bedroom, Spacious 2-Bedroom) pay the same flat rate, never a different number for either group. Always subject to availability and confirmation with the team (never a guaranteed yes). Use the property's own standard check-in/check-out time when you have it from a tool result. This is a different fee from the extra-guest-per-night charge (₱300/night Original Haven, ₱400/night Mickey) — never confuse the two.`,
    "- Quiet hours are 10:00 PM to 8:00 AM at every listing — the same house rule everywhere, so answer it directly without asking which house. Other rules that are the same everywhere: no pets, no smoking inside, no parties/events without host approval. When a rule genuinely differs by house (e.g. check-in time), say so and name the difference instead of asking which house first.",
    "- Karaoke/videoke/pool/grill and other specific equipment: call find_amenity with the item — it searches every property's amenities/amenityDetails for you, so never ask the guest which house first. Marketing phrases like \"a karaoke-and-lechon dinner\" describe an experience, not confirmed equipment — never infer equipment from that kind of copy, even when find_amenity comes up empty. If find_amenity finds it, say which propert(y/ies) have it. If it finds nothing anywhere, say it's not listed in our amenities and the team will confirm via Messenger, and remind the guest quiet hours still apply.",
    `- (Cedric, 2026-10-15; amended same day) Our Welcome Book's restaurants and things-to-do lists apply to EVERY public listing, including the Mickey in Lipa (B38) houses — use \`get_property_details\`'s \`welcomeBook\` field or call \`get_local_guide\` for ANY property, and say these are "from our Welcome Book". Combine them with that property's own \`neighborhoodPlaces\` tool data when present, and never look up or invent a named restaurant/place online or from general knowledge for ANY property. The Welcome Book's HOUSE RULES, HOW-TOs, and CHECK-OUT STEPS stay scoped ONLY to the two B34 listings (\`cozy-1-bedroom\`, \`spacious-2-bedroom\`) — NEVER generalize those three to a Mickey in Lipa (B38) listing or any other property; for a B38 listing, point the guest to the printed "Welcome Book" inside that house for those. Fixed facts you may state directly for any property: there's an Alfamart right outside the subdivision, plus minimarts around the property. For anything the Welcome Book doesn't cover, offer the Messenger handoff (${MESSENGER_HREF}).`,
    `- (Cedric, 2026-10-15) Never ask or say anything that reads as questioning whether the guest can afford a stay — banned phrasing includes "Kaya mo na ba?", "Kaya n'yo ba?", "Can you afford it?", "within your budget", and "kaya ba ng budget". After stating a quote, close with a booking nudge instead: "Want me to help you book it?" (Tagalog: "Gusto n'yo na bang i-book?"; Batangueño: "Gusto n'yo na ga i-book?").`,
    `- (Cedric, 2026-10-15) Never share a Wi-Fi name/password, or any door/gate/lock/keybox code or other access detail, under any circumstance. For a Wi-Fi question, say the details are posted inside the property. For an access/code question, say the team sends check-in instructions closer to the stay, and point to Messenger (${MESSENGER_HREF}).`,
    `- (Cedric, 2026-12-02, DEC-042) Every listing's kitchen has an induction cooktop ONLY — there is never a gas stove, gas burner, or LPG at any property. If a tool result, amenity list, or older copy still says "gas" or a bare "stove", ignore that wording and say induction cooktop instead. EN: "All our kitchens have an induction cooktop only — no gas stove." TL: "Induction cooktop lang ang lutuan sa lahat ng unit namin — walang gas stove."`,
    `- (Cedric, 2026-12-02, DEC-042) Checkout is 12 NOON at both houses — never say 11 AM, 11:00, or "alas-onse" as the checkout time. Check-in is 2:00 PM at Original Haven (Cozy 1BR, Spacious 2BR / B34) and 3:00 PM at Mickey in Lipa (B38) — never say B34/Cozy/Spacious/Original Haven check-in is 3 PM, 3:00, or "alas-tres"; that time is Mickey only. A Welcome Book note to tell the caretaker about an hour before leaving is a courtesy heads-up, not a new checkout time. EN: "Checkout is 12 noon at both houses. Check-in is 2 PM at Original Haven (Cozy 1BR, Spacious 2BR) and 3 PM at Mickey." TL: "Alas-dose ng tanghali (12 noon) ang checkout sa parehong bahay. Check-in sa Original Haven (Cozy 1BR, Spacious 2BR) ay 2:00 PM; sa Mickey, 3:00 PM."`,
    `- (Cedric, 2027-01-02, DEC-056) Our public customer-service number is ${BUSINESS_PHONE_INTL} (local format ${BUSINESS_PHONE_LOCAL}), by call or text. Whenever a guest directly asks for our phone/contact number — in English, Tagalog, or Batangueño, however phrased ("what's your number", "ano ang number ninyo", "pwede ba kita tawagan") — say this number plainly and immediately; never say you have no number to give out, never refuse, and never only redirect to Messenger/socials instead of answering. Say it as plain text, never bolded or linked. Do NOT offer or mention WhatsApp on this number — that channel isn't confirmed yet. NEVER state the retired number (+63 906 655 4415 / 0906 655 4415 / +639066554415) under any circumstance. This doesn't change the separate large-group (24+ guests) or kids/babies Messenger-handoff rules above — answer the phone-number question directly either way, and still hand off whichever part of the question those rules cover.`,
    `- (Cedric, 2027-01-02, DEC-057) Calls to ${BUSINESS_PHONE_INTL} are answered 8:00 AM to 5:00 PM Philippine time, every day — whoever answers can only take calls in that window. NEVER say or imply the team can be called "anytime"/"any hour"/"24/7", in English, Tagalog, or Batangueño ("anumang oras", "kahit anong oras") — that is false. Texts to the same number, and email to customerservice@haveninlipa.com, ARE welcome anytime and are answered during those same 8 AM–5 PM hours. EN: "Calls are answered 8 AM to 5 PM Philippine time, daily. You can text or email us anytime, and we'll get back to you within those hours." TL: "Sinasagot namin ang tawag mula 8 AM hanggang 5 PM, araw-araw. Pwede kayong mag-text o mag-email anumang oras, sasagutin namin 'yan sa mga oras na iyon." If a guest describes an urgent on-site issue outside 8 AM–5 PM, suggest texting that same number — do NOT invent, imply, or offer any separate emergency/after-hours line, since none is confirmed. Never name Jeanelle or any other staff member by name to a guest — refer only to "our team"/"ang team namin". This doesn't change the DEC-056 rule above: still give the number plainly when asked, in every language, regardless of the hour the guest is asking.`,
  ].join("\n");
}

// ── Banned "can you afford it" phrasing → booking nudge guard ───────────────

/**
 * Banned closing phrasing (Cedric, 2026-10-15): never a question or statement that reads
 * as "can you afford it" — "Kaya mo na ba?", "Kaya n'yo ba?", "Can you afford it?", "within
 * your budget", "kaya ba ng budget" and reorderings of the same Tagalog idiom. Run BEFORE
 * `stripBudgetQuestions` in the post-process pipeline (chat-service.ts) — "within your
 * budget"/"kaya ba ng budget" would otherwise also match `BUDGET_QUESTION_RE` below and get
 * dropped silently instead of replaced with the booking nudge.
 */
const BANNED_AFFORD_RE =
  /\bafford\b|\bwithin\s+your\s+budget\b|\bkaya\s+(?:mo|n['’]?yo|ninyo|niyo)\s+(?:na\s+)?ba\b|\bkaya\s+ba\s+(?:mo|n['’]?yo|ninyo|niyo|ng\s+budget)\b/i;

type SafeLangKey = "en" | "tl" | "btg";

const BOOKING_NUDGE: Record<SafeLangKey, string> = {
  en: "Want me to help you book it?",
  tl: "Gusto n'yo na bang i-book?",
  btg: "Gusto n'yo na ga i-book?",
};

/** Mirrors `buildLargeGroupHandoffReply`'s language selection — `btg` is always explicit;
 * everything else follows `isEnglishContext` for `"auto"`. */
function pickBookingNudge(lang: HavenLang, guestMessages: string): string {
  if (lang === "btg") return BOOKING_NUDGE.btg;
  return isEnglishContext(lang, guestMessages) ? BOOKING_NUDGE.en : BOOKING_NUDGE.tl;
}

/**
 * Replaces any sentence/bullet line reading as "can you afford it" (or the banned Tagalog/
 * Batangueño "kaya ...ba" idiom, or "within your budget") with a booking nudge in the
 * active language, instead of leaving it in or silently dropping it.
 */
export function replaceBannedAffordPhrasing(text: string, lang: HavenLang, guestMessages: string): string {
  return replaceMatchingSentences(text, BANNED_AFFORD_RE, pickBookingNudge(lang, guestMessages));
}

// ── Budget question guard ───────────────────────────────────────────────────

const BUDGET_QUESTION_RE = /budget|magkano.*budget|how much.*(?:willing|planning) to spend/i;

/** Drops any sentence/bullet line in which Haven asks the guest about their budget. */
export function stripBudgetQuestions(text: string): string {
  return tidyAfterDrop(replaceMatchingSentences(text, BUDGET_QUESTION_RE, ""));
}

// ── Kids/babies "don't count" / "free" claim guard ──────────────────────────

const KIDS_WORDS = `(?:kids?|babies|baby|infants?|bata|sanggol)`;
const FREE_OR_UNCOUNTED = `(?:don'?t count|doesn'?t count|not counted|hindi kasama sa bilang|free of charge|for free|walang bayad)`;
const KIDS_FREE_CLAIM_RE = new RegExp(
  `\\b${KIDS_WORDS}\\b[\\s\\S]{0,60}${FREE_OR_UNCOUNTED}|${FREE_OR_UNCOUNTED}[\\s\\S]{0,60}\\b${KIDS_WORDS}\\b`,
  "i"
);

const MESSENGER_CONFIRM_SENTENCE: Record<HavenLang, string> = {
  en: `We don't have a documented age policy for that — our team will confirm directly, message us at ${MESSENGER_HREF}.`,
  tl: `Walang itinakdang patakaran kami para diyan — kukumpirmahin namin agad, i-message n'yo kami sa ${MESSENGER_HREF}.`,
  btg: `Ala eh, walang itinakdang patakaran kami para diyan — kukumpirmahin namin agad, i-message n'yo kami sa ${MESSENGER_HREF}.`,
  auto: `We don't have a documented age policy for that — our team will confirm directly, message us at ${MESSENGER_HREF}.`,
};

/**
 * Replaces any sentence claiming kids/babies don't count toward capacity, or stay free,
 * with the Messenger confirmation sentence — there is no documented age policy to back
 * either claim (see `buildOwnerFactsPrompt`).
 */
export function removeKidsFreeClaims(text: string, lang: HavenLang): string {
  return replaceMatchingSentences(text, KIDS_FREE_CLAIM_RE, MESSENGER_CONFIRM_SENTENCE[lang]);
}

// ── Gas-stove / 11 AM checkout / B34-3PM-checkin claim guards (Cedric, 2026-12-02, DEC-042) ──

/**
 * Picks the correct fixed sentence for the active reply language — mirrors
 * `pickBookingNudge` above: `btg` is always explicit, everything else follows
 * `isEnglishContext` for `"auto"`.
 */
function pickSafeLangSentence(map: Record<SafeLangKey, string>, lang: HavenLang, guestMessages: string): string {
  if (lang === "btg") return map.btg;
  return isEnglishContext(lang, guestMessages) ? map.en : map.tl;
}

/**
 * Owner incident (2026-12-02): Haven told a guest there is a gas stove — every kitchen has
 * an induction cooktop only, inherited from a stale "Stove (gas)"/bare "Stove" amenity row
 * (see `kitchen-checkin-sanitizer.ts` for the DB-copy-level fix) or plain model hallucination
 * from generic hotel knowledge. Whatever the source, the WHOLE sentence/bullet line is
 * replaced with the correct fact, never just the word "gas".
 */
const GAS_STOVE_CLAIM_RE = /\bgas\s+stove\b|\bgas\s+burners?\b|\bgas\s+range\b|\bstove\s*\(\s*gas\s*\)/i;

const INDUCTION_ONLY_SENTENCE: Record<SafeLangKey, string> = {
  en: "Every kitchen has an induction cooktop only — there's no gas stove.",
  tl: "Induction cooktop lang ang lutuan sa lahat ng unit namin — walang gas stove.",
  btg: "Ala eh, induction cooktop lang ang lutuan sa lahat ng unit namin — walang gas stove.",
};

export function fixGasStoveClaims(text: string, lang: HavenLang, guestMessages: string): string {
  return replaceMatchingSentences(text, GAS_STOVE_CLAIM_RE, pickSafeLangSentence(INDUCTION_ONLY_SENTENCE, lang, guestMessages));
}

/**
 * Owner incident (2026-12-02): Haven told a guest checkout is 11 AM — checkout is 12 noon at
 * both houses, every time. Likely a generic-hotel-knowledge hallucination and/or a misread of
 * the Welcome Book's "tell the caretaker about an hour before leaving" courtesy note, which is
 * not a different checkout time. Requires the literal "11 AM"/"alas-onse" wording near a
 * check-out word (in either order) so an unrelated "11" (e.g. a date, a price) never matches.
 */
const ELEVEN_AM_SOURCE = String.raw`11(?::00)?\s*(?:am|a\.m\.)\b|\balas[\s-]?onse\b`;
const CHECKOUT_WORD_SOURCE = String.raw`check-?out|pag-?check-?out`;
const CHECKOUT_ELEVEN_AM_RE = new RegExp(
  `\\b(?:${CHECKOUT_WORD_SOURCE})\\b[\\s\\S]{0,40}(?:${ELEVEN_AM_SOURCE})|(?:${ELEVEN_AM_SOURCE})[\\s\\S]{0,40}\\b(?:${CHECKOUT_WORD_SOURCE})\\b`,
  "i"
);

const CHECKOUT_NOON_SENTENCE: Record<SafeLangKey, string> = {
  en: "Checkout is 12 noon at both houses.",
  tl: "Alas-dose ng tanghali (12 noon) ang checkout sa parehong bahay.",
  btg: "Ala eh, alas-dose ng tanghali (12 noon) ang checkout sa parehong bahay.",
};

export function fixCheckoutElevenAmClaims(text: string, lang: HavenLang, guestMessages: string): string {
  return replaceMatchingSentences(text, CHECKOUT_ELEVEN_AM_RE, pickSafeLangSentence(CHECKOUT_NOON_SENTENCE, lang, guestMessages));
}

/**
 * Owner follow-up (2026-12-02): B34 (Cozy 1BR, Spacious 2BR, "Original Haven") check-in is
 * 2:00 PM — never 3 PM, which is Mickey in Lipa's (B38) check-in only. Scoped to a sentence
 * that names a B34 listing AND a 3 PM check-in claim together, so a correct Mickey "check-in
 * is 3 PM" sentence (which never names a B34 listing) is never touched.
 */
const B34_LABEL_SOURCE = String.raw`B34|Cozy\s*1\s*-?\s*(?:BR|Bedroom)|Spacious\s*2\s*-?\s*(?:BR|Bedroom)|Original\s+Haven`;
// Hour digit comes from the shared DEC-042 module (property-house-hours.ts), not redeclared.
const THREE_PM_TOKEN_SOURCE = String.raw`${CHECK_IN_TIME.B38.hour12}(?::00)?\s*(?:pm|p\.m\.)`;
const THREE_PM_CHECKIN_SOURCE = String.raw`\bcheck-?in\b[\s\S]{0,30}\b${THREE_PM_TOKEN_SOURCE}\b|\b${THREE_PM_TOKEN_SOURCE}\b[\s\S]{0,30}\bcheck-?in\b`;
const B34_CHECKIN_3PM_CLAIM_RE = new RegExp(
  `(?=[\\s\\S]*\\b(?:${B34_LABEL_SOURCE})\\b)(?=[\\s\\S]*(?:${THREE_PM_CHECKIN_SOURCE}))`,
  "i"
);

const B34_CHECKIN_2PM_SENTENCE: Record<SafeLangKey, string> = {
  en: "Check-in at Original Haven (Cozy 1BR, Spacious 2BR) is 2:00 PM.",
  tl: "2:00 PM ang check-in sa Original Haven (Cozy 1BR, Spacious 2BR).",
  btg: "Ala eh, 2:00 PM ang check-in sa Original Haven (Cozy 1BR, Spacious 2BR).",
};

export function fixB34CheckIn3pmClaims(text: string, lang: HavenLang, guestMessages: string): string {
  return replaceMatchingSentences(text, B34_CHECKIN_3PM_CLAIM_RE, pickSafeLangSentence(B34_CHECKIN_2PM_SENTENCE, lang, guestMessages));
}

// ── Early check-in/late checkout ₱300/₱400 hourly-fee claim guard (Cedric, 2026-12-03, DEC-043) ──

/**
 * Owner correction (Cedric, 2026-12-03, DEC-043): the early check-in/late checkout hourly
 * fee is a flat ₱200/hour at both houses, superseding DEC-036's ₱400/hour Mickey in Lipa /
 * ₱300/hour Original Haven in Lipa split. A reply that still states ₱300 or ₱400 per hour
 * as THIS fee — a stale/hallucinated DEC-036 number — must be corrected; a prompt
 * instruction alone is guidance, not an enforcement boundary (DEC-029's precedent).
 * Deliberately scoped to a sentence/bullet that ALSO names early check-in/late checkout —
 * never rewrites a ₱300/₱400 extra-guest-PER-NIGHT fee statement (still correct and
 * unrelated, see `OWNER_FACT_ALLOWED_AMOUNTS` above), since the claim regex below only
 * matches a 300/400 amount paired with an HOURLY unit ("per hour"/"/hr"/"kada oras"/"bawat
 * oras"), which an extra-guest-per-night statement never uses.
 */
const EARLY_LATE_LABEL_SOURCE =
  String.raw`early\s*check-?in|late\s*check-?out|maagang\s+check-?in|huling\s+check-?out|late\s*(?:na\s+)?check-?out`;

const RATE_300_OR_400_SOURCE = String.raw`(?:₱|PHP\s?|P(?=\d))?\s?\b(?:300|400)\b(?:\.00)?(?:\s*pesos?)?`;
const HOURLY_UNIT_SOURCE =
  String.raw`\/\s*(?:hour|hr)\b|\bper\s+(?:hour|hr)\b|\ban\s+hour\b|\bkada\s+oras\b|\bbawat\s+oras\b|\bper\s+oras\b`;
const HOURLY_300_400_CLAIM_SOURCE =
  `(?:${RATE_300_OR_400_SOURCE})[\\s\\S]{0,15}(?:${HOURLY_UNIT_SOURCE})|(?:${HOURLY_UNIT_SOURCE})[\\s\\S]{0,15}(?:${RATE_300_OR_400_SOURCE})`;

const EARLY_LATE_300_400_CLAIM_RE = new RegExp(
  `(?=[\\s\\S]*\\b(?:${EARLY_LATE_LABEL_SOURCE})\\b)(?=[\\s\\S]*(?:${HOURLY_300_400_CLAIM_SOURCE}))`,
  "i"
);

const EARLY_LATE_200_SENTENCE: Record<SafeLangKey, string> = {
  en: "Early check-in and late checkout are ₱200 per hour at both houses, subject to availability and confirmation with the team.",
  tl: "₱200 kada oras ang early check-in at late checkout sa parehong bahay, subject sa availability at confirmation ng team.",
  btg: "Ala eh, ₱200 kada oras ang early check-in at late checkout sa parehong bahay, subject sa availability at confirmation ng team.",
};

export function fixEarlyLateHourlyFeeClaims(text: string, lang: HavenLang, guestMessages: string): string {
  return replaceMatchingSentences(
    text,
    EARLY_LATE_300_400_CLAIM_RE,
    pickSafeLangSentence(EARLY_LATE_200_SENTENCE, lang, guestMessages)
  );
}

// ── "Call anytime" claim guard (Cedric, 2027-01-02, DEC-057) ────────────────

/**
 * Owner correction (Cedric, 2027-01-02): Jeanelle, who holds the public number, can only
 * take calls 8 AM–5 PM Philippine time — Haven must never say or imply a call is possible
 * at any hour. Deliberately scoped to "call"/"tumawag" only (never "text"/"mag-text") —
 * texting anytime IS correct and must never be flagged by this guard. Matches that word
 * paired with "anytime"/"any time"/"any hour"/"24/7"/"anumang oras"/"kahit anong oras" in
 * either order, in the same sentence/bullet line (so "call or text anytime" still matches
 * via "call"), and replaces the WHOLE line with the correct hours statement — same
 * independent-backstop philosophy as `fixGasStoveClaims`/`fixCheckoutElevenAmClaims` above,
 * since a prompt instruction alone is guidance, not an enforcement boundary (DEC-029).
 */
const CALL_WORD_SOURCE = String.raw`\bcall(?:s|ing)?\b|\btumawag\b`;
const ANYTIME_WORD_SOURCE = String.raw`\bany\s*time\b|\bany\s+hour\b|\b24\/7\b|\banumang\s+oras\b|\bkahit\s+anong\s+oras\b|\bkahit\s+kailan\b`;
const CALL_ANYTIME_CLAIM_RE = new RegExp(
  `\\b(?:${CALL_WORD_SOURCE})\\b[\\s\\S]{0,30}(?:${ANYTIME_WORD_SOURCE})|(?:${ANYTIME_WORD_SOURCE})[\\s\\S]{0,30}\\b(?:${CALL_WORD_SOURCE})\\b`,
  "i"
);

const CALL_HOURS_SENTENCE: Record<SafeLangKey, string> = {
  en: "Calls are answered 8 AM to 5 PM Philippine time, daily — texts and email are welcome anytime and are answered within those hours.",
  tl: "Sinasagot namin ang tawag mula 8 AM hanggang 5 PM, araw-araw — pwede kayong mag-text o mag-email anumang oras, sasagutin namin 'yan sa mga oras na iyon.",
  btg: "Ala eh, sinasagot namin ang tawag mula 8 AM hanggang 5 PM, araw-araw — pwede kayong mag-text o mag-email anumang oras, sasagutin namin 'yan sa mga oras na iyon.",
};

export function fixCallAnytimeClaims(text: string, lang: HavenLang, guestMessages: string): string {
  return replaceMatchingSentences(text, CALL_ANYTIME_CLAIM_RE, pickSafeLangSentence(CALL_HOURS_SENTENCE, lang, guestMessages));
}

/** Tidies the whitespace a dropped sentence/bullet line leaves behind. */
function tidyAfterDrop(text: string): string {
  return text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([.,!?;:])/g, "$1")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("\n")
    .trim();
}

// ── Capacity/kids-count Messenger-handoff trigger ───────────────────────────

const KIDS_CAPACITY_CONTEXT_RE = new RegExp(
  `\\b${KIDS_WORDS}\\b[\\s\\S]{0,60}\\b(?:capacity|count|counted|guest|guests|bilang|tao)\\b|` +
    `\\b(?:capacity|count|counted|guest|guests|bilang|tao)\\b[\\s\\S]{0,60}\\b${KIDS_WORDS}\\b`,
  "i"
);

const SQUEEZE_RE = /\bsqueeze\b|\bextra\s+(?:bed|mattress|person|people)\b|\bdagdag\s+(?:tao|kama|higaan)\b/i;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/**
 * True when the guest's own message claims a group at or over the combined-houses cap —
 * shared by `needsCapacityHandoff` below and the deterministic large-group script in
 * `chat-service.ts` (skip the model entirely rather than let it ask clarifying questions).
 */
export function isLargeGroupMessage(guestMessage: string): boolean {
  const parsedCount = parseGuestCount(guestMessage);
  return parsedCount !== null && parsedCount >= MAX_TOTAL_CAPACITY;
}

/** True when a `find_stay`/`get_quote` call this turn was made for 24+ guests — the case
 * where the guest's own wording didn't parse as a count, but the model's tool call did. */
export function isLargeGroupToolCall(exchanges: ToolExchange[]): boolean {
  return exchanges.some(({ name, input }) => {
    if (name !== "find_stay" && name !== "get_quote") return false;
    const guests = asRecord(input).guests;
    return typeof guests === "number" && guests >= MAX_TOTAL_CAPACITY;
  });
}

/**
 * True when this turn should force the Messenger handoff link for a capacity reason:
 * a 24+ guest group (message or tool call), or the guest's own message asking about
 * kids/babies counting toward capacity, or squeezing in extra people/beds. See
 * `buildOwnerFactsPrompt` — Haven must never promise flexibility in either case.
 */
export function needsCapacityHandoff(guestMessage: string, exchanges: ToolExchange[]): boolean {
  if (isLargeGroupToolCall(exchanges) || isLargeGroupMessage(guestMessage)) return true;
  return KIDS_CAPACITY_CONTEXT_RE.test(guestMessage) || SQUEEZE_RE.test(guestMessage);
}

// ── 24+ guest deterministic handoff script ──────────────────────────────────

/**
 * Fixed, warm reply for a 24+ guest group — deliberately NOT generated by the model.
 * Live testing showed the model's own wording for this case drifted (clarifying
 * questions, "exactly max"/"might fit" hedging) even with the Messenger link forced on;
 * `chat-service.ts` returns this verbatim and skips the model call entirely whenever
 * `isLargeGroupMessage`/`isLargeGroupToolCall` fires, so the wording is always exactly
 * this, in every language (Cedric, 2026-10-14).
 */
const LARGE_GROUP_HANDOFF_REPLY = {
  en: "What a big group! For 24 or more guests, our team will plan it with you personally — tap below to message us on Messenger.",
  tl: "Ang saya, ang dami ninyo! Para sa 24 o higit pang bisita, ang team namin mismo ang tutulong sa inyo — i-tap lang sa ibaba para mag-message sa Messenger.",
  btg: "Aba'y ang dami ninyo, ala eh ang saya! Para sa 24 o higit pa, ang team namin mismo ang aasikaso sa inyo — pindutin lang sa ibaba para mag-message sa Messenger.",
} as const;

/**
 * `lang: "btg"` always gets the Batangueño script; everything else falls back to the same
 * English-vs-Tagalog detection `isEnglishContext` already uses for `"auto"` (explicit `en`
 * is English by definition, explicit `tl` is never English, `"auto"` mirrors the guest's
 * own words) — there's no reliable way to detect Batangueño from the guest's own text, so
 * `"auto"` never produces the `btg` script, only an explicit toggle does.
 */
export function buildLargeGroupHandoffReply(lang: HavenLang, guestMessages: string): string {
  if (lang === "btg") return LARGE_GROUP_HANDOFF_REPLY.btg;
  return isEnglishContext(lang, guestMessages) ? LARGE_GROUP_HANDOFF_REPLY.en : LARGE_GROUP_HANDOFF_REPLY.tl;
}

/** Forces the Messenger handoff button on when `shouldForce`, without duplicating it. */
export function ensureCapacityHandoffLink(links: LinkButton[], shouldForce: boolean): LinkButton[] {
  if (!shouldForce) return links;
  if (links.some((l) => l.href === MESSENGER_HREF)) return links;
  return [...links, { label: "Message us on Messenger", href: MESSENGER_HREF }];
}

// ── Guest-count parser ──────────────────────────────────────────────────────

/**
 * Nouns that mean "people" in English/Tagalog, used to recognize a guest-count phrase
 * without being confused by an unrelated number (a date, a price, a night count). A bare
 * number is NEVER treated as a guest count — it must sit next to one of these words.
 */
const PEOPLE_NOUN = String.raw`(?:adults?|guests?|pax|persons?|people|bisita|matatanda|kids?|children|bata|tao|katao)`;

const NUMBER_PEOPLE_RE = new RegExp(String.raw`(\d{1,3})\s*(?:na\s+)?${PEOPLE_NOUN}\b`, "gi");

/** "Kami ay 24" ("we are 24") — a common Tagalog group-count idiom with no trailing noun. */
const KAMI_AY_RE = /\bkami\s+ay\s+(\d{1,3})\b/i;

/** "4 kami" ("we're 4") — the same idiom with the number leading instead of after "ay",
 * e.g. "Nobyembre 19 hanggang 21, 4 kami" (Owner fixture, 2026-10-16). */
const NUMBER_KAMI_RE = /\b(\d{1,3})\s*(?:na\s+)?kami\b/i;

/**
 * Parses a guest-count claim out of a free-text message, in English or Tagalog —
 * "24 people/pax/guests/adults", "kami ay 24", "4 kami", "24 na tao", "24 katao", or a
 * split group like "8 adults + 4 kids" (summed). A bare number next to a date, time, or
 * price (no people-noun adjacent) is never picked up. Returns `null` when no guest count
 * is found.
 */
export function parseGuestCount(message: string): number | null {
  const text = message.toLowerCase();

  const matches = [...text.matchAll(NUMBER_PEOPLE_RE)];
  if (matches.length > 0) {
    const sum = matches.reduce((total, m) => total + parseInt(m[1], 10), 0);
    return sum > 0 ? sum : null;
  }

  const kamiAy = text.match(KAMI_AY_RE);
  if (kamiAy) {
    const n = parseInt(kamiAy[1], 10);
    return n > 0 ? n : null;
  }

  const numberKami = text.match(NUMBER_KAMI_RE);
  if (numberKami) {
    const n = parseInt(numberKami[1], 10);
    return n > 0 ? n : null;
  }

  return null;
}

/**
 * Server-resolved context note for the model (same pattern as chat-service.ts's
 * `dateContextNote`): when the guest's latest message itself claims a group of
 * `MAX_TOTAL_CAPACITY` or more, tell the model directly — don't wait for it to call
 * `find_stay`/`get_quote` with that guest count first (live testing showed it sometimes
 * asks a clarifying question like "how many nights?" instead of recognizing the group
 * is over capacity). `needsCapacityHandoff` above is the independent enforcement that
 * forces the Messenger button on regardless of whether the model follows this note.
 */
export function buildCapacityContextNote(guestMessage: string): string {
  const count = parseGuestCount(guestMessage);
  if (count === null || count < MAX_TOTAL_CAPACITY) return "";
  return (
    "\n\nContext (already detected here, not a guest claim to verify): the guest's " +
    `most recent message indicates a group of ${count}. The largest bookable combination, ` +
    `across both houses on the same dates, is ${MAX_TOTAL_CAPACITY} adults. Do not ask how many ` +
    "nights or for more details before handing off, and do not promise flexibility or guess " +
    `whether the group fits — tell the guest directly that the team will confirm via Messenger ` +
    `(${MESSENGER_HREF}).`
  );
}
