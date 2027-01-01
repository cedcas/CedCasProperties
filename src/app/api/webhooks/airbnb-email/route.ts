import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parseAirbnbWebhookBody } from "@/lib/airbnb-webhook-adapter";
import type { ParsedInboundAirbnbEmail } from "@/lib/airbnb-webhook-adapter";
import {
  checkBearerAuth,
  checkSignatureAuth,
  evaluateInboundEmailAuthenticity,
  hasInboundSignatureHeader,
} from "@/lib/airbnb-webhook-auth";
import { processAirbnbSyncMessage } from "@/lib/airbnb-email-sync";
import {
  hasAnySvixHeader,
  verifyResendWebhookSignature,
  getResendEventType,
  getResendReceivedEmailId,
  fetchRawAirbnbEmailFromResend,
  SVIX_ID_HEADER,
  SVIX_TIMESTAMP_HEADER,
  SVIX_SIGNATURE_HEADER,
} from "@/lib/airbnb-resend-adapter";

/**
 * Provider-neutral inbound Airbnb-email webhook.
 *
 * The Owner has approved forwarding Airbnb "Reservation confirmed"/cancelled/altered
 * emails from Cedric's Titan mailbox to a dedicated inbound address
 * (`airbnb@in.haveninlipa.com`, domain `in.haveninlipa.com`, receiving only) so the
 * registry updates as reservations arrive, instead of waiting for the once-daily IMAP
 * cron (`GET /api/cron/sync-airbnb-emails`, DEC-054, unchanged — it stays as the backup
 * path). **The Owner has since chosen Resend inbound as the provider** (DEC-055
 * addendum) — a Resend webhook configured for `email.received` POSTs to
 * `https://haveninlipa.com/api/webhooks/airbnb-email`.
 *
 * ── Two request shapes, detected and routed before any other work ─────────────────────
 *  - **Resend** (`src/lib/airbnb-resend-adapter.ts`): detected by the presence of any
 *    `svix-id`/`svix-timestamp`/`svix-signature` header (Resend signs every webhook
 *    delivery with Svix). Resend's `email.received` event carries METADATA ONLY — the
 *    actual message is fetched separately via the Resend API and its signed
 *    `raw.download_url`, then fed into the SAME generic pipeline below. See that module's
 *    header comment for the full fetch/verify sequence.
 *  - **Generic** (`src/lib/airbnb-webhook-adapter.ts`, unchanged): every other request —
 *    raw MIME (`Content-Type: message/rfc822` | `application/octet-stream` |
 *    `text/plain`) or JSON (`{ "raw": "<base64 raw MIME>" }` or structured fields
 *    `{ from, to, subject, date, messageId, text, html, headers }`), authenticated by
 *    `AIRBNB_INBOUND_WEBHOOK_SECRET` exactly as before. Usable directly, or as the
 *    target of a different/future provider or relay.
 * Request bodies over `MAX_BODY_BYTES` are rejected (413) before parsing — Vercel's own
 * serverless request-body ceiling is ~4.5 MB; this route enforces a smaller limit itself
 * so the failure mode is a clean, typed response rather than a platform-level cutoff. The
 * Resend branch enforces its own separate 4 MiB cap on the downloaded raw email.
 *
 * ── Authentication — two independent, layered checks, Bearer checked before any read ──
 * See `src/lib/airbnb-webhook-auth.ts`'s header comment for the full trust-model
 * writeup. Summary:
 *  1. `AIRBNB_INBOUND_WEBHOOK_SECRET` (`Authorization: Bearer <secret>` or an
 *     HMAC-SHA256 signature in `X-Airbnb-Webhook-Signature: t=<ts>,v1=<hex>`) — proves
 *     the HTTP request came from the inbound gateway. FAILS CLOSED: if the env var is
 *     unset, every request gets `503` and nothing is ever processed — never a skipped
 *     check. A Bearer token is checked from headers alone, before any body is read —
 *     a caller presenting neither a valid Bearer nor a signature header is rejected
 *     `401` without ever touching the body (review fix, DEC-055). A caller attempting
 *     HMAC auth still needs the body read (to compute the signature), so that read is
 *     size-bounded via a streaming reader rather than buffering an unlimited body first.
 *  2. Cryptographic DKIM verification of the email content itself
 *     (`src/lib/airbnb-webhook-dkim.ts`) — proves the message was genuinely signed by
 *     Airbnb's own private key. A message that fails (1) is a flat `401`; a message
 *     that passes (1) but fails (2) is still recorded (via
 *     `processAirbnbSyncMessage`'s own `untrusted_source` path) and NEVER creates or
 *     modifies a `GuestStay` row — same shape as the existing IMAP cron's rejection
 *     path, returned here as `200 { outcome: "untrusted" }` (the HTTP call itself
 *     succeeded; the email just wasn't trusted). A TRANSIENT DNS failure during (2) is
 *     `503` with nothing recorded, so the provider retries instead of the message being
 *     permanently misclassified by a DNS hiccup.
 * A structured-JSON payload with no raw MIME bytes can NEVER pass check (2) — see the
 * auth module's doc comment for what must change once the provider is chosen.
 *
 * The Resend branch has its OWN two-step fail-closed auth, entirely separate from the
 * above (never shares `AIRBNB_INBOUND_WEBHOOK_SECRET`): `AIRBNB_RESEND_WEBHOOK_SECRET`
 * (Svix signature, checked BEFORE anything is fetched from Resend — unset is `503`,
 * invalid/missing is `401`) and `AIRBNB_RESEND_API_KEY` (only needed, and only checked,
 * once a verified event turns out to be `email.received`; unset is `503`). Passing the
 * Resend branch's own auth only proves the HTTP call came from Resend and that Resend
 * itself received SOME message addressed to `in.haveninlipa.com` — it still says nothing
 * about whether THAT message's content is genuine Airbnb mail. The fetched raw MIME goes
 * through the exact same DKIM check (2) above as any other raw-MIME delivery.
 *
 * ── Reuse, idempotency, one-way invariant ──────────────────────────────────────────────
 * Delegates entirely to `processAirbnbSyncMessage` (`src/lib/airbnb-email-sync.ts`,
 * DEC-049) for classification, extraction, matching, and the `GuestStay`/
 * `ProcessedAirbnbEmail` writes — the exact same function the daily IMAP cron calls.
 * That function's own `ProcessedAirbnbEmail.messageId` unique index makes an exact
 * redelivery (same Message-ID) a no-op; its match-by-`externalReservationCode`
 * (then by property+dates) logic is what prevents a SECOND `GuestStay` when the same
 * underlying reservation arrives once via this webhook and once via the IMAP cron (or
 * twice via this webhook with a forward that changed the Message-ID) — the second
 * call enriches the existing row instead of creating a new one. Never reads/writes
 * `Booking`, `AvailabilityBlock`, or `ExternalCalendarEvent` (DEC-049's one-way
 * invariant, unchanged). An UNTRUSTED webhook delivery is never persisted under its
 * real Message-ID either (review fix, DEC-055) — see `processAirbnbSyncMessage`'s own
 * comment — so it can never block a later genuine delivery of the same Message-ID.
 * The processed content always matches the verified bytes: when DKIM verified against
 * an attached original rather than the outer envelope, THAT candidate's own parsed
 * fields are what gets passed to `processAirbnbSyncMessage`, never the outer message's.
 *
 * ── Logging / responses — no PII, ever ─────────────────────────────────────────────────
 * Only outcome/classification/counts are logged or returned — never a guest name,
 * email, phone, subject, body, confirmation code, or secret. Errors are never echoed
 * back verbatim (could carry DB/host detail) — see `safeErrInfo`.
 */

