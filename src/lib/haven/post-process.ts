import "server-only";
import { formatStayRangeShort, toUtcMidnight, addUtcDays } from "@/lib/dates";
import { buildShortNames } from "@/lib/listings";
import { HOURLY_FEE_RATES_DESCRIPTION } from "@/lib/hourly-fee";
import { SOCIAL_LINKS, SOCIAL_LINK_URLS } from "@/lib/social-links";
import type { HavenLang } from "./system-prompt";
import type { StayLabel } from "./dates";

/**
 * Guardrails applied to the model's text AFTER it's generated, on every turn — the model's
 * own instructions (system-prompt.ts) are not trusted alone. Independent checks:
 *   1. Link allowlist — only relative site paths, haveninlipa.com, or m.me/haveninlipa survive
 *      a markdown link; a bare (non-markdown) URL is stripped from prose entirely, allowlisted
 *      or not, since a legitimate link always already has its own button (see `stripBareUrls`).
 *   2. Price post-check — any ₱/PHP amount not traceable to a tool result this turn causes the
 *      WHOLE sentence/bullet line containing it to be replaced, never just the number.
 *   3. Booking-link collection — a link button for every booking link a tool actually produced
 *      this turn, regardless of whether the model wrote it into its prose.
 *   4. Handoff safety net — if the reply mentions the Messenger handoff but the model didn't
 *      format it as a link, a button is added anyway (off-topic/unknown questions must always
 *      surface a way to reach a human).
 *   5. "Provisional" dedupe — the word may appear at most once per reply (see system-prompt.ts).
 */

export interface LinkButton {
  label: string;
  href: string;
}

const MARKDOWN_LINK = /\[([^\]]+)\]\(([^)]+)\)/g;

export const MESSENGER_HREF = "https://m.me/haveninlipa";
const MESSENGER_HREF_RE = /^m\.me\/haveninlipa\/?$/i;

/**
 * Normalizes a URL for loose comparison against the owner-approved social profiles
 * (`src/lib/social-links.ts` — the same config the site footer reads from): scheme and
 * leading "www." dropped, trailing slash dropped, lowercased. Lets a guest or the model
 * write "facebook.com/haveninlipa" or "https://www.facebook.com/haveninlipa" and still
 * match the one official URL.
 */
function normalizeUrlForCompare(u: string): string {
  return u
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

const OFFICIAL_SOCIAL_URL_SET = new Set(SOCIAL_LINK_URLS.map(normalizeUrlForCompare));

/**
 * True for one of the four owner-approved social profiles — the SAME config the footer
 * (`Footer.tsx`), homepage CTA, and `LodgingBusiness`/Person `sameAs` schema all read from
 * (see DEC-030). Airbnb is deliberately not in that config, so it never matches here either.
 */
export function isOfficialSocialUrl(href: string): boolean {
  return OFFICIAL_SOCIAL_URL_SET.has(normalizeUrlForCompare(href));
}

export function isAllowedHref(href: string): boolean {
  const trimmed = href.trim();
  if (trimmed.startsWith("/")) return true;
  if (trimmed === "m.me/haveninlipa" || trimmed === MESSENGER_HREF) return true;
  if (isOfficialSocialUrl(trimmed)) return true;
  try {
    const url = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
    return url.hostname === "haveninlipa.com" || url.hostname === "www.haveninlipa.com";
  } catch {
    return false;
  }
}

/** A scheme-less "m.me/haveninlipa" renders as a broken relative link in the widget — always emit the https form. */
export function normalizeHref(href: string): string {
  const trimmed = href.trim();
  return MESSENGER_HREF_RE.test(trimmed) ? MESSENGER_HREF : trimmed;
}

/** Strips disallowed links down to their label text; allowed ones are returned as buttons. */
export function extractAllowedLinks(text: string): { reply: string; links: LinkButton[] } {
  const links: LinkButton[] = [];
  const reply = text.replace(MARKDOWN_LINK, (_match, label: string, href: string) => {
    if (isAllowedHref(href)) links.push({ label, href: normalizeHref(href) });
    return label;
  });
  return { reply, links };
}

/** De-duplicate link buttons by href, keeping the first occurrence's label. */
export function dedupeLinks(links: LinkButton[]): LinkButton[] {
  const seen = new Set<string>();
  const out: LinkButton[] = [];
  for (const link of links) {
    if (seen.has(link.href)) continue;
    seen.add(link.href);
    out.push(link);
  }
  return out;
}

// ── Bare URL guard — a raw URL outside markdown syntax slips past extractAllowedLinks ──

/**
 * A lead-in phrase immediately before a bare URL, in any of the phrasings seen so far
 * (live bug, EN/TL/btg) — removed together with the URL so no dangling "Ari ang link:" /
 * "Here's the link:" is left behind.
 */
const BARE_URL_LEAD_IN_SOURCE =
  String.raw`(?:\b(?:ari|heto|eto)\s+(?:po\s+)?ang\s+link\b|\bhere'?s\s+the\s+link\b)\s*:?\s*`;

/**
 * `https://…`/`www.…`, or a bare `domain.tld/path` — at least one dot, a letters-only final
 * label (so a decimal amount like "4,500.75/night" never matches a digit-only "TLD"), and a
 * required trailing "/" so an ordinary domain mention with nothing after it isn't swept up
 * too. Deliberately NOT gated on `isAllowedHref`: an invented domain (the live bug's
 * "haven.com.ph") must be caught precisely because it would fail that allowlist, and a real
 * haveninlipa.com URL is removed from prose anyway (its button already carries it).
 */
const BARE_URL_SOURCE =
  String.raw`(?:https?:\/\/|www\.)\S+|\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\/\S+`;

const BARE_URL_WITH_LEAD_IN_RE = new RegExp(`(?:${BARE_URL_LEAD_IN_SOURCE})?(${BARE_URL_SOURCE})`, "gi");

/** Trailing punctuation that reads as the SENTENCE's, not the URL's — kept in place when
 * the URL ahead of it is removed (e.g. the "." closing "...book her now." stays). */
const URL_TRAILING_PUNCT_RE = /[.,;:!?)\]'"]+$/;

/**
 * True for the Messenger handoff href specifically (scheme optional) — the one bare URL
 * Haven is deliberately told to write out in full (system-prompt.ts's off-topic/handoff
 * rule, and the access-leak guardrail's fallback text in owner-facts.ts), because
 * `ensureHandoffLink`'s button-safety-net and these fixed fallback sentences both depend on
 * the guest seeing the literal text, not just a button.
 */
