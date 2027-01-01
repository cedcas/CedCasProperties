/**
 * Resend-specific half of the provider-neutral inbound Airbnb-email webhook
 * (`src/app/api/webhooks/airbnb-email/route.ts`, DEC-055). The Owner chose Resend inbound
 * for `in.haveninlipa.com` (receiving only); this module is the one provider-specific
 * branch the route's own header comment said would be added later — everything else
 * (DKIM content-authenticity, idempotency, `GuestStay` writes via
 * `processAirbnbSyncMessage`) is unchanged and lives elsewhere.
 *
 * Resend's `email.received` webhook event carries METADATA ONLY (from/to/subject/
 * message_id/email_id) — never the original message bytes. The full original is fetched
 * separately, `GET /emails/receiving/{email_id}`, whose response includes a short-lived
 * SIGNED download URL (`raw.download_url`) for the byte-exact raw MIME. That raw MIME,
 * never the API response's parsed `html`/`text`/`headers`, is what must reach the
 * existing DKIM verifier — DKIM needs the original bytes, not a re-serialization.
 *
 * Two independent checks, same layering as the route's existing gateway-secret/DKIM
 * split:
 *  1. `verifyResendWebhookSignature()` — Svix signature verification (Resend signs every
 *     webhook delivery with Svix) against `AIRBNB_RESEND_WEBHOOK_SECRET`, over the EXACT
 *     raw request body. Uses `svix`'s `Webhook` class directly rather than constructing a
 *     `Resend` client and calling its `webhooks.verify()` (a thin wrapper around the exact
 *     same call) — verification must succeed or fail independent of whether
 *     `AIRBNB_RESEND_API_KEY` is even configured, and the `Resend` constructor requires a
 *     truthy API key. `svix` is a direct dependency of the installed `resend` package
 *     (`node_modules/resend/package.json`), not a new dependency.
 *  2. `fetchRawAirbnbEmailFromResend()` — only reached once (1) passes and the verified
 *     event is `email.received`; authenticates to Resend's API with
 *     `AIRBNB_RESEND_API_KEY` and downloads the raw MIME from `raw.download_url`, which
 *     is then handed to the same `parseAirbnbWebhookBody()`/DKIM/`processAirbnbSyncMessage`
 *     pipeline the generic raw-MIME path already uses.
 */

import "server-only";
import { Webhook } from "svix";
import { Resend } from "resend";

export const SVIX_ID_HEADER = "svix-id";
export const SVIX_TIMESTAMP_HEADER = "svix-timestamp";
export const SVIX_SIGNATURE_HEADER = "svix-signature";

type HeaderReader = { get(name: string): string | null };

/** Header-only signal that a delivery is attempting Resend/Svix auth — used by the route
 *  to branch before reading anything else about the request. */
export function hasAnySvixHeader(headers: HeaderReader): boolean {
  return (
    headers.get(SVIX_ID_HEADER) !== null ||
    headers.get(SVIX_TIMESTAMP_HEADER) !== null ||
    headers.get(SVIX_SIGNATURE_HEADER) !== null
  );
}

export type ResendSignatureVerdict = { ok: true; event: unknown } | { ok: false };

/**
 * Verifies a Resend webhook delivery's Svix signature against the exact raw request
 * body. A missing header, tampered signature, or stale/future timestamp (Svix's fixed
 * 5-minute tolerance) all fail closed to `{ ok: false }` — never throws.
 */
