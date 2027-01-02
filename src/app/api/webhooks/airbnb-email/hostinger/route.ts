import { NextRequest, NextResponse } from "next/server";
import { parseAirbnbWebhookBody } from "@/lib/airbnb-webhook-adapter";
import {
  locateAndFetchHostingerMessage,
  parseHostingerWebhookPayload,
  verifyHostingerBearerAuth,
} from "@/lib/airbnb-hostinger-adapter";
import { MAX_BODY_BYTES, PayloadTooLargeError, readBodyWithLimit, respondForParsedEmail } from "@/lib/airbnb-webhook-respond";

/**
 * Hostinger Email mailbox-webhook delivery of Airbnb reservation emails sent to
 * `customerservice@haveninlipa.com` — `POST /api/webhooks/airbnb-email/hostinger`.
 *
 * This is now the ONLY inbound Airbnb-email webhook route — a prior provider-neutral
 * route at `POST /api/webhooks/airbnb-email` (with a generic branch and a Resend
 * branch) was retired 2027-01-02 (never wired to a working forwarding setup; the Owner
 * replaced it with this Hostinger native mailbox webhook — see DEC-055's Jan 2
 * addendum). This route was originally kept dedicated rather than a branch of that one
 * because Hostinger authenticates with `Authorization: Bearer <secret>`, the same HTTP
 * mechanism that route's own gateway secret used — sharing one handler would have made
 * it impossible to tell which secret a given Bearer token was supposed to be checked
 * against without trying both. See `src/lib/airbnb-hostinger-adapter.ts` for the full
 * locate/fetch/disambiguation design.
 *
 * ── Auth (fails closed) ──────────────────────────────────────────────────────────────
 * `AIRBNB_HOSTINGER_WEBHOOK_SECRET` — unset is `503` (never a skipped check); present but
 * wrong/missing `Authorization: Bearer` is `401`. Checked from headers alone, before any
 * body is read (same review-fix posture as the generic route).
 *
 * ── Payload / fetch ───────────────────────────────────────────────────────────────────
 * Hostinger's `message.received` event carries METADATA ONLY (`from`/`subject`/
 * `thread_id`, possibly `uid`/`folder`/a message-id field/`date`) — never raw MIME. Any
 * OTHER verified event type is `200 { outcome: "ignored" }`, no fetch attempted.
 * `AIRBNB_HOSTINGER_MAIL_API_KEY` / `AIRBNB_HOSTINGER_MAILBOX_ID` are required to fetch
 * the byte-exact original via Hostinger's `/source` endpoint (read-only, Seen flag
 * unaffected) — either unset is `503`. The located raw RFC822 bytes then flow through
 * the EXACT SAME provider-neutral pipeline (`parseAirbnbWebhookBody` →
 * `evaluateInboundEmailAuthenticity`'s cryptographic DKIM check →
 * `processAirbnbSyncMessage`, DEC-049) every other delivery path uses — DKIM
 * verification and the `GuestStay` one-way invariant remain in force unchanged.
 *
 * ── Failure classification ───────────────────────────────────────────────────────────
 * A transient Hostinger API failure (network error, non-404 error status, an ambiguous
 * or unidentifiable candidate — see the adapter module) is `502`, nothing written, so
 * Hostinger's own retry logic gets another chance. A genuinely deleted/moved message
 * (a direct-by-UID fetch 404) is `200 { outcome: "ignored" }` — permanent, nothing to
 * retry. Request bodies over `MAX_BODY_BYTES` (4 MiB) are rejected `413`; the fetched
 * raw email is independently bounded at the same 4 MiB by the adapter module.
 *
 * ── Logging ───────────────────────────────────────────────────────────────────────────
 * Only `provider: "hostinger"` plus outcome/classification/an internal reason CODE are
 * ever logged — never a guest name, email, phone, subject, body, confirmation code, or
 * secret. Shared with every other provider via `respondForParsedEmail`
 * (`src/lib/airbnb-webhook-respond.ts`).
 *
 * Does not change the daily IMAP cron's schedule (`sync-airbnb-emails`, DEC-054) — this
 * route is purely additive, an alternate delivery path feeding the same pipeline.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.AIRBNB_HOSTINGER_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 503 });
  }

  // Header-only auth — no body read yet, so an unauthenticated caller can never force a
  // body allocation (same posture as the generic webhook route).
  if (!verifyHostingerBearerAuth(req.headers, secret)) {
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

  const parsedPayload = parseHostingerWebhookPayload(rawBody);
  if (!parsedPayload.ok) {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }
  const { payload } = parsedPayload;

  if (payload.event !== "message.received") {
    console.log("[webhook] airbnb-email:", { provider: "hostinger", outcome: "ignored", event: payload.event });
    return NextResponse.json({ outcome: "ignored" });
  }

  if (!payload.message) {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }

  const apiKey = process.env.AIRBNB_HOSTINGER_MAIL_API_KEY;
  const mailboxId = process.env.AIRBNB_HOSTINGER_MAILBOX_ID;
  if (!apiKey || !mailboxId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 503 });
  }

  const located = await locateAndFetchHostingerMessage({ mailboxId, apiKey, message: payload.message });

  if (located.outcome === "not_found") {
    // Permanent — the referenced message genuinely no longer exists there; nothing to retry.
    console.log("[webhook] airbnb-email:", { provider: "hostinger", outcome: "ignored", reason: "not_found" });
    return NextResponse.json({ outcome: "ignored" });
  }
  if (located.outcome === "retry") {
    // Transient, or an unresolved ambiguity — never guess which reservation this is.
    console.error("[webhook] airbnb-email hostinger fetch failed:", { provider: "hostinger", reason: located.reason });
    return NextResponse.json({ error: "hostinger_fetch_failed" }, { status: 502 });
  }

  const parsed = await parseAirbnbWebhookBody(located.raw, "message/rfc822");
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.reason }, { status: parsed.reason === "unsupported_content_type" ? 415 : 400 });
  }

  return respondForParsedEmail(parsed.email, "hostinger");
}
