/**
 * Provider-neutral inbound Airbnb-email webhook — cryptographic DKIM verification
 * (RFC 6376), using only Node's built-in `crypto`/`dns` modules — no new dependency.
 *
 * WHY THIS EXISTS (see the webhook route's own header comment for the full trust-model
 * writeup): the webhook's shared secret (Bearer/HMAC, `src/lib/airbnb-webhook-auth.ts`)
 * proves the HTTP request came from whoever holds that secret — it says nothing about
 * whether the email BYTES inside the request actually originated from Airbnb. A header
 * like `Authentication-Results` or `DKIM-Signature: d=` found inside an arbitrary raw
 * MIME blob is just text the sender of that blob chose to include — it must never be
 * trusted at face value (unlike the existing IMAP cron's `airbnb-email-auth.ts`, which
 * trusts `Authentication-Results` only because it was added by Cedric's OWN mailbox
 * provider upon receiving the message, a hop this webhook has no equivalent of yet).
 * This module instead cryptographically verifies the original Airbnb DKIM signature
 * against Airbnb's own DNS-published public key, so the verdict depends on Airbnb's
 * private key, not on any text the message itself or an intermediate hop claims.
 *
 * Scope, deliberately narrow and fail-closed:
 *  - Only `a=rsa-sha256` signatures are accepted (`rsa-sha1` is deprecated/weak and
 *    rejected outright — a stricter posture than RFC 6376 requires, reasonable at MVP).
 *  - All four standard canonicalization combinations are implemented (`simple/simple`,
 *    `simple/relaxed`, `relaxed/simple`, `relaxed/relaxed`) — we don't know in advance
 *    which one a chosen inbound provider (or Airbnb itself) will use. Per RFC 6376 §3.5,
 *    an omitted `c=` tag defaults to `simple/simple`; a `c=` with only one value (no `/`)
 *    sets the header algorithm and defaults the BODY side to `simple` (NOT `relaxed` —
 *    a common mistake). Anything else (unknown algorithm name, more than two values) is
 *    unsupported and treated as unverifiable, not forged.
 *  - A signature carrying `l=` (body length limit) is rejected outright — it is valid
 *    DKIM but is also a known vector for appending unsigned attacker content after the
 *    signed prefix, and this module has no legitimate reason to need it.
 *  - The signed header set (`h=`) MUST cover `From`, `Subject`, and `Date` — the fields
 *    this webhook actually uses to classify/process the message and order it against
 *    other mail — unconditionally (all three must exist and be signed at least once).
 *    `Message-ID` is deliberately NOT required to be covered: a real sample of Airbnb's
 *    actual production DKIM signatures (`d=automated.airbnb.com` / `d=express.airbnb.com`,
 *    relayed via SendGrid) signs `content-type:date:from:mime-version:subject:(reply-to:)
 *    to:cc:content-type:date:from:subject:to` — Message-ID is never in `h=` at all. Since
 *    this module never trusts Message-ID for anything security-relevant (the webhook's
 *    dedupe identity is derived from the signature itself, see `dedupeKey` below — NEVER
 *    from Message-ID), requiring it to be signed would reject genuine Airbnb mail for no
 *    safety benefit.
 *  - **Header-coverage duplicate guard, generalized beyond "at most one instance."** For
 *    `From`/`Subject`/`Date`, every occurrence of the header actually present in the
 *    message must be consumed by some entry in `h=` (RFC 6376 §3.5's bottom-up rule: the
 *    Nth occurrence of a name in `h=` consumes the next not-yet-used instance from the
 *    bottom). A message may legitimately carry the SAME header twice with the SAME value
 *    (the real Airbnb/SendGrid sample above signs `date`/`from`/`subject` each twice,
 *    because the relaying hop duplicates them) as long as `h=` lists that name at least
 *    as many times as it appears — every instance is then part of the signed hash. What
 *    is rejected is a SURPLUS unsigned instance (message count > signed count) — the
 *    classic DKIM "header injection via duplicate header" hole, where a mail-parsing
 *    library and the DKIM verifier could each pick a different occurrence of a header if
 *    an extra, unsigned one were allowed to exist. `Message-ID` is exempt from this guard
 *    too, for the same reason it's exempt from the coverage requirement above.
 *  - The verified signature's `d=` domain must align to an accepted domain (default
 *    `airbnb.com`, see `isAlignedDomain`), AND the message's own `From:` address must
 *    (a) be an Airbnb domain per the shared `isAirbnbDomain()` rule in
 *    `airbnb-email-auth.ts` (this repo's ONLY definition of "is this an Airbnb domain" —
 *    `airbnb.com` or a subdomain; Airbnb is known to also send from localized ccTLD
 *    domains such as `airbnb.co.uk`/`airbnb.com.ph` in the wild, but no real sample using
 *    one has been observed in this repo, so none is special-cased here — see that
 *    module's doc comment) and (b) be organizationally aligned with the signature's own
 *    `d=` domain (same domain, or one a subdomain of the other) — otherwise a signature
 *    genuinely issued by SOME airbnb.com subdomain for a message whose visible `From:`
 *    claims an unrelated airbnb.com subdomain would still pass, which defeats the point
 *    of checking `From:` at all.
 *  - Exactly one of possibly several `DKIM-Signature` headers needs to verify AND align
 *    to an accepted domain for the message to be trusted.
 *  - Any PERMANENT failure mode (missing signature, unsupported algorithm/
 *    canonicalization, body hash mismatch, revoked/absent key, signature mismatch,
 *    duplicate header, missing header coverage, From/domain misalignment) returns
 *    `verified: false` with `temporaryDnsFailure` unset — never throws past this module.
 *    A TRANSIENT DNS failure (timeout, SERVFAIL, connection refused, etc. — see
 *    `isTransientDnsError`) is distinguished via `temporaryDnsFailure: true` so the
 *    caller (the webhook route) can respond `503` without recording anything, so the
 *    inbound provider retries instead of the message being permanently misclassified by
 *    a DNS hiccup. A permanently missing/absent key (NXDOMAIN, NODATA, or no usable `p=`
 *    record) is NOT retried — it returns `verified: false` with no temporary flag.
 *
 *  - **DNS: the public key lookup follows a CNAME.** Airbnb's real selectors
 *    (`s1._domainkey.automated.airbnb.com`, `s1._domainkey.express.airbnb.com`) are
 *    CNAMEs to SendGrid-hosted DKIM key records — the TXT record lives on the CNAME
 *    TARGET, not on the selector name itself. A standards-compliant recursive resolver
 *    returns the target's TXT record in the same answer when asked for TXT at a CNAME
 *    name, so `dns.promises.resolveTxt(selector)` is expected to work unmodified in most
 *    environments. `lookupPublicKey` nonetheless falls back to an EXPLICIT
 *    `resolveCname` + `resolveTxt(target)` step whenever the direct TXT query comes back
 *    empty or fails for a non-transient reason, so a resolver that does NOT auto-chase
 *    CNAMEs for TXT still finds the key — no new dependency, just `node:dns`'s own
 *    `resolveCname`.
 *  - **Dedupe identity, never Message-ID.** Because `Message-ID` is not required to be
 *    signed (see above), it must never be trusted as a stable identity for the webhook's
 *    own redelivery dedupe (`ProcessedAirbnbEmail.messageId`) — an attacker (or a relay
 *    bug) could change an otherwise byte-identical signed message's unsigned Message-ID
 *    header on every delivery without invalidating the signature, which would defeat a
 *    Message-ID-keyed dedupe entirely. Instead, a successful verification returns
 *    `dedupeKey`: `sha256(b= + "|" + bh=)` hex-encoded — `b=` (the signature value) and
 *    `bh=` (the signed body hash) are both themselves outputs of signing the message's
 *    actual signed content, so this key is stable for the same signed message and changes
 *    whenever any signed header or the body changes. The webhook route uses this, never
 *    Message-ID, as the dedupe identity for a DKIM-verified delivery — see
 *    `airbnb-webhook-auth.ts` and the route's own header comment for how it's threaded
 *    through to `processAirbnbSyncMessage`. The daily IMAP cron's OWN dedupe (`direct`/
 *    `forwarded` mode, `airbnb-email-imap.ts`/`airbnb-email-sync.ts`) is completely
 *    unrelated and unchanged — it continues keying by the real Message-ID header, as it
 *    always has; the two dedupe identities coexist in the same `ProcessedAirbnbEmail`
 *    table, and cross-channel convergence to one `GuestStay` still happens via
 *    reservation-code/property+dates matching (`airbnb-email-match.ts`), unchanged.
 *
 * KNOWN FIDELITY LIMITATION (document for when the inbound provider is chosen): DKIM
 * verification depends on receiving the ORIGINAL message bytes unmodified. If the
 * provider's webhook payload re-serializes the message (e.g. normalizes CRLF to LF,
 * reflows headers, or decodes/re-encodes a `message/rfc822` part), the signature will
 * no longer verify even though the mail was genuinely sent by Airbnb. When the provider
 * is chosen, confirm it delivers byte-exact raw MIME (or a byte-exact `message/rfc822`
 * attachment for a true forward) — this is a provider-configuration concern, not
 * something this module can work around. This module's own reconstruction of `simple`
 * header/body canonicalization from parsed header lines (joined with `\r\n`) carries the
 * same byte-exactness assumption if the original message used bare `\n` terminators.
 */

