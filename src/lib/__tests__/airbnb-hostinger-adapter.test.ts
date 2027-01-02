/**
 * Hostinger Email mailbox-webhook adapter (`src/lib/airbnb-hostinger-adapter.ts`) —
 * auth, payload parsing, raw-message fetch/search, and locate/disambiguation. Global
 * `fetch` is mocked (no real network calls); `evaluateInboundEmailAuthenticity` (the
 * cryptographic DKIM check, covered by its own tests) is mocked here so the
 * disambiguation logic can be tested independently of DNS/signing. Every fixture is
 * synthetic — no guest PII, no real reservation codes.
 */
import { describe, expect, it, vi, afterEach } from "vitest";

const { evaluateInboundEmailAuthenticity } = vi.hoisted(() => ({
  evaluateInboundEmailAuthenticity: vi.fn(),
}));
vi.mock("@/lib/airbnb-webhook-auth", () => ({ evaluateInboundEmailAuthenticity }));

import {
  verifyHostingerBearerAuth,
  parseHostingerWebhookPayload,
  fetchHostingerRawMessage,
  searchHostingerMessages,
  locateAndFetchHostingerMessage,
  HOSTINGER_API_BASE,
  type HostingerWebhookMessage,
} from "../airbnb-hostinger-adapter";

function headersOf(record: Record<string, string>): { get(name: string): string | null } {
  const lower = Object.fromEntries(Object.entries(record).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name: string) => lower[name.toLowerCase()] ?? null };
}

afterEach(() => {
  vi.unstubAllGlobals();
  evaluateInboundEmailAuthenticity.mockReset();
});

describe("verifyHostingerBearerAuth", () => {
  it("accepts the exact secret via Authorization: Bearer", () => {
    expect(verifyHostingerBearerAuth(headersOf({ authorization: "Bearer s3cret" }), "s3cret")).toBe(true);
  });
  it("rejects a wrong token", () => {
    expect(verifyHostingerBearerAuth(headersOf({ authorization: "Bearer wrong" }), "s3cret")).toBe(false);
  });
  it("rejects a missing Authorization header", () => {
    expect(verifyHostingerBearerAuth(headersOf({}), "s3cret")).toBe(false);
  });
  it("rejects a non-Bearer Authorization scheme", () => {
    expect(verifyHostingerBearerAuth(headersOf({ authorization: "Basic s3cret" }), "s3cret")).toBe(false);
  });
});

describe("parseHostingerWebhookPayload", () => {
  it("parses the published minimal example", () => {
    const body = Buffer.from(
      JSON.stringify({
        event: "message.received",
        mailbox: "agent@yourdomain.com",
        message: { from: "customer@example.com", subject: "Reservation confirmed - HMTEST1", thread_id: "thr_1" },
      })
    );
    const result = parseHostingerWebhookPayload(body);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.event).toBe("message.received");
    expect(result.payload.message?.from).toBe("customer@example.com");
    expect(result.payload.message?.threadId).toBe("thr_1");
    expect(result.payload.message?.uid).toBeNull();
    expect(result.payload.message?.folder).toBeNull();
  });

  it("accepts uid/folder/path and message-id field-name variants when present", () => {
    const body = Buffer.from(
      JSON.stringify({
        event: "message.received",
        message: { from: "a@example.com", subject: "s", uid: 42, path: "INBOX", message_id: "<abc@airbnb.com>" },
      })
    );
    const result = parseHostingerWebhookPayload(body);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.message?.uid).toBe(42);
    expect(result.payload.message?.folder).toBe("INBOX");
    expect(result.payload.message?.messageId).toBe("<abc@airbnb.com>");
  });

  it("never requires uid/folder/messageId/date to be present", () => {
    const body = Buffer.from(JSON.stringify({ event: "message.received", message: { from: "a@example.com", subject: "s" } }));
    const result = parseHostingerWebhookPayload(body);
    expect(result.ok).toBe(true);
  });

  it("rejects malformed JSON", () => {
    expect(parseHostingerWebhookPayload(Buffer.from("not json")).ok).toBe(false);
  });

  it("rejects a payload with no event field", () => {
    expect(parseHostingerWebhookPayload(Buffer.from(JSON.stringify({ message: {} }))).ok).toBe(false);
  });

  it("ignores an event it doesn't recognize without erroring (caller decides what to do)", () => {
    const result = parseHostingerWebhookPayload(Buffer.from(JSON.stringify({ event: "mailbox.created" })));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.payload.message).toBeNull();
  });
});

