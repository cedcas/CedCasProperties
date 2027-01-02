/**
 * Cryptographic DKIM verification (`src/lib/airbnb-webhook-dkim.ts`) — no real Airbnb
 * sample exists (not needed: this module verifies RSA-SHA256 signatures against
 * whatever key DNS returns, so a locally generated test keypair exercises the exact
 * same code path a real Airbnb signature would). Every message/signature here is
 * synthetic.
 */
import { describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { verifyAirbnbDkimSignature, type ResolveTxtFn } from "../airbnb-webhook-dkim";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 1024 });
const PUBLIC_KEY_DER_B64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");

function resolveTxtFor(domain: string, selector: string): ResolveTxtFn {
  return async (hostname: string) => {
    if (hostname === `${selector}._domainkey.${domain}`) return [[`v=DKIM1; k=rsa; p=${PUBLIC_KEY_DER_B64}`]];
    throw new Error("NXDOMAIN");
  };
}

/** Asserts a successful verification, including the signature-derived `dedupeKey` (a
 *  64-character hex sha256 digest) that's now always present alongside `verified`/`domain`. */
function expectVerified(result: { verified: boolean; domain: string | null; dedupeKey?: string }, domain: string): void {
  expect(result.verified).toBe(true);
  expect(result.domain).toBe(domain);
  expect(result.dedupeKey).toMatch(/^[0-9a-f]{64}$/);
}

type CanonMode = "simple" | "relaxed";

/** Mirrors the production canonicalization rules independently, so fixtures can be
 *  correctly signed for whichever combination a test asks for (including the RFC 6376
 *  §3.5 defaulting rules for an omitted/single-value `c=`). */
function parseCanonForTest(c: string | undefined): { header: CanonMode; body: CanonMode } {
  const parts = (c ?? "simple/simple").split("/");
  const header = (parts[0] || "simple") as CanonMode;
  const body = (parts.length > 1 ? parts[1] : "simple") as CanonMode;
  return { header, body };
}

function canonicalizeHeaderForTest(mode: CanonMode, name: string, value: string): string {
  if (mode === "relaxed") {
    const collapsed = value.replace(/[\r\n]/g, " ").replace(/[ \t]+/g, " ").trim();
    return `${name.toLowerCase()}:${collapsed}`;
  }
  return `${name}: ${value}`;
}

