/**
 * Hostinger Email mailbox-webhook half of the inbound Airbnb-email pipeline
 * (`src/app/api/webhooks/airbnb-email/hostinger/route.ts`). A dedicated route/module,
 * NOT a branch of the generic webhook route — Hostinger's `Authorization: Bearer
 * <secret>` auth would otherwise be indistinguishable from the generic path's own
 * `AIRBNB_INBOUND_WEBHOOK_SECRET` Bearer check, and from nothing at all on the Resend
 * branch (which is detected by Svix headers, not Bearer). Keeping it a separate route
 * means three independent secrets can never be confused with one another.
 *
 * ── What Hostinger actually sends ───────────────────────────────────────────────────────
 * The `message.received` webhook JSON body carries METADATA ONLY, never raw MIME — a
 * published example is `{"event":"message.received","mailbox":"agent@yourdomain.com",
 * "message":{"from":"customer@example.com","subject":"...","thread_id":"thr_..."}}`. The
 * real payload may carry more fields (`uid`, `folder`/`path`, a message-id field, `date`)
 * — this module accepts them when present but never requires any field beyond `event`
 * and (for `message.received`) `message.from`/`message.subject`, since those extra
 * fields are undocumented and Hostinger could omit or rename them without notice.
 *
 * ── Fetching the byte-exact original ────────────────────────────────────────────────────
 * Raw RFC822 is fetched WITHOUT changing the Seen flag via
 * `GET https://api.mail.hostinger.com/api/v1/mailboxes/{mailboxId}/folders/{folder}/
 * messages/{uid}/source` (`Authorization: Bearer <AIRBNB_HOSTINGER_MAIL_API_KEY>`,
 * response `message/rfc822`). Only `https://api.mail.hostinger.com` is ever contacted —
 * the base URL is a constant, never derived from request/payload input.
 *
 * ── Locating the message ────────────────────────────────────────────────────────────────
 * If the payload already carries `uid` + `folder`, that's used directly — no search
 * needed. Otherwise this searches `INBOX` (`POST .../messages/search`, filters:
 * `subject`/`from`/`since`/`header`/`text`):
 *   1. If the payload carries a message-id field, search by `header: "Message-Id:<id>"`
 *      (an exact single match is used directly).
 *   2. Otherwise, search recent messages by `from`, then keep only those whose `subject`
 *      exactly equals the payload's subject, then take the newest (by `date`) among
 *      those. If more than one candidate ties for newest (identical subject AND date —
 *      the ambiguous case the task calls out), this NEVER guesses: every tied candidate
 *      is fetched and run through the existing DKIM/Airbnb-authenticity check
 *      (`evaluateInboundEmailAuthenticity`, reusing the exact same cryptographic
 *      verification the generic/Resend webhooks use), and only proceeds if EXACTLY ONE
 *      of them turns out to be genuine Airbnb mail. Zero or more than one genuine
 *      candidate is reported as a retryable condition — never processed.
 * A search returning zero matches is treated as retryable (Hostinger's search index may
 * simply not have caught up with a webhook delivered moments earlier), not a permanent
 * "not found" — that classification is reserved for a direct-by-UID fetch that itself
 * 404s (the message genuinely no longer exists at that location, e.g. deleted/moved).
 */
import "server-only";
import crypto from "node:crypto";
import { parseAirbnbWebhookBody, type ParsedInboundAirbnbEmail } from "@/lib/airbnb-webhook-adapter";
import { evaluateInboundEmailAuthenticity } from "@/lib/airbnb-webhook-auth";

export const HOSTINGER_API_BASE = "https://api.mail.hostinger.com";
const DEFAULT_SEARCH_FOLDER = "INBOX";
const MAX_RAW_EMAIL_BYTES = 4 * 1024 * 1024; // 4 MiB

// ── Auth ────────────────────────────────────────────────────────────────────────────────

/** Constant-time string comparison. Returns `false` (never throws) on a length mismatch. */
function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

type HeaderReader = { get(name: string): string | null };

