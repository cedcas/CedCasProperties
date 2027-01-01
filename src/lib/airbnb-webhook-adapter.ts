/**
 * Provider-neutral inbound Airbnb-email webhook — request-body parsing.
 *
 * Deliberately has NO provider-specific knowledge (no Resend/Postmark/Cloudflare payload
 * shapes) and NEVER calls an external provider API — it only accepts what a generic
 * inbound-email gateway could plausibly hand us in an HTTP request body:
 *  1. Raw MIME (`Content-Type: message/rfc822`, `application/octet-stream`, or
 *     `text/plain`) — parsed with the existing `mailparser` dependency (already used by
 *     `src/lib/airbnb-email-imap.ts`).
 *  2. JSON, either `{ "raw": "<base64 raw MIME>" }` or structured fields
 *     `{ from, to, subject, date, messageId, text, html, headers }`.
 *
 * Also locates the best byte range to run DKIM verification against
 * (`src/lib/airbnb-webhook-dkim.ts`): the top-level message if IT carries a
 * `DKIM-Signature` header, else an attached `message/rfc822` part (the shape a true
 * forward-as-attachment produces) if one exists. See that module's header comment for
 * why headers found anywhere in the payload are never trusted on their own — only a
 * cryptographic result is.
 */

import "server-only";
import { simpleParser, type AddressObject } from "mailparser";
import { stripAngleBrackets } from "@/lib/email";

export interface ParsedInboundAirbnbEmail {
  /** Best candidate raw bytes to DKIM-verify against — `null` when none is available
   *  (a structured-JSON payload with no `raw` field can never be cryptographically
   *  verified by this webhook — see the route's trust-model doc comment). */
  dkimTarget: Buffer | null;
  messageId: string | null;
  emailDate: Date;
  subject: string;
  bodyText: string;
  fromAddress: string | null;
  returnPath: string | null;
}

function addressToString(addr: AddressObject | AddressObject[] | undefined): string | null {
  const first = Array.isArray(addr) ? addr[0] : addr;
  const value = first?.value?.[0];
  if (!value?.address) return null;
  return `${value.name ?? ""} <${value.address}>`.trim();
}

function headerValue(line: string): string {
  const idx = line.indexOf(":");
  return (idx === -1 ? line : line.slice(idx + 1)).trim();
}

async function hasDkimSignature(raw: Buffer): Promise<boolean> {
  try {
    const parsed = await simpleParser(raw);
    return (parsed.headerLines ?? []).some((h) => h.key === "dkim-signature");
  } catch {
    return false;
  }
}

/** Best-effort: locates an attached original message (a true forward-as-attachment). */
async function findAttachedOriginalMessage(
  attachments: { contentType?: string; content?: Buffer }[]
): Promise<Buffer | null> {
  const original = attachments.find((a) => a.contentType === "message/rfc822" && a.content);
  return original?.content ?? null;
}

async function parseRawMimeBuffer(raw: Buffer): Promise<ParsedInboundAirbnbEmail> {
  const parsed = await simpleParser(raw);
  const headerLines = parsed.headerLines ?? [];
  const returnPathLine = headerLines.find((h) => h.key === "return-path");

  let dkimTarget: Buffer | null = (await hasDkimSignature(raw)) ? raw : null;
  if (!dkimTarget) {
    dkimTarget = await findAttachedOriginalMessage(parsed.attachments ?? []);
  }

  return {
    dkimTarget,
    messageId: stripAngleBrackets(parsed.messageId ?? null),
    emailDate: parsed.date ?? new Date(),
    subject: parsed.subject ?? "",
    bodyText: (parsed.text ?? "").trim(),
    fromAddress: addressToString(parsed.from),
    returnPath: returnPathLine ? headerValue(returnPathLine.line) : null,
  };
}

interface StructuredJsonPayload {
  raw?: string;
  from?: string;
  to?: string;
  subject?: string;
  date?: string;
  messageId?: string;
  text?: string;
  html?: string;
  headers?: Record<string, string>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Crude HTML→text fallback, used only when a structured JSON payload has no `text` field. */
function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function parseStructuredJson(payload: StructuredJsonPayload): Promise<ParsedInboundAirbnbEmail> {
  const bodyText = payload.text?.trim() || (payload.html ? htmlToText(payload.html) : "");
  let emailDate = new Date();
  if (payload.date) {
    const parsedDate = new Date(payload.date);
    if (!Number.isNaN(parsedDate.getTime())) emailDate = parsedDate;
  }
  return {
    dkimTarget: null, // no raw bytes — cryptographic verification is impossible for this shape
    messageId: stripAngleBrackets(payload.messageId ?? null),
    emailDate,
    subject: payload.subject ?? "",
    bodyText,
    fromAddress: payload.from ?? null,
    returnPath: payload.headers?.["return-path"] ?? payload.headers?.["Return-Path"] ?? null,
  };
}

export type AdapterParseResult =
  | { ok: true; email: ParsedInboundAirbnbEmail }
  | { ok: false; reason: "unsupported_content_type" | "invalid_payload" };

const RAW_MIME_CONTENT_TYPES = ["message/rfc822", "application/octet-stream", "text/plain"];

/**
 * Parses an already-size-checked request body into a normalized inbound-email shape.
 * Never throws — a malformed/unsupported body is a typed `{ ok: false }` result.
 */
export async function parseAirbnbWebhookBody(body: Buffer, contentType: string): Promise<AdapterParseResult> {
  const normalizedType = contentType.split(";")[0].trim().toLowerCase();

  if (RAW_MIME_CONTENT_TYPES.includes(normalizedType)) {
    if (body.length === 0) return { ok: false, reason: "invalid_payload" };
    try {
      return { ok: true, email: await parseRawMimeBuffer(body) };
    } catch {
      return { ok: false, reason: "invalid_payload" };
    }
  }

  if (normalizedType === "application/json") {
    let json: unknown;
    try {
      json = JSON.parse(body.toString("utf8"));
    } catch {
      return { ok: false, reason: "invalid_payload" };
    }
    if (!isPlainObject(json)) return { ok: false, reason: "invalid_payload" };

    if (typeof json.raw === "string" && json.raw.trim()) {
      let rawBuffer: Buffer;
      try {
        rawBuffer = Buffer.from(json.raw, "base64");
      } catch {
        return { ok: false, reason: "invalid_payload" };
      }
      if (rawBuffer.length === 0) return { ok: false, reason: "invalid_payload" };
      try {
        return { ok: true, email: await parseRawMimeBuffer(rawBuffer) };
      } catch {
        return { ok: false, reason: "invalid_payload" };
      }
    }

    try {
      return { ok: true, email: await parseStructuredJson(json as StructuredJsonPayload) };
    } catch {
      return { ok: false, reason: "invalid_payload" };
    }
  }

  return { ok: false, reason: "unsupported_content_type" };
}
