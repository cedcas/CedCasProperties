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
    expect(result).toEqual({ verified: true, domain: "airbnb.com" });
  });

  it("accepts a subdomain of airbnb.com", async () => {
    const raw = Buffer.from(buildSignedMessage({ domain: "email.airbnb.com" }), "binary");
    const result = await verifyAirbnbDkimSignature(raw, { resolveTxt: resolveTxtFor("email.airbnb.com", "test") });
    expect(result.verified).toBe(true);
    expect(result.domain).toBe("email.airbnb.com");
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
    expect(result.verified).toBe(true);
    expect(result.domain).toBe("airbnb.com");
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
        expect(result).toEqual({ verified: true, domain: "airbnb.com" });
      });
    }
  });

  it("defaults to header-mode-only, body=simple when c= has a single value (e.g. c=relaxed)", async () => {
    const raw = Buffer.from(buildSignedMessage({ canonicalization: "relaxed" }), "binary");
    const result = await verifyAirbnbDkimSignature(raw, { resolveTxt: resolveTxtFor("airbnb.com", "test") });
    expect(result).toEqual({ verified: true, domain: "airbnb.com" });
  });

  it("defaults to simple/simple when the c= tag is omitted entirely", async () => {
    const raw = Buffer.from(buildSignedMessage({ omitCanonicalizationTag: true }), "binary");
    const result = await verifyAirbnbDkimSignature(raw, { resolveTxt: resolveTxtFor("airbnb.com", "test") });
    expect(result).toEqual({ verified: true, domain: "airbnb.com" });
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

    it("rejects a signature whose h= list does not cover a Date header that IS present", async () => {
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

    it("accepts a signature whose h= list covers From/Subject only when no Message-ID/Date header is present at all", async () => {
      const headers: [string, string][] = [
        ["From", "Airbnb <automated@airbnb.com>"],
        ["Subject", "Reservation confirmed - HMTEST123"],
      ];
      const raw = buildSignedMessage({ headers });
      const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt: resolveTxtFor("airbnb.com", "test") });
      expect(result.verified).toBe(true);
    });

    for (const dup of ["From", "Subject", "Message-ID", "Date"]) {
      it(`rejects a message with a duplicate (second, unsigned) ${dup} header, without a DNS lookup`, async () => {
        const raw = buildSignedMessage({ duplicateHeaderName: dup });
        const resolveTxt = vi.fn(resolveTxtFor("airbnb.com", "test"));
        const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt });
        expect(result.verified).toBe(false);
        expect(resolveTxt).not.toHaveBeenCalled();
      });
    }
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
        ["Message-ID", "<test-1@airbnb.com>"],
      ];
      const raw = buildSignedMessage({ headers, domain: "email.airbnb.com" });
      const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), { resolveTxt: resolveTxtFor("email.airbnb.com", "test") });
      expect(result.verified).toBe(true);
    });
  });
});
