/**
 * Shared tail end of every inbound Airbnb-email webhook delivery path (currently
 * Hostinger only, `src/app/api/webhooks/airbnb-email/hostinger/route.ts` — the
 * provider-neutral generic route and its Resend branch were retired 2027-01-02, see
 * DEC-055's Jan 2 addendum) — runs the already-parsed email through the existing DKIM
 * content-authenticity check (`evaluateInboundEmailAuthenticity`) and
 * `processAirbnbSyncMessage` (DEC-049), and builds the no-PII response. Extracted to its
 * own module so every provider shares exactly one code path for this logic rather than
 * drifting copies — kept as its own module even with a single current caller, in case a
 * future provider is added again.
 *
 * Dedupe identity for a DKIM-verified delivery is the signature-derived `dedupeKey`
 * (`sha256(b=|bh=)`), NEVER the message's Message-ID — see `airbnb-webhook-dkim.ts`'s
 * header comment. An untrusted delivery is never persisted under any identity at all
 * (`processAirbnbSyncMessage`'s `webhook_dkim`-mode behavior, DEC-055 review fix).
 */
import "server-only";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import type { ParsedInboundAirbnbEmail } from "@/lib/airbnb-webhook-adapter";
import { evaluateInboundEmailAuthenticity } from "@/lib/airbnb-webhook-auth";
import { processAirbnbSyncMessage } from "@/lib/airbnb-email-sync";

export const MAX_BODY_BYTES = 4 * 1024 * 1024; // 4 MiB — comfortably under Vercel's ~4.5 MB request-body ceiling

export function safeErrInfo(err: unknown): { name: string; code?: string } {
  const name = err instanceof Error ? err.name : "UnknownError";
  const code = typeof (err as { code?: unknown })?.code === "string" ? (err as { code: string }).code : undefined;
  return code ? { name, code } : { name };
}

export class PayloadTooLargeError extends Error {}

/**
 * Reads a `Request`/`NextRequest`-shaped body, enforcing `maxBytes` WHILE reading rather
 * than buffering an unbounded body first — streams via `req.body`'s reader when
 * available and aborts as soon as the cap is exceeded. Falls back to `req.arrayBuffer()`
 * (then checks the length) when no readable stream is exposed, e.g. a test double that
 * mocks only `arrayBuffer()` — still correct, just not streaming.
 */
export async function readBodyWithLimit(req: { body?: ReadableStream<Uint8Array> | null; arrayBuffer(): Promise<ArrayBuffer> }, maxBytes: number): Promise<Buffer> {
  const body = req.body;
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

export type ProviderLabel = "hostinger";

/**
 * Runs the already-parsed email through the existing DKIM content-authenticity check and
 * `processAirbnbSyncMessage` (DEC-049), and builds the no-PII response. `provider` is
 * logged only (never part of the response body) so an operator can tell which path a
 * given log line came from.
 */
export async function respondForParsedEmail(email: ParsedInboundAirbnbEmail, provider: ProviderLabel): Promise<NextResponse> {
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

    // DKIM does not require Message-ID to be signed, so it is never trustworthy as this
    // delivery's dedupe identity — use the signature-derived `dedupeKey` instead for a
    // verified message (see `airbnb-webhook-dkim.ts`'s header comment). An untrusted
    // message is never persisted under its Message-ID anyway (webhook_dkim mode, see
    // `processAirbnbSyncMessage`), so its `messageId` here is inert either way.
    const dedupeMessageId = authVerdict.trusted ? authVerdict.dedupeKey : effectiveEmail.messageId;

    const result = await processAirbnbSyncMessage(
      prisma,
      { mode: "webhook_dkim", allowedForwarders: [] },
      {
        messageId: dedupeMessageId,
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
