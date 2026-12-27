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
 * ── Documented simplification: "topmost" Authentication-Results ──
 *
 * The spec asks to prefer only the Authentication-Results header(s) added by the actual
 * receiving server, ignoring any lower, potentially attacker-supplied, copy. Reliably
 * telling those apart in general requires knowing the receiving MTA's own authserv-id ahead
 * of time. This implementation aggregates across ALL Authentication-Results header values
 * handed to it (the spec explicitly permits this for the observed split-header case: "one
 * header has only dmarc=pass …, the other only dkim=pass"). Any explicit fail/softfail/none
 * found in ANY of them for dmarc or dkim fails the whole message — so aggregating only ever
 * makes the check STRICTER (a forged header claiming failure still blocks), never looser,
 * except that a forged PASS clause lower in the header block (which would require a spoofed
 * email actually reaching a point in the pipeline with no real Authentication-Results from
 * the real Titan-hosted receiving server at all, an already-anomalous state) could in theory
 * slip through unnoticed. This is flagged as an open hardening item for whoever next changes
 * which mail server receives this mailbox — restrict to a known authserv-id allowlist then.
 */

export type AirbnbSyncMode = "direct" | "forwarded";

export interface AirbnbEmailAuthInput {
  mode: AirbnbSyncMode;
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

function emailAddressOnly(value: string | null | undefined): string | null {
  if (!value) return null;
  const angled = /<([^>]*)>/.exec(value);
  const candidate = (angled ? angled[1] : value).trim();
  return candidate && candidate.includes("@") ? candidate.toLowerCase() : null;
}

function emailDomain(value: string | null | undefined): string | null {
  const addr = emailAddressOnly(value);
  if (!addr) return null;
  const at = addr.lastIndexOf("@");
  return at === -1 ? null : addr.slice(at + 1).toLowerCase();
}

function isAirbnbDomain(domain: string): boolean {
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
  const agg = aggregateAuthenticationResults(input.authenticationResults);

  if (agg.dmarcFailLike) return fail("DMARC check failed on the receiving hop.");
  if (agg.dkimFailLike) return fail("DKIM check failed on the receiving hop.");
  if (agg.spfPresent && agg.spfFailLike) return fail("SPF check failed on the receiving hop.");

  const spfPass = agg.spfPresent ? agg.spfPass : input.receivedSpf.some((line) => /\bpass\b/i.test(line));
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
  const forwarderCandidate = emailAddressOnly(input.fromAddress) ?? emailAddressOnly(input.returnPath);
  if (!forwarderCandidate || !input.allowedForwarders.includes(forwarderCandidate)) {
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
