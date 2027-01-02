# HIL Feature Spec — Unified Guest Stay Registry (UGSR)

**Status:** **Approved Planning Specification (Dec 26, 2026).** The Owner accepted all 14 recommended §12 decisions on Dec 26, 2026. Phase 0.5 and Phase 1 (P02) are implemented and merged (DEC-045). Phase 2 (P03) — Airbnb iCal integration — is implemented on branch `feat/ugsr-phase-2-ical`, not yet merged: see the Phase 2 findings notes under §4 and §5.1 below. **Phase 3 (P04) — the admin interface — is implemented on branch `feat/ugsr-phase-3-admin`, not yet merged, and its one additive migration (`AdminPermission.guestStays`) is applied on dev, pending Owner approval + production**: see the Phase 3 implementation notes under §6 below. **Phase 4 (P05) — the Secure Guest Stay v1 API, MVP complete — is implemented on branch `feat/ugsr-phase-4-api`, not yet merged, and its one additive migration (`ApiClient`/`ApiClientProperty`/`ApiAccessLog`) is not yet applied to any database**: see the Phase 4 implementation notes under §7.10 below. **Phase 5 (P06) — post-MVP Airbnb email enrichment — is implemented on branch `feat/ugsr-phase-5-email-enrichment`, not yet merged, and its one additive migration (`ProcessedAirbnbEmail`) is not yet applied to any database**: see the Phase 5 implementation notes under §8.5 below (DEC-049). Every remaining implementation phase still requires the Owner's go-ahead, and every migration still follows the standard dev → Owner approval → production sequence (DEC-026). Approving this specification does not authorize code, migrations, vendor setup or deploys.
**Estimate:** ~8.5–10.5 development sessions through MVP (Phases 0.5–4, P02–P05); +3–4 sessions for post-MVP email enrichment (Phase 5, P06). See §10.
**Date:** 2026-12-26
**Base commit:** `23365d5` (branch `docs/ugsr-plan`, worktree `ugsr-plan`)
**Author:** Claude Code, acting as architect/DB architect/integration engineer/security engineer at the Owner's (Cedric's) request. Planning and discovery only, per task authorization.

Throughout this document: **[Verified]** = confirmed by reading the actual code/docs in this repo, cited with `file:line`. **[Assumption]** = a reasonable inference this document relies on but that is not directly confirmed in the repo. **[Recommendation]** = this document's proposed design choice, open to Owner/engineering revision. Tables use a `Type` column for the same purpose where that's clearer than inline tags.

---

## 1. Executive summary

Haven in Lipa (HIL) runs two physical houses — Block 34 ("Original Haven," 2 bookable listing configurations) and Block 38 ("Mickey in Lipa," 3 bookable listing configurations) — across 5 public `Property` rows, booked both directly through HIL and through Airbnb **[Verified, DEC-001]**. Guest-stay information today is scattered: HIL direct bookings have a full `Booking` row (name, phone, email, dates, guest count); Airbnb reservations surface only as `ExternalCalendarEvent` rows with a UID, a free-text `summary`, and a date range — **no guest name, phone, email, guest count, or reservation code is ever parsed from the Airbnb iCal feed today** **[Verified, §2]**. There is no existing concept of "who is actually staying here right now," no smart-lock/access-credential system of any kind, and no API for an external consumer to ask "is this property currently occupied by an authorized guest."

This spec proposes a **Unified Guest Stay Registry (UGSR)**: a new `GuestStay` table that sits *on top of* the existing `Booking` and `ExternalCalendarEvent` records as a synchronized, enrichable registry row — never a competing booking or availability engine. `Booking` and `ExternalCalendarEvent` remain the sole sources of truth for reservation lifecycle and availability math (`src/lib/availability.ts`, DEC-002); `GuestStay` is a one-way, denormalized projection that adds exactly the things those tables have no home for: guest contact enrichment for Airbnb stays, smart-lock credential references, personalized welcome messages, data-completeness tracking, and a stable identifier external systems can query against.

The MVP (P01–P05) delivers: the data model and its sync hooks into the existing booking-amendment and calendar-sync pipelines; Airbnb iCal-based auto-population with manual enrichment as the permanent fallback; an admin UI; and a hardware-independent, property-scoped, minimal-payload API for external consumers. Automated enrichment from forwarded Airbnb reservation emails (P06) is explicitly post-MVP and needs real Airbnb confirmation/modification/cancellation emails plus a dedicated forwarding mailbox first, since no Airbnb notification email of any kind exists in this repo today.

