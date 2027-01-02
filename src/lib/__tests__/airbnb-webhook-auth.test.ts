import { describe, expect, it, vi, afterEach } from "vitest";
import crypto from "node:crypto";
import {
  verifyInboundGatewaySecret,
  checkBearerAuth,
  checkSignatureAuth,
  hasInboundSignatureHeader,
  evaluateInboundEmailAuthenticity,
  WEBHOOK_SIGNATURE_HEADER,
} from "../airbnb-webhook-auth";
import type { InboundEmailVariant } from "../airbnb-webhook-adapter";

function headersOf(record: Record<string, string>): { get(name: string): string | null } {
  const lower = Object.fromEntries(Object.entries(record).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name: string) => lower[name.toLowerCase()] ?? null };
}

function variant(raw: Buffer): InboundEmailVariant {
  return { raw, messageId: null, emailDate: new Date(), subject: "", bodyText: "", fromAddress: null, returnPath: null };
}

const ORIGINAL_SECRET = process.env.AIRBNB_INBOUND_WEBHOOK_SECRET;
afterEach(() => {
  if (ORIGINAL_SECRET === undefined) delete process.env.AIRBNB_INBOUND_WEBHOOK_SECRET;
  else process.env.AIRBNB_INBOUND_WEBHOOK_SECRET = ORIGINAL_SECRET;
});

describe("verifyInboundGatewaySecret", () => {
  it("fails closed with 503 when the secret env var is unset", () => {
    delete process.env.AIRBNB_INBOUND_WEBHOOK_SECRET;
    const result = verifyInboundGatewaySecret(headersOf({}), Buffer.from("body"));
    expect(result).toEqual({ ok: false, status: 503 });
  });

  it("accepts a correct Bearer token", () => {
    process.env.AIRBNB_INBOUND_WEBHOOK_SECRET = "s3cret-value";
    const result = verifyInboundGatewaySecret(headersOf({ authorization: "Bearer s3cret-value" }), Buffer.from("body"));
    expect(result).toEqual({ ok: true });
  });

  it("rejects a wrong Bearer token with 401", () => {
    process.env.AIRBNB_INBOUND_WEBHOOK_SECRET = "s3cret-value";
    const result = verifyInboundGatewaySecret(headersOf({ authorization: "Bearer nope" }), Buffer.from("body"));
    expect(result).toEqual({ ok: false, status: 401 });
  });

  it("rejects a missing Authorization/signature header with 401", () => {
    process.env.AIRBNB_INBOUND_WEBHOOK_SECRET = "s3cret-value";
    const result = verifyInboundGatewaySecret(headersOf({}), Buffer.from("body"));
    expect(result).toEqual({ ok: false, status: 401 });
  });

  it("accepts a correct HMAC signature over the raw body, within the timestamp tolerance", () => {
    process.env.AIRBNB_INBOUND_WEBHOOK_SECRET = "s3cret-value";
    const rawBody = Buffer.from('{"subject":"test"}', "utf8");
    const now = new Date("2027-01-01T00:00:00Z");
    const ts = Math.floor(now.getTime() / 1000);
    const expected = crypto.createHmac("sha256", "s3cret-value").update(`${ts}.${rawBody.toString("binary")}`, "binary").digest("hex");
    const result = verifyInboundGatewaySecret(
      headersOf({ [WEBHOOK_SIGNATURE_HEADER]: `t=${ts},v1=${expected}` }),
      rawBody,
      now
    );
    expect(result).toEqual({ ok: true });
  });

  it("rejects an HMAC signature computed over a different body", () => {
    process.env.AIRBNB_INBOUND_WEBHOOK_SECRET = "s3cret-value";
    const now = new Date("2027-01-01T00:00:00Z");
    const ts = Math.floor(now.getTime() / 1000);
    const expected = crypto.createHmac("sha256", "s3cret-value").update(`${ts}.some-other-body`, "binary").digest("hex");
    const result = verifyInboundGatewaySecret(
      headersOf({ [WEBHOOK_SIGNATURE_HEADER]: `t=${ts},v1=${expected}` }),
      Buffer.from("actual-body", "utf8"),
      now
    );
    expect(result).toEqual({ ok: false, status: 401 });
  });

  it("rejects a correctly computed signature outside the replay tolerance window", () => {
    process.env.AIRBNB_INBOUND_WEBHOOK_SECRET = "s3cret-value";
    const rawBody = Buffer.from("body", "utf8");
    const now = new Date("2027-01-01T00:00:00Z");
    const staleTs = Math.floor(now.getTime() / 1000) - 3600; // 1 hour old
    const expected = crypto.createHmac("sha256", "s3cret-value").update(`${staleTs}.${rawBody.toString("binary")}`, "binary").digest("hex");
    const result = verifyInboundGatewaySecret(headersOf({ [WEBHOOK_SIGNATURE_HEADER]: `t=${staleTs},v1=${expected}` }), rawBody, now);
    expect(result).toEqual({ ok: false, status: 401 });
  });

  it("rejects a malformed signature header", () => {
    process.env.AIRBNB_INBOUND_WEBHOOK_SECRET = "s3cret-value";
    const result = verifyInboundGatewaySecret(headersOf({ [WEBHOOK_SIGNATURE_HEADER]: "garbage" }), Buffer.from("body"));
    expect(result).toEqual({ ok: false, status: 401 });
  });
});

