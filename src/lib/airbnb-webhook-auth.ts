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
 */

import "server-only";
import crypto from "node:crypto";
import type { ParsedInboundAirbnbEmail } from "@/lib/airbnb-webhook-adapter";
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

export type GatewayAuthResult = { ok: true } | { ok: false; status: 401 | 503 };

/**
 * Verifies the inbound gateway's shared secret against the request. `rawBody` MUST be
 * the exact bytes the signature (if used) was computed over. Fails closed: a missing
 * `AIRBNB_INBOUND_WEBHOOK_SECRET` is `503` (not configured) — nothing is ever processed.
 */
export function verifyInboundGatewaySecret(
  headers: { get(name: string): string | null },
  rawBody: Buffer,
  now: Date = new Date()
): GatewayAuthResult {
  const secret = process.env.AIRBNB_INBOUND_WEBHOOK_SECRET;
  if (!secret) return { ok: false, status: 503 };

  const bearer = parseBearer(headers.get("authorization"));
  if (bearer !== null && timingSafeEqualStrings(bearer, secret)) return { ok: true };

  const sig = parseSignatureHeader(headers.get(WEBHOOK_SIGNATURE_HEADER));
  if (sig !== null) {
    const nowSeconds = Math.floor(now.getTime() / 1000);
    if (Math.abs(nowSeconds - sig.timestamp) <= SIGNATURE_TOLERANCE_SECONDS) {
      const expected = crypto
        .createHmac("sha256", secret)
        .update(`${sig.timestamp}.${rawBody.toString("binary")}`, "binary")
        .digest("hex");
      if (timingSafeEqualStrings(sig.signature.toLowerCase(), expected)) return { ok: true };
    }
  }

  return { ok: false, status: 401 };
}

export type EmailAuthenticityVerdict = { trusted: true; alignedDomain: string } | { trusted: false; reason: string };

/**
 * Decides whether an already-parsed inbound email is genuine Airbnb mail, per this
 * file's trust model. Never trusts headers parsed out of the body — only a DKIM
 * signature that cryptographically verifies against Airbnb's own DNS key.
 */
export async function evaluateInboundEmailAuthenticity(
  email: Pick<ParsedInboundAirbnbEmail, "dkimTarget">,
  options: { resolveTxt?: ResolveTxtFn } = {}
): Promise<EmailAuthenticityVerdict> {
  if (!email.dkimTarget) {
    return {
      trusted: false,
      reason: "No raw MIME / DKIM signature available to verify (structured-JSON-only payload).",
    };
  }
  const result = await verifyAirbnbDkimSignature(email.dkimTarget, { resolveTxt: options.resolveTxt });
  if (!result.verified || !result.domain) {
    return { trusted: false, reason: result.reason ?? "DKIM verification failed." };
  }
  return { trusted: true, alignedDomain: result.domain };
}