import "server-only";
import crypto from "node:crypto";
import dns from "node:dns";
import { emailDomain, isAirbnbDomain } from "@/lib/airbnb-email-auth";

export interface DkimVerifyResult {
  verified: boolean;
  /** The `d=` domain of the signature that verified, only when `verified: true`. */
  domain: string | null;
  /** `sha256(b= + "|" + bh=)`, hex-encoded, set only when `verified: true`. The stable
   *  dedupe identity for this signed message — see this module's header comment. Never
   *  derived from (and never includes) the message's Message-ID. */
  dedupeKey?: string;
  /** Never includes secret material or guest PII — safe to log. */
  reason?: string;
  /** Set (`true`) only when the reason a signature could not be verified was a transient
   *  DNS failure (timeout/SERVFAIL/connection-refused/etc.) rather than a permanent one —
   *  see this module's header comment. The caller should retry later, not record the
   *  message as untrusted. */
  temporaryDnsFailure?: boolean;
}

export type ResolveTxtFn = (hostname: string) => Promise<string[][]>;
export type ResolveCnameFn = (hostname: string) => Promise<string[]>;

const MAX_SIGNATURES_CONSIDERED = 5;

interface RawHeader {
  name: string; // lowercased, for matching (h= list names, duplicate detection, etc.)
  /** As it appeared in the message (original case) — needed for `simple` canonicalization,
   *  which must not modify the header field in any way. */
  originalName: string;
  /** Raw, still-folded text of the header's value (everything after the first colon). */
  rawValue: string;
}

