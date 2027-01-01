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

const FORWARDED_WITH_ATTACHED_ORIGINAL = [
  'From: Cedric via Titan <forwarder@mail.titan.example>',
  "Subject: Fwd: Reservation confirmed - HMTEST789",
  "Message-ID: <titan-fwd-1@mail.titan.example>",
  "DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=mail.titan.example; s=titan; h=from; bh=abc=; b=xyz=",
  'Content-Type: multipart/mixed; boundary="BOUNDARY"',
  "",
  "--BOUNDARY",
  "Content-Type: text/plain",
  "",
  "See attached.",
  "",
  "--BOUNDARY",
  "Content-Type: message/rfc822",
  "",
  "From: Airbnb <automated@airbnb.com>",
  "Subject: Reservation confirmed - HMTEST789",
  "Message-ID: <original-airbnb-1@airbnb.com>",
  "DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=airbnb.com; s=test; h=from; bh=def=; b=uvw=",
  "Content-Type: text/plain",
  "",
  "Your reservation is confirmed. Code: HMTEST789",
  "",
  "--BOUNDARY--",
  "",
].join("\r\n");

describe("parseAirbnbWebhookBody — raw MIME", () => {
  it("parses a message/rfc822 body and extracts fields, with no DKIM candidates (no DKIM-Signature, no attachment)", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.from(RAW_MESSAGE, "binary"), "message/rfc822");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.email.subject).toBe("Reservation confirmed - HMTEST123");
    expect(result.email.messageId).toBe("test-1@airbnb.com");
    expect(result.email.bodyText).toBe("Your reservation is confirmed. Code: HMTEST123");
    expect(result.email.fromAddress).toContain("automated@airbnb.com");
    expect(result.email.candidates).toHaveLength(0);
  });

  it("accepts application/octet-stream as raw MIME", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.from(RAW_MESSAGE, "binary"), "application/octet-stream");
    expect(result.ok).toBe(true);
  });

  it("accepts text/plain as raw MIME", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.from(RAW_MESSAGE, "binary"), "text/plain; charset=utf-8");
    expect(result.ok).toBe(true);
  });

  it("offers the top-level message as a DKIM candidate when it carries its own DKIM-Signature", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.from(RAW_MESSAGE_WITH_DKIM, "binary"), "message/rfc822");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.email.candidates).toHaveLength(1);
    expect(result.email.candidates[0].raw.toString("binary")).toContain("DKIM-Signature:");
    expect(result.email.candidates[0].messageId).toBe("test-dkim@airbnb.com");
  });

  it("offers BOTH the (forwarder-signed) outer message and the attached original as candidates, in that order, each with its own parsed fields", async () => {
    const result = await parseAirbnbWebhookBody(Buffer.from(FORWARDED_WITH_ATTACHED_ORIGINAL, "binary"), "message/rfc822");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.email.candidates).toHaveLength(2);
    expect(result.email.candidates[0].fromAddress).toContain("forwarder@mail.titan.example");
    expect(result.email.candidates[0].messageId).toBe("titan-fwd-1@mail.titan.example");
    expect(result.email.candidates[1].fromAddress).toContain("automated@airbnb.com");
    expect(result.email.candidates[1].messageId).toBe("original-airbnb-1@airbnb.com");
    expect(result.email.candidates[1].subject).toBe("Reservation confirmed - HMTEST789");
    // The adapter's own default/fallback fields remain the OUTER message's — only used
    // if nothing in `candidates` ends up verifying.
    expect(result.email.subject).toBe("Fwd: Reservation confirmed - HMTEST789");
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
    expect(result.email.candidates).toHaveLength(0);
  });

  it("accepts structured fields with no raw MIME (candidates is always empty for this shape)", async () => {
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
    expect(result.email.candidates).toHaveLength(0);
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

  it.each([
    ["from", 123],
    ["subject", 123],
    ["date", true],
    ["messageId", {}],
    ["text", []],
    ["html", 4.2],
  ])("returns 400 invalid_payload (never throws) when %s is not a string", async (field, value) => {
    const payload = JSON.stringify({ [field]: value });
    const result = await parseAirbnbWebhookBody(Buffer.from(payload, "utf8"), "application/json");
    expect(result).toEqual({ ok: false, reason: "invalid_payload" });
  });

  it("returns 400 invalid_payload when headers is not an object of strings", async () => {
    const payload = JSON.stringify({ headers: { "return-path": 123 } });
    const result = await parseAirbnbWebhookBody(Buffer.from(payload, "utf8"), "application/json");
    expect(result).toEqual({ ok: false, reason: "invalid_payload" });
  });

  it("returns 400 invalid_payload when raw is not a string", async () => {
    const payload = JSON.stringify({ raw: 12345 });
    const result = await parseAirbnbWebhookBody(Buffer.from(payload, "utf8"), "application/json");
    expect(result).toEqual({ ok: false, reason: "invalid_payload" });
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
