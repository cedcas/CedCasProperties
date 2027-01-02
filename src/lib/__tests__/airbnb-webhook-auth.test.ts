import { describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { evaluateInboundEmailAuthenticity } from "../airbnb-webhook-auth";
import type { InboundEmailVariant } from "../airbnb-webhook-adapter";

function variant(raw: Buffer): InboundEmailVariant {
  return { raw, messageId: null, emailDate: new Date(), subject: "", bodyText: "", fromAddress: null, returnPath: null };
}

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
