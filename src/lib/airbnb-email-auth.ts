/**
 * Unified Guest Stay Registry (UGSR) — Phase 5 (P06) email authenticity verification.
 *
 * Pure functions over header strings already pulled out of a parsed email — no Prisma, no
 * IMAP, no network. Mirrors the defense-in-depth posture already used for inbound SMS
 * (`src/app/api/sms/inbound/route.ts` checks a shared secret AND Twilio's signature):
 * `From:` is NEVER trusted alone (spec §8.3/§9, DEC-049).
 *
 * ── Two modes (env-configurable, zero code change to switch — AIRBNB_SYNC_MODE) ──
 *
 * `direct`: the message is delivered straight from Airbnb to the polled mailbox.
 *   - Sender domain (`From:`) must be airbnb.com or a subdomain.
 *   - Aggregated Authentication-Results must show DMARC pass ALIGNED to
 *     `header.from=airbnb.com` (or a subdomain), and DKIM pass.
 *   - SPF must pass: from an `spf=` clause if present, else from a `Received-SPF: pass`
 *     line (real Titan-hosted samples often omit `spf=` from Authentication-Results but
 *     always carry a separate `Received-SPF:` header).
 *   - If any `DKIM-Signature d=` domain was captured, at least one must be airbnb-related
 *     (email.airbnb.com / automated.airbnb.com in the observed real samples) — a defense-
 *     in-depth cross-check beyond the DMARC alignment domain.
 *
 * `forwarded`: the message was forwarded from a dedicated mailbox HIL doesn't yet use.
 *   - The forwarding sender (`From:` and/or `Return-Path` of the forwarding hop) must be
 *     in `AIRBNB_SYNC_ALLOWED_FORWARDERS`. An empty allowlist trusts nothing (spec's
 *     explicit requirement).
 *   - The SAME DMARC/DKIM/SPF pass checks as above apply to the forwarding hop itself —
 *     but WITHOUT requiring DMARC alignment to airbnb.com, since the visible `From:`/DKIM
 *     by the time of forwarding legitimately belongs to the forwarder, not Airbnb.
 *   - Where the original Airbnb sender survived forwarding (an attached `message/rfc822`
 *     or inline forwarded block — located by the caller, not this module), it must be
 *     airbnb.com if present at all; its absence is not itself a failure (forwarding
 *     infrastructure may strip it), since the forwarder's own authenticated identity is
 *     the actual trust boundary in this mode.
 *
 * `webhook_dkim` (added for the inbound Airbnb-email webhook, currently
 * `src/app/api/webhooks/airbnb-email/hostinger/route.ts`): the message arrived over HTTP, not
 * IMAP, so there is no receiving-MTA-added `Authentication-Results` this module can
 * trust the way `direct`/`forwarded` do (an arbitrary HTTP caller could stuff any header
 * text it likes into the body). Instead, the CALLER has already cryptographically
 * verified the message's Airbnb DKIM signature (`src/lib/airbnb-webhook-dkim.ts`,
 * against Airbnb's own DNS-published key) before reaching this function, and passes the
 * result in as `dkimVerified`/`dkimAlignedDomain`. This mode ignores every header field
 * on `AirbnbEmailAuthInput` (`authenticationResults`, `receivedSpf`,
 * `dkimSignatureDomains`, `fromAddress`, `returnPath`) — trusting any of those for this
 * mode would be exactly the "blindly trust arbitrary headers supplied inside an email"
 * mistake this design avoids.
 *
 * ── "Topmost" Authentication-Results (review fix — no longer a documented simplification) ──
 *
 * Only the Authentication-Results header(s) added by the actual receiving server are
 * trusted: the topmost CONTIGUOUS block of header values whose authserv-id (the token before
 * the first `;`) matches the very first header's authserv-id. Titan splits its own results
 * across two adjacent headers sharing one authserv-id (e.g. `mx.flockmail.com` — one header
 * carries only `dmarc=pass …`, the other only `dkim=pass …`), so that whole contiguous run is
 * aggregated together. A header further down with a DIFFERENT authserv-id — which a message
 * could carry if something upstream of the real receiving server injected its own forged
 * "Authentication-Results" claiming a pass — is never consulted, even to claim a pass. The
 * same topmost rule applies to `Received-SPF`: only the first header value is used when more
 * than one is present.
 */

export type AirbnbSyncMode = "direct" | "forwarded" | "webhook_dkim";