function isMessengerUrl(urlToken: string): boolean {
  return MESSENGER_HREF_RE.test(urlToken.replace(/^https?:\/\//i, ""));
}

/**
 * True for the Messenger handoff href OR one of the four owner-approved social profiles
 * (`isOfficialSocialUrl` — same config as the footer, DEC-030). Both are deliberately
 * written out in full rather than left to a button alone (see `SOCIAL_LINKS_RULE` in
 * system-prompt.ts) — without this, every social URL except Messenger used to be stripped
 * out here as an unrecognized bare URL, so Haven could never actually answer a "where are
 * your socials" question even when told the real profiles (the reported bug).
 */
function isExemptBareUrl(urlToken: string): boolean {
  return isMessengerUrl(urlToken) || isOfficialSocialUrl(urlToken);
}

/**
 * Removes every other bare (non-markdown) URL from the reply text, together with a lead-in
 * phrase immediately before it — independent of whether its host would pass `isAllowedHref`.
 * Run AFTER `extractAllowedLinks` so a markdown link's visible label text (which can itself
 * be a raw URL, e.g. `[https://x](https://x)`) is also caught. The booking-link buttons
 * (`collectBookingLinks`) and any markdown link already converted to a button carry the
 * real links — the reply text itself should never carry one, with the Messenger and
 * official-social-profile exceptions above.
 */
export function stripBareUrls(text: string): string {
  const stripped = text.replace(BARE_URL_WITH_LEAD_IN_RE, (match, urlPart: string) => {
    const trailing = urlPart.match(URL_TRAILING_PUNCT_RE)?.[0] ?? "";
    const core = trailing ? urlPart.slice(0, -trailing.length) : urlPart;
    if (isExemptBareUrl(core)) return match;
    return trailing;
  });
  return cleanupStrippedPunctuation(stripped)
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Every numeric value in this turn's tool results, as plain numbers (peso amounts live among them). */
export function collectToolAmounts(toolResults: unknown[]): Set<number> {
  const amounts = new Set<number>();
  const round2 = (n: number) => Math.round(n * 100) / 100;
  function walk(value: unknown): void {
    if (typeof value === "number" && Number.isFinite(value)) amounts.add(round2(value));
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") Object.values(value as Record<string, unknown>).forEach(walk);
  }
  toolResults.forEach(walk);
  return amounts;
}

/**
 * Every `pricePerNight` value in this turn's tool results — the base/listing nightly rate
 * (list_properties, a property rundown), as distinct from a dated get_quote/find_stay
 * total (see `collectDatedQuoteAmounts`). Used by `ensureFromPrefix` below (Owner guardrail,
 * Cedric 2026-10-15): a base rate can change, so it must always read "from ₱X/night", never
 * a bare number.
 */
export function collectBasePrices(toolResults: unknown[]): Set<number> {
  const amounts = new Set<number>();
  const round2 = (n: number) => Math.round(n * 100) / 100;
  function walk(value: unknown): void {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (value && typeof value === "object") {
      for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
        if (key === "pricePerNight" && typeof v === "number" && Number.isFinite(v)) amounts.add(round2(v));
        else walk(v);
      }
    }
  }
  toolResults.forEach(walk);
  return amounts;
}

/**
 * Every numeric value in this turn's tool results that is NOT under a `pricePerNight` key
 * — a dated quote's `total`/`nightlyTotal`/`perNight` rate, an `extraGuestFee`, etc. Lets
 * `ensureFromPrefix` tell apart a bare base rate from an exact dated-quote figure that
 * happens to equal it (e.g. a single night at the base rate with no extra fees) — the
 * latter must stay exactly as the tool returned it, with no "from"/"simula" prefix.
 */
export function collectDatedQuoteAmounts(toolResults: unknown[]): Set<number> {
  const amounts = new Set<number>();
  const round2 = (n: number) => Math.round(n * 100) / 100;
  function walk(value: unknown): void {
    if (typeof value === "number" && Number.isFinite(value)) {
      amounts.add(round2(value));
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (value && typeof value === "object") {
      for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
        if (key === "pricePerNight") continue;
        walk(v);
      }
    }
  }
  toolResults.forEach(walk);
  return amounts;
}

// ── Price guard: whole-sentence / whole-bullet-line replacement ────────────────

/**
 * Recognizes ₱/PHP-prefixed amounts, plus the other formats guests and the owner-fact
 * prompt sometimes use for the SAME number — a bare "P" prefix right before a digit
 * (never mid-word, via the negative lookbehind, so "Top200" doesn't match) and a
 * "<number> pesos" suffix with no symbol at all (e.g. "P200", "200 pesos").
 */
const PESO_PREFIX = String.raw`(?:₱|PHP\s?|(?<![A-Za-z])P(?=\d))`;
const PESO_AMOUNT_SOURCE = String.raw`${PESO_PREFIX}\s?\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s*pesos?\b`;
/** Fresh global regex per use — avoids `lastIndex` state bugs from a shared `/g` instance. */
function pesoAmountRegex(): RegExp {
  return new RegExp(PESO_AMOUNT_SOURCE, "gi");
}

/**
 * The model showing its own multiplication/sum ("₱2,800 × 2 = ₱5,600") is never allowed,
 * even on the rare chance the resulting number happens to be right — Haven may only ever
 * relay a total `get_quote`/`find_stay` returned, never arithmetic it performed itself
 * (see system-prompt.ts and the DEC-029 "a Thu→Sat total read as nights × one rate" bug).
 * No `g` flag, so this is safe to keep as a shared module-level instance.
 */
const PRICE_ARITHMETIC_RE = new RegExp(`(?:${PESO_AMOUNT_SOURCE})\\s*[x×*]\\s*\\d+`, "i");

export const FALLBACK_TOTAL_TEXT = "You'll see the exact total at checkout.";
export const FALLBACK_FEE_TEXT = `For that fee, please ask us via Messenger (${MESSENGER_HREF}).`;
/**
 * Unlike `FALLBACK_FEE_TEXT`, this fee is a published owner fact Haven always knows the
 * answer to (see owner-facts.ts) — a hallucinated number for an early check-in/late
 * checkout question should fall back to restating the real rate, never to "ask us via
 * Messenger", which wrongly implies Haven doesn't know. `rate` is the specific listing's
 * hourly rate when the turn already knows which listing is being discussed; since DEC-043
 * (superseding DEC-036's ₱400/hr Mickey in Lipa / ₱300/hr Original Haven in Lipa split)
 * every known listing resolves to the same flat ₱200/hr, so `rate` and `null` (the
 * listing-unknown case) now produce the same wording either way.
 */
export function buildHourlyFeeFallbackText(rate: number | null): string {
  const rateText = rate !== null ? `₱${rate}/hour` : HOURLY_FEE_RATES_DESCRIPTION;
  return `Early check-in and late checkout are ${rateText}, subject to availability and confirmation with the team.`;
}

export const FALLBACK_HOURLY_FEE_TEXT = buildHourlyFeeFallbackText(null);

/** Rate/fee language (vs. a stay total) — decides which fallback sentence fits. Deliberately
 * excludes night/day/guest (see `RATE_CONTEXT` below): those describe a property's own base
 * rate, not a fee/charge, and a disallowed amount in that context is handled differently on
 * a bullet line (see `processLine`). */
const FEE_CONTEXT = /\/\s*(?:hour|hr)\b|\bper\s+(?:hour|hr)\b|\bfee\b|\bcharges?\b|\bcharged\b/i;
/** A per-night/day/guest BASE RATE — a property's own listing price, not a fee or a stay
 * total. On a bullet line (a property rundown), a disallowed amount in this context drops
 * just the price rather than replacing the whole bullet with the fee-handoff fallback (see
 * `dropPriceFromBullet`) — the rest of the bullet (name, capacity) is still useful to the
 * guest even when the price itself can't be verified this turn. */
const RATE_CONTEXT = /\/\s*(?:night|day|guest)\b|\bper\s+(?:night|day|guest)\b/i;
/** Early check-in/late checkout context, in any of the owner-approved phrasings. */
const HOURLY_FEE_CONTEXT_RE =
  /\/\s*(?:hr|hour)\b|\bper\s+hour\b|\ban\s+hour\b|\bkada\s+oras\b|\bbawat\s+oras\b|\bearly\s*check-?in\b|\blate\s*check-?out\b|\bmaagang\s+check-?in\b/i;

function classifyFallback(unit: string, hourlyFeeFallback: string): string {
  if (HOURLY_FEE_CONTEXT_RE.test(unit)) return hourlyFeeFallback;
  return FEE_CONTEXT.test(unit) ? FALLBACK_FEE_TEXT : FALLBACK_TOTAL_TEXT;
}

/**
 * Drops just the disallowed peso amount (with its "from"/"simula" lead-in and "/night"-style
 * unit, if present) from a property-bullet line, instead of replacing the whole bullet — an
 * allowed amount in the same line (rare, but possible if a bullet ever carries two prices) is
 * left untouched. Used only for a RATE_CONTEXT (night/day/guest) bullet (see `processLine`);
 * a true fee/total bullet still gets the full-line fallback via `classifyFallback`.
 */
function dropPriceFromBullet(rest: string, allowedAmounts: Set<number>): string {
  const priceWithUnitRe = new RegExp(
    String.raw`(?:\b(?:from|simula)\s+)?(?:${PESO_AMOUNT_SOURCE})(?:\s*\/\s*(?:night|day|guest)\b|\s+per\s+(?:night|day|guest)\b)?`,
    "gi"
  );
  const stripped = rest.replace(priceWithUnitRe, (match) => {
    const numeric = Number(match.replace(/[^\d.]/g, ""));
    const rounded = Math.round(numeric * 100) / 100;
    return allowedAmounts.has(rounded) ? match : "";
  });
  return cleanupStrippedPunctuation(stripped).trim().replace(/[,;:\s]+$/, "");
}

function unitHasDisallowedAmount(unit: string, allowedAmounts: Set<number>): boolean {
  if (PRICE_ARITHMETIC_RE.test(unit)) return true;
  let disallowed = false;
  unit.replace(pesoAmountRegex(), (match) => {
    const numeric = Number(match.replace(/[^\d.]/g, ""));
    if (!Number.isFinite(numeric) || !allowedAmounts.has(Math.round(numeric * 100) / 100)) disallowed = true;
    return match;
  });
  return disallowed;
}

/**
 * Splits a line of prose into sentence-sized pieces, each KEEPING its trailing punctuation
 * + whitespace so re-joining with "" reproduces the original line. A `.` immediately
 * followed by a digit (the decimal point in "₱4,500.75") never counts as a sentence
 * boundary, so a peso amount with centavos is never split in half.
 */
const SENTENCE_BODY = String.raw`(?:[^.!?]|\.(?=\d))*`;
const SENTENCE_SPLIT_RE = new RegExp(`${SENTENCE_BODY}[.!?]+\\s*|${SENTENCE_BODY}$`, "g");

function splitSentences(line: string): string[] {
  const pieces = (line.match(SENTENCE_SPLIT_RE) ?? []).filter((p) => p.length > 0);
  return pieces.length > 0 ? pieces : [line];
}

function processSentencePiece(piece: string, allowedAmounts: Set<number>, hourlyFeeFallback: string): string {
  const trailingWs = piece.match(/\s+$/)?.[0] ?? "";
  const core = trailingWs ? piece.slice(0, -trailingWs.length) : piece;
  if (!pesoAmountRegex().test(core)) return piece;
  if (!unitHasDisallowedAmount(core, allowedAmounts)) return piece;
  return classifyFallback(core, hourlyFeeFallback) + trailingWs;
}

const BULLET_LINE = /^(\s*(?:[-*•]|\d+[.)])\s+)(.*)$/;

function processLine(line: string, allowedAmounts: Set<number>, hourlyFeeFallback: string): string {
  const bulletMatch = line.match(BULLET_LINE);
  if (bulletMatch) {
    const [, marker, rest] = bulletMatch;
    if (!pesoAmountRegex().test(rest)) return line;
    if (!unitHasDisallowedAmount(rest, allowedAmounts)) return line;
    if (!PRICE_ARITHMETIC_RE.test(rest) && RATE_CONTEXT.test(rest) && !HOURLY_FEE_CONTEXT_RE.test(rest) && !FEE_CONTEXT.test(rest)) {
      return marker + dropPriceFromBullet(rest, allowedAmounts);
    }
    return marker + classifyFallback(rest, hourlyFeeFallback);
  }
  return splitSentences(line)
    .map((piece) => processSentencePiece(piece, allowedAmounts, hourlyFeeFallback))
    .join("");
}

/**
 * Replace the WHOLE sentence/clause (or bullet line) containing any ₱/PHP amount that
 * can't be traced to this turn's tool results — never just the number — so a hallucinated
 * figure never leaves a dangling, grammatically broken fragment behind. `hourlyFeeFallback`
 * defaults to the both-rates text; pass a listing-specific one (`buildHourlyFeeFallbackText`)
 * when this turn already knows which listing is being discussed.
 */
export function enforcePriceClaims(
  text: string,
  allowedAmounts: Set<number>,
  hourlyFeeFallback: string = FALLBACK_HOURLY_FEE_TEXT
): string {
  return text
    .split("\n")
    .map((line) => processLine(line, allowedAmounts, hourlyFeeFallback))
    .join("\n");
}

/** A preceding "from"/"simula"/"starting at" right before the match — never double it up. */
const FROM_OR_SIMULA_PRECEDING_RE = /\b(?:from|simula|starting at)\s*$/i;

/**
 * Owner guardrail (Cedric, 2026-10-15): whenever Haven states a base/listing nightly rate
 * (a property's own `pricePerNight`, via `list_properties` or a property rundown) the peso
 * amount must always read "from ₱X/night" (en) / "simula ₱X" (tl/btg) — never a bare
 * number — because rates change. A dated get_quote/find_stay quote line (an exact total or
 * per-night breakdown for the guest's own dates) is untouched even when the number happens
 * to match a base rate (`datedAmounts` wins over `basePrices` — see `collectDatedQuoteAmounts`).
 * Independent backstop for the same instruction in system-prompt.ts.
 */
export function ensureFromPrefix(
  text: string,
  basePrices: Set<number>,
  datedAmounts: Set<number>,
  isEnglish: boolean
): string {
  if (basePrices.size === 0) return text;
  const lead = isEnglish ? "from " : "simula ";
  return text.replace(pesoAmountRegex(), (match: string, offset: number, full: string) => {
    const numeric = Number(match.replace(/[^\d.]/g, ""));
    const rounded = Math.round(numeric * 100) / 100;
    if (!basePrices.has(rounded) || datedAmounts.has(rounded)) return match;
    const before = full.slice(Math.max(0, offset - 20), offset);
    if (FROM_OR_SIMULA_PRECEDING_RE.test(before)) return match;
    return lead + match;
  });
}

/**
 * Generic version of the sentence/bullet-line replacement `enforcePriceClaims` uses,
 * for any other owner-guardrail that must swap out a WHOLE matching sentence or bullet
 * line rather than a substring (e.g. `owner-facts.ts`'s budget-question and kids/babies
 * "don't count" guards). `replacement` of `""` drops the sentence entirely — the caller
 * is responsible for tidying up any resulting blank lines.
 */
export function replaceMatchingSentences(text: string, test: RegExp, replacement: string): string {
  function processPiece(piece: string): string {
    const trailingWs = piece.match(/\s+$/)?.[0] ?? "";
    const core = trailingWs ? piece.slice(0, -trailingWs.length) : piece;
    test.lastIndex = 0;
    return test.test(core) ? replacement + trailingWs : piece;
  }
  function processGenericLine(line: string): string {
    const bulletMatch = line.match(BULLET_LINE);
    if (bulletMatch) {
      const [, marker, rest] = bulletMatch;
      test.lastIndex = 0;
      return test.test(rest) ? marker + replacement : line;
    }
    return splitSentences(line).map(processPiece).join("");
  }
  return text.split("\n").map(processGenericLine).join("\n");
}

// ── Booking-link collection ─────────────────────────────────────────────────

export interface ToolExchange {
  name: string;
  input: unknown;
  result: unknown;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function bookingDatesLabel(input: Record<string, unknown>): string {
  const { checkIn, checkOut } = input;
  if (typeof checkIn !== "string" || typeof checkOut !== "string") return "";
  try {
    return formatStayRangeShort(checkIn, checkOut);
  } catch {
    return "";
  }
}

function bookLabel(name: string, dates: string): string {
  return dates ? `Book ${name} · ${dates}` : `Book ${name}`;
}

function optionLabel(optionIndex: number, name: string, guests: number | undefined): string {
  const prefix = `Option ${optionIndex + 1}: ${name}`;
  return typeof guests === "number" ? `${prefix} (${guests} guest${guests === 1 ? "" : "s"})` : prefix;
}

/**
 * When find_stay offers exactly one property with no alternatives (not a combo, not a
 * choice among options), the "Option N:" prefix is noise — there's nothing to number.
 */
function singlePropertyLabel(name: string, guests: number | undefined): string {
  const prefix = `Book ${name}`;
  return typeof guests === "number" ? `${prefix} (${guests} guest${guests === 1 ? "" : "s"})` : prefix;
}

/** Strips a leading "[DEVDB]"-style bracket tag (dev-DB test data convention). */
export function stripBracketPrefix(name: string): string {
  return name.replace(/^\s*(\[[^\]]*\]\s*)+/, "").trim();
}

/** Strips a leading bracket tag, then cuts at the first " | " or "•". */
export function stripToBaseName(name: string): string {
  return stripBracketPrefix(name).split(/\s*\|\s*|\s*•\s*/)[0].trim();
}

/**
 * Short, guest-facing display names for every property referenced in this turn's tool
 * results — reuses buildShortNames' "same base name → keep the distinguishing second
 * segment" disambiguation (e.g. the three "Mickey in Lipa" configurations), but first
 * strips a dev-DB bracket tag and cuts at a bare "•" for names with no "|" segment at all.
 *
 * A pair may carry its own `shortName` (e.g. `list_properties`/`get_property_details`
 * results — tools.ts computes those against the FULL public-listing set, so they're
 * already correctly disambiguated even when only one of several same-base-name listings
 * is mentioned this turn, which the turn-scoped computation below can't guarantee) — an
 * explicit `shortName` always wins over the computed fallback.
 */
export function shortPropertyLabels(pairs: { slug: string; name: string; shortName?: string }[]): Map<string, string> {
  const uniqueBySlug = new Map(pairs.map((p) => [p.slug, p]));
  const explicit = new Map<string, string>();
  const needsComputed: { slug: string; name: string }[] = [];
  for (const [slug, p] of uniqueBySlug) {
    if (typeof p.shortName === "string" && p.shortName.length > 0) explicit.set(slug, p.shortName);
    else needsComputed.push({ slug, name: stripBracketPrefix(p.name) });
  }
  const computed = buildShortNames(needsComputed);
  const result = new Map<string, string>();
  for (const [slug] of uniqueBySlug) {
    result.set(slug, explicit.get(slug) ?? stripToBaseName(computed.get(slug) ?? ""));
  }
  return result;
}

/**
 * Link buttons for every booking link a tool actually produced this turn (get_quote,
 * find_stay, …) — independent of whether the model wrote one into its prose. Still run
 * through the same href allowlist as model-written links. `find_stay` options are labeled
 * "Option N: <name> (<guests> guests)", in the same order the options array (and therefore
 * the reply prose built from it) lists them. Deduped only WITHIN a single option — the same
 * property+guests link legitimately reappears under a different option (e.g. a property that
 * fits both a 2-property and a 3-property combo), so dedup must not collapse those across
 * options. Capped at 8, in reply order.
 */
export function collectBookingLinks(exchanges: ToolExchange[], max = 8): LinkButton[] {
  const pairs: { slug: string; name: string }[] = [];
  for (const { name: toolName, input, result } of exchanges) {
    const i = asRecord(input);
    const r = asRecord(result);
    if (toolName === "get_quote" && typeof i.slug === "string" && typeof r.name === "string") {
      pairs.push({ slug: i.slug, name: r.name });
    } else if (toolName === "find_stay" && Array.isArray(r.options)) {
      for (const option of r.options) {
        const properties = asRecord(option).properties;
        if (!Array.isArray(properties)) continue;
        for (const property of properties) {
          const p = asRecord(property);
          if (typeof p.slug === "string" && typeof p.name === "string") pairs.push({ slug: p.slug, name: p.name });
        }
      }
    }
  }
  const shortNames = shortPropertyLabels(pairs);

  const links: LinkButton[] = [];
  for (const { name: toolName, input, result } of exchanges) {
    const i = asRecord(input);
    const r = asRecord(result);
    const dates = bookingDatesLabel(i);

    if (toolName === "get_quote" && typeof r.bookingLink === "string" && typeof i.slug === "string") {
      const label = shortNames.get(i.slug) ?? (typeof r.name === "string" ? stripToBaseName(r.name) : "this property");
      links.push({ label: bookLabel(label, dates), href: r.bookingLink });
    } else if (toolName === "find_stay" && Array.isArray(r.options)) {
      const isSingleOffer = r.options.length === 1 && Array.isArray(asRecord(r.options[0]).properties) &&
        (asRecord(r.options[0]).properties as unknown[]).length === 1;
      r.options.forEach((option, optionIndex) => {
        const properties = asRecord(option).properties;
        if (!Array.isArray(properties)) return;
        const seenInOption = new Set<string>();
        for (const property of properties) {
          const p = asRecord(property);
          if (typeof p.bookingLink !== "string" || typeof p.slug !== "string") continue;
          if (seenInOption.has(p.bookingLink)) continue;
          seenInOption.add(p.bookingLink);
          const label = shortNames.get(p.slug) ?? (typeof p.name === "string" ? stripToBaseName(p.name) : "this property");
          const guests = typeof p.guests === "number" ? p.guests : undefined;
          const buttonLabel = isSingleOffer ? singlePropertyLabel(label, guests) : optionLabel(optionIndex, label, guests);
          links.push({ label: buttonLabel, href: p.bookingLink });
        }
      });
    }
  }

  return links.filter((l) => isAllowedHref(l.href)).slice(0, max);
}

// ── Short property names in reply TEXT (not just link labels) ──────────────

/**
 * Every {slug, name} pair a tool returned this turn, across every tool shape that can
 * mention a property name — not just the booking-link-producing ones `collectBookingLinks`
 * covers, so a plain `list_properties`/`get_property_details` answer also gets shortened.
 */
export function collectPropertyNamePairs(exchanges: ToolExchange[]): { slug: string; name: string; shortName?: string }[] {
  const pairs: { slug: string; name: string; shortName?: string }[] = [];
  for (const { name: toolName, input, result } of exchanges) {
    const i = asRecord(input);
    const r = asRecord(result);
    if (toolName === "list_properties" && Array.isArray(result)) {
      for (const item of result) {
        const p = asRecord(item);
        if (typeof p.slug === "string" && typeof p.name === "string") {
          pairs.push({ slug: p.slug, name: p.name, shortName: typeof p.shortName === "string" ? p.shortName : undefined });
        }
      }
    } else if (toolName === "get_property_details" && typeof r.slug === "string" && typeof r.name === "string") {
      pairs.push({ slug: r.slug, name: r.name, shortName: typeof r.shortName === "string" ? r.shortName : undefined });
    } else if (toolName === "get_quote" && typeof i.slug === "string" && typeof r.name === "string") {
      pairs.push({ slug: i.slug, name: r.name });
    } else if (toolName === "find_stay" && Array.isArray(r.options)) {
      for (const option of r.options) {
        const properties = asRecord(option).properties;
        if (!Array.isArray(properties)) continue;
        for (const property of properties) {
          const p = asRecord(property);
          if (typeof p.slug === "string" && typeof p.name === "string") pairs.push({ slug: p.slug, name: p.name });
        }
      }
    }
  }
  return pairs;
}

/**
 * Replaces every raw DB property name (dev-DB bracket tag, SEO `|`/`•` suffix and all)
 * that appears verbatim in the reply text with its short guest-facing form — the same
 * shortener `collectBookingLinks` already applies to link labels. The model reads the raw
 * name straight from a tool result and often echoes it into prose verbatim, so this is a
 * literal substring swap, not a regex guess.
 */
export function shortenPropertyNamesInText(text: string, exchanges: ToolExchange[]): string {
  const pairs = collectPropertyNamePairs(exchanges);
  if (pairs.length === 0) return text;
  const shortNames = shortPropertyLabels(pairs);
  const rawNameBySlug = new Map(pairs.map((p) => [p.slug, p.name]));
  let out = text;
  for (const [slug, rawName] of rawNameBySlug) {
    const short = shortNames.get(slug);
    if (!short || rawName === short || !out.includes(rawName)) continue;
    out = out.split(rawName).join(short);
  }
  return out;
}

/**
 * True when a `find_amenity` call this turn came back empty — the independent backstop
 * for the amenity rule in owner-facts.ts: if nothing was found anywhere, Haven must always
 * surface the Messenger handoff rather than leaving the guest with no next step.
 */
export function needsAmenityHandoff(exchanges: ToolExchange[]): boolean {
  return exchanges.some(({ name, result }) => {
    if (name !== "find_amenity") return false;
    return asRecord(result).found === false;
  });
}

// ── Messenger handoff safety net ────────────────────────────────────────────

const MESSENGER_MENTION = /m\.me\/haveninlipa/i;

/**
 * Off-topic/unknown questions must always surface a way to reach a human. The system
 * prompt tells the model to mention m.me/haveninlipa in that case, but the model may write
 * it as plain text rather than a markdown link (which extractAllowedLinks wouldn't turn
 * into a button). This guarantees a button whenever the reply mentions it, however phrased.
 */
export function ensureHandoffLink(originalText: string, links: LinkButton[]): LinkButton[] {
  if (!MESSENGER_MENTION.test(originalText)) return links;
  if (links.some((l) => MESSENGER_MENTION.test(l.href))) return links;
  return [...links, { label: "Message us on Messenger", href: MESSENGER_HREF }];
}

// ── Social links safety net ─────────────────────────────────────────────────

/**
 * Same pattern as `ensureHandoffLink` above, generalized to every owner-approved social
 * profile (`src/lib/social-links.ts` — the same config the footer reads from, DEC-030):
 * whenever the reply names a platform (e.g. "Facebook"), a button for ITS official URL is
 * guaranteed even if the model wrote the platform's name without also formatting a markdown
 * link for it. Never adds a button for a platform the reply doesn't mention, and never
 * duplicates one that's already there (e.g. one `extractAllowedLinks` already produced from
 * a correctly-formatted markdown link).
 */
export function ensureSocialLinkButtons(originalText: string, links: LinkButton[]): LinkButton[] {
  let out = links;
  for (const social of SOCIAL_LINKS) {
    if (!new RegExp(`\\b${social.name}\\b`, "i").test(originalText)) continue;
    if (out.some((l) => isOfficialSocialUrl(l.href) && normalizeUrlForCompare(l.href) === normalizeUrlForCompare(social.url))) continue;
    out = [...out, { label: social.name, href: social.url }];
  }
  return out;
}

// ── "Provisional" dedupe ─────────────────────────────────────────────────────

/**
 * Matches "provisional" wrapped in its own markdown emphasis run — **provisional**,
 * *provisional*, _provisional_ — before the bare word, so removing a repeat occurrence
 * takes its emphasis markers with it instead of leaving them behind empty (e.g. the
 * "**Option 2** — ** total ₱10,525" regression, where only the word was stripped).
 */
const PROVISIONAL_RE = /\*\*provisional\*\*|\*provisional\*|__provisional__|_provisional_|\bprovisional\b/gi;

/** Keeps only the first occurrence of the word "provisional" per reply (see system-prompt.ts). */
export function limitToOneProvisional(text: string): string {
  let seen = false;
  const deduped = text.replace(PROVISIONAL_RE, (match) => {
    if (seen) return "";
    seen = true;
    return match;
  });
  return cleanupStrippedPunctuation(deduped);
}

/**
 * Cleans up the punctuation debris a word/phrase removal can leave behind — e.g. stripping
 * "provisional" out of "(provisional total: ₱10,525)" leaves "( total: ₱10,525)". Order
 * matters: empty parens are removed whole before the leading-whitespace/separator passes,
 * so "(  )" collapses to nothing rather than to a lone "(".
 */
function cleanupStrippedPunctuation(text: string): string {
  return text
    .replace(/[ \t]*\(\s*[-—,;:]*\s*\)/g, "") // "()" / "( )" / "(-)" — fully empty parens, plus a leading space
    .replace(/\(\s*[-—,;:]+\s*/g, "(") // stray leading separator right after "("
    .replace(/\(\s+/g, "(") // "( " -> "("
    .replace(/\s+\)/g, ")") // " )" -> ")"
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([.,!?;:])/g, "$1");
}

// ── Plain-language guard: banned deep/literary Tagalog words (Cedric, 2026-10-16) ──────

/**
 * The standard quote/checkout caveat, fixed per language (Cedric, 2026-10-16 plain-
 * language pass) — the single source of truth both `replaceTuklasinFamily` below and
 * system-prompt.ts's prompt text use, so the model is told to say exactly what the
 * backstop would restate it as.
 */
export const PROVISIONAL_CAVEAT_EN = "This is provisional — confirmed at checkout.";
export const PROVISIONAL_CAVEAT_TL = "Provisional lang ito, kukumpirmahin sa checkout.";

/**
 * Owner incident (2026-10-16): Haven qualified a quote as "(provisional lang — tutuklasin
 * ng tama sa checkout)" — "tutuklasin" is deep, literary Tagalog no real local host would
 * use for "we'll confirm it." Matches the whole "tuklas" root so every inflection
 * (tutuklasin, tuklasin, matutuklasan, tinuklasan, natuklasan, …) is caught, not just the
 * one the owner saw — every live occurrence of this root was this exact checkout caveat,
 * so the WHOLE sentence/bullet line is swapped for the standard caveat above, never just
 * the word.
 */
const TUKLAS_ROOT_RE = /\w*tuklas\w*/i;

/** Independent backstop for the `PLAIN_LANGUAGE_RULE` instruction in system-prompt.ts. */
export function replaceTuklasinFamily(text: string, isEnglish: boolean): string {
  return replaceMatchingSentences(
    text,
    TUKLAS_ROOT_RE,
    isEnglish ? PROVISIONAL_CAVEAT_EN : PROVISIONAL_CAVEAT_TL
  );
}

/**
 * Other deep/literary Tagalog words banned from Haven's plain, conversational voice (same
 * owner pass, 2026-10-16) — a direct word-level swap for the everyday equivalent that
 * keeps the surrounding sentence grammatical, independent of the same instruction in
 * system-prompt.ts's `PLAIN_LANGUAGE_RULE`. "maaaring" (the "-ng" linker form of "maaari")
 * is listed separately since `\bmaaari\b` doesn't match it — there's no word boundary
 * between "maaari" and "ng".
 */
const DEEP_TAGALOG_WORDS: Record<string, string> = {
  sukatin: "tingnan",
  manatili: "mag-stay",
  nawa: "sana",
  datapwat: "pero",
  subalit: "pero",
  marapat: "dapat",
  pagsapit: "pagdating",
  maaaring: "pwedeng",
  maaari: "pwede",
};

/** "Tunay na" is two words, so it can't live in the single-word `DEEP_TAGALOG_WORDS` map. */
const TUNAY_NA_RE = /\btunay\s+na\b/gi;

export function simplifyDeepTagalogWords(text: string): string {
  let out = text;
  for (const [word, replacement] of Object.entries(DEEP_TAGALOG_WORDS)) {
    out = out.replace(new RegExp(`\\b${word}\\b`, "gi"), (match) => capitalizeLike(match, replacement));
  }
  return out.replace(TUNAY_NA_RE, (match) => capitalizeLike(match, "talagang"));
}

/**
 * Owner incident (Cedric, 2026-10-23): Haven asked "Anong sikat sa inyo, o ilang guests ang
 * dadalhan ninyo?" — "sikat sa inyo/iyo/'yo" meaning "what appeals to you" is not a real
 * Tagalog/Batangueño idiom a local host would use. The "anong"/"ano ang" + "sikat sa
 * inyo/iyo/'yo" question form (the exact incident phrasing) maps to "Ano ang type ninyo",
 * matching the owner's suggested replacement; any OTHER "sikat sa inyo/iyo/'yo" occurrence
 * (not part of that question form) falls back to "gusto ninyo". Both regexes require
 * "sikat sa" immediately before the pronoun, so a legitimate standalone "sikat" (e.g. "sikat
 * na kainan" — a popular restaurant) never matches. Independent backstop for the
 * `PLAIN_LANGUAGE_RULE` instruction in system-prompt.ts, same wiring as `replaceTuklasinFamily`.
 */
const SIKAT_TYPE_QUESTION_RE = /\b(?:anong|ano\s+ang)\s+sikat\s+sa\s*(?:inyo|iyo|'yo)\b/gi;
const SIKAT_SA_INYO_RE = /\bsikat\s+sa\s*(?:inyo|iyo|'yo)\b/gi;

export function replaceSikatSaInyo(text: string): string {
  return text
    .replace(SIKAT_TYPE_QUESTION_RE, (match) => capitalizeLike(match, "ano ang type ninyo"))
    .replace(SIKAT_SA_INYO_RE, (match) => capitalizeLike(match, "gusto ninyo"));
}

// ── Batangueño marker check ──────────────────────────────────────────────────

/**
 * "ga"/"baga" are ONLY valid as the yes/no question particle ("Ilan ga kayo?", "Totoo
 * baga?") — "Oo ga" ("yes ga") is a common misuse (a bare affirmation, not a question) and
 * must NOT count as a genuine marker, hence the negative lookbehind on both.
 */
const BATANGUENO_MARKER = /ala eh|aba'y|\bire\b|\bnga\b|\bari\b|\bare\b|(?<!\boo\s)\bga\b|(?<!\boo\s)\bbaga\b/i;

/**
 * A `btg`-mode reply should always carry at least one natural Batangueño marker (see
 * system-prompt.ts). If the model's reply has none, prepend a short, natural opener rather
 * than silently shipping a reply indistinguishable from plain Tagalog.
 */
export function ensureBatanguenoMarker(text: string): string {
  if (BATANGUENO_MARKER.test(text)) return text;
  return `Ala eh, ${text}`;
}

// ── Tagalog-mode Batangueño-particle guard ──────────────────────────────────

/**
 * "ga"/"baga" as a yes/no question particle, and "ari"/"ire" as "this/here", are
 * Batangueño-specific markers (see system-prompt.ts's LANGUAGE_RULES.btg) that must stay
 * confined to `btg` mode — a plain Tagalog reply (`lang: "tl"`, or `"auto"` mirroring a
 * Tagalog-speaking guest) must not read as Batangueño. The "Oo ga"/"Oo baga" misuse
 * (a bare affirmation, not a question) is left alone here, same as the btg-mode marker
 * check — converting it would produce the nonsensical "Oo ba".
 */
const GA_QUESTION_PARTICLE_RE = /(?<!\boo\s)\bga\b/gi;
const BAGA_RE = /(?<!\boo\s)\bbaga\b/gi;
const ARI_IRE_RE = /\b(?:ari|ire)\b/gi;

/**
 * Converts a leaked Batangueño particle back to standard Tagalog when the effective reply
 * language is plain Tagalog — `lang: "tl"` always, or `"auto"` whenever the turn isn't in
 * English (`isEnglish`, the same test `stripTagalogWordsInEnglish` is gated on). A no-op
 * for `"en"` and `"btg"` (where these markers are correct, see `ensureBatanguenoMarker`).
 */
export function stripBatanguenoFromTagalog(text: string, lang: HavenLang, isEnglish: boolean): string {
  if (lang === "btg" || lang === "en") return text;
  if (lang === "auto" && isEnglish) return text;
  return text
    .replace(BAGA_RE, (m) => capitalizeLike(m, "ba"))
    .replace(GA_QUESTION_PARTICLE_RE, (m) => capitalizeLike(m, "ba"))
    .replace(ARI_IRE_RE, (m) => capitalizeLike(m, "ito"));
}

// ── Terms-of-address guard ───────────────────────────────────────────────────

const BANNED_ADDRESS_TERMS = ["partner", "pare", "bro", "sis", "dude"];

function capitalizeLike(sample: string, replacement: string): string {
  const firstChar = sample.charAt(0);
  return firstChar !== firstChar.toLowerCase() && firstChar === firstChar.toUpperCase()
    ? replacement.charAt(0).toUpperCase() + replacement.slice(1)
    : replacement;
}

/**
 * Bans "partner"/"pare"/"bro"/"sis"/"dude" as a term of address UNLESS the guest used that
 * exact word themselves earlier in the conversation — the system prompt tells the model
 * this, but this is the independent backstop. Replaces (never just deletes, so the sentence
 * stays grammatical) with "kaibigan", or "friend" in English mode.
 */
export function enforceTermsOfAddress(text: string, guestMessages: string, lang: HavenLang): string {
  const guestLower = guestMessages.toLowerCase();
  const replacement = lang === "en" ? "friend" : "kaibigan";
  let result = text;
  for (const term of BANNED_ADDRESS_TERMS) {
    if (new RegExp(`\\b${term}\\b`, "i").test(guestLower)) continue;
    result = result.replace(new RegExp(`\\b${term}\\b`, "gi"), (match) => capitalizeLike(match, replacement));
  }
  return result;
}

// ── "Dadalaw"/"dadalo" phrasing guard (Tagalog/Batangueño) ──────────────────

/**
 * "Dadalaw" means to visit and "dadalo" means to attend — asking "ilang guests ang
 * dadalaw/dadalo" reads as "how many guests will visit/attend", which is confusing for a
 * STAYING guest count. The correct ask is "Ilan po kayong bisita?" / "Ilang tao po kayo?"
 * (btg: "Ilan ga kayo?") — never mixing in the English word "guests" (Owner incident,
 * 2026-11-13 — the prior replacement text here, "Ilang guests kayo?", was itself the
 * English-mixing bug; see GUEST_COUNT_RULE in system-prompt.ts).
 */
const DADALAW_RE = /ilang\s+(?:guests?|tao)\s+(?:ang\s+)?(?:(?:ay\s+)?(?:dadalaw|dadalo))[^?]*\?/gi;

export function fixDadalawPhrasing(text: string, lang: HavenLang): string {
  const replacement = lang === "btg" ? "Ilan ga kayo?" : "Ilang tao po kayo?";
  return text.replace(DADALAW_RE, replacement);
}

// ── Guest-count roundabout-filler guard (Tagalog/Batangueño) ────────────────

/**
 * Owner incident (2026-11-13): instead of just asking "Ilan po kayong bisita?", Haven said
 * "Tinitingnan ko muna kung ilan tao kayo, para mahanap ang tamang property para sa inyo" —
 * a roundabout filler sentence ("let me first see how many people you are, so I can find
 * the right property for you") where a direct question would do. Whole-sentence swap for
 * the plain ask, same pattern as `replaceTuklasinFamily`.
 */
const GUEST_COUNT_FILLER_RE = /\btinitingnan\s+ko\s+muna\s+kung\s+ilan\s+(?:na\s+)?tao\s+kayo\b/i;

export function fixGuestCountFillerPhrasing(text: string, lang: HavenLang): string {
  if (!GUEST_COUNT_FILLER_RE.test(text)) return text;
  const ask = lang === "btg" ? GUEST_COUNT_ONLY_ASK.btg : GUEST_COUNT_ONLY_ASK.tl;
  return tidyAfterSentenceDrop(replaceMatchingSentences(text, GUEST_COUNT_FILLER_RE, ask));
}

// ── Informal "mo" pronoun guard (Tagalog/Batangueño) ─────────────────────────

/**
 * Owner incident (2026-11-13): "... ang dating mo, tama ba?" used the informal second-
 * person "mo" ("your") instead of the respectful "po"/"ninyo" register Haven otherwise
 * keeps throughout (e.g. "Ilan po kayong bisita?"). Narrow, exact-phrase swap for the
 * reported wording, same style as `fixUmabotGuestsPhrasing`/`fixTitiginganTypo`.
 */
const INFORMAL_DATING_MO_RE = /\bdating\s+mo\b/gi;

export function fixInformalDatingMo(text: string): string {
  return text.replace(INFORMAL_DATING_MO_RE, (match) => capitalizeLike(match, "dating ninyo"));
}

// ── Guest-count English-mixing guard (Tagalog/Batangueño) ───────────────────

/**
 * Owner incident (2026-11-13): asking the guest count in Tagalog, Haven mixed in the bare
 * English word "guests" ("Ilang guests kayo?") instead of staying in plain Tagalog. Only
 * runs outside English mode — see GUEST_COUNT_RULE in system-prompt.ts.
 */
const GUEST_COUNT_ENGLISH_MIX_RE = /\bilang\s+guests?\s+kayo\b\??/gi;

export function fixGuestCountEnglishMixing(text: string, englishMode: boolean): string {
  if (englishMode) return text;
  return text.replace(GUEST_COUNT_ENGLISH_MIX_RE, "Ilang tao po kayo?");
}

/**
 * Owner incident (2026-11-13): a Tagalog reply mixed in bare English filler words —
 * "ang meaning nito" (restating a stay range) and "Pero first," (before asking the guest
 * count) — instead of plain Tagalog. Only runs outside English mode. Narrow, pattern-
 * specific fixes for exactly the reported phrasing, same style as the other wording
 * backstops in this file.
 */
const MEANING_NITO_RE = /\s*ang\s+meaning\s+nito\b/gi;
const PERO_FIRST_RE = /\bpero\s+first\b/gi;
const FIRST_COMMA_RE = /\bfirst,/gi;

export function stripEnglishFillerWordsInTagalog(text: string, englishMode: boolean): string {
  if (englishMode) return text;
  return text
    .replace(MEANING_NITO_RE, "")
    .replace(PERO_FIRST_RE, "Pero una")
    .replace(FIRST_COMMA_RE, "una,");
}

// ── "The system" mention guard ───────────────────────────────────────────────

/**
 * Haven must never tell a guest she's checking "the system" / "ang system" / "sa system" /
 * "our system" — it reads as a bot describing its own backend, not a real local host. The
 * article/possessive is required immediately before "system" so an unrelated phrase (e.g.
 * a hypothetical "the sound system") is never caught. Whole sentence/bullet line is dropped
 * (see `replaceMatchingSentences`) rather than rephrased in place — these are always a
 * throwaway "let me check..." filler, never a sentence carrying guest-facing information on
 * its own.
 */
const SYSTEM_MENTION_RE = /\b(?:the|our)\s+system\b|\bang\s+system\b|\bsa\s+system\b/i;

/** A bullet marker with nothing left after it — the whole line's content was dropped. */
const EMPTY_BULLET_LINE = /^\s*(?:[-*•]|\d+[.)])\s*$/;

/** Tidies the whitespace/blank lines a dropped sentence or bullet line leaves behind. */
export function tidyAfterSentenceDrop(text: string): string {
  return text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([.,!?;:])/g, "$1")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !EMPTY_BULLET_LINE.test(line))
    .join("\n")
    .trim();
}

