# HIL Feature Brief — Admin Reports: Payroll (Phase 1)

> **Last updated:** 2027-01-01. Status: Phase 1 implemented, **not yet applied to any
> database**, **not merged, no PR**. Decision record: [DEC-050](../HIL_DECISIONS.md).
> **DEC-050 follow-up (same date):** three live-draft gaps the Owner found (missing
> stays, wrong Booking date, wrong Listing) were fixed — an email-parser blank-line bug, a
> `__payroll` provenance sidecar for the real booked-on date and listing title, a new
> admin-only payroll backfill route, and including a direct Booking with no GuestStay
> projection. See [DEC-051](../HIL_DECISIONS.md) and §2/§9/§10 below.
> **DEC-052 (same date):** the backfill route gained a `normalizeGuestNames` option (default
> `true`) that normalizes every stored guest name registry-wide and fills an empty name/guest
> count on a matched Airbnb row from the payload — see §10's update below.
> **DEC-053 (2027-01-01):** fixed a write-ordering bug in this route where the normalize pass
> could clobber a fill from the same run, and a blank-name-detection inconsistency for a
> whitespace/invisible-only stored name — see §10's second update below. Also added an
> unrelated, automatic email-based name backfill on the standing `sync-airbnb-emails` cron
> (no route change in this file) — see `docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md`
> §8's addendum and DEC-053 for the full detail.

## 1. What this delivers

A new admin-only **Reports** section (`/admin/reports`) with a **Payroll** subsection
(`/admin/reports/payroll`), replacing the caretaker payroll table Cedric previously copied
by hand from the Airbnb and HIL reports into a spreadsheet each half-month. Phase 1 produces
exactly 7 columns — Confirmation code, Booking date, Start date, End date, Nights, Guest,
Listing — for the existing caretaker runs: 1st half (1st–15th) and 2nd half (16th–end of
month), Asia/Manila.

Built from the existing [`GuestStay`](../claude/HIL_FEAT_Unified_Guest_Stay_Registry.md)
registry — no new Booking/iCal/email logic. `PayrollRun`/`PayrollRunRow` is a new, additive,
one-way **report** table: a snapshot of `GuestStay` data at generation time, never read back
by `GuestStay`, availability, or booking logic.

## 2. Column sourcing (and every assumption)

| Column | HIL direct stay | Airbnb stay |
|---|---|---|
| Confirmation code | `Booking #<Booking.id>` | `GuestStay.externalReservationCode` verbatim, or `""` if never captured |
| Booking date | `Booking.createdAt` | `__payroll.bookedOn` sidecar if present, else `ExternalCalendarEvent.firstSeenAt`, else `GuestStay.createdAt` (see below and DEC-051) |
| Start date | `GuestStay.checkInDate` | same |
| End date | `GuestStay.checkOutDate` (exclusive) | same |
| Nights | per-run allocation, see §3 | same |
| Guest | `Booking.guestName` (the original unsplit string) | `[guestFirstName, guestLastName].join(" ")`, or `""` if unknown |
| Listing | `Property.name` (raw, currently-stored value) | `__payroll.listingTitle` sidecar if present, else a static per-slug Airbnb title map, else `Property.name` (see below and DEC-051) |

**Assumptions, stated explicitly (the task asked for this):**