function canonicalizeBodyForTest(mode: CanonMode, body: string): string {
  const lines = body.split(/\r\n|\n/);
  if (mode === "relaxed") {
    const trimmed = lines.map((l) => l.replace(/[ \t]+$/, "").replace(/[ \t]+/g, " "));
    while (trimmed.length > 0 && trimmed[trimmed.length - 1] === "") trimmed.pop();
    return trimmed.length === 0 ? "" : trimmed.join("\r\n") + "\r\n";
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.length === 0 ? "\r\n" : lines.join("\r\n") + "\r\n";
}

interface BuildOptions {
  domain?: string;
  selector?: string;
  algorithm?: string;
  canonicalization?: string;
  omitCanonicalizationTag?: boolean;
  extraTags?: string;
  headers?: [string, string][];
  body?: string;
  /** Appends a second, unsigned instance of this header name to the message. */
  duplicateHeaderName?: string;
}

/** Builds a raw RFC 5322 message with a valid (unless a deliberately-wrong option is
 *  passed) RSA-SHA256 DKIM-Signature, signed with the test keypair above, using the
 *  canonicalization combination requested (default `relaxed/relaxed`). */
function buildSignedMessage(options: BuildOptions = {}): string {
  const domain = options.domain ?? "airbnb.com";
  const selector = options.selector ?? "test";
  const algorithm = options.algorithm ?? "rsa-sha256";
  const canonicalization = options.canonicalization ?? "relaxed/relaxed";
  const headers =
    options.headers ??
    ([
      ["From", "Airbnb <automated@airbnb.com>"],
      ["To", "host@example.com"],
      ["Subject", "Reservation confirmed - HMTEST123"],
      ["Date", "Wed, 01 Jan 2027 03:00:00 +0000"],
      ["Message-ID", "<test-1@airbnb.com>"],
    ] as [string, string][]);
  const body = options.body ?? "Your reservation is confirmed. Code: HMTEST123\r\n";

  // The EFFECTIVE canonicalization — what a verifier sees — is "simple/simple" when the
  // c= tag is omitted entirely (RFC 6376 §3.5 default), regardless of what `canonicalization`
  // would otherwise resolve to. Every other computation (signing, mode selection) must use
  // THIS value, not the raw `canonicalization` option, or an omitted-tag fixture would be
  // signed under the wrong (relaxed/relaxed) modes and fail verification for the wrong reason.
  const effectiveCanon = options.omitCanonicalizationTag
    ? "simple/simple"
    : canonicalization.includes("/")
      ? canonicalization
      : `${canonicalization}/simple`;

  const { header: headerMode, body: bodyMode } = parseCanonForTest(effectiveCanon);
  const bodyHash = crypto.createHash("sha256").update(canonicalizeBodyForTest(bodyMode, body), "binary").digest("base64");
  const hList = headers.map(([name]) => name.toLowerCase()).join(":");
  const extra = options.extraTags ? `${options.extraTags}; ` : "";
  const cTag = options.omitCanonicalizationTag ? "" : `c=${canonicalization}; `;
  const tagsNoB = `v=1; a=${algorithm}; ${cTag}d=${domain}; s=${selector}; ${extra}h=${hList}; bh=${bodyHash}; b=`;

  const canonicalHeaderLines = headers.map(([name, value]) => canonicalizeHeaderForTest(headerMode, name, value) + "\r\n");
  const canonicalSigLine =
    headerMode === "relaxed" ? `dkim-signature:${tagsNoB.trim()}` : `DKIM-Signature: ${tagsNoB}`;
  const signedData = canonicalHeaderLines.join("") + canonicalSigLine;

  let signatureB64 = "INVALID";
  const canonIsSupported = ["simple/simple", "simple/relaxed", "relaxed/simple", "relaxed/relaxed"].includes(effectiveCanon);
  if (algorithm === "rsa-sha256" && canonIsSupported) {
    signatureB64 = crypto.createSign("RSA-SHA256").update(signedData, "binary").sign(privateKey, "base64");
  }
  const finalTags = tagsNoB.replace(/b=$/, `b=${signatureB64}`);

  let headerBlock = headers.map(([name, value]) => `${name}: ${value}`).join("\r\n");
  if (options.duplicateHeaderName) {
    const dup = headers.find(([name]) => name.toLowerCase() === options.duplicateHeaderName!.toLowerCase());
    if (dup) headerBlock += `\r\n${dup[0]}: ${dup[1]} (duplicate, unsigned)`;
  }
  return `${headerBlock}\r\nDKIM-Signature: ${finalTags}\r\n\r\n${body}`;
}

describe("verifyAirbnbDkimSignature", () => {
  it("verifies a correctly signed message aligned to airbnb.com (relaxed/relaxed)", async () => {
    const raw = Buffer.from(buildSignedMessage(), "binary");
    const result = await verifyAirbnbDkimSignature(raw, { resolveTxt: resolveTxtFor("airbnb.com", "test") });
    expectVerified(result, "airbnb.com");
  });

  it("accepts a subdomain of airbnb.com", async () => {
    const raw = Buffer.from(buildSignedMessage({ domain: "email.airbnb.com" }), "binary");
    const result = await verifyAirbnbDkimSignature(raw, { resolveTxt: resolveTxtFor("email.airbnb.com", "test") });
    expectVerified(result, "email.airbnb.com");
  });

  it("rejects a tampered body (hash mismatch)", async () => {
    const raw = buildSignedMessage();
    const tampered = raw.replace("HMTEST123", "HMFORGED99");
    const result = await verifyAirbnbDkimSignature(Buffer.from(tampered, "binary"), {
      resolveTxt: resolveTxtFor("airbnb.com", "test"),
    });
    expect(result.verified).toBe(false);
  });

  it("rejects a tampered signed header (signature mismatch)", async () => {
    const raw = buildSignedMessage();
    const tampered = raw.replace("host@example.com", "attacker@example.com");
    const result = await verifyAirbnbDkimSignature(Buffer.from(tampered, "binary"), {
      resolveTxt: resolveTxtFor("airbnb.com", "test"),
    });
    expect(result.verified).toBe(false);
  });

  it("rejects rsa-sha1 (deprecated algorithm) without a DNS lookup", async () => {
    const raw = buildSignedMessage({ algorithm: "rsa-sha1" });
    const resolveTxt = vi.fn(resolveTxtFor("airbnb.com", "test"));
    const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt });
    expect(result.verified).toBe(false);
    expect(resolveTxt).not.toHaveBeenCalled();
  });

  it("rejects an unsupported canonicalization name without a DNS lookup", async () => {
    const raw = buildSignedMessage({ canonicalization: "relaxed/bogus" });
    const resolveTxt = vi.fn(resolveTxtFor("airbnb.com", "test"));
    const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt });
    expect(result.verified).toBe(false);
    expect(resolveTxt).not.toHaveBeenCalled();
  });

  it("rejects a signature carrying l= (body-length limit) without a DNS lookup", async () => {
    const raw = buildSignedMessage({ extraTags: "l=10" });
    const resolveTxt = vi.fn(resolveTxtFor("airbnb.com", "test"));
    const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt });
    expect(result.verified).toBe(false);
    expect(resolveTxt).not.toHaveBeenCalled();
  });

  it("rejects a non-airbnb d= domain without a DNS lookup", async () => {
    const raw = buildSignedMessage({ domain: "evil.com" });
    const resolveTxt = vi.fn(resolveTxtFor("evil.com", "test"));
    const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt });
    expect(result.verified).toBe(false);
    expect(resolveTxt).not.toHaveBeenCalled();
  });

  it("fails closed (permanent, no temporaryDnsFailure) when the domain simply doesn't have a DKIM record (NXDOMAIN)", async () => {
    const raw = buildSignedMessage();
    const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), {
      resolveTxt: async () => {
        throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      },
    });
    expect(result.verified).toBe(false);
    expect(result.temporaryDnsFailure).toBeUndefined();
  });

  it("returns temporaryDnsFailure: true on a transient DNS error (ETIMEOUT), not a permanent rejection", async () => {
    const raw = buildSignedMessage();
    const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), {
      resolveTxt: async () => {
        throw Object.assign(new Error("timeout"), { code: "ETIMEOUT" });
      },
    });
    expect(result.verified).toBe(false);
    expect(result.temporaryDnsFailure).toBe(true);
  });

  it("returns temporaryDnsFailure: true on ESERVFAIL", async () => {
    const raw = buildSignedMessage();
    const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), {
      resolveTxt: async () => {
        throw Object.assign(new Error("servfail"), { code: "ESERVFAIL" });
      },
    });
    expect(result.temporaryDnsFailure).toBe(true);
  });

  it("does not set temporaryDnsFailure for a generic/uncoded DNS error", async () => {
    const raw = buildSignedMessage();
    const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), {
      resolveTxt: async () => {
        throw new Error("NXDOMAIN");
      },
    });
    expect(result.verified).toBe(false);
    expect(result.temporaryDnsFailure).toBeUndefined();
  });

  it("fails closed when no DKIM-Signature header is present", async () => {
    const raw = Buffer.from("From: nobody@example.com\r\nSubject: hi\r\n\r\nbody\r\n", "binary");
    const result = await verifyAirbnbDkimSignature(raw, { resolveTxt: resolveTxtFor("airbnb.com", "test") });
    expect(result).toEqual({ verified: false, domain: null, reason: "No DKIM-Signature header present." });
  });

  it("skips a non-aligned/failing signature and still trusts a later valid one", async () => {
    const real = buildSignedMessage();
    const forgedWhole = buildSignedMessage({ domain: "evil.com", selector: "x" });
    const forgedSigLine = forgedWhole.split("\r\n").find((l) => l.startsWith("DKIM-Signature:"))!;
    // Insert the forged (evil.com) signature BEFORE the real one, so the loop must skip it
    // (wrong d=, rejected before any DNS call) and still find the real one that follows.
    const combined = real.replace("DKIM-Signature:", `${forgedSigLine}\r\nDKIM-Signature:`);

    const resolveTxt: ResolveTxtFn = async (hostname) => {
      if (hostname === "test._domainkey.airbnb.com") return [[`v=DKIM1; k=rsa; p=${PUBLIC_KEY_DER_B64}`]];
      throw new Error("NXDOMAIN");
    };
    const result = await verifyAirbnbDkimSignature(Buffer.from(combined, "binary"), { resolveTxt });
    expectVerified(result, "airbnb.com");
  });

  it("fails closed when the DNS TXT record has no usable p=", async () => {
    const raw = buildSignedMessage();
    const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), {
      resolveTxt: async () => [["v=DKIM1; k=rsa; p="]], // revoked key
    });
    expect(result.verified).toBe(false);
  });

  describe("all four canonicalization combinations", () => {
    for (const canonicalization of ["simple/simple", "simple/relaxed", "relaxed/simple", "relaxed/relaxed"]) {
      it(`verifies a correctly signed message using c=${canonicalization}`, async () => {
        const raw = Buffer.from(buildSignedMessage({ canonicalization }), "binary");
        const result = await verifyAirbnbDkimSignature(raw, { resolveTxt: resolveTxtFor("airbnb.com", "test") });
        expectVerified(result, "airbnb.com");
      });
    }
  });

  it("defaults to header-mode-only, body=simple when c= has a single value (e.g. c=relaxed)", async () => {
    const raw = Buffer.from(buildSignedMessage({ canonicalization: "relaxed" }), "binary");
    const result = await verifyAirbnbDkimSignature(raw, { resolveTxt: resolveTxtFor("airbnb.com", "test") });
    expectVerified(result, "airbnb.com");
  });

  it("defaults to simple/simple when the c= tag is omitted entirely", async () => {
    const raw = Buffer.from(buildSignedMessage({ omitCanonicalizationTag: true }), "binary");
    const result = await verifyAirbnbDkimSignature(raw, { resolveTxt: resolveTxtFor("airbnb.com", "test") });
    expectVerified(result, "airbnb.com");
  });

  describe("header coverage and duplication (review fix)", () => {
    it("rejects a signature whose h= list does not cover Subject", async () => {
      const headers: [string, string][] = [
        ["From", "Airbnb <automated@airbnb.com>"],
        ["Subject", "Reservation confirmed - HMTEST123"],
        ["Message-ID", "<test-1@airbnb.com>"],
      ];
      // Build with a headers list that excludes Subject from what gets signed, by
      // overriding the "headers" the signer sees — but keep Subject present on the wire.
      const raw = buildSignedMessage({ headers: [headers[0], headers[2]] }); // signs only From, Message-ID
      const withUnsignedSubject = raw.replace("From: Airbnb <automated@airbnb.com>", "From: Airbnb <automated@airbnb.com>\r\nSubject: Reservation confirmed - HMTEST123");
      const resolveTxt = vi.fn(resolveTxtFor("airbnb.com", "test"));
      const result = await verifyAirbnbDkimSignature(Buffer.from(withUnsignedSubject, "binary"), { resolveTxt });
      expect(result.verified).toBe(false);
      expect(resolveTxt).not.toHaveBeenCalled();
    });

    it("rejects a signature whose h= list does not cover Date at all", async () => {
      const headers: [string, string][] = [
        ["From", "Airbnb <automated@airbnb.com>"],
        ["Subject", "Reservation confirmed - HMTEST123"],
        ["Message-ID", "<test-1@airbnb.com>"],
      ];
      const raw = buildSignedMessage({ headers }); // h= covers from/subject/message-id, not date
      const withUnsignedDate = raw.replace(
        "From: Airbnb <automated@airbnb.com>",
        "From: Airbnb <automated@airbnb.com>\r\nDate: Wed, 01 Jan 2027 03:00:00 +0000"
      );
      const resolveTxt = vi.fn(resolveTxtFor("airbnb.com", "test"));
      const result = await verifyAirbnbDkimSignature(Buffer.from(withUnsignedDate, "binary"), { resolveTxt });
      expect(result.verified).toBe(false);
      expect(resolveTxt).not.toHaveBeenCalled();
    });

    it("rejects a message with no Date header at all — From/Subject/Date are unconditionally required", async () => {
      const headers: [string, string][] = [
        ["From", "Airbnb <automated@airbnb.com>"],
        ["Subject", "Reservation confirmed - HMTEST123"],
      ];
      const raw = buildSignedMessage({ headers }); // no Date header, signed or otherwise
      const resolveTxt = vi.fn(resolveTxtFor("airbnb.com", "test"));
      const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt });
      expect(result.verified).toBe(false);
      expect(resolveTxt).not.toHaveBeenCalled();
    });

    it("accepts a signature whose h= list covers From/Subject/Date but no Message-ID — Message-ID is never required", async () => {
      const headers: [string, string][] = [
        ["From", "Airbnb <automated@airbnb.com>"],
        ["Subject", "Reservation confirmed - HMTEST123"],
        ["Date", "Wed, 01 Jan 2027 03:00:00 +0000"],
      ];
      const raw = buildSignedMessage({ headers });
      const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt: resolveTxtFor("airbnb.com", "test") });
      expectVerified(result, "airbnb.com");
    });

    it("accepts a message that carries a Message-ID header not covered by h= at all (real Airbnb/SendGrid shape)", async () => {
      const headers: [string, string][] = [
        ["From", "Airbnb <automated@airbnb.com>"],
        ["Subject", "Reservation confirmed - HMTEST123"],
        ["Date", "Wed, 01 Jan 2027 03:00:00 +0000"],
      ];
      const raw = buildSignedMessage({ headers }); // h= = from:subject:date, Message-ID absent from h=
      const withUnsignedMessageId = raw.replace(
        "From: Airbnb <automated@airbnb.com>",
        "From: Airbnb <automated@airbnb.com>\r\nMessage-ID: <never-signed@mail.airbnb.com>"
      );
      const result = await verifyAirbnbDkimSignature(Buffer.from(withUnsignedMessageId, "binary"), {
        resolveTxt: resolveTxtFor("airbnb.com", "test"),
      });
      expectVerified(result, "airbnb.com");
    });

    it("still verifies, and the dedupeKey is unaffected, when an unsigned Message-ID is swapped for a different one", async () => {
      const headers: [string, string][] = [
        ["From", "Airbnb <automated@airbnb.com>"],
        ["Subject", "Reservation confirmed - HMTEST123"],
        ["Date", "Wed, 01 Jan 2027 03:00:00 +0000"],
      ];
      const raw = buildSignedMessage({ headers });
      const withMessageIdA = raw.replace(
        "From: Airbnb <automated@airbnb.com>",
        "From: Airbnb <automated@airbnb.com>\r\nMessage-ID: <replay-attempt-1@mail.airbnb.com>"
      );
      const withMessageIdB = raw.replace(
        "From: Airbnb <automated@airbnb.com>",
        "From: Airbnb <automated@airbnb.com>\r\nMessage-ID: <replay-attempt-2-completely-different@mail.airbnb.com>"
      );
      const resultA = await verifyAirbnbDkimSignature(Buffer.from(withMessageIdA, "binary"), {
        resolveTxt: resolveTxtFor("airbnb.com", "test"),
      });
      const resultB = await verifyAirbnbDkimSignature(Buffer.from(withMessageIdB, "binary"), {
        resolveTxt: resolveTxtFor("airbnb.com", "test"),
      });
      expectVerified(resultA, "airbnb.com");
      expectVerified(resultB, "airbnb.com");
      // Same signed content (headers/body unchanged), only the unsigned Message-ID
      // differs — the dedupe identity must be identical, since Message-ID must never be
      // part of it (otherwise a replay with a changed Message-ID would bypass dedupe).
      expect(resultA.dedupeKey).toBe(resultB.dedupeKey);
    });

    for (const dup of ["From", "Subject", "Date"]) {
      it(`rejects a message with a surplus, unsigned second ${dup} header, without a DNS lookup`, async () => {
        const raw = buildSignedMessage({ duplicateHeaderName: dup });
        const resolveTxt = vi.fn(resolveTxtFor("airbnb.com", "test"));
        const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt });
        expect(result.verified).toBe(false);
        expect(resolveTxt).not.toHaveBeenCalled();
      });
    }

    it("allows two Message-ID headers, neither covered by h= at all — Message-ID coverage is never required", async () => {
      // Unlike From/Subject/Date (where a surplus unsigned instance is rejected, see
      // above), Message-ID can appear any number of times with no coverage check at all,
      // since `h=` never references it here (matches the real Airbnb/SendGrid shape,
      // where Message-ID is never in `h=`).
      const headers: [string, string][] = [
        ["From", "Airbnb <automated@airbnb.com>"],
        ["Subject", "Reservation confirmed - HMTEST123"],
        ["Date", "Wed, 01 Jan 2027 03:00:00 +0000"],
      ];
      const raw = buildSignedMessage({ headers });
      const withTwoMessageIds = raw.replace(
        "From: Airbnb <automated@airbnb.com>",
        "From: Airbnb <automated@airbnb.com>\r\nMessage-ID: <first@mail.airbnb.com>\r\nMessage-ID: <second-totally-different@mail.airbnb.com>"
      );
      const result = await verifyAirbnbDkimSignature(Buffer.from(withTwoMessageIds, "binary"), {
        resolveTxt: resolveTxtFor("airbnb.com", "test"),
      });
      expectVerified(result, "airbnb.com");
    });
  });

  describe("From-address / signing-domain alignment (review fix)", () => {
    it("rejects a message whose From address is not an Airbnb domain at all, even if d= is airbnb.com", async () => {
      const headers: [string, string][] = [
        ["From", "Someone <person@notairbnb.example>"],
        ["To", "host@example.com"],
        ["Subject", "Reservation confirmed - HMTEST123"],
        ["Date", "Wed, 01 Jan 2027 03:00:00 +0000"],
        ["Message-ID", "<test-1@airbnb.com>"],
      ];
      const raw = buildSignedMessage({ headers });
      const resolveTxt = vi.fn(resolveTxtFor("airbnb.com", "test"));
      const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt });
      expect(result.verified).toBe(false);
      expect(resolveTxt).not.toHaveBeenCalled();
    });

    it("rejects a message whose From domain is an unrelated Airbnb-adjacent-looking but non-aligned subdomain vs. d=", async () => {
      // From is a genuine (per isAirbnbDomain) airbnb.com subdomain, but the signature's
      // own d= is a completely different, unrelated domain that merely passes the
      // accepted-suffix check via a different subdomain — not aligned to the From domain.
      const headers: [string, string][] = [
        ["From", "Airbnb <automated@promo.airbnb.com>"],
        ["To", "host@example.com"],
        ["Subject", "Reservation confirmed - HMTEST123"],
        ["Date", "Wed, 01 Jan 2027 03:00:00 +0000"],
        ["Message-ID", "<test-1@airbnb.com>"],
      ];
      const raw = buildSignedMessage({ headers, domain: "billing.airbnb.com" });
      const resolveTxt = vi.fn(resolveTxtFor("billing.airbnb.com", "test"));
      const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt });
      expect(result.verified).toBe(false);
      expect(resolveTxt).not.toHaveBeenCalled();
    });

    it("accepts when From is the apex airbnb.com and d= is a subdomain of it (aligned)", async () => {
      const headers: [string, string][] = [
        ["From", "Airbnb <automated@airbnb.com>"],
        ["Subject", "Reservation confirmed - HMTEST123"],
        ["Date", "Wed, 01 Jan 2027 03:00:00 +0000"],
      ];
      const raw = buildSignedMessage({ headers, domain: "email.airbnb.com" });
      const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt: resolveTxtFor("email.airbnb.com", "test") });
      expectVerified(result, "email.airbnb.com");
    });
  });

  describe("public-key lookup follows a CNAME (real Airbnb selectors are CNAMEs to SendGrid)", () => {
    const CNAME_TARGET = "s1.domainkey.u1234567.wl099.sendgrid.net";

    it("falls back to resolveCname + resolveTxt(target) when the direct TXT query at the selector returns nothing", async () => {
      const raw = Buffer.from(buildSignedMessage(), "binary");
      const resolveTxt: ResolveTxtFn = vi.fn(async (hostname: string) => {
        if (hostname === "test._domainkey.airbnb.com") return []; // no TXT bundled at the CNAME name itself
        if (hostname === CNAME_TARGET) return [[`v=DKIM1; k=rsa; p=${PUBLIC_KEY_DER_B64}`]];
        throw new Error("NXDOMAIN");
      });
      const resolveCname = vi.fn(async (hostname: string) => {
        if (hostname === "test._domainkey.airbnb.com") return [CNAME_TARGET];
        throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      });
      const result = await verifyAirbnbDkimSignature(raw, { resolveTxt, resolveCname });
      expectVerified(result, "airbnb.com");
      expect(resolveCname).toHaveBeenCalledWith("test._domainkey.airbnb.com");
      expect(resolveTxt).toHaveBeenCalledWith(CNAME_TARGET);
    });

    it("falls back to the CNAME target when the direct TXT query throws ENODATA", async () => {
      const raw = Buffer.from(buildSignedMessage(), "binary");
      const resolveTxt: ResolveTxtFn = async (hostname: string) => {
        if (hostname === "test._domainkey.airbnb.com") throw Object.assign(new Error("no data"), { code: "ENODATA" });
        if (hostname === CNAME_TARGET) return [[`v=DKIM1; k=rsa; p=${PUBLIC_KEY_DER_B64}`]];
        throw new Error("NXDOMAIN");
      };
      const resolveCname = async (hostname: string) => (hostname === "test._domainkey.airbnb.com" ? [CNAME_TARGET] : []);
      const result = await verifyAirbnbDkimSignature(raw, { resolveTxt, resolveCname });
      expectVerified(result, "airbnb.com");
    });

    it("is a permanent failure (no temporaryDnsFailure) when there is no CNAME either", async () => {
      const raw = Buffer.from(buildSignedMessage(), "binary");
      const resolveTxt: ResolveTxtFn = async () => [];
      const resolveCname = async () => {
        throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      };
      const result = await verifyAirbnbDkimSignature(raw, { resolveTxt, resolveCname });
      expect(result.verified).toBe(false);
      expect(result.temporaryDnsFailure).toBeUndefined();
    });

    it("surfaces a transient DNS failure from the CNAME lookup itself as temporaryDnsFailure", async () => {
      const raw = Buffer.from(buildSignedMessage(), "binary");
      const resolveTxt: ResolveTxtFn = async () => [];
      const resolveCname = async () => {
        throw Object.assign(new Error("timeout"), { code: "ETIMEOUT" });
      };
      const result = await verifyAirbnbDkimSignature(raw, { resolveTxt, resolveCname });
      expect(result.verified).toBe(false);
      expect(result.temporaryDnsFailure).toBe(true);
    });

    it("does not attempt a CNAME fallback when the direct TXT query already found a usable key", async () => {
      const raw = Buffer.from(buildSignedMessage(), "binary");
      const resolveCname = vi.fn(async () => [CNAME_TARGET]);
      const result = await verifyAirbnbDkimSignature(raw, {
        resolveTxt: resolveTxtFor("airbnb.com", "test"),
        resolveCname,
      });
      expectVerified(result, "airbnb.com");
      expect(resolveCname).not.toHaveBeenCalled();
    });
  });

  describe("real Airbnb confirmation-email DKIM shape (sanitized fixture, d=automated.airbnb.com)", () => {
    /**
     * Mirrors a real Airbnb reservation-confirmation's observed DKIM structure:
     * `d=automated.airbnb.com`, `s=s1`, `a=rsa-sha256`, `c=relaxed/relaxed`, and
     * `h=content-type:date:from:mime-version:subject:to:cc:content-type:date:from:
     * subject:to` — Content-Type/Date/From/Subject/To each appear TWICE in both the
     * message and `h=` (a SendGrid relay hop duplicating them, each occurrence
     * identical), MIME-Version and Cc once each, and Message-ID is present but NOT in
     * `h=` at all. Every value here is synthetic — no guest PII, no real reservation
     * code, no real name.
     */
    function buildRealShapeMessage(): string {
      const body = "Your reservation is confirmed. Code: HMSYNTH000\r\n";
      const bodyHash = crypto.createHash("sha256").update(body, "binary").digest("base64");

      const values: Record<string, string> = {
        "content-type": "text/plain; charset=UTF-8",
        date: "Fri, 01 Jan 2027 03:00:00 +0000",
        from: "Airbnb <automated@airbnb.com>",
        "mime-version": "1.0",
        subject: "Reservation confirmed - HMSYNTH000",
        to: "host@example.com",
        cc: "caretaker@example.com",
      };
      // Matches the real observed h= list exactly: content-type/date/from/subject/to
      // each listed twice, mime-version/cc once.
      const hList = ["content-type", "date", "from", "mime-version", "subject", "to", "cc", "content-type", "date", "from", "subject", "to"];
      const tagsNoB = `v=1; a=rsa-sha256; c=relaxed/relaxed; d=automated.airbnb.com; s=s1; h=${hList.join(":")}; bh=${bodyHash}; b=`;

      // Relaxed header canonicalization, in h= order — since every duplicate pair shares
      // an identical value, which physical occurrence RFC 6376's bottom-up rule would
      // pick is immaterial: the canonical text for a given name is the same either way.
      const canonicalHeaderLines = hList.map((name) => `${name}:${values[name]}\r\n`);
      const canonicalSigLine = `dkim-signature:${tagsNoB.trim()}`;
      const signedData = canonicalHeaderLines.join("") + canonicalSigLine;
      const signatureB64 = crypto.createSign("RSA-SHA256").update(signedData, "binary").sign(privateKey, "base64");
      const finalTags = tagsNoB.replace(/b=$/, `b=${signatureB64}`);

      // Wire header block: each name in `values` appears twice (except mime-version/cc,
      // once), in the same relative order as the real sample, followed by an UNSIGNED
      // Message-ID.
      const wireOrder = ["content-type", "date", "from", "mime-version", "subject", "to", "cc", "content-type", "date", "from", "subject", "to"];
      const properCase: Record<string, string> = {
        "content-type": "Content-Type",
        date: "Date",
        from: "From",
        "mime-version": "MIME-Version",
        subject: "Subject",
        to: "To",
        cc: "Cc",
      };
      const headerBlock = wireOrder.map((name) => `${properCase[name]}: ${values[name]}`).join("\r\n");
      const messageId = "Message-ID: <synthetic-fixture-1@mail.airbnb.com>";
      return `${headerBlock}\r\n${messageId}\r\nDKIM-Signature: ${finalTags}\r\n\r\n${body}`;
    }

    it("verifies successfully against the real confirmation-email DKIM shape (CNAME-backed selector, unsigned Message-ID)", async () => {
      const raw = Buffer.from(buildRealShapeMessage(), "binary");
      const cnameTarget = "s1.domainkey.u7654321.wl100.sendgrid.net";
      const resolveTxt: ResolveTxtFn = async (hostname: string) => {
        if (hostname === cnameTarget) return [[`v=DKIM1; k=rsa; p=${PUBLIC_KEY_DER_B64}`]];
        return []; // direct query at the CNAME selector name itself finds nothing bundled
      };
      const resolveCname = async (hostname: string) => (hostname === "s1._domainkey.automated.airbnb.com" ? [cnameTarget] : []);
      const result = await verifyAirbnbDkimSignature(raw, { resolveTxt, resolveCname });
      expectVerified(result, "automated.airbnb.com");
    });

    it("rejects the same fixture if Subject is tampered after signing", async () => {
      const raw = buildRealShapeMessage();
      const tampered = raw.replace(/Reservation confirmed - HMSYNTH000/g, "Reservation confirmed - HMFORGED999");
      const result = await verifyAirbnbDkimSignature(Buffer.from(tampered, "binary"), {
        resolveTxt: resolveTxtFor("automated.airbnb.com", "s1"),
      });
      expect(result.verified).toBe(false);
    });

    it("rejects the same fixture if the body is tampered after signing", async () => {
      const raw = buildRealShapeMessage();
      const tampered = raw.replace("HMSYNTH000\r\n", "HMFORGED999\r\n");
      const result = await verifyAirbnbDkimSignature(Buffer.from(tampered, "binary"), {
        resolveTxt: resolveTxtFor("automated.airbnb.com", "s1"),
      });
      expect(result.verified).toBe(false);
    });

    it("a changed unsigned Message-ID does not bypass dedupe — the dedupeKey stays identical", async () => {
      const raw = buildRealShapeMessage();
      const withMessageIdB = raw.replace(
        "Message-ID: <synthetic-fixture-1@mail.airbnb.com>",
        "Message-ID: <completely-different-synthetic-id@mail.airbnb.com>"
      );
      const resolveTxt = resolveTxtFor("automated.airbnb.com", "s1");
      const resultA = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt });
      const resultB = await verifyAirbnbDkimSignature(Buffer.from(withMessageIdB, "binary"), { resolveTxt });
      expectVerified(resultA, "automated.airbnb.com");
      expectVerified(resultB, "automated.airbnb.com");
      expect(resultA.dedupeKey).toBe(resultB.dedupeKey);
    });
  });
});