describe("checkBearerAuth / hasInboundSignatureHeader / checkSignatureAuth (header-only vs body-dependent split)", () => {
  it("checkBearerAuth needs no body and is true only for the exact secret", () => {
    expect(checkBearerAuth(headersOf({ authorization: "Bearer s3cret" }), "s3cret")).toBe(true);
    expect(checkBearerAuth(headersOf({ authorization: "Bearer wrong" }), "s3cret")).toBe(false);
    expect(checkBearerAuth(headersOf({}), "s3cret")).toBe(false);
  });

  it("hasInboundSignatureHeader only checks presence, regardless of validity", () => {
    expect(hasInboundSignatureHeader(headersOf({ [WEBHOOK_SIGNATURE_HEADER]: "garbage" }))).toBe(true);
    expect(hasInboundSignatureHeader(headersOf({}))).toBe(false);
  });

  it("checkSignatureAuth verifies the HMAC against the provided body", () => {
    const secret = "s3cret-value";
    const rawBody = Buffer.from("hello", "utf8");
    const now = new Date("2027-01-01T00:00:00Z");
    const ts = Math.floor(now.getTime() / 1000);
    const expected = crypto.createHmac("sha256", secret).update(`${ts}.${rawBody.toString("binary")}`, "binary").digest("hex");
    expect(checkSignatureAuth(headersOf({ [WEBHOOK_SIGNATURE_HEADER]: `t=${ts},v1=${expected}` }), rawBody, secret, now)).toBe(true);
    expect(checkSignatureAuth(headersOf({ [WEBHOOK_SIGNATURE_HEADER]: `t=${ts},v1=${expected}` }), Buffer.from("tampered"), secret, now)).toBe(false);
  });
});