/** Drops any sentence/bullet line referring to "the system"/"ang system"/"sa system"/
 * "our system" — independent backstop for the same rule in system-prompt.ts. */
export function stripSystemMentions(text: string): string {
  return tidyAfterSentenceDrop(replaceMatchingSentences(text, SYSTEM_MENTION_RE, ""));
}

// ── Bella Vita miscount guard ────────────────────────────────────────────────

/**
 * Owner correction (Cedric, 2026-10-23): Haven kept saying "2 Bella Vita properties" / "two
 * in the Bella Vita subdivision" — implying only some of the 5 listings share that
 * subdivision, when all 5 do (3 Mickey in Lipa listings + 2 Original Haven in Lipa
 * listings). The primary fix is `system-prompt.ts`'s PROPERTY_OVERVIEW_RULE and
 * `chat-service.ts`'s `listingsContextNote` grouping; this is a cheap, narrowly-scoped
 * backstop for exactly the two miscounted phrasings the Owner flagged — a minimal
 * substring swap, not a rewrite of the whole sentence.
 */
const BELLA_VITA_MISCOUNT_RE =
  /\b(?:2|two|dalawang)\s+(?:Bella\s+Vita\s+(?:properties|houses|listings)|in\s+the\s+Bella\s+Vita\s+subdivision)\b/gi;