The biggest genuinely new territory is **access-credential management** — this repo has zero prior art for storing or referencing a lock PIN/code (the only existing related code is Haven AI's guardrail that *refuses* to discuss door codes, `src/lib/haven/access-guard.ts`). The Owner approved reference-only credential custody on Dec 26, 2026 (§12 item 1); current operations usually use the last 4 digits of the guest's phone number as the SmartLock code (§9.2).

---

## 2. Existing HIL architecture assessment

### 2.1 Reusable components (do not duplicate)

| Component | File | What it already does | Type |
|---|---|---|---|
| Availability/conflict engine | `src/lib/availability.ts` | Sole source of truth for date conflicts across bookings, manual blocks, inventory-derived blocks, and external calendar events (`getPropertyConflicts`, `isPropertyAvailable`, `assertInventoryScopeAvailable`) | Verified |
| Booking status lifecycle | `src/lib/booking-status.ts` | `BOOKING_STATUSES = requested, approved, pending, confirmed, declined, expired, cancelled`; `BLOCKING_BOOKING_STATUSES = [pending, confirmed]`; `ADMIN_STATUS_TRANSITIONS` | Verified |
| Booking request lifecycle | `src/lib/booking-requests.ts` | `createBookingRequest`, `approveBookingRequest`, `declineBookingRequest`, `processBookingRequests` (cron-driven expiry) | Verified |
| Booking amendment/cancellation | `src/lib/booking-amendment.ts` | `classifyStayPhase()` → `upcoming\|in_progress\|past\|cancelled\|request\|approved\|closed`; `editableFieldsFor(phase)`; `commitAmendment()` mutates the `Booking` row **in place** inside one `withInventoryLock` transaction, together with sibling-block reconciliation, scheduled-message amendment, and the `AdminLog` entry | Verified, `src/lib/booking-amendment.ts:74-143, 813-931` |
| Inventory grouping (B34/B38 house mapping) | `src/lib/inventory-groups.ts`, `InventoryGroup`/`InventoryGroupMember` | `getActiveGroupForProperty`, `getActiveSiblingPropertyIds`; `planDerivedBlocks` (pure) + `reconcile*DerivedBlocks` (idempotent upsert via deterministic `externalUid`) | Verified, DEC-001 |
| Inventory locking | `src/lib/inventory-lock.ts` | `withInventoryLock(propertyIds, fn)` — `SELECT … FOR UPDATE` on the full inventory-group scope, ascending id order, `ReadCommitted` tx, deadlock-retried | Verified |
| Airbnb iCal import (parser) | `src/lib/ical.ts` | Extracts **only** `UID`, `SUMMARY`, `DTSTART`, `DTEND`, `DURATION`, and a `CANCELLED` status check. No `DESCRIPTION`/`URL`/`ORGANIZER`/`ATTENDEE` parsing exists | Verified, `src/lib/ical.ts:15-20, 151-169` |
| Airbnb iCal import (persistence + sync) | `src/lib/external-calendar-sync.ts`, `ExternalCalendarEvent`, `ExternalCalendarSyncState` | `normalizeFeedEvents`/`planExternalEventSync` diff feed vs. persisted rows, keyed by `externalUid`; removal is bounded to today-forward so history is never rewritten; **a fetch failure never marks an event removed** (already satisfies "don't treat sync failures as cancellations") | Verified, `src/lib/external-calendar-sync.ts:98-167, 177-208` |
| Echo-loop prevention | `src/lib/calendar-uids.ts`, DEC-003 | Deterministic UID minting for exported events; `ExternalCalendarEvent` rows are never re-exported through the same property's own feed | Verified |
| Airbnb iCal export (outbound feed) | `src/app/api/calendar/[slug]/route.ts` | Exports only generic `SUMMARY` text ("Not available" / "Not available (Maintenance)") — never guest PII | Verified |
| Calendar sync trigger | `src/app/api/cron/sync-external-calendars/route.ts` | On-demand (inline in booking/availability flow) + admin manual button + external cron-job.org (`*/15`, primary) + GitHub Actions backstop (`*/15`, ~12% actual delivery) — **availability correctness does not depend on any cron firing reliably** | Verified |
| Admin permission framework | `src/lib/admin-permissions.ts`, `AdminPermission` | `checkPermission(module)` re-fetches the admin user fresh from DB each call; `admin` role always passes; `manager` role needs the named boolean column `true`. Module literal union exactly mirrors the 7 existing boolean columns | Verified, `src/lib/admin-permissions.ts:14-21, 34-50` |
| Admin audit log | `src/lib/log.ts` (`logAction()`), `AdminLog` | Typed wrapper around `prisma.adminLog.create`; `module` is a free string in practice (documented known values, not a DB enum) | Verified, `src/lib/log.ts:4-33` |
| Admin "Guest & Stay Edit" UI pattern | `src/app/admin/bookings/[id]/page.tsx`, `src/components/admin/GuestStayEditor.tsx` | Edit → Review → Save flow against `POST /api/admin/bookings/[id]/amend` (`preview`/`commit`/`resync` actions); renders an "Amendment History" timeline from `AdminLog` | Verified |
| Inbound email infrastructure | `src/lib/imap.ts`, `EmailPollState`, `src/app/api/cron/poll-email-replies/route.ts` | IMAP polling every 15 min (GitHub Actions) with a UID watermark per mailbox; first run seeds the watermark rather than backfilling history | Verified |
| Inbound email matching | `src/lib/emailReply.ts` (`processInboundEmail`) | 3-tier match: Message-ID threading → most-recent non-closed booking by email → unmatched → `ContactMessage` | Verified |
| Unmatched inbound queue (SMS only today) | `UnmatchedInboundMessage`, `/admin/messages/unmatched` | Admin-resolvable queue; **email never lands here** (goes to `ContactMessage` instead) | Verified |
| DB-backed rate limiting | `src/lib/haven/rate-limit.ts` | `checkRateLimit()` via `prisma.havenChatUsage.count()` over 3 sliding windows; `hashIp()` — raw IP never stored | Verified |
| Cron/webhook secret auth | every `src/app/api/cron/*/route.ts` | `Authorization: Bearer $CRON_SECRET` string-compare | Verified |
| Asia/Manila date helpers | `src/lib/dates.ts` | `todayInManila()`, `formatStayRangeShort()`, `nightsBetween()`, `rangesOverlap()`, `isFullyCovered()`, `toUtcMidnight()`, etc. — already the single source of truth consumed by `availability.ts`, `booking-amendment.ts`, `inventory-groups.ts` | Verified |
| Public external-facing read API precedent | `src/app/api/properties.json/route.ts` | Public, unauthenticated, deliberately minimal payload, CDN-cached, DEC-011's "integrate only through public REST APIs" | Verified |
| Hard-delete retention cron precedent | `src/lib/haven/retention.ts`, `src/lib/checkout-abandonment.ts` | 90-day `HavenChatTranscript`, 13-month `HavenChatUsage`, 30-day `CheckoutAttempt` — all **hard delete**, no anonymization pattern exists anywhere | Verified |
| Enforcing a fact independently of a possibly-stale DB row | DEC-042 (`src/lib/kitchen-checkin-sanitizer.ts`, `src/lib/haven/owner-facts.ts`) | Check-in/checkout times are enforced in 3 independent code layers because `Property.housePolicies.checkInTime` cannot be trusted to be current | Verified |

### 2.2 Architectural gaps UGSR must fill

| Gap | Evidence | Type |
|---|---|---|
| No "current occupancy" / "who's checked in right now" concept anywhere | Confirmed by grep across `src/lib` and `src/app/admin` for `checked.in\|currentStay\|isOccupied` — zero non-test matches. `occupancy.ts` is unrelated (pure extra-guest-fee copy logic, no DB access) despite its name | Verified |
| No classification of calendar events (guest reservation vs. maintenance vs. owner-use) | `external-calendar-sync.ts` stores `summary` verbatim and never inspects it; every feed event becomes one undifferentiated `ExternalCalendarEvent`/derived `AvailabilityBlock` | Verified |
| No access-credential/lock-PIN model of any kind | Grep for lock/PIN/door-code/access-code/smart-lock across `src/` found only Haven AI's *refusal* guardrail (`src/lib/haven/access-guard.ts`) and one UI comment noting an admin may hand-type a code into a free-text message (`src/components/admin/ThreadDetail.tsx:129`) — no field, table, or route exists | Verified |
| No API-key / external-client-credential model | No `ApiKey`/`ApiClient`-shaped table anywhere in `prisma/schema.prisma`; the only external-facing APIs (`properties.json`, `calendar/[slug]`) are deliberately unauthenticated and PII-free | Verified |
| No API versioning convention | None of the existing routes carry a version segment or header | Verified |
| Check-in/checkout **time-of-day** constants are duplicated across 3 Haven-only enforcement layers, not centralized | DEC-042 §"Implications" lists `owner-facts.ts`, `kitchen-checkin-sanitizer.ts`, and a post-generation guard, all independently encoding "B34 2 PM / B38 3 PM / checkout noon" | Verified — see Recommendation in §12 item 11 |
| Privacy page doesn't yet disclose that third-party (Airbnb) guest data is ingested into HIL's own systems | `src/app/privacy/page.tsx` §2/§6 describe data HIL *collects from guests directly*; nothing describes data arriving *about* a guest via a channel partner | Verified absence, flagged in §9 |

### 2.3 Messaging infrastructure: does the welcome message reuse it?

The optional personalized welcome message (P02/P04 requirement) raises a design question worth settling explicitly: is it (a) a piece of text an external display consumer renders to a guest in person (e.g. "Welcome, Guest A — your check-in code is ready"), or (b) something HIL *sends* through the existing email/SMS pipeline (`QuickReply` → `ScheduledMessage` → `sendGuestMessage()` → `GuestMessage`)?

**[Recommendation]** Treat it as (a) at MVP — a plain-text field on `GuestStay`, rendered by whatever external consumer reads the API, never actively sent by HIL's messaging pipeline. Reasons: `QuickReply`'s handlebars-lite templating (`{{guestFirstName}}`, `{{propertyName}}`) and its anchor/offset scheduling machinery (`src/lib/scheduler.ts`) are built around *HIL-initiated outbound messages tied to a `Booking`*, and an Airbnb-sourced `GuestStay` frequently has no usable email/phone to send to at all (§4). Reusing that pipeline for a field whose actual purpose is "something a smart-lock kiosk or lobby display shows" would be solving a problem UGSR doesn't have yet, and would couple a display-facing field to an email-delivery engine with its own retry/failure semantics that don't apply here. If the Owner later wants HIL to also *email* a personalized welcome note, that's a `QuickReply` template choice at send time, not a reason to change what `GuestStay.welcomeMessage` stores.

---

## 3. Recommended data model and relationships

### 3.1 Table vs. view vs. hybrid

| Option | Assessment | Type |
|---|---|---|
| Pure relational view/query over `Booking` + `ExternalCalendarEvent` | Rejected. A view can only project existing columns — it has nowhere to hold manual enrichment (corrected guest phone, lock credential reference, welcome message, data-completeness flag) or cross-source identity (e.g. linking an `ExternalCalendarEvent` to a later-enriched guest record). The schema's `generator client` block has no `previewFeatures = ["views"]`, so Prisma does not even model DB views today — adding one would be a bigger infrastructure change than the feature itself. The migration-gate/`test:migrations` tooling (`scripts/test-migrations.mjs`) reasons about table row counts, which doesn't map cleanly onto a view. | Verified (schema) + Recommendation |
| New standalone `GuestStay` table that **duplicates** booking/availability logic | Rejected. Would violate the explicit requirement not to create a competing booking/availability engine, and would immediately diverge from `Booking`/`ExternalCalendarEvent` on amendment/cancellation unless every write path is mirrored by hand. | Recommendation |
| **Hybrid: a thin, persisted `GuestStay` row, one-way synced from `Booking`/`ExternalCalendarEvent`, holding only what those tables cannot** | **Recommended.** `GuestStay` never drives availability math (`availability.ts` stays the sole authority, DEC-002 unchanged) and is never read by the booking/amendment/sync code paths — the dependency is one-directional (`Booking`/`ExternalCalendarEvent` → `GuestStay`). Lifecycle/schedule fields (dates, guest contact where available, status) are a **denormalized cache** kept in sync by hooking into the *existing* transaction boundaries (see §5), not a second source of truth. Enrichment fields (corrected contact info, lock credential reference, welcome message, completeness/provenance tracking) have no other home and are written only here. | **Recommended** |

This mirrors a precedent already in the schema: `AvailabilityBlock` documents "exactly one source ref is set on a derived block" as an **application-level invariant**, not a DB `CHECK` constraint (`prisma/schema.prisma:354`). `GuestStay` follows the same convention: exactly one of `bookingId` / `externalCalendarEventId` is set for a synced stay, or both are null for a `manual`-source stay (e.g. a phone/walk-in arrangement with no web record) — enforced in the service layer, not the database.

### 3.2 Proposed Prisma model sketch — **proposed, not implemented**

```prisma
// ─── Unified Guest Stay Registry — PROPOSED, NOT IMPLEMENTED ──────────────
// One-way projection of Booking / ExternalCalendarEvent. Never consulted by
// availability.ts, booking-amendment.ts, or external-calendar-sync.ts — those
// remain the sole source of truth for reservation lifecycle and date conflicts
// (DEC-002). This table exists only to carry what they have no field for:
// guest-contact enrichment for non-HIL channels, lock-credential references,
// welcome messaging, and completeness/provenance tracking for an external API.
model GuestStay {
  id          Int      @id @default(autoincrement())
  // Opaque external-facing identifier — never expose the sequential `id`,
  // following the existing opaque-token precedent (Booking.paymentToken,
  // AdditionalCharge.token).
  publicId    String   @unique @default(cuid())

  // ── Source linkage — exactly one of these two is set for a synced stay;
  // both null only for a "manual" stay with no underlying Booking/calendar
  // record (e.g. a phone arrangement). Application-level invariant, same
  // convention as AvailabilityBlock's "exactly one source ref" comment.
  sourceChannel         String    // "hil" | "airbnb" | "manual" | future channels — open
                                  // string, not a DB enum, matching Booking.status's
                                  // existing convention (schema.prisma:80) so a new
                                  // channel never needs a migration.
  booking               Booking?               @relation(fields: [bookingId], references: [id], onDelete: SetNull)
  bookingId             Int?      @unique
  externalCalendarEvent ExternalCalendarEvent? @relation(fields: [externalCalendarEventId], references: [id], onDelete: SetNull)
  externalCalendarEventId Int?    @unique

  // ── Manual merge pointer (admin duplicate resolution, §6.3). When an admin
  // merges this row into another, the row is soft-cancelled (never deleted)
  // and mergedIntoStayId points to the surviving GuestStay. Null otherwise.
  mergedIntoStay   GuestStay?  @relation("GuestStayMerge", fields: [mergedIntoStayId], references: [id], onDelete: SetNull)
  mergedIntoStayId Int?
  mergedFromStays  GuestStay[] @relation("GuestStayMerge")

  // ── Booked listing / physical property
  property     Property @relation(fields: [propertyId], references: [id])
  propertyId   Int
  // Physical house (B34/B38) is deliberately NOT stored — derive via
  // src/lib/inventory-groups.ts at read time, same as every other consumer,
  // so this table can never disagree with InventoryGroup about house mapping.

  // ── Guest identity (nullable — Airbnb iCal gives none of this; see §4)
  guestFirstName String?
  guestLastName  String?
  guestPhone     String?
  guestEmail     String?
  guestCount     Int?

  // ── Schedule — synced projection of Booking.checkIn/checkOut or
  // ExternalCalendarEvent.startDate/endDate (same UTC-midnight convention).
  // Time-of-day and duration are intentionally NOT stored — see §4.
  checkInDate      DateTime?
  checkOutDate     DateTime?
  actualCheckInAt  DateTime? // admin-recorded real arrival, if tracked
  actualCheckOutAt DateTime? // admin-recorded real departure, if tracked

  // ── Status
  reservationStatus String  @default("needs_review")
  // "confirmed" | "cancelled" | "completed" | "needs_review" — open string,
  // mapped automatically from Booking.status / ExternalCalendarEvent.status;
  // "needs_review" for anything synchronization can't classify confidently.
  needsReviewReason  String? @db.Text

  // ── External reservation reference (NOT available from iCal — see §4;
  // populated only by manual entry today, by P06 email enrichment later)
  externalReservationCode String?

  // ── Access / welcome (new territory — see §9, §12)
  lockAssignmentStatus String  @default("unassigned") // unassigned | pending | assigned | revoked
  welcomeMessage        String? @db.Text

  // ── Completeness / provenance
  dataCompletenessStatus String  @default("minimal") // complete | partial | minimal
  fieldProvenance         String? @db.Text // JSON per field:
                                            // { guestPhone: { source: "manual", verified: true,
                                            //   verifiedAt: "2026-12-26T09:00:00+08:00", verifiedBy: 1 },
                                            //   guestCount: { source: "airbnb_email", verified: false } }
                                            // source: hil_booking | airbnb_ical | airbnb_email | manual
                                            // verified/verifiedAt/verifiedBy record an admin's manual
                                            // verification (verifiedBy = AdminUser.id).
                                            // Written only via a server-side merge function —
                                            // never accepts a client-supplied full object
                                            // (same DEC-015 precedent as Property.pricingNotes).

  // ── Sync bookkeeping / audit
  lastSyncedFromSourceAt DateTime?
  createdById            Int?      // AdminUser.id; plain Int, no relation — same
                                    // pattern as AvailabilityBlock.createdById
  createdAt              DateTime  @default(now())
  updatedAt              DateTime  @updatedAt

  accessCredential GuestStayAccessCredential?

  @@index([propertyId, reservationStatus, checkInDate, checkOutDate])
  @@index([sourceChannel])
}

// Deliberately a separate table so the default guest-display API path never
// joins to it (P05 hard requirement: PINs must never appear in the default
// guest-display response).
model GuestStayAccessCredential {
  id            Int       @id @default(autoincrement())
  guestStay     GuestStay @relation(fields: [guestStayId], references: [id], onDelete: Cascade)
  guestStayId   Int       @unique
  provider      String    // "manual" | a future vendor identifier
  credentialRef String    // opaque reference into the vendor system, or an
                           // encrypted-blob reference — NEVER a plaintext PIN
                           // (see §9/§9.2/§12 — Owner approved reference-only, Dec 26, 2026;
                           //  no raw PIN is stored, including phone-derived codes)
  status        String    @default("unassigned") // unassigned | pending | assigned | revoked | expired
  assignedAt    DateTime?
  revokedAt     DateTime?
  assignedById  Int?      // AdminUser.id, plain Int, no relation
  createdAt     DateTime  @default(now())
  updatedAt     DateTime  @updatedAt
}

// ─── Secure Guest Stay API (P05) — PROPOSED, NOT IMPLEMENTED ──────────────
model ApiClient {
  id           Int       @id @default(autoincrement())
  name         String    // human label, e.g. "Lobby display — B34"
  clientKey    String    @unique // public lookup id embedded in the token (random,
                                  // non-secret); lets the server find this row in O(1)
  hashedSecret String    // sha256(secret + secretSalt); raw secret shown once at creation
  secretSalt   String    // per-client random salt
  revokedAt    DateTime?
  createdById  Int?
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt

  properties  ApiClientProperty[]
  accessLogs  ApiAccessLog[]
}

// Explicit join table for property scoping — NOT the loose JSON-array-of-ids
// pattern used by DiscountCode.propertyIds/QuickReply.propertyIds, because
// this is an authorization boundary, not display scoping, and must be fast
// and unambiguous to check on every request.
model ApiClientProperty {
  id          Int       @id @default(autoincrement())
  apiClient   ApiClient @relation(fields: [apiClientId], references: [id], onDelete: Cascade)
  apiClientId Int
  property    Property  @relation(fields: [propertyId], references: [id], onDelete: Cascade)
  propertyId  Int

  @@unique([apiClientId, propertyId])
}

model ApiAccessLog {
  id          Int       @id @default(autoincrement())
  apiClientId Int?      // null = unauthenticated/unresolved attempt
  propertyId  Int?
  outcome     String    // ok | unauthorized | forbidden_property | rate_limited | error
  ipHash      String?     // salted SHA-256 of the client IP, same posture as
                           // hashIp() in src/lib/haven/rate-limit.ts; raw IP never stored
  createdAt   DateTime  @default(now())

  @@index([apiClientId, createdAt])
  @@index([createdAt])
}

// ─── Airbnb email enrichment (P06, post-MVP) — PROPOSED, NOT IMPLEMENTED ──
model ProcessedAirbnbEmail {
  id                Int       @id @default(autoincrement())
  messageId         String    @unique @db.VarChar(998) // dedupe, mirrors GuestMessage.messageId
  classification    String    // new_reservation | modification | cancellation | unknown
  matchedGuestStayId Int?
  processedAt       DateTime  @default(now())
  rawExtract        String?   @db.Text // structured extraction, for audit/debugging
}
```

Existing-model additions (columns, not new tables):
- `AdminPermission.guestStays Boolean @default(false)` — new module, same pattern as the 7 existing booleans.
- `AdminLog.module` gains `"guestStays"` as a recognized value (it's a free string already — `src/lib/log.ts:4-13`).
- `AdminLog.actorRole` gains `"system"` as a 4th value, for P06's automated enrichment entries (currently `admin | manager | guest`).

### 3.3 Relationship diagram

```mermaid
erDiagram
    Property ||--o{ Booking : "has"
    Property ||--o{ ExternalCalendarEvent : "has"
    Property |o--o| InventoryGroupMember : "belongs to"
    InventoryGroupMember }o--|| InventoryGroup : "groups B34 (2 listings) / B38 (3 listings)"
    Booking |o--o| GuestStay : "projects (0..1, unique FK)"
    ExternalCalendarEvent |o--o| GuestStay : "projects (0..1, unique FK)"
    Property ||--o{ GuestStay : "denormalized propertyId"
    GuestStay |o--o| GuestStayAccessCredential : "references (separate table)"
    ApiClient ||--o{ ApiClientProperty : "scoped to"
    ApiClientProperty }o--|| Property : "authorizes"
    ApiClient ||--o{ ApiAccessLog : "writes"
    AdminUser ||--o{ AdminLog : "authors guestStays actions"
    AdminUser ||--o| AdminPermission : "has guestStays flag"
```

### 3.4 Why not denormalize the physical house (B34/B38) onto the row?

**[Recommendation]** Storing `inventoryGroupId` directly on `GuestStay` was considered and rejected for the same reason `AvailabilityBlock` only stores `propertyId` plus an optional `inventoryGroupId` for *derived* blocks, not for every row: a property's group membership can change (a listing could be regrouped), and a stored copy would then silently disagree with `inventory-groups.ts`. Deriving the house at read time via the existing `getActiveGroupForProperty()` keeps exactly one source of truth for that mapping, consistent with DEC-001's own rule that `deriveHouses()`/`totalHouseCapacity()` in `src/lib/listings.ts` is "the sole authority for any capacity figure."

### 3.5 Sequence walkthrough — how a row actually gets created and kept in sync

**HIL direct booking (confirmed via GCash/BPI "I Paid" or Stripe payment success):**

```
Guest pays → booking route confirms Booking (status: pending|confirmed)
           → [NEW] guest-stay-sync.upsertFromBooking(bookingId) runs in the
             same request, after the booking write commits
           → GuestStay created: sourceChannel="hil", bookingId set, guest
             fields copied verbatim from Booking, reservationStatus mapped
             from Booking.status, dataCompletenessStatus="complete"
             (HIL bookings always have name/phone/email/guest count)
```

**HIL amendment (admin changes dates/guest count/contact via Guest & Stay Edit):**

```
Admin saves amendment → commitAmendment() opens withInventoryLock transaction
                       → Booking row updated in place
                       → sibling AvailabilityBlocks reconciled (existing)
                       → scheduled messages amended (existing)
                       → AdminLog entry written (existing)
                       → [NEW] guest-stay-sync.resyncFromBooking(bookingId, tx)
                         called with the SAME transaction handle, last, so a
                         deadlock retry re-runs it exactly once with everything
                         else (DB-only work, per the existing retry contract)
                       → tx commits: Booking + blocks + messages + AdminLog +
                         GuestStay all land together, or none do
```

**Airbnb iCal sync (scheduled or on-demand):**

```
sync-external-calendars fetches feed → normalizeFeedEvents / planExternalEventSync
    → ExternalCalendarEvent rows upserted/marked removed (existing, unchanged)
    → reconcileExternalEventDerivedBlocks runs (existing, unchanged — sibling
      AvailabilityBlocks on other inventory-group members)
    → [NEW] guest-stay-sync.reconcileFromExternalEvents(propertyId, tx) runs
      once per property right after, in the SAME sync transaction:
        for each active ExternalCalendarEvent with no matching GuestStay →
            classify SUMMARY (§5.1/§5.3) → create GuestStay
            ("needs_review" if unclassifiable, nothing if it's a
            maintenance/owner-use block) with dataCompletenessStatus="minimal"
        for each existing GuestStay whose ExternalCalendarEvent flipped to
        "removed" → reservationStatus: "cancelled" (never deleted)
        for each existing GuestStay whose ExternalCalendarEvent dates changed →
            merge-update checkInDate/checkOutDate only; guest fields untouched
            if fieldProvenance shows verified: true for that field
```

This keeps the invariant from §3.1 intact in all three paths: `GuestStay` never has its own independent write outside a transaction that also writes the record it's projecting from, so it cannot drift from `Booking`/`ExternalCalendarEvent` by construction — there is no separate "sync job that might fall behind."

---

## 4. Field-level source-of-truth matrix

| Field (per task's required list) | Authoritative source | Type |
|---|---|---|
| Unique internal stay identifier | `GuestStay.id` (system) / `publicId` (external-facing) | Recommendation |
| Booking source (HIL/Airbnb/Manual/future) | `GuestStay.sourceChannel`, set once at creation from which FK is populated | Recommendation |
| External reservation identifier | **Correction (Phase 2/P03, Dec 26, 2026) — this row's original claim was wrong.** Real captured Airbnb feeds DO carry a reservation code, inside VEVENT `DESCRIPTION`'s folded "Reservation URL: https://www.airbnb.com/hosting/reservations/details/HM…" line (confirmed against sanitized real payloads from all three available HIL feeds). `src/lib/ical.ts` now parses `DESCRIPTION` (unfolded/unescaped, carried in-memory only — no new column exists or is needed on `ExternalCalendarEvent`), and `src/lib/guest-stay.ts`'s `extractAirbnbReservationCode()` pulls only the URL's trailing code via regex. Stored in `GuestStay.externalReservationCode` with `fieldProvenance` source `airbnb_ical`; never overwrites a manually-verified value, never overwrites a stored code with `null` when a later sync's DESCRIPTION lacks one. The same DESCRIPTION also carries `Phone Number (Last 4 Digits)` — guest PII, often the SmartLock code (§9.2) — which is deliberately never parsed, stored, or logged anywhere in this registry. | Verified (Phase 2/P03 real-payload inspection) |
| Existing HIL booking reference | `Booking` via `GuestStay.bookingId` (unique FK) | Recommendation |
| External calendar event reference | `ExternalCalendarEvent` via `GuestStay.externalCalendarEventId` (unique FK) | Recommendation |
| Booked listing | `Property` via the source record's own `propertyId`, denormalized onto `GuestStay.propertyId` for query convenience | Recommendation |
| Physical property (B34/B38) | **Computed at read time** via `src/lib/inventory-groups.ts`, never stored — see §3.4 | Recommendation |
| Guest first/last name | HIL: split from `Booking.guestName` (authoritative, synced). Airbnb: iCal `SUMMARY` only ever carries a possible first-name fragment per Airbnb's own "Reserved – {first name}" convention (unverified against real payloads — see §5.1) and is **not** trusted as structured identity; manual admin entry is authoritative until P06 email enrichment supersedes it, and a manually-verified value is never downgraded. **Normalized on every write (DEC-052, Jan 2027):** `normalizeGuestName()`/`normalizeGuestNamePair()` (`src/lib/guest-name.ts`) strip invisible/bidi control characters, remove a trailing pronoun parenthetical (`"(She/Her)"`), and proper-case every word (particles capitalized, connectors lowercased mid-name, a single initial preserved) — applied at the HIL booking sync, the Airbnb email name extractor, the admin edit/create forms, and the payroll backfill's `guestName` input. The iCal sync path never writes a name at all, so it's unaffected. | Verified (iCal) + Recommendation |
| Guest phone / email | `Booking` fields for HIL (authoritative, synced). Null for Airbnb until manual or P06 email enrichment — iCal carries neither | Verified gap + Recommendation |
| Number of guests | `Booking.guests` for HIL (authoritative, synced). iCal never carries a guest count — manual/email-enrichment only for Airbnb | Verified gap + Recommendation |
| Check-in / check-out **dates** | `Booking.checkIn/checkOut` or `ExternalCalendarEvent.startDate/endDate` — authoritative, synced automatically, same UTC-midnight/exclusive-end convention already used everywhere else | Verified + Recommendation |
| Check-in / check-out **time-of-day** | **Not stored on `GuestStay`.** Computed at read/serialization time from a recommended new shared constant module (B34 2:00 PM, B38 3:00 PM, checkout 12:00 noon, Asia/Manila — DEC-042) rather than from `Property.housePolicies.checkInTime`, which DEC-042 itself found unreliable | Verified (DEC-042) + Recommendation |
| Calculated stay duration | **Not stored.** Computed on read via the existing `nightsBetween()` (`src/lib/dates.ts`) | Recommendation |
| Reservation status | Mapped automatically from `Booking.status` (via `src/lib/booking-status.ts`) or `ExternalCalendarEvent.status`; `needs_review` for anything synchronization can't classify confidently (no manual override path at MVP other than the admin reconciliation action in §6) | Recommendation |
| Occupancy status (vacant/arriving/in-house/departing/departed) | **Computed at read time**, not stored at MVP, mirroring the existing `classifyStayPhase()` pattern (`booking-amendment.ts:104`) extended with a "vacant"/"maintenance" state for properties with no active `GuestStay`. Revisit persisting it only if real query-volume on the admin list/API shows a need (§12 item 8) | Recommendation |
| Smart-lock credential references and assignment status | `GuestStayAccessCredential` (separate table, §3.2) — always manual at MVP; no vendor integration exists | Verified gap + Recommendation |
| Optional personalized welcome message | `GuestStay.welcomeMessage` — always manual, admin-entered | Recommendation |
| Data completeness status | Computed from presence of `guestPhone`/`guestEmail`/`guestCount`/`externalReservationCode`, etc.; stored (not purely computed) so the admin "incomplete records" filter can query it directly | Recommendation |
| Field-level source and verification information | `GuestStay.fieldProvenance` (JSON), written only via a server-side merge function per field — same DEC-015 precedent as `Property.pricingNotes`, never a client-supplied full-object overwrite. Each entry is `{ source, verified, verifiedAt, verifiedBy }`: `source` is `hil_booking`, `airbnb_ical`, `airbnb_email` or `manual`, and `verified`/`verifiedAt`/`verifiedBy` record an admin's manual verification. **Precedence:** a field with `verified: true` is never silently overwritten by iCal sync, email enrichment or any automated writer; a conflicting automated value is recorded for review (`needs_review` + `needsReviewReason`) instead. Only an admin can change or clear a verified field | Recommendation (approved Dec 26, 2026) |
| Synchronization timestamps | `GuestStay.lastSyncedFromSourceAt` | Recommendation |
| Audit information | `GuestStay.createdAt`/`updatedAt` for basic bookkeeping; detailed change history lives in `AdminLog` (module `"guestStays"`) rather than duplicated onto the row, consistent with how `GuestStayEditor`'s "Amendment History" already reads `AdminLog` rather than storing its own history | Recommendation |

### 4.1 Occupancy-state derivation table

`occupancyStatus` (computed, §3/§4) is not an independent field an admin sets — it's a pure function of `reservationStatus`, the stay's dates, and `todayInManila()`, deliberately mirroring `classifyStayPhase()`'s existing shape (`booking-amendment.ts:104`) rather than inventing a parallel state machine:

| `reservationStatus` | Today vs. `checkInDate`/`checkOutDate` (Asia/Manila) | `occupancyStatus` |
|---|---|---|
| — (no active `GuestStay` for the property at all) | — | `vacant` |
| — (an active `AvailabilityBlock` with `reason` in the maintenance/owner-use family covers today, no `GuestStay`) | — | `maintenance` |
| `needs_review` | any | `vacant` (never reported as occupied/authorized — §7.4) |
| `confirmed` | today < `checkInDate` | `upcoming` (admin list only; API reports `vacant` until arrival day) |
| `confirmed` | today == `checkInDate` | `arriving_today` |
| `confirmed` | `checkInDate` < today < `checkOutDate` | `in_house` |
| `confirmed` | today == `checkOutDate` | `departing_today` |
| `confirmed` | today > `checkOutDate` | `completed` (admin list "Completed stays") |
| `cancelled` | any | `vacant` (admin list "Cancelled stays" for history; never occupied) |

This table is the full specification for both the admin "Current stays"/"Upcoming arrivals"/"Upcoming departures"/"Completed stays" views (§6.2) and the external API's `occupancyStatus` field (§7.4) — one function, two consumers, no duplicated logic.

---

## 5. Synchronization and reconciliation design

### 5.1 What still needs live-payload inspection before this can be finalized

**This is the single most important open item for P03.** Everything below about classifying Airbnb calendar entries (guest reservation vs. maintenance vs. owner-use) is a **[Recommendation]** based on (a) this repo's one synthetic test fixture (`"Reserved - Juan"`, a placeholder first name, `src/lib/__tests__/ical.test.ts:199-214`) and (b) general public knowledge of Airbnb's iCal export conventions (e.g. "Airbnb (Not available)" for owner blocks) — **neither of which is a confirmed sample of the Owner's actual exported `.ics` feed**. No other `.ics` fixture exists anywhere in the repo (`src/lib/__tests__/fixtures/` holds only unrelated speed/capacity/drive-time JSON files). **Owner update (Dec 26, 2026):** the live Airbnb iCal feed URLs are already configured on the HIL properties in production (`Property.airbnbIcsUrl`) to stay synced with Airbnb, so no separate export from the Owner is needed. **Phase 2 (P03) prerequisite:** before finalizing the classification and matching logic, capture and inspect sanitized real payloads from HIL's existing configured property iCal feeds, covering an active guest reservation, an owner/maintenance block, and a cancelled event. Sanitize before saving: strip or replace any guest first-name fragments and any identifying UID segments, and never commit feed URLs (they act as access tokens). Do not finalize the classification regex against guesswork.

**Phase 2 (P03) findings (Dec 26, 2026) — real captured payloads inspected, [Verified]:** sanitized real feeds were captured from HIL's three configured Airbnb export URLs (Cozy 1BR, Spacious 2BR, Mickey Sleeps 7) and inspected directly (never fetched programmatically by this implementation — the samples were supplied as local files). Findings against the recommendation above:
- `SUMMARY` for a real guest reservation is exactly `Reserved` (trimmed, case-insensitive) — **no "- First name" suffix** in any of the real samples. The repo's pre-existing synthetic fixture's `"Reserved - Juan"` shape is still accepted by the shipped classifier (`classifyExternalCalendarSummary`, `src/lib/guest-stay.ts`) as a second valid form, since it's a documented Airbnb convention elsewhere and costs nothing extra to accept — but the name fragment, when present, is never extracted or stored.
- The three captured feeds contained **no owner/maintenance-block event and no cancelled event** — only active guest reservations (and one empty calendar, Mickey Sleeps 7, a valid zero-VEVENT feed). The `"Airbnb (Not available)"`/`"Not available"`/`"Blocked"` owner-block classification and the cancelled-event handling therefore remain **[Recommendation]**, now implemented per that recommendation, but still **not verified against a real owner-block or real cancelled-event sample** — this is the one piece of §5.1's prerequisite that real data could not close. Any future real sample of either shape should be added as a new fixture and checked against the shipped classifier.
- DTSTART/DTEND use `VALUE=DATE`, DTEND exclusive, `UID:<id>@airbnb.com`, CRLF line endings, `PRODID:-//Airbnb Inc//Hosting Calendar 1.0//EN` — all as assumed.
- See §4 below for the DESCRIPTION/reservation-code finding, which the original recommendation did not anticipate.

### 5.2 Sync architecture

`GuestStay` is populated by three independent write paths, none of which re-implement booking/availability/calendar logic — each is a thin hook into an existing transaction or sync step:

| Trigger | Hook point | What it does | Type |
|---|---|---|---|
| New HIL booking / booking confirmed | Inside the existing booking-creation/payment-confirmation path | Upsert a `GuestStay` row keyed by the unique `bookingId`, splitting `guestName` and copying `guestEmail`/`guestPhone`/`guests`/dates; `sourceChannel: "hil"` | Recommendation |
| HIL amendment or admin status change | Inside `commitAmendment()`'s existing `withInventoryLock` transaction, right after the sibling-block reconciliation step (`booking-amendment.ts:~876-900`) — same pattern already used for scheduled-message amendment and the `AdminLog` entry | A new pure module (e.g. `src/lib/guest-stay-sync.ts`) is called from inside that same transaction to re-sync the matching `GuestStay`'s synced fields. This is the mechanism that satisfies the explicit requirement "amendments and cancellations must be reflected in the registry without duplicate records" — there is exactly one write path for the `Booking` row and the hook rides inside it, so the two can never drift | **Recommendation** |
| Airbnb iCal sync | After `external-calendar-sync.ts` persists/upserts an `ExternalCalendarEvent` (around the existing upsert step, `src/lib/external-calendar-sync.ts:~430-513`) | A new post-step upserts/retires the matching `GuestStay` keyed by the unique `externalCalendarEventId`. Reuses the **existing safety property** that a fetch failure never marks an event removed — so `GuestStay` inherits "don't treat sync failures as cancellations" for free, no new logic needed | **Recommendation** |

### 5.3 Idempotency, amendment, cancellation, duplicate prevention

- **Idempotent sync:** unique DB constraints on `bookingId` and `externalCalendarEventId` make the upsert idempotent by construction — re-running a sync cannot create a second `GuestStay` for the same source record.
- **Amendment handling (Airbnb):** if Airbnb keeps a VEVENT's `UID` stable across a date change, the existing sync already updates `ExternalCalendarEvent.startDate/endDate` in place; the new post-step re-reads and updates `GuestStay`'s synced fields via a **merge** (never overwriting a manually-verified `guestPhone`/`guestEmail`/`guestFirstName`/`guestLastName`, tracked via `fieldProvenance`). **[Assumption, flagged in §5.1]** whether Airbnb reuses the UID on a modification vs. issuing cancel+recreate with a new UID is unconfirmed — if it's the latter, the "old" `GuestStay` is soft-cancelled (reservationStatus → `cancelled`) and a new one is created, which then needs the duplicate-prevention heuristic below.
- **Cancellation:** when `ExternalCalendarEvent.status` flips to `removed`, the matching `GuestStay.reservationStatus` flips to `cancelled`. The row is never deleted — consistent with the codebase's existing soft-cancel convention (`AvailabilityBlock.status`), and it preserves any manual enrichment and audit history.
  - **Hardening (Phase 2/P03 follow-up review, Dec 26, 2026):** `reconcileGuestStaysFromExternalEvents` also sweeps, on every call, for a non-cancelled Airbnb `GuestStay` whose linked `ExternalCalendarEvent` is already `status: "removed"` in the DB but wasn't cancelled by that call's own `removedIds` handling (e.g. a prior run's reconciliation threw partway through, inside the isolating try/catch in `external-calendar-sync.ts`). Cancels it too — never deletes, and only touches rows not already `cancelled`, so the sweep is idempotent. An event that merely aged out of the feed and remains `active` in the DB (past-stay protection, §5.1/`planExternalEventSync`) is untouched by this sweep.
- **Duplicate prevention:** the unique FK constraints prevent exact duplicates. A *secondary* heuristic (same property, overlapping dates, `sourceChannel: "airbnb"`, no `externalCalendarEventId` set — e.g. a row created early by a future P06 email before iCal sync notices the matching event) must **never auto-merge**. It is flagged `needs_review` and left for the admin reconciliation action in §6. iCal gives too little identity signal (no reservation code) to automate merging safely — this is a deliberate, permanent manual-only boundary, not a gap to close later. **[Recommendation, see §12 item 12]**
  - **Correction (Phase 2/P03 follow-up review, Dec 26, 2026):** the first shipped implementation only applied this ambiguity flag when *creating* a row — the next sync after that recomputed `reservationStatus` purely from `classifyExternalCalendarSummary`, which silently turned a flagged `needs_review` row back to `confirmed` one cycle later (also true across a cancel-then-revive cycle, e.g. the event temporarily disappearing from the feed). Fixed: `isAmbiguityNeedsReviewReason()` (`src/lib/guest-stay.ts`) recognizes the two duplicate reason strings, and `planGuestStayFromExternalEvent` now treats a prior ambiguity flag as a one-way door — every later sync preserves it verbatim (dates/reservation code can still merge-update under the existing provenance rules) regardless of what this run's ambiguity context finds, until an admin resolves it (Phase 3). `reconcileGuestStaysFromExternalEvents` (`src/lib/guest-stay-sync.ts`) also now re-evaluates the overlap/same-code ambiguity signals for an **existing, already-linked** row on every sync (not only at creation), so a conflicting candidate that appears *after* this row was first created is still caught.
- **Shared-inventory awareness:** a `GuestStay` is created **only** from a real source record (`Booking` or `ExternalCalendarEvent`), never from a derived sibling `AvailabilityBlock`. A reservation on one B38 configuration correctly produces exactly one `GuestStay` (on that configuration) plus the existing derived blocks on its siblings (unchanged, inventory-groups.ts) — never a second "ghost guest" on the sibling listing.
- **Classifying guest reservations vs. maintenance/owner-use blocks (needs live-payload verification, §5.1):** recommended heuristic — `SUMMARY` matching an Airbnb "Reserved" pattern → candidate guest reservation; `SUMMARY` matching known Airbnb owner-block conventions (e.g. "Airbnb (Not available)", "Blocked") → no `GuestStay` created, handled exactly as today (just an `ExternalCalendarEvent`/derived block); anything else → `needs_review`, never silently dropped and never silently treated as a guest.
- **Echo-loop safety:** `GuestStay` adds no new export path — it only ever consumes already-deduped `ExternalCalendarEvent` rows and is never fed into `Property.airbnbIcsUrl` import or the `calendar/[slug]` export route. DEC-003's existing protection is untouched.
- **Ambiguous-event flagging:** reuses `GuestStay.reservationStatus = "needs_review"` plus `needsReviewReason` rather than a separate queue table — keeps the admin "records requiring reconciliation" view a simple filter.

---

## 6. Admin interface requirements

### 6.1 Permission and audit wiring (reuse, not new patterns)

- New `AdminPermission.guestStays` boolean column; `admin-permissions.ts`'s `PermissionModule` union gains `"guestStays"` — same pattern as `promoCodes`/`userManagement`. **[Recommendation]**
- Every write route calls `checkPermission("guestStays")` / `permissionDenied()` exactly like every existing admin route.
- Every write calls `logAction({ ..., module: "guestStays", ... })` through the existing `src/lib/log.ts` wrapper — no new logging mechanism.
- Lock-credential actions reuse the same `"guestStays"` permission at MVP (§12 item 6 — a separate, stricter module is a possible later refinement, not built now).

### 6.2 Views (route: `/admin/guest-stays`)

Reuses the existing table + status-pill UI pattern (`src/app/admin/bookings/page.tsx`, `BookingStatusSelect.tsx`) as tab/filter segments on one list, not 7 separate pages:

| View | Filter |
|---|---|
| Upcoming arrivals | `reservationStatus = confirmed`, `checkInDate` in the near future |
| Current stays | `reservationStatus = confirmed`, today between `checkInDate` and `checkOutDate` (computed occupancy = in-house) |
| Upcoming departures | `reservationStatus = confirmed`, `checkOutDate` in the near future |
| Completed stays | computed occupancy = departed |
| Cancelled stays | `reservationStatus = cancelled` |
| Incomplete records | `dataCompletenessStatus != complete` |
| Records requiring reconciliation | `reservationStatus = needs_review` |

### 6.3 Detail/edit screen (route: `/admin/guest-stays/[id]`)

Mirrors `GuestStayEditor.tsx`'s Edit → Review → Save pattern and two-column card layout. Actions, each a `checkPermission("guestStays")`-gated route:

| Action | Mechanics | Type |
|---|---|---|
| Populate missing Airbnb guest details | Simple form; server-side merge function only — never accepts a full-object client overwrite, same DEC-015 precedent as `Property.pricingNotes`; updates `fieldProvenance` | Recommendation |
| Correct guest information | Same merge-function pattern | Recommendation |
| Associate external reservation reference | Sets `externalReservationCode` manually (until P06 automates it) | Recommendation |
| Assign or reference smart-lock credentials | Writes only to `GuestStayAccessCredential` (separate table — never touched by the same route as guest-display fields) | Recommendation |
| Add personalized welcome message | Free-text field on `GuestStay.welcomeMessage` | Recommendation |
| Review synchronization status | Read-only: `lastSyncedFromSourceAt`, plus the **already-existing** per-property `ExternalCalendarSyncState` (feed health) | Recommendation |
| Resolve ambiguous or duplicate records | Sets `reservationStatus` from `needs_review` to `confirmed`/`cancelled`; a "merge" action soft-cancels the duplicate row and sets its `mergedIntoStayId` to the surviving stay's `id` — **never** a hard delete, consistent with `AvailabilityBlock`'s soft-cancel convention. **Always manual — never auto-merge** (§5.3, §12 item 12) | Recommendation |
| Mark actual check-in / check-out | Writes `actualCheckInAt`/`actualCheckOutAt` | Recommendation |

Every field renders with a small provenance indicator driven by `fieldProvenance`, distinguishing source-controlled (synced, read-only in the UI) from manually-maintained fields — the same visual distinction `GuestStayEditor` already needs for amendment eligibility, just reused for a different axis.

Manual enrichment remains available on this screen permanently, including after P06 ships (per the explicit requirement) — P06 only adds a second *writer* of the same merge functions, it never removes the admin path.

### 6.4 Phase 3 (P04) implementation notes (Dec 26, 2026, branch `feat/ugsr-phase-3-admin`, not yet merged)

Implemented substantially as recommended above, with these choices recorded (see
[DEC-045](../HIL_DECISIONS.md) addendum for the full writeup):

- **Resolution stickiness, fixing a real gap this phase found:** §5.3's "ambiguity flag is
  a one-way door" protection only covered the *duplicate* `needs_review` cause. An admin's
  resolution of an *owner-block* or *unclassified-summary* `needs_review` row had no such
  protection in the shipped Phase 2 code and would have been silently recomputed by the
  very next sync. Fixed by generalizing the same mechanism: a `reservationStatus` field
  now participates in `fieldProvenance` the same way a contact field does — an admin
  resolve or merge action sets `{ verified: true, ... }` on it, and
  `planGuestStayFromExternalEvent()` (`src/lib/guest-stay.ts`) now checks that lock before
  recomputing `reservationStatus`/`needsReviewReason` for an existing row. A genuinely new
  source fact (the event being removed) still wins, since that path is the separate
  `planGuestStayCancellationFromRemovedExternalEvent()`, untouched by this lock — "event
  removed → cancelled" stays correct.
- **Resolving `needs_review` is restricted to non-`hil` stays** — a HIL direct booking's
  status is derived fresh from `Booking.status` on every sync with no lock of its own;
  correcting it goes through the Bookings/amend screen instead.
- **Credential grace period: 2 hours** past the house's noon checkout instant — the spec
  above asked for "a short grace period" without naming one; a named constant
  (`CREDENTIAL_GRACE_PERIOD_HOURS`, `src/lib/guest-stay-admin.ts`), not inlined.
- **`credentialRef` validation rule**: reject if the whole value is digits-only, or if it
  contains the guest's own phone's last-4 digits as a standalone run; otherwise accept
  (bounded length, safe charset). Deliberately not a blanket "any 4+ digit run" rule, since
  that would also reject ordinary vendor reservation/credential ids with legitimate long
  digit runs — one of this section's own examples. The `"method:guest_phone_last4"`
  convention passes.
- **Manual stay default status: `confirmed`** — an overlap with an existing, non-cancelled,
  non-merged-away stay on the same property always forces `needs_review` instead, never an
  automatic merge.
- **Review follow-up fixes (Dec 26, 2026, applied directly with Owner authorization after
  Claude Code hit its spend limit):**
  - *Revival after removal:* the `reservationStatus` lock now records `resolvedStatus`
    (`confirmed`/`cancelled`). A locked row that is `cancelled` is kept cancelled on revival
    only if an admin explicitly cancelled it (resolve → cancelled, or a merge). A row
    cancelled by the system because its event was removed — even if an admin had earlier
    resolved it to `confirmed` — is restored on revival exactly as Phase 2 does.
  - *Detail occupancy* uses Manila "today" (`todayInManila()`), like the list.
  - *Merged-away stays* are read-only server-side: `updateDetails`, `welcomeMessage`,
    `actualTimes` and `resolve` return 400.
  - *Validation:* non-string text fields, non-string manual-stay dates, and non-string/non-null
    `welcomeMessage`/actual-time values return 400; `unverifyFields` is limited to the
    editable contact/code fields (never the `reservationStatus` lock or dates); a merge
    requires both stays on the same listing; `provider` is validated like a reference.
  - *`credentialRef`/`provider` rule tightened:* any standalone run of exactly 4 digits is
    rejected (e.g. `pin:1234`), even with no phone on file; 5+ digit runs inside vendor ids
    and `method:guest_phone_last4` remain allowed. The detail method label never displays
    digits (`method:guest_phone_last4` → "guest phone last four").
  - *Cancelled or merged-away stays* show their credential as `revoked` (computed on read).
  - *Actual check-in/out times* are displayed and parsed as Asia/Manila wall-clock time
    (zoned ISO strings are still accepted as absolute instants).
  - Tests: `src/lib/__tests__/guest-stays-review-fixes.test.ts`.
- **Merge never copies contact fields from the duplicate onto the survivor** — the "if
  safe" carve-out above was judged not safe to improvise (whose provenance would a copied
  field carry?); left to a manual edit on the survivor instead.
- A cancel-resolution or a merge both revoke the stay's active credential in the same
  database transaction as the status write.

---

## 7. Secure API contract

### 7.1 What's genuinely new here

No existing route in this repo does external-client authentication with revocable credentials — confirmed absent in §2.2. Everything in this section is **[Recommendation]**, designed to match the codebase's existing conventions (opaque bearer tokens, `checkPermission`-style server-side re-verification, DB-backed rate limiting) rather than introducing an unfamiliar pattern like OAuth.

### 7.2 Versioning

Path-based, two read endpoints:

- `GET /api/v1/guest-stays/by-property/{propertySlug}` — the current authorized stay for one booked listing.
- `GET /api/v1/guest-stays/by-house/{houseCode}` — the current authorized stay(s) for one physical house. `houseCode` is `B34` or `B38`. The house is resolved to its member listings through the existing `InventoryGroup`/`InventoryGroupMember` mapping (`src/lib/inventory-groups.ts`), using a fixed code-to-group mapping defined in code (B34 = `cozy-1-bedroom`, `spacious-2-bedroom`; B38 = the three Mickey configurations), because `InventoryGroup` has no house-code column.

**Authorization for both:** the server intersects the requested listing(s) with the client's `ApiClientProperty` scope. `by-property` returns `403 FORBIDDEN_PROPERTY` if the listing is outside the scope. `by-house` returns only stays on member listings the client is scoped to, and returns `403 FORBIDDEN_PROPERTY` if the client is scoped to none of that house's listings. A client scoped to B34 can never read B38 data, and vice versa. An unknown house code gets the same `403 FORBIDDEN_PROPERTY` shape, so codes can't be enumerated.

This is the first versioned API surface in the repo — flagged explicitly so the Owner/engineering confirm that's acceptable before it ships.

### 7.3 Authentication and authorization

- New `ApiClient` model (§3.2): `hashedSecret = sha256(secret + secretSalt)`, with a per-client `secretSalt`. A high-entropy random secret doesn't need a slow hash (unlike `AdminUser.password`, which is bcrypt because a human-chosen password is low-entropy); this matches the existing `hashIp()` precedent of hashing a value that doesn't need brute-force resistance beyond basic storage hygiene.
- **Token format and lookup:** the bearer token is `hil_live_<clientKey>.<secret>` (use a distinct prefix such as `hil_test_` for non-production clients). `<clientKey>` is the random, non-secret, unique `ApiClient.clientKey`, so the server finds the one candidate row with a single indexed lookup (O(1)). It then computes `sha256(secret + secretSalt)` and compares it with `hashedSecret` using a constant-time comparison (`crypto.timingSafeEqual`). A per-client salt rules out looking the row up by hash, which is why the token carries the lookup key. `<clientKey>` identifies the row but grants nothing on its own.
- Caller sends `Authorization: Bearer <token>`. Unknown `clientKey`, bad secret, malformed token and revoked client all return the same `401 UNAUTHORIZED` response.
- **Property-scoped authorization** via the explicit `ApiClientProperty` join table (§3.2) — not the loose `propertyIds` JSON-array convention `DiscountCode`/`QuickReply` use, because this is a security boundary, not display scoping.
- **Revocable:** `ApiClient.revokedAt` checked on every call — same shape as `Booking.optedOutAt`/token-expiry fields elsewhere.
- Every property-scoped query is filtered server-side by the authenticated client's actual scope — a client-supplied property identifier alone is never trusted, mirroring `checkPermission`'s "re-fetch fresh from DB, never trust the JWT" principle.

### 7.4 Minimal response payload (guest-display default)

```jsonc
// GET /api/v1/guest-stays/by-property/spacious-2-bedroom  (synthetic example)
{
  "propertyId": "spacious-2-bedroom",
  "occupancyStatus": "in_house",        // vacant | arriving_today | in_house | departing_today | maintenance
  "guest": {
    "firstName": "Guest A"               // synthetic placeholder — never a real guest name in docs/fixtures
  },
  "checkOutDate": "2026-12-28",
  "asOf": "2026-12-26T09:00:00+08:00"
}
```

Explicitly **excluded by default**, per the hard requirement: last name, phone, email, financial data, admin notes, lock PINs/credential references. A `needs_review` stay is **never** surfaced as "authorized" — it reports as `vacant` from the external consumer's point of view, satisfying "the API must never expose an ambiguous or unverified reservation as authorized."

```jsonc
// GET /api/v1/guest-stays/by-house/B38  (synthetic example)
// Returns one entry per member listing the client is scoped to.
{
  "houseCode": "B38",
  "listings": [
    { "propertyId": "mickey-in-lipa--family-staycation--sleeps-7", "occupancyStatus": "vacant" },
    { "propertyId": "mickey-in-lipa--family-house--sleeps-11", "occupancyStatus": "in_house",
      "guest": { "firstName": "Guest A" }, "checkOutDate": "2026-12-28" },
    { "propertyId": "mickey-in-lipa--full-family-house--sleeps-15", "occupancyStatus": "vacant" }
  ],
  "asOf": "2026-12-26T09:00:00+08:00"
}
```

The same exclusions apply to the house response: no last name, phone, email, financial data, admin data, or lock PINs/credential references.

### 7.5 Vacant / maintenance states

Reuses the **existing** `AvailabilityBlock.reason` enum (`maintenance | owner_use | repair | deep_cleaning | pest_control | temporary_hold | personal_reservation | other | inventory_group`, `prisma/schema.prisma:346`) to distinguish `maintenance` from `vacant` — no new enum invented.

### 7.6 Freshness, rate limiting, audit

- Response carries `asOf`; `Cache-Control: private, no-store` (occupancy state is access-sensitive, unlike `properties.json`'s hour-long public CDN cache).
- `ApiAccessLog` stores only `ipHash`, a salted SHA-256 of the client IP (same posture as `hashIp()` in `src/lib/haven/rate-limit.ts`); the raw IP is never stored.
- Rate limiting and audit share one new `ApiAccessLog` table (§3.2) — doubling as both, mirroring `HavenChatUsage`'s own documented dual purpose ("a plain row count is therefore also the message count the rate limiter checks").
- Error shape: `{ "error": "...", "code": "UNAUTHORIZED" | "FORBIDDEN_PROPERTY" | "RATE_LIMITED" | "NOT_FOUND" }` — extends the existing `permissionDenied()`-style `{error}` shape with a stable machine-parseable `code`, since an external hardware consumer (unlike a human admin) needs one.

### 7.7 Documentation

A follow-up implementation PR should ship an OpenAPI/Markdown doc alongside the route, with synthetic example requests/responses only (as above) — never a real client secret or real guest data.

### 7.8 Admin side: issuing and revoking `ApiClient` credentials

The external API is only as secure as the process for minting its credentials, which is an admin-facing concern, not a public one. **[Recommendation]** A small admin screen (`/admin/guest-stays/api-clients`, `checkPermission("guestStays")`, reusing the existing table-list pattern) lets an admin:

- **Create a client:** name + select one or more properties (writes `ApiClientProperty` rows) → server generates a high-entropy random secret, returns it **once** in the response body (never persisted or logged in plaintext, never retrievable again — same "shown once" convention a password-reset flow would use, though no existing HIL route does this today since `AdminUser` passwords are set by the admin, not generated). `AdminLog` entry: `module: "guestStays"`, `action: "Created API client {name}"`.
- **Revoke a client:** sets `revokedAt`; takes effect on the client's very next call (no cache of "is this client valid" anywhere — every request re-checks the DB row, mirroring `checkPermission()`'s own "never trust a cached claim" principle). `AdminLog` entry recorded.
- **View a client's recent access log:** read-only tail of its `ApiAccessLog` rows (clientId, property, outcome, timestamp) — gives the Owner/admin visibility into which external systems are actually calling, and lets an unexpected `forbidden_property` spike be noticed quickly.

There is deliberately no "edit a client's scope in place" action at MVP beyond add/revoke — narrowing or widening a client's property scope is a revoke-and-recreate, which keeps the authorization model simple to reason about for a first release. Revisit only if real usage shows that's too blunt.

### 7.9 Synthetic example — denied and rate-limited cases

```jsonc
// Wrong property scope
// GET /api/v1/guest-stays/by-property/cozy-1-bedroom with a token scoped only to spacious-2-bedroom
// → 403
{ "error": "This client is not authorized for this property.", "code": "FORBIDDEN_PROPERTY" }

// Revoked client
// → 401
{ "error": "This client's credentials have been revoked.", "code": "UNAUTHORIZED" }

// Rate limited
// → 429
{ "error": "Too many requests.", "code": "RATE_LIMITED" }
```

No response in any of these cases distinguishes "property doesn't exist" from "property exists but you're not scoped to it" beyond the generic `FORBIDDEN_PROPERTY` code — returning a different shape for an unscoped-but-real property would let a client enumerate valid property slugs it has no access to, a minor but avoidable information leak.

### 7.10 Phase 4 (P05) implementation notes (Dec 26, 2026, branch `feat/ugsr-phase-4-api`, not yet merged) — MVP complete

Implemented substantially as recommended above (§7), with these choices recorded (see
[DEC-046](../HIL_DECISIONS.md) for the full writeup):

- **Deliberate deviation from this section's own §7.9 example:** the revoked-client 401
  shown above ("This client's credentials have been revoked.") was hardened, per this
  phase's task authorization, into the exact same `{ "error": "Unauthorized.", "code":
  "UNAUTHORIZED" }` body used for every other auth failure — missing header, malformed
  token, wrong-environment prefix, unknown `clientKey`, and wrong secret. Nothing in the
  response may ever reveal that a *specific* client was revoked, only that the request was
  unauthorized. Treat the uniform body as the authoritative contract; §7.9's differentiated
  revoked-client example above is historical only.
- **Token verification environment binding:** `activeApiTokenPrefix()`
  (`src/lib/guest-stay-api.ts`) checks `VERCEL_ENV === "production"` alone whenever
  `VERCEL_ENV` is set, falling back to `NODE_ENV === "production"` only when `VERCEL_ENV`
  is unset — Next.js sets `NODE_ENV=production` for every Vercel build including Preview
  (`dev.haveninlipa.com`), so treating either as sufficient would wrongly mint/accept
  `hil_live_` on Preview. It is used both to mint and to verify — a `hil_test_` token
  issued against dev/preview never verifies if the environment later reports as
  production, and vice versa. This is the "accept the active environment's prefix"
  reading of §7.3, not "accept either prefix everywhere."
- **Occupancy resolution reuses `computeOccupancyStatus` (`src/lib/guest-stay.ts`)
  unchanged** — `resolvePropertyOccupancy()` queries only `GuestStay` rows with
  `reservationStatus: "confirmed", mergedIntoStayId: null` for the property, so a
  `needs_review`/`cancelled`/merged-away stay can reach `computeOccupancyStatus` only if a
  future query change accidentally loosens that filter — covered by a defense-in-depth
  unit test that feeds such a row in directly and asserts `vacant`.
- **Maintenance-block reason mapping is a fixed subset, not the whole `AvailabilityBlock`
  reason family**: `maintenance | repair | deep_cleaning | pest_control` → `maintenance`;
  `owner_use | temporary_hold | personal_reservation | other | inventory_group` →
  `vacant`. The spec's §7.5 cross-reference to the reason enum didn't resolve which
  reasons map to which API status; this PR's reading is that only the reasons meaning "the
  property is physically out of service" belong in `maintenance ` — an owner using their
  own property isn't a maintenance condition from an external consumer's point of view,
  and the API has no third status for it.
- **IP hashing is reused, not reimplemented**: `getApiRequestIpHash()` calls `hashIp()`/
  `getClientIp()` directly from `src/lib/haven/rate-limit.ts` rather than adding a second
  salt/env var — one salted-SHA-256 posture for the whole repo.
- **Rate-limit constants**: `API_RATE_LIMIT_PER_CLIENT_PER_MINUTE = 60`,
  `API_RATE_LIMIT_PER_IP_PER_MINUTE = 30`, both over a rolling 60-second window counted
  against `ApiAccessLog` rows — named constants in `src/lib/guest-stay-api.ts`, not
  inlined. The per-client budget applies once a request authenticates; the per-IP budget
  applies only to calls that never resolved to a valid client, so a legitimate client
  polling above 30/min but under 60/min is never wrongly throttled by the IP-based guard.
- **One additive migration**: `prisma/migrations/20261226140000_add_guest_stay_api_clients/`
  — `ApiClient`, `ApiClientProperty`, `ApiAccessLog` only, zero changes to any existing
  table. **Not applied to any database by this PR** (DEC-026).
- §12 item 4 (privacy-policy disclosure of Airbnb-sourced guest data) remains **not done**
  and is still required before Phases 2–4 reach production — unchanged from every prior
  phase's addendum.

---

## 8. Future Airbnb email enrichment design (P06 — post-MVP)

### 8.1 What's missing before this can be built

**No Airbnb reservation notification email of any kind — new, modified, or cancelled — exists anywhere in this repo.** This entire section is **[Recommendation]** pending the Owner forwarding real examples. Do not write the extraction parser (step 3 below) against assumed HTML structure; Airbnb's email templates are undocumented here and have historically changed over time industry-wide.

### 8.2 Reuse vs. new

| Piece | Reuse or new | Rationale |
|---|---|---|
| IMAP connection (`getImapClient()`) | **Reuse** (`src/lib/imap.ts`) | Same vendor (Hostinger), same low-level client |
| Mailbox watermark | **Reuse the pattern, new row** — a dedicated mailbox (e.g. a reservations-only alias) gets its own `EmailPollState` row (`mailbox` is already the unique partition key) | Keeps Airbnb notification parsing fully separate from the guest-reply-threading pipeline's matching logic, which has the wrong shape for structured extraction |
| Matching/classification logic | **New module** (`src/lib/airbnb-email-enrichment.ts`), not `emailReply.ts` | `emailReply.ts`'s 3-tier strategy threads *replies to HIL's own outbound messages*; an Airbnb notification is a *new, unthreaded* email from a different sender shape entirely |
| Cron trigger | **New route**, same `Bearer $CRON_SECRET` auth pattern as every existing cron route | Independent polling cadence from `poll-email-replies` |
| Dedup | **New table**, same precedent as `GuestMessage.messageId` uniqueness | `ProcessedAirbnbEmail.messageId @unique` |

### 8.3 The 8-step process

1. **Receive** — dedicated forwarding mailbox, polled via the reused IMAP client.
2. **Validate and classify** — these emails arrive **forwarded**, so the visible envelope and headers belong to the forwarding hop, and the original Airbnb `From:` cannot be assumed to survive unchanged. Validation therefore checks the forwarding chain, not just `From:`:
   - the message was delivered to the dedicated HIL mailbox by an **authorized forwarder**, checked against a strict allowlist of forwarding mailboxes/addresses (the `From:` of the forwarder and/or the `Return-Path` of the forwarding hop);
   - `Authentication-Results` added by the receiving mail server shows SPF/DKIM/DMARC **pass for the forwarding hop**;
   - where preserved, the original Airbnb sender (`From:`, and the `DKIM-Signature d=` domain if present) matches Airbnb's notification domain; forwarded messages may carry the original as an attachment or inline block, so the parser must locate the original message;
   - anything that fails these checks, or comes from an unknown forwarder, is stored for manual review and never auto-processed.

   This is the same defense-in-depth posture already used for inbound SMS (`src/app/api/sms/inbound/route.ts` checks a shared secret *and* Twilio's signature). Classify into `new_reservation | modification | cancellation | unknown`. The exact header layout must be confirmed from the real forwarded samples (§8.1).
3. **Extract structured reservation and guest data** — **blocked on real sample emails** (§8.1); not designed further here.
4. **Match to an existing `GuestStay`** — primary key: the reservation code if the email contains one (plausible, since iCal never does); fallback to the same property+overlapping-dates heuristic as §5.3, with the same `needs_review` safety net.
5. **Enrich by source precedence** — a field whose `fieldProvenance` entry has `verified: true` is never downgraded or overwritten by an email-extracted value; a conflict is flagged for manual review. Email generally outranks a bare iCal placeholder.
6. **Flag ambiguous matches/conflicts** — `reservationStatus = needs_review` + `needsReviewReason` describing the conflict (e.g. "email guest count disagrees with existing record").
7. **Prevent duplicate processing** — `ProcessedAirbnbEmail.messageId` unique index, same precedent as `GuestMessage.messageId`.
8. **Audit trail** — `AdminLog` entries with `module: "guestStays"`, `actorRole: "system"` (a new 4th value for automation-authored entries — a minimal extension of the existing `admin | manager | guest` set, consistent with how `booking_flow` entries already stretch `actorRole: "guest"` for non-admin actors).

### 8.4 Out-of-order events and hard limits

- **Out-of-order support:** an Airbnb notification email can arrive before iCal sync notices the corresponding calendar event, or vice versa. If step 4 finds no existing `GuestStay`, it creates a new provisional one in `needs_review` rather than failing — to be reconciled with the iCal-derived row once it appears, through the same manual duplicate-resolution action in §6. This is flagged as the trickiest edge case and is **deliberately deferred** to detailed design with the Owner once real email samples exist, not solved definitively in this document.
- **No scraping, no automated Airbnb login, no private API** — satisfied by construction: this design is forward-only (mailbox + IMAP), never a browser automation or reverse-engineered endpoint.
- Manual enrichment (§6) remains the permanent fallback after this ships, unchanged.

### 8.5 Phase 5 (P06) implementation notes (Dec 26, 2026, branch `feat/ugsr-phase-5-email-enrichment`, not yet merged)

The §8.1 blocker is cleared — the Owner authorized Phase 5 the same day (7:18 PM CT, "Start
it right away") against real observed Airbnb confirmation/alteration/cancellation/reminder
emails. Implemented substantially as recommended above, with these choices recorded (see
[DEC-049](../HIL_DECISIONS.md) for the full writeup):

- **Initial mailbox is Cedric's own Titan `INBOX/Airbnb/Reservation` folder, read-only,
  direct mode** — not yet a dedicated forwarding mailbox. Every connection parameter (host,
  port, user, password, folder, mode, forwarder allowlist, lookback, max messages) is a
  Vercel env var (`AIRBNB_SYNC_IMAP_*`, `AIRBNB_SYNC_MODE`, `AIRBNB_SYNC_ALLOWED_FORWARDERS`
  — see DEC-049's full list), so the later switch to a dedicated forwarding mailbox is an
  env-var change with zero code changes, exactly as this section originally called for.
- **Real header shape required a documented authenticity-aggregation choice.** Titan splits
  `Authentication-Results` across two headers for the same hop (one carries only `dmarc=`,
  the other only `dkim=`), and `spf=` is frequently absent from both (a separate
  `Received-SPF:` header carries it instead). `src/lib/airbnb-email-auth.ts` aggregates
  across every `Authentication-Results` header present rather than restricting to a single
  "topmost" one, since reliably identifying which header belongs to the real receiving MTA
  in general needs foreknowledge of its authserv-id — see the file's own header comment for
  the full reasoning and the narrow case this leaves open.
- **Real body structure required a documented date-inference rule.** A reminder's
  Check-in/Checkout line frequently omits the year (e.g. "Mon, Dec 28"). Rather than a
  forward-only "nearest future year" guess, the shipped rule picks whichever of the email's
  own year ± 1 lands closest in absolute time to the email's own send date — handling a
  December/January boundary correctly in either direction without a separate special case.
- **The out-of-order problem this section flagged as "deliberately deferred" turned out to
  need no new mechanism at all.** Rather than Phase 5 inventing its own provisional-row/
  reconciliation logic for the email-before-iCal direction, the EXISTING Phase 2 overlap-
  ambiguity check (`reconcileGuestStaysFromExternalEvents`, unchanged) already flags the
  second (iCal) row `needs_review` once it notices the first (email-created) unlinked row
  overlapping its dates — converging through the EXISTING Phase 3 admin-merge action. Phase
  5 only had to make sure its own email-created row looks exactly like any other unlinked
  `sourceChannel: "airbnb"` row to that existing check, which it already does by
  construction (same table, same conventions). The iCal-before-email direction is simpler
  still: the email just matches the already-linked row by its iCal-captured reservation code
  and enriches it in place.
- **Precedence/ordering reuses `fieldProvenance`, including for information this spec didn't
  originally model.** A field whose provenance is `verified: true` is never overwritten by
  an email value (the exact Phase 1/2 mechanism, reused unmodified). For a NEW problem this
  spec didn't anticipate — an older email processed after a newer one already updated the
  same stay — Phase 5 adds an untyped `__airbnbEmail: { lastMessageDate }` sidecar INSIDE the
  same `fieldProvenance` JSON blob rather than a new schema column, since
  `parseFieldProvenance`/`serializeFieldProvenance` already round-trip unknown keys
  unchanged. Cancellation is intentionally exempt from this ordering guard — it's a one-way
  terminal state, applied unconditionally except for an admin `reservationStatus` lock.
- **One additive migration**: `prisma/migrations/20261226150000_add_processed_airbnb_email/`
  — `ProcessedAirbnbEmail` only, zero changes to any existing table. **Not applied to any
  database by this PR** (DEC-026). Deviates from this document's own §3.2 model sketch in
  one way: `messageId`'s unique index covers only a 768-character prefix of its full
  `VARCHAR(998)` column, the same InnoDB-key-length-cap gotcha already documented for
  `GuestMessage.messageId` — see DEC-049 for the full reasoning. Also adds a small `outcome`
  column beyond the sketch, for audit/response-aggregation convenience.
- §12 item 4 (privacy-policy disclosure of Airbnb-sourced guest data, DEC-047) already
  covers this phase's behavior — its wording was written to match what UGSR actually does,
  which this phase extends from manual-only to also-automated enrichment; no further
  privacy-policy change was needed.
- The cron (`GET /api/cron/sync-airbnb-emails`) is **not scheduled by this PR** — not added
  to `vercel.json`'s `crons` or a GitHub Actions workflow. Enabling a schedule is a later
  Owner decision. **Update (2026-12-26):** the Owner made that decision — it was scheduled
  in `vercel.json` at `*/15 * * * *` (`chore/schedule-airbnb-email-sync-cron`). **Update
  (2027-01-01, [DEC-054](../HIL_DECISIONS.md)):** the Owner changed the schedule to once
  daily at 6:00 AM Philippines time (`0 22 * * *` UTC).

**Review-fix pass (same day, before merge) — see DEC-049's addendum for the full list.** The
"aggregates across every `Authentication-Results` header" bullet above is superseded: only
the topmost CONTIGUOUS run of headers sharing the first header's authserv-id is consulted
now (Titan's real split pair is still aggregated together; a forged header further down under
a different authserv-id is not). Also fixed: date-fallback matching is exact-dates-only and
now considers iCal-linked rows too, plus a new conflicting-code guard; ambiguity-flagging
skips cancelled/admin-locked rows and never clobbers a prior one-way-door reason;
verified-field conflicts are now recorded `needs_review` instead of silently dropped;
`dataCompletenessStatus` reads the row's real stored phone/email instead of a hardcoded null;
malformed `fieldProvenance` JSON no longer crashes a run; alteration-applied emails recover
their listing via a body-line scan when the usual anchor is absent; and the cron's 500 path no
longer echoes `err.message` (which could carry host/credential text).

**Real-body parser bug found and fixed (Admin Reports — Payroll follow-up, DEC-051, Jan
2027).** Running the shipped parser against real Nov/Dec 2026 Airbnb confirmation emails
(while investigating missing caretaker-payroll rows) found that `extractCheckInCheckOutDates`
and `extractGuestCountFromBody` (`src/lib/airbnb-email.ts`) read the value line at a fixed
offset (`lines[idx + 1]`, immediately after the `Check-in Checkout`/`GUESTS` header) — but
some real bodies carry a blank line between the header and its value, which made both
extractors return null/null for every affected email. **Fixed**: both now scan forward past
blank lines to the next non-blank line (`nextNonBlankLineIndex`); a header immediately
followed by its value (no blank line) behaves exactly as before. A `new_reservation`/
`reminder` classification with no existing match still **creates** a `confirmed` GuestStay
row even when dates come back null — it is never skipped or flagged — so a parser miss like
this silently produces a real registry row that payroll's `checkInDate`/`checkOutDate`-not-
null eligibility check then excludes from every run, with no error anywhere. DEC-051 also
added a `__payroll` provenance sidecar (booked-on date, listing title) consumed only by the
Payroll report — see `docs/claude/HIL_FEAT_Admin_Payroll_Report.md` §2/§9/§10 — using the
same "unknown sidecar key survives a provenance re-serialize" mechanism as `__airbnbEmail`
above; this registry's own sync/admin/email-match logic does not read it.

**Automatic guest-name/guest-count backfill on the same cron (DEC-053, Jan 2027).** The Owner
found an upcoming Airbnb stay with no guest name at all — its confirmation email arrived
before the 30-day lookback this cron has always used, so the regular poll will never revisit
it, and the Owner's requirement was that the fix run with no further console script.
`GET /api/cron/sync-airbnb-emails` now also runs `runAirbnbNameBackfillPass()`
(`src/lib/airbnb-email-sync.ts`) immediately after its regular poll, in its own try/catch
with its own time budget (`NAME_BACKFILL_DEADLINE_MS`, 55s from request start) so a failure
in either pass can never affect the other's result and neither can blow through the 60s
`maxDuration`. Pure selection/matching rules live in a new `src/lib/airbnb-name-backfill.ts`:
selects every non-merged, non-cancelled, name-less Airbnb row with a reservation code
(every upcoming/current stay uncapped, plus up to a 25-row budget of stays that ended in the
last 14 days), then tries a cheap DB-only shortcut (a `ProcessedAirbnbEmail.rawExtract` scan
for an already-recorded trusted email carrying the same code) before falling back to a new
`searchAirbnbReservationEmailsByCodes()` (`src/lib/airbnb-email-imap.ts`) — one read-only
connection for the whole batch, one `SEARCH BODY <code>` per remaining candidate, explicitly
WITHOUT the regular poll's `since` filter and WITHOUT consulting `ProcessedAirbnbEmail`'s
dedupe (an already-processed Message-ID must never block this targeted, code-specific
re-read). A found message is used only when its own extracted code EXACTLY matches the
candidate's stored code (no date-fallback — every candidate here already has a code, so a
date match would only risk landing an unrelated reservation's name on the row) and only after
the same sender-authenticity check (`evaluateAirbnbEmailAuthenticity`) as the regular sync.
Deliberately narrower than the regular email-sync write path: fills ONLY a blank name pair
and, incidentally from the same matched email, a blank `guestCount` — never creates or
cancels a stay, never touches dates or `reservationStatus`, never overwrites a non-blank
value, and never writes to `ProcessedAirbnbEmail` (keeping this pass one-way and disjoint
from the regular pipeline's own dedupe state). See DEC-053 for the full decision record,
including the write-ordering bug this same session found and fixed in the payroll backfill
(DEC-052)'s normalize pass.

**Provider-neutral inbound webhook (DEC-055, Jan 2027).** The Owner approved forwarding
Airbnb reservation emails from his Titan mailbox to a dedicated inbound address so the
registry updates as reservations arrive, instead of waiting for the daily cron — which stays
unchanged as the backup path (DEC-054). The inbound PROVIDER (Resend inbound, Postmark
inbound, Cloudflare Email Worker) is not yet chosen, so only the provider-neutral receiving
endpoint was built: `POST /api/webhooks/airbnb-email` accepts raw MIME or JSON (`{ raw:
base64 }` or structured fields), parsed by a new `src/lib/airbnb-webhook-adapter.ts`, and
reuses `processAirbnbSyncMessage` unchanged for every write. Two NEW, separate security
layers: a fail-closed gateway secret (`AIRBNB_INBOUND_WEBHOOK_SECRET`, Bearer or HMAC with a
replay-bounding timestamp — `src/lib/airbnb-webhook-auth.ts`) authenticates the HTTP caller,
and a from-scratch cryptographic DKIM verifier (`src/lib/airbnb-webhook-dkim.ts`, RFC 6376,
Node's built-in `crypto`/`dns` only) authenticates the email CONTENT against Airbnb's own
DNS-published key — deliberately NOT the existing header-trust logic in
`airbnb-email-auth.ts`, which is only safe for the IMAP cron because those headers are added
by Cedric's own mailbox provider, a hop this webhook has no equivalent of. A message with no
raw MIME (structured-JSON-only) can never be cryptographically verified and is always
`untrusted_source` — the documented gap to close once a provider guaranteeing byte-exact raw
MIME delivery is chosen. Idempotency/duplicate-prevention needed NO new mechanism: the
existing `ProcessedAirbnbEmail.messageId` dedupe and the existing match-by-
`externalReservationCode` logic in `airbnb-email-match.ts` together already guarantee one
`GuestStay` per reservation regardless of how many times, or under how many different
Message-IDs, it arrives — proven by a new test driving `processAirbnbSyncMessage` twice with
different Message-IDs for the same code. **Same-day review fixes (Jan 2027):** an untrusted
webhook delivery no longer persists under the real Message-ID (so it can never block the
genuine email's later arrival via the cron or a verified retry); transient DNS failures
during DKIM verification now return `503` without recording anything instead of being
misclassified as untrusted; the adapter now offers both the outer message and an attached
original as DKIM candidates and processes whichever one's bytes actually verified; the DKIM
verifier now covers all four canonicalization combinations, rejects duplicate
From/Subject/Message-ID/Date headers, and requires `From:` to be an Airbnb domain aligned
with the signature's `d=`; Bearer auth is checked before any body read and HMAC auth streams
with a bounded size cap; structured-JSON fields of the wrong type return `400` instead of
throwing. See DEC-055 (including its "Review fixes" addendum) for the full decision record.

**Resend adapter (DEC-055 addendum, same day).** The Owner chose **Resend inbound** as the
provider, clearing the "not yet chosen" gap above. Domain `in.haveninlipa.com` is configured
in Resend for receiving only; a Resend webhook for `email.received` POSTs to the SAME route,
`https://haveninlipa.com/api/webhooks/airbnb-email`. Resend's `email.received` event carries
METADATA ONLY (`email_id`/`from`/`to`/`subject`/`message_id`) — never the message bytes, so a
new `src/lib/airbnb-resend-adapter.ts` fetches the original separately: `GET /emails/
receiving/{email_id}` (via the installed `resend` 6.9.3 SDK) returns a short-lived signed
`raw.download_url`, downloaded (`https:` only, streamed with a 4 MiB cap) to get the
byte-exact raw MIME — never the API response's own parsed `html`/`text`/`headers` — which
then flows through the EXACT SAME `parseAirbnbWebhookBody`/DKIM/`processAirbnbSyncMessage`
pipeline as any other raw-MIME delivery. Detected ahead of the generic path (any
`svix-id`/`svix-timestamp`/`svix-signature` header routes to this branch — Resend signs every
webhook with Svix) and authenticated by its OWN two-step fail-closed check, never sharing a
credential with the generic path: `AIRBNB_RESEND_WEBHOOK_SECRET` (Svix signature over the
exact raw request body, verified using `svix`'s `Webhook` class directly — a direct dependency
of the installed `resend` package, not a new one — rather than constructing a `Resend` client
merely to verify a signature, since that verification must succeed/fail independent of
whether the API key below is even configured; unset → `503`, invalid/missing/stale → `401`)
THEN, only once a verified event's type is confirmed `email.received`, `AIRBNB_RESEND_API_KEY`
(unset → `503`). Every other verified Resend event type (e.g. a sending-side event on an
account that also sends mail) is `200 { outcome: "ignored" }`, no write. A permanent `404`
(from either the Resend API or the download URL) is `200` ignored, nothing written; an
oversized download is `413`; anything else transient (network/`429`/5xx/missing or
non-`https` download URL) is `502`, nothing written, so Resend's own retry logic gets another
chance. Idempotency needed no new mechanism — the fetched raw MIME reaches the same
`ProcessedAirbnbEmail.messageId` dedupe and `externalReservationCode` matching as every other
delivery shape. No PII in logs, plus a `provider: "resend" | "generic"` log-only label (never
in the response body). **New env vars the Owner must add in Vercel** (no value recorded
anywhere in this repo): `AIRBNB_RESEND_WEBHOOK_SECRET`, `AIRBNB_RESEND_API_KEY` —
`AIRBNB_INBOUND_WEBHOOK_SECRET` (generic path) is unaffected and never interchangeable with
either. No migration, no schema change, no database/mailbox connection, no call to the real
Resend API made by this work (tests mock `fetch` and the `resend` SDK). See DEC-055's own
"Resend adapter addendum" for the full decision record.

**Resend and the generic inbound endpoint retired in favor of a Hostinger mailbox webhook
(DEC-055, second Jan 2 addendum, 2027-01-02).** The two paragraphs above are left as the
historical record of what was built and why, but they no longer describe the current
system. Since the Resend adapter paragraph above shipped, a separate session added a
DEDICATED Hostinger Email mailbox-webhook route, `POST /api/webhooks/airbnb-email/hostinger`
(`src/lib/airbnb-hostinger-adapter.ts`) — not documented in this file when it landed; see
DEC-055's Hostinger addendum and the "Inbound Webhooks" section of
[HIL Website Technical Specification.md](../HIL%20Website%20Technical%20Specification.md)
for its full design. Once that route was live and receiving real Airbnb mail, the Owner
retired the Resend inbound setup described above (its `in.haveninlipa.com` domain, Resend
webhook, API key, and DNS records, removed outside this repo) and the provider-neutral
generic route/branch this section originally built (`POST /api/webhooks/airbnb-email`'s
generic + Resend branches never reached a reliably working forwarding setup, and the
Hostinger webhook fully replaced their purpose). Removed from this repo:
`src/app/api/webhooks/airbnb-email/route.ts` and its test, `src/lib/airbnb-resend-adapter.ts`
and its test, the `resend` dependency (`svix` was only ever a transitive dependency of
`resend`, never a direct one), and the `AIRBNB_RESEND_API_KEY`/
`AIRBNB_RESEND_WEBHOOK_SECRET`/`AIRBNB_INBOUND_WEBHOOK_SECRET` env vars. `src/lib/
airbnb-webhook-auth.ts` was trimmed to keep only `evaluateInboundEmailAuthenticity`/
`EmailAuthenticityVerdict` (the DKIM content-authenticity check, still the Hostinger route's
sole remaining consumer of this module) — the gateway-secret Bearer/HMAC functions it also
held existed only for the now-deleted generic route and are gone. Every other shared module
(`airbnb-webhook-adapter.ts`'s parsing, `airbnb-webhook-dkim.ts` including the real-signature
regression fixture, `airbnb-webhook-respond.ts`'s shared DKIM-check → `processAirbnbSyncMessage`
→ no-PII-response tail) and the Hostinger route's own URL/auth/behavior/env vars are
unchanged. The daily IMAP cron (DEC-054) remains the unchanged backup path. No migration, no
schema change, no database/mailbox connection, no call to any real provider API.

---

## 9. Security and privacy requirements

| Requirement | Design | Type |
|---|---|---|
| RA 10173 (Data Privacy Act) compliance | **Gap identified:** `src/app/privacy/page.tsx` discloses data HIL collects *directly from guests*; it says nothing about guest data HIL *receives about a guest from Airbnb*. **Recommendation:** a privacy-policy update (new `DEC-0NN` + a §2/§6 edit) disclosing that Airbnb reservation data is synchronized into HIL's systems for operational purposes (access/welcome messaging) is needed before P03 ships to production — see §12 item 4. **Implemented (2026-12-26, DEC-047):** `/privacy` §2/§6 disclosure added on `content/privacy-airbnb-sync-disclosure`, targeting `dev`; reaches production only with the next `dev → main` release | Verified gap + Recommendation |
| Data minimization | The default external API payload (§7.4) is deliberately the smallest set that satisfies "is this property currently occupied, by whom, until when" — no phone/email/financial/admin data ever leaves the registry through that surface | Recommendation |
| Role-based access control | New `AdminPermission.guestStays` module, `checkPermission()`-gated, same convention as every other admin module | Recommendation |
| Secure handling of guest PII | **Open tension, flagged for the Owner (§12 item 3):** every existing retention job in this repo (`HavenChatTranscript`, `HavenChatUsage`, `CheckoutAttempt`) is a **hard delete** on a rolling window; but `Booking` itself is **never purged** anywhere in this codebase, and `GuestStay` is foundationally linked to that same financial/legal record. Recommending outright deletion of `GuestStay` PII would orphan audit/dispute history the same way deleting `Booking` would. **Recommendation:** anonymize (null out `guestPhone`/`guestEmail`/name fields) rather than delete the row, on a retention window the Owner sets (proposed default: 180 days post-checkout) — a new pattern for this codebase, not a precedent extension | Verified gap + Recommendation |
| Encryption of sensitive access credentials | **Owner decision (Dec 26, 2026): reference-only.** `GuestStayAccessCredential.credentialRef` holds only an opaque reference into an external lock-management vendor, never a PIN. If HIL ever becomes the PIN custodian, encryption at rest is required and §12 item 1 must be revisited. See §9.2 for the current phone-derived code practice | Approved decision |
| Credential expiration and revocation | `GuestStayAccessCredential.revokedAt`; **[Recommendation]** auto-expire tied to `checkOutDate` plus a short grace period | Recommendation |
| Secure API authentication | §7.3 | Recommendation |
| Data retention | See "Secure handling of guest PII" row above; `ApiAccessLog`/audit rows follow the existing hard-delete-on-window convention (lower sensitivity, high volume) | Recommendation |
| Audit logging | `AdminLog` (admin actions) + new `ApiAccessLog` (API calls) — kept as two tables because their retention/volume characteristics differ (every API poll vs. occasional human action), not because of a technical blocker | Recommendation |
| Email authenticity / untrusted content handling | §8.3 step 2 — forwarded-email checks: authorized-forwarder allowlist, `Authentication-Results` SPF/DKIM/DMARC on the forwarding hop, original Airbnb sender where preserved; never trust `From:` alone | Recommendation |
| Development/production environment isolation | **No new mechanism needed** — new tables ship through the existing operator-applied migration process (DEC-026, `HIL_MIGRATION_RUNBOOK.md`), same dev/production DB separation as every other feature (DEC-013). **New convention recommended:** `GuestStay` dev-environment rows must use synthetic guest data — never copy production guest PII into dev for testing, flagged explicitly because this feature handles more operationally sensitive real-time guest/lock data than prior features | Verified precedent + Recommendation |
| Never expose real guest PII/access codes in fixtures, logs, or demos | This document itself follows that rule (synthetic "Guest A", placeholder codes only); the implementation must carry the same rule into test fixtures | Recommendation |

### 9.1 RA 10173 principle mapping

The Data Privacy Act of 2012 is built around three core principles (transparency, legitimate purpose, proportionality) plus specific obligations for sensitive personal information. Mapping each to a concrete design element, rather than treating "RA 10173 compliance" as one undifferentiated checkbox:

| RA 10173 principle | How UGSR addresses it | Type |
|---|---|---|
| **Transparency** — the data subject must be able to know what's collected and why | §9's privacy-policy-update recommendation (item 4, §12) — a guest booking through Airbnb currently has no way to know HIL's own systems will also hold a record of their stay. **Implemented (2026-12-26, DEC-047):** `/privacy` §2/§6 now disclose this, on `content/privacy-airbnb-sync-disclosure`, targeting `dev` | Recommendation |
| **Legitimate purpose** — processing must be for a declared, specific, legitimate purpose | Every field on `GuestStay` traces to one of the Owner-approved product goals in the task's "Context from the Owner" (operational guest-stay visibility, access provisioning, welcome messaging) — there is no field collected "in case it's useful later" | Recommendation |
| **Proportionality** — collect only what's adequate, relevant, and not excessive | The default external API payload (§7.4) is the proportionality principle applied directly to the API surface: first name + occupancy + checkout date, nothing more, for a consumer whose actual need is "is someone authorized to be here right now" | Recommendation |
| **Security of personal information** (Data Privacy Act §20) — organizational, physical, and technical measures appropriate to the sensitivity of the data | RBAC (§6.1), the separate `GuestStayAccessCredential` table so a guest-display breach can't also leak credentials (§3.2), hashed API-client secrets (§7.3), audit logging (§7.6/§7.8) | Verified design + Recommendation |
| **Right to access / correction / erasure** | The admin correction actions in §6.3 already give HIL the operational ability to correct a guest's own record on request; the anonymization-not-deletion default in the PII-retention row above is itself a candidate mechanism for an erasure request once the Owner sets the policy (§12 item 3) — flagged as something the eventual implementation PR should explicitly wire to a request-handling procedure, not assumed to happen automatically | Recommendation |
| **Data sharing with a third party** (here: a future external API consumer, e.g. a lock vendor or a display device) | §7's property-scoped, credential-gated, minimal-payload design **is** the data-sharing-agreement boundary in technical form — no field outside the documented default payload crosses that boundary without a separate, explicitly-scoped decision | Recommendation |

This table doesn't replace actual legal review — it exists so that review has a concrete design to check against rather than a feature description.

### 9.2 SmartLock operational rule (Owner, Dec 26, 2026)

**Operational reality [Verified — Owner statement, Dec 26, 2026]:** in current HIL operations, the SmartLock code is usually the **last 4 digits of the guest's phone number**. Admins and any future smart-lock integration design should treat this as the current practice.

**Security and privacy implications [Recommendation]:**
- A phone-derived 4-digit PIN is derived from guest PII and has low entropy (at most 10,000 values, and guessable by anyone who knows the phone number). Treat the PIN as sensitive credential data and the phone number as the key to it.
- **Never expose guest phone numbers or PINs in the default guest-display API** (§7.4), in logs, or in fixtures.
- `GuestStayAccessCredential` stays **vendor-reference-only in the MVP** (approved §12 item 1): no raw PIN is stored, including phone-derived codes.
- Enforce timely expiration/revocation of the lock code at checkout (checkout plus the short grace period in §9), so a code derived from a phone number does not stay valid after the stay.
- Because the approved 180-day retention rule scrubs phone numbers after checkout, credential references should not depend on retaining the phone number.
- **Optional future hardening:** random, per-stay, time-bounded PINs instead of phone-derived codes.

---

## 10. Phased implementation plan and development-session estimates

Every phase below that adds or changes `prisma/schema.prisma` ships an **additive-only** migration (new tables, or new nullable/defaulted columns on existing tables) — no `DROP`/`RENAME`/narrowing, per the migration runbook's review checklist. Each migration is authored locally, applied to the dev database by an operator, verified on `dev.haveninlipa.com`, and only applied to production after explicit Owner approval of the exact reviewed commit — exactly the "migrate first, then merge" sequence in `HIL_MIGRATION_RUNBOOK.md` §3–5 (DEC-026). None of this spec's phases change that process; they just add more features that must go through it.

| Phase | Maps to | Scope | Migration? | Est. sessions |
|---|---|---|---|---|
| 0 | P01 | Architecture discovery and planning | No | 0 (this document) |
| 0.5 | — (preparatory) | Extract the duplicated DEC-042 check-in/checkout time constants into one shared module, refactor Haven's 3 existing enforcement layers to import from it (§12 item 11) | No | 0.5 |
| 1 | P02 | `GuestStay` + `GuestStayAccessCredential` schema design finalization, migration, base service-layer CRUD, sync hooks wired into `commitAmendment()`'s transaction and the booking-creation/confirmation path, unit tests | Yes (additive) | 2 |
| 2 | P03 | Airbnb iCal integration: classification heuristic (prerequisite: inspect sanitized real payloads from HIL's existing configured property iCal feeds, §5.1), `guest-stay-sync.ts` hooked into `external-calendar-sync.ts`'s existing upsert step, idempotent upsert/retire, duplicate-prevention heuristic, shared-inventory-awareness tests, ambiguous-flagging | No new tables (uses Phase 1's) | 2–3 |
| 3 | P04 | Admin: `guestStays` permission module, list views (7 filters on one table), detail/edit screen, lock-credential admin action, `AdminLog` wiring, "resolve duplicate" action — **implemented on `feat/ugsr-phase-3-admin`, Dec 26, 2026, not yet merged; see §6.4** | Yes (additive: `AdminPermission.guestStays` column — migration `20261226130000_add_admin_permission_guest_stays`, **applied on dev, pending production**) | 2–3 |
| 4 | P05 | Secure API: `ApiClient`/`ApiClientProperty`/`ApiAccessLog` migration, auth middleware, minimal-payload endpoint, rate limiting, error handling, docs — **completes the MVP — implemented on `feat/ugsr-phase-4-api`, Dec 26, 2026, not yet merged; see §7.10** | Yes (additive: migration `20261226140000_add_guest_stay_api_clients`, **not applied to any database**) | 2 |
| 5 | P06 | Post-MVP, **prerequisite: real Airbnb confirmation/modification/cancellation emails plus a dedicated forwarding mailbox** (a non-code blocker, not a session count): dedicated mailbox + poller, classifier, extractor, matcher, precedence/merge, dedupe, audit | Yes (additive: `ProcessedAirbnbEmail`, `AdminLog.actorRole` extension) | 3–4 |

**MVP total (Phases 0.5–4): ~8.5–10.5 sessions.** Phase 5 is explicitly out of the MVP and its estimate assumes the email-sample blocker is already cleared.

### 10.1 Testing posture (inherits DEC-012's constraint)

Per DEC-012, a local/CI sandbox cannot reliably reach either Hostinger database, so — exactly like every prior feature in this codebase — test coverage for each phase is pure-function unit tests plus a manual acceptance pass on `dev.haveninlipa.com`, not automated integration tests against a real database in CI. Concretely:

- `src/lib/guest-stay-sync.ts`'s upsert/merge logic is written as pure functions taking a `Booking`/`ExternalCalendarEvent`-shaped input and an existing `GuestStay`-shaped input, returning the fields to write — testable without a database, same pattern as `planDerivedBlocks` in `inventory-groups.ts`.
- The classification heuristic (§5.1/§5.3) is a pure string-matching function, unit-testable against both the one existing synthetic fixture and sanitized real payloads captured from HIL's configured production iCal feeds (§5.1, §12 item 5) — those real samples should be added as new fixtures once received, following the existing `src/lib/__tests__/fixtures/` convention, with any real guest identifiers stripped before committing.
- `npm run test:migrations` (throwaway MariaDB container, CI job **Migrations**) is the one piece of DB-touching automation that already exists and applies unchanged to each phase's migration.
- Each phase's manual acceptance pass happens on the dev database after that phase's migration is applied there (per the runbook), before the Owner approves the production migration — same cadence as every feature in `HIL_COMPLETION_LOG.md`.

---

## 11. Acceptance criteria for each phase

**Phase 1 (P02 — data model):**
- Every confirmed HIL booking has exactly one `GuestStay` row within one sync cycle of creation; amending or cancelling that booking updates the same row (never creates a second one), verified by a test that commits an amendment and asserts row count is unchanged.
- `GuestStay` is never read by `availability.ts`, `booking-amendment.ts`'s eligibility logic, or `external-calendar-sync.ts` — a static/lint check or code-review rule confirms no such import exists, preserving the one-way dependency.
- Migration passes `npm run test:migrations` (row-count/new-table-starts-empty check) and the Vercel `migration-gate`.

**Phase 2 (P03 — Airbnb integration):**
- A synthetic feed with a guest-reservation-shaped event, an owner-block-shaped event, and a cancelled event produces, respectively: one `confirmed` `GuestStay`, zero `GuestStay` rows (just the existing block), and one `cancelled` `GuestStay` — against the **Owner-provided real samples**, not just the synthetic fixture.
- A simulated feed fetch failure leaves all existing `GuestStay` rows' `reservationStatus` unchanged (proves "sync failure ≠ cancellation" is inherited correctly). Verified by driving the real `syncPropertyFeed` with a mocked `fetch`/Prisma — `src/lib/__tests__/external-calendar-sync-fetch-safety.test.ts` — asserting the registry hook is never called and no `ExternalCalendarEvent` write happens on `fetch_failed`/`parse_failed`; that same file also proves the registry-reconciliation try/catch isolation (a throwing hook still returns `syncPropertyFeed`'s normal `ok` result).
- A reservation on one member of an inventory group produces exactly one `GuestStay` (never one on a sibling too).
- No duplicate `GuestStay` is ever auto-created or auto-merged for the same underlying reservation; an ambiguous case is always `needs_review` **and stays `needs_review` on every subsequent sync** (including across a cancel-then-revive cycle) until an admin resolves it in Phase 3 — never silently recomputed back to `confirmed` just because a later sync's classification or ambiguity context looks clean.

**Phase 3 (P04 — Admin):**
- A manager without the `guestStays` permission gets 403 from every new route; an admin always passes.
- Every enrichment/correction/credential/welcome-message/reconciliation action produces exactly one `AdminLog` row with `module: "guestStays"`.
- The 7 required list views each return the correct filtered set against a seeded mixed-status dataset.
- A merge/resolve action never hard-deletes a `GuestStay` row.

**Phase 4 (P05 — API, MVP complete):**
- A revoked `ApiClient`'s token is rejected on the next call (no caching of a stale "valid" result).
- A client scoped to Property A gets 403 (or an empty/vacant result, per the chosen error-vs-silence convention decided at implementation time) when querying Property B — never Property B's real data.
- A client scoped only to B34 listings gets 403 from `by-house/B38`, and `by-house/B34` returns only stays on the B34 listings the client is scoped to — never B38 data.
- A token `hil_live_<clientKey>.<secret>` is resolved by one indexed lookup on `clientKey` and verified by constant-time comparison; a wrong secret, unknown key or revoked client all return the same 401.
- `ApiAccessLog` rows contain `ipHash` only, never a raw IP.
- The default response never contains phone, email, financial data, admin notes, or any lock credential field, verified by a schema/contract test on the response shape.
- A `needs_review` `GuestStay` is reported as `vacant`, never as an authorized occupancy, to the external API.
- Rate limiting and `ApiAccessLog` entries are produced for both successful and denied calls.

**Phase 5 (P06 — email enrichment, post-MVP):**
- Re-sending the same email (same Message-ID) never produces a second `ProcessedAirbnbEmail` row or a second enrichment write.
- A manually-verified field is never overwritten by an email-extracted value, verified by a test that enriches, marks a field manually-verified, then re-runs enrichment with a conflicting value.
- A forwarded email from a forwarder outside the allowlist, or whose forwarding hop fails the SPF/DKIM/DMARC checks in `Authentication-Results`, is classified for manual review, never auto-trusted.
- Out-of-order delivery (email before iCal, and iCal before email) both converge to one reconciled `GuestStay` through the manual resolution path, never two permanently separate rows.

---

## 12. Dependencies, risks, blockers and Owner decisions

**All 14 decisions below were approved by the Owner on Dec 26, 2026, adopting the recommended default in each case.** Implementation has not started; each phase still needs the Owner's go-ahead and the standard migration approvals.

| # | Decision needed | Recommended default | Status |
|---|---|---|---|
| 1 | **Smart-lock credential custody model** — does HIL store actual PINs (becomes a credential custodian, needs encryption-at-rest + real legal exposure) or only reference an external lock-management vendor's own reservation ID? No vendor is named anywhere in this repo today | **Reference-only.** Avoid being a PIN custodian until a specific vendor is chosen; `GuestStayAccessCredential.credentialRef` stays an opaque pointer, not a stored secret, until the Owner picks a vendor and this decision is revisited | **Approved (Owner adopted recommended default, Dec 26, 2026)** |
| 2 | **Who is the first real external API consumer, and what's its actual minimal data need?** (TV/hardware apps are explicitly out of scope per this task, but *some* external consumer is implied by "hardware-independent API for authorized external applications") | Design the default payload (§7.4) around first name + occupancy status + checkout date only, and revisit once a real named consumer exists | **Approved (Owner adopted recommended default, Dec 26, 2026)** |
| 3 | **`GuestStay` PII retention window post-checkout** — no existing policy covers this new surface; `Booking` itself is never purged, creating tension with this codebase's hard-delete-only retention precedent | 180 days post-checkout, then anonymize (not delete) name/phone/email fields; keep the row for audit/dispute continuity | **Approved (Owner adopted recommended default, Dec 26, 2026)** |
| 4 | **Privacy-policy update disclosing Airbnb-sourced guest data ingestion** — currently undisclosed (§9) | Required before P03 reaches production; new `DEC-0NN` + `privacy/page.tsx` §2/§6 edit | **Approved (Owner adopted recommended default, Dec 26, 2026) — Implemented (DEC-047):** `/privacy` §2/§6 disclosure added on `content/privacy-airbnb-sync-disclosure`, targeting `dev`; reaches production only with the next `dev → main` release |
| 5 | **Real Airbnb iCal payload samples** — classification heuristic in §5 is unverified against a real feed | Owner confirmed Dec 26, 2026 that the live Airbnb iCal feed URLs are already configured on the HIL properties in production. Before Phase 2 (P03) finalizes classification/matching, capture and inspect sanitized real payloads from those existing feeds (active reservation, owner block, cancelled event), with no guest PII or feed URLs saved (§5.1) | **Approved (Owner adopted recommended default, Dec 26, 2026)** |
| 6 | **Admin RBAC granularity for lock-credential actions** — reuse `"guestStays"` or a stricter separate module? | Reuse `"guestStays"` at MVP; add a dedicated module later only if the Owner wants to grant "view stays" without "manage locks" to some manager | **Approved (Owner adopted recommended default, Dec 26, 2026)** |
| 7 | **Is a `manual`-source `GuestStay` (no `Booking`/`ExternalCalendarEvent` backing, e.g. a phone/walk-in arrangement) in scope for MVP?** | In scope — cheap to support, and there's currently no record at all for out-of-band arrangements | **Approved (Owner adopted recommended default, Dec 26, 2026)** |
| 8 | **Is `occupancyStatus` computed on read or persisted + cron-refreshed?** | Computed on read at MVP (simpler, correct-by-construction); revisit only if real query volume demands an indexed column | **Approved (Owner adopted recommended default, Dec 26, 2026)** |
| 9 | **API client credential lifetime/rotation policy** | Long-lived opaque tokens, manually revocable, no forced rotation at MVP (matches the `CRON_SECRET` bar already used elsewhere); revisit if a future real vendor requires OAuth | **Approved (Owner adopted recommended default, Dec 26, 2026)** |
| 10 | **Do `actualCheckInAt`/`actualCheckOutAt` ship in the Phase 1 migration or later?** | Include now — cheap, additive, avoids a second migration soon after | **Approved (Owner adopted recommended default, Dec 26, 2026)** |
| 11 | **Centralize the DEC-042 check-in/checkout time constants (currently duplicated across 3 Haven-only layers) before UGSR adds a 4th copy** | Yes — a small preparatory PR (Phase 0.5, §10) extracts one shared module and refactors Haven's existing layers to use it | **Approved (Owner adopted recommended default, Dec 26, 2026)** |
| 12 | **Duplicate/ambiguous-match resolution — ever auto-merge?** | Never at MVP — always a manual admin action (§5.3, §6); iCal's weak identity signal makes automated merging unsafe | **Approved (Owner adopted recommended default, Dec 26, 2026)** |
| 13 | **Migration cadence/approval** — does the Owner expect each of the 4 MVP migrations to go through the same per-migration dev→Owner-approval→production sequence as every prior feature (DEC-026)? | Yes, no change requested | **Approved (Owner adopted recommended default, Dec 26, 2026)** |
| 14 | **Should `sourceChannel`/`reservationStatus` be open strings or hard Prisma enums?** | Open strings — matches `Booking.status`'s existing convention exactly, so a future channel or status value never needs a migration | **Approved (Owner adopted recommended default, Dec 26, 2026)** |

**Risks worth naming explicitly:**
- DEC-012's unresolved finding that some sandboxes/machines can unexpectedly reach the production database directly — this spec's migrations must go through the same operator-run, reachability-checked process as every other feature; no code in this plan assumes direct DB access from a build/CI environment.
- `sync-external-calendars` is not on a guaranteed cron cadence today (external cron-job.org primary, ~12% GitHub Actions backstop delivery, on-demand inline as the real safety net) — `GuestStay`'s Airbnb-sourced freshness inherits that same real-world latency; the external API's `asOf` field exists partly to make that honest to a consumer rather than implying real-time accuracy that doesn't exist.
- Building the P03 classification heuristic against assumed Airbnb conventions instead of real payloads (§5.1) is the clearest way this feature could ship something subtly wrong (e.g. miscategorizing an owner block as a guest, or vice versa) — item 5 remains a Phase 2 prerequisite, satisfied by inspecting sanitized payloads from the already-configured production feeds.
- **Phase 5 (P06) prerequisite:** real Airbnb confirmation, modification and cancellation emails, plus a dedicated forwarding mailbox.

**Operational note (Owner, Dec 26, 2026):** SmartLock codes are usually the last 4 digits of the guest's phone number; see §9.2 for the security and privacy handling.

---

## Out of scope

TV hardware, ONN devices, Google TV, Android TV applications, firmware modifications, custom launchers, and guest-facing TV interfaces are explicitly out of scope for this spec and are not designed here. They are mentioned only as "external consumer, out of scope" for the purpose of shaping the API contract in §7 — the API is designed to be hardware-independent and usable by any future authorized external application, without this document taking any position on what that application is or how it renders anything to a guest.
