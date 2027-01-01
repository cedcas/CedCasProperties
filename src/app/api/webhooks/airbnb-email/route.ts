import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parseAirbnbWebhookBody } from "@/lib/airbnb-webhook-adapter";
import {
  checkBearerAuth,
  checkSignatureAuth,
  evaluateInboundEmailAuthenticity,
  hasInboundSignatureHeader,
} from "@/lib/airbnb-webhook-auth";
import { processAirbnbSyncMessage } from "@/lib/airbnb-email-sync";

/**
 * Provider-neutral inbound Airbnb-email webhook.
 *
 * The Owner has approved forwarding Airbnb "Reservation confirmed"/cancelled/altered
 * emails from Cedric's Titan mailbox to a dedicated inbound address (e.g.
 * `airbnb@in.haveninlipa.com`) so the registry updates as reservations arrive, instead
 * of waiting for the once-daily IMAP cron (`GET /api/cron/sync-airbnb-emails`, DEC-054,
 * unchanged — it stays as the backup path). The inbound PROVIDER (Resend inbound,
 * Postmark inbound, Cloudflare Email Worker, ...) has not been chosen yet — this route
 * is the provider-neutral part only: it never calls an external provider API, and all
 * provider-specific payload adaptation is expected to live in
 * `src/lib/airbnb-webhook-adapter.ts` as a later addition, not here.
 *
 * ── Request formats accepted (src/lib/airbnb-webhook-adapter.ts) ──────────────────────
 *  - Raw MIME: `Content-Type: message/rfc822` | `application/octet-stream` | `text/plain`,
 *    body = the raw email bytes.
 *  - JSON: `{ "raw": "<base64 raw MIME>" }`, or structured fields
 *    `{ from, to, subject, date, messageId, text, html, headers }`.
 * Request bodies over `MAX_BODY_BYTES` are rejected (413) before parsing — Vercel's own
 * serverless request-body ceiling is ~4.5 MB; this route enforces a smaller limit itself
 * so the failure mode is a clean, typed response rather than a platform-level cutoff.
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

export async function POST(req: NextRequest) {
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

  try {
    const authVerdict = await evaluateInboundEmailAuthenticity(parsed.email);

    if (!authVerdict.trusted && authVerdict.temporaryDnsFailure) {
      // Nothing is recorded — a transient DNS failure says nothing about the message's
      // authenticity, so the provider should retry rather than have it misclassified.
      return NextResponse.json({ error: "dns_temporarily_unavailable" }, { status: 503 });
    }

    // Process the candidate that actually verified (its own Subject/body/Message-ID/
    // Date/From), never the outer message's content just because it was untrusted.
    const effectiveEmail = authVerdict.trusted ? authVerdict.email : parsed.email;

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
    console.error("[webhook] airbnb-email failed:", safeErrInfo(err));
    return NextResponse.json({ error: "processing_failed" }, { status: 500 });
  }
}