export function fixBellaVitaMiscount(text: string): string {
  return text.replace(BELLA_VITA_MISCOUNT_RE, "listings in the Bella Vita subdivision");
}

// ── "5 listings" wording guard ───────────────────────────────────────────────

/**
 * Owner rule (Cedric, 2026-10-23 — DEC-029 addendum): the full set of units is always
 * "5 listings", in English and Tagalog/Batangueño alike — never "5 properties"/"five
 * properties". Independent backstop for the `PROPERTY_OVERVIEW_RULE` instruction in
 * system-prompt.ts. Only the number stays as the model wrote it (digit or spelled-out
 * word) — just "properties" swaps for "listings", case preserved.
 */
const FIVE_PROPERTIES_RE = /\b(5|five)(\s+)(properties)\b/gi;

export function fixFivePropertiesWording(text: string): string {
  return text.replace(FIVE_PROPERTIES_RE, (_match, num: string, space: string, propertiesWord: string) => {
    return `${num}${space}${capitalizeLike(propertiesWord, "listings")}`;
  });
}

// ── "Titigingan" typo guard ──────────────────────────────────────────────────

/**
 * Owner incident (Cedric, 2026-10-23 — DEC-029 addendum): Haven said "titigingan" — a typo
 * of "titingnan" (will look at/check) that isn't in any of this prompt's own Tagalog/
 * Batangueño text, so it's a model-generated misspelling. Independent backstop for the
 * `TITINGNAN_SPELLING_RULE` instruction in system-prompt.ts.
 */
