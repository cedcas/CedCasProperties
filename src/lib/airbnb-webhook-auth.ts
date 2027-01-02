/**
 * Provider-neutral inbound Airbnb-email webhook — two independent, layered checks.
 *
 * 1. `verifyInboundGatewaySecret()` — authenticates the HTTP REQUEST: proves it came
 *    from whoever holds `AIRBNB_INBOUND_WEBHOOK_SECRET` (the inbound gateway, once
 *    chosen, or a trusted relay). Fails closed: a missing secret env var means nothing
 *    is ever processed, never "check skipped" — unlike the existing crons'
 *    admin-session-fallback convention, this route has no equivalent fallback.
 *    Accepts either:
 *      - `Authorization: Bearer <secret>` (simple, constant-time compared), or
 *      - `<signatureHeader>: t=<unix_seconds>,v1=<hex hmac-sha256>` over the exact raw
 *        request body — `hmac_sha256(secret, "<t>.<rawBody>")` — with a bounded
 *        timestamp tolerance to limit replay of a captured signature.
 *
 * 2. `evaluateInboundEmailAuthenticity()` — authenticates the EMAIL CONTENT itself:
 *    proves the message bytes were genuinely signed by Airbnb, via
 *    `src/lib/airbnb-webhook-dkim.ts`'s cryptographic DKIM verification. This is
 *    deliberately a SEPARATE, stronger check than (1) — a compromised or misconfigured
 *    gateway (or anyone who obtains the webhook secret) can make HTTP requests that pass
 *    (1), but still cannot forge Airbnb's private key, so (2) is what actually decides
 *    whether a message is allowed to create/modify a `GuestStay` row.
 *
 * TRUST MODEL, IN ONE PARAGRAPH (see also the route's own header comment): the webhook
 * secret is a gate on WHO may call this endpoint; it says nothing about WHAT mail
 * content is genuine. This webhook never trusts `Authentication-Results`,
 * `Received-SPF`, or a `DKIM-Signature: d=` claim found inside the request body at face
 * value — those are just text an attacker who reaches this endpoint (with or without
 * the secret, e.g. if it ever leaks) could freely fabricate. Only a message whose DKIM
 * signature cryptographically verifies against Airbnb's own DNS-published key is
 * trusted. A JSON payload with no raw MIME (`{ from, to, subject, ... }`, no `raw`
 * field) carries no signature bytes at all and can NEVER be verified this way — it is
 * always classified `untrusted_source`, same as a failed DKIM check. THIS IS THE
 * DOCUMENTED LIMITATION TO RESOLVE WHEN THE PROVIDER IS CHOSEN: configure the provider
 * (or an intermediate relay you control) to deliver the byte-exact raw MIME — either as
 * the whole request body (`message/rfc822`/`application/octet-stream`) or as
 * `{ "raw": "<base64>" }` — never pre-parsed fields alone, or forwarded mail can never
 * be auto-trusted by this webhook and will always need manual review.
 *
 * REVIEW FIXES (DEC-055, Jan 2027):
 *  - `checkBearerAuth()`/`hasInboundSignatureHeader()` are header-only (no body) so the
 *    route can authenticate a Bearer-credentialed caller, or reject a caller with
 *    neither credential, WITHOUT ever reading the request body. `checkSignatureAuth()`
 *    is the remaining body-dependent half, used only once the route has actually read
 *    (size-bounded) bytes to verify the HMAC against. `verifyInboundGatewaySecret()` is
 *    now a thin composition of the two, kept for call sites that already have the body.
 *  - `evaluateInboundEmailAuthenticity()` now takes every DKIM-checkable candidate
 *    (outer message, and/or an attached original), tries each in order, and returns the
 *    WINNING candidate's own parsed fields as `email` — the caller must process that
 *    message, not blindly the outer one (a prior bug let an attacker keep the outer
 *    envelope's Subject/body while only the attached original's bytes were verified).
 *    A transient DNS failure during verification (no signature verified, but one only
 *    failed because of DNS) is surfaced as `temporaryDnsFailure: true` so the route can
 *    503 instead of recording the message untrusted.
 *  - A `trusted: true` verdict now also carries `dedupeKey` (from
 *    `airbnb-webhook-dkim.ts`'s `DkimVerifyResult.dedupeKey`, derived from the
 *    signature's own `b=`/`bh=` tags) — the route must use THIS, never the message's
 *    Message-ID, as the dedupe identity passed to `processAirbnbSyncMessage`. Message-ID
 *    is not required to be DKIM-signed (see the DKIM module's header comment), so it is
 *    never trustworthy as a stable redelivery identity for a webhook-verified message.
 */

import "server-only";
import crypto from "node:crypto";
import type { InboundEmailVariant, ParsedInboundAirbnbEmail } from "@/lib/airbnb-webhook-adapter";
import { verifyAirbnbDkimSignature, type ResolveTxtFn } from "@/lib/airbnb-webhook-dkim";

export const WEBHOOK_SIGNATURE_HEADER = "x-airbnb-webhook-signature";
const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

/** Constant-time string comparison. Returns `false` (never throws) on a length mismatch. */
function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseBearer(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  return match ? match[1].trim() : null;
}

