import { describe, expect, it, vi, afterEach } from "vitest";
import crypto from "node:crypto";
import {
  verifyInboundGatewaySecret,
  evaluateInboundEmailAuthenticity,
  WEBHOOK_SIGNATURE_HEADER,
} from "../airbnb-webhook-auth";

function headersOf(record: Record<string, string>): { get(name: string): string | null } {
  const lower = Object.fromEntries(Object.entries(record).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name: string) => lower[name.toLowerCase()] ?? null };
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

describe("evaluateInboundEmailAuthenticity", () => {
  it("is untrusted when there is no DKIM target (structured-JSON-only payload)", async () => {
    const verdict = await evaluateInboundEmailAuthenticity({ dkimTarget: null });
    expect(verdict.trusted).toBe(false);
  });

  it("is untrusted when DKIM verification fails", async () => {
    const raw = Buffer.from("From: x@example.com\r\nSubject: hi\r\n\r\nbody\r\n", "binary");
    const verdict = await evaluateInboundEmailAuthenticity(
      { dkimTarget: raw },
      { resolveTxt: vi.fn(async () => [[]]) }
    );
    expect(verdict.trusted).toBe(false);
  });
});
