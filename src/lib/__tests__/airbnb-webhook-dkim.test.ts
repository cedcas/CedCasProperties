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

interface BuildOptions {
  domain?: string;
  selector?: string;
  algorithm?: string;
  canonicalization?: string;
  extraTags?: string;
  headers?: [string, string][];
  body?: string;
}

/** Builds a raw RFC 5322 message with a valid (unless `algorithm`/`canonicalization` is
 *  deliberately wrong) RSA-SHA256 relaxed/relaxed DKIM-Signature, signed with the test
 *  keypair above. Headers/body are chosen simple (single-line, single-space, no fold)
 *  so their relaxed-canonical form is just `name.toLowerCase() + ":" + value.trim()` —
 *  computed here independently of `airbnb-webhook-dkim.ts`'s own canonicalizer. */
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

  const bodyHash = crypto.createHash("sha256").update(body, "binary").digest("base64");
  const hList = headers.map(([name]) => name.toLowerCase()).join(":");
  const extra = options.extraTags ? `${options.extraTags}; ` : "";
  const tagsNoB = `v=1; a=${algorithm}; c=${canonicalization}; d=${domain}; s=${selector}; ${extra}h=${hList}; bh=${bodyHash}; b=`;

  const canonicalHeaderLines = headers.map(([name, value]) => `${name.toLowerCase()}:${value.trim()}\r\n`);
  const canonicalSigLine = `dkim-signature:${tagsNoB.trim()}`;
  const signedData = canonicalHeaderLines.join("") + canonicalSigLine;

  let signatureB64 = "INVALID";
  if (algorithm === "rsa-sha256" && canonicalization === "relaxed/relaxed") {
    signatureB64 = crypto.createSign("RSA-SHA256").update(signedData, "binary").sign(privateKey, "base64");
  }
  const finalTags = tagsNoB.replace(/b=$/, `b=${signatureB64}`);

  const headerBlock = headers.map(([name, value]) => `${name}: ${value}`).join("\r\n");
  return `${headerBlock}\r\nDKIM-Signature: ${finalTags}\r\n\r\n${body}`;
}

describe("verifyAirbnbDkimSignature", () => {
  it("verifies a correctly signed message aligned to airbnb.com", async () => {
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

  it("rejects simple/simple canonicalization without a DNS lookup", async () => {
    const raw = buildSignedMessage({ canonicalization: "simple/simple" });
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

  it("fails closed when DNS lookup fails", async () => {
    const raw = buildSignedMessage();
    const result = await verifyAirbnbDkimSignature(Buffer.from(raw, "binary"), {
      resolveTxt: async () => {
        throw new Error("NXDOMAIN");
      },
    });
    expect(result.verified).toBe(false);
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
});