/** Splits a raw RFC 5322 message into its header block and body, on the first blank line. */
function splitMessage(raw: Buffer): { headerBlock: string; body: Buffer } {
  const text = raw.toString("binary");
  const idx = text.search(/\r\n\r\n|\n\n/);
  if (idx === -1) return { headerBlock: text, body: Buffer.alloc(0) };
  const sepMatch = /\r\n\r\n|\n\n/.exec(text.slice(idx, idx + 4));
  const sepLen = sepMatch ? sepMatch[0].length : 2;
  const headerBlock = text.slice(0, idx);
  const bodyStart = idx + sepLen;
  return { headerBlock, body: Buffer.from(text.slice(bodyStart), "binary") };
}

/** Parses the header block into ordered `{name, rawValue}` entries, preserving duplicates. */
function parseHeaders(headerBlock: string): RawHeader[] {
  if (!headerBlock) return [];
  const lines = headerBlock.split(/\r\n|\n/);
  const headers: RawHeader[] = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) && headers.length > 0) {
      // Continuation (folded) line — append to the previous header's raw value.
      headers[headers.length - 1].rawValue += "\r\n" + line;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon === -1) continue; // malformed / not a header line — ignore defensively
    const originalName = line.slice(0, colon);
    headers.push({ name: originalName.trim().toLowerCase(), originalName, rawValue: line.slice(colon + 1) });
  }
  return headers;
}