const TITIGINGAN_RE = /\btitigingan\b/gi;

export function fixTitiginganTypo(text: string): string {
  return text.replace(TITIGINGAN_RE, (match) => capitalizeLike(match, "titingnan"));
}

// ── "Umabot sa N guests" capacity-phrasing guard ─────────────────────────────

/**
 * Owner incident (Cedric, 2026-10-23 — DEC-029 addendum): Haven said "umabot sa 10 guests"/
 * "umabot ng 10 tao" when stating a listing's maximum capacity — "umabot" means "to reach/
 * arrive at", so it misreads as how many guests have arrived rather than how many the
 * listing can hold. Correct phrasing is "kasya hanggang N tao" (fits up to N people).
 * Independent backstop for the `MAX_GUESTS_PHRASING_RULE` instruction in system-prompt.ts.
 */
const UMABOT_GUESTS_RE = /\bumabot\s+(?:sa|ng)\s+(\d+)\s+(?:guests?|tao)\b/gi;

export function fixUmabotGuestsPhrasing(text: string): string {
  return text.replace(UMABOT_GUESTS_RE, (match, num: string) => capitalizeLike(match, `kasya hanggang ${num} tao`));
}

// ── "Libre" availability-wording guard ──────────────────────────────────────

/**
 * Owner incident (2026-11-13): Haven said "Libre ang Cozy 1BR Haven para sa Sabado..." when
 * stating a listing IS available for the requested dates — "libre" means "free of charge",
 * not "available"/"vacant", so it reads as a pricing claim rather than an availability one.
 * The correct word is "bakante" (Tagalog/Batangueño) — see the few-shot block in
 * system-prompt.ts, which already always uses "bakante" for this. Scoped to a sentence that
 * already sounds like an availability statement (near "para sa", a check-in/check-out/date
 * word, or "available"/"bakante"/"vacant" itself) so an unrelated, legitimate "libre" (e.g.
 * "libre ang parking") is left untouched.
 */
