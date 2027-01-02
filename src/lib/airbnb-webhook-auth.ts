/**
 * Content-authenticity check for every inbound Airbnb-email webhook delivery path
 * (currently Hostinger only, `src/app/api/webhooks/airbnb-email/hostinger/route.ts`;
 * via the shared `src/lib/airbnb-webhook-respond.ts` tail).
 *
 * `evaluateInboundEmailAuthenticity()` authenticates the EMAIL CONTENT itself: proves
 * the message bytes were genuinely signed by Airbnb, via
 * `src/lib/airbnb-webhook-dkim.ts`'s cryptographic DKIM verification. This is a
 * SEPARATE, stronger check than whatever gates WHO may call a given route (e.g. the
 * Hostinger route's own `Authorization: Bearer <AIRBNB_HOSTINGER_WEBHOOK_SECRET>`) — a
 * compromised or misconfigured caller credential still cannot forge Airbnb's private
 * key, so this is what actually decides whether a message is allowed to create/modify a
 * `GuestStay` row.
 *
 * TRUST MODEL, IN ONE PARAGRAPH: a route's own gateway secret is a gate on WHO may call
 * it; it says nothing about WHAT mail content is genuine. This module never trusts
 * `Authentication-Results`, `Received-SPF`, or a `DKIM-Signature: d=` claim found inside
 * the request body at face value — those are just text an attacker who reaches the
 * endpoint (with or without the secret, e.g. if it ever leaks) could freely fabricate.
 * Only a message whose DKIM signature cryptographically verifies against Airbnb's own
 * DNS-published key is trusted. A JSON payload with no raw MIME (`{ from, to, subject,
 * ... }`, no `raw` field) carries no signature bytes at all and can NEVER be verified
 * this way — it is always classified `untrusted_source`, same as a failed DKIM check.
 *
 * REVIEW FIXES (DEC-055, Jan 2027):
 *  - `evaluateInboundEmailAuthenticity()` takes every DKIM-checkable candidate (outer
 *    message, and/or an attached original), tries each in order, and returns the
 *    WINNING candidate's own parsed fields as `email` — the caller must process that
 *    message, not blindly the outer one (a prior bug let an attacker keep the outer
 *    envelope's Subject/body while only the attached original's bytes were verified).
 *    A transient DNS failure during verification (no signature verified, but one only
 *    failed because of DNS) is surfaced as `temporaryDnsFailure: true` so the route can
 *    503 instead of recording the message untrusted.
 *  - A `trusted: true` verdict also carries `dedupeKey` (from
 *    `airbnb-webhook-dkim.ts`'s `DkimVerifyResult.dedupeKey`, derived from the
 *    signature's own `b=`/`bh=` tags) — the route must use THIS, never the message's
 *    Message-ID, as the dedupe identity passed to `processAirbnbSyncMessage`. Message-ID
 *    is not required to be DKIM-signed (see the DKIM module's header comment), so it is
 *    never trustworthy as a stable redelivery identity for a webhook-verified message.
 */

import "server-only";
import type { InboundEmailVariant, ParsedInboundAirbnbEmail } from "@/lib/airbnb-webhook-adapter";
import { verifyAirbnbDkimSignature, type ResolveTxtFn } from "@/lib/airbnb-webhook-dkim";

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