/** Header-only: verifies the exact `Authorization: Bearer <secret>` Hostinger sends. */
export function verifyHostingerBearerAuth(headers: HeaderReader, secret: string): boolean {
  const header = headers.get("authorization");
  if (!header) return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return false;
  return timingSafeEqualStrings(match[1].trim(), secret);
}

// ── Payload parsing ────────────────────────────────────────────────────────────────────

export interface HostingerWebhookMessage {
  from: string | null;
  subject: string | null;
  threadId: string | null;
  uid: number | null;
  folder: string | null;
  messageId: string | null;
  date: Date | null;
}

export interface HostingerWebhookPayload {
  event: string;
  mailbox: string | null;
  message: HostingerWebhookMessage | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function asUid(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}

function asDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Parses the Hostinger `message.received` webhook JSON body. Never throws — a malformed
 * body is `{ ok: false }`. Accepts undocumented field-name variants defensively
 * (`message.folder`/`message.path`; `message.messageId`/`message.message_id`/
 * `message.id`) without ever REQUIRING any of them.
 */
export function parseHostingerWebhookPayload(body: Buffer): { ok: true; payload: HostingerWebhookPayload } | { ok: false } {
  let json: unknown;
  try {
    json = JSON.parse(body.toString("utf8"));
  } catch {
    return { ok: false };
  }
  if (!isPlainObject(json)) return { ok: false };
  const event = asString(json.event);
  if (!event) return { ok: false };

  const rawMessage = json.message;
  let message: HostingerWebhookMessage | null = null;
  if (isPlainObject(rawMessage)) {
    message = {
      from: asString(rawMessage.from),
      subject: asString(rawMessage.subject),
      threadId: asString(rawMessage.thread_id) ?? asString(rawMessage.threadId),
      uid: asUid(rawMessage.uid),
      folder: asString(rawMessage.folder) ?? asString(rawMessage.path),
      messageId: asString(rawMessage.messageId) ?? asString(rawMessage.message_id) ?? asString(rawMessage.id),
      date: asDate(rawMessage.date),
    };
  }

  return { ok: true, payload: { event, mailbox: asString(json.mailbox), message } };
}

// ── Raw-message fetch ──────────────────────────────────────────────────────────────────

export type HostingerFetchResult =
  | { ok: true; raw: Buffer }
  | { ok: false; outcome: "not_found" } // permanent — retrying would never change the outcome
  | { ok: false; outcome: "too_large" }
  | { ok: false; outcome: "retry"; reason: string }; // transient — caller should ask Hostinger to retry

async function readBoundedResponseBody(response: Response): Promise<HostingerFetchResult> {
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
 * Fetches the byte-exact raw RFC822 message, without changing the Seen flag (Hostinger's
 * own `/source` endpoint is read-only by design). Only ever contacts
 * `https://api.mail.hostinger.com` — the base URL is a module constant, never derived
 * from request/payload input; `mailboxId`/`folder` are percent-encoded into the path.
 */
export async function fetchHostingerRawMessage(params: {
  mailboxId: string;
  folder: string;
  uid: number;
  apiKey: string;
}): Promise<HostingerFetchResult> {
  const url = `${HOSTINGER_API_BASE}/api/v1/mailboxes/${encodeURIComponent(params.mailboxId)}/folders/${encodeURIComponent(
    params.folder
  )}/messages/${encodeURIComponent(String(params.uid))}/source`;

  let response: Response;
  try {
    response = await fetch(url, { headers: { Authorization: `Bearer ${params.apiKey}` } });
  } catch {
    return { ok: false, outcome: "retry", reason: "hostinger_api_unreachable" };
  }

  if (!response.ok) {
    if (response.status === 404) return { ok: false, outcome: "not_found" };
    return { ok: false, outcome: "retry", reason: `hostinger_api_error_${response.status}` };
  }

  return readBoundedResponseBody(response);
}

// ── Search (used only when the payload doesn't already carry uid+folder) ────────────────

export interface HostingerMessageSummary {
  uid: number;
  path: string;
  date: Date | null;
  subject: string | null;
  from: string | null;
  messageId: string | null;
}

export type HostingerSearchResult =
  | { ok: true; messages: HostingerMessageSummary[] }
  | { ok: false; reason: string }; // always treated as retryable by the caller

function parseMessageSummary(value: unknown): HostingerMessageSummary | null {
  if (!isPlainObject(value)) return null;
  const uid = asUid(value.uid);
  const path = asString(value.path) ?? asString(value.folder);
  if (uid === null || !path) return null;
  return {
    uid,
    path,
    date: asDate(value.date),
    subject: asString(value.subject),
    from: asString(value.from),
    messageId: asString(value.messageId) ?? asString(value.message_id),
  };
}

/** Accepts either a bare JSON array response or a `{ messages: [...] }` /
 *  `{ data: [...] }` wrapper — the exact response envelope isn't documented, and this
 *  never requires a specific one; an unrecognized shape is just "zero results." */
function parseSearchResponseBody(json: unknown): HostingerMessageSummary[] {
  const list = Array.isArray(json)
    ? json
    : isPlainObject(json) && Array.isArray(json.messages)
      ? json.messages
      : isPlainObject(json) && Array.isArray(json.data)
        ? json.data
        : [];
  return list.map(parseMessageSummary).filter((m): m is HostingerMessageSummary => m !== null);
}

export async function searchHostingerMessages(params: {
  mailboxId: string;
  folder: string;
  apiKey: string;
  filters: { subject?: string; from?: string; since?: Date; header?: string; text?: string };
}): Promise<HostingerSearchResult> {
  const url = `${HOSTINGER_API_BASE}/api/v1/mailboxes/${encodeURIComponent(params.mailboxId)}/folders/${encodeURIComponent(
    params.folder
  )}/messages/search`;

  const body: Record<string, string> = {};
  if (params.filters.subject) body.subject = params.filters.subject;
  if (params.filters.from) body.from = params.filters.from;
  if (params.filters.since) body.since = params.filters.since.toISOString();
  if (params.filters.header) body.header = params.filters.header;
  if (params.filters.text) body.text = params.filters.text;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${params.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, reason: "hostinger_api_unreachable" };
  }
  if (!response.ok) return { ok: false, reason: `hostinger_api_error_${response.status}` };

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    return { ok: false, reason: "hostinger_api_invalid_response" };
  }
  return { ok: true, messages: parseSearchResponseBody(json) };
}