function parseSignatureHeader(headerValue: string | null): { timestamp: number; signature: string } | null {
  if (!headerValue) return null;
  const parts = Object.fromEntries(
    headerValue
      .split(",")
      .map((p) => p.trim().split("="))
      .filter((pair): pair is [string, string] => pair.length === 2)
  );
  const timestamp = Number(parts.t);
  const signature = parts.v1;
  if (!Number.isFinite(timestamp) || !signature) return null;
  return { timestamp, signature };
}

type HeaderReader = { get(name: string): string | null };

/**
 * Header-only Bearer check — needs no request body at all. Used by the route to decide,
 * BEFORE reading any body bytes, whether the request is already authenticated (review
 * fix, DEC-055: reading/buffering the body is itself a cost an unauthenticated caller
 * should not be able to impose for free).
 */
export function checkBearerAuth(headers: HeaderReader, secret: string): boolean {
  const bearer = parseBearer(headers.get("authorization"));
  return bearer !== null && timingSafeEqualStrings(bearer, secret);
}

/** Whether the request even attempts HMAC auth — header-only, no body needed. */
export function hasInboundSignatureHeader(headers: HeaderReader): boolean {
  return headers.get(WEBHOOK_SIGNATURE_HEADER) !== null;
}

/**
 * Body-dependent HMAC check — `rawBody` MUST be the exact bytes the signature was
 * computed over. Only call once the body has actually been read.
 */
export function checkSignatureAuth(headers: HeaderReader, rawBody: Buffer, secret: string, now: Date = new Date()): boolean {
  const sig = parseSignatureHeader(headers.get(WEBHOOK_SIGNATURE_HEADER));
  if (sig === null) return false;
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (Math.abs(nowSeconds - sig.timestamp) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${sig.timestamp}.${rawBody.toString("binary")}`, "binary")
    .digest("hex");
  return timingSafeEqualStrings(sig.signature.toLowerCase(), expected);
}

export type GatewayAuthResult = { ok: true } | { ok: false; status: 401 | 503 };

/**
 * Verifies the inbound gateway's shared secret against the request. `rawBody` MUST be
 * the exact bytes the signature (if used) was computed over. Fails closed: a missing
 * `AIRBNB_INBOUND_WEBHOOK_SECRET` is `503` (not configured) — nothing is ever processed.
 * A thin composition of `checkBearerAuth`/`checkSignatureAuth` (kept as its own export
 * since it's the simplest entry point when the body is already in hand, e.g. in tests).
 */
export function verifyInboundGatewaySecret(headers: HeaderReader, rawBody: Buffer, now: Date = new Date()): GatewayAuthResult {
  const secret = process.env.AIRBNB_INBOUND_WEBHOOK_SECRET;
  if (!secret) return { ok: false, status: 503 };
  if (checkBearerAuth(headers, secret)) return { ok: true };
  if (checkSignatureAuth(headers, rawBody, secret, now)) return { ok: true };
  return { ok: false, status: 401 };
}

export type EmailAuthenticityVerdict =
  | { trusted: true; alignedDomain: string; email: InboundEmailVariant; dedupeKey: string }
  | { trusted: false; reason: string; temporaryDnsFailure?: boolean };

/**
 * Decides whether an already-parsed inbound email is genuine Airbnb mail, per this
 * file's trust model. Never trusts headers parsed out of the body — only a DKIM
 * signature that cryptographically verifies against Airbnb's own DNS key.
 *
 * Tries every candidate in order (outer message, then an attached original — see
 * `airbnb-webhook-adapter.ts`) and returns, on success, THAT candidate's own parsed
 * fields as `email` — review fix (DEC-055): processing must use the exact message whose
 * bytes were verified, never a different message's content merely because it happened
 * to be the one on top. If nothing verifies but at least one candidate failed only
 * because of a transient DNS error, `temporaryDnsFailure: true` is set so the caller can
 * respond 503 (retry) instead of recording the message as untrusted.
 */
export async function evaluateInboundEmailAuthenticity(
  email: Pick<ParsedInboundAirbnbEmail, "candidates">,
  options: { resolveTxt?: ResolveTxtFn } = {}
): Promise<EmailAuthenticityVerdict> {
  if (email.candidates.length === 0) {
    return {
      trusted: false,
      reason: "No raw MIME / DKIM signature available to verify (structured-JSON-only payload).",
    };
  }

  let lastReason = "DKIM verification failed.";
  let temporaryDnsFailure = false;
  for (const candidate of email.candidates) {
    const result = await verifyAirbnbDkimSignature(candidate.raw, { resolveTxt: options.resolveTxt });
    if (result.verified && result.domain && result.dedupeKey) {
      return { trusted: true, alignedDomain: result.domain, email: candidate, dedupeKey: result.dedupeKey };
    }
    if (result.reason) lastReason = result.reason;
    if (result.temporaryDnsFailure) temporaryDnsFailure = true;
  }
  return {
    trusted: false,
    reason: lastReason,
    ...(temporaryDnsFailure ? { temporaryDnsFailure: true } : {}),
  };
}