export function verifyResendWebhookSignature(
  rawBody: Buffer,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  webhookSecret: string
): ResendSignatureVerdict {
  if (!headers.id || !headers.timestamp || !headers.signature) return { ok: false };
  try {
    const event = new Webhook(webhookSecret).verify(rawBody, {
      "svix-id": headers.id,
      "svix-timestamp": headers.timestamp,
      "svix-signature": headers.signature,
    });
    return { ok: true, event };
  } catch {
    // WebhookVerificationError (bad/missing signature, stale timestamp) and a malformed
    // non-JSON payload (which would fail `JSON.parse` inside `.verify()`) both fail closed
    // the same way here — either is treated as "not a genuine, verifiable Resend delivery".
    return { ok: false };
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The verified event's `type` field, or `null` if the shape is unrecognizable. */
export function getResendEventType(event: unknown): string | null {
  return isPlainObject(event) && typeof event.type === "string" ? event.type : null;
}

/** The `data.email_id` of a verified `email.received` event, or `null` otherwise. */
export function getResendReceivedEmailId(event: unknown): string | null {
  if (!isPlainObject(event) || event.type !== "email.received") return null;
  const data = event.data;
  if (!isPlainObject(data) || typeof data.email_id !== "string" || !data.email_id) return null;
  return data.email_id;
}

const MAX_RAW_EMAIL_BYTES = 4 * 1024 * 1024; // 4 MiB

export type FetchRawEmailResult =
  | { ok: true; raw: Buffer }
  // Permanent — retrying would never change the outcome.
  | { ok: false; outcome: "not_found" }
  | { ok: false; outcome: "too_large" }
  // Transient — the caller should ask Resend to retry the delivery later.
  | { ok: false; outcome: "retry"; reason: string };

/** Streams a fetch `Response` body into a `Buffer`, aborting as soon as `MAX_RAW_EMAIL_BYTES`
 *  is exceeded rather than buffering an unbounded body first. */
async function readBoundedResponseBody(response: Response): Promise<FetchRawEmailResult> {
  const body = response.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_RAW_EMAIL_BYTES) {
          await reader.cancel().catch(() => {});
          return { ok: false, outcome: "too_large" };
        }
        chunks.push(value);
      }
    }
    return { ok: true, raw: Buffer.concat(chunks.map((c) => Buffer.from(c))) };
  }
  const buf = Buffer.from(await response.arrayBuffer());
  if (buf.length > MAX_RAW_EMAIL_BYTES) return { ok: false, outcome: "too_large" };
  return { ok: true, raw: buf };
}

/**
 * Fetches the byte-exact raw MIME for a Resend-received email: `GET /emails/receiving/{id}`
 * for the signed `raw.download_url`, then downloads from that URL (`https:` only — never
 * follows a non-https download URL). Never uses the API response's parsed `html`/`text`/
 * `headers` as the message to process.
 */
export async function fetchRawAirbnbEmailFromResend(emailId: string, apiKey: string): Promise<FetchRawEmailResult> {
  const resend = new Resend(apiKey);

  let result: Awaited<ReturnType<typeof resend.emails.receiving.get>>;
  try {
    result = await resend.emails.receiving.get(emailId);
  } catch {
    return { ok: false, outcome: "retry", reason: "resend_api_unreachable" };
  }

  const { data, error } = result;
  if (error) {
    if (error.statusCode === 404) return { ok: false, outcome: "not_found" };
    return { ok: false, outcome: "retry", reason: "resend_api_error" };
  }
  if (!data) return { ok: false, outcome: "retry", reason: "resend_api_error" };

  const downloadUrl = data.raw?.download_url;
  if (!downloadUrl) return { ok: false, outcome: "retry", reason: "missing_raw_url" };

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(downloadUrl);
  } catch {
    return { ok: false, outcome: "retry", reason: "invalid_raw_url" };
  }
  if (parsedUrl.protocol !== "https:") return { ok: false, outcome: "retry", reason: "invalid_raw_url" };

  let response: Response;
  try {
    response = await fetch(parsedUrl.toString());
  } catch {
    return { ok: false, outcome: "retry", reason: "download_failed" };
  }

  if (!response.ok) {
    if (response.status === 404) return { ok: false, outcome: "not_found" };
    return { ok: false, outcome: "retry", reason: "download_failed" };
  }

  return readBoundedResponseBody(response);
}