/** RFC 6376 §3.4.2 relaxed header canonicalization of one header. */
function canonicalizeHeaderRelaxed(header: RawHeader): string {
  const collapsed = header.rawValue.replace(/[\r\n]/g, " ").replace(/[ \t]+/g, " ").trim();
  return `${header.name}:${collapsed}`;
}

/** RFC 6376 §3.4.1 simple header canonicalization — the header field is not modified at
 *  all (original name case and raw value, exactly as it appeared in the message). */
function canonicalizeHeaderSimple(header: RawHeader): string {
  return `${header.originalName}:${header.rawValue}`;
}

/** RFC 6376 §3.4.4 relaxed body canonicalization. */
function canonicalizeBodyRelaxed(body: Buffer): Buffer {
  const text = body.toString("binary");
  const lines = text.split(/\r\n|\n/).map((line) => line.replace(/[ \t]+$/, "").replace(/[ \t]+/g, " "));
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const canonical = lines.length === 0 ? "" : lines.join("\r\n") + "\r\n";
  return Buffer.from(canonical, "binary");
}

/** RFC 6376 §3.4.3 simple body canonicalization — trailing empty lines removed, body
 *  ends with exactly one CRLF; an empty body canonicalizes to a single CRLF (not ""). */
function canonicalizeBodySimple(body: Buffer): Buffer {
  const text = body.toString("binary");
  const lines = text.split(/\r\n|\n/);
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const canonical = lines.length === 0 ? "\r\n" : lines.join("\r\n") + "\r\n";
  return Buffer.from(canonical, "binary");
}

type CanonMode = "simple" | "relaxed";

/**
 * Parses a DKIM `c=` tag into its header/body canonicalization modes, applying RFC 6376
 * §3.5's defaulting rules: an absent tag is `simple/simple`; a single value (no `/`) sets
 * the header mode and defaults the body side to `simple` (NOT `relaxed`). Returns `null`
 * for anything else (unknown mode name, more than two values) — unsupported, not forged.
 */
function parseCanonicalization(c: string | undefined): { header: CanonMode; body: CanonMode } | null {
  const isMode = (v: string): v is CanonMode => v === "simple" || v === "relaxed";
  const parts = (c ?? "simple/simple").toLowerCase().split("/");
  if (parts.length === 1) {
    if (!isMode(parts[0])) return null;
    return { header: parts[0], body: "simple" };
  }
  if (parts.length === 2) {
    if (!isMode(parts[0]) || !isMode(parts[1])) return null;
    return { header: parts[0], body: parts[1] };
  }
  return null;
}

interface DkimTags {
  v?: string;
  a?: string;
  b?: string;
  bh?: string;
  c?: string;
  d?: string;
  h?: string;
  i?: string;
  l?: string;
  s?: string;
  k?: string;
}

function parseTagList(value: string): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const part of value.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    const val = part.slice(eq + 1).trim();
    if (key) tags[key] = val;
  }
  return tags;
}

function isAlignedDomain(domain: string, acceptedSuffixes: string[]): boolean {
  const d = domain.toLowerCase();
  return acceptedSuffixes.some((suffix) => d === suffix || d.endsWith(`.${suffix}`));
}

