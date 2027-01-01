/**
 * Unified Guest Stay Registry (UGSR) — Phase 5 (P06) read-only IMAP access.
 *
 * Dedicated to the Airbnb reservation-notification mailbox — intentionally a SEPARATE
 * client/config from src/lib/imap.ts's `getImapClient()` (the guest-reply-threading
 * poller), even though both wrap the same `imapflow`/`mailparser` packages (the spec's
 * §8.2 "reuse" row is satisfied at the library level): the two pollers watch different
 * mailboxes with entirely different credentials/folders, and poll-email-replies.ts's
 * watermark-based UID tracking has the wrong shape for this cron's dedupe-by-Message-ID
 * model (ProcessedAirbnbEmail), so sharing one function would need as many parameters as
 * writing a second one.
 *
 * Env vars (all documented in DEC-049 / HIL_PROJECT_STATUS.md), deliberately NOT reusing
 * the existing `IMAP_*` names so the guest-reply poller and this cron can point at two
 * different mailboxes at once, and so switching from Cedric's Titan folder to a future
 * dedicated forwarding mailbox is an env-var change with zero code changes:
 *   AIRBNB_SYNC_IMAP_HOST, AIRBNB_SYNC_IMAP_PORT (default 993), AIRBNB_SYNC_IMAP_USER,
 *   AIRBNB_SYNC_IMAP_PASSWORD, AIRBNB_SYNC_IMAP_FOLDER (default "INBOX/Airbnb/Reservation"),
 *   AIRBNB_SYNC_MODE ("direct" default | "forwarded"), AIRBNB_SYNC_ALLOWED_FORWARDERS
 *   (comma-separated, forwarded mode only), AIRBNB_SYNC_LOOKBACK_DAYS (default 30),
 *   AIRBNB_SYNC_MAX_MESSAGES (default 50).
 *
 * READ-ONLY, always: the mailbox lock is acquired with `readOnly: true` (IMAP EXAMINE, not
 * SELECT), and every fetch uses `source: true` (imapflow's own BODY.PEEK[] semantics) — seen/
 * unseen flags are never altered, nothing is moved, deleted, or sent. The connection is
 * always logged out in `finally`, success or failure.
 */

import "server-only";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { stripAngleBrackets } from "@/lib/email";
import type { AirbnbSyncMode } from "@/lib/airbnb-email-auth";

export const AIRBNB_SYNC_DEFAULT_FOLDER = "INBOX/Airbnb/Reservation";
export const AIRBNB_SYNC_DEFAULT_LOOKBACK_DAYS = 30;
export const AIRBNB_SYNC_DEFAULT_MAX_MESSAGES = 50;

export interface AirbnbSyncEnvConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  folder: string;
  mode: AirbnbSyncMode;
  allowedForwarders: string[];
  lookbackDays: number;
  maxMessages: number;
}

type EnvLike = Partial<Record<string, string | undefined>>;

/** No DB/IMAP connection needed just to check this — pure env read. */
export function isAirbnbSyncConfigured(env: EnvLike = process.env): boolean {
  return !!(env.AIRBNB_SYNC_IMAP_HOST && env.AIRBNB_SYNC_IMAP_USER && env.AIRBNB_SYNC_IMAP_PASSWORD);
}

