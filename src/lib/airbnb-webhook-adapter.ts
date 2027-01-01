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
 * Also produces every DKIM-checkable "candidate" message to try verification against
 * (`src/lib/airbnb-webhook-dkim.ts`): the top-level message, if IT carries a
 * `DKIM-Signature` header, AND an attached `message/rfc822` part (the shape a true
 * forward-as-attachment produces), if one exists — in that order. Both are offered
 * (review fix, DEC-055): a Titan (or other) forwarding hop commonly adds ITS OWN
 * DKIM-Signature to the outer message, which would otherwise short-circuit verification
 * before ever trying the attached original that actually carries Airbnb's signature.
 * Critically, whichever candidate's signature verifies is also the one whose OWN parsed
 * fields (From/Subject/Message-ID/Date/body) get processed — never the outer message's
 * fields merely because ITS bytes happened to be the ones on disk first. See that
 * module's header comment for why headers found anywhere in the payload are never
 * trusted on their own — only a cryptographic result is.
 */

import "server-only";
import { simpleParser, type AddressObject } from "mailparser";
import { stripAngleBrackets } from "@/lib/email";

/** One DKIM-checkable message — either the outer delivered message, or an attached
 *  original (`message/rfc822`). `raw` is the exact bytes to verify against; every other
 *  field is THIS message's own parsed content, to be used for processing if and only if
 *  `raw` is the candidate that actually verifies. */
export interface InboundEmailVariant {
  raw: Buffer;
  messageId: string | null;
  emailDate: Date;
  subject: string;
  bodyText: string;
  fromAddress: string | null;
  returnPath: string | null;
}

export interface ParsedInboundAirbnbEmail {
  /** Default/fallback fields — the outer message for raw MIME, or the payload's own
   *  fields for structured JSON. Used only when nothing in `candidates` verifies (the
   *  message stays untrusted either way, but something stable is needed for the
   *  already-processed dedupe lookup). */
  messageId: string | null;
  emailDate: Date;
  subject: string;
  bodyText: string;
  fromAddress: string | null;
  returnPath: string | null;
  /** Ordered DKIM-checkable candidates, outer message first (if self-signed) then an
   *  attached original (if present). Empty for a structured-JSON-only payload — no raw
   *  bytes exist to verify, so it can never be cryptographically trusted. */
  candidates: InboundEmailVariant[];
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
function findAttachedOriginalMessage(attachments: { contentType?: string; content?: Buffer }[]): Buffer | null {
  const original = attachments.find((a) => a.contentType === "message/rfc822" && a.content);
  return original?.content ?? null;
}

async function parseVariant(raw: Buffer): Promise<InboundEmailVariant> {
  const parsed = await simpleParser(raw);
  const headerLines = parsed.headerLines ?? [];
  const returnPathLine = headerLines.find((h) => h.key === "return-path");
  return {
    raw,
    messageId: stripAngleBrackets(parsed.messageId ?? null),
    emailDate: parsed.date ?? new Date(),
    subject: parsed.subject ?? "",
    bodyText: (parsed.text ?? "").trim(),
    fromAddress: addressToString(parsed.from),
    returnPath: returnPathLine ? headerValue(returnPathLine.line) : null,
  };
}

async function parseRawMimeBuffer(raw: Buffer): Promise<ParsedInboundAirbnbEmail> {
  const outer = await parseVariant(raw);
  const parsedOuter = await simpleParser(raw);

  const candidates: InboundEmailVariant[] = [];
  if (await hasDkimSignature(raw)) candidates.push(outer);

  const attachedRaw = findAttachedOriginalMessage(parsedOuter.attachments ?? []);
  if (attachedRaw) {
    try {
      candidates.push(await parseVariant(attachedRaw));
    } catch {
      // Unparsable attachment — simply not offered as a verification candidate.
    }
  }

  return { ...outer, candidates };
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

/** Validates every structured-JSON field is the type `parseStructuredJson` expects
 *  (string, or absent) — a wrong-typed field (e.g. `subject: 123`) must produce a typed
 *  `400 invalid_payload`, never an uncaught exception from `.trim()`/string ops below. */
function isValidStructuredPayload(json: Record<string, unknown>): boolean {
  const isOptionalString = (v: unknown) => v === undefined || typeof v === "string";
  if (!isOptionalString(json.raw)) return false;
  if (!isOptionalString(json.from)) return false;
  if (!isOptionalString(json.to)) return false;
  if (!isOptionalString(json.subject)) return false;
  if (!isOptionalString(json.date)) return false;
  if (!isOptionalString(json.messageId)) return false;
  if (!isOptionalString(json.text)) return false;
  if (!isOptionalString(json.html)) return false;
  if (json.headers !== undefined) {
    if (!isPlainObject(json.headers)) return false;
    for (const value of Object.values(json.headers)) {
      if (typeof value !== "string") return false;
    }
  }
  return true;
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

function parseStructuredJson(payload: StructuredJsonPayload): ParsedInboundAirbnbEmail {
  const bodyText = payload.text?.trim() || (payload.html ? htmlToText(payload.html) : "");
  let emailDate = new Date();
  if (payload.date) {
    const parsedDate = new Date(payload.date);
    if (!Number.isNaN(parsedDate.getTime())) emailDate = parsedDate;
  }
  return {
    messageId: stripAngleBrackets(payload.messageId ?? null),
    emailDate,
    subject: payload.subject ?? "",
    bodyText,
    fromAddress: payload.from ?? null,
    returnPath: payload.headers?.["return-path"] ?? payload.headers?.["Return-Path"] ?? null,
    candidates: [], // no raw bytes — cryptographic verification is impossible for this shape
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
    if (!isValidStructuredPayload(json)) return { ok: false, reason: "invalid_payload" };
    const payload = json as StructuredJsonPayload;

    if (typeof payload.raw === "string" && payload.raw.trim()) {
      let rawBuffer: Buffer;
      try {
        rawBuffer = Buffer.from(payload.raw, "base64");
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
      return { ok: true, email: parseStructuredJson(payload) };
    } catch {
      return { ok: false, reason: "invalid_payload" };
    }
  }

  return { ok: false, reason: "unsupported_content_type" };
}