/** Organizational alignment between two domains: equal, or one a subdomain of the other. */
function domainsAligned(a: string, b: string): boolean {
  if (a === b) return true;
  return a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

/**
 * Selects, for one `h=` list, the header instances to feed the hash — RFC 6376 §3.5's
 * "bottom-up" rule for duplicate header names: the Nth occurrence of a name in `h=`
 * consumes the next-from-the-bottom not-yet-used instance of that name in the message.
 * A name with no remaining instances contributes nothing (not an error).
 */
function selectSignedHeaders(allHeaders: RawHeader[], hList: string[]): RawHeader[] {
  const byName = new Map<string, RawHeader[]>();
  for (const header of allHeaders) {
    const list = byName.get(header.name) ?? [];
    list.push(header);
    byName.set(header.name, list);
  }
  const selected: RawHeader[] = [];
  for (const rawName of hList) {
    const name = rawName.trim().toLowerCase();
    const remaining = byName.get(name);
    if (!remaining || remaining.length === 0) continue;
    selected.push(remaining.pop()!);
  }
  return selected;
}

function defaultResolveTxt(hostname: string): Promise<string[][]> {
  return dns.promises.resolveTxt(hostname);
}

function defaultResolveCname(hostname: string): Promise<string[]> {
  return dns.promises.resolveCname(hostname);
}

/** DNS error codes (Node's `dns` module, mirroring the system resolver's c-ares codes)
 *  that indicate a transient failure worth retrying, as opposed to a permanent "no such
 *  domain/record" answer. See `lookupPublicKey`'s caller for how this is surfaced. */
const TRANSIENT_DNS_ERROR_CODES = new Set([
  "ETIMEOUT",
  "ESERVFAIL",
  "ECONNREFUSED",
  "ECONNRESET",
  "EREFUSED",
  "EAI_AGAIN",
  "ENETUNREACH",
  "ENETDOWN",
  "ECANCELLED",
]);

function isTransientDnsError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && TRANSIENT_DNS_ERROR_CODES.has(code);
}

type PublicKeyLookupResult = { ok: true; key: crypto.KeyObject } | { ok: false; temporary: boolean };

/**
 * Fetches the TXT records to inspect for a usable `p=` key, following a CNAME explicitly
 * when the direct TXT query at `hostname` comes back empty or fails for a non-transient
 * reason. A standards-compliant resolver normally returns the CNAME target's TXT record
 * directly when asked for TXT at a CNAME name (real selectors like
 * `s1._domainkey.automated.airbnb.com` are CNAMEs to a SendGrid-hosted key record), so
 * this fallback is a defensive no-op in the common case and only does real work against a
 * resolver that doesn't auto-chase CNAMEs for TXT. A transient error on the direct query
 * is returned immediately (`temporary: true`) — no point trying a fallback path against a
 * resolver that's currently failing.
 */
async function resolveTxtFollowingCname(
  hostname: string,
  resolveTxt: ResolveTxtFn,
  resolveCname: ResolveCnameFn
): Promise<{ ok: true; records: string[][] } | { ok: false; temporary: boolean }> {
  try {
    const records = await resolveTxt(hostname);
    if (records.length > 0) return { ok: true, records };
  } catch (err) {
    if (isTransientDnsError(err)) return { ok: false, temporary: true };
  }

  let targets: string[];
  try {
    targets = await resolveCname(hostname);
  } catch (err) {
    return { ok: false, temporary: isTransientDnsError(err) };
  }

  for (const target of targets) {
    try {
      const records = await resolveTxt(target);
      if (records.length > 0) return { ok: true, records };
    } catch (err) {
      if (isTransientDnsError(err)) return { ok: false, temporary: true };
    }
  }
  return { ok: false, temporary: false };
}

/** Tries every TXT record at the selector's `_domainkey` name (following a CNAME if
 *  needed — see `resolveTxtFollowingCname`) for a usable `p=` (RSA) key. Distinguishes a
 *  transient DNS failure (`temporary: true`) from a permanent absence of a usable key
 *  (NXDOMAIN/NODATA, or a record with no/empty `p=`) — `temporary: false`. */
async function lookupPublicKey(
  selector: string,
  domain: string,
  resolveTxt: ResolveTxtFn,
  resolveCname: ResolveCnameFn
): Promise<PublicKeyLookupResult> {
  const hostname = `${selector}._domainkey.${domain}`;
  const lookup = await resolveTxtFollowingCname(hostname, resolveTxt, resolveCname);
  if (!lookup.ok) return { ok: false, temporary: lookup.temporary };
  for (const chunks of lookup.records) {
    const value = chunks.join("");
    const tags = parseTagList(value);
    if (!tags.p) continue; // absent/empty p= — revoked or not a key record
    if (tags.k && tags.k.toLowerCase() !== "rsa") continue; // only RSA supported
    try {
      const der = Buffer.from(tags.p, "base64");
      if (der.length === 0) continue;
      return { ok: true, key: crypto.createPublicKey({ key: der, format: "der", type: "spki" }) };
    } catch {
      continue;
    }
  }
  return { ok: false, temporary: false };
}