export interface AirbnbEmailAuthInput {
  mode: AirbnbSyncMode;
  /** `webhook_dkim` mode only: whether the caller's own cryptographic DKIM check
   *  (`src/lib/airbnb-webhook-dkim.ts`) passed. Ignored for every other mode. */
  dkimVerified?: boolean;
  /** `webhook_dkim` mode only: the `d=` domain of the verified signature, if any. */
  dkimAlignedDomain?: string | null;
  /** Raw `From:` header value as received by our mailbox (may include a display name). */
  fromAddress: string | null;
  /** Raw `Return-Path:` header value, if present. */
  returnPath: string | null;
  /** Every `Authentication-Results` header VALUE (not the header name), in document order. */
  authenticationResults: string[];
  /** Every `Received-SPF` header value, in document order. */
  receivedSpf: string[];
  /** `d=` domains parsed out of any `DKIM-Signature` headers present. */
  dkimSignatureDomains: string[];
  /** Forwarded mode only: the original Airbnb sender, if recovered from a preserved
   *  attachment/inline block. `null`/`undefined` = not preserved (not itself a failure). */
  originalFromAddress?: string | null;
  /** Forwarded mode only: lowercased, trimmed allowlist of authorized forwarding addresses. */
  allowedForwarders: string[];
}

export type AirbnbEmailAuthVerdict = { trusted: true } | { trusted: false; reason: string };

function fail(reason: string): AirbnbEmailAuthVerdict {
  return { trusted: false, reason };
}

export function emailAddressOnly(value: string | null | undefined): string | null {
  if (!value) return null;
  const angled = /<([^>]*)>/.exec(value);
  const candidate = (angled ? angled[1] : value).trim();
  return candidate && candidate.includes("@") ? candidate.toLowerCase() : null;
}

export function emailDomain(value: string | null | undefined): string | null {
  const addr = emailAddressOnly(value);
  if (!addr) return null;
  const at = addr.lastIndexOf("@");
  return at === -1 ? null : addr.slice(at + 1).toLowerCase();
}

/**
 * The only Airbnb-domain rule this repo implements: `airbnb.com` or a subdomain of it.
 * Airbnb is known to also send from localized ccTLD domains (e.g. `airbnb.co.uk`,
 * `airbnb.com.ph`) in the wild, but no real sample using one has been observed here, so
 * this deliberately does NOT guess at a list of them — doing so without a real sample
 * risks either missing a legitimate localized domain or, worse, accepting a look-alike.
 * Exported so `airbnb-webhook-dkim.ts` enforces the exact same rule for its From-address
 * alignment check (DEC-055) instead of duplicating/drifting from this definition.
 */
export function isAirbnbDomain(domain: string): boolean {
  return domain === "airbnb.com" || domain.endsWith(".airbnb.com");
}

interface AuthAggregate {
  dmarcPass: boolean;
  dmarcPassAlignedDomains: string[];
  dmarcFailLike: boolean;
  dkimPass: boolean;
  dkimFailLike: boolean;
  spfPresent: boolean;
  spfPass: boolean;
  spfFailLike: boolean;
}

/** The authserv-id is the token before the first `;` in an Authentication-Results value. */
function authservId(line: string): string {
  const idx = line.indexOf(";");
  return (idx === -1 ? line : line.slice(0, idx)).trim().toLowerCase();
}

/**
 * Returns only the topmost contiguous run of header values sharing the first header's
 * authserv-id — never a header further down with a different authserv-id, even one claiming
 * a pass (see this file's header comment).
 */
function topmostContiguousAuthenticationResults(lines: string[]): string[] {
  if (lines.length === 0) return [];
  const firstId = authservId(lines[0]);
  const kept: string[] = [];
  for (const line of lines) {
    if (authservId(line) !== firstId) break;
    kept.push(line);
  }
  return kept;
}