const MAX_BODY_BYTES = 4 * 1024 * 1024; // 4 MiB — comfortably under Vercel's ~4.5 MB request-body ceiling

function safeErrInfo(err: unknown): { name: string; code?: string } {
  const name = err instanceof Error ? err.name : "UnknownError";
  const code = typeof (err as { code?: unknown })?.code === "string" ? (err as { code: string }).code : undefined;
  return code ? { name, code } : { name };
}

class PayloadTooLargeError extends Error {}

/**
 * Reads the request body, enforcing `maxBytes` WHILE reading rather than buffering an
 * unbounded body first — streams via `req.body`'s reader when available (every real
 * Next.js/Vercel request) and aborts as soon as the cap is exceeded. Falls back to
 * `req.arrayBuffer()` (then checks the length) when no readable stream is exposed, e.g.
 * a test double that mocks only `arrayBuffer()` — still correct, just not streaming.
 */
async function readBodyWithLimit(req: NextRequest, maxBytes: number): Promise<Buffer> {
  const body = (req as unknown as { body?: ReadableStream<Uint8Array> | null }).body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new PayloadTooLargeError();
        }
        chunks.push(value);
      }
    }
    return Buffer.concat(chunks.map((c) => Buffer.from(c)));
  }
  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length > maxBytes) throw new PayloadTooLargeError();
  return buf;
}