const LIBRE_AVAILABILITY_RE =
  /\blibre\b(?=[^.!?\n]{0,80}\b(?:para\s+sa|check-?in|check-?out|gabi|petsa|available|bakante|vacant)\b)/gi;

export function fixLibreAvailabilityWording(text: string): string {
  return text.replace(LIBRE_AVAILABILITY_RE, (match) => capitalizeLike(match, "bakante"));
}

// ── Guaranteed capacity sentence (deterministic backstop) ───────────────────

/**
 * Owner incident (2026-11-13): even with `buildCapacityQuestionContextNote`
 * (property-resolver.ts) handing the model the exact `maxGuests` for a uniquely-resolved
 * listing and instructing it not to skip the capacity half of a compound question, the model
 * still sometimes answered only the availability half and dropped the capacity question
 * entirely — a prompt instruction alone wasn't reliable enough. This deterministic backstop
 * guarantees the sentence is present regardless of what the model wrote: `applies` is
 * computed in chat-service.ts from the same `isCapacityQuestion`/unique-resolution check the
 * context note uses, so this only ever fires when a capacity question was actually asked
 * about an already-resolved listing.
 */
function capacityAlreadyStated(text: string, maxGuests: number): boolean {
  const n = String(maxGuests);
  const re = new RegExp(
    `kasya\\s+hanggang\\s+${n}\\b|hanggang\\s+${n}\\s+tao\\b|sleeps?\\s+up\\s+to\\s+${n}\\b|` +
      `fits?\\s+up\\s+to\\s+${n}\\b|max(?:imum)?\\D{0,12}${n}\\b|\\b${n}\\s+(?:guests?|tao|katao|pax)\\s+max\\b`,
    "i"
  );
  return re.test(text);
}

export function ensureCapacityStated(
  text: string,
  applies: boolean,
  listingLabel: string,
  maxGuests: number,
  isEnglish: boolean
): string {
  if (!applies || !maxGuests) return text;
  if (capacityAlreadyStated(text, maxGuests)) return text;
  const sentence = isEnglish
    ? `${listingLabel} sleeps up to ${maxGuests}.`
    : `Kasya hanggang ${maxGuests} tao ang ${listingLabel}.`;
  return `${sentence}\n\n${text}`;
}

// ── Single-date default: ask guest count only, never stay length too ───────

/**
 * Owner incident (2026-11-13): asked "Tinitingnan ko muna kung available kami sa Disyembre
 * 12! Pero kailangan ko munang malaman: ilan po kayo, at gaano katagal ng stay ninyo?" — a
 * bare single date ("Disyembre 12") already defaults to exactly 1 night
 * (`resolveDates`'s `singleDateDefault`, see dates.ts and `SINGLE_DATE_NIGHT_RULE` in
 * system-prompt.ts), so asking how long the stay is contradicts the resolver's own default
 * and must never be asked in the same turn — only the still-unknown guest count should be
 * asked. `ensureSingleNightNudge` already states the 1-night default and invites more
 * nights; this backstop only ever fires when `applies` (the same `singleDateDefault` flag)
 * is true, and re-adds a bare guest-count question if dropping the compound question
 * happened to remove it too.
 */
const STAY_LENGTH_QUESTION_RE =
  /\bgaano\s+katagal\b[^?!.\n]*\b(?:stay|titigil|titira)\b[^?!.\n]*|\bhow\s+long\s+(?:will\s+you\s+stay|are\s+you\s+staying|is\s+your\s+stay)\b[^?!.\n]*/i;