describe("fetchHostingerRawMessage", () => {
  it("fetches raw bytes from the exact documented endpoint shape, https://api.mail.hostinger.com only", async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: null,
      arrayBuffer: async () => Buffer.from("raw mime bytes"),
    });
    vi.stubGlobal("fetch", fetchSpy);
    const result = await fetchHostingerRawMessage({ mailboxId: "mbx_1", folder: "INBOX", uid: 7, apiKey: "key" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.raw.toString()).toBe("raw mime bytes");
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(`${HOSTINGER_API_BASE}/api/v1/mailboxes/mbx_1/folders/INBOX/messages/7/source`);
    expect(init.headers.Authorization).toBe("Bearer key");
  });

  it("percent-encodes mailboxId/folder into the path", async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true, status: 200, body: null, arrayBuffer: async () => Buffer.alloc(0) });
    vi.stubGlobal("fetch", fetchSpy);
    await fetchHostingerRawMessage({ mailboxId: "mbx 1", folder: "INBOX/Sub", uid: 1, apiKey: "key" });
    const [url] = fetchSpy.mock.calls[0];
    expect(url).toBe(`${HOSTINGER_API_BASE}/api/v1/mailboxes/mbx%201/folders/INBOX%2FSub/messages/1/source`);
  });

  it("classifies a 404 as permanent not_found", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404, body: null }));
    const result = await fetchHostingerRawMessage({ mailboxId: "m", folder: "INBOX", uid: 1, apiKey: "k" });
    expect(result).toEqual({ ok: false, outcome: "not_found" });
  });

  it("classifies a non-404 error status as retryable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503, body: null }));
    const result = await fetchHostingerRawMessage({ mailboxId: "m", folder: "INBOX", uid: 1, apiKey: "k" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.outcome).toBe("retry");
  });

  it("classifies a network failure as retryable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNRESET")));
    const result = await fetchHostingerRawMessage({ mailboxId: "m", folder: "INBOX", uid: 1, apiKey: "k" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.outcome).toBe("retry");
  });

  it("aborts with too_large once the streamed body exceeds 4 MiB, without buffering further", async () => {
    const bigChunk = new Uint8Array(3 * 1024 * 1024);
    let calls = 0;
    const reader = {
      read: async () => {
        calls++;
        if (calls <= 2) return { done: false, value: bigChunk };
        return { done: true, value: undefined };
      },
      cancel: async () => {},
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, body: { getReader: () => reader } }));
    const result = await fetchHostingerRawMessage({ mailboxId: "m", folder: "INBOX", uid: 1, apiKey: "k" });
    expect(result).toEqual({ ok: false, outcome: "too_large" });
    expect(calls).toBeLessThanOrEqual(2); // stopped reading once the cap was exceeded
  });
});

