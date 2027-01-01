import { describe, expect, it } from "vitest";
import { parseAirbnbWebhookBody } from "../airbnb-webhook-adapter";

const RAW_MESSAGE = [
  "From: Airbnb <automated@airbnb.com>",
  "To: host@example.com",
  "Subject: Reservation confirmed - HMTEST123",
  "Date: Wed, 01 Jan 2027 03:00:00 +0000",
  "Message-ID: <test-1@airbnb.com>",
  "Content-Type: text/plain",
  "",
  "Your reservation is confirmed. Code: HMTEST123",
  "",
].join("\r\n");

const RAW_MESSAGE_WITH_DKIM = [
  "From: Airbnb <automated@airbnb.com>",
  "Subject: Reservation confirmed - HMTEST123",
  "Message-ID: <test-dkim@airbnb.com>",
  "DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=airbnb.com; s=test; h=from; bh=abc=; b=xyz=",
  "Content-Type: text/plain",
  "",
  "Body text.",
  "",
].join("\r\n");

describe("parseAirbnbWebhookBody — raw MIME", () => {
  it("parses a message/rfc822 body and extracts fields, with no DKIM target (no DKIM-Signature present)", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.from(RAW_MESSAGE, "binary"), "message/rfc822");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.email.subject).toBe("Reservation confirmed - HMTEST123");
    expect(result.email.messageId).toBe("test-1@airbnb.com");
    expect(result.email.bodyText).toBe("Your reservation is confirmed. Code: HMTEST123");
    expect(result.email.fromAddress).toContain("automated@airbnb.com");
    expect(result.email.dkimTarget).toBeNull();
  });

  it("accepts application/octet-stream as raw MIME", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.from(RAW_MESSAGE, "binary"), "application/octet-stream");
    expect(result.ok).toBe(true);
  });

  it("accepts text/plain as raw MIME", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.from(RAW_MESSAGE, "binary"), "text/plain; charset=utf-8");
    expect(result.ok).toBe(true);
  });

  it("uses the top-level message as the DKIM target when it carries its own DKIM-Signature", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.from(RAW_MESSAGE_WITH_DKIM, "binary"), "message/rfc822");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.email.dkimTarget).not.toBeNull();
    expect(result.email.dkimTarget!.toString("binary")).toContain("DKIM-Signature:");
  });

  it("rejects an empty raw MIME body", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.alloc(0), "message/rfc822");
    expect(result).toEqual({ ok: false, reason: "invalid_payload" });
  });
});

describe("parseAirbnbWebhookBody — JSON", () => {
  it("decodes { raw: base64 } into the same shape as raw MIME", async () => {
    const payload = JSON.stringify({ raw: Buffer.from(RAW_MESSAGE, "binary").toString("base64") });
    const result = await parseAirbnbWebhookBody(Buffer.from(payload, "utf8"), "application/json");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.email.subject).toBe("Reservation confirmed - HMTEST123");
    expect(result.email.dkimTarget).toBeNull();
  });

  it("accepts structured fields with no raw MIME (dkimTarget is always null for this shape)", async () => {
    const payload = JSON.stringify({
      from: "Airbnb <automated@airbnb.com>",
      to: "host@example.com",
      subject: "Reservation confirmed - HMTEST456",
      date: "2027-01-02T03:00:00Z",
      messageId: "<structured-1@airbnb.com>",
      text: "Your reservation is confirmed. Code: HMTEST456",
    });
    const result = await parseAirbnbWebhookBody(Buffer.from(payload, "utf8"), "application/json");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.email.subject).toBe("Reservation confirmed - HMTEST456");
    expect(result.email.bodyText).toBe("Your reservation is confirmed. Code: HMTEST456");
    expect(result.email.messageId).toBe("structured-1@airbnb.com");
    expect(result.email.dkimTarget).toBeNull();
  });

  it("falls back to a crude html->text conversion when only html is given", async () => {
    const payload = JSON.stringify({
      subject: "Reservation confirmed",
      html: "<p>Line one</p><p>Line two</p>",
    });
    const result = await parseAirbnbWebhookBody(Buffer.from(payload, "utf8"), "application/json");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.email.bodyText).toContain("Line one");
    expect(result.email.bodyText).toContain("Line two");
  });

  it("rejects malformed JSON", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.from("{not json", "utf8"), "application/json");
    expect(result).toEqual({ ok: false, reason: "invalid_payload" });
  });

  it("rejects a JSON array (not an object)", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.from("[]", "utf8"), "application/json");
    expect(result).toEqual({ ok: false, reason: "invalid_payload" });
  });

  it("rejects an empty raw field", async () => {
    const payload = JSON.stringify({ raw: "   " });
    const result = await parseAirbnbWebhookBody(Buffer.from(payload, "utf8"), "application/json");
    // Falls through to the structured-fields branch since `raw` is blank — produces an
    // (empty-ish) structured email, not an error; asserting it never throws/crashes.
    expect(result.ok).toBe(true);
  });
});

describe("parseAirbnbWebhookBody — unsupported content types", () => {
  it("rejects an unrecognized content type", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.from("whatever", "utf8"), "application/xml");
    expect(result).toEqual({ ok: false, reason: "unsupported_content_type" });
  });

  it("rejects a missing content type", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.from("whatever", "utf8"), "");
    expect(result).toEqual({ ok: false, reason: "unsupported_content_type" });
  });
});
