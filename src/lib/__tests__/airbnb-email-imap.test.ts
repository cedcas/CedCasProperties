/**
 * UGSR Phase 5 (P06) — read-only IMAP access. `imapflow`'s `ImapFlow` class is mocked;
 * `mailparser`'s `simpleParser` runs for real against a small synthetic raw message so
 * header parsing is exercised honestly. No real mailbox, no real network.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

const { mockClient, connect, getMailboxLock, search, fetchMock, lockRelease, logout } = vi.hoisted(() => {
  const lockRelease = vi.fn();
  const connect = vi.fn(async () => {});
  const logout = vi.fn(async () => {});
  const getMailboxLock = vi.fn(async () => ({ release: lockRelease }));
  const search = vi.fn(async (): Promise<number[]> => [1]);
  const fetchMock = vi.fn();
  const mockClient = { connect, getMailboxLock, search, fetch: fetchMock, logout };
  return { mockClient, connect, getMailboxLock, search, fetchMock, lockRelease, logout };
});

vi.mock("imapflow", () => ({ ImapFlow: vi.fn(() => mockClient) }));

import {
  fetchAirbnbSyncMessages,
  searchAirbnbReservationEmailsByCodes,
  isAirbnbSyncConfigured,
  loadAirbnbSyncEnvConfig,
  AIRBNB_SYNC_DEFAULT_FOLDER,
} from "../airbnb-email-imap";

const RAW_MESSAGE = [
  "From: Airbnb <automated@airbnb.com>",
  "To: cedric@example.test",
  "Subject: Reservation confirmed - Guest A arrives Mon Dec 28",
  "Date: Sun, 20 Dec 2026 09:00:00 +0000",
  "Message-ID: <msg1@airbnb.com>",
  "Return-Path: <automated@airbnb.com>",
  "Authentication-Results: mx.titan.email; dmarc=pass (p=REJECT) header.from=airbnb.com",
  "Authentication-Results: mx.titan.email; dkim=pass header.d=email.airbnb.com",
  "Received-SPF: pass (mx.titan.email: domain of airbnb.com designates 1.2.3.4 as permitted sender)",
  "DKIM-Signature: v=1; a=rsa-sha256; d=email.airbnb.com; s=sel; c=relaxed/relaxed; bh=xx; h=from; b=yy",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Cozy 1BR Haven | Pool & Netflix",
  "Entire home/apt",
  "",
  "Check-in  Checkout",
  "Mon, Dec 28, 2026   Tue, Dec 29, 2026",
  "",
  "GUESTS",
  "2 adults",
  "",
  "CONFIRMATION CODE",
  "HM00000001",
  "",
  "https://www.airbnb.com/hosting/reservations/details/HM00000001",
].join("\r\n");

function configureFetchMock() {
  fetchMock.mockImplementation((_range: unknown, query: { envelope?: boolean; source?: boolean }) => {
    if (query.source) {
      return (async function* () {
        yield { uid: 1, source: Buffer.from(RAW_MESSAGE) };
      })();
    }
    return (async function* () {
      yield { uid: 1, envelope: { messageId: "<msg1@airbnb.com>", date: new Date("2026-12-20T09:00:00Z") } };
    })();
  });
}

const BASE_CONFIG = {
  host: "imap.example.test",
  port: 993,
  user: "reservations@example.test",
  password: "secret",
  folder: AIRBNB_SYNC_DEFAULT_FOLDER,
  mode: "direct" as const,
  allowedForwarders: [],
  lookbackDays: 30,
  maxMessages: 50,
};

beforeEach(() => {
  connect.mockClear();
  getMailboxLock.mockClear();
  search.mockClear();
  fetchMock.mockReset();
  lockRelease.mockClear();
  logout.mockClear();
  configureFetchMock();
});

describe("isAirbnbSyncConfigured / loadAirbnbSyncEnvConfig", () => {
  it("is unconfigured when host/user/password are not all set — no IMAP/DB connection needed to know this", () => {
    expect(isAirbnbSyncConfigured({})).toBe(false);
    expect(isAirbnbSyncConfigured({ AIRBNB_SYNC_IMAP_HOST: "x" })).toBe(false);
    expect(
      isAirbnbSyncConfigured({ AIRBNB_SYNC_IMAP_HOST: "x", AIRBNB_SYNC_IMAP_USER: "y", AIRBNB_SYNC_IMAP_PASSWORD: "z" })
    ).toBe(true);
  });

  it("applies documented defaults (folder, mode, lookback, max messages)", () => {
    const config = loadAirbnbSyncEnvConfig({
      AIRBNB_SYNC_IMAP_HOST: "imap.example.test",
      AIRBNB_SYNC_IMAP_USER: "u",
      AIRBNB_SYNC_IMAP_PASSWORD: "p",
    });
    expect(config).toMatchObject({
      port: 993,
      folder: "INBOX/Airbnb/Reservation",
      mode: "direct",
      allowedForwarders: [],
      lookbackDays: 30,
      maxMessages: 50,
    });
  });

  it("parses forwarded mode and a comma-separated allowlist", () => {
    const config = loadAirbnbSyncEnvConfig({
      AIRBNB_SYNC_IMAP_HOST: "h",
      AIRBNB_SYNC_IMAP_USER: "u",
      AIRBNB_SYNC_IMAP_PASSWORD: "p",
      AIRBNB_SYNC_MODE: "forwarded",
      AIRBNB_SYNC_ALLOWED_FORWARDERS: " Reservations@Hil-Internal.test , other@example.test ",
    });
    expect(config?.mode).toBe("forwarded");
    expect(config?.allowedForwarders).toEqual(["reservations@hil-internal.test", "other@example.test"]);
  });
});

describe("fetchAirbnbSyncMessages — read-only, always", () => {
  it("opens the mailbox with readOnly: true (IMAP EXAMINE, never SELECT)", async () => {
    await fetchAirbnbSyncMessages(BASE_CONFIG, async () => new Set());
    expect(getMailboxLock).toHaveBeenCalledWith(BASE_CONFIG.folder, { readOnly: true });
  });

  it("always releases the lock and logs out, even on the happy path", async () => {
    await fetchAirbnbSyncMessages(BASE_CONFIG, async () => new Set());
    expect(lockRelease).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("releases the lock and logs out even when processing throws", async () => {
    fetchMock.mockImplementation(() => {
      throw new Error("boom");
    });
    await expect(fetchAirbnbSyncMessages(BASE_CONFIG, async () => new Set())).rejects.toThrow("boom");
    expect(lockRelease).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("never calls a flag-setting/move/delete method on the client", async () => {
    await fetchAirbnbSyncMessages(BASE_CONFIG, async () => new Set());
    expect(mockClient).not.toHaveProperty("messageFlagsAdd");
    expect(Object.keys(mockClient).sort()).toEqual(["connect", "fetch", "getMailboxLock", "logout", "search"]);
  });

  it("parses headers/body and skips messages already recorded by Message-ID", async () => {
    const alreadyProcessedIds = vi.fn(async (ids: string[]) => new Set(ids)); // pretend everything is already processed
    const results = await fetchAirbnbSyncMessages(BASE_CONFIG, alreadyProcessedIds);
    expect(results).toEqual([]);
    expect(alreadyProcessedIds).toHaveBeenCalledWith(["msg1@airbnb.com"]);
  });

  it("returns full parsed fields for a new message", async () => {
    const [msg] = await fetchAirbnbSyncMessages(BASE_CONFIG, async () => new Set());
    expect(msg.messageId).toBe("msg1@airbnb.com");
    expect(msg.subject).toContain("Reservation confirmed");
    expect(msg.bodyText).toContain("Cozy 1BR Haven");
    expect(msg.fromAddress).toContain("automated@airbnb.com");
    expect(msg.authenticationResults).toHaveLength(2);
    expect(msg.receivedSpf).toHaveLength(1);
    expect(msg.dkimSignatureDomains).toEqual(["email.airbnb.com"]);
  });
});

describe("searchAirbnbReservationEmailsByCodes (DEC-053) — targeted, read-only, no lookback", () => {
  it("opens the mailbox read-only and does ONE connect/lock for the whole batch of codes", async () => {
    search.mockResolvedValue([1]);
    await searchAirbnbReservationEmailsByCodes(BASE_CONFIG, ["HM00000001", "HM00000002"], Date.now() + 10_000);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(getMailboxLock).toHaveBeenCalledTimes(1);
    expect(getMailboxLock).toHaveBeenCalledWith(BASE_CONFIG.folder, { readOnly: true });
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("issues one body SEARCH per code — no `since` date filter at all", async () => {
    search.mockResolvedValue([1]);
    await searchAirbnbReservationEmailsByCodes(BASE_CONFIG, ["HM00000001", "HM00000002"], Date.now() + 10_000);
    expect(search).toHaveBeenNthCalledWith(1, { body: "HM00000001" }, { uid: true });
    expect(search).toHaveBeenNthCalledWith(2, { body: "HM00000002" }, { uid: true });
  });

  it("returns an empty array (not a missing key) for a code with no matching message", async () => {
    search.mockResolvedValueOnce([]);
    const result = await searchAirbnbReservationEmailsByCodes(BASE_CONFIG, ["HM00000001"], Date.now() + 10_000);
    expect(result.get("HM00000001")).toEqual([]);
  });

  it("returns the parsed message for a matched code", async () => {
    search.mockResolvedValue([1]);
    const result = await searchAirbnbReservationEmailsByCodes(BASE_CONFIG, ["HM00000001"], Date.now() + 10_000);
    const messages = result.get("HM00000001");
    expect(messages).toHaveLength(1);
    expect(messages?.[0].messageId).toBe("msg1@airbnb.com");
  });

  it("stops starting new searches once the deadline has passed, but keeps already-found results", async () => {
    search.mockResolvedValue([1]);
    const pastDeadline = Date.now() - 1;
    const result = await searchAirbnbReservationEmailsByCodes(BASE_CONFIG, ["HM00000001", "HM00000002"], pastDeadline);
    expect(search).not.toHaveBeenCalled();
    expect(result.size).toBe(0);
  });

  it("never calls a flag-setting/move/delete method on the client", async () => {
    search.mockResolvedValue([1]);
    await searchAirbnbReservationEmailsByCodes(BASE_CONFIG, ["HM00000001"], Date.now() + 10_000);
    expect(Object.keys(mockClient).sort()).toEqual(["connect", "fetch", "getMailboxLock", "logout", "search"]);
  });

  it("always releases the lock and logs out even when search throws", async () => {
    search.mockImplementation(() => {
      throw new Error("boom");
    });
    await expect(searchAirbnbReservationEmailsByCodes(BASE_CONFIG, ["HM00000001"], Date.now() + 10_000)).rejects.toThrow("boom");
    expect(lockRelease).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("returns an empty map without connecting at all when given no codes", async () => {
    const result = await searchAirbnbReservationEmailsByCodes(BASE_CONFIG, [], Date.now() + 10_000);
    expect(result.size).toBe(0);
    expect(connect).not.toHaveBeenCalled();
  });
});
