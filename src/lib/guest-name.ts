/**
 * GuestStay guest-name normalizer (DEC-052). Pure string functions, no Prisma, no I/O — same
 * testing posture as guest-stay.ts. Used by every GuestStay write path that stores a guest
 * name (HIL booking sync, Airbnb email extraction, admin edit/create forms, the payroll
 * backfill route) so a stored name is always proper-cased, free of invisible/bidi control
 * characters, and free of a trailing pronoun parenthetical — regardless of how the raw value
 * arrived.
 *
 * `splitGuestName` (the first/last split convention used across the registry) lives here so
 * both this module and guest-stay.ts can use it without a circular import; guest-stay.ts
 * re-exports it for backward compatibility with existing call sites.
 */

// ── Invisible / bidi control characters + whitespace collapsing (rule 1) ───────
//
// U+200B–U+200F (zero-width space/non-joiner/joiner/LRM/RLM), U+202A–U+202E (bidi embedding/
// override controls), U+2060 (word joiner), U+2066–U+2069 (bidi isolates — the U+2068/U+2069
// pair wrapping the "Jesh (She/Her)" stored name is in this range), U+FEFF (BOM/zero-width
// no-break space). JS's `\s` already matches U+00A0 (NBSP) and other Unicode space separators
// per the ECMAScript WhiteSpace production, so a plain `\s+` collapse handles those too.
const INVISIBLE_CHARS_RE = /[​-‏‪-‮⁠⁦-⁩﻿]/g;

function stripInvisibleAndCollapseWhitespace(input: string): string {
  return input.replace(INVISIBLE_CHARS_RE, "").replace(/\s+/g, " ").trim();
}

// ── Trailing pronoun parenthetical (rule 2) ─────────────────────────────────
//
// Only a TRAILING parenthetical whose content is two or more slash-separated pronoun words
// is stripped — e.g. "(She/Her)", "(he/him)", "(they/them)", "(she/they)". A single word in
// parens ("(Jr)") or a non-trailing parenthetical is never touched; requiring a slash keeps
// this specific to pronoun declarations rather than any arbitrary aside.
const PRONOUN_WORDS = new Set([
  "he", "him", "his", "she", "her", "hers", "they", "them", "their", "theirs", "it", "its",
]);
const TRAILING_PARENTHETICAL_RE = /\s*\(([^()]+)\)\s*$/;

function stripTrailingPronounParenthetical(input: string): string {
  const match = TRAILING_PARENTHETICAL_RE.exec(input);
  if (!match) return input;
  const parts = match[1].split("/").map((p) => p.trim().toLocaleLowerCase());
  if (parts.length < 2 || !parts.every((p) => PRONOUN_WORDS.has(p))) return input;
  return input.slice(0, match.index).trimEnd();
}

// ── Word-level casing rules (3–7) ────────────────────────────────────────────

/** Filipino particles (rule 5) — always capitalized regardless of word position. "De La" is
 *  handled as its two constituent tokens, "de" and "la", since each is matched independently. */
const PARTICLES = new Set(["de", "dela", "del", "delos", "la", "sta", "sta.", "sto", "sto."]);

/** Connectors (rule 6) — lowercase only when NOT the first word of the name. */
const CONNECTORS = new Set(["et", "and", "y"]);

/** A single initial, with or without a trailing period (rule 7) — "A" or "A.". */
const INITIAL_RE = /^[A-Za-z]\.?$/;

