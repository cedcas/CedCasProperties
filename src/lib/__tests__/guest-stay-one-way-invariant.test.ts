import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * UGSR Phase 1 (P02) acceptance criterion (docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md
 * §11): GuestStay is a one-way projection and must never be read by availability.ts,
 * booking-amendment.ts's eligibility logic, or external-calendar-sync.ts. A static scan
 * instead of a runtime check, so a future import of `guest-stay`/`guest-stay-sync` into one
 * of these files fails CI immediately rather than drifting silently.
 *
 * booking-amendment.ts and external-calendar-sync.ts are the two allowed exceptions:
 * `commitAmendment()` calls the one-way WRITE hook (`syncGuestStayFromBooking`) inside its
 * own transaction, and `syncPropertyFeed()`/`retractEvents()` (Phase 2/P03) call the
 * one-way WRITE hook (`reconcileGuestStaysFromExternalEvents`) after persisting the
 * ExternalCalendarEvent rows it projects from — those calls, and the imports they need, are
 * explicitly carved out below. Everything else in both files (and the whole of
 * availability.ts) must be completely free of any `guestStay` / `GuestStay` / `guest-stay`
 * reference.
 */

const REPO_ROOT = join(__dirname, "..", "..", "..");

function readSource(relativePath: string): string {
  return readFileSync(join(REPO_ROOT, relativePath), "utf8");
}

const GUEST_STAY_MENTION = /guestStay|GuestStay|guest-stay/;

function matchingLines(source: string): string[] {
  return source.split("\n").filter((line) => GUEST_STAY_MENTION.test(line));
}

describe("UGSR one-way invariant", () => {
  it("availability.ts never references GuestStay", () => {
    expect(matchingLines(readSource("src/lib/availability.ts"))).toEqual([]);
  });

  it("booking-amendment.ts only references GuestStay via the one-way write hook", () => {
    const matches = matchingLines(readSource("src/lib/booking-amendment.ts"));
    const allowed = matches.filter(
      (line) => line.includes('from "@/lib/guest-stay-sync"') || line.includes("syncGuestStayFromBooking(")
    );
    expect(allowed).toEqual(matches);
    // Guards against this test passing vacuously if the hook is ever removed without
    // updating this test — the hook must actually be present.
    expect(matches.length).toBeGreaterThan(0);
  });

  it("external-calendar-sync.ts only references GuestStay via the one-way write hook (Phase 2/P03)", () => {
    const matches = matchingLines(readSource("src/lib/external-calendar-sync.ts"));
    const allowed = matches.filter(
      (line) =>
        line.includes('from "@/lib/guest-stay-sync"') || line.includes("reconcileGuestStaysFromExternalEvents(")
    );
    expect(allowed).toEqual(matches);
    // Guards against this test passing vacuously if the hook is ever removed without
    // updating this test — the hook must actually be present, and called from more than one
    // place (syncPropertyFeed's success path and retractEvents' no-feed-configured path).
    expect(matches.length).toBeGreaterThanOrEqual(3);
  });

  // UGSR Phase 3 (P04): the new admin-only decision module must not blur the one-way
  // boundary either. It's never a write hook called from these files — admin writes to
  // GuestStay happen only from /api/admin/guest-stays routes — so, unlike guest-stay-sync,
  // it has NO allowed exception here at all.
  it("guest-stay-admin.ts (Phase 3/P04 admin logic) is never imported by availability.ts, booking-amendment.ts, or external-calendar-sync.ts", () => {
    for (const file of ["src/lib/availability.ts", "src/lib/booking-amendment.ts", "src/lib/external-calendar-sync.ts"]) {
      expect(readSource(file)).not.toContain("guest-stay-admin");
    }
  });

  // UGSR Phase 5 (P06, DEC-049): the Airbnb email enrichment modules read/write only
  // GuestStay/ProcessedAirbnbEmail (plus a read-only Property.slug lookup) — never Booking,
  // AvailabilityBlock, or ExternalCalendarEvent — and are never called from inside these
  // three files at all (unlike guest-stay-sync.ts's write hooks, which legitimately are).
  it("the Phase 5 (P06) email-enrichment modules are never imported by availability.ts, booking-amendment.ts, or external-calendar-sync.ts", () => {
    for (const file of ["src/lib/availability.ts", "src/lib/booking-amendment.ts", "src/lib/external-calendar-sync.ts"]) {
      const source = readSource(file);
      for (const needle of ["airbnb-email", "ProcessedAirbnbEmail"]) {
        expect(source).not.toContain(needle);
      }
    }
  });
});