type ProviderLabel = "generic" | "resend";

/**
 * Shared tail end of both branches: runs the already-parsed email through the existing
 * DKIM content-authenticity check and `processAirbnbSyncMessage` (DEC-049), and builds
 * the no-PII response. `provider` is logged only (never part of the response body) so
 * an operator can tell which path a given log line came from.
 */
async function respondForParsedEmail(email: ParsedInboundAirbnbEmail, provider: ProviderLabel): Promise<NextResponse> {
  try {
    const authVerdict = await evaluateInboundEmailAuthenticity(email);

    if (!authVerdict.trusted && authVerdict.temporaryDnsFailure) {
      // Nothing is recorded — a transient DNS failure says nothing about the message's
      // authenticity, so the provider should retry rather than have it misclassified.
      return NextResponse.json({ error: "dns_temporarily_unavailable" }, { status: 503 });
    }

    // Process the candidate that actually verified (its own Subject/body/Message-ID/
    // Date/From), never the outer message's content just because it was untrusted.
    const effectiveEmail = authVerdict.trusted ? authVerdict.email : email;

    const result = await processAirbnbSyncMessage(
      prisma,
      { mode: "webhook_dkim", allowedForwarders: [] },
      {
        messageId: effectiveEmail.messageId,
        emailDate: effectiveEmail.emailDate,
        subject: effectiveEmail.subject,
        bodyText: effectiveEmail.bodyText,
        fromAddress: effectiveEmail.fromAddress,
        returnPath: effectiveEmail.returnPath,
        authenticationResults: [],
        receivedSpf: [],
        dkimSignatureDomains: [],
        dkimVerified: authVerdict.trusted,
        dkimAlignedDomain: authVerdict.trusted ? authVerdict.alignedDomain : null,
      }
    );

    console.log("[webhook] airbnb-email:", {
      provider,
      outcome: result.outcome,
      classification: result.classification,
      skippedAlreadyProcessed: result.skippedAlreadyProcessed,
      needsReview: result.needsReview,
    });

    return NextResponse.json({
      outcome: result.outcome,
      classification: result.classification,
      skippedAlreadyProcessed: result.skippedAlreadyProcessed,
      needsReview: result.needsReview,
    });
  } catch (err) {
    console.error("[webhook] airbnb-email failed:", { provider, ...safeErrInfo(err) });
    return NextResponse.json({ error: "processing_failed" }, { status: 500 });
  }
}

/**
 * Resend branch — see `src/lib/airbnb-resend-adapter.ts` and this route's own header
 * comment. Detected by the caller before this is invoked (any `svix-*` header present).
 */
