import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { parseAirbnbWebhookBody } from "@/lib/airbnb-webhook-adapter";
import { verifyInboundGatewaySecret, evaluateInboundEmailAuthenticity } from "@/lib/airbnb-webhook-auth";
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
 * ── Authentication — two independent, layered checks ──────────────────────────────────
 * See `src/lib/airbnb-webhook-auth.ts`'s header comment for the full trust-model
 * writeup. Summary:
 *  1. `AIRBNB_INBOUND_WEBHOOK_SECRET` (`Authorization: Bearer <secret>` or an
 *     HMAC-SHA256 signature in `X-Airbnb-Webhook-Signature: t=<ts>,v1=<hex>`) — proves
 *     the HTTP request came from the inbound gateway. FAILS CLOSED: if the env var is
 *     unset, every request gets `503` and nothing is ever processed — never a skipped
 *     check. A present-but-wrong credential is `401`.
 *  2. Cryptographic DKIM verification of the email content itself
 *     (`src/lib/airbnb-webhook-dkim.ts`) — proves the message was genuinely signed by
 *     Airbnb's own private key. A message that fails (1) is a flat `401`; a message
 *     that passes (1) but fails (2) is still recorded (via
 *     `processAirbnbSyncMessage`'s own `untrusted_source` path) and NEVER creates or
 *     modifies a `GuestStay` row — same shape as the existing IMAP cron's rejection
 *     path, returned here as `200 { outcome: "untrusted" }` (the HTTP call itself
 *     succeeded; the email just wasn't trusted).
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
 * invariant, unchanged).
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

export async function POST(req: NextRequest) {
  const declaredLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
  }

  let rawBody: Buffer;
  try {
    rawBody = Buffer.from(await req.arrayBuffer());
  } catch {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }
  if (rawBody.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
  }

  const gatewayAuth = verifyInboundGatewaySecret(req.headers, rawBody);
  if (!gatewayAuth.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: gatewayAuth.status });
  }

  const contentType = req.headers.get("content-type") ?? "";
  const parsed = await parseAirbnbWebhookBody(rawBody, contentType);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.reason }, { status: parsed.reason === "unsupported_content_type" ? 415 : 400 });
  }

  try {
    const authVerdict = await evaluateInboundEmailAuthenticity(parsed.email);

    const result = await processAirbnbSyncMessage(
      prisma,
      { mode: "webhook_dkim", allowedForwarders: [] },
      {
        messageId: parsed.email.messageId,
        emailDate: parsed.email.emailDate,
        subject: parsed.email.subject,
        bodyText: parsed.email.bodyText,
        fromAddress: parsed.email.fromAddress,
        returnPath: parsed.email.returnPath,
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