// ── Locate + fetch orchestration ─────────────────────────────────────────────────────────

export type HostingerLocateAndFetchResult =
  | { outcome: "found"; raw: Buffer }
  | { outcome: "not_found" }
  | { outcome: "retry"; reason: string };

const RECENT_SEARCH_LOOKBACK_MS = 2 * 24 * 60 * 60 * 1000; // 2 days — bounds the candidate set

/**
 * Locates and fetches the raw message described by a `message.received` payload.
 * Never guesses when more than one candidate is plausible — see this module's header
 * comment for the exact disambiguation rule.
 */
export async function locateAndFetchHostingerMessage(params: {
  mailboxId: string;
  apiKey: string;
  message: HostingerWebhookMessage;
}): Promise<HostingerLocateAndFetchResult> {
  const { mailboxId, apiKey, message } = params;

  // 1. The payload already told us exactly where the message is.
  if (message.uid !== null && message.folder) {
    return toLocateResult(await fetchHostingerRawMessage({ mailboxId, folder: message.folder, uid: message.uid, apiKey }));
  }

  const folder = DEFAULT_SEARCH_FOLDER;

  // 2. Prefer an exact Message-ID header search when the payload has one.
  if (message.messageId) {
    const result = await searchHostingerMessages({
      mailboxId,
      folder,
      apiKey,
      filters: { header: `Message-Id:${message.messageId}` },
    });
    if (!result.ok) return { outcome: "retry", reason: result.reason };
    if (result.messages.length === 1) {
      return toLocateResult(await fetchHostingerRawMessage({ mailboxId, folder, uid: result.messages[0].uid, apiKey }));
    }
    if (result.messages.length > 1) {
      return disambiguateByDkim({ mailboxId, apiKey, candidates: result.messages });
    }
    // No Message-ID match — fall through to from/subject matching below.
  }

  // 3. Match by From + exact Subject among recent messages; newest wins.
  if (!message.from && !message.subject) {
    return { outcome: "retry", reason: "insufficient_payload_fields" };
  }
  const since = new Date(Date.now() - RECENT_SEARCH_LOOKBACK_MS);
  const result = await searchHostingerMessages({
    mailboxId,
    folder,
    apiKey,
    filters: { from: message.from ?? undefined, subject: message.subject ?? undefined, since },
  });
  if (!result.ok) return { outcome: "retry", reason: result.reason };

  const exactSubject = message.subject ? result.messages.filter((m) => m.subject === message.subject) : result.messages;
  if (exactSubject.length === 0) {
    // The search may simply not have caught up yet with a webhook delivered moments
    // ago — never treated as a permanent "not found" the way a direct-by-UID 404 is.
    return { outcome: "retry", reason: "no_matching_message_found" };
  }

  const newestTimeMs = Math.max(...exactSubject.map((m) => m.date?.getTime() ?? 0));
  const newest = exactSubject.filter((m) => (m.date?.getTime() ?? 0) === newestTimeMs);

  if (newest.length === 1) {
    return toLocateResult(await fetchHostingerRawMessage({ mailboxId, folder, uid: newest[0].uid, apiKey }));
  }
  // Ambiguous: more than one candidate shares the same (newest) subject/date — never
  // guess which reservation this is. Disambiguate cryptographically, or give up safely.
  return disambiguateByDkim({ mailboxId, apiKey, candidates: newest });
}