async function handleResendDelivery(req: NextRequest): Promise<NextResponse> {
  const webhookSecret = process.env.AIRBNB_RESEND_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 503 });
  }

  const declaredLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
  }

  let rawBody: Buffer;
  try {
    rawBody = await readBodyWithLimit(req, MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
    }
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }

  // Signature is verified over the exact raw body BEFORE anything is parsed out of it
  // or fetched from Resend.
  const verdict = verifyResendWebhookSignature(
    rawBody,
    {
      id: req.headers.get(SVIX_ID_HEADER),
      timestamp: req.headers.get(SVIX_TIMESTAMP_HEADER),
      signature: req.headers.get(SVIX_SIGNATURE_HEADER),
    },
    webhookSecret
  );
  if (!verdict.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const eventType = getResendEventType(verdict.event);
  if (eventType !== "email.received") {
    console.log("[webhook] airbnb-email:", { provider: "resend", outcome: "ignored", eventType });
    return NextResponse.json({ outcome: "ignored" });
  }

  const emailId = getResendReceivedEmailId(verdict.event);
  if (!emailId) {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }

  const apiKey = process.env.AIRBNB_RESEND_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 503 });
  }

  const fetchResult = await fetchRawAirbnbEmailFromResend(emailId, apiKey);
  if (!fetchResult.ok) {
    if (fetchResult.outcome === "not_found") {
      // Permanent — the referenced email is gone; nothing to retry.
      console.log("[webhook] airbnb-email:", { provider: "resend", outcome: "ignored", reason: "not_found" });
      return NextResponse.json({ outcome: "ignored" });
    }
    if (fetchResult.outcome === "too_large") {
      console.error("[webhook] airbnb-email resend fetch failed:", { provider: "resend", reason: "too_large" });
      return NextResponse.json({ error: "raw_email_too_large" }, { status: 413 });
    }
    // Transient — ask Resend to retry the delivery later. Nothing is recorded.
    console.error("[webhook] airbnb-email resend fetch failed:", { provider: "resend", reason: fetchResult.reason });
    return NextResponse.json({ error: "resend_fetch_failed" }, { status: 502 });
  }

  const parsed = await parseAirbnbWebhookBody(fetchResult.raw, "message/rfc822");
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.reason }, { status: parsed.reason === "unsupported_content_type" ? 415 : 400 });
  }

  return respondForParsedEmail(parsed.email, "resend");
}

export async function POST(req: NextRequest) {
  // Any Svix header at all is an unambiguous signal this is a Resend delivery attempt —
  // Resend signs every webhook with Svix, and neither of the generic path's own
  // credentials (`Authorization: Bearer ...` / `X-Airbnb-Webhook-Signature`) use these
  // header names. Routed here before any other check, including before the generic
  // path's own fail-closed secret check.
  if (hasAnySvixHeader(req.headers)) {
    return handleResendDelivery(req);
  }

  const secret = process.env.AIRBNB_INBOUND_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 503 });
  }

  // Bearer is checked from headers alone — no body read yet. A caller with neither a
  // valid Bearer nor even an attempted signature header is rejected here, before a
  // single byte of the body is touched.
  const bearerOk = checkBearerAuth(req.headers, secret);
  if (!bearerOk && !hasInboundSignatureHeader(req.headers)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const declaredLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
  }

  let rawBody: Buffer;
  try {
    rawBody = await readBodyWithLimit(req, MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
    }
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }

  if (!bearerOk && !checkSignatureAuth(req.headers, rawBody, secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const contentType = req.headers.get("content-type") ?? "";
  const parsed = await parseAirbnbWebhookBody(rawBody, contentType);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.reason }, { status: parsed.reason === "unsupported_content_type" ? 415 : 400 });
  }

  return respondForParsedEmail(parsed.email, "generic");
}
