/**
 * Resend-specific half of the inbound Airbnb-email webhook (DEC-055 addendum) —
 * Svix signature verification, verified-event field extraction, and the raw-MIME
 * fetch/download behavior. All synthetic data; `resend` (the `emails.receiving.get` call)
 * and global `fetch` (the raw-MIME download) are mocked — no real network calls.
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import { Webhook } from "svix";

const { receivingGetMock } = vi.hoisted(() => ({ receivingGetMock: vi.fn() }));
vi.mock("resend", () => ({
  Resend: vi.fn().mockImplementation(() => ({ emails: { receiving: { get: receivingGetMock } } })),
}));

import {
  hasAnySvixHeader,
  verifyResendWebhookSignature,
  getResendEventType,
  getResendReceivedEmailId,
  fetchRawAirbnbEmailFromResend,
} from "../airbnb-resend-adapter";

function headersOf(record: Record<string, string>): { get(name: string): string | null } {
  const lower = Object.fromEntries(Object.entries(record).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name: string) => lower[name.toLowerCase()] ?? null };
}

const WEBHOOK_SECRET = "whsec_" + Buffer.from("synthetic-test-secret-bytes").toString("base64");

function signPayload(payload: string, opts: { id?: string; timestampSeconds?: number; secret?: string } = {}) {
  const id = opts.id ?? "msg_test_1";
  const timestampSeconds = opts.timestampSeconds ?? Math.floor(Date.now() / 1000);
  const wh = new Webhook(opts.secret ?? WEBHOOK_SECRET);
  const signature = wh.sign(id, new Date(timestampSeconds * 1000), payload);
  return { id, timestamp: String(timestampSeconds), signature };
}

describe("hasAnySvixHeader", () => {
  it("is false when no svix header is present", () => {
    expect(hasAnySvixHeader(headersOf({}))).toBe(false);
  });

  it("is true when any one of the three svix headers is present", () => {
    expect(hasAnySvixHeader(headersOf({ "svix-id": "msg_1" }))).toBe(true);
    expect(hasAnySvixHeader(headersOf({ "svix-timestamp": "123" }))).toBe(true);
    expect(hasAnySvixHeader(headersOf({ "svix-signature": "v1,x" }))).toBe(true);
  });
});

describe("verifyResendWebhookSignature", () => {
  const payload = JSON.stringify({ type: "email.received", data: { email_id: "em_123" } });

  it("accepts a valid signature and returns the parsed event", () => {
    const sig = signPayload(payload);
    const result = verifyResendWebhookSignature(Buffer.from(payload), sig, WEBHOOK_SECRET);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.event).toEqual(JSON.parse(payload));
  });

  it("rejects a tampered signature", () => {
    const sig = signPayload(payload);
    const result = verifyResendWebhookSignature(Buffer.from(payload), { ...sig, signature: "v1,deadbeefdeadbeef" }, WEBHOOK_SECRET);
    expect(result.ok).toBe(false);
  });

  it("rejects when the body doesn't match what was actually signed", () => {
    const sig = signPayload(payload);
    const tamperedBody = JSON.stringify({ type: "email.received", data: { email_id: "em_999" } });
    const result = verifyResendWebhookSignature(Buffer.from(tamperedBody), sig, WEBHOOK_SECRET);
    expect(result.ok).toBe(false);
  });

  it("rejects a missing svix-id header", () => {
    const sig = signPayload(payload);
    const result = verifyResendWebhookSignature(Buffer.from(payload), { ...sig, id: null }, WEBHOOK_SECRET);
    expect(result.ok).toBe(false);
  });

  it("rejects a missing svix-timestamp header", () => {
    const sig = signPayload(payload);
    const result = verifyResendWebhookSignature(Buffer.from(payload), { ...sig, timestamp: null }, WEBHOOK_SECRET);
    expect(result.ok).toBe(false);
  });

  it("rejects a missing svix-signature header", () => {
    const sig = signPayload(payload);
    const result = verifyResendWebhookSignature(Buffer.from(payload), { ...sig, signature: null }, WEBHOOK_SECRET);
    expect(result.ok).toBe(false);
  });

  it("rejects a stale (too old) timestamp", () => {
    const sig = signPayload(payload, { timestampSeconds: Math.floor(Date.now() / 1000) - 600 });
    const result = verifyResendWebhookSignature(Buffer.from(payload), sig, WEBHOOK_SECRET);
    expect(result.ok).toBe(false);
  });

  it("rejects a timestamp too far in the future", () => {
    const sig = signPayload(payload, { timestampSeconds: Math.floor(Date.now() / 1000) + 600 });
    const result = verifyResendWebhookSignature(Buffer.from(payload), sig, WEBHOOK_SECRET);
    expect(result.ok).toBe(false);
  });

  it("rejects a signature produced with a different secret", () => {
    const wrongSecret = "whsec_" + Buffer.from("a-completely-different-secret").toString("base64");
    const sig = signPayload(payload, { secret: wrongSecret });
    const result = verifyResendWebhookSignature(Buffer.from(payload), sig, WEBHOOK_SECRET);
    expect(result.ok).toBe(false);
  });

  it("never throws on a non-JSON payload that still carries a header-shaped signature", () => {
    expect(() => verifyResendWebhookSignature(Buffer.from("not json"), { id: "x", timestamp: "1", signature: "v1,x" }, WEBHOOK_SECRET)).not.toThrow();
  });
});

describe("getResendEventType / getResendReceivedEmailId", () => {
  it("reads type and email_id off a well-formed email.received event", () => {
    const event = { type: "email.received", data: { email_id: "em_abc" } };
    expect(getResendEventType(event)).toBe("email.received");
    expect(getResendReceivedEmailId(event)).toBe("em_abc");
  });

  it("reads the type of a non-received event without extracting an email id", () => {
    const event = { type: "email.sent", data: { email_id: "em_abc" } };
    expect(getResendEventType(event)).toBe("email.sent");
    expect(getResendReceivedEmailId(event)).toBeNull();
  });

  it("returns null for malformed/missing shapes", () => {
    expect(getResendReceivedEmailId({ type: "email.received", data: {} })).toBeNull();
    expect(getResendReceivedEmailId({ type: "email.received", data: { email_id: "" } })).toBeNull();
    expect(getResendReceivedEmailId(null)).toBeNull();
    expect(getResendReceivedEmailId("nope")).toBeNull();
    expect(getResendEventType(null)).toBeNull();
    expect(getResendEventType({ type: 123 })).toBeNull();
  });
});

describe("fetchRawAirbnbEmailFromResend", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    receivingGetMock.mockReset();
  });

  it("downloads and returns the exact raw MIME bytes on success", async () => {
    receivingGetMock.mockResolvedValue({
      data: { raw: { download_url: "https://example.com/raw/em_1", expires_at: "2027-01-01T00:00:00Z" } },
      error: null,
    });
    const rawBytes = Buffer.from("From: a@airbnb.com\r\n\r\nBody");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        body: null,
        arrayBuffer: async () => rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength),
      })
    );
    const result = await fetchRawAirbnbEmailFromResend("em_1", "test-api-key");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.raw.equals(rawBytes)).toBe(true);
  });

  it("returns not_found on a 404 from the Resend API (permanent — no retry)", async () => {
    receivingGetMock.mockResolvedValue({ data: null, error: { statusCode: 404, message: "not found", name: "not_found" } });
    const result = await fetchRawAirbnbEmailFromResend("em_missing", "test-api-key");
    expect(result).toEqual({ ok: false, outcome: "not_found" });
  });

  it("returns retry on a transient 5xx from the Resend API", async () => {
    receivingGetMock.mockResolvedValue({ data: null, error: { statusCode: 500, message: "oops", name: "application_error" } });
    const result = await fetchRawAirbnbEmailFromResend("em_1", "test-api-key");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.outcome).toBe("retry");
  });

  it("returns retry on a 429 from the Resend API", async () => {
    receivingGetMock.mockResolvedValue({ data: null, error: { statusCode: 429, message: "rate limited", name: "rate_limit_exceeded" } });
    const result = await fetchRawAirbnbEmailFromResend("em_1", "test-api-key");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.outcome).toBe("retry");
  });

  it("returns retry when the Resend API call itself throws (network failure)", async () => {
    receivingGetMock.mockRejectedValue(new Error("network down"));
    const result = await fetchRawAirbnbEmailFromResend("em_1", "test-api-key");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.outcome).toBe("retry");
  });

  it("returns retry when raw.download_url is missing", async () => {
    receivingGetMock.mockResolvedValue({ data: { raw: null }, error: null });
    const result = await fetchRawAirbnbEmailFromResend("em_1", "test-api-key");
    expect(result).toEqual({ ok: false, outcome: "retry", reason: "missing_raw_url" });
  });

  it("never fetches, and returns retry, for a non-https download url", async () => {
    receivingGetMock.mockResolvedValue({ data: { raw: { download_url: "http://example.com/raw/em_1" } }, error: null });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const result = await fetchRawAirbnbEmailFromResend("em_1", "test-api-key");
    expect(result).toEqual({ ok: false, outcome: "retry", reason: "invalid_raw_url" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns retry when the download itself fails transiently (network error)", async () => {
    receivingGetMock.mockResolvedValue({ data: { raw: { download_url: "https://example.com/raw/em_1" } }, error: null });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNRESET")));
    const result = await fetchRawAirbnbEmailFromResend("em_1", "test-api-key");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.outcome).toBe("retry");
  });

  it("returns not_found when the download URL itself 404s", async () => {
    receivingGetMock.mockResolvedValue({ data: { raw: { download_url: "https://example.com/raw/em_1" } }, error: null });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404, body: null }));
    const result = await fetchRawAirbnbEmailFromResend("em_1", "test-api-key");
    expect(result).toEqual({ ok: false, outcome: "not_found" });
  });

  it("returns retry when the download URL responds with a transient 5xx", async () => {
    receivingGetMock.mockResolvedValue({ data: { raw: { download_url: "https://example.com/raw/em_1" } }, error: null });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503, body: null }));
    const result = await fetchRawAirbnbEmailFromResend("em_1", "test-api-key");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.outcome).toBe("retry");
  });

  it("returns too_large once the streamed download exceeds the 4 MiB cap, without buffering further", async () => {
    receivingGetMock.mockResolvedValue({ data: { raw: { download_url: "https://example.com/raw/em_1" } }, error: null });
    const chunk = new Uint8Array(3 * 1024 * 1024);
    let reads = 0;
    const cancel = vi.fn(async () => {});
    const reader = {
      read: async () => {
        reads += 1;
        if (reads <= 2) return { done: false, value: chunk };
        return { done: true, value: undefined };
      },
      cancel,
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, body: { getReader: () => reader } }));
    const result = await fetchRawAirbnbEmailFromResend("em_1", "test-api-key");
    expect(result).toEqual({ ok: false, outcome: "too_large" });
    expect(cancel).toHaveBeenCalled();
  });
});