// Message-ID is deliberately excluded — see this module's header comment ("Dedupe
// identity, never Message-ID"). From/Subject/Date are the fields this webhook actually
// processes, so every instance of each that's present in the message must be covered by
// `h=` (see the coverage-guard loop inside `verifyOneSignature` below).
const HEADERS_REQUIRING_FULL_COVERAGE = ["from", "subject", "date"];

async function verifyOneSignature(
  sigHeader: RawHeader,
  allHeaders: RawHeader[],
  body: Buffer,
  resolveTxt: ResolveTxtFn,
  resolveCname: ResolveCnameFn,
  acceptedDomainSuffixes: string[]
): Promise<DkimVerifyResult> {
  const tags = parseTagList(sigHeader.rawValue) as DkimTags;

  if (!tags.a || tags.a.toLowerCase() !== "rsa-sha256") {
    return { verified: false, domain: null, reason: `Unsupported DKIM algorithm: ${tags.a ?? "(missing)"}.` };
  }
  const canon = parseCanonicalization(tags.c);
  if (!canon) {
    return { verified: false, domain: null, reason: `Unsupported DKIM canonicalization: ${tags.c ?? "(missing)"}.` };
  }
  if (tags.l !== undefined) {
    return { verified: false, domain: null, reason: "DKIM signature carries a body-length limit (l=), rejected." };
  }
  if (!tags.d || !tags.s || !tags.b || !tags.bh || !tags.h) {
    return { verified: false, domain: null, reason: "DKIM signature missing a required tag." };
  }
  if (!isAlignedDomain(tags.d, acceptedDomainSuffixes)) {
    return { verified: false, domain: null, reason: `DKIM d= domain not aligned: ${tags.d}.` };
  }

  const hList = tags.h.split(":").map((h) => h.trim().toLowerCase());

  // Header-coverage guard, generalized beyond "at most one instance" (see header comment):
  // From/Subject/Date must each exist at least once AND every instance present in the
  // message must be consumed by a corresponding entry in `h=` — a surplus UNSIGNED
  // instance is rejected, but a message may legitimately carry the same header more than
  // once (e.g. a relay that duplicates From/Subject/Date) as long as `h=` covers all of
  // them. Message-ID is exempt — never required, never checked here.
  for (const name of HEADERS_REQUIRING_FULL_COVERAGE) {
    const messageCount = allHeaders.filter((h) => h.name === name).length;
    const signedCount = hList.filter((h) => h === name).length;
    if (messageCount === 0) {
      return { verified: false, domain: null, reason: `DKIM signature does not cover the required ${name} header.` };
    }
    if (signedCount === 0) {
      return { verified: false, domain: null, reason: `DKIM signature does not cover the required ${name} header.` };
    }
    if (messageCount > signedCount) {
      return {
        verified: false,
        domain: null,
        reason: `Message carries an unsigned duplicate ${name} header; rejected to prevent signature/content mismatch.`,
      };
    }
  }

  const fromHeader = allHeaders.find((h) => h.name === "from");
  if (!fromHeader) {
    return { verified: false, domain: null, reason: "No From header present." };
  }
  const fromDomain = emailDomain(fromHeader.rawValue);
  if (!fromDomain || !isAirbnbDomain(fromDomain)) {
    return { verified: false, domain: null, reason: "From address is not an Airbnb domain." };
  }
  if (!domainsAligned(fromDomain, tags.d)) {
    return { verified: false, domain: null, reason: `From domain (${fromDomain}) is not aligned with the DKIM d= domain (${tags.d}).` };
  }

  const canonicalizeBody = canon.body === "relaxed" ? canonicalizeBodyRelaxed : canonicalizeBodySimple;
  const bodyHash = crypto.createHash("sha256").update(canonicalizeBody(body)).digest("base64");
  const expectedBodyHash = tags.bh.replace(/\s+/g, "");
  if (bodyHash !== expectedBodyHash) {
    return { verified: false, domain: null, reason: "DKIM body hash mismatch." };
  }

  const canonicalizeHeader = canon.header === "relaxed" ? canonicalizeHeaderRelaxed : canonicalizeHeaderSimple;
  const selected = selectSignedHeaders(allHeaders, hList);
  const canonicalizedParts = selected.map((h) => canonicalizeHeader(h) + "\r\n");
  // The DKIM-Signature header itself is signed last, with its own b= value emptied, and
  // with NO trailing CRLF (RFC 6376 §3.7).
  const sigValueWithEmptyB = sigHeader.rawValue.replace(/b=[^;]*/i, "b=");
  const sigHeaderForCanon: RawHeader = { name: sigHeader.name, originalName: sigHeader.originalName, rawValue: sigValueWithEmptyB };
  canonicalizedParts.push(canonicalizeHeader(sigHeaderForCanon));
  const signedData = Buffer.from(canonicalizedParts.join(""), "binary");

  const lookup = await lookupPublicKey(tags.s, tags.d, resolveTxt, resolveCname);
  if (!lookup.ok) {
    return {
      verified: false,
      domain: null,
      reason: lookup.temporary ? "Temporary DNS failure looking up the DKIM public key." : "No usable DKIM public key found in DNS.",
      ...(lookup.temporary ? { temporaryDnsFailure: true } : {}),
    };
  }

  let signatureValid: boolean;
  try {
    const signature = Buffer.from(tags.b.replace(/\s+/g, ""), "base64");
    signatureValid = crypto.verify("RSA-SHA256", signedData, lookup.key, signature);
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) {
    return { verified: false, domain: null, reason: "DKIM signature did not verify." };
  }

  const dedupeKey = crypto
    .createHash("sha256")
    .update(`${tags.b.replace(/\s+/g, "")}|${tags.bh.replace(/\s+/g, "")}`)
    .digest("hex");
  return { verified: true, domain: tags.d.toLowerCase(), dedupeKey };
}