- **Airbnb "booking date" was originally NOT the date the guest booked on Airbnb — DEC-051
  (Jan 2027) closed part of that gap.** No field anywhere in this registry stores the real
  fact from iCal (it never carries it), but a real Airbnb confirmation email does carry its
  own Date header — `src/lib/airbnb-email-match.ts`'s `planAirbnbEmailGuestStayAction` now
  captures that date (as its Manila calendar date) into a `__payroll.bookedOn` sidecar inside
  `GuestStay.fieldProvenance`'s JSON, but **only** from a `new_reservation` classification
  (never a reminder/modification), and **only the first time** — it is never overwritten
  once set. The payroll backfill route (§9/§10) can also set it directly from the Owner's
  sheet. `buildBookingDate` (`src/lib/payroll/row-builder.ts`) prefers this sidecar; when
  absent, the original fallback chain still applies: `ExternalCalendarEvent.firstSeenAt` (the
  date HIL's own iCal sync first detected the reservation), else `GuestStay.createdAt` for a
  `manual` stay with neither relation. These remaining fallbacks are still a documented
  approximation, not a guaranteed third-party "booked on" timestamp — every Airbnb stay is
  not guaranteed to have a matched confirmation email.
- **"Listing" is no longer always `Property.name` — DEC-051 (Jan 2027) found the original
  assumption wrong in production.** `Property.name` for at least the current two-unit slugs
  now holds a short internal label (e.g. "Cozy 1BR Haven") rather than the Airbnb-style
  title DEC-050 assumed was still stored everywhere. There is still nowhere in this codebase
  that the real Airbnb listing title string is stored as a column —
  `src/lib/airbnb-email.ts`'s `mapListingTitleToPropertySlug()` still only ever matches
  keyword *fragments* to derive a property slug, discarding the title text itself — so
  `buildListing` (`src/lib/payroll/row-builder.ts`) now checks, in order: (1) the
  `__payroll.listingTitle` sidecar (set by email sync or the backfill route, §9/§10 — the
  real title, captured once); (2) a static per-property-slug Airbnb title map hardcoded in
  `row-builder.ts` (the same 5 titles used in the backfill route's validation — see DEC-051);
  (3) `Property.name` as the final fallback, unchanged for a slug outside that map. A HIL
  direct stay always keeps `Property.name` — untouched by any of this.
- **Confirmation code for an un-enriched Airbnb stay is blank (`""`), never invented.**
- **Statuses included:** `confirmed` and `completed`. `cancelled` and `needs_review` are
  always excluded, and a merged-away stay (`mergedIntoStayId` set) is excluded regardless of
  its own status. **Note:** no code path in this repo currently writes the literal value
  `"completed"` into `GuestStay.reservationStatus` — it is documented as a valid value on the
  model and is a distinct concept from the *derived* `OccupancyStatus` of the same name
  (`computeOccupancyStatus` in `src/lib/guest-stay.ts`). It is included here defensively, per
  the Owner's instruction that a finished confirmed stay is still a stay that happened, so a
  future write path needs no payroll change.
- **`needs_review` is excluded.** An unresolved duplicate/ambiguity/owner-block flag is not
  yet a confirmed fact to pay a caretaker against. Resolving it from Guest Stays (UGSR Phase
  3) turns it into `confirmed`/`cancelled`, which then flows into payroll normally.
- **`manual` stays (sourceChannel) get no special-casing.** An admin manually-entered
  walk-in/phone/Airbnb-backfill stay defaults to `confirmed` (DEC-045 Phase 3) and is
  included exactly like any other confirmed stay; one left `needs_review` is excluded like
  any other.
- **Scope:** Original Haven (B34) and Mickey (B38) listings only, via the existing house-slug
  mapping (`src/lib/property-house-hours.ts`) — every listing in the registry today, but
  explicit so a future third house is never silently swept into payroll.

Pure field-sourcing lives in `src/lib/payroll/row-builder.ts` (`buildConfirmationCode`,
`buildBookingDate`, `buildGuestName`, `buildListing`, `isEligibleForPayroll`) — no Prisma,
fully unit tested.

## 3. Run assignment and the long-stay split (Owner's final rule, Jan 1, 2027)

A run is either the 1st–15th or the 16th–end of a calendar month, Asia/Manila, keyed as
`"YYYY-MM-H1"`/`"YYYY-MM-H2"` (`src/lib/payroll/allocate-nights.ts`).

- **Under 15 total nights:** the whole stay — every night — goes to the run containing its
  **start** date, even if the stay crosses into the next run's window. Never split.
- **15 or more total nights:** split **by night date** — each run gets exactly the nights
  whose calendar date falls inside that run's window. This can touch more than two runs for
  a long enough stay; there is no cap.

These are genuinely different algorithms, not one rule with a cutoff applied after the
fact — a 14-night Jan 10 → Jan 24 stay must stay whole in the Jan 1–15 run despite 9 of its
nights falling after the 15th, while a 16-night Jan 1 → Jan 17 stay must split 15/1. The
pure function `allocateNights(stay) → [{ runKey, nights }]` is the single place this
decision is made; every row-builder and every page/route calls into it rather than
re-deriving the rule. Verified against all three Owner examples and the 14/15-night boundary
in `src/lib/payroll/__tests__/allocate-nights.test.ts`.

A stay appears more than once across runs **only** when it splits — a normal (under-15-night)
stay is written to exactly one run's row set. In every run a split stay appears in, Start
date/End date still show the full stay; only Nights is the run's own allocation.

## 4. Permission

Gated by a new `AdminPermission.reports` module — the same pattern as the existing 8 boolean
modules (e.g. `guestStays`). A **new** module was chosen over reusing `bookings`: payroll
covers caretaker compensation, a distinct administrative capability from day-to-day booking
management, and "Reports" is deliberately one module for every future report under
`/admin/reports` (occupancy, revenue, …), not a module-per-report — so the next report needs
no new migration. `checkPermission("reports")` gates every `/admin/reports/*` page and
`/api/admin/reports/*` route, same as `guestStays` gates `/admin/guest-stays`. Added to the
Users admin screen (`UsersClient.tsx`) and both user-permission routes.

## 5. Auto-save-and-lock, and the admin actions

- **Auto-save cron** (`/api/cron/payroll-runs`, `vercel.json`): Vercel Cron cannot express
  "the 15th and the last day of the month," so it runs **daily at 15:00 UTC** (11:00 PM
  Asia/Manila) and does nothing unless `runToGenerateForManilaToday()` says today is a
  boundary day — the 15th (locks that month's 1st-half run) or the month's last calendar day
  (locks its 2nd-half run, 28/29/30/31 correctly via `lastDayOfMonth()`). Late in the Manila
  day so a same-day stay is still included. `saveGeneratedRun(parts, { lock: true })` refuses
  to touch an already-**locked** run (`PayrollAdminError` with `code: "already_locked"`,
  swallowed by the cron as a no-op) — idempotent and safe if invoked twice, same invocation
  pattern and non-fail-closed `CRON_SECRET` check as `checkout-abandonment`/`booking-requests`
  (this cron never reads a mailbox, unlike `sync-airbnb-emails`, so it does not need that
  route's fail-closed posture).
- **Admin "Generate/regenerate"** (`POST /api/admin/reports/payroll/[runKey]` with
  `{ lock: false }`): available on any run that is not locked. Regenerating a draft replaces
  its rows from current `GuestStay` data; generating a never-saved run creates its first
  draft. Refused (409) on a locked run.
- **Admin "backfill a past run"**: the same endpoint with `{ lock: true }` — generate and
  lock a run directly from current data, for a run the cron never got to (e.g. a month
  before this feature existed). Same refusal on an already-locked run. The Payroll list page
  has a small "Jump to / backfill a run" picker (`JumpToPayrollRunForm.tsx`) that navigates
  to any run's detail page, where both actions are available depending on its current state.

One function, `saveGeneratedRun()` (`src/lib/payroll-admin.ts`), backs all three callers
(cron, regenerate, backfill) — the "never overwrite a locked run" rule is enforced in exactly
one place.

## 6. Payroll page

- **List** (`/admin/reports/payroll`): every run that either has a saved `PayrollRun` row or
  has at least one eligible stay whose nights touch it (so a due-but-ungenerated run is still
  visible), status badge (Not generated / Draft / Locked), total nights, generated/locked
  time (Asia/Manila).
- **Detail** (`/admin/reports/payroll/[runKey]`): the 7-column table, total nights, and a
  **Copy table** button (`CopyPayrollTableButton.tsx`) that copies tab-separated values with
  the header row via `toPayrollTsv()` — pastes cleanly into Excel/Zoho/Sheets; cell values
  have stray tabs/newlines stripped so they can never corrupt the column count. A **locked**
  run shows its saved snapshot, read-only. A **draft** shows its saved rows with
  Regenerate/Lock actions. A run **not yet generated** shows a live preview, clearly labeled
  "Preview only — nothing below is stored," computed on the fly and never written until an
  admin acts.
- Dates render `M/D/YY`, no leading zeros (`formatMDY`) — calendar dates (Start/End) in UTC
  (never shift a day regardless of server timezone, same convention as `formatStayDate`),
  `Booking date` (a real instant) in Asia/Manila.

## 7. Schema

New migration `prisma/migrations/20270101000000_add_payroll_run/` — additive only:

- `AdminPermission.reports BOOLEAN NOT NULL DEFAULT false` (one new column).
- `PayrollRun` — `runKey` (unique, e.g. `"2027-01-H1"`), `year`/`month`/`half`, `status`
  (`draft`/`locked`), `totalNights`, `generatedAt`/`generatedById`, `lockedAt`/`lockedById`.
- `PayrollRunRow` — child rows (not a JSON blob, so a locked run stays queryable), FK to
  `PayrollRun` `ON DELETE CASCADE`, `guestStayId` (plain `Int`, no relation — same pattern as
  `ProcessedAirbnbEmail.matchedGuestStayId`), `sortIndex`, and the 7 rendered columns.

**Not applied to any database by this change** (per DEC-026/DEC-045's precedent) — an
operator must apply it to dev before merging, and the Owner must approve + apply it to
production before any future release. See
[HIL_MIGRATION_RUNBOOK.md](../HIL_MIGRATION_RUNBOOK.md) and
[HIL_PROJECT_STATUS.md](../HIL_PROJECT_STATUS.md).

## 8. Out of scope (Phase 1)

- Per-caretaker assignment/rate, totals/subtotals beyond total nights, or any payment
  calculation — Phase 1 is the 7-column table only.
- Any report under `/admin/reports` other than Payroll.
- Editing a locked run's rows, or un-locking one.

## 9. Missing direct Bookings are now included (DEC-051, Jan 2027)

`fetchEligiblePayrollStays` (`src/lib/payroll-admin.ts`) also queries every pending/confirmed
`Booking` with no `GuestStay` row at all (`guestStay: null`) and projects it in memory, field
for field, exactly as `planGuestStayFromBooking` (`src/lib/guest-stay.ts`) would write it —
`Booking` itself is never written. The projected row's `id` is `−Booking.id` (negative), so it
is visibly distinct from a real `GuestStay.id` in the rendered output without colliding with
one. A `Booking` that already has a real `GuestStay` is excluded from the projection query by
construction, so nothing is ever double-counted between the two sources.

## 10. Payroll backfill route (DEC-051, Jan 2027)

`POST /api/admin/reports/payroll/backfill` (pure planning in `src/lib/payroll/backfill.ts`,
route I/O in `src/app/api/admin/reports/payroll/backfill/route.ts`) — an admin-only,
dry-run-first, idempotent tool for the Owner to paste in caretaker-sheet rows the live drafts
are missing (after the email-parser fix in §2, new gaps of this shape should be rare, but
existing null-dates/pre-registry rows still need this one-time catch-up). Mirrors the
now-removed TEMPORARY December 2026 backfill's safety pattern (DEC-048) — dry run returns a
deterministic `planHash`; apply requires it back, recomputes fresh, and 409s on a mismatch or
any conflict; one `$transaction`; one count-only `AdminLog` entry (module `guestStays`, never
a guest name or reservation code).

**Auth:** signed-in `AdminUser`, DB role `admin`, AND the `reports` permission (re-read fresh
every call) — a manager is rejected even if the permission flag is set.

**`GET`** — read-only diagnostic: every pending/confirmed `Booking` missing a `GuestStay`, and
every Airbnb `GuestStay` with a reservation code but null dates or `needs_review` status.
Never writes.

**`POST`, dry run** (synthetic example — real data is supplied at runtime only, never in this
repo):

```json
{
  "stays": [
    {
      "confirmationCode": "HM00000001",
      "bookingDate": "2026-12-06",
      "startDate": "2026-12-08",
      "endDate": "2026-12-09",
      "guestName": "Guest A",
      "listing": "Cozy 1BR Haven | Solar Power•Netflix•Wi-Fi•5 Pax",
      "guestCount": 2
    },
    { "confirmationCode": "Booking #900", "startDate": "2026-11-23", "endDate": "2026-11-25", "guestName": "Guest B" }
  ],
  "includeMissingDirectBookings": true
}
```

Returns the plan grouped by action (`airbnbCreate`/`airbnbEnrich`/`airbnbSkip`/
`airbnbConflict`/`directBookingCreate`/`directBookingSkip`/`directBookingInvalid`), counts,
and a `planHash` — writes nothing.

**`POST`, apply** — the same body plus `{ "confirm": "APPLY-PAYROLL-BACKFILL", "planHash":
"<from the dry run>" }`.

**Matching (Airbnb items):** by `externalReservationCode` (case-insensitive) first, else by
(property, exact dates) among codeless Airbnb rows — same conflict rules as DEC-048. A
matched row that is `cancelled` is reported (`cancelledExisting: true`) but never written. A
matched `needs_review` row is resolved to `confirmed` (`statusFixed: true`) only when its
dates are null or agree with the input — `reservationStatus` is never changed otherwise.
Enrichment fills a blank `externalReservationCode` and null dates only (never overwrites a
non-null date that disagrees — flagged `dateMismatch` instead), stores the booked-on date
only if not already set, and refreshes the listing title sidecar unconditionally. A new
write's provenance source is `"payroll_backfill"` (`ProvenanceSource`, `src/lib/guest-stay.ts`).

**`Booking #<n>` items / `includeMissingDirectBookings`:** an explicit item projects the named
Booking (skips if it already has a `GuestStay`; reports `directBookingInvalid` if not found or
not pending/confirmed); the sweep additionally projects every other pending/confirmed Booking
with no `GuestStay`, optionally bounded by `directBookingFrom`/`directBookingTo` (matched
against `checkIn`). The two never double-count the same Booking.

**Only `GuestStay` is ever written** — never `Booking`, `AvailabilityBlock`,
`ExternalCalendarEvent`, or `PayrollRun`/`PayrollRunRow`.

**A saved draft run is a snapshot** — after running this backfill (or after a fresh email
sync), any run whose window the changed/created stays touch must be **regenerated** from the
Payroll page to pick up the new values. A **locked** run is never rewritten retroactively.

### Guest-name normalization and empty-name fill (DEC-052, Jan 2027)

A new top-level request field, `normalizeGuestNames` (boolean, **default `true`**), extends
the same route without changing the confirm string or the dry-run/apply/`planHash` contract:

- **Universal normalize pass** (`planGuestNameNormalization()`, `src/lib/payroll/backfill.ts`):
  every non-merged `GuestStay` row — any channel, any status, including `cancelled`/
  `needs_review` — gets checked against `normalizeGuestNamePair()` (`src/lib/guest-name.ts`,
  DEC-052) regardless of whether it's referenced in the request. A row whose normalized name
  differs from what's stored gets a planned update (`nameNormalize` in the response: before/
  after, channel, status, confirmation code). Only the name columns are written — provenance is
  untouched, since normalization changes formatting only, never the source/verified fact.
- **Fill empty names/guest count on a matched Airbnb row:** if a code-matched existing row's
  first AND last name are both empty, they're filled from the payload's (already-normalized)
  `guestName` (`nameFilled: true` on the `airbnbEnrich` item). An empty `guestCount` is filled
  the same way, independently (`countFilled: true`). A non-empty existing name that disagrees
  with the payload (case-insensitive) is **never overwritten** — reported instead in a new
  `airbnbNameMismatch` list (`stayIndex`, `existingId`, `existingName`, `payloadName`) and
  flagged `nameMismatch: true` on the corresponding `airbnbEnrich`/`airbnbSkip` item.
- Every planned name write (normalize or fill) is included in the `planHash`, so apply is
  bound to the reviewed plan exactly like every other field this route writes; a second dry
  run after apply plans nothing (idempotent).
- `normalizeGuestNames: false` disables both the universal pass and the fill/mismatch checks,
  leaving the pre-existing code/dates/booked-on/listing/status behavior unaffected either way.
- `GET`'s diagnostic gained `emptyNameCount`/`unnormalizedNameCount` (counts only, no names).

### Write-ordering and blank-detection fix (DEC-053, Jan 2027)

The Owner ran the above with real production data (29 rows) and one upcoming Airbnb stay
came out of it still name-less. Root cause, confirmed by reading the code: `planPayrollBackfill()`
loads `nameNormalizeCandidates` in the SAME pre-transaction read as the Airbnb candidates, so
a row the enrich loop just name-filled this run still shows its OLD stored name to the
normalize pass. If that old value was a non-null blank (`""`, whitespace, or an invisible
character — NOT a literal `null`), `normalizeGuestNamePair()` resolves it to `{ null, null }`,
which differs from the stored `""` — so the normalize pass planned a second write for the
same row, and since the route's op list runs `airbnbEnrich` before `nameNormalize` inside one
`$transaction`, that second write landed after the fill and reset the name back to `null`. A
row stored as literal `null`/`null` never triggered this (no diff), which is why it wasn't
caught earlier. A second, independent bug: `isBlankName()` checked only `=== null || ===
""`, so a name stored as a lone invisible/whitespace character was treated as "already has a
name" and the fill silently never ran.

**Fixed**: `isBlankName()` now delegates to a new shared `isBlankGuestName()`
(`src/lib/guest-name.ts`) so every blank check in this route (the fill check, and the `GET`
diagnostic's `emptyNameCount`) agrees with `normalizeGuestName`'s own definition of blank.
`planPayrollBackfill()` now collects every `existingId` the enrich loop actually name-filled
this run and excludes those rows from `nameNormalizeCandidates` before running
`planGuestNameNormalization()` — the enrich fill value is already fully normalized (it comes
from the same `normalizeGuestName()` call the request validator applies), so excluding it is
equivalent to merging the two writes into one, not a degraded version of normalizing it. A
row normalized but not matched by any stay in the request is completely unaffected. See
DEC-053 for the full decision record, including what this session ruled out (matching,
filters, date handling, display, a later sync overwriting the name) before settling on this
root cause.
