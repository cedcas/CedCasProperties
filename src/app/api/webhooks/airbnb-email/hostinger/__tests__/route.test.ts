/**
 * Hostinger mailbox-webhook route (`POST /api/webhooks/airbnb-email/hostinger`) — auth,
 * payload variants, raw fetch, DKIM failure, duplicates, and no-PII logging.
 * `locateAndFetchHostingerMessage` (its own correctness — search/disambiguation — is
 * covered by `airbnb-hostinger-adapter.test.ts`) and `processAirbnbSyncMessage`/
 * `evaluateInboundEmailAuthenticity` (the shared DEC-049 writer and DKIM check, covered
 * elsewhere) are mocked here. Every fixture is synthetic.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";

const { processAirbnbSyncMessage, evaluateInboundEmailAuthenticity, locateAndFetchHostingerMessage } = vi.hoisted(() => ({
  processAirbnbSyncMessage: vi.fn(),
  evaluateInboundEmailAuthenticity: vi.fn(),
  locateAndFetchHostingerMessage: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/airbnb-email-sync", () => ({ processAirbnbSyncMessage }));
vi.mock("@/lib/airbnb-webhook-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/airbnb-webhook-auth")>();
  return { ...actual, evaluateInboundEmailAuthenticity };
});
vi.mock("@/lib/airbnb-hostinger-adapter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/airbnb-hostinger-adapter")>();
  return { ...actual, locateAndFetchHostingerMessage };
});

import { POST } from "../route";

const ORIGINAL_WEBHOOK_SECRET = process.env.AIRBNB_HOSTINGER_WEBHOOK_SECRET;
const ORIGINAL_API_KEY = process.env.AIRBNB_HOSTINGER_MAIL_API_KEY;
const ORIGINAL_MAILBOX_ID = process.env.AIRBNB_HOSTINGER_MAILBOX_ID;

afterEach(() => {
  for (const [key, original] of [
    ["AIRBNB_HOSTINGER_WEBHOOK_SECRET", ORIGINAL_WEBHOOK_SECRET],
    ["AIRBNB_HOSTINGER_MAIL_API_KEY", ORIGINAL_API_KEY],
    ["AIRBNB_HOSTINGER_MAILBOX_ID", ORIGINAL_MAILBOX_ID],
  ] as const) {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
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

const RAW_MESSAGE = [
  "From: Airbnb <automated@airbnb.com>",
  "Subject: Reservation confirmed - Guest A arrives Mar 1",
  "Message-ID: <synthetic-1@airbnb.com>",
  "",
  "Body text.",
  "",
].join("\r\n");

beforeEach(() => {
  vi.clearAllMocks();
  process.env.AIRBNB_HOSTINGER_WEBHOOK_SECRET = "hostinger-test-secret";
  process.env.AIRBNB_HOSTINGER_MAIL_API_KEY = "test-mail-api-key";
  process.env.AIRBNB_HOSTINGER_MAILBOX_ID = "mbx_test_1";
  evaluateInboundEmailAuthenticity.mockResolvedValue({ trusted: true, alignedDomain: "airbnb.com", email: DEFAULT_VERIFIED_EMAIL, dedupeKey: "dedupe-abc" });
  processAirbnbSyncMessage.mockResolvedValue({
    outcome: "created",
    classification: "new_reservation",
    skippedAlreadyProcessed: false,
    needsReview: false,
  });
  locateAndFetchHostingerMessage.mockResolvedValue({ outcome: "found", raw: Buffer.from(RAW_MESSAGE, "binary") });
});

function makeRequest(body: string | Buffer, opts: { authHeader?: string; contentLength?: number } = {}): NextRequest {
  const buf = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  const headers = new Headers();
  headers.set("content-type", "application/json");
  if (opts.authHeader !== undefined) headers.set("authorization", opts.authHeader);
  if (opts.contentLength !== undefined) headers.set("content-length", String(opts.contentLength));
  return {
    headers,
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  } as unknown as NextRequest;
}

const RECEIVED_PAYLOAD = JSON.stringify({
  event: "message.received",
  mailbox: "customerservice@haveninlipa.com",
  message: { from: "automated@airbnb.com", subject: "Reservation confirmed - Guest A arrives Mar 1", thread_id: "thr_1" },
});

describe("POST /api/webhooks/airbnb-email/hostinger — auth", () => {
  it("fails closed with 503 when AIRBNB_HOSTINGER_WEBHOOK_SECRET is unset", async () => {
    delete process.env.AIRBNB_HOSTINGER_WEBHOOK_SECRET;
    const res = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer whatever" }));
    expect(res.status).toBe(503);
    expect(locateAndFetchHostingerMessage).not.toHaveBeenCalled();
  });

  it("rejects a missing Authorization header with 401, without reading the body", async () => {
    const arrayBufferSpy = vi.fn();
    const req = makeRequest(RECEIVED_PAYLOAD);
    (req as unknown as { arrayBuffer: typeof arrayBufferSpy }).arrayBuffer = arrayBufferSpy;
    const res = await POST(req);
    expect(res.status).toBe(401);
    expect(arrayBufferSpy).not.toHaveBeenCalled();
  });

  it("rejects a wrong bearer token with 401", async () => {
    const res = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer wrong-secret" }));
    expect(res.status).toBe(401);
  });

  it("accepts the exact configured bearer token", async () => {
    const res = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer hostinger-test-secret" }));
    expect(res.status).toBe(200);
  });

  it("never confuses this secret with the generic route's AIRBNB_INBOUND_WEBHOOK_SECRET", async () => {
    process.env.AIRBNB_INBOUND_WEBHOOK_SECRET = "generic-secret-value";
    const res = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer generic-secret-value" }));
    expect(res.status).toBe(401);
    delete process.env.AIRBNB_INBOUND_WEBHOOK_SECRET;
  });

  it("413s a declared Content-Length over the size cap before reading the body", async () => {
    const res = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer hostinger-test-secret", contentLength: 5 * 1024 * 1024 }));
    expect(res.status).toBe(413);
  });
});

describe("POST /api/webhooks/airbnb-email/hostinger — event / payload handling", () => {
  it("returns 200 ignored for a non-message.received event, without fetching", async () => {
    const payload = JSON.stringify({ event: "mailbox.created" });
    const res = await POST(makeRequest(payload, { authHeader: "Bearer hostinger-test-secret" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ outcome: "ignored" });
    expect(locateAndFetchHostingerMessage).not.toHaveBeenCalled();
  });

  it("400s on malformed JSON", async () => {
    const res = await POST(makeRequest("not json", { authHeader: "Bearer hostinger-test-secret" }));
    expect(res.status).toBe(400);
  });

  it("400s when message.received carries no message object", async () => {
    const res = await POST(makeRequest(JSON.stringify({ event: "message.received" }), { authHeader: "Bearer hostinger-test-secret" }));
    expect(res.status).toBe(400);
  });

  it("accepts the payload even with only the documented minimal fields (no uid/folder/messageId/date)", async () => {
    const res = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer hostinger-test-secret" }));
    expect(res.status).toBe(200);
    expect(locateAndFetchHostingerMessage).toHaveBeenCalledWith(
      expect.objectContaining({ mailboxId: "mbx_test_1", apiKey: "test-mail-api-key" })
    );
  });

  it("passes through extra undocumented fields (uid/folder/messageId/date) without requiring them", async () => {
    const payload = JSON.stringify({
      event: "message.received",
      message: { from: "automated@airbnb.com", subject: "s", uid: 12, folder: "INBOX", messageId: "<x@airbnb.com>", date: "2027-01-01T00:00:00Z" },
    });
    const res = await POST(makeRequest(payload, { authHeader: "Bearer hostinger-test-secret" }));
    expect(res.status).toBe(200);
    const call = locateAndFetchHostingerMessage.mock.calls[0][0];
    expect(call.message.uid).toBe(12);
    expect(call.message.folder).toBe("INBOX");
  });
});

describe("POST /api/webhooks/airbnb-email/hostinger — mail API config", () => {
  it("503s when AIRBNB_HOSTINGER_MAIL_API_KEY is unset", async () => {
    delete process.env.AIRBNB_HOSTINGER_MAIL_API_KEY;
    const res = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer hostinger-test-secret" }));
    expect(res.status).toBe(503);
    expect(locateAndFetchHostingerMessage).not.toHaveBeenCalled();
  });

  it("503s when AIRBNB_HOSTINGER_MAILBOX_ID is unset", async () => {
    delete process.env.AIRBNB_HOSTINGER_MAILBOX_ID;
    const res = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer hostinger-test-secret" }));
    expect(res.status).toBe(503);
    expect(locateAndFetchHostingerMessage).not.toHaveBeenCalled();
  });
});

describe("POST /api/webhooks/airbnb-email/hostinger — fetch outcomes", () => {
  it("processes the located raw message through the shared pipeline on success", async () => {
    const res = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer hostinger-test-secret" }));
    expect(res.status).toBe(200);
    expect(processAirbnbSyncMessage).toHaveBeenCalledWith(
      {},
      { mode: "webhook_dkim", allowedForwarders: [] },
      expect.objectContaining({ messageId: "dedupe-abc", dkimVerified: true })
    );
  });

  it("returns 200 ignored (writes nothing) on a permanent not_found", async () => {
    locateAndFetchHostingerMessage.mockResolvedValue({ outcome: "not_found" });
    const res = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer hostinger-test-secret" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ outcome: "ignored" });
    expect(processAirbnbSyncMessage).not.toHaveBeenCalled();
  });

  it("returns 502 (writes nothing) on a transient/ambiguous retry outcome", async () => {
    locateAndFetchHostingerMessage.mockResolvedValue({ outcome: "retry", reason: "hostinger_api_error_503" });
    const res = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer hostinger-test-secret" }));
    expect(res.status).toBe(502);
    expect(processAirbnbSyncMessage).not.toHaveBeenCalled();
  });

  it("records untrusted (never creates/modifies a GuestStay) when DKIM verification fails", async () => {
    evaluateInboundEmailAuthenticity.mockResolvedValue({ trusted: false, reason: "DKIM signature did not verify." });
    processAirbnbSyncMessage.mockResolvedValue({
      outcome: "untrusted",
      classification: "untrusted_source",
      skippedAlreadyProcessed: false,
      needsReview: false,
    });
    const res = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer hostinger-test-secret" }));
    const body = await res.json();
    expect(body.outcome).toBe("untrusted");
  });

  it("stays idempotent across a duplicate delivery — surfaces whatever processAirbnbSyncMessage reports", async () => {
    processAirbnbSyncMessage.mockResolvedValueOnce({
      outcome: "created",
      classification: "new_reservation",
      skippedAlreadyProcessed: false,
      needsReview: false,
    });
    const first = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer hostinger-test-secret" }));
    expect((await first.json()).skippedAlreadyProcessed).toBe(false);

    processAirbnbSyncMessage.mockResolvedValueOnce({
      outcome: "created",
      classification: "new_reservation",
      skippedAlreadyProcessed: true,
      needsReview: false,
    });
    const second = await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer hostinger-test-secret" }));
    expect((await second.json()).skippedAlreadyProcessed).toBe(true);
  });
});

describe("POST /api/webhooks/airbnb-email/hostinger — no PII in logs", () => {
  it("never logs guest name/email/phone/subject/body/confirmation code — only provider + outcome/classification", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await POST(makeRequest(RECEIVED_PAYLOAD, { authHeader: "Bearer hostinger-test-secret" }));
      const allLoggedText = [...logSpy.mock.calls, ...errorSpy.mock.calls].map((args) => JSON.stringify(args)).join("\n");
      expect(allLoggedText).not.toContain("automated@airbnb.com");
      expect(allLoggedText).not.toContain("Guest A");
      expect(allLoggedText).not.toContain("Body text");
      expect(allLoggedText).not.toContain("hostinger-test-secret");
      expect(allLoggedText).not.toContain("test-mail-api-key");
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