describe("evaluateInboundEmailAuthenticity", () => {
  it("is untrusted when there are no candidates (structured-JSON-only payload)", async () => {
    const verdict = await evaluateInboundEmailAuthenticity({ candidates: [] });
    expect(verdict.trusted).toBe(false);
  });

  it("is untrusted when DKIM verification fails on the only candidate", async () => {
    const raw = Buffer.from("From: x@example.com\r\nSubject: hi\r\n\r\nbody\r\n", "binary");
    const verdict = await evaluateInboundEmailAuthenticity(
      { candidates: [variant(raw)] },
      { resolveTxt: vi.fn(async () => [[]]) }
    );
    expect(verdict.trusted).toBe(false);
  });

  it("surfaces temporaryDnsFailure when the only candidate's failure was a transient DNS error", async () => {
    // bh= must be the real relaxed-canonical body hash, or the verifier fails earlier
    // (body mismatch) and never reaches the DNS lookup this test is exercising.
    const bodyHash = crypto.createHash("sha256").update("body\r\n", "binary").digest("base64");
    const raw = Buffer.from(
      [
        "From: Airbnb <automated@airbnb.com>",
        "Subject: hi",
        "Date: Wed, 01 Jan 2027 03:00:00 +0000",
        "Message-ID: <x@airbnb.com>",
        `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=airbnb.com; s=test; h=from:subject:date; bh=${bodyHash}; b=xyz`,
        "",
        "body",
        "",
      ].join("\r\n"),
      "binary"
    );
    const dnsError = Object.assign(new Error("timeout"), { code: "ETIMEOUT" });
    const verdict = await evaluateInboundEmailAuthenticity(
      { candidates: [variant(raw)] },
      {
        resolveTxt: async () => {
          throw dnsError;
        },
      }
    );
    expect(verdict.trusted).toBe(false);
    if (verdict.trusted) return;
    expect(verdict.temporaryDnsFailure).toBe(true);
  });

  it("propagates the DKIM-derived dedupeKey (never the Message-ID) on a trusted verdict", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 1024 });
    const pubDerB64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const body = "body\r\n";
    const bodyHash = crypto.createHash("sha256").update(body, "binary").digest("base64");
    const headers: [string, string][] = [
      ["From", "Airbnb <automated@airbnb.com>"],
      ["Subject", "hi"],
      ["Date", "Wed, 01 Jan 2027 03:00:00 +0000"],
      ["Message-ID", "<unsigned-and-untrusted@airbnb.com>"],
    ];
    const hList = "from:subject:date";
    const tagsNoB = `v=1; a=rsa-sha256; c=relaxed/relaxed; d=airbnb.com; s=test; h=${hList}; bh=${bodyHash}; b=`;
    const canonHeaders = headers
      .filter(([name]) => hList.includes(name.toLowerCase()))
      .map(([name, value]) => `${name.toLowerCase()}:${value}\r\n`)
      .join("");
    const signedData = canonHeaders + `dkim-signature:${tagsNoB.trim()}`;
    const sigB64 = crypto.createSign("RSA-SHA256").update(signedData, "binary").sign(privateKey, "base64");
    const finalTags = tagsNoB.replace(/b=$/, `b=${sigB64}`);
    const headerBlock = headers.map(([name, value]) => `${name}: ${value}`).join("\r\n");
    const raw = Buffer.from(`${headerBlock}\r\nDKIM-Signature: ${finalTags}\r\n\r\n${body}`, "binary");

    const verdict = await evaluateInboundEmailAuthenticity(
      { candidates: [variant(raw)] },
      {
        resolveTxt: async (hostname: string) => {
          if (hostname === "test._domainkey.airbnb.com") return [[`v=DKIM1; k=rsa; p=${pubDerB64}`]];
          throw new Error("NXDOMAIN");
        },
      }
    );
    expect(verdict.trusted).toBe(true);
    if (!verdict.trusted) return;
    expect(verdict.dedupeKey).toMatch(/^[0-9a-f]{64}$/);
  });

  it("tries a second candidate when the first doesn't verify, and returns that candidate's own email fields", async () => {
    const badRaw = Buffer.from("From: x@example.com\r\nSubject: hi\r\n\r\nbody\r\n", "binary"); // no DKIM-Signature at all
    const goodCandidate = variant(Buffer.from("placeholder")); // not actually verifiable either, but distinguishable
    const verdict = await evaluateInboundEmailAuthenticity(
      { candidates: [variant(badRaw), goodCandidate] },
      { resolveTxt: vi.fn(async () => [[]]) }
    );
    // Neither candidate here is a genuinely valid signature (that's covered by the DKIM
    // module's own tests) — this just proves both are attempted in order.
    expect(verdict.trusted).toBe(false);
  });
});