/** Returns `null` when not configured — the cron route's graceful-no-op path. */
export function loadAirbnbSyncEnvConfig(env: EnvLike = process.env): AirbnbSyncEnvConfig | null {
  if (!isAirbnbSyncConfigured(env)) return null;
  const mode: AirbnbSyncMode = env.AIRBNB_SYNC_MODE === "forwarded" ? "forwarded" : "direct";
  const allowedForwarders = (env.AIRBNB_SYNC_ALLOWED_FORWARDERS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const lookbackDays = Number(env.AIRBNB_SYNC_LOOKBACK_DAYS);
  const maxMessages = Number(env.AIRBNB_SYNC_MAX_MESSAGES);
  return {
    host: env.AIRBNB_SYNC_IMAP_HOST!,
    port: Number(env.AIRBNB_SYNC_IMAP_PORT) || 993,
    user: env.AIRBNB_SYNC_IMAP_USER!,
    password: env.AIRBNB_SYNC_IMAP_PASSWORD!,
    folder: env.AIRBNB_SYNC_IMAP_FOLDER || AIRBNB_SYNC_DEFAULT_FOLDER,
    mode,
    allowedForwarders,
    lookbackDays: Number.isFinite(lookbackDays) && lookbackDays > 0 ? lookbackDays : AIRBNB_SYNC_DEFAULT_LOOKBACK_DAYS,
    maxMessages: Number.isFinite(maxMessages) && maxMessages > 0 ? maxMessages : AIRBNB_SYNC_DEFAULT_MAX_MESSAGES,
  };
}

function getAirbnbSyncImapClient(config: AirbnbSyncEnvConfig): ImapFlow {
  return new ImapFlow({
    host: config.host,
    port: config.port,
    secure: true,
    auth: { user: config.user, pass: config.password },
    logger: false,
  });
}

export interface AirbnbSyncRawMessage {
  uid: number;
  messageId: string | null;
  emailDate: Date;
  subject: string;
  bodyText: string;
  fromAddress: string | null;
  returnPath: string | null;
  authenticationResults: string[];
  receivedSpf: string[];
  dkimSignatureDomains: string[];
  originalFromAddress: string | null;
}

function headerValue(line: string): string {
  const idx = line.indexOf(":");
  return (idx === -1 ? line : line.slice(idx + 1)).trim();
}

/** Shared by `fetchAirbnbSyncMessages` and `searchAirbnbReservationEmailsByCodes` — parses one
 *  already-fetched (BODY.PEEK[]) message into the same raw shape both callers return. */
async function parseFetchedAirbnbMessage(
  msg: { uid: unknown; source?: Buffer | null; envelope?: { date?: unknown } },
  config: AirbnbSyncEnvConfig
): Promise<AirbnbSyncRawMessage | null> {
  if (typeof msg.uid !== "number" || !msg.source) return null;
  const parsed = await simpleParser(msg.source);
  const headerLines = parsed.headerLines ?? [];
  const authenticationResults = headerLines
    .filter((h) => h.key === "authentication-results")
    .map((h) => headerValue(h.line));
  const receivedSpf = headerLines.filter((h) => h.key === "received-spf").map((h) => headerValue(h.line));
  const dkimSignatureDomains = headerLines
    .filter((h) => h.key === "dkim-signature")
    .map((h) => /\bd=([^;\s]+)/i.exec(h.line)?.[1]?.toLowerCase())
    .filter((d): d is string => !!d);
  const returnPathLine = headerLines.find((h) => h.key === "return-path");
  const fromAddr = parsed.from?.value?.[0];
  const originalFromAddress = config.mode === "forwarded" ? await findOriginalFromAddress(parsed.attachments ?? []) : null;
  const envelopeDate = msg.envelope?.date instanceof Date ? msg.envelope.date : null;

  return {
    uid: msg.uid,
    messageId: stripAngleBrackets(parsed.messageId ?? null),
    emailDate: parsed.date ?? envelopeDate ?? new Date(),
    subject: parsed.subject ?? "",
    bodyText: (parsed.text ?? "").trim(),
    fromAddress: fromAddr?.address ? `${fromAddr.name ?? ""} <${fromAddr.address}>`.trim() : null,
    returnPath: returnPathLine ? headerValue(returnPathLine.line) : null,
    authenticationResults,
    receivedSpf,
    dkimSignatureDomains,
    originalFromAddress,
  };
}

/** Best-effort: locates an original Airbnb sender preserved as an attached message/rfc822
 *  (forwarded mode). Absence is not itself a failure — see airbnb-email-auth.ts. */
async function findOriginalFromAddress(attachments: { contentType?: string; content?: Buffer }[]): Promise<string | null> {
  const original = attachments.find((a) => a.contentType === "message/rfc822" && a.content);
  if (!original?.content) return null;
  try {
    const parsed = await simpleParser(original.content);
    const from = parsed.from?.value?.[0];
    return from?.address ? `${from.name ?? ""} <${from.address}>`.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Fetches new Airbnb reservation-notification messages, read-only, oldest first.
 * `alreadyProcessedIds` receives every Message-ID the cheap envelope pass found and returns
 * the subset already recorded in `ProcessedAirbnbEmail` — skipped before the expensive full-
 * source fetch, so a message once processed is never re-downloaded.
 */
export async function fetchAirbnbSyncMessages(
  config: AirbnbSyncEnvConfig,
  alreadyProcessedIds: (messageIds: string[]) => Promise<Set<string>>
): Promise<AirbnbSyncRawMessage[]> {
  const client = getAirbnbSyncImapClient(config);
  await client.connect();
  const results: AirbnbSyncRawMessage[] = [];

  try {
    const lock = await client.getMailboxLock(config.folder, { readOnly: true });
    try {
      const since = new Date(Date.now() - config.lookbackDays * 86_400_000);
      const uids = await client.search({ since }, { uid: true });
      if (!uids || uids.length === 0) return results;

      const envelopeByUid = new Map<number, { messageId: string | null; date: Date }>();
      for await (const msg of client.fetch(uids, { uid: true, envelope: true }, { uid: true })) {
        if (typeof msg.uid !== "number") continue;
        envelopeByUid.set(msg.uid, {
          messageId: stripAngleBrackets(msg.envelope?.messageId ?? null),
          date: msg.envelope?.date instanceof Date ? msg.envelope.date : new Date(),
        });
      }
      if (envelopeByUid.size === 0) return results;

      const knownIds = [...envelopeByUid.values()].map((e) => e.messageId).filter((id): id is string => !!id);
      const processedSet = knownIds.length > 0 ? await alreadyProcessedIds(knownIds) : new Set<string>();

      const pendingUids = [...envelopeByUid.entries()]
        .filter(([, e]) => !e.messageId || !processedSet.has(e.messageId))
        .sort((a, b) => a[1].date.getTime() - b[1].date.getTime())
        .slice(0, config.maxMessages)
        .map(([uid]) => uid);
      if (pendingUids.length === 0) return results;

      for await (const msg of client.fetch(pendingUids, { uid: true, source: true, envelope: true }, { uid: true })) {
        const parsedMsg = await parseFetchedAirbnbMessage(msg, config);
        if (parsedMsg) results.push(parsedMsg);
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }

  return results.sort((a, b) => a.emailDate.getTime() - b.emailDate.getTime());
}

/** Safety valve per code — a confirmation code should only ever appear in a handful of
 *  emails (confirmation, maybe a reminder or an alteration), never a runaway result set. */
const NAME_BACKFILL_MAX_MESSAGES_PER_CODE = 5;

/**
 * UGSR Phase 5 extension (DEC-053) — targeted, read-only search for Airbnb reservation
 * emails carrying a SPECIFIC confirmation code each, with NO lookback-window restriction and
 * NO consultation of `ProcessedAirbnbEmail`. Used only by the guest-name/guest-count backfill
 * pass (`runAirbnbNameBackfillPass`, airbnb-email-sync.ts) to reach an old email — e.g. one
 * that predates this registry, or predates the cron's 30-day lookback at the time it first
 * ran — that the regular poll (`fetchAirbnbSyncMessages`, `since`-bounded) will never revisit,
 * and that an already-processed Message-ID must never be allowed to block (the regular poll's
 * dedupe is irrelevant here: this is a one-off, code-specific re-read, not a second pass over
 * the same incremental stream).
 *
 * One IMAP connection/lock for the whole batch (not one per code) — connect/TLS overhead is
 * the expensive part, and `codes` is bounded by the caller
 * (`NAME_BACKFILL_MAX_CANDIDATES`-ish). Stops starting new searches once `deadlineMs`
 * (`Date.now()` epoch ms) is reached, so a slow mailbox can never blow through the cron's
 * `maxDuration`; whatever codes were already searched are still returned. Same read-only
 * EXAMINE/BODY.PEEK[] contract as `fetchAirbnbSyncMessages` — seen/unseen flags are never
 * altered, nothing is moved, deleted, or sent.
 */
export async function searchAirbnbReservationEmailsByCodes(
  config: AirbnbSyncEnvConfig,
  codes: string[],
  deadlineMs: number
): Promise<Map<string, AirbnbSyncRawMessage[]>> {
  const resultsByCode = new Map<string, AirbnbSyncRawMessage[]>();
  if (codes.length === 0) return resultsByCode;

  const client = getAirbnbSyncImapClient(config);
  await client.connect();
  try {
    const lock = await client.getMailboxLock(config.folder, { readOnly: true });
    try {
      for (const code of codes) {
        if (Date.now() > deadlineMs) break;
        const trimmed = code.trim();
        if (!trimmed) continue;

        const uids = await client.search({ body: trimmed }, { uid: true });
        if (!uids || uids.length === 0) {
          resultsByCode.set(code, []);
          continue;
        }

        const targetUids = uids.slice(0, NAME_BACKFILL_MAX_MESSAGES_PER_CODE);
        const messages: AirbnbSyncRawMessage[] = [];
        for await (const msg of client.fetch(targetUids, { uid: true, source: true, envelope: true }, { uid: true })) {
          const parsedMsg = await parseFetchedAirbnbMessage(msg, config);
          if (parsedMsg) messages.push(parsedMsg);
        }
        resultsByCode.set(code, messages.sort((a, b) => a.emailDate.getTime() - b.emailDate.getTime()));
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }

  return resultsByCode;
}