/** Aggregates dmarc=/dkim=/spf= verdicts across every Authentication-Results header value. */
function aggregateAuthenticationResults(lines: string[]): AuthAggregate {
  const agg: AuthAggregate = {
    dmarcPass: false,
    dmarcPassAlignedDomains: [],
    dmarcFailLike: false,
    dkimPass: false,
    dkimFailLike: false,
    spfPresent: false,
    spfPass: false,
    spfFailLike: false,
  };

  for (const line of lines) {
    const clauses = line.split(";").map((c) => c.trim()).filter(Boolean);
    for (const clause of clauses) {
      const m = /^(dmarc|dkim|spf)=([A-Za-z]+)/i.exec(clause);
      if (!m) continue;
      const method = m[1].toLowerCase();
      const result = m[2].toLowerCase();
      const isPass = result === "pass";
      const isFailLike = result === "fail" || result === "softfail" || result === "none";

      if (method === "dmarc") {
        if (isPass) {
          agg.dmarcPass = true;
          const aligned = /header\.from=([a-z0-9._-]+)/i.exec(clause);
          if (aligned) agg.dmarcPassAlignedDomains.push(aligned[1].toLowerCase());
        }
        if (isFailLike) agg.dmarcFailLike = true;
      } else if (method === "dkim") {
        if (isPass) agg.dkimPass = true;
        if (isFailLike) agg.dkimFailLike = true;
      } else if (method === "spf") {
        agg.spfPresent = true;
        if (isPass) agg.spfPass = true;
        if (isFailLike) agg.spfFailLike = true;
      }
    }
  }

  return agg;
}

/**
 * Evaluates whether an already-parsed email is authentic enough to act on (§8.3/§9). Never
 * trusts `From:` alone — see the mode-specific rules in this file's header comment.
 */
export function evaluateAirbnbEmailAuthenticity(input: AirbnbEmailAuthInput): AirbnbEmailAuthVerdict {
  if (input.mode === "webhook_dkim") {
    if (!input.dkimVerified || !input.dkimAlignedDomain || !isAirbnbDomain(input.dkimAlignedDomain)) {
      return fail("DKIM signature did not cryptographically verify against an airbnb.com key.");
    }
    return { trusted: true };
  }

  const agg = aggregateAuthenticationResults(topmostContiguousAuthenticationResults(input.authenticationResults));

  if (agg.dmarcFailLike) return fail("DMARC check failed on the receiving hop.");
  if (agg.dkimFailLike) return fail("DKIM check failed on the receiving hop.");
  if (agg.spfPresent && agg.spfFailLike) return fail("SPF check failed on the receiving hop.");

  // Topmost rule applies to Received-SPF too — only the first header value, never a lower one.
  const firstReceivedSpf = input.receivedSpf[0];
  const spfPass = agg.spfPresent ? agg.spfPass : !!firstReceivedSpf && /\bpass\b/i.test(firstReceivedSpf);
  if (!spfPass) return fail("SPF did not pass on the receiving hop.");
  if (!agg.dmarcPass) return fail("DMARC did not pass on the receiving hop.");
  if (!agg.dkimPass) return fail("DKIM did not pass on the receiving hop.");

  if (input.mode === "direct") {
    const fromDomain = emailDomain(input.fromAddress);
    if (!fromDomain || !isAirbnbDomain(fromDomain)) {
      return fail("Sender domain is not airbnb.com.");
    }
    if (!agg.dmarcPassAlignedDomains.some(isAirbnbDomain)) {
      return fail("DMARC pass was not aligned to airbnb.com.");
    }
    if (input.dkimSignatureDomains.length > 0 && !input.dkimSignatureDomains.some(isAirbnbDomain)) {
      return fail("DKIM signature domain is not airbnb.com.");
    }
    return { trusted: true };
  }

  // forwarded mode
  if (input.allowedForwarders.length === 0) {
    return fail("No authorized forwarders are configured.");
  }
  // §8.3 review fix: EITHER the forwarder's From or its Return-Path being on the allowlist is
  // sufficient (not "From, falling back to Return-Path only when From is unusable") — the
  // hop's own DMARC/DKIM/SPF pass (checked above) is still required regardless of which one
  // matched.
  const fromCandidate = emailAddressOnly(input.fromAddress);
  const returnPathCandidate = emailAddressOnly(input.returnPath);
  const isAuthorizedForwarder =
    (fromCandidate !== null && input.allowedForwarders.includes(fromCandidate)) ||
    (returnPathCandidate !== null && input.allowedForwarders.includes(returnPathCandidate));
  if (!isAuthorizedForwarder) {
    return fail("Message was not forwarded by an authorized forwarder.");
  }
  if (input.originalFromAddress) {
    const originalDomain = emailDomain(input.originalFromAddress);
    if (!originalDomain || !isAirbnbDomain(originalDomain)) {
      return fail("Preserved original sender is not airbnb.com.");
    }
  }
  return { trusted: true };
}
