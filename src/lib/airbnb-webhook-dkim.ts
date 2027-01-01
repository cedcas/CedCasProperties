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
 *  - Only `c=relaxed/relaxed` (or `c=relaxed`, which per RFC 6376 defaults the body side
 *    to `simple`, NOT supported here — see below) header/body canonicalization is
 *    implemented. `simple` header or body canonicalization is real, valid DKIM, but is
 *    NOT implemented by this module — a signature requesting it is treated as
 *    unverifiable (not as forged), so a message could be genuinely authentic yet still
 *    fail closed here. Revisit if a real Airbnb/forwarding-provider sample ever needs it.
 *  - A signature carrying `l=` (body length limit) is rejected outright — it is valid
 *    DKIM but is also a known vector for appending unsigned attacker content after the
 *    signed prefix, and this module has no legitimate reason to need it.
 *  - Exactly one of possibly several `DKIM-Signature` headers needs to verify AND align
 *    to an accepted domain (default `airbnb.com`) for the message to be trusted.
 *  - Any failure mode (missing signature, unsupported algorithm/canonicalization, body
 *    hash mismatch, DNS lookup failure, revoked/absent key, signature mismatch) returns
 *    `verified: false` — never throws past this module, and never "verified: true" on
 *    an exception path.
 *
 * KNOWN FIDELITY LIMITATION (document for when the inbound provider is chosen): DKIM
 * verification depends on receiving the ORIGINAL message bytes unmodified. If the
 * provider's webhook payload re-serializes the message (e.g. normalizes CRLF to LF,
 * reflows headers, or decodes/re-encodes a `message/rfc822` part), the signature will
 * no longer verify even though the mail was genuinely sent by Airbnb. When the provider
 * is chosen, confirm it delivers byte-exact raw MIME (or a byte-exact `message/rfc822`
 * attachment for a true forward) — this is a provider-configuration concern, not
 * something this module can work around.
 */

import "server-only";
import crypto from "node:crypto";
import dns from "node:dns";

export interface DkimVerifyResult {
  verified: boolean;
  /** The `d=` domain of the signature that verified, only when `verified: true`. */
  domain: string | null;
  /** Never includes secret material or guest PII — safe to log. */
  reason?: string;
}

export type ResolveTxtFn = (hostname: string) => Promise<string[][]>;

const MAX_SIGNATURES_CONSIDERED = 5;

interface RawHeader {
  name: string; // lowercased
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
    headers.push({ name: line.slice(0, colon).trim().toLowerCase(), rawValue: line.slice(colon + 1) });
  }
  return headers;
}

/** RFC 6376 §3.4.2 relaxed header canonicalization of one already-unfolded `name:value` pair. */
function canonicalizeHeaderRelaxed(name: string, rawValue: string): string {
  const collapsed = rawValue.replace(/[\r\n]/g, " ").replace(/[ \t]+/g, " ").trim();
  return `${name}:${collapsed}`;
}

/** RFC 6376 §3.4.4 relaxed body canonicalization. */
function canonicalizeBodyRelaxed(body: Buffer): Buffer {
  const text = body.toString("binary");
  const lines = text.split(/\r\n|\n/).map((line) => line.replace(/[ \t]+$/, "").replace(/[ \t]+/g, " "));
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const canonical = lines.length === 0 ? "" : lines.join("\r\n") + "\r\n";
  return Buffer.from(canonical, "binary");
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

/** Tries every TXT record at the selector's `_domainkey` name for a usable `p=` (RSA) key. */
async function lookupPublicKey(selector: string, domain: string, resolveTxt: ResolveTxtFn): Promise<crypto.KeyObject | null> {
  const hostname = `${selector}._domainkey.${domain}`;
  let records: string[][];
  try {
    records = await resolveTxt(hostname);
  } catch {
    return null;
  }
  for (const chunks of records) {
    const value = chunks.join("");
    const tags = parseTagList(value);
    if (!tags.p) continue; // absent/empty p= — revoked or not a key record
    if (tags.k && tags.k.toLowerCase() !== "rsa") continue; // only RSA supported
    try {
      const der = Buffer.from(tags.p, "base64");
      if (der.length === 0) continue;
      return crypto.createPublicKey({ key: der, format: "der", type: "spki" });
    } catch {
      continue;
    }
  }
  return null;
}

async function verifyOneSignature(
  sigHeader: RawHeader,
  allHeaders: RawHeader[],
  body: Buffer,
  resolveTxt: ResolveTxtFn,
  acceptedDomainSuffixes: string[]
): Promise<DkimVerifyResult> {
  const tags = parseTagList(sigHeader.rawValue) as DkimTags;

  if (!tags.a || tags.a.toLowerCase() !== "rsa-sha256") {
    return { verified: false, domain: null, reason: `Unsupported DKIM algorithm: ${tags.a ?? "(missing)"}.` };
  }
  const canon = (tags.c ?? "simple/simple").toLowerCase();
  if (canon !== "relaxed/relaxed") {
    return { verified: false, domain: null, reason: `Unsupported DKIM canonicalization: ${canon}.` };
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

  const bodyHash = crypto.createHash("sha256").update(canonicalizeBodyRelaxed(body)).digest("base64");
  const expectedBodyHash = tags.bh.replace(/\s+/g, "");
  if (bodyHash !== expectedBodyHash) {
    return { verified: false, domain: null, reason: "DKIM body hash mismatch." };
  }

  const hList = tags.h.split(":");
  const selected = selectSignedHeaders(allHeaders, hList);
  const canonicalizedParts = selected.map((h) => canonicalizeHeaderRelaxed(h.name, h.rawValue) + "\r\n");
  // The DKIM-Signature header itself is signed last, with its own b= value emptied, and
  // with NO trailing CRLF (RFC 6376 §3.7).
  const sigValueWithEmptyB = sigHeader.rawValue.replace(/b=[^;]*/i, "b=");
  canonicalizedParts.push(canonicalizeHeaderRelaxed(sigHeader.name, sigValueWithEmptyB));
  const signedData = Buffer.from(canonicalizedParts.join(""), "binary");

  const publicKey = await lookupPublicKey(tags.s, tags.d, resolveTxt);
  if (!publicKey) {
    return { verified: false, domain: null, reason: "No usable DKIM public key found in DNS." };
  }

  let signatureValid: boolean;
  try {
    const signature = Buffer.from(tags.b.replace(/\s+/g, ""), "base64");
    signatureValid = crypto.verify("RSA-SHA256", signedData, publicKey, signature);
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) {
    return { verified: false, domain: null, reason: "DKIM signature did not verify." };
  }

  return { verified: true, domain: tags.d.toLowerCase() };
}

/**
 * Verifies a raw RFC 5322 message's DKIM signature(s), trusting the result only if at
 * least one signature both cryptographically verifies AND has a `d=` aligned to
 * `acceptedDomainSuffixes` (default `["airbnb.com"]`). Fails closed on every error path.
 */
export async function verifyAirbnbDkimSignature(
  rawMessage: Buffer,
  options: { resolveTxt?: ResolveTxtFn; acceptedDomainSuffixes?: string[] } = {}
): Promise<DkimVerifyResult> {
  const resolveTxt = options.resolveTxt ?? defaultResolveTxt;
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
  for (const sig of signatures) {
    try {
      const result = await verifyOneSignature(sig, allHeaders, body, resolveTxt, acceptedDomainSuffixes);
      if (result.verified) return result;
      if (result.reason) lastReason = result.reason;
    } catch {
      lastReason = "DKIM verification threw an unexpected error.";
    }
  }
  return { verified: false, domain: null, reason: lastReason };
}