const GUEST_COUNT_ASK_RE =
  /\bilan\s+(?:po\s+)?(?:ga\s+)?kayo(?:ng)?\b|\bilang\s+(?:tao|bisita|katao|guests?)\b|\bhow\s+many\s+guests?\b/i;

const GUEST_COUNT_ONLY_ASK = {
  en: "How many guests?",
  tl: "Ilan po kayong bisita?",
  btg: "Ilan ga kayo?",
} as const;

export function dropStayLengthQuestionWhenSingleDate(
  text: string,
  applies: boolean,
  lang: HavenLang,
  isEnglish: boolean
): string {
  if (!applies) return text;
  if (!STAY_LENGTH_QUESTION_RE.test(text)) return text;
  const dropped = tidyAfterSentenceDrop(replaceMatchingSentences(text, STAY_LENGTH_QUESTION_RE, ""));
  if (GUEST_COUNT_ASK_RE.test(dropped)) return dropped;
  const ask = lang === "btg" ? GUEST_COUNT_ONLY_ASK.btg : isEnglish ? GUEST_COUNT_ONLY_ASK.en : GUEST_COUNT_ONLY_ASK.tl;
  return dropped.length > 0 ? `${dropped}\n\n${ask}` : ask;
}

// ── Guaranteed date acknowledgement for a date-only availability question ──

/**
 * Owner incident (2026-11-13): "May bakante po ba sa 28 ng Nobyembre?" — a date-only
 * availability question with no guest count yet — got a reply that dropped the already-
 * resolved date entirely: "Tinitingnan ko muna kung aling property ang gusto ninyo!"
 * followed by the full listings overview (every property, base rate). The pre-resolved
 * date context note (`dateContextNote`, chat-service.ts) already handed the model the
 * exact range; a near-identical case the model got right ("2 adults, 28 Nov") always had a
 * guest count attached, so a prompt instruction alone isn't reliable enough here either
 * (same "prompt alone isn't trustworthy" precedent as `ensureCapacityStated`). `applies` is
 * true only when a date WAS resolved pre-call, no guest count is known yet, no single
 * property is already uniquely identified, and the message reads as an availability
 * question (`isAvailabilityQuestion`, property-resolver.ts) — see chat-service.ts. A no-op
 * when the reply already states the resolved stayLabel verbatim (as the Dec-12 case did —
 * that reply's bug was wording, not a dropped date; see `fixGuestCountFillerPhrasing`/
 * `fixInformalDatingMo` for that one).
 */
export function ensureDateAcknowledgedBeforeGuestCount(
  text: string,
  applies: boolean,
  stayLabel: StayLabel | null,
  lang: HavenLang,
  isEnglish: boolean
): string {
  if (!applies || !stayLabel) return text;
  const label = isEnglish ? stayLabel.en : stayLabel.tl;
  if (text.includes(label)) return text;
  const ask = lang === "btg" ? GUEST_COUNT_ONLY_ASK.btg : isEnglish ? GUEST_COUNT_ONLY_ASK.en : GUEST_COUNT_ONLY_ASK.tl;
  return isEnglish
    ? `Let me check ${label} — ${ask}`
    : `Tingnan ko ang bakante para sa ${label} — ${ask}`;
}

// ── English-mode guard: no stray Tagalog words ──────────────────────────────

/** Common Tagalog function words — their presence in the guest's own message means the
 * conversation isn't really in English, even under `lang: "auto"`. */
const TAGALOG_MARKER_WORDS =
  /\b(?:ba|po|ng|mga|ang|ko|sa|ito|hindi|oo|salamat|kayo|tayo|natin|kami|siya|paano|magkano|pwede|gusto|opo|kumusta)\b/i;

/** True when Haven should reply English-only this turn: explicit `en`, or `auto` with an
 * English-looking guest message (no detectable Tagalog marker word). */
export function isEnglishContext(lang: HavenLang, guestMessages: string): boolean {
  if (lang === "en") return true;
  if (lang !== "auto") return false;
  return guestMessages.trim().length > 0 && !TAGALOG_MARKER_WORDS.test(guestMessages);
}

/** word -> English replacement, or "" to drop the word entirely (e.g. "po"). */
const TAGALOG_WORDS_IN_ENGLISH: Record<string, string> = {
  grupo: "group",
  kabayan: "friend",
  kaibigan: "friend",
  bakante: "available",
  po: "",
};

/**
 * Owner incident (2026-11-13): an explicit `lang: "en"` reply still said "Provisional lang
 * ito, kukumpirmahin sa checkout." — the Tagalog standard caveat (`PROVISIONAL_CAVEAT_TL`)
 * verbatim — instead of the English one. The model is told which caveat goes with which
 * language (system-prompt.ts), but mixed them up live; this is the independent backstop,
 * a literal swap for the exact Tagalog caveat text whenever the reply is in English.
 */
const PROVISIONAL_CAVEAT_TL_RE = /provisional\s+lang\s+ito,?\s*kukumpirmahin\s+sa\s+checkout\.?/gi;

/**
 * Backstop for English mode: strips a small set of Tagalog words the model sometimes
 * leaks into an otherwise-English reply (see `isEnglishContext`), independent of the
 * system prompt's own "reply in English" instruction. Same incident as above: "bakante"
 * (availability) leaked into an English reply ("Here's what's bakante for...").
 */
export function stripTagalogWordsInEnglish(text: string): string {
  let out = text.replace(PROVISIONAL_CAVEAT_TL_RE, PROVISIONAL_CAVEAT_EN);
  for (const [word, replacement] of Object.entries(TAGALOG_WORDS_IN_ENGLISH)) {
    out = out.replace(new RegExp(`\\b${word}\\b`, "gi"), (match) => (replacement ? capitalizeLike(match, replacement) : ""));
  }
  return cleanupStrippedPunctuation(out);
}

// ── Resolved-dates-stated guard ──────────────────────────────────────────────

/**
 * The first checkIn/checkOut pair this turn's tools resolved or were called with —
 * `resolve_dates`' own result, or any other tool's input (check_availability, get_quote,
 * find_stay, check_early_late all take explicit YYYY-MM-DD dates).
 */
export function firstResolvedDateRange(exchanges: ToolExchange[]): { checkIn: string; checkOut: string } | null {
  for (const { result } of exchanges) {
    const r = asRecord(result);
    if (typeof r.checkIn === "string" && typeof r.checkOut === "string") return { checkIn: r.checkIn, checkOut: r.checkOut };
  }
  for (const { input } of exchanges) {
    const i = asRecord(input);
    if (typeof i.checkIn === "string" && typeof i.checkOut === "string") return { checkIn: i.checkIn, checkOut: i.checkOut };
  }
  return null;
}

function weekdayMonthDay(d: Date): string {
  return d.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });
}

function monthDay(d: Date): string {
  return d.toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric" });
}

/** "Saturday, November 14 → Sunday, November 15, 2026" — the explicit date line English
 * replies must carry whenever dates were resolved this turn (see `ensureDatesStated`). */
export function formatDateRangeArrow(checkIn: string, checkOut: string): string {
  const ci = toUtcMidnight(checkIn);
  const co = toUtcMidnight(checkOut);
  return `${weekdayMonthDay(ci)} → ${weekdayMonthDay(co)}, ${co.getUTCFullYear()}`;
}

/**
 * English replies must always state the resolved dates explicitly (system-prompt.ts
 * already instructs this; this is the independent backstop). If this turn resolved a
 * date range and the reply doesn't already mention it, prepend a "For <range>:" line
 * rather than leaving the dates implicit. `isEnglish` is the same English-context test
 * `stripTagalogWordsInEnglish` is gated on (`isEnglishContext`) — explicit `en`, or `auto`
 * with an English-looking guest message.
 *
 * `stayLabel` is checked FIRST (and takes precedence): the model is told to copy it
 * verbatim, which uses abbreviated month names ("Nov 19"), so a check for only the full
 * month name ("November 19") missed it — the doubled-header regression, where a reply
 * already reading "Thu, Nov 19 → Sat, Nov 21, 2026 (check-out) · 2 nights" still got "For
 * Thursday, November 19 → Saturday, November 21, 2026:" prepended on top. The full-month
 * check below stays as a fallback for a correct range the model composed in its own words
 * rather than copying stayLabel.
 */
export function ensureDatesStated(
  text: string,
  resolved: { checkIn: string; checkOut: string } | null,
  stayLabel: StayLabel | null,
  isEnglish: boolean
): string {
  if (!resolved || !isEnglish) return text;
  if (stayLabel && text.includes(stayLabel.en)) return text;
  const ci = toUtcMidnight(resolved.checkIn);
  if (isNaN(ci.getTime()) || text.toLowerCase().includes(monthDay(ci).toLowerCase())) return text;
  return `For ${formatDateRangeArrow(resolved.checkIn, resolved.checkOut)}:\n\n${text}`;
}

// ── Stay-range end-date guard (DEC-029: end date must be check-out, never the last night) ──

const EN_MONTH_FULL_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const EN_WEEKDAY_FULL_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const DATE_MENTION_SOURCE = String.raw`(?:(?:${EN_WEEKDAY_FULL_NAMES.join("|")}),?\s+)?(${EN_MONTH_FULL_NAMES.join(
  "|"
)})\s+(\d{1,2})(?:,\s*(\d{4}))?`;
const RANGE_SEP_SOURCE = String.raw`(?:→|-|–|\bto\b|\bhanggang\b)`;
const NIGHT_SUFFIX_SOURCE = String.raw`(?:\s*\(\s*\d+\s*(?:nights?|gabi)\s*\))?`;

/** Two English-worded date mentions joined by a range separator, with an optional trailing
 * "(N nights/gabi)" note absorbed into the match so it's replaced along with the range. */