/** Hyphen/apostrophe delimiters (rule 4) — both ASCII and curly apostrophes. */
const SUBPART_DELIM_RE = /([-'’])/;

function capitalizeSimple(word: string): string {
  const lower = word.toLocaleLowerCase();
  if (!lower) return lower;
  return lower.charAt(0).toLocaleUpperCase() + lower.slice(1);
}

function capitalizeWithSubparts(word: string): string {
  return word
    .split(SUBPART_DELIM_RE)
    .map((token) => (token === "-" || token === "'" || token === "’" ? token : capitalizeSimple(token)))
    .join("");
}

function normalizeWord(word: string, isFirstWord: boolean): string {
  if (!word) return word;
  const lower = word.toLocaleLowerCase();
  if (PARTICLES.has(lower)) return capitalizeSimple(word);
  if (!isFirstWord && CONNECTORS.has(lower)) return lower;
  if (INITIAL_RE.test(word)) {
    const letter = word.charAt(0).toLocaleUpperCase();
    return word.length === 2 ? `${letter}.` : letter;
  }
  if (SUBPART_DELIM_RE.test(word)) return capitalizeWithSubparts(word);
  return capitalizeSimple(word);
}

/**
 * Normalizes one guest name string per DEC-052: strips invisible/bidi control characters,
 * collapses whitespace, removes a trailing pronoun parenthetical, then proper-cases every
 * word (Unicode-aware, hyphen/apostrophe-aware, with Filipino particles capitalized and
 * connectors lowercased when not the first word; a single initial keeps its case and period).
 * Idempotent — normalizing an already-normalized name returns it unchanged. Returns `null`
 * for `null`/`undefined`/empty/whitespace-or-invisible-only input.
 */
export function normalizeGuestName(name: string | null | undefined): string | null {
  if (name == null) return null;
  let s = stripInvisibleAndCollapseWhitespace(name);
  if (!s) return null;
  s = stripTrailingPronounParenthetical(s).trim();
  if (!s) return null;
  const words = s.split(" ").filter(Boolean);
  if (words.length === 0) return null;
  return words.map((w, i) => normalizeWord(w, i === 0)).join(" ");
}

/**
 * True when a name is `null`/`undefined`, empty, or contains only whitespace/invisible
 * characters once normalized — the single definition of "no name on file" (DEC-053), used
 * everywhere a write path decides whether a name field is blank enough to fill. Before this,
 * call sites each wrote their own `=== null || === ""` check, which treats a
 * whitespace/invisible-only value (e.g. a lone U+200B) as "already has a name" and silently
 * skips filling it.
 */
export function isBlankGuestName(name: string | null | undefined): boolean {
  return normalizeGuestName(name) === null;
}

/**
 * Splits "Jane Doe" into { first: "Jane", last: "Doe" }; a single word has no last name. The
 * registry-wide convention: the LAST whitespace-separated token is the last name, everything
 * before it is the first name. Moved here (from guest-stay.ts) so this module can re-split a
 * normalized full name without a circular import; guest-stay.ts re-exports this unchanged.
 */
export function splitGuestName(guestName: string): { first: string | null; last: string | null } {
  const trimmed = guestName.trim().replace(/\s+/g, " ");
  if (!trimmed) return { first: null, last: null };
  const parts = trimmed.split(" ");
  if (parts.length === 1) return { first: parts[0], last: null };
  return { first: parts.slice(0, -1).join(" "), last: parts[parts.length - 1] };
}

/**
 * Normalizes a first/last name PAIR together. When both are present, joins them, normalizes
 * the single full-name string (so a particle/connector at the first/last boundary — e.g. a
 * last name field holding just a single initial, "A." — is handled by the same word-level
 * rules as any other position), then re-splits with {@link splitGuestName}. When only one side
 * is present, normalizes that side alone rather than joining — joining a lone last name with
 * nothing would otherwise relocate it into the first-name slot via the split convention above.
 */
export function normalizeGuestNamePair(
  firstName: string | null | undefined,
  lastName: string | null | undefined
): { firstName: string | null; lastName: string | null } {
  const hasFirst = firstName != null && stripInvisibleAndCollapseWhitespace(firstName) !== "";
  const hasLast = lastName != null && stripInvisibleAndCollapseWhitespace(lastName) !== "";

  if (hasFirst && hasLast) {
    const normalized = normalizeGuestName(`${firstName} ${lastName}`);
    if (normalized === null) return { firstName: null, lastName: null };
    const { first, last } = splitGuestName(normalized);
    return { firstName: first, lastName: last };
  }
  if (hasFirst) return { firstName: normalizeGuestName(firstName), lastName: null };
  if (hasLast) return { firstName: null, lastName: normalizeGuestName(lastName) };
  return { firstName: null, lastName: null };
}