describe("searchHostingerMessages", () => {
  it("parses a bare-array response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => [{ uid: 1, path: "INBOX", date: "2027-01-01T00:00:00Z", subject: "s", from: "a@example.com", messageId: "<x@y>" }],
      })
    );
    const result = await searchHostingerMessages({ mailboxId: "m", folder: "INBOX", apiKey: "k", filters: { subject: "s" } });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.messages).toHaveLength(1);
  });

  it("parses a { messages: [...] } wrapper response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ uid: 2, path: "INBOX" }] }),
      })
    );
    const result = await searchHostingerMessages({ mailboxId: "m", folder: "INBOX", apiKey: "k", filters: {} });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.messages).toEqual([{ uid: 2, path: "INBOX", date: null, subject: null, from: null, messageId: null }]);
  });

  it("drops an item missing uid/path rather than throwing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [{ subject: "no uid or path" }] }));
    const result = await searchHostingerMessages({ mailboxId: "m", folder: "INBOX", apiKey: "k", filters: {} });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.messages).toHaveLength(0);
  });

  it("is an error result on a non-ok HTTP status", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    const result = await searchHostingerMessages({ mailboxId: "m", folder: "INBOX", apiKey: "k", filters: {} });
    expect(result.ok).toBe(false);
  });

  it("sends the documented filter fields in the POST body", async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] });
    vi.stubGlobal("fetch", fetchSpy);
    const since = new Date("2027-01-01T00:00:00Z");
    await searchHostingerMessages({
      mailboxId: "m",
      folder: "INBOX",
      apiKey: "k",
      filters: { subject: "sub", from: "a@example.com", since, header: "Message-Id:<x>", text: "t" },
    });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(`${HOSTINGER_API_BASE}/api/v1/mailboxes/m/folders/INBOX/messages/search`);
    expect(JSON.parse(init.body)).toEqual({
      subject: "sub",
      from: "a@example.com",
      since: since.toISOString(),
      header: "Message-Id:<x>",
      text: "t",
    });
  });
});