/**
 * Verifies a raw RFC 5322 message's DKIM signature(s), trusting the result only if at
 * least one signature both cryptographically verifies AND has a `d=` aligned to
 * `acceptedDomainSuffixes` (default `["airbnb.com"]`). Fails closed on every error path.
 * If no signature verifies but at least one failed only due to a transient DNS error,
 * `temporaryDnsFailure: true` is set on the returned (unverified) result.
 */
export async function verifyAirbnbDkimSignature(
  rawMessage: Buffer,
  options: { resolveTxt?: ResolveTxtFn; resolveCname?: ResolveCnameFn; acceptedDomainSuffixes?: string[] } = {}
): Promise<DkimVerifyResult> {
  const resolveTxt = options.resolveTxt ?? defaultResolveTxt;
  const resolveCname = options.resolveCname ?? defaultResolveCname;
  const acceptedDomainSuffixes = options.acceptedDomainSuffixes ?? ["airbnb.com"];

  let headerBlock: string;
  let body: Buffer;
  try {
    ({ headerBlock, body } = splitMessage(rawMessage));
  } catch {
    return { verified: false, domain: null, reason: "Could not parse message." };
  }

  const allHeaders = parseHeaders(headerBlock);
  const signatures = allHeaders.filter((h) => h.name === "dkim-signature").slice(0, MAX_SIGNATURES_CONSIDERED);
  if (signatures.length === 0) {
    return { verified: false, domain: null, reason: "No DKIM-Signature header present." };
  }

  let lastReason = "No DKIM signature verified.";
  let temporaryDnsFailure = false;
  for (const sig of signatures) {
    try {
      const result = await verifyOneSignature(sig, allHeaders, body, resolveTxt, resolveCname, acceptedDomainSuffixes);
      if (result.verified) return result;
      if (result.reason) lastReason = result.reason;
      if (result.temporaryDnsFailure) temporaryDnsFailure = true;
    } catch {
      lastReason = "DKIM verification threw an unexpected error.";
    }
  }
  return {
    verified: false,
    domain: null,
    reason: lastReason,
    ...(temporaryDnsFailure ? { temporaryDnsFailure: true } : {}),
  };
}
