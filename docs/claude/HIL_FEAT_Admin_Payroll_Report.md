# HIL Feature Brief — Admin Reports: Payroll (Phase 1)

> **Last updated:** 2027-01-01. Status: Phase 1 implemented, **not yet applied to any
> database**, **not merged, no PR**. Decision record: [DEC-050](../HIL_DECISIONS.md).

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
| Booking date | `Booking.createdAt` | `ExternalCalendarEvent.firstSeenAt` (see below) |
| Start date | `GuestStay.checkInDate` | same |
| End date | `GuestStay.checkOutDate` (exclusive) | same |
| Nights | per-run allocation, see §3 | same |
| Guest | `Booking.guestName` (the original unsplit string) | `[guestFirstName, guestLastName].join(" ")`, or `""` if unknown |
| Listing | `Property.name` (raw, currently-stored value) | same |

**Assumptions, stated explicitly (the task asked for this):**

- **Airbnb "booking date" is NOT the date the guest booked on Airbnb.** No field anywhere in
  this registry stores that fact — iCal never carries it, and the optional Airbnb email
  enrichment (UGSR Phase 5) only fires for stays that happen to generate a matched
  confirmation email, which is not every Airbnb reservation. The closest fact actually on
  file is `ExternalCalendarEvent.firstSeenAt` — the date HIL's own iCal sync first detected
  the reservation. For a `manual` stay with neither a `Booking` nor an `ExternalCalendarEvent`
  (an admin-entered walk-in or backfilled Airbnb record), `GuestStay.createdAt` is the only
  fact available. This is a documented fallback, not a third-party "booked on" timestamp.
- **"Listing" is `Property.name`, not a new field.** There is nowhere in this codebase that
  an actual Airbnb listing title string is stored — `src/lib/airbnb-email.ts`'s
  `mapListingTitleToPropertySlug()` only ever matches keyword *fragments* against a title to
  derive a property slug; it discards the title text itself (consistent with never storing
  raw email body content). `src/lib/property-display.ts`'s own header comment confirms
  `Property.name` "still carries an Airbnb-style keyword suffix in production" (e.g.
  `"Spacious 2BR Getaway | Netflix•Wi-Fi•9Pax•Parking"`) — exactly the shape of the Owner's
  own examples for this column — and every other admin screen already shows this raw value
  verbatim. Used for both channels; no new column needed.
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
`buildBookingDate`, `buildGuestName`, `isEligibleForPayroll`) — no Prisma, fully unit tested.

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