describe("locateAndFetchHostingerMessage", () => {
  function message(overrides: Partial<HostingerWebhookMessage> = {}): HostingerWebhookMessage {
    return { from: null, subject: null, threadId: null, uid: null, folder: null, messageId: null, date: null, ...overrides };
  }

  it("fetches directly when the payload already carries uid + folder", async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true, status: 200, body: null, arrayBuffer: async () => Buffer.from("raw") });
    vi.stubGlobal("fetch", fetchSpy);
    const result = await locateAndFetchHostingerMessage({
      mailboxId: "m",
      apiKey: "k",
      message: message({ uid: 5, folder: "INBOX" }),
    });
    expect(result).toEqual({ outcome: "found", raw: Buffer.from("raw") });
    expect(fetchSpy.mock.calls[0][0]).toContain("/messages/5/source");
  });

  it("uses an exact Message-ID header search when the payload has a message-id field and finds exactly one match", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => [{ uid: 9, path: "INBOX" }] }) // search
      .mockResolvedValueOnce({ ok: true, status: 200, body: null, arrayBuffer: async () => Buffer.from("raw-by-messageid") }); // fetch
    vi.stubGlobal("fetch", fetchSpy);
    const result = await locateAndFetchHostingerMessage({
      mailboxId: "m",
      apiKey: "k",
      message: message({ messageId: "<abc@airbnb.com>", from: "a@example.com", subject: "s" }),
    });
    expect(result).toEqual({ outcome: "found", raw: Buffer.from("raw-by-messageid") });
    const searchBody = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(searchBody.header).toBe("Message-Id:<abc@airbnb.com>");
  });

  it("falls back to from/subject search when the Message-ID search finds nothing", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => [] }) // message-id search: no match
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [{ uid: 3, path: "INBOX", subject: "s", from: "a@example.com", date: "2027-01-01T00:00:00Z" }],
      }) // from/subject search
      .mockResolvedValueOnce({ ok: true, status: 200, body: null, arrayBuffer: async () => Buffer.from("raw-by-subject") }); // fetch
    vi.stubGlobal("fetch", fetchSpy);
    const result = await locateAndFetchHostingerMessage({
      mailboxId: "m",
      apiKey: "k",
      message: message({ messageId: "<nomatch@x>", from: "a@example.com", subject: "s" }),
    });
    expect(result).toEqual({ outcome: "found", raw: Buffer.from("raw-by-subject") });
  });

  it("picks the newest exact-subject match among several from/subject search results", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [
          { uid: 1, path: "INBOX", subject: "s", from: "a@example.com", date: "2027-01-01T00:00:00Z" },
          { uid: 2, path: "INBOX", subject: "s", from: "a@example.com", date: "2027-01-02T00:00:00Z" }, // newest
          { uid: 3, path: "INBOX", subject: "different subject", from: "a@example.com", date: "2027-01-03T00:00:00Z" },
        ],
      })
      .mockResolvedValueOnce({ ok: true, status: 200, body: null, arrayBuffer: async () => Buffer.from("newest") });
    vi.stubGlobal("fetch", fetchSpy);
    const result = await locateAndFetchHostingerMessage({
      mailboxId: "m",
      apiKey: "k",
      message: message({ from: "a@example.com", subject: "s" }),
    });
    expect(result).toEqual({ outcome: "found", raw: Buffer.from("newest") });
    expect(fetchSpy.mock.calls[1][0]).toContain("/messages/2/source");
  });

  it("returns retry (never guesses) when a from/subject search matches nothing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] }));
    const result = await locateAndFetchHostingerMessage({
      mailboxId: "m",
      apiKey: "k",
      message: message({ from: "a@example.com", subject: "s" }),
    });
    expect(result.outcome).toBe("retry");
  });

  it("resolves an ambiguous tie (same subject+date) by DKIM when exactly one candidate is genuine Airbnb mail", async () => {
    evaluateInboundEmailAuthenticity.mockImplementation(async (email: { bodyText?: string }) =>
      email.bodyText === "GENUINE" ? { trusted: true, alignedDomain: "airbnb.com", dedupeKey: "k", email } : { trusted: false, reason: "x" }
    );
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [
          { uid: 1, path: "INBOX", subject: "s", from: "a@example.com", date: "2027-01-01T00:00:00Z" },
          { uid: 2, path: "INBOX", subject: "s", from: "a@example.com", date: "2027-01-01T00:00:00Z" },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: null,
        arrayBuffer: async () => Buffer.from("From: a@example.com\r\nSubject: s\r\n\r\nFORGED"),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: null,
        arrayBuffer: async () => Buffer.from("From: a@example.com\r\nSubject: s\r\n\r\nGENUINE"),
      });
    vi.stubGlobal("fetch", fetchSpy);
    const result = await locateAndFetchHostingerMessage({
      mailboxId: "m",
      apiKey: "k",
      message: message({ from: "a@example.com", subject: "s" }),
    });
    expect(result.outcome).toBe("found");
    if (result.outcome === "found") expect(result.raw.toString()).toContain("GENUINE");
  });

  it("returns retry when NO candidate in an ambiguous tie turns out genuine — never guesses", async () => {
    evaluateInboundEmailAuthenticity.mockResolvedValue({ trusted: false, reason: "x" });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => [
            { uid: 1, path: "INBOX", subject: "s", from: "a@example.com", date: "2027-01-01T00:00:00Z" },
            { uid: 2, path: "INBOX", subject: "s", from: "a@example.com", date: "2027-01-01T00:00:00Z" },
          ],
        })
        .mockResolvedValue({ ok: true, status: 200, body: null, arrayBuffer: async () => Buffer.from("From: a@example.com\r\n\r\nx") })
    );
    const result = await locateAndFetchHostingerMessage({
      mailboxId: "m",
      apiKey: "k",
      message: message({ from: "a@example.com", subject: "s" }),
    });
    expect(result.outcome).toBe("retry");
  });

  it("returns retry when MORE THAN ONE candidate in an ambiguous tie turns out genuine — never guesses", async () => {
    evaluateInboundEmailAuthenticity.mockResolvedValue({ trusted: true, alignedDomain: "airbnb.com", dedupeKey: "k", email: {} });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => [
            { uid: 1, path: "INBOX", subject: "s", from: "a@example.com", date: "2027-01-01T00:00:00Z" },
            { uid: 2, path: "INBOX", subject: "s", from: "a@example.com", date: "2027-01-01T00:00:00Z" },
          ],
        })
        .mockResolvedValue({ ok: true, status: 200, body: null, arrayBuffer: async () => Buffer.from("From: a@example.com\r\n\r\nx") })
    );
    const result = await locateAndFetchHostingerMessage({
      mailboxId: "m",
      apiKey: "k",
      message: message({ from: "a@example.com", subject: "s" }),
    });
    expect(result.outcome).toBe("retry");
  });

  it("returns retry when the payload has neither from nor subject to search by", async () => {
    const result = await locateAndFetchHostingerMessage({ mailboxId: "m", apiKey: "k", message: message() });
    expect(result.outcome).toBe("retry");
  });
});