const STAY_RANGE_RE = new RegExp(
  `${DATE_MENTION_SOURCE}\\s*${RANGE_SEP_SOURCE}\\s*${DATE_MENTION_SOURCE}${NIGHT_SUFFIX_SOURCE}`,
  "gi"
);

/**
 * Independent backstop for the live bug: Haven stated a Thu check-in/Sat check-out,
 * 2-night stay as "Thursday, November 19 hanggang Friday, November 20, 2026 (2 nights)" —
 * reading the LAST NIGHT (Friday) as the range's end instead of the check-out date
 * (Saturday). Whatever date-range text the model composed itself, if its end-date mention
 * matches this turn's resolved/quoted stay's last occupied night (checkOut − 1) AND its
 * start-date mention matches that stay's checkIn, the whole matched range (plus any
 * trailing night-count note) is replaced with the correct `stayLabel` — never just the
 * end date, so no dangling "(2 nights)" is left paired with the wrong end date. A per-night
 * breakdown line (one date, no range separator) never matches this pattern, so it's
 * untouched. English month/weekday words only — the only form the live bug ever produced,
 * including inside an otherwise Tagalog/Batangueño reply.
 */
export function fixStayRangeEndDate(
  text: string,
  resolved: { checkIn: string; checkOut: string } | null,
  stayLabel: StayLabel | null,
  isEnglish: boolean
): string {
  if (!resolved || !stayLabel) return text;
  const checkIn = toUtcMidnight(resolved.checkIn);
  const checkOut = toUtcMidnight(resolved.checkOut);
  if (isNaN(checkIn.getTime()) || isNaN(checkOut.getTime())) return text;
  const lastNight = addUtcDays(checkOut, -1);
  const label = isEnglish ? stayLabel.en : stayLabel.tl;

  return text.replace(
    STAY_RANGE_RE,
    (match: string, startMonth: string, startDay: string, startYear: string | undefined, endMonth: string, endDay: string, endYear: string | undefined) => {
      const startMonthIdx = EN_MONTH_FULL_NAMES.indexOf(startMonth);
      const endMonthIdx = EN_MONTH_FULL_NAMES.indexOf(endMonth);

      const startMatches =
        startMonthIdx === checkIn.getUTCMonth() &&
        Number(startDay) === checkIn.getUTCDate() &&
        (!startYear || Number(startYear) === checkIn.getUTCFullYear());
      const endMatches =
        endMonthIdx === lastNight.getUTCMonth() &&
        Number(endDay) === lastNight.getUTCDate() &&
        (!endYear || Number(endYear) === lastNight.getUTCFullYear());

      return startMatches && endMatches ? label : match;
    }
  );
}

// ── Date/nights re-confirmation guard (Owner rule, Cedric 2026-10-16) ──────────

/**
 * Industry standard: a range like "Nov 19 to 21", "Nov 19-21", or "Nobyembre 19 hanggang
 * 21" always means check-in the FIRST date, check-out the SECOND (nights = the
 * difference) — Haven must never re-question that once the server has already resolved a
 * range this turn. Live bug (dev, pre-#86): guest said "Nobyembre 19 hanggang 21, 4 kami"
 * and Haven asked whether that meant 1 night (Nov 19–20) or 2 nights (Nov 19–21) —
 * contradicting the range it had just correctly parsed. Each alternative below targets
 * one phrasing of that same mistake, in English or Tagalog/Batangueño. The "did you mean"
 * alternative is scoped to a sentence that ALSO mentions nights/dates, so it never
 * clobbers property-resolver.ts's own (legitimate) "Did you mean <property>?" question.
 */
const DATE_RECONFIRMATION_RE = new RegExp(
  [
    String.raw`\bjust to confirm\b`,
    String.raw`\bis that\s+\d+\s+nights?\s+or\s+\d+\b`,
    String.raw`\bdo you want\s+\d+\s+nights?\b`,
    String.raw`(?=.*\bdid you mean\b)(?=.*\b(?:nights?|dates?|check-?in|check-?out)\b)`,
    String.raw`\btotoo\s+(?:ba|ga)\s+na\s+isang\s+gabi\b`,
    String.raw`\bisang\s+gabi\s+lang\s+(?:ba|ga)\b`,
    String.raw`\bilang\s+gabi\b`,
    String.raw`\bsigurado\s+(?:ba|ga)\s+kayo\b`,
    String.raw`\b[a-z]+\.?\s+\d{1,2}\s*(?:[–-]|hanggang)\s*\d{1,2}\s+o\s+[a-z]+\.?\s+\d{1,2}\s*(?:[–-]|hanggang)\s*\d{1,2}\b`,
    // Single-date-default re-confirmation (Owner rule, 2026-10-19): "kung 1 night lang po,
    // check-in sabado at check-out linggo, tama ba?" — the live bad reply's closing
    // question, re-questioning the 1-night default resolveDates already applied.
    String.raw`\bkung\s+\d+\s+nights?\s+lang\b`,
    String.raw`\b\d+\s+nights?\s+ba\b`,
    String.raw`\bcheck-?in\s+.+\s+at\s+check-?out\s+.+\btama\s+(?:ba|ga)\b`,
  ].join("|"),
  "i"
);

/**
 * Drops any sentence/bullet line re-questioning the guest's nights or dates, whenever a
 * date range was already resolved this turn (a `resolve_dates`/tool result, or the
 * pre-resolved date context note — see chat-service.ts). If dropping leaves the reply
 * completely empty (the live bug's reply was ENTIRELY this kind of question), restate the
 * resolved stayLabel with a booking nudge instead of sending a blank message.
 */
export function dropDateReconfirmationQuestions(
  text: string,
  datesResolvedThisTurn: boolean,
  stayLabel: StayLabel | null,
  isEnglish: boolean
): string {
  if (!datesResolvedThisTurn) return text;
  const dropped = tidyAfterSentenceDrop(replaceMatchingSentences(text, DATE_RECONFIRMATION_RE, ""));
  if (dropped.length > 0 || !stayLabel) return dropped;
  const label = isEnglish ? stayLabel.en : stayLabel.tl;
  return isEnglish ? `${label} — want me to help you book it?` : `${label} — gusto n'yo na bang i-book?`;
}

// ── "What year" guard ────────────────────────────────────────────────────────

/**
 * Haven must never ask a guest what year they mean — a detected date phrase always
 * resolves to the next upcoming occurrence (see dates.ts), so the question never needed
 * answering in the first place. Independent backstop for the same instruction in
 * system-prompt.ts and the per-turn date/today context notes (chat-service.ts). Live bug
 * (2026-10-19): "10/24 ba yan ng taong ito, o next year? ... Oktubre 24, 2024 ba, o 2025
 * na?" — both the generic "which year" question AND two explicit past years offered as
 * options.
 */
const WHAT_YEAR_RE = new RegExp(
  [
    String.raw`\bwhat\s+year\b`,
    String.raw`\bwhich\s+year\b`,
    String.raw`\banong\s+taon\b`,
    String.raw`\banong\s+year\b`,
    String.raw`\bthis\s+year\s+or\s+next\b`,
    // "...ng taong ito, o next year?" — both phrases anywhere in the same sentence.
    String.raw`(?=.*\btaong\s+ito\b)(?=.*\bnext\s+year\b)`,
  ].join("|"),
  "i"
);

/** Every calendar year from `currentYear - 50` up to (not including) `currentYear`, as a
 * regex alternation — the dynamic half of the backstop below: ANY literal past year
 * mentioned in a booking context (e.g. "2024 ba, o 2025 na?") gets its whole sentence
 * dropped, whatever words surround it, without hardcoding specific years. */
function pastYearPattern(currentYear: number): RegExp {
  const years: number[] = [];
  for (let y = currentYear - 50; y < currentYear; y++) years.push(y);
  return new RegExp(`\\b(?:${years.join("|")})\\b`);
}

/**
 * `currentYear` is optional so existing callers that only need the static "which year"
 * guard keep working unchanged; chat-service.ts passes `manilaYear(now)` to also catch a
 * past year the model stated literally (see `pastYearPattern` above).
 */
export function dropWhatYearQuestions(text: string, currentYear?: number): string {
  const re = currentYear
    ? new RegExp(`${WHAT_YEAR_RE.source}|${pastYearPattern(currentYear).source}`, "i")
    : WHAT_YEAR_RE;
  return tidyAfterSentenceDrop(replaceMatchingSentences(text, re, ""));
}

// ── Single-date-default "add more nights" nudge (Owner rule, 2026-10-19) ───────

const SINGLE_NIGHT_NUDGE = {
  en: "Want to add more nights? Just tell me.",
  tl: "Pwede pong dagdagan ang gabi — sabihin n'yo lang.",
  btg: "Pwede ga dagdagan ang gabi? Sabihin n'yo lang.",
} as const;

/**
 * When the guest gave only a single date with no check-out of their own ("10/24", "this
 * coming Saturday" — `resolveDates`' `singleDateDefault: true`, see dates.ts), Haven quotes
 * the resolver's 1-night default and invites the guest to extend it, rather than asking
 * them to confirm 1 night is correct (that confirmation question is dropped separately by
 * `dropDateReconfirmationQuestions`). A no-op when `applies` is false, or the nudge (in the
 * reply's own language) is already present.
 */
export function ensureSingleNightNudge(text: string, applies: boolean, lang: HavenLang, isEnglish: boolean): string {
  if (!applies) return text;
  const nudge = lang === "btg" ? SINGLE_NIGHT_NUDGE.btg : isEnglish ? SINGLE_NIGHT_NUDGE.en : SINGLE_NIGHT_NUDGE.tl;
  if (text.includes(nudge)) return text;
  return `${text}\n\n${nudge}`;
}