function toLocateResult(fetchResult: HostingerFetchResult): HostingerLocateAndFetchResult {
  if (fetchResult.ok) return { outcome: "found", raw: fetchResult.raw };
  if (fetchResult.outcome === "not_found") return { outcome: "not_found" };
  if (fetchResult.outcome === "too_large") return { outcome: "retry", reason: "raw_email_too_large" };
  return { outcome: "retry", reason: fetchResult.reason };
}

/**
 * Fetches every candidate's raw bytes and keeps only the ones that are genuinely
 * DKIM-verified Airbnb mail (the exact same cryptographic check every other delivery
 * path uses). Proceeds only when EXACTLY ONE candidate qualifies — zero or more than one
 * is reported as retryable, never guessed at, since picking the wrong one would process
 * the wrong reservation.
 */
async function disambiguateByDkim(params: {
  mailboxId: string;
  apiKey: string;
  candidates: HostingerMessageSummary[];
}): Promise<HostingerLocateAndFetchResult> {
  const MAX_CANDIDATES = 5; // safety valve — an exact-subject tie should never be a runaway set
  const genuine: Buffer[] = [];

  for (const candidate of params.candidates.slice(0, MAX_CANDIDATES)) {
    const fetchResult = await fetchHostingerRawMessage({
      mailboxId: params.mailboxId,
      folder: candidate.path,
      uid: candidate.uid,
      apiKey: params.apiKey,
    });
    if (!fetchResult.ok) continue; // a single candidate's fetch failure doesn't abort the others
    const parsed = await parseAirbnbWebhookBody(fetchResult.raw, "message/rfc822");
    if (!parsed.ok) continue;
    const verdict = await evaluateInboundEmailAuthenticity(parsed.email);
    if (verdict.trusted) genuine.push(fetchResult.raw);
  }

  if (genuine.length === 1) return { outcome: "found", raw: genuine[0] };
  return { outcome: "retry", reason: genuine.length === 0 ? "no_genuine_candidate_identified" : "ambiguous_candidates" };
}

export type { ParsedInboundAirbnbEmail };
