/**
 * Provider-neutral inbound Airbnb-email webhook route — auth wiring, size/content-type
 * handling, and no-PII logging. `processAirbnbSyncMessage` (the shared DEC-049 writer) and
 * the DKIM content-authenticity check are mocked here — their own correctness is covered
 * by `src/lib/__tests__/airbnb-inbound-webhook-dedup.test.ts` and
 * `airbnb-webhook-dkim.test.ts`. Every fixture is synthetic.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import crypto from "node:crypto";
import type { NextRequest } from "next/server";

const { processAirbnbSyncMessage, evaluateInboundEmailAuthenticity } = vi.hoisted(() => ({
  processAirbnbSyncMessage: vi.fn(),
  evaluateInboundEmailAuthenticity: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/airbnb-email-sync", () => ({ processAirbnbSyncMessage }));
vi.mock("@/lib/airbnb-webhook-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/airbnb-webhook-auth")>();
  return { ...actual, evaluateInboundEmailAuthenticity };
});

import { POST } from "../route";

const ORIGINAL_SECRET = process.env.AIRBNB_INBOUND_WEBHOOK_SECRET;
afterEach(() => {
  if (ORIGINAL_SECRET === undefined) delete process.env.AIRBNB_INBOUND_WEBHOOK_SECRET;
  else process.env.AIRBNB_INBOUND_WEBHOOK_SECRET = ORIGINAL_SECRET;
});

const DEFAULT_VERIFIED_EMAIL = {
  raw: Buffer.from(""),
  messageId: "synthetic-1@airbnb.com",
  emailDate: new Date("2027-01-01T03:00:00Z"),
  subject: "Reservation confirmed - Guest A arrives Mar 1",
  bodyText: "Body text.",
  fromAddress: "Airbnb <automated@airbnb.com>",
  returnPath: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.AIRBNB_INBOUND_WEBHOOK_SECRET = "test-webhook-secret";
  evaluateInboundEmailAuthenticity.mockResolvedValue({ trusted: true, alignedDomain: "airbnb.com", email: DEFAULT_VERIFIED_EMAIL });
  processAirbnbSyncMessage.mockResolvedValue({
    outcome: "created",
    classification: "new_reservation",
    skippedAlreadyProcessed: false,
    needsReview: false,
  });
});

const RAW_MESSAGE = [
  "From: Airbnb <automated@airbnb.com>",
  "Subject: Reservation confirmed - Guest A arrives Mar 1",
  "Message-ID: <synthetic-1@airbnb.com>",
  "",
  "Body text.",
  "",
].join("\r\n");

function makeRequest(
  body: string | Buffer,
  opts: { contentType?: string; authHeader?: string; contentLength?: number; signatureHeader?: string; arrayBufferSpy?: ReturnType<typeof vi.fn> } = {}
): NextRequest {
  const buf = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  const headers = new Headers();
  headers.set("content-type", opts.contentType ?? "application/json");
  if (opts.authHeader !== undefined) headers.set("authorization", opts.authHeader);
  if (opts.contentLength !== undefined) headers.set("content-length", String(opts.contentLength));
  if (opts.signatureHeader !== undefined) headers.set("x-airbnb-webhook-signature", opts.signatureHeader);
  const arrayBuffer = async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return {
    headers,
    arrayBuffer: opts.arrayBufferSpy ? opts.arrayBufferSpy.mockImplementation(arrayBuffer) : arrayBuffer,
  } as unknown as NextRequest;
}

describe("POST /api/webhooks/airbnb-email — gateway secret auth (fail closed)", () => {
  it("503s when AIRBNB_INBOUND_WEBHOOK_SECRET is unset — never processes anything", async () => {
    delete process.env.AIRBNB_INBOUND_WEBHOOK_SECRET;
    const res = await POST(makeRequest("{}", { authHeader: "Bearer anything" }));
    expect(res.status).toBe(503);
    expect(processAirbnbSyncMessage).not.toHaveBeenCalled();
  });

  it("401s with a missing Authorization header", async () => {
    const res = await POST(makeRequest("{}"));
    expect(res.status).toBe(401);
    expect(processAirbnbSyncMessage).not.toHaveBeenCalled();
  });

  it("401s with a wrong bearer token", async () => {
    const res = await POST(makeRequest("{}", { authHeader: "Bearer wrong" }));
    expect(res.status).toBe(401);
    expect(processAirbnbSyncMessage).not.toHaveBeenCalled();
  });

  it("never reads the request body when there is neither a Bearer token nor a signature header (review fix)", async () => {
    const arrayBufferSpy = vi.fn();
    const res = await POST(makeRequest("{}", { arrayBufferSpy }));
    expect(res.status).toBe(401);
    expect(arrayBufferSpy).not.toHaveBeenCalled();
  });

  it("never reads the request body when the Bearer token is wrong and no signature header is present (review fix)", async () => {
    const arrayBufferSpy = vi.fn();
    const res = await POST(makeRequest("{}", { authHeader: "Bearer wrong", arrayBufferSpy }));
    expect(res.status).toBe(401);
    expect(arrayBufferSpy).not.toHaveBeenCalled();
  });

  it("authenticates via a correct HMAC signature header alone, with no Authorization header at all", async () => {
    const secret = "test-webhook-secret";
    const payload = JSON.stringify({ from: "automated@airbnb.com", subject: "x", text: "y" });
    const now = new Date();
    const ts = Math.floor(now.getTime() / 1000);
    const bodyBuf = Buffer.from(payload, "utf8");
    const sig = crypto.createHmac("sha256", secret).update(`${ts}.${bodyBuf.toString("binary")}`, "binary").digest("hex");
    const res = await POST(makeRequest(payload, { signatureHeader: `t=${ts},v1=${sig}` }));
    expect(res.status).toBe(200);
    expect(processAirbnbSyncMessage).toHaveBeenCalledTimes(1);
  });

  it("401s a signature header present but with the wrong HMAC", async () => {
    const res = await POST(makeRequest("{}", { signatureHeader: "t=9999999999,v1=deadbeef" }));
    expect(res.status).toBe(401);
    expect(processAirbnbSyncMessage).not.toHaveBeenCalled();
  });

  it("accepts a correct bearer token", async () => {
    const res = await POST(
      makeRequest(JSON.stringify({ from: "automated@airbnb.com", subject: "x", text: "y" }), {
        authHeader: "Bearer test-webhook-secret",
      })
    );
    expect(res.status).toBe(200);
    expect(processAirbnbSyncMessage).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/webhooks/airbnb-email — request size limit", () => {
  it("413s when Content-Length declares an oversized body, without reading it", async () => {
    const res = await POST(
      makeRequest("{}", { authHeader: "Bearer test-webhook-secret", contentLength: 10 * 1024 * 1024 })
    );
    expect(res.status).toBe(413);
    expect(processAirbnbSyncMessage).not.toHaveBeenCalled();
  });

  it("413s when the actual body exceeds the limit even without a Content-Length header", async () => {
    const big = Buffer.alloc(5 * 1024 * 1024, "a");
    const res = await POST(makeRequest(big, { authHeader: "Bearer test-webhook-secret", contentType: "text/plain" }));
    expect(res.status).toBe(413);
    expect(processAirbnbSyncMessage).not.toHaveBeenCalled();
  });
});

describe("POST /api/webhooks/airbnb-email — transient DNS failure during DKIM verification", () => {
  it("503s and never processes/records anything when DKIM verification fails only due to a transient DNS error", async () => {
    evaluateInboundEmailAuthenticity.mockResolvedValue({ trusted: false, reason: "Temporary DNS failure.", temporaryDnsFailure: true });
    const res = await POST(
      makeRequest(JSON.stringify({ from: "automated@airbnb.com", subject: "x", text: "y" }), { authHeader: "Bearer test-webhook-secret" })
    );
    expect(res.status).toBe(503);
    expect(processAirbnbSyncMessage).not.toHaveBeenCalled();
  });
});

describe("POST /api/webhooks/airbnb-email — content type handling", () => {
  it("415s on an unsupported content type", async () => {
    const res = await POST(makeRequest("whatever", { authHeader: "Bearer test-webhook-secret", contentType: "application/xml" }));
    expect(res.status).toBe(415);
    expect(processAirbnbSyncMessage).not.toHaveBeenCalled();
  });

  it("400s on malformed JSON", async () => {
    const res = await POST(makeRequest("{not json", { authHeader: "Bearer test-webhook-secret", contentType: "application/json" }));
    expect(res.status).toBe(400);
    expect(processAirbnbSyncMessage).not.toHaveBeenCalled();
  });

  it("accepts raw MIME (message/rfc822)", async () => {
    const res = await POST(makeRequest(RAW_MESSAGE, { authHeader: "Bearer test-webhook-secret", contentType: "message/rfc822" }));
    expect(res.status).toBe(200);
    expect(processAirbnbSyncMessage).toHaveBeenCalledTimes(1);
    const [, config] = processAirbnbSyncMessage.mock.calls[0];
    expect(config).toEqual({ mode: "webhook_dkim", allowedForwarders: [] });
  });

  it("accepts { raw: base64 } JSON", async () => {
    const payload = JSON.stringify({ raw: Buffer.from(RAW_MESSAGE, "binary").toString("base64") });
    const res = await POST(makeRequest(payload, { authHeader: "Bearer test-webhook-secret", contentType: "application/json" }));
    expect(res.status).toBe(200);
    expect(processAirbnbSyncMessage).toHaveBeenCalledTimes(1);
  });

  it("accepts structured JSON fields and reports untrusted when content authenticity fails", async () => {
    evaluateInboundEmailAuthenticity.mockResolvedValue({ trusted: false, reason: "No raw MIME available." });
    processAirbnbSyncMessage.mockResolvedValue({
      outcome: "untrusted",
      classification: "untrusted_source",
      skippedAlreadyProcessed: false,
      needsReview: false,
    });
    const payload = JSON.stringify({ from: "automated@airbnb.com", subject: "Reservation confirmed - Guest A", text: "body" });
    const res = await POST(makeRequest(payload, { authHeader: "Bearer test-webhook-secret", contentType: "application/json" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.outcome).toBe("untrusted");

    const [, , message] = processAirbnbSyncMessage.mock.calls[0];
    expect(message.dkimVerified).toBe(false);
    expect(message.dkimAlignedDomain).toBeNull();
  });
});

describe("POST /api/webhooks/airbnb-email — response shape and logging carry no PII", () => {
  it("response body contains only outcome/classification/flags, never guest fields", async () => {
    const res = await POST(
      makeRequest(
        JSON.stringify({
          from: "automated@airbnb.com",
          subject: "Reservation confirmed - Guest A arrives Mar 1",
          text: "Guest: Juan Dela Cruz, phone 09171234567, email juan@example.com",
        }),
        { authHeader: "Bearer test-webhook-secret", contentType: "application/json" }
      )
    );
    const body = await res.json();
    expect(body).toEqual({ outcome: "created", classification: "new_reservation", skippedAlreadyProcessed: false, needsReview: false });
    expect(JSON.stringify(body)).not.toMatch(/Juan|Cruz|09171234567|juan@example\.com/);
  });

  it("never logs guest PII on success", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await POST(
        makeRequest(
          JSON.stringify({
            from: "automated@airbnb.com",
            subject: "Reservation confirmed - Guest A",
            text: "Guest: Juan Dela Cruz, phone 09171234567, email juan@example.com",
          }),
          { authHeader: "Bearer test-webhook-secret", contentType: "application/json" }
        )
      );
      const logged = logSpy.mock.calls.map((c) => JSON.stringify(c)).join("\n");
      expect(logged).not.toMatch(/Juan|Cruz|09171234567|juan@example\.com/);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("never echoes an internal error message on failure", async () => {
    processAirbnbSyncMessage.mockRejectedValue(new Error("connect ECONNREFUSED db.internal.example:5432 user=admin pass=hunter2"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await POST(
        makeRequest(JSON.stringify({ from: "automated@airbnb.com", subject: "x", text: "y" }), {
          authHeader: "Bearer test-webhook-secret",
        })
      );
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(JSON.stringify(body)).not.toMatch(/hunter2|db\.internal\.example/);
      const logged = errSpy.mock.calls.map((c) => JSON.stringify(c)).join("\n");
      expect(logged).not.toMatch(/hunter2|db\.internal\.example/);
    } finally {
      errSpy.mockRestore();
    }
  });
});
