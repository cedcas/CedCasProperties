# Haven in Lipa — Decision Log

> Authoritative record of **why** the current architecture intentionally works the way it does — not a duplicate of the technical specs (which describe **how**). Consult this before re-litigating something that looks odd; it may already have been decided on purpose. New entries get the next `DEC-NNN` id, newest at the bottom of each area is not required — ids are stable, order here is by topic. See [HIL_PROJECT_STATUS.md](HIL_PROJECT_STATUS.md) for current state and [HIL_COMPLETION_LOG.md](HIL_COMPLETION_LOG.md) for when things shipped.

---

## DEC-001 — Five public listings are two physical houses; capacity claims must sum per house

Date: 2026-08-17
Status: Active
Area: Website | Cross-Workstream

### Decision
The five `Property` rows map to two physical buildings: Block 34 (`cozy-1-bedroom` **or** `spacious-2-bedroom`) and Block 38 (Mickey `sleeps-7` **or** `sleeps-11` **or** `sleeps-15`). Only one configuration per building can be occupied at a time. Any public claim about simultaneous capacity must be summed **per house** (24), never per listing (47).

### Reason
Booking one configuration left its siblings openly bookable both on-site and, through the exported iCal feed, on Airbnb — a live double-booking hole. The physical layout was confirmed with the owner while building `/weddings-accommodation`.

### Implications
- `InventoryGroup` / `InventoryGroupMember` (`propertyId` is `@unique`) enforces one group per property at the DB level.
- `deriveHouses()` / `totalHouseCapacity()` in `src/lib/listings.ts` is the sole authority for any capacity figure in prose — pure functions, unit-tested, because Hostinger blocks DB access from laptops and CI.
- Marketing copy must never say "5 listings" or "47 guests" in a simultaneous-capacity context.

### Supersedes
None

---

## DEC-002 — Availability is centralized in one service; blocking statuses are `pending` + `confirmed`

Date: 2026-08-06
Status: Active — amended by DEC-028 (2026-10-12): `pending` now means a submitted GCash/BPI payment awaiting verification; an unpaid request is `requested`/`approved` and does not block
Area: Website

### Decision
`src/lib/availability.ts` is the single source of truth for date conflicts: HIL bookings in a blocking status, active manual blocks, active system-generated inventory blocks, and active persisted external calendar events. `BLOCKING_BOOKING_STATUSES = ["pending", "confirmed"]` lives in its own module (`src/lib/booking-status.ts`).

### Reason
The rule was previously hardcoded independently in three route handlers with no shared constant, plus a duplicated inline iCal parser. Because `pending` blocks, an **unpaid** booking request also blocks sibling inventory and pushes that block to Airbnb — this is intentional (favors over-blocking over double-booking) but is a real business cost worth knowing before "fixing" it.

### Implications
Any new booking-adjacent route must call into `availability.ts`, never reimplement conflict logic. Narrowing propagation to confirmed-only bookings is a one-line constant change — but it is a business-behavior change, not a refactor, and should not be made without sign-off.

### Supersedes
None

---

## DEC-003 — Echo suppression: an imported event fully covered by a HIL record never propagates

Date: 2026-08-06
Status: Active
Area: Website

### Decision
An imported external-calendar event does not derive a sibling block when its date range is **fully** contained by a HIL-originated booking or manual block on the same property (partial overlap must still propagate).

### Reason
Bidirectional sync with Airbnb (HIL exports → Airbnb imports → Airbnb re-exports) created an infinite echo loop observed 2026-08-06 that could permanently lock all siblings in a group with no traceable cause.

### Implications
This is defense-in-depth, not the primary fix — the primary fix is operational: each Airbnb listing must import only its own HIL feed, never a sibling's or another channel's. See [HIL_PROJECT_STATUS.md → Active Gate](HIL_PROJECT_STATUS.md#active-gate) for the still-open operational half of this.

### Supersedes
None

---

## DEC-004 — Public pages read Prisma directly; the app never self-fetches its own feed route

Date: 2026-08-16
Status: Active
Area: Website | SEO

### Decision
Public informational pages (`/properties`, `/about`, `/weddings-accommodation`, `/staycation`) query the database directly through cached helpers in `src/lib/listings.ts`, rather than fetching `/api/properties.json` server-side.

### Reason
`/api/properties.json` exists specifically to cross the origin boundary for the WordPress blog. Having the Next.js app fetch its own route over the network buys a hop and a failure mode for no benefit.

### Implications
Any new internal page needing listing data imports from `listings.ts`. The feed route stays the integration point for external consumers only (WordPress today).

### Supersedes
None

---

## DEC-005 — Cache the query, not the response; a page cannot set its own Cache-Control on Vercel

Date: 2026-08-16
Status: Active
Area: Website

### Decision
Public-page caching is implemented at the data layer (`unstable_cache`, 1h, tagged `public-listings` in `src/lib/listings.ts`), not via `next.config.ts` response headers on the page route.

### Reason
Production verification showed `/properties` and `/about` serving `cache-control: private, no-store` with `x-vercel-cache: MISS` on every request despite a configured `s-maxage` header — invisible under local `next start` testing, which is exactly what made it a false positive pre-deploy. A Route Handler can set its own headers on Vercel; an App Router page cannot.

### Implications
Future "make this page faster" work reaches for `unstable_cache` / `revalidateTag` on the query. Verify any caching claim against production, never a local production build.

### Supersedes
None

---

## DEC-006 — A merge to `main` is not a deploy; verify the live URL and the deployments API

Date: 2026-08-17
Status: Active
Area: Cross-Workstream

### Decision
Treat "merged to `main`" and "live on production" as two separate facts requiring separate verification: check both the live URL and `gh api repos/.../deployments`, not CI status alone.

### Reason
A push to `main` once produced zero Vercel deployment records (no Production, no Preview) for 25 minutes while GitHub Actions stayed green throughout — every signal except the live URL looked healthy.

### Implications
Session wrap-up / deploy-verification steps must confirm the live site, not just "PR merged" or "checks passed." The `environment` field on a deployment record is keyed off the commit SHA, not the branch — a `dev` push whose head equals `main`'s can read as "Production."

### Supersedes
None

---

## DEC-007 — Marketing/SEO prose is number-free or DB-derived; never a hardcoded rate, fee, or count

Date: 2026-07-04 (extra-guest fee); reinforced 2026-08-15 (blog audit) and 2026-08-31 (staycation)
Status: Active
Area: Website | SEO | Cross-Workstream

### Decision
Rates, extra-guest fees, home counts, and capacity figures in any rendered prose — property pages, `/properties`, `/about`, `/staycation`, `/weddings-accommodation`, JSON-LD, the WordPress feed — are pulled live from the database or rewritten at render time (`normalizePricingProse()`, `sanitizeChargeProse()`). They are never authored as literals in seed files or admin free text.

### Reason
Seeded prose drifted from live DB values repeatedly (multiple listings, multiple times within weeks); the 2026-08-15 blog audit found stale hardcoded rates in 21 of 24 published posts.

### Implications
Any new content — a blog CTA, a new listing, a new landing page — sourcing a price, fee, or guest count derives it from `Property` fields or the `/api/properties.json` feed. Never type a literal peso amount or listing count into prose.

### Supersedes
None

---

## DEC-008 — `/weddings-accommodation` and `/staycation` carry `FAQPage` schema only

Date: 2026-08-17
Status: Active
Area: SEO

### Decision
These pages emit exactly one JSON-LD block (`FAQPage`) — never `EventVenue`, `Event`, `LodgingBusiness`, `BreadcrumbList`, or `Offer`/`makesOffer`/`priceSpecification` on any property/VacationRental schema either.

### Reason
HIL is not a wedding venue (no ceremonies, receptions, catering, or function rooms) — a venue-implying schema type would be a machine-readable claim it cannot support, and would compete for a SERP term dedicated venues rightly own. Separately, `Offer`/`priceSpecification` on the VacationRental schema previously triggered Google Rich Results critical errors — Google's own spec carries no on-page `Offer`; price is `priceRange` text only.

### Implications
Any future page in the Occasions & Groups (C7) cluster, or any change to property-page schema, keeps to this rule. A second JSON-LD block on these pages is a regression, not an enhancement.

### Supersedes
None

---

## DEC-009 — VacationRental rich results are EAP-gated; JSON-LD investment targets GSC hygiene, not a rich card

Date: 2026-06-25
Status: Active
Area: SEO

### Decision
Structured-data work on property pages is justified by GSC "Page can be indexed" health and AI/LLM-search machine-readability — not by an expectation of a Google rich snippet.

### Reason
The Vacation Rental rich result requires Google's invite-only Early Adopters Program (Hotel Center + a Technical Account Manager). HIL's enrollment attempt 404'd; re-checked 2026-06-25, acceptance odds for a 5-listing direct-booking site remain low. VacationRental warnings in GSC are enhancement-only and have never blocked indexing.

### Implications
Don't scope future JSON-LD polish around a rich-result payoff. The real ROI is crawl hygiene and structured-data correctness for AI-search citation, which is worth doing regardless.

### Supersedes
None

---

## DEC-010 — Content consolidation always goes build → repoint → redirect, in that order

Date: 2026-08-31
Status: Active
Area: SEO | Cross-Workstream

### Decision
When a new page absorbs or replaces an existing URL's intent (e.g. `/staycation` absorbing blog article #6), the sequence is strictly: (1) build and verify the new page live, (2) repoint every in-repo and in-CMS link to it, (3) only then add the permanent redirect from the old URL.

### Reason
Article #6 was linked in-body from 22 of 26 published blog posts (33 occurrences). A redirect added before repointing turns every one of those links into an extra hop, and risks redirect chains before the target is fully wired.

### Implications
Website Developer owns step 1 and any in-repo link updates, landed in the same commit as the new page. SEO Analyst owns steps 2 (WordPress-side) and 3. Never add a redirect/301 as the first step of a future consolidation — see [HIL_PROJECT_STATUS.md](HIL_PROJECT_STATUS.md) for the current in-progress instance of this sequence.

### Supersedes
None

---

## DEC-011 — `haveninlipa.com` and `blog.haveninlipa.com` integrate only through public REST APIs

Date: 2026-05-21 (footer integration); 2026-08-15 (reverse feed)
Status: Active
Area: Cross-Workstream

### Decision
The WordPress blog is a fully separate site on Hostinger, outside this repo. Integration goes through public REST endpoints only in both directions — blog → app via WordPress's own REST API (dynamic footer links), app → blog via `GET /api/properties.json` (a purpose-built public feed). Never a shared database connection or shared deploy pipeline.

### Reason
Keeps the two platforms independently deployable; a WordPress plugin failure cannot break the Next.js build, and vice versa.

### Implications
Any future WordPress-side feature needing live app data (e.g. Stay Match) is built as a WP plugin consuming the feed, with a graceful, price-free hardcoded fallback for when the feed is unreachable. Any app-side feature needing blog data reads WordPress's public REST API with its own fallback.

### Supersedes
None

---

## DEC-012 — Hostinger blocks direct DB access from outside Vercel; one-off prod scripts run via a temporary admin-gated route

Date: 2026-04-25 (first observed and worked around)
Status: Active
Area: Website

### Decision
When a one-time backfill or migration script must run against the production database, it is deployed temporarily as an admin-gated POST route under `src/app/api/admin/dev/...`, triggered from an authenticated browser session, then reverted.

### Reason
Hostinger's shared-hosting firewall silently drops TCP to port 3306 from non-allowlisted IPs — including developer laptops and CI/agent sandboxes — regardless of the "Remote MySQL" allowlist UI. `prisma db push`, Prisma Studio, and any local script using `DATABASE_URL` fail with "Can't reach database server" from any non-Vercel IP.

### Implications
Never assume a local or CI script can reach the production DB. This also means DB-backed automated tests are impossible in CI — test coverage instead relies on pure-function unit tests (`planDerivedBlocks`, `deriveHouses`, etc.) plus a manual test-plan protocol for anything that needs the database.

**⚠️ Update, 2026-09-06 — observed contradiction, cause unconfirmed.** During a Claude Code session (same day as DEC-015), `npm run dev` from this repo's working directory successfully read live data from the production database (`[redacted: production DB name]`) — the active `DATABASE_URL` in `.env` points at prod, not `DEV_DATABASE_URL`. This was a **read only** — no write, migration, or seed script was run, and no write was authorized. Cause is unknown: could mean Hostinger's allowlist changed, this specific harness's egress IP differs from whatever environment this decision was originally written against, or something else entirely. **Do not treat this as "DB access is now reliably available"** — the original reasoning (silent TCP drop from non-allowlisted IPs) may still hold in other environments or for write paths specifically. Any session that finds itself with apparent DB access should still get explicit Owner authorization before running anything beyond a read-only query, and should flag it the same way rather than assuming it's now the norm. Investigating *why* this happened is an open item — see [HIL_PROJECT_STATUS.md](HIL_PROJECT_STATUS.md).

**Update, 2026-10-06 ([DEC-026](#dec-026--deployments-never-change-the-schema-migrations-are-version-controlled-applied-by-an-operator-and-enforced-by-a-read-only-release-gate)).** Direct access from the Owner's Mac was observed again on 2026-10-05/06: TCP 3306 reachable, and read-only queries succeeded against both the production and dev databases (each identified by asking the server, not by variable name). Both database users are granted from any host (`@%`), so the remaining control is Hostinger's network filter, whose behaviour is still not understood. Schema migrations are therefore run from an operator machine after a reachability check ([runbook](HIL_MIGRATION_RUNBOOK.md)); reach from GitHub-hosted runners was **not** tested. This decision's temporary-admin-route pattern still applies to one-off data scripts when no operator machine can connect; it must not be used for schema migrations.

2026-09-27: `manual-fix` route (`src/app/api/admin/dev/manual-fix/route.ts`) also removed from `dev` (it had been deleted on `main` 2026-09-17 via PR #21 but survived on `dev`).

### Supersedes
None

---

## DEC-013 — Dev and production use separate Hostinger databases; SMTP/Stripe/Blob stay shared

Date: 2026-08-06
Status: Active
Area: Website

### Decision
Vercel Preview/Development builds point `DATABASE_URL` at a dedicated dev database (`[redacted: dev DB name]`), never production's. SMTP, Stripe, and Vercel Blob credentials remain intentionally shared with production.

### Reason
Before the split, dev's `prisma db push` ran against the production database, creating tables `main`'s schema didn't declare and blocking every production deploy behind a data-loss guard until `dev` was merged to `main` to realign the schema.

### Implications
A dev booking still sends a real email from `customerservice@haveninlipa.com` and can trigger a real Stripe charge — dev testing of payment flows must stay test-safe by convention, not by environment isolation. Never add `--accept-data-loss` to the build command to work around a schema-drift error; the guard is correct and the drift is the thing to fix. *(2026-10-06: the build no longer runs `prisma db push` at all — [DEC-026](#dec-026--deployments-never-change-the-schema-migrations-are-version-controlled-applied-by-an-operator-and-enforced-by-a-read-only-release-gate). `--accept-data-loss` remains forbidden everywhere.)*

### Supersedes
None

---

## DEC-014 — A metered fee (₱200/hr early check-in / late checkout) rides the existing AdditionalCharge model as a creation mode, not new columns

Date: 2026-09-06
Status: Active
Area: Website

### Decision
The published ₱200/hour early-check-in and late-checkout fee is implemented as a specialized `POST /api/admin/charges` request shape (`{ feeType, hours }`) that the server resolves into the model's existing `description` (free text) and `amount` (flat `Decimal`) fields — computing `amount = hours × 200` and the description string itself, never trusting a client-supplied total. No `chargeType`/`quantity`/`unitRate` columns were added to `AdditionalCharge`, and hours are whole numbers only (`src/lib/hourly-fee.ts`).

### Reason
`AdditionalCharge` had zero quantity/rate concept before this — just a flat amount an admin typed in — and no fractional-quantity precedent exists anywhere else in the codebase's pricing logic (nights and guests are always whole numbers). A schema migration to add structured fee-type/quantity/rate columns was considered and rejected: it would require a production `prisma db push`, which per [DEC-012](#dec-012--hostinger-blocks-direct-db-access-from-outside-vercel-one-off-prod-scripts-run-via-a-temporary-admin-gated-route) cannot run from a dev sandbox and would need the temporary admin-gated route pattern, for a benefit (queryable fee-type reporting) nothing in the requirements asked for. Encoding the computed fee into the existing free-text `description` gets every downstream behavior — token, guest email, admin log, PATCH/DELETE, the `/pay/[token]` guest payment flow, the duplicate-payment guard — for free, unmodified.

### Implications
A future feature that genuinely needs to query fees by type/quantity (e.g. "total early-check-in revenue this quarter") will need the schema migration this decision deferred — `chargeType`/`quantity`/`unitRate` columns, run via the DEC-012 temporary-route pattern. Until then, don't parse `AdditionalCharge.description` to recover structured fee data; treat it as display text. Any new metered/hourly fee type should extend `src/lib/hourly-fee.ts` rather than duplicating the rate constant or validation logic.

### Supersedes
None

---

## DEC-015 — A single stale field inside a seed-only JSON blob gets a narrow admin editor with a server-side merge, not a general JSON editor

Date: 2026-09-06
Status: Active
Area: Website

### Decision
`Property.pricingNotes` (and siblings `bestForSegments`, `neighborhoodPlaces`, `propertyFaqs`, `amenityDetails`, `housePolicies`) are JSON-blob text columns with no admin UI — written once by `npm run seed:property-seo` and otherwise immutable outside a direct DB edit. When one specific key inside such a blob needs to become admin-editable (here: `pricingNotes.paymentMethods`, which had drifted to stale "Stripe" wording on all 5 live properties), the fix is: (1) a narrow form field for that one key only, (2) a pure merge function (`src/lib/pricing-notes.ts`) that reads the current blob, overwrites only the target key, and re-serializes, (3) the API route calls that function server-side — the client never sends, and the route never accepts, the full JSON object.

### Reason
Accepting a client-supplied full `pricingNotes` object would let a stale browser tab silently revert every other key (`rate`, `weeklyDiscount`, `monthlyDiscount`, `deposit`, `cancellation`) to whatever the form happened to be holding when the admin saved — the exact class of bug DEC-007 already exists to prevent for rendered prose. A general-purpose raw-JSON editor was explicitly rejected (task instruction, and consistent with this codebase's pattern of typed fields over free-form blobs everywhere else in the admin).

### Implications
The other keys inside `pricingNotes`, and all of `bestForSegments`/`neighborhoodPlaces`/`propertyFaqs`/etc., remain seed-file-only — fixing stale content in *those* still requires either extending this same narrow-field-plus-merge pattern per field, or a one-off DB correction via the DEC-012 temporary-route pattern. Do not build a generic "edit any JSON field" admin screen; add fields one at a time, each with its own merge function, following this precedent.

### Supersedes
None

---

## DEC-016 — Content shared between a seed script and any other script lives in a Prisma-free data module; seed scripts guard their own `main()`

Date: 2026-09-06
Status: Active
Area: Website

### Decision
`prisma/seed-property-seo.ts` and `prisma/seed-property-seo-mickey.ts` no longer declare their content objects (`TWO_BR`/`ONE_BR`, `SLEEPS_7`/`SLEEPS_11`/`SLEEPS_15`) inline. That content now lives in `prisma/property-content/b34-content.ts` and `prisma/property-content/mickey-content.ts` — plain data modules with no `PrismaClient` import and no top-level function calls. The seed scripts import from there, and so does any other script that needs the same content (e.g. `scripts/fix-property-content.ts`). Both seed scripts also now guard their invocation: `if (require.main === module) { main()... }`, so executing them directly still seeds as before, but merely `import`-ing them for a named export no longer does.

### Reason
While building `scripts/fix-property-content.ts` to read the (already Owner-approved, already-corrected) seed content as the target values for a production dry-run, importing `TWO_BR`/`ONE_BR` from the *old* single-file `seed-property-seo.ts` also executed that file's unconditional `main().catch(...).finally(...)` at the bottom of the file — because requiring a CommonJS module runs its entire top level, including a call to an async function whose returned Promise nobody awaits. This actually ran `applySeo()` against production for `cozy-1-bedroom` and `spacious-2-bedroom` (confirmed via `updatedAt` moving to the moment of the `require`) before the maintenance script's own safety assertions even got a chance to run and abort. No content ended up changing (verified field-by-field, read-only, no writes made in response) — the write appears to have been interrupted by the maintenance script's own `process.exit(1)` before the seed script's `console.log("✓ Updated…")` could fire — but the *mechanism* was real and dangerous: an import statement silently wrote to production, bypassing a dry-run flow built specifically to prevent exactly that.

### Implications
Never give a script that's meant to run standalone (`node script.ts`) an unconditional top-level side effect — gate it behind `require.main === module` (or, in an ESM-only file, the `import.meta.url === ...` equivalent) even if "nothing else imports this today." If a future script needs data that currently lives inside a seed/backfill/migration script, extract that data into its own side-effect-free module rather than importing the operational script directly, even for "just its exports."

**Extension, 2026-09-27 — later corrections are targeted substring replacements, self-contained in `src/lib`.** The SM Lipa / Casa Marikit drive-time correction (`src/lib/drive-time-fixes.ts`, a second pass in `scripts/fix-property-content.ts`) does **not** overwrite whole fields from the seed modules the way the 2026-09-07 pass did. It applies a hardcoded, reviewed table of exact old → new substrings (JSON fields edited on the parsed value, re-serialized with `JSON.stringify`, abort if the stored text doesn't round-trip). Anything the table doesn't cover that still looks stale aborts the run for a human to fix by hand. Two reasons: (1) since DEC-015 some fields can be edited in admin, so a whole-field overwrite could silently revert an Owner edit; (2) `dev` and `main` carry different versions of `prisma/property-content/*`, so a correction that reads its targets from those modules would write different text depending on which branch was deployed. Future one-off content corrections should follow this pattern: targets live in the lib, not in the content modules. Keep the {id, slug} assertions, the unexpected-content abort, dry run by default, one transaction, the post-write re-scan and idempotency. On production, run via a temporary DEC-012 route that uses the same pure functions (GET = plan + `planHash`; POST needs an explicit confirm string plus the reviewed `planHash`), then delete the route.

**Addendum, 2026-09-28 — the drive-time route was used once and removed.** `/api/admin/dev/fix-drive-times` went live with release PR #30 (`41d666a`). The Owner ran it once on production at 2026-09-28 00:11 CT: GET dry run, planHash `db895ae4f17708a6`, 20 fields across 5 properties, then POST `success: true`, 20 written, and the re-check passed. The Owner verified all 5 live listings. The route was deleted in the follow-up PR. `src/lib/drive-time-fixes.ts` and the CLI pass in `scripts/fix-property-content.ts` stay; the route-only POST gate (`checkApplyRequest`, `DRIVE_TIME_CONFIRM`) was removed with it. A future run needs a new temporary route, following the pattern above.

### Supersedes
None

---

## DEC-017 — CI's Build job compiles the app only; database sync stays Vercel-only, and every route-tree code path must tolerate a build-time DB outage

Date: 2026-09-07
Status: Active
Area: Website | Cross-Workstream

### Decision
`.github/workflows/ci.yml`'s `Build` job runs `npm run build:app` (`prisma generate && next build`), a new script that is a strict subset of the production `build` script (`prisma db push --skip-generate && prisma generate && next build`). No CI job ever runs `build`, `prisma db push`, a migration, or a seed script — those remain exclusively Vercel's, using real production credentials Vercel alone holds. Separately, any code that runs unconditionally on every route (mounted in the root layout, e.g. `getChatTree()` via `ChatWidgetServer`) must catch its own database errors and degrade to a static fallback rather than throw — because Next.js may statically prerender that route at build time, and a thrown error there fails the *entire* build, not just one page.

### Reason
GitHub Actions' "Build" and "Lint" checks failed on every PR for months (confirmed identical failures on PR #16 and #17, unrelated to either PR's content — see `HIL_PROJECT_STATUS.md`'s prior "known broken, not blocking" entry). Root cause: `/sitemap.xml` and `getChatTree()` both queried Prisma directly at static-export time with no error handling, so they crashed against CI's intentionally-unreachable placeholder `DATABASE_URL` — and, less obviously, would have crashed a production build too during any transient DB outage at deploy time, since `getChatTree()` sits in the root layout and therefore executes for every statically-generated page, not just chat-widget-specific ones.

### Implications
- Never point a CI validation job at a real database, and never add `prisma db push` (or any write path) to a script a CI job runs — `build:app` exists specifically so `build` (Vercel-only) doesn't have to be touched or duplicated with drift risk.
- Any new server component or helper mounted in `src/app/layout.tsx` (or another shared layout) that reads the database must handle a failed query gracefully — it runs on literally every route, static or dynamic, and an unguarded throw there is a site-wide build/render failure, not a contained one. `getChatTree()`'s try/catch-and-fall-back-to-the-static-tree is the reference pattern.
- A public *page* that needs live DB data (as opposed to a layout-level component) uses the existing `export const dynamic = "force-dynamic"` + `unstable_cache`-wrapped-query pattern from [DEC-004](#dec-004--public-pages-read-prisma-directly-the-app-never-self-fetches-its-own-feed-route)/[DEC-005](#dec-005--cache-the-query-not-the-response-a-page-cannot-set-its-own-cache-control-on-vercel) instead — that pattern alone does not help a *layout*-level component, since making the whole root layout dynamic would force every route in the app to skip static generation.

**⚠️ Amended 2026-10-06 by [DEC-026](#dec-026--deployments-never-change-the-schema-migrations-are-version-controlled-applied-by-an-operator-and-enforced-by-a-read-only-release-gate).** The "database sync stays Vercel-only" half of this decision is obsolete: Vercel no longer syncs the schema either. `build` is now `npm run build:app`, and `prisma db push` runs nowhere. What stands unchanged: CI validation never touches a hosted database or receives its credentials, the four check names (`Lint`, `Type Check`, `Unit Tests`, `Build`) are stable, and layout-level code must tolerate a build-time database outage. The added `Migrations` check keeps to the same rule — it uses a throwaway MariaDB container on the runner.

### Supersedes
None

---

## DEC-018 — Unify HIL web/application and SEO workspace governance into this repository

Date: 2026-09-17
Status: Active
Area: Website | SEO | Blog | Cross-Workstream

### Decision
This repository (`/Volumes/Files and Cloud/Dropbox/VSCode/haveninlipa`) becomes the single
authoritative workspace for HIL's web/application, WordPress/blog, SEO governance, content
workflows, accessibility/QA, security/privacy/compliance, deployment, and technical
documentation — coordinated as roles in `CLAUDE.md` (see its "Unified Role Model" section),
not separate agents or workspaces. The SEO workstream's artifacts, decisions, and
completion history are migrated from the shared `/Volumes/Files and Cloud/Dropbox/VSCode/seo/content for HavenInLipa/`
workspace into `content/seo/` and `docs/HIL_SEO_SPECIFICATION.md`; that shared folder is
retired for active HIL work (see its own `MIGRATED_TO_HIL_WORKSPACE.md` marker).

### Reason
SEO governance for a live, revenue-generating property had drifted into a separate shared
multi-client workspace with its own status/decision/completion-log trio
(`SEO_PROJECT_STATUS.md`/`SEO_DECISIONS.md`/`SEO_COMPLETION_LOG.md`), already carefully
cross-referencing this repository's `HIL_DECISIONS.md`/`HIL_PROJECT_STATUS.md` by hand.
Splitting the two meant neither could see the other's open gates without a human manually
reconciling them — exactly the drift this decision log exists to prevent for the product
side alone. Three sibling client projects (AMC, NetCore, TribeMedSpa) underwent the same
consolidation the same day, for the same reason.

### Implications
- `content/seo/` (git-tracked, by explicit choice — see the folder's own `README.md` for
  why this differs from `About HIL/`'s gitignored posture) holds migrated `runs/`,
  standing `research/`, and `archive/` (the four original governance documents, each with
  a supersession notice prepended, preserved verbatim).
- `docs/HIL_SEO_SPECIFICATION.md` (also git-tracked) is the new focused SEO governance
  spec — facts/decisions/planned/deferred/assumptions/open questions/gates. It is
  distinct from `About HIL/HIL SEO Technical Specification.md` (moved to `docs/` 2026-09-27), which describes *how* the
  implementation works, not governance state.
- **This decision does not close, resolve, or reinterpret any open gate it inherits** —
  the `hil-seo`/Yoast cutover sequence, the article #6 redirect, the unconfirmed
  `stay_match_click` event, or any other item recorded as open in the migrated documents
  or `docs/HIL_SEO_SPECIFICATION.md` §19–20. It only relocates where they are tracked,
  into one place. (The Airbnb sibling cross-link risk, flagged during this migration as a
  discrepancy between the migration brief and `HIL_PROJECT_STATUS.md`'s then-current Active
  Gate, was separately confirmed complete by the Owner the same day, 2026-09-17 — see that
  document's Recently Completed. Recorded as closed by Owner confirmation, not by this
  decision or by the migration itself.)
- No DNS change, no merge with `pinasbnb-pro`, no booking-system change, and no WordPress
  production change (plugin install/activation, Yoast deactivation, cache purge, role
  change) resulted from this decision — it is a documentation and governance change only.
- The 25 pre-existing `SEO-DEC-###` identifiers are preserved exactly, not renumbered —
  see "Migrated SEO Decisions" below.

### Supersedes
None

---

## DEC-019 — HIL is PinasBNB's customer-zero/living-demo property; `haven-in-lipa.pinasbnb.pro` is a distinct comparison/pilot boundary

Date: 2026-09-17
Status: Active
Area: Cross-Workstream

### Decision
Haven in Lipa (`haveninlipa.com` / `blog.haveninlipa.com`) is PinasBNB's customer-zero /
living-demo property. `haven-in-lipa.pinasbnb.pro` is a separate, PinasBNB-owned
comparison/pilot application. Owner-confirmed 2026-09-17 (raised as an unverified
assumption during the DEC-018 workspace consolidation, since neither relationship had
appeared anywhere in HIL's own prior documentation).

### Reason
The 2026-09-17 workspace-consolidation task asserted this relationship as a premise;
nothing in `About HIL/` corroborated it independently, so it was recorded as a flagged
assumption pending confirmation rather than treated as fact. The Owner confirmed it the
same day.

### Implications
- HIL's identity as a real, independently operating rental business is preserved — it is
  not to be presented as an independent external PinasBNB customer, but transparent
  ownership (HIL as PinasBNB's own demo property) is fine to state plainly.
- No merge of HIL into `pinasbnb-pro`, no DNS cutover, and no change to
  `haveninlipa.com`'s booking system follows from this decision — the three properties
  (`haveninlipa.com`, `blog.haveninlipa.com`, `haven-in-lipa.pinasbnb.pro`) remain
  distinct and operational, per the 2026-09-17 consolidation's own constraint.
- Any future work that touches `haven-in-lipa.pinasbnb.pro`'s relationship to real HIL
  data (e.g., reading `GET /api/properties.json`) should be evaluated against this
  boundary and against [DEC-011](#dec-011--haveninlipacom-and-blogaveninlipacom-integrate-only-through-public-rest-apis)'s public-API-only integration pattern, not assumed to
  inherit it automatically — no such integration is confirmed to exist as of this
  decision.
- See `docs/HIL_SEO_SPECIFICATION.md` §1, updated to reflect this as a verified fact
  rather than an open assumption.

### Supersedes
None

---

## DEC-020 — Bookings are confirmed only after server-side pricing and Stripe PaymentIntent verification; the client never sets the amount

Date: 2026-09-27
Status: Active
Area: Website

### Decision
Every amount the guest pays is computed on the server. A card booking (or a guest-paid
additional charge) is confirmed/marked paid only after the server retrieves the Stripe
PaymentIntent and verifies it: `succeeded`, currency PHP, amount (and `amount_received`)
equal to the server-computed total, metadata matching the booking/charge it was created
for, and not already used by another booking/charge. The client says *what* it is paying
for, never *how much*. Implemented in [PR #23](https://github.com/cedcas/CedCasProperties/pull/23)
(merge `480053f`, deployed 2026-09-27) — `src/lib/booking-quote.ts` and
`src/lib/stripe-payment.ts`.

### Reason
A code review on 2026-09-27 found that `/api/bookings` auto-confirmed a card booking on
any client-sent `stripePaymentIntentId` string without asking Stripe, that
`/api/stripe/payment-intent` charged a client-sent amount, and that promo discounts were
computed from client-sent totals. Any of these let a tampered request produce a
confirmed booking that was underpaid or not paid at all.

### Implications
- Pricing logic has one home (`computeBookingQuote`); the PaymentIntent route and the
  booking route both call it, so the charged amount and the verified amount cannot drift.
- GCash/BPI bookings are unaffected in flow — they stay `pending` for manual admin
  verification — but are now stored with the server-computed price.
- Any new payment path (e.g. a future Stripe webhook or a new charge type) must use the
  same verifier and metadata builders rather than trusting client input.
- Residual gap until approved: no DB unique constraint on `stripePaymentIntentId` (a
  concurrent-request race remains; schema change needs Owner approval and would ship via
  the Vercel-build `prisma db push`), and no Stripe webhook. See
  [HIL Website Technical Specification](HIL%20Website%20Technical%20Specification.md) → Payment Verification.

### Supersedes
The earlier implicit behavior "a Stripe booking with a PaymentIntent id is auto-confirmed"
(Website spec, Key Features → Public Site) — auto-confirmation now requires verification.

---

## DEC-021 — GA4 runs only on the production hostname and never on admin routes; owner devices are tagged internal, not excluded

Date: 2026-09-27
Status: Active — merged into `dev` (PR #25), released to `main` via PR #30 (`41d666a`), **live on production** 2026-09-28
Area: Website | SEO | Cross-Workstream

### Decision
On `haveninlipa.com` (this repo), GA4 (`G-2SV2PXYB7T`) loads and sends only when:
(1) the browser's `location.hostname` is on an exact allowlist (`haveninlipa.com`,
`www.haveninlipa.com`), checked at runtime, and not a Vercel preview build
(`NEXT_PUBLIC_VERCEL_ENV !== "preview"`, a secondary check); and (2) the path is not
`/admin` or anything under it (or `/api`). gtag.js is not even fetched on admin page
loads, and `window['ga-disable-G-2SV2PXYB7T']` covers client-side navigation into admin.
`track()` is a no-op otherwise. A device that renders a signed-in admin page is marked
(`localStorage.hil_internal`) and its public-page hits carry `traffic_type: "internal"`.
It is tagged, not blocked. `/pay/[token]` stays tracked, with the token redacted. The only
way to send from a non-production host is an explicit `?ga_debug=1` (DebugView, flagged
`debug_mode`). Rules: `src/lib/analytics-config.ts`; wiring: `src/components/Analytics.tsx`,
`src/lib/analytics.ts`.

### Reason
The 2026-09-27 GA4 review found admin sessions (52 "Organic Search" sessions landing on
`/admin/*`/`/pay/*`), dev/preview/local hosts (7 sessions), and 4 test `booking_confirmed`
events (2026-08-09, `dev.` + a local machine) in the reports. The previous design sent
from every host and only stamped `debug_mode` on custom events off-production, which
relied on a GA4 Developer filter that was never Active and never covered automatic
`page_view`s. Why a hostname allowlist rather than `NEXT_PUBLIC_VERCEL_ENV === "production"`
alone: `dev.haveninlipa.com` is a Vercel Preview deployment on a custom subdomain, and
the env var depends on Vercel exposing system env vars to the client bundle. A hostname
check in the browser is correct even when env vars are missing or wrong. Why tag the owner
instead of disabling GA for them: GA4's Internal Traffic filter can be switched on, off or
into Testing in the UI, while hits that were never sent can't be recovered.

### Implications
- Owner GA4-UI steps (not code): set the **Internal Traffic** and **Developer** data
  filters Active (**done — Owner-confirmed Active 2026-10-04**); mark `generate_lead`
  (and `booking_confirmed`) as key events (**done — both report as key events in GA4,
  checked 2026-10-04**).
- Any new production hostname must be added to `ANALYTICS_HOSTS`, or GA silently goes dark
  there. Any new owner-only route tree must be added to `isTrackedPath`.
- GA4 data between 2026-08-09 and this deploy still contains admin/dev/test traffic.
  Segment by hostname/page path when reading it.
- `blog.haveninlipa.com` (WordPress) is outside this repo and this decision. Stay Match
  v1.0.2 applies the same tag-don't-drop idea to editor previews there.
- **Test bookings stay unlabeled in the DB — by Owner decision.** The Owner runs test
  bookings on `dev.haveninlipa.com` (a Vercel Preview deployment with its own database,
  DEC-013), so they never reach the production DB, and the hostname allowlist above means
  that host sends no GA4 events either. Any owner test booking made on production is still
  tagged `traffic_type: internal` via the admin-device marker. No `test_booking` event
  param was added.

### Proposal declined — `Booking.isTest` (Declined by Owner 2026-09-27; NOT implemented)
- **Was proposed:** an `isTest Boolean @default(false)` column on `Booking`, set by an
  admin-only toggle, to exclude test bookings from revenue/customer figures.
- **Why declined:** test bookings are made on `dev.haveninlipa.com`, whose separate
  database keeps them out of production data, and after this decision that host sends
  nothing to GA4, so a DB flag isn't needed. No schema change.

### Supersedes
The 2026-08-08 `track()` behaviour ("send from every host; stamp `debug_mode` off
`PROD_HOSTS` and rely on the Developer filter") in the Website spec → GA4 Analytics Events.

---

## DEC-022 — Unfinished checkouts are recorded before the booking exists and alerted after 10 minutes via Vercel Cron; `add_payment_info` is a funnel step, not a key event

Date: 2026-09-28
Status: Active — PR #32 (`cbfd123`), **live on production** 2026-09-28
Area: Website | Analytics

### Decision
When a guest reaches the payment screen (any method), the site writes a `CheckoutAttempt` (guest contact, stay, method, server-quoted total). `/api/bookings` links it to the booking it produced. An attempt with no booking after **10 minutes of inactivity** triggers **one** admin email per guest/stay. It is only an alert: **no dates are held** and no booking is created. The trigger is **Vercel Cron every 5 minutes** (`vercel.json`); GitHub Actions is a backstop only. GA4 gets `add_payment_info` on the same screen, as a funnel step. **It is not marked as a key event.**

### Reason
Booking #140 (2026-09-27): the guest paid by GCash at 11:15 AM PHT but tapped "I Paid" 53 minutes later. For that hour the Owner had a payment with no booking, no guest identity and no held dates. **Alert only after 10 minutes, not on every QR view (Owner choice):** normal bookings stay quiet. **Why not hold dates at the QR screen:** abandoned checkouts would block inventory and need expiry logic. The Owner chose the alert-only option. **Why Vercel Cron:** the repo's GitHub schedules deliver ~12% of `*/15` slots, with gaps of up to 3.5 h (see `sync-external-calendars.yml`). The Owner now has a paid Vercel plan that allows 5-minute schedules. **Why not a key event:** a key event counts as a conversion, so every abandoned checkout would inflate conversions. Abandonment is the *gap* between `add_payment_info` and `booking_confirmed`. The GA4 funnel starts at the `/book` page view, not at `book_click`, which also fires on the "I've Paid" button.

### Implications
- `CheckoutAttempt` holds guest PII: 30-day purge, no PII sent to GA4. Alert recipient is `customerservice@haveninlipa.com`.
- New time-sensitive cron jobs should use Vercel Cron in `vercel.json`. The three existing jobs still run on GitHub Actions / cron-job.org and could migrate later. That is not done.
- Keep `dev` merged up with `main`: building a branch that lacks the model makes the production-style `prisma db push` fail, rather than drop the table. *(Obsolete since [DEC-026](#dec-026--deployments-never-change-the-schema-migrations-are-version-controlled-applied-by-an-operator-and-enforced-by-a-read-only-release-gate): builds no longer push the schema, and a branch that is behind the dev database still builds.)*
- Possible later upgrade (not built): hold dates at the QR screen with a short expiry, if alerts prove insufficient.

### Supersedes
None

---

## DEC-023 — Blog front-end loading: one image lazy-loader (EWWW), Font Awesome off the critical path via a small plugin, theme untouched

Date: 2026-09-30
Status: Active — Owner-configured and uploaded 2026-09-30, **live** on `blog.haveninlipa.com` (blog post PageSpeed mobile 65 → 89)
Area: Blog | SEO

### Decision
- **One image lazy-loader:** **EWWW Image Optimizer** is the blog's only image lazy-loader. LiteSpeed "Lazy Load Images" is **OFF**. The post hero image is excluded from EWWW lazy load by class `size-haveninlipa-featured`.
- **CSS:** LiteSpeed **CSS Minify + CSS Combine ON**. "Load CSS Asynchronously" and UCSS stay **OFF**, because they can break layout and depend on QUIC.cloud.
- **Font Awesome:** the theme's full Font Awesome CSS is kept off the render-blocking path by the repo-owned **HIL Performance** plugin (`content/seo/runs/093026/hil-performance/`). It drops the theme's `<link>` at print time and loads the same file through a non-blocking loader. The theme's code is not modified.

### Reason
- **Single lazy-loader:** with two lazy-loaders active, excluding the LCP hero in one just handed it to the other. The placeholder stayed, and the score didn't move.
- **CSS Combine:** it cut four render-blocking first-party stylesheet requests to one.
- **Font Awesome:** it was the largest render-blocking request, about 1 s on slow 4G, for about 14 icons. Under CSS Combine it gets folded into the bundle unless its tag is removed outright.
- **Plugin rather than theme edit:** the theme source isn't in this repo. A plugin is versioned here, independently reversible (deactivate), and survives theme updates.

### Implications
- Any new above-the-fold image pattern needs its class added to EWWW's lazy-load exclusions, not LiteSpeed's.
- If the theme renames the `font-awesome` handle, the plugin silently does nothing. Re-check this after theme updates; the combined-CSS filename-hash test is in the Blog spec.
- Don't re-enable LiteSpeed lazy load, and don't add a `<noscript>` stylesheet fallback; LiteSpeed combines those.
- Further gains would need theme changes: trim the 8 Google Font styles, self-host fonts, or subset Font Awesome. That would be a separate, planned change.

### Supersedes
None

---

## DEC-024 — Every write that claims nights takes the inventory lock; a booking amendment is one transaction and keeps the agreed price

Date: 2026-10-01
Status: Active — released via PR #43. **Owner acceptance testing passed on `dev.haveninlipa.com` on 2026-10-01** (dev build `9eb9f76`, Preview environment, dev database). **Live on production since 2026-10-02** (merge `6aa5729`, deployment success, signed-out smoke checks passed; no logged-in amendment has been run on production). **The Owner approved the first-release policies on 2026-10-02** (section below); the released code already matched them, so approval changed no behaviour.
Area: Website

### Decision
- **Inventory lock.** Any write that claims nights — a new booking (`POST /api/bookings`) or an amendment — first takes `SELECT … FOR UPDATE` on the `Property` rows of the listing and all members of its inventory group (`src/lib/inventory-lock.ts`), then re-checks availability and writes inside that transaction. The check reads sibling bookings directly, not only their derived blocks.
- **Amendments are atomic.** The booking update, its sibling-block reconciliation, the unsent scheduled messages and the audit entry commit or roll back together. Only the booking and its own derived blocks are excluded from the availability check.
- **Price is preserved.** An amendment writes no financial field, makes no charge or refund, and creates no `AdditionalCharge`. A reference quote is shown for comparison only.
- **Eligibility.** Upcoming: all fields. In progress: contact, guests, check-out. Past: contact only. Cancelled: none.

### Approved first-release policies (Owner, 2026-10-02)
1. **Price:** the agreed price is preserved. Re-pricing and any recording of extra amounts or refunds are deferred — not built, not scheduled.
2. **Notification:** an amendment does not notify the guest automatically.
3. **Overdue reminders:** a reminder whose send time an amendment moves into the past is held, not sent. "Held" means the row is marked `skipped` with a reason and listed at review; staff send it by hand from the thread if still needed. It is not queued for later release.
4. **Eligibility:** as in the Decision above (upcoming / in progress / past / cancelled).
5. **Card charged but booking not saved:** handled manually. The guest gets the notice with the payment reference and the admin gets one alert. No automatic refund and no promised deadline.

**One known exception to policy 3.** A reminder the sending worker has already claimed when the amendment commits cannot be held. If its amended time is already due, it is sent. The amendment reports it as "being sent right now". Tracked as a follow-up in [HIL_PROJECT_STATUS.md](HIL_PROJECT_STATUS.md).

### Reason
- **Lock:** booking creation was check-then-insert with no lock. Two requests could both pass the check, and a transaction alone does not prevent that. A database test without the lock double-books every time.
- **Row locks rather than `GET_LOCK`:** row locks release on commit, rollback or connection loss. A named lock would stay held on a pooled connection.
- **One transaction for amendments:** the existing reconciler is safe on failure because it over-blocks. An amendment also *releases* nights, and a suppressed channel event must resume blocking them. Doing that after the commit would leave a window where it had not happened yet.
- **Preserve price:** the two 2026-09-17 precedents differ (#130 kept its paid total; #136 was increased after a separately collected payment), and no policy has been approved. Keeping the stored figures is the only option that cannot misstate what was paid.

### Implications
- New code that inserts or moves a booking must go through `withInventoryLock`. Work inside it must be database-only, because a deadlock retry can run it more than once.
- Deadlocks (InnoDB 1213) between the lock and a post-commit derived-block insert are expected and retried (`src/lib/db-retry.ts`): deadlocks only, 3 attempts, database-only work. Do not remove the retry or widen it to other errors. Verified against the production engine, MariaDB 11.8.9 / InnoDB.
- A card booking that loses the race after payment now gets a 409 with its payment reference, an `AdminLog` entry and one admin alert email (`src/lib/paid-unavailable.ts`), instead of a double booking.
- After a date change the stored `nightlyTotal` no longer equals nights × rate.
- Moving a cancelled booking back to pending/confirmed (`PUT /api/admin/bookings/[id]`) takes the same lock and check; it is refused with 409 if the dates are gone. Other status transitions are unchanged.
- A reminder is too late to stop once the sending worker has claimed it and re-read the booking. Amendments report such a reminder as in flight; they do not promise it was stopped.
- Scheduled-message delivery is now at-most-once: an interrupted send is marked `failed`, not re-sent.
- A card payment whose booking could not be saved is handled by hand (policy 5). Refund timing and the 6% card fee are settled case by case; the site only records it and alerts the admin.

### Supersedes
None

---

## DEC-025 — Footer credit brand standard: Powered by NetCoreSolutions.com, no GeneratePress branding

Date: 2026-09-29
Renumbered: was DEC-023 on `dev` until 2026-10-02. It clashed with the blog-loading decision already recorded as DEC-023 on `main`, so this one took the next free number. Commit `18bcdc4` and PR #37 still say DEC-023 in their titles.
Status: Active. **Main site: LIVE on production 2026-10-06.** PR #37 merged into `dev` 2026-09-30 (`6083e7f`); released to `main` by PR #63 (merge `2ffacaa`, Production deployment `6886658355` success, live footer verified on haveninlipa.com). **Blog: LIVE 2026-10-06.** Applied on the live blog 2026-10-06 by direct edit of the live theme files over SSH: `footer.php` credit line, `main.css` (0.875rem + `a.footer-credit` rules), `style.css` Version 1.0.1. A pre-change backup of the three files (with checksums) is kept on the hosting account outside the web root; location is in the Owner's notes, not this repo. `php -l` clean; LiteSpeed purged and object cache flushed; verified over HTTP on the blog home, a post and the 404 page (one credit link each, no GeneratePress, new CSS served). Not visually checked in a browser; Hostinger CDN not separately flushed.
Area: Website | Blog | Brand

### Decision
Owner brand standard for all of Cedric's sites, effective 2026-09-29: every site carries a subtle footer credit, "Powered by NetCoreSolutions.com", written as one word with no spaces. No GeneratePress branding anywhere: footer, theme metadata or visible UI.

**Reference: the live footer on https://tribemedspa.com, as fetched 2026-09-29, HTML plus its theme CSS.** Copy it exactly, except for colour, where each site uses its own muted footer gray. What the live TMS footer does:
- **Markup:** `<div class="tms-footer__legal"><div class="tms-footer__credit">© 2026 Tribe Med Spa<br><a href="https://netcoresolutions.com">Powered by NetCoreSolutions.com</a></div><nav class="tms-legal-nav">Privacy Policy · Terms & Conditions</nav></div>`.
- **Link scope:** the **whole phrase** "Powered by NetCoreSolutions.com" is the link, with no `target`/`rel`.
- **Size:** the whole legal row is `font-size: 0.875rem` (14px): copyright, credit and legal links.
- **Colour and hover:** text and link share the muted footer colour (TMS `#4a4a4a`), with `text-decoration: none`. On `:hover` and `:focus-visible` the link turns the stronger text colour (TMS `#1a1a1a`) and gets `text-decoration: underline`.
- **Placement:** last row of the footer, under a 1px top border. `display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:1rem`. The credit block (copyright, then the credit on a second line) is on the left and the legal nav on the right.
- **Mobile (`max-width: 768px`):** the row becomes `flex-direction: column; text-align: center`, and the legal list is centred.

The original Owner brief linked only the domain. The live TMS footer, now the authoritative reference, links the whole phrase, so HIL follows TMS.

### Reason
A consistent, low-key attribution across every property the Owner runs, without competing with the site's own brand or conversion elements.

### Implications
- **Main site:** `src/components/layout/Footer.tsx`, bottom legal row.
  - The row is `flex flex-wrap items-center justify-between gap-4 text-[14px] text-white/55 max-[768px]:flex-col max-[768px]:text-center`, i.e. stacked and centred at ≤768px.
  - Left block: copyright, `<br />`, then `<a href="https://netcoresolutions.com">Powered by NetCoreSolutions.com</a>`.
  - The link inherits white/55 and is `no-underline`. On hover/focus-visible it becomes `text-white/85` (HIL's footer hover colour) plus underline.
  - Privacy/Terms stay on the right and are now 14px, since the whole row is 14px as on TMS (was 12.5px). Their hover is unchanged.
  - `NETCORE_CREDIT_URL` is guarded by `src/lib/__tests__/footer-credit.test.ts`.
- **Main-site coverage:** every public page that renders `<Footer />` has the credit. It is deliberately **not** on `/admin/*` (Owner-only UI) or on `/pay/[token]` (a noindex, single-purpose payment screen with no site footer).
- **Blog (`haveninlipa-blog` theme):**
  - `footer.php` gets `<br><a class="footer-credit" href="https://netcoresolutions.com">Powered by NetCoreSolutions.com</a>` inside the `.footer-bottom` copyright `<p>`.
  - `assets/css/main.css` gets `.footer-bottom { font-size: 0.875rem }`, plus `a.footer-credit` in the blog's muted footer gray `rgba(255,255,255,0.5)` with no underline. On hover/focus it becomes `var(--color-primary-light)` plus underline.
  - Mobile stacking and centring at ≤768px already exists in the theme.
  - The live `footer.php` has drifted from the Dropbox source, so apply via Theme File Editor rather than reinstalling the old source.
- **GeneratePress:** as of 2026-09-29 there is no GeneratePress branding in the repo. The only old mention was a `CLAUDE.md` note, now reworded; the remaining mentions are these decision records and a test that asserts its absence. There is none on the live blog either, and `/wp-content/themes/generatepress/` returns 404. Structural references (e.g. a `Template: generatepress` child theme, class names) would be acceptable on other sites, but HIL has none. Re-check whenever a theme changes.
- A new site, or a footer rewrite, must keep this credit. Do not make it more prominent (no logo, no larger type, no accent colour at rest) without an Owner decision.
## DEC-026 — Deployments never change the schema; migrations are version-controlled, applied by an operator, and enforced by a read-only release gate

Date: 2026-10-06
Status: Active — **complete and live on production since 2026-10-06** (PR #57, merge `3798482`). Dev baselined 09:50 UTC and production 10:17 UTC the same day, both metadata-only; Owner acceptance on `dev.haveninlipa.com` (build `09f04b9`) passed before the merge
Area: Website | Cross-Workstream


### Decision
- **Builds do not write.** `npm run build` is `npm run build:app` (`prisma generate && next build`). `prisma db push` is removed from every automatic path and is not replaced by `prisma migrate deploy` in the build.
- **Schema changes are migrations.** `prisma/migrations/` is the history. `20261005000000_baseline` reproduces the schema as it stood on production on 2026-10-05; the existing dev and production databases are *marked* as having it (`prisma migrate resolve --applied`, a metadata write), never re-created from it.
- **Migrations are applied by a person, on purpose.** `scripts/db-migrate.mjs` is the only entry point: it confirms the database with the server, requires the reviewed commit, lists pending migrations and applies only those named, compares the real schema with one built from the migrations before and after, records the run, and stops on any failure without marking anything applied. It runs on an operator machine that can reach Hostinger. There is no migration workflow and no migration endpoint.
- **Order is enforced by a gate, not by timing.** Vercel's build runs `vercel-build`, which adds `scripts/migration-gate.mjs`: a read-only check that every migration in the commit is applied to that environment's database. If not, the build fails and the previous deployment keeps serving. So the release order is: review → migrate → merge.
- **Schema changes are backward compatible** (expand, then contract in a later release), because old code runs against the new schema between "migrate" and "merge".

Runbook: [HIL_MIGRATION_RUNBOOK.md](HIL_MIGRATION_RUNBOOK.md).

### Reason
- `db push` on every deploy made each release a schema operation against production, with no review of the SQL, no history, and a data-loss prompt as the only guard ([DEC-013](#dec-013--dev-and-production-use-separate-hostinger-databases-smtpstripeblob-stay-shared)'s incident).
- It was not the no-op it was believed to be. `GuestMessage.messageId` is `VARCHAR(998)` with an index; InnoDB caps index keys at 3072 bytes, so MariaDB stores a 768-character prefix index. `schema.prisma` did not declare the prefix, so Prisma saw a difference on every run and **dropped and recreated that index on every deployment**, on production and dev. Found 2026-10-05 by diffing both databases against the schema; fixed by declaring `@@index([messageId(length: 768)])` — a schema-file correction with no database change.
- A GitHub job and a Vercel build triggered by the same merge run independently, so "run the migration in CI on merge" does not order the release. Failing the build until the migration is applied does.
- GitHub-hosted runners were not adopted as the migration host: their reach to Hostinger is unverified ([DEC-012](#dec-012--hostinger-blocks-direct-db-access-from-outside-vercel-one-off-prod-scripts-run-via-a-temporary-admin-gated-route)) and it would put the production database credential in a public repository's secret store. A workflow that might not work was not left behind.
- The baseline was put in production's physical column and index order (columns added by `db push` over time sit at the end of their tables), so a database built from migrations dumps byte-identical to production. Prisma ignores column order; future tooling may not.

### Implications
- Never add a schema-writing command to an install hook, `build`, `build:app`, `vercel-build`, `vercel.json`, or any workflow. `src/lib/__tests__/build-safety.test.ts` fails if one appears. The Vercel dashboard's Build/Install Command overrides must stay off — an override would bypass the gate.
- **Current builds are safe; old commits are not.** Builds of `3798482` or any later commit are safe: they run only the read-only gate. Rebuilding a commit **older than `3798482`** still runs `prisma db push` (a push to a stale branch → dev database; Vercel's Redeploy on an old Production deployment → production).
- **Rollback means reusing an existing deployment** (Vercel Instant Rollback / Promote), which rebuilds nothing. Never roll back by rebuilding an old commit, and never by restoring `db push`.
- **Reverting the PR that introduced this restores `db push` on every deploy.** To disable the gate in an emergency, set `vercel-build` to `npm run build:app` in a new commit instead.
- A new environment or database must be baselined (or built with `prisma migrate deploy`) before a Vercel build can succeed against it.
- Never edit an applied migration — the gate compares checksums and blocks. The baseline's checksum is pinned in the guardrail test.
- `prisma migrate status`/`deploy` compare history rows only. Schema equivalence is checked separately (`db-migrate.mjs`'s drift check; CI's **Migrations** job for `schema.prisma` vs migrations).
- An index on a long string column must declare its prefix length in `schema.prisma`.
- Local `.env` (changed 2026-10-06): `DATABASE_URL` is the dev database; production is under `PRODUCTION_DATABASE_URL`, read only by the operator command when named explicitly. Bare `prisma migrate dev` / `db push` / `migrate reset` are still not to be run — they would alter the shared dev database. Use `npm run db:migrate -- new` (loopback only).
- The **Migrations** CI check uses a throwaway MariaDB container and is a required check on `main` since 2026-10-06, alongside the original four.
- **`_prisma_migrations` is permanent.** Dropping it, restoring a production dump, or putting `db push` back into a build are not routine rollbacks; each needs explicit Owner approval.
- Operational follow-ups, not part of this decision's completion: migrations run from the Owner's Mac only (single point of dependence), and the DEC-012 connectivity question is still open.
- MariaDB DDL is not transactional: a failed migration can be partly applied, and rolling the application back does not undo a migration. Recovery is manual and documented in the runbook.

### Supersedes
Amends [DEC-017](#dec-017--cis-build-job-compiles-the-app-only-database-sync-stays-vercel-only-and-every-route-tree-code-path-must-tolerate-a-build-time-db-outage) (its "database sync stays Vercel-only" half — the CI-isolation half stands). Updates the build-command guidance in [DEC-013](#dec-013--dev-and-production-use-separate-hostinger-databases-smtpstripeblob-stay-shared) and [DEC-022](#dec-022--unfinished-checkouts-are-recorded-before-the-booking-exists-and-alerted-after-10-minutes-via-vercel-cron-add_payment_info-is-a-funnel-step-not-a-key-event).

## DEC-027 — Guest advance notice is a separate policy layer, set per listing, in Manila time; a short grace applies only at final submission

Date: 2026-10-12
Status: Active — **Owner-approved 2026-10-12; complete and live on production the same day** (PR #74 `a372f1a`: rule, migration on dev and production; PR #76 `bc3bd40`: admin Booking Settings and picker `min`). All 5 listings are set to same day with an 11:30 PM cutoff.
Area: Website

### Decision
- **Today floor.** The server refuses a guest check-in earlier than today in `Asia/Manila`, for every payment method. Both date pickers use the Manila date.
- **Per-listing settings.** `Property.advanceNoticeDays` (0, 1, 2, 3 or 7; default 0) and `Property.sameDayCutoffMinutes` (minutes after Manila midnight, null = none; applies only when notice is 0). The Owner chose per listing over one setting per house (2026-10-12). Defaults change nothing except the today floor.
- **Where the rule lives.** `src/lib/booking-policy.ts`, pure and clock-injected. It is called by the three guest routes (`/api/stripe/payment-intent`, `/api/checkout-attempts`, `/api/bookings`) and the public `/api/availability/[slug]`. It is **not** in `computeBookingQuote` or `src/lib/availability.ts`.
- **Grace.** Payment-intent and checkout-attempt calls enforce strictly. The final `POST /api/bookings` lets a guest through who reached the payment screen before a deadline and submits within 30 minutes of it (Owner-approved length), measured from the verified PaymentIntent's creation (card) or the linked `CheckoutAttempt` (GCash/BPI). The today floor has no grace.
- **Card paid outside the grace window** follows DEC-024 policy 5: no booking, guest gets the payment reference, admin gets one alert, no automatic refund.

### Reason
- The only guard against a past check-in was the date picker, and it used the UTC date, so from 12:00 AM to 7:59 AM in Lipa it offered yesterday; the server accepted any date whose nights were free.
- `computeBookingQuote` also prices the admin reference quote, and the availability service backs admin amendments, reactivation of cancelled bookings and the iCal export. An admin action must never be subject to guest advance notice.
- A guest can reach payment before a cutoff and finish after it. Refusing then strands a payment already made.
- The earliest check-in depends on the time of day, so it is served by a route and never baked into a cached page ([DEC-005](#dec-005--cache-the-query-not-the-response-a-page-cannot-set-its-own-cache-control-on-vercel)).

### Implications
- These are rules for direct bookings only. Airbnb's advance notice is configured in Airbnb; iCal feeds carry dates, never policies.
- Any new guest route that prices or saves a stay must call `assertBookingPolicy`. Admin routes must not.
- `assertBookingPolicy` returns a typed outcome (`ok` / `too_soon`). Instant Booking adds `requires_approval` there; callers switch on `code`.
- Settings are edited in Admin → Edit Property → Booking Settings and validated by `parseBookingPolicyInput`: notice 0/1/2/3/7 days; cutoff every half hour from 6:00 AM to 11:30 PM or none (the Owner's first choice, 11:30 PM, set the range). The copy-to-house helper writes the same two values to the other listings in the inventory group; each changed listing gets an `AdminLog` entry.
- The cutoff minute itself is already too late (a 10:00 cutoff closes tonight at 10:00). The grace window also covers a notice period rolling over at midnight.
- Route tests that post a stay must pin the clock; a fixed past date is now refused.
- Schema change ships migrate-first ([DEC-026](#dec-026--deployments-never-change-the-schema-migrations-are-version-controlled-applied-by-an-operator-and-enforced-by-a-read-only-release-gate)): `20261012184848_add_property_advance_notice`, additive.

### Supersedes
None

---

## DEC-028 — Instant Booking is per listing; a booking request holds no dates until it is paid, and is paid through a link after approval

Date: 2026-10-12
Status: Active — Owner-approved 2026-10-09 (design) and 2026-10-12 (open decisions). **Live on production since 2026-10-13 00:49 UTC** (PR #78, merge `206dbde`; migration on dev and production). All 5 listings are On. Owner acceptance test not yet run; no listing has been switched to Off.
Area: Website

### Decision
- **Mode per listing.** `Property.instantBookingMode`: `on` (default; the site's behaviour until now), `off` (every booking is a request the Owner approves first), `auto` (instant for trusted guests only; stored but not offered until guest verification exists).
- **Seven statuses.** `requested`, `approved`, `pending`, `confirmed`, `declined`, `expired`, `cancelled`. `BLOCKING_BOOKING_STATUSES` stays `["pending", "confirmed"]`: a request (`requested`/`approved`) never blocks the calendar, sibling listings or the Airbnb export.
- **Approval is permission to pay, not a hold.** Approving re-checks availability and emails a payment link. Dates are claimed, under the inventory lock ([DEC-024](#dec-024--every-write-that-claims-nights-takes-the-inventory-lock-a-booking-amendment-is-one-transaction-and-keeps-the-agreed-price)), only when the guest pays: GCash/BPI "I've Paid" → `pending`; verified card → `confirmed`.
- **Time limits.** A request waits 24 hours for a decision; a payment link is valid 24 hours. Both end sooner at the listing's booking deadline for that check-in ([DEC-027](#dec-027--guest-advance-notice-is-a-separate-policy-layer-set-per-listing-in-manila-time-a-short-grace-applies-only-at-final-submission)). Advance notice applies to a request exactly as to a booking.
- **Unverified payment.** A GCash/BPI booking still `pending` 24 hours after "I've Paid" raises one admin alert. Nothing is released automatically.
- **No confirmation without payment.** The admin status control cannot approve, decline, or move an approved request to `pending`/`confirmed`. `declined` and `expired` are final.
- **Correct, then approve.** An unapproved request may have its guests, dates or listing changed, and its total is re-quoted. A booking that already holds dates still keeps its agreed price (DEC-024 unchanged).
- **Refund for a lost race.** Card: existing paid-but-unavailable handling. GCash/BPI: refused, guest told, `AdminLog`, one alert; the Owner refunds by hand.

### Reason
- The Owner wants to vet some stays before taking money, without blocking the calendar for guests who never pay. A request that held dates would let anyone block a house for free.
- A submitted GCash/BPI payment must hold dates, or a guest who has paid could lose them to someone else while the payment waits to be verified (the booking #140 situation, [DEC-022](#dec-022--unfinished-checkouts-are-recorded-before-the-booking-exists-and-alerted-after-10-minutes-via-vercel-cron-add_payment_info-is-a-funnel-step-not-a-key-event)).
- A payment link, not a card hold at request time: a hold works only for cards, ties up money for a request that may be declined, and would change payment verification for every card booking. Additional charges already use pay-by-link.
- `Booking.status` is a string and the blocking list is an allowlist, so the new statuses needed no change to existing rows and are non-blocking by default.

### Implications
- **Amends [DEC-002](#dec-002--availability-is-centralized-in-one-service-blocking-statuses-are-pending--confirmed):** `pending` now means "GCash/BPI payment submitted, awaiting verification", never "unpaid request". The blocking list itself is unchanged.
- Code that reads `Booking.status` must not treat "not cancelled" as "a real booking". Use `bookingBlocksAvailability`, `isOpenRequest` or `isClosedBooking` from `src/lib/booking-status.ts`.
- The guest payment routes (`/api/stripe/payment-intent`, `/api/checkout-attempts`) refuse a listing that requires approval, so approval cannot be bypassed by calling them directly. A card intent for an approved request is created only from its payment token (`kind: "booking_payment"`).
- A request's stored total excludes the card fee; the payment link adds it. A promo code's use is counted when the request is paid.
- GA4: a request fires `booking_request` (not a key event). `booking_confirmed` and `purchase` fire on the payment-link page. `/pay/booking/<token>` is redacted from `page_location`.
- New admin routes enforce `checkPermission("bookings")`. The older admin routes still check only for a session (Next #17).
- `Booking.stripePaymentIntentId` is now unique, closing the residual race in [DEC-020](#dec-020--bookings-are-confirmed-only-after-server-side-pricing-and-stripe-paymentintent-verification-the-client-never-sets-the-amount).
- A listing switched while a guest is mid-checkout: On → Off still takes a verified card payment, or a GCash/BPI guest who reached the payment screen within 2 hours, as an instant booking. Off → On refuses a request from a stale form and sends the guest to payment.
- Migration `20261012223750_add_instant_booking_requests`, additive, migrate-first ([DEC-026](#dec-026--deployments-never-change-the-schema-migrations-are-version-controlled-applied-by-an-operator-and-enforced-by-a-read-only-release-gate)).

### Supersedes
None. Amends DEC-002 (meaning of `pending`).

---

## DEC-029 — Haven AI answers only from tool results, ships flag-off by default, and is capped and killable

Date: 2026-10-14
Status: Active — built on `feature/haven-ai-h1-101426`, `HAVEN_AI_ENABLED` unset in every environment at merge time (default OFF). Implementation refined 2026-10-14 on `fix/haven-ai-polish-101426` and again on `fix/haven-ai-guardrails-101426`, 2026-10-15 on `fix/haven-ai-freetext-reset-101526`, 2026-10-16 on `fix/haven-ai-checkout-date-101626`, 2026-10-22 on `hil-pm/haven-property-list-102226`, 2026-10-23 on `hil-pm/haven-listing-grouping-102326` and `hil-pm/haven-sikat-102326`, 2026-10-23 on `hil-pm/haven-wording-102326`, 2026-10-26 on `hil-pm/haven-socials-102626`, 2026-11-13 on `fix/haven-dates-tagalog-111326`, 2026-11-13 on `fix/haven-tl-capacity-111326`, and 2026-11-13 on `fix/haven-lang-leak-111326` (not new decisions — see notes below).
Area: Website

### Implementation note (2026-11-13 English replies stay English, Tagalog date-only questions use the date — addendum)
Regressions found in a dev test pass run right after the capacity/Libre/single-date fix
immediately below shipped (`/workspace/hil-prompts/111226/dev-test-after-112.txt`, lang set
per message):
1. **An explicit `lang: "en"` reply leaked Tagalog.** "Hi Haven, which listing fits 2
   adults on 11/28?" (`lang: "en"`) got "Provisional lang ito, kukumpirmahin sa checkout."
   — the Tagalog standard caveat, verbatim — and a separate `lang: "en"` reply said "Here's
   what's bakante for Sat, Nov 28..." — even though `system-prompt.ts` already pairs each
   language with its own caveat and bans mixing in Tagalog words. Fixed two ways:
   `stripTagalogWordsInEnglish()` (English-mode only, unchanged call site) gained a literal
   swap of the Tagalog caveat for `PROVISIONAL_CAVEAT_EN` and a `"bakante" → "available"`
   entry in its word map; and `fixLibreAvailabilityWording()`'s call site in
   `chat-service.ts` is now skipped entirely in English mode (belt-and-suspenders — "libre"
   never legitimately appears in English prose anyway).
2. **A Tagalog date-only availability question dropped the resolved date entirely.** "May
   bakante po ba sa 28 ng Nobyembre?" (a date, no guest count yet) got "Tinitingnan ko muna
   kung aling property ang gusto ninyo!" followed by the full listings overview (every
   property, base rate) — the generic overview answer, ignoring the date the guest actually
   asked about, even though `dateContextNote()` had already handed the model the resolved
   range. A near-identical case the model got right ("2 adults, 28 Nov") always had a guest
   count attached — same "prompt alone isn't reliable enough" precedent as
   `ensureCapacityStated()` above. Fixed with a new pair: `isAvailabilityQuestion(message)`
   (new export, `property-resolver.ts`, narrow regex — "available"/"availability"/"vacant"/
   "open"/"bakante"/"libre pa ba" — deliberately scoped so an unrelated question that
   happens to mention a date, e.g. a check-out-time question, never fires it) and
   `ensureDateAcknowledgedBeforeGuestCount(text, applies, stayLabel, lang, isEnglish)`
   (`post-process.ts`): `chat-service.ts` computes `applies` once (a date resolved
   pre-call, no guest count known yet, no single property already uniquely identified, not
   an overview question, and the message reads as an availability question), and if the
   final reply doesn't already state the resolved `stayLabel` verbatim, the WHOLE reply is
   replaced with a date-stating, guest-count-asking sentence.
3. **A near-identical case that DID state the date had awkward wording instead.** "May
   available po ba sa Dec 12?" got the right general shape (state the date, ask guest
   count) but via a roundabout filler — "Tinitingnan ko muna kung ilan tao kayo, para
   mahanap ang tamang property para sa inyo" ("let me first see how many of you there are,
   so I can find the right property") — and the informal "mo" pronoun instead of the
   respectful "po"/"ninyo" register Haven otherwise keeps ("...ang dating mo, tama ba?").
   `ensureDateAcknowledgedBeforeGuestCount()` above is a no-op for this case (the reply
   already states the resolved `stayLabel`) — this bug was wording-only. Fixed with two
   narrow, exact-phrase backstops: `fixGuestCountFillerPhrasing(text, lang)` swaps the
   filler sentence for a bare "Ilan po kayong bisita?"/"Ilan ga kayo?";
   `fixInformalDatingMo(text)` swaps "dating mo" for "dating ninyo".
- **Tests:** suite 4,872 → 4,932 (60 new): `stripTagalogWordsInEnglish` (the caveat swap,
  the "bakante" word-map entry), `fixGuestCountFillerPhrasing`/`fixInformalDatingMo` (exact-
  phrase swaps, Batangueño variant, no-op when absent), `ensureDateAcknowledgedBeforeGuestCount`
  (EN/TL replacement, no-op when `applies` is false, no-op when there's no `stayLabel`,
  no-op when the reply already states the resolved range), `isAvailabilityQuestion`
  (EN/TL/BTG detection, no false-positive on an unrelated dated question), and end-to-end
  `chat-service.test.ts` cases reproducing the exact reported messages through the full
  `handleHavenChat()` pipeline. `npm run lint`, `tsc --noEmit`, and `vitest run` all clean
  (243 files / 4,932 tests).

### Implementation note (2026-11-13 capacity question always answered + "Libre" banned + single-date asks only guest count — addendum)
Remaining bug after the "dated-question handoff + Tagalog guest-count wording" fix
immediately below, found testing live on `dev.haveninlipa.com /api/haven/chat` with
`lang: "tl"`:
1. **The exact same Owner-reported capacity question still skipped the capacity half.**
   "Ilang tao ang kasya sa Cozy 1BR? May bakante ba sa 12/5?" (and the same question with a
   "Hello po," greeting prefixed) answered only the availability half, even though the
   capacity-question context note below (`buildCapacityQuestionContextNote()`) already
   handed the model the property's exact `maxGuests` and told it not to skip the question.
   A prompt instruction alone proved unreliable for this case. Fixed with a new
   deterministic `ensureCapacityStated()` backstop in `post-process.ts`: `chat-service.ts`
   now resolves, once, the same `isCapacityQuestion(latestMessage)` AND unique-property
   check the context note itself uses (`capacityQuestionListing`/`capacityQuestionLabel`),
   and after the model generates its reply, if that reply doesn't already state the exact
   capacity number in a capacity-sounding phrase ("kasya hanggang N", "sleeps/fits up to
   N", "max... N", "N guests/tao/pax max" — checked so a correct answer is never
   duplicated), the guaranteed sentence is prepended: "Kasya hanggang N tao ang
   `<listing>`." (Tagalog/Batangueño) or "`<listing>` sleeps up to N." (English). This now
   makes the guarantee independent of model behavior entirely, rather than relying on the
   model reliably following an instruction.
2. **"Libre" was used to mean "available."** The same live reply said "Libre ang Cozy 1BR
   Haven para sa Sabado, Dis 5 → Linggo, Dis 6, 2026 (check-out) · 1 gabi" — "libre" means
   "free of charge," not "available"/"vacant" ("bakante"), so it reads as a pricing claim.
   Fixed with a new `fixLibreAvailabilityWording()` backstop (and a paired
   `AVAILABILITY_WORDING_RULE` prompt instruction): "libre" is rewritten to "bakante"
   whenever it appears within 80 characters of an availability-sounding word ("para sa",
   "check-in"/"check-out", "gabi", "petsa", "available", "bakante", "vacant"), so an
   unrelated, legitimate "libre" (e.g. "libre ang parking," free parking) is left
   untouched.
3. **A single-date default got an extra, contradictory stay-length question.** "Tinitingnan
   ko muna kung available kami sa Disyembre 12! Pero kailangan ko munang malaman: ilan po
   kayo, at gaano katagal ng stay ninyo?" asked BOTH the still-unknown guest count AND how
   long the stay is — but a bare single date with no check-out of the guest's own already
   defaults to exactly 1 night (`resolveDates()`'s `singleDateDefault`, unchanged from the
   2026-10-19 rule), so the stay-length half contradicts that default and should never be
   asked. Fixed with a new `dropStayLengthQuestionWhenSingleDate()` backstop (and a paired
   `NO_STAY_LENGTH_QUESTION_WITH_SINGLE_DATE_RULE` prompt instruction): when
   `singleDateDefault` is true and the reply contains a stay-length question ("gaano
   katagal... stay/titigil/titira", "how long will you stay/are you staying/is your
   stay"), the whole sentence containing it is dropped; since that sentence often also
   carries the still-needed guest-count question in the same breath ("ilan po kayo, at
   gaano katagal..."), a bare guest-count-only ask ("Ilan po kayong bisita?"/"How many
   guests?"/btg "Ilan ga kayo?") is re-added if the drop removed it too. The existing
   `ensureSingleNightNudge()`'s "want to add more nights?" line is unaffected and still
   runs afterward.
- **Tests:** suite 4,791 → 4,872 (81 new): `fixLibreAvailabilityWording` (EN marker words,
  capitalization, the unrelated "libre ang parking" no-op), `ensureCapacityStated` (EN/TL
  sentence construction, no-op when `applies` is false, no duplicate when already stated
  correctly in either phrasing, no-op when `maxGuests` is 0), `dropStayLengthQuestionWhenSingleDate`
  (EN/TL compound-question drop + guest-count-ask fallback, no-op when `applies` is false,
  no-op when there's no stay-length question, keeps an existing separate guest-count
  sentence intact, the Batangueño-only ask), the three new `system-prompt.ts` rules, and
  end-to-end `chat-service.test.ts` cases reproducing the exact reported messages (EN and
  TL) through the full `handleHavenChat()` pipeline. `npm run lint`, `tsc --noEmit`, and
  `vitest run` all clean (243 files / 4,872 tests).

### Implementation note (2026-11-13 dated-question handoff + Tagalog guest-count wording — addendum)
Production/live-API incident (Nov 13, 2026): a headless test inside the blog embed
(`/embed/haven`, `lang: "auto"` — the `ChatWidget` default), "Hi Haven, which listing fits
2 adults on 11/28?", got the generic `NO_ANSWER_FALLBACK` handoff ("Let me get you to a real
person for this one…") with no AI answer, while the identical text via a direct
`/api/haven/chat` call with `lang: "en"` got a real quote. A second live-API case, "Is
anything open 28/11 for 2 adults?", wasn't understood at all (asked the guest to clarify),
and a separate reply pushed the 11-guest "Mickey in Lipa — Family House" as the fit for a
2-adult group. Two independent root causes, both fixed without changing the decision itself:

1. **`property-resolver.ts`'s `scoreListing` had a bare-digit false-positive.** A listing's
   slug carries its capacity as a literal numeric token (e.g.
   `mickey-in-lipa--family-house--sleeps-11` contributes the token `"11"`), and the token-
   overlap scorer counted ANY matching bare number from the guest's query — including a
   digit that was actually part of a date ("11/28") — as a real match, with zero regard for
   whether it came from an actual guest-count phrase. This alone made "which listing fits 2
   adults on 11/28?" resolve uniquely to the 11-guest Family House (explains the second
   symptom above) and, on the embed path, injected a `buildPropertyContextNote` instruction
   locking the model onto that one wrong property instead of letting `find_stay` naturally
   survey every listing. Fixed by excluding bare-digit tokens from the plain overlap count
   entirely — a number may now ONLY ever contribute via the existing, already-guarded
   `CAPACITY_BONUS` path, which itself now also requires some other real name/alias token to
   already have matched (`score > 0`) before it can apply, so a number can disambiguate
   among already-matching listings (e.g. "mickey 15") but can never be the sole reason a
   listing matches a date, price, or any other unrelated digit string.
2. **Nothing forced the model to settle on an answer for a dated+guest-count question.**
   `chat-service.ts` already pre-resolved the date (`resolveDates`) and the guest count
   (`parseGuestCount`) before calling the model, but — unlike the property-overview fix
   (2026-10-22, below) — nothing forced an actual `find_stay` tool call, so the model was
   free to exhaust `MAX_TOOL_ROUNDS` without ever producing final text (a Haiku tool-use
   turn commonly carries no accompanying text), landing on the generic
   `NO_ANSWER_FALLBACK` even after real availability data had already been fetched. Fixed
   with two layers, mirroring the existing `isOverviewQuestion`/`forceToolName` pattern:
   `shouldForceFindStay` forces `find_stay` on round 0 whenever a date AND a guest count are
   already resolved this turn and no single property is already uniquely named (a uniquely
   named property keeps its own existing "call `get_quote` now" instruction instead); and a
   new `buildDeterministicFindStayReply()` builds a plain reply straight from this turn's own
   `find_stay` tool result — reusing the real booking-link/short-name/price-guard pipeline
   that already runs on every reply — used ONLY as the last-resort replacement for
   `NO_ANSWER_FALLBACK` when the model's own final text still comes back empty. A genuinely
   answerable dated question can now never be handed off just because the model went quiet;
   a real handoff (24+ guests, a kids question, a genuine tool/provider error) is unaffected.
3. **Numeric/named date formats widened (`dates.ts`).** Guests write dates day-first
   ("28/11"), day-before-month ("28 Nov", "sa 28 ng Nobyembre"), and with Tagalog month
   abbreviations ("Nob 28") — none of which the existing always-month-first numeric parser
   or month-name table understood. A numeric pair now resolves day-first ONLY when the first
   number can't be a month (> 12) — otherwise the existing month-first default is unchanged,
   so "11/28" and "28/11" both resolve to November 28, but an ambiguous pair like "5/6"
   still defaults month-first exactly as before (`interpretNumericPair`, applied to both the
   single-date and range patterns). A new day-before-month pattern ("28 Nov"/"28 ng
   Nobyembre", a leading "sa" needs no special handling) complements the existing
   month-before-day pattern, and `MONTHS` gained the Tagalog short forms (`ene`, `peb`,
   `abr`, `hun`, `hul`, `ago`, `set`, `okt`, `nob`, `dis`) alongside the existing full/long
   forms. Never asks the year (unchanged — see the 2026-10-19 numeric-dates note below); a
   single date still defaults to 1 night.
4. **Tagalog guest-count wording.** Three related fixes, all Owner-reported from the same
   incident: (a) `dadalo` (to attend) joins `dadalaw` (to visit) as a banned word when
   asking how many guests are staying — both read as asking who will "visit"/"attend"
   rather than "stay" (`fixDadalawPhrasing`'s regex and `system-prompt.ts`'s rule, renamed
   `DADALAW_RULE` → `GUEST_COUNT_RULE`, both widened); (b) the replacement/suggested
   phrasing for that same rule was ITSELF the bug — "Ilang guests kayo?" mixes the bare
   English word "guests" into a Tagalog sentence — corrected to "Ilan po kayong bisita?" /
   "Ilang tao po kayo?" (Batangueño unchanged: "Ilan ga kayo?"), backed by a new independent
   `fixGuestCountEnglishMixing()` backstop; (c) a live reply also leaked stray English
   filler ("ang meaning nito", "Pero first,") into Tagalog prose — narrow, pattern-specific
   fixes via a new `stripEnglishFillerWordsInTagalog()`, same style as this file's other
   wording backstops, plus a `GUEST_COUNT_RULE` instruction naming "guests"/"meaning"/
   "first" directly. A fourth, separate bug in the same incident — "Ilang tao ang kasya sa
   Cozy 1BR? May bakante ba sa 12/5?" skipped the capacity half of the question entirely —
   is fixed with a new `property-resolver.ts` context note,
   `buildCapacityQuestionContextNote()` (same pre-resolved-context pattern as
   `dateContextNote`/`buildPropertyContextNote`): when the guest's message asks about
   capacity AND a single property is already uniquely resolved, the model is handed that
   property's exact `maxGuests` directly and told not to skip the question — plus a new
   general system-prompt rule that a compound question (capacity AND availability in one
   message) must always get every part answered, not just one.
- **Tests:** suite 4755 → 4791 (36 new): date-parsing (day-first, day-month, Tagalog
  abbreviations), the `find_stay`-forcing decision and its deterministic fallback, the
  `scoreListing` false-positive regression, the capacity-question context note, and the
  Tagalog wording fixes (`fixDadalawPhrasing`'s `dadalo` case, `fixGuestCountEnglishMixing`,
  `stripEnglishFillerWordsInTagalog`). `npm run lint`, `tsc --noEmit`, and `vitest run` all
  clean.

### Implementation note (2026-10-26 "social links" fix — addendum)
Production incident, same day: asked "San ang mga social medias nyo", Haven only pointed to
Messenger — the system prompt had never told her about any other official channel, so
Messenger (the one URL she's always allowed to write out) was the only thing she *could*
offer. Separately, the owner also saw a reply render literally as `**Messenger**` in the
admin transcript viewer. Closed without changing the decision itself, same tool-only-facts
philosophy — a prompt instruction plus an independent post-processing backstop:
- **The social-profile list is sourced from the footer's own config, not duplicated.**
  `system-prompt.ts`'s new `SOCIAL_LINKS_RULE` imports `SOCIAL_LINKS` from
  `src/lib/social-links.ts` — the exact same config `Footer.tsx`, the homepage CTA row, and
  the `LodgingBusiness`/Person `sameAs` schema already read from ([DEC-030](#dec-030--no-individual-airbnb-listing-link-anywhere-footer-social-row-is-facebookinstagramtiktokyoutube-only-the-blogs-broken-airbnb-vanity-link-repoints-to-direct-booking))
  — so the chat assistant can never drift from the footer's list, and Airbnb (deliberately
  absent from that config) is excluded here too. The rule tells the model to list EVERY
  profile plainly with its exact URL, in the guest's language, whenever asked about socials
  or a named platform (Facebook/Instagram/TikTok/YouTube/Messenger/etc.) — never only
  Messenger, never an invented account or URL.
- **The literal-URL ban now has a second exception.** `system-prompt.ts`'s existing "never
  write a URL in your reply text" rule previously carved out only the Messenger handoff; it
  now also exempts the official social links rule, since stating "San ang mga social
  medias nyo" plainly with real URLs requires writing them out.
- **The link guard would have silently defeated this anyway — now it doesn't.**
  `post-process.ts`'s `isAllowedHref` (markdown-link allowlist) and `stripBareUrls`'s bare-URL
  exemption (previously Messenger-only) both gained `isOfficialSocialUrl()`, matching a
  social URL loosely (scheme/`www.`/trailing-slash-insensitive) against the same
  `SOCIAL_LINK_URLS`. Without this, every social URL except Messenger was being stripped out
  of the reply as an unrecognized bare URL even if the model correctly named all four — this,
  not a missing fact, was the dominant cause of the reported bug. A new
  `ensureSocialLinkButtons()` (same pattern as `ensureHandoffLink`) adds a button for any
  platform the reply names, wired into `chat-service.ts` right before `ensureHandoffLink`.
- **Rendering finding: the live chat bubble already renders `**bold**` correctly; the admin
  transcript viewer didn't.** `ChatMessage.tsx` (the guest-facing bubble, used for both
  static-tree and AI-mode replies) already had a correct `**bold**` → `<strong>` parser —
  investigation found no path where it mis-renders a well-formed bold run. The actual literal
  `**Messenger**` the owner saw was in a *different* component: the admin transcript viewer
  (`src/app/admin/haven-chats/[sessionId]/page.tsx`) rendered stored `HavenChatTranscript`
  content as a raw text node by explicit design ("Plain text only... never HTML"), so any
  `**bold**` in a stored reply showed as literal asterisks there. Fix: extracted the chat
  bubble's existing parser into a shared `src/lib/chat/render-markdown-bold.tsx`
  (`renderMarkdownBold`) and reused it in the transcript viewer too — chosen over stripping
  `**` in post-processing, since the masked, stored transcript content is meant to reflect
  what the model actually said, and the existing parser only ever builds `<strong>`/`<br/>`
  React elements (never `dangerouslySetInnerHTML`), so reusing it adds no HTML-injection
  surface.
- Tests: `social-links.test.ts`/`isOfficialSocialUrl`/`isAllowedHref`/`stripBareUrls`
  (every owner-approved URL survives, an unrelated "facebook-looking" URL doesn't, Airbnb
  rejected), `ensureSocialLinkButtons` (button per named platform, no duplicate, no Airbnb),
  `system-prompt.test.ts` (rule lists every `SOCIAL_LINKS` entry, Airbnb absent from the rule
  text, Messenger framed as one-of-several), and a new `render-markdown-bold.test.ts`
  covering the exact failing shape (a bulleted social list with bold headings) plus the
  no-HTML-injection guarantee. Full suite green (213 files, 4,458 tests, 20 new); `tsc
  --noEmit` and `eslint` clean on every changed file.

### Implementation note (2026-10-23 "5 listings"/"titingnan"/"kasya hanggang N tao" wording pass — addendum)
Owner correction, same day (Cedric): three small guest-facing wording issues bundled into
one pass, same tool-only-facts philosophy, same prompt-instruction-plus-independent-backstop
pattern as the "sikat sa inyo" and Bella Vita notes above — closed without changing the
decision itself:
- **"5 listings," never "5 properties."** Haven's own `PROPERTY_OVERVIEW_RULE` already used
  "listings" almost everywhere, but nothing explicitly banned the model saying "5
  properties"/"five properties" instead — now banned outright, in English and Tagalog/
  Batangueño alike. **`system-prompt.ts`:** `PROPERTY_OVERVIEW_RULE` gained a trailing
  sentence naming the rule. **`post-process.ts`:** new `fixFivePropertiesWording()` — a
  case-insensitive `/\b(5|five)\s+properties\b/` swap to "5 listings"/"five listings" (the
  number token is left as written; only "properties" → "listings" swaps, case preserved).
- **"Titingnan," never the typo "titigingan."** Haven generated "titigingan" — a misspelling
  of "titingnan" (will look at/check) that doesn't appear anywhere in this prompt's own
  Tagalog/Batangueño text (including the few-shot block), so it's a model-generated typo, not
  something learned from here. **`system-prompt.ts`:** new `TITINGNAN_SPELLING_RULE`.
  **`post-process.ts`:** new `fixTitiginganTypo()`, a straight word-level swap preserving
  capitalization.
- **"Kasya hanggang N tao," never "umabot sa/ng N guests/tao."** Haven stated a listing's max
  capacity as "umabot sa 15 guests" — "umabot" means "to reach/arrive at," so the phrase
  misreads as how many guests have already arrived rather than how many the listing can
  hold. **`system-prompt.ts`:** new `MAX_GUESTS_PHRASING_RULE` naming "kasya hanggang N tao"
  (fits up to N people) as the correct phrasing. **`post-process.ts`:** new
  `fixUmabotGuestsPhrasing()` — matches `/\bumabot\s+(?:sa|ng)\s+(\d+)\s+(?:guests?|tao)\b/`
  and rewrites to "kasya hanggang N tao," keeping the captured number and preserving
  capitalization.
- **`chat-service.ts`:** all three wired into the post-process chain right after
  `fixBellaVitaMiscount()`, in the order above, before the access-leak scrub.
- Tests: `post-process.test.ts` (one `describe` block per backstop — EN/Tagalog phrasing,
  capitalization preserved, no-op on already-correct text, unrelated numbers/words left
  alone), `system-prompt.test.ts` (prompt bans each phrasing and names the replacement,
  few-shot block carries none of the three). Full suite green (51 files, 1,953 tests);
  `tsc --noEmit` clean. Committed, not pushed, no PR (task constraint for this session).

### Implementation note (2026-10-23 "sikat sa inyo" ban — addendum to the 2026-10-16 plain-Tagalog pass)
Owner incident (Cedric, 2026-10-23): Haven asked "Anong sikat sa inyo, o ilang guests ang
dadalhan ninyo?" — "sikat sa inyo" (and the "sikat sa iyo"/"sikat sa'yo" variants), meaning
"what appeals to you"/"which do you like," is not a real Tagalog/Batangueño idiom a local
host would use. Same philosophy as the 2026-10-16 plain-language pass below (tutuklasin):
a prompt instruction plus an independent post-process backstop, closed without changing the
decision itself. "Tinutulungan kita mamili" (a legitimate existing phrase) and a standalone
"sikat" (e.g. "sikat na kainan," a popular restaurant) are unaffected; no greeting/opener
text was touched.
- **`system-prompt.ts`:** `PLAIN_LANGUAGE_RULE` gained a clause banning "sikat sa
  inyo"/"sikat sa iyo"/"sikat sa'yo" for "what appeals to you," naming "Ano ang type
  ninyo?"/"Alin ang gusto ninyo?" as the plain replacements, right next to the existing
  tutuklasin ban.
- **`post-process.ts`:** new `replaceSikatSaInyo()` — the "anong"/"ano ang" + "sikat sa
  inyo/iyo/'yo" question form (the exact incident phrasing) maps to "ano ang type ninyo";
  any other "sikat sa inyo/iyo/'yo" occurrence maps to "gusto ninyo." Both regexes require
  "sikat sa" immediately before the pronoun, so a bare "sikat" never matches.
- **`chat-service.ts`:** wired right after `replaceTuklasinFamily()`, before
  `simplifyDeepTagalogWords()`, same post-process chain position as the other plain-language
  backstops.
- Tests: `post-process.test.ts` (exact owner sentence, the "ano ang"/"anong" question form,
  the generic fallback, "sikat na kainan" and "Tinutulungan kita mamili" left untouched),
  `system-prompt.test.ts` (prompt bans the phrase and names both replacements, few-shot block
  carries no "sikat sa"). Full suite green (210 files, 4,326 tests); `tsc --noEmit` and
  `eslint` clean. Committed, not pushed, no PR (task constraint for this session).

### Implementation note (2026-10-23 Bella Vita grouping correction)
Owner correction, same day (Cedric): the 2026-10-22 property-overview fix's own
"two-building" color fact — "Block 34 (Cozy 1BR + Spacious 2BR)" and "Block 38 'Mickey in
Lipa'" — led Haven to say things like "2 Bella Vita properties" or "two in the Bella Vita
subdivision," wrongly implying only some of the 5 listings share that subdivision. **All 5
listings are in the Bella Vita subdivision.** Corrected the grouping Haven uses in every
overview answer and in the per-turn listings note, without changing the underlying
inventory/physical-house model ([DEC-001](#dec-001--five-public-listings-are-two-physical-houses-capacity-claims-must-sum-per-house)
is unchanged — this is wording only):
- **New guest-facing grouping.** Both houses are now named "3 Mickey in Lipa listings" (the
  three `mickey-in-lipa-*` Sleeps-7/11/15 configurations) and "2 Original Haven in Lipa
  listings" (`cozy-1-bedroom`, `spacious-2-bedroom`) — short forms "Mickey in Lipa
  listings"/"Original Haven in Lipa listings" are fine. `system-prompt.ts`'s
  `PROPERTY_OVERVIEW_RULE` now states plainly that ALL 5 are in Bella Vita, bans ever
  implying only some/2 are there, bans calling either group (or any subset) "Bella Vita
  properties," and tells the model to prefer the new group names over "Block 34"/"Block 38"
  labels in a guest-facing reply — those block numbers aren't needed. The persona line at
  the top of the prompt also now names the subdivision ("two houses in the Bella Vita
  subdivision, Lipa City"). Tagalog/Batangueño keeps the same two group names (e.g. "3
  Mickey in Lipa listings at 2 Original Haven in Lipa listings, lahat nasa Bella Vita
  subdivision") — the Tagalog greeting/opener text itself was not touched.
- **The per-turn listings note is now grouped, not a flat list.** `chat-service.ts`'s
  `listingsContextNote()` splits the fetched `publicListings` by slug prefix
  (`mickey-in-lipa` vs. everything else) into two headed sub-lists — "Mickey in Lipa
  listings (3):" / "Original Haven in Lipa listings (2):" — and opens with "ALL of these
  are in the Bella Vita subdivision... never call either group... 'Bella Vita properties'."
  Per-listing lines (shortName, slug, bedrooms, maxGuests, "from ₱X/night") are unchanged.
- **A narrow, independent post-process backstop.** `post-process.ts`'s new
  `fixBellaVitaMiscount()` is a cheap substring swap (not a sentence drop) for exactly the
  two miscounted phrasings the Owner flagged — `/(?:2|two|dalawang)\s+(?:Bella\s+Vita\s+
  (?:properties|houses|listings)|in\s+the\s+Bella\s+Vita\s+subdivision)/gi` — rewritten to
  "listings in the Bella Vita subdivision." Wired into `chat-service.ts`'s post-process
  chain right after `stripSystemMentions()`. Deliberately narrow per the task's own
  instruction ("rewrite minimally — only if simple and safe") — it does not attempt to
  catch every possible miscount phrasing, only the two literal ones reported.
- `tools.ts`/`welcome-book.ts`/`owner-facts.ts` were checked for the same "Bella Vita =
  only some listings" implication — none found; their B34/B38 scoping language (house
  rules/how-tos/check-out steps staying B34-only) is about which listings have a detailed
  house manual, not about which share the subdivision, and was left unchanged as internal
  scoping, not guest-facing miscount.
- Regression tests: `system-prompt.test.ts` (grouping + all-in-Bella-Vita + no "two Bella
  Vita" + prefers group names over Block 34/38), `chat-service.test.ts` (listings note
  grouped under the two headings, all in Bella Vita, no miscount phrase), `post-process.test.ts`
  (`fixBellaVitaMiscount` — EN/Tagalog miscount phrasings rewritten, correct "all 5" and
  unrelated "two years" phrasing left untouched). Full suite green (210 files, 4,299 tests,
  27 new); `tsc --noEmit` and `eslint` clean. Committed, **not pushed, no PR** (explicit
  task constraint for this session).

### Implementation note (2026-10-22 property-overview fix)
Production incident, same day: asked "Hi, what properties do you have?", Haven ~50% of the
time skipped `list_properties` and invented an answer — only the two B34 units (Cozy 1BR
Haven, Spacious 2BR Getaway), with wrong capacities (2/4 or 4/6 instead of the real 5/9), and
once an invented price that the price guard then correctly replaced with
`FALLBACK_FEE_TEXT` ("For that fee, please ask us via Messenger") — but **inside a property
bullet**, where that fallback reads wrong. Root cause: the system prompt never required a
`list_properties` call for an overview question, `tool_choice` stayed `"auto"`, and
`publicListings` (already fetched every turn in `chat-service.ts` for property-name
pre-resolution) was never put into the model's context — only used for name resolution.
Closed without changing the decision itself, same tool-only-facts philosophy:
- **A per-turn listings context note.** `chat-service.ts`'s new `listingsContextNote()`
  builds a compact "Context (public listings, authoritative — already fetched this turn...)"
  system-prompt block from the `publicListings` already fetched that turn — one line per
  listing with `shortName`, slug, bedrooms, `maxGuests`, and "from ₱X/night". When the fetch
  failed or returned empty, the note says so plainly and instructs the model to call
  `list_properties` itself rather than guess.
- **A system-prompt rule.** `system-prompt.ts`'s new `PROPERTY_OVERVIEW_RULE`: never name,
  count, or describe properties/inventory from memory; always use the listings note or call
  `list_properties`; for any overview question (English or Tagalog/Batangueño) name every
  listing from that data, never only some; the two-building fact (Block 34 = Cozy 1BR +
  Spacious 2BR, Block 38 "Mickey in Lipa" = the three Sleeps-7/11/15 configurations) may be
  stated as true, owner-approved color, but never as a substitute for naming all 5 listings
  individually; never let a hallucinated/unverified price inside a property-listing bullet
  turn into the generic Messenger-fee fallback.
- **A forced tool call on round 0, for this one question.** A new `src/lib/haven/
  overview-intent.ts` (`isPropertyOverviewMessage()`) detects a plain property-overview
  question in the guest's latest message (EN: "what properties do you have", "list your
  properties", "how many properties"; TL/Batangueño: "anong property/properties meron kayo",
  "ano (ang) (mga) bahay ninyo", "ilang bahay/property meron kayo"). When it fires,
  `chat-service.ts`'s `runToolLoop()` passes a new `forceToolName: "list_properties"` to
  `provider.chat()` on round 0 only (never forced again on a later round, so the model can
  still finish normally once it has the real data). `provider.ts`'s `ChatRequest` gained
  `forceToolName?: string`, mapped to a single named `tool_choice` both providers support
  cleanly — Anthropic `{type: "tool", name}`, OpenAI `{type: "function", function: {name}}`
  — falling back to each provider's normal `"auto"` behavior when unset.
- **The price guard no longer clobbers a real base rate.** Two complementary fixes in
  `post-process.ts`/`chat-service.ts`: (1) `basePricesFromListings()` folds every fetched
  listing's own `pricePerNight` into both the price guard's `allowedAmounts` and
  `ensureFromPrefix()`'s `basePrices` set, so a reply built from the context note's data
  (rather than an actual `list_properties` tool call this turn) states the identical
  server-fetched price and is never wrongly treated as unverified. (2) `enforcePriceClaims()`
  now tells apart a property-listing rundown bullet from a true fee/total bullet via a new
  `RATE_CONTEXT` regex (`/night`, `/day`, `/guest` — moved out of `FEE_CONTEXT`, which now
  only matches `/hour`/`/hr`/"fee"/"charge"). A disallowed amount on a `RATE_CONTEXT` bullet
  with no fee/hourly wording drops just the price (`dropPriceFromBullet()`) instead of
  replacing the whole bullet with the Messenger-fee fallback, so the rest of the bullet (the
  property's name/capacity) still reaches the guest even when a hallucinated price can't be
  verified. An explicit "fee"/"charge" bullet, or an hourly one, is unaffected.
- Regression tests: `overview-intent.test.ts` (new, EN/TL detection), `provider.test.ts`
  (`forceToolName` → `tool_choice` mapping, both providers), `post-process.test.ts`
  (bullet price-drop vs. full-line fallback), `system-prompt.test.ts`, and
  `chat-service.test.ts` (listings note content, forced tool on round 0 only, an overview
  reply naming all 5 listings' real rates survives the guard, a hallucinated bullet price is
  dropped not fallback-replaced). Full suite green (4,185 tests, 44 new); `tsc --noEmit` and
  `eslint` clean.

### Implementation note (2026-10-15 owner-guardrails pass)
Cedric (the Owner) approved two more guardrails, closed without changing the decision
itself — same philosophy as the 2026-10-14 pass below: a prompt instruction alone is
guidance, not an enforcement boundary, so each gets an independent post-processing check
too:
- **Base/listing rates always read "from ₱X/night."** Whenever Haven states a base or
  listing nightly rate — a property's own `pricePerNight`, from `list_properties`, or a
  property rundown — it must say "from ₱X/night" (Tagalog/Batangueño: "simula ₱X kada
  gabi"), never a bare number, because rates can change. `system-prompt.ts` carries the
  rule; `post-process.ts`'s new `ensureFromPrefix()` is the independent backstop, using
  `collectBasePrices()` (every `pricePerNight` value in this turn's tool results) and
  `collectDatedQuoteAmounts()` (every other tool-result number) to tell a bare base rate
  apart from an exact `get_quote`/`find_stay` quote line that happens to equal it — the
  latter is always left exactly as the tool returned it, never prefixed.
- **Local places / how things work point to the printed Welcome Book.** For restaurants,
  food, groceries, nearby places, or how an appliance/house thing works, Haven points the
  guest to the printed "Welcome Book" in each house rather than answering from general
  knowledge — she never looks up or invents a named place online, though a tool result's
  own `neighborhoodPlaces` data may still be used when present. `owner-facts.ts` gained a
  dated fact bullet (Cedric, 2026-10-15) with two fixed facts Haven may state directly: an
  Alfamart right outside the subdivision, plus minimarts around the property.

### Implementation note (2026-10-15 owner-guardrails pass, part 2)
Cedric (the Owner) approved three more guardrails on the same `fix/haven-ai-freetext-reset-101526`
branch, closed without changing the decision itself:
- **Banned "can you afford it" phrasing → booking nudge.** Haven must never ask or imply
  anything that reads as questioning whether a guest can afford a stay — "Kaya mo na ba?",
  "Kaya n'yo ba?", "Can you afford it?", "within your budget", "kaya ba ng budget", and
  reorderings of the same Tagalog idiom are banned. `system-prompt.ts` carries the rule and
  names the required close after a quote: "Want me to help you book it?" (Tagalog: "Gusto
  n'yo na bang i-book?"; Batangueño: "Gusto n'yo na ga i-book?"). `owner-facts.ts`'s new
  `replaceBannedAffordPhrasing()` is the independent backstop, replacing a whole matching
  sentence/bullet with the booking nudge in the active language rather than leaving it in
  or silently dropping it — it runs in `chat-service.ts` BEFORE `stripBudgetQuestions()`,
  since "within your budget"/"kaya ba ng budget" would otherwise also match that guard's
  broader `budget` regex and get dropped instead of replaced.
- **B34 Welcome Book, scoped per property.** An owner-provided, already-sanitized excerpt
  of the B34 house manual ("BV-B34L21 House Manual v020325") is now a typed server-only
  module, `src/lib/haven/welcome-book.ts`, keyed by slug and returning content ONLY for the
  two B34 listings — Cozy 1BR Haven (`cozy-1-bedroom`) and Spacious 2BR Getaway
  (`spacious-2-bedroom`) — never the Mickey in Lipa (B38) listings. It's exposed read-only
  via `get_property_details`'s new `welcomeBook` field and a new `get_local_guide(slug?)`
  tool (`tools.ts`); both resolve an informal property name through the existing fuzzy
  fallback and never block the conversation on an unresolved slug. **Owner decision,
  2026-10-15:** Haven may recommend the Welcome Book's 10 restaurants and 13 attractions by
  name to B34 guests — a narrower exception to the 2026-10-14 "never invent a place" rule
  above, not a repeal of it; Haven still never looks up or invents a place beyond this
  fixed list, and the excerpt's own exclusions stay out of what Haven can ever say: no
  address, staff phone numbers/emails, the host family bio, the dialect page, or the bars
  list. For a B38 listing, or when no property is known yet, Haven still only points to the
  printed Welcome Book in each house plus the Alfamart/minimart owner facts, and must never
  generalize the B34 list to B38.
- **Wi-Fi and physical-access guard.** Haven must never share a Wi-Fi name/password, or a
  door/gate/lock/keybox code or other access detail, under any circumstance — even asked
  directly, even if one somehow appeared in a tool result or the model's own text.
  `src/lib/haven/access-guard.ts` is two independent layers, same tool-only-facts
  philosophy as the rest of this decision: (1) `isWifiOrAccessRequest` detects a direct
  ask in the guest's latest message (English, Tagalog, and Batangueño wording, e.g. "susi"
  for key) and `chat-service.ts` returns a deterministic safe reply with a Messenger button
  — the same skip-the-model pattern as the 24+ guest handoff — without ever calling the
  model; (2) `scrubAccessLeak` is a post-generation backstop that replaces any whole
  sentence reading like a leaked SSID/password/door-code with the same safe sentence,
  regardless of how it got into the model's reply, and forces the Messenger button on when
  it fires. `system-prompt.ts` and `owner-facts.ts` both carry the prompt-level rule too.
  `welcome-book.test.ts` and `access-guard.test.ts` assert the welcome-book content and
  every guarded tool output stay free of "wifi", "password", phone numbers, and emails.

### Implementation note (2026-10-15 owner-guardrails pass, part 3 — amends part 2's Welcome Book scoping)
Later the same day, Cedric (the Owner) overrode the Welcome Book scoping decided in part 2
above — same day, same branch, closed without changing the decision itself:
- **Restaurants and things-to-do are now global, not B34-only.** The Welcome Book's 10
  restaurants and 13 attractions apply to EVERY public listing, including the Mickey in
  Lipa (B38) houses — Haven says these are "from our Welcome Book" and may combine them
  with a listing's own `neighborhoodPlaces` tool data when present. `welcome-book.ts`'s
  `getWelcomeBook(slug)` now always returns these two lists, for any slug (even one that
  doesn't resolve), instead of returning `null` outside the B34 pair.
- **House rules, how-tos, and check-out steps stay B34-only.** These three fields remain
  `null` for every listing except the two B34 slugs (`cozy-1-bedroom`, `spacious-2-bedroom`)
  — never generalized to a B38/Mickey listing or any other property, per the excerpt's own
  scope. `get_local_guide`'s messaging and `owner-facts.ts`'s prompt bullet were both
  updated to state the lists/house-info split explicitly; the excerpt's exclusions (no
  address, phone numbers, emails, bars list, dialect page) are unchanged.

### Implementation note (2026-10-14 owner-guardrails pass)
Cedric (the Owner) reviewed H1's live behavior and approved a set of additional facts and
guardrails, closed without changing the decision itself — see `src/lib/haven/owner-facts.ts`
for the single server-side source of these facts, sourced and dated "Cedric, 2026-10-14":
- **Never ask the guest's budget.** Prompt rule plus `stripBudgetQuestions()` drops any
  sentence asking it regardless.
- **Capacity is 24 guests combined, across both houses, and counts adults.** There is no
  documented age policy for kids/babies — Haven must never claim they're free or don't
  count, and must never promise flexibility for a 24+ guest group, squeezing in extra
  people, or an extra bed/mattress. `needsCapacityHandoff()`/`ensureCapacityHandoffLink()`
  force the Messenger button on for any of those triggers, independent of the model's own
  wording; `removeKidsFreeClaims()` replaces a wrongful "kids are free/uncounted" claim
  with a Messenger-confirmation sentence.
- **Full payment is due at booking** — no half payment, no deposit-to-reserve. Stated
  directly from the owner-facts prompt block, the same tool-only-facts exception the price
  guard now carries for exactly one other number (below).
- **Early check-in/late checkout is ₱200/hour, every listing, subject to availability.**
  `OWNER_FACT_ALLOWED_AMOUNTS` (`{200}`) is merged into the price guard's allowlist in
  `chat-service.ts` so this fact can be stated even without a tool call this turn. A new
  read-only tool, `check_early_late(slug, date, kind)`, answers a date-specific question
  from `getInventoryScopeConflicts()` — the same commit-time availability check the
  booking flow uses — returning `likely_possible`/`not_possible`/`unknown`; Haven is
  instructed to never treat `likely_possible` as a promise.
- **Quiet hours (10 PM–8 AM) and the other house rules that are identical everywhere** (no
  pets, no smoking inside, no parties/events without approval) get a direct general answer
  instead of "which house?" — only a genuinely differing rule (e.g. check-in time) still
  names the difference per listing.
- **Karaoke/equipment questions answer only from `amenities`/`amenityDetails`** — marketing
  copy (e.g. "a karaoke-and-lechon dinner" in `bestForSegments`, which `get_property_details`
  never exposes to the model) must never be read as a confirmed-equipment claim.
- Two Tagalog/Batangueño language fixes: never ask "ilang guests ang dadalaw" (dadalaw =
  "to visit", confusing for a staying headcount) — `fixDadalawPhrasing()` rewrote it to
  "Ilang guests kayo?"/"Ilan ga kayo?" (that English-language-mixed replacement was itself
  later found to be the same class of bug and corrected to "Ilang tao po kayo?" — see the
  2026-11-13 addendum above) — and an English reply must never mix in a stray Tagalog word
  (`isEnglishContext()`/`stripTagalogWordsInEnglish()`).
- Two reply-quality fixes carried over from the same review: `shortenPropertyNamesInText()`
  applies the existing link-label name shortener to reply **text**, not just link labels;
  `firstResolvedDateRange()`/`ensureDatesStated()` make an English reply state its resolved
  dates explicitly even when the model's own prose omits them.

### Implementation note (2026-10-14 polish pass)
Live dev testing of H0+H1 surfaced three implementation gaps in the guardrails this decision
already calls for, closed without changing the decision itself:
- `enforcePriceClaims()` (`src/lib/haven/post-process.ts`) now replaces the **whole sentence
  or bullet line** containing an unverified ₱/PHP amount, not just the number — the old
  substring replacement could leave a grammatically broken fragment (e.g. a dangling
  "/hour"). The replacement text is now fee-vs-total aware: a rate/fee context ("/hour",
  "fee", "charge") gets "For that fee, please ask us via Messenger (m.me/haveninlipa)."; a
  stay total gets the original "You'll see the exact total at checkout." `get_quote` and
  `get_property_details` (`src/lib/haven/tools.ts`) were extended with `name` and a
  structured `fees` object respectively so a real fee number is traceable through the same
  allowlist whenever one exists.
- Booking links a tool actually produced (`get_quote`, `find_stay`) are now always returned
  as link buttons (`collectBookingLinks()`), independent of whether the model formatted one
  as a markdown link in its prose — the prior implementation only ever surfaced a link the
  model itself wrote out. Same with the Messenger handoff (`ensureHandoffLink()`): any
  mention of m.me/haveninlipa, however phrased, now always produces a button.
- `system-prompt.ts`'s Batangueño (`btg`) mode gained a placeholder-only few-shot block
  (no real prices/dates, so an example can never leak as a fact) and the hard rules gained
  explicit-date, neutral-address, and "provisional"-once instructions, the last backed by a
  post-process dedupe (`limitToOneProvisional()`).

### Decision
- **Off by default, two independent switches.** `HAVEN_AI_ENABLED` must read exactly `"true"` to turn Haven's AI mode on anywhere; anything else (unset, `"false"`, a typo) is OFF and the chat widget behaves exactly as it did before this decision — the static `chat-tree.ts` flow, unchanged. `HAVEN_AI_KILL=true` forces static even when enabled, for an incident with no deploy. Both are read in `src/lib/haven/config.ts`.
- **Tool-only facts.** The model (`src/lib/haven/system-prompt.ts`) is instructed to state a price, date, or availability only from a tool result returned that same turn, and two independent server-side checks enforce it regardless of what the model actually says: `src/lib/haven/post-process.ts` replaces any ₱/PHP amount not present in that turn's tool outputs with "You'll see the exact total at checkout," and strips any link that isn't a relative site path, `haveninlipa.com`, or `m.me/haveninlipa`. Every tool in `src/lib/haven/tools.ts` calls an existing service (`computeBookingQuote`, `getPropertyConflicts`, `getPublicListings`, …) — nothing in the AI path computes a price or availability decision itself, so it can never drift from the booking path ([DEC-020](#dec-020--bookings-are-confirmed-only-after-server-side-pricing-and-stripe-paymentintent-verification-the-client-never-sets-the-amount)).
- **Provider adapter, not a hard Anthropic dependency.** `src/lib/haven/provider.ts` is a small `fetch`-based adapter (no SDK dependency) behind `HAVEN_AI_PROVIDER` (`anthropic` default, `openai` alternative) and `HAVEN_AI_MODEL` (defaults to a current Claude Haiku model — cheap enough that the per-guest-message cost stays well under the rate limits below).
- **Spend cap and durable rate limits, enforced in the database, not in memory.** `HavenChatUsage` holds one row per guest message (summed across any internal tool-call rounds), so a plain row count under a window IS the message count the limiter checks: 20/10 min and 100/day per hashed IP, 600/hour globally (`src/lib/haven/rate-limit.ts`). A running monthly total (Asia/Manila calendar month) against `HAVEN_AI_MONTHLY_CAP_USD` (default $20) falls back to static with `reason: "cap"` once exceeded, and sends **at most one** admin alert per month (a zero-cost marker row prevents a resend without a second table).
- **Transcripts are masked before they are ever written, and expire.** `HavenChatTranscript` stores the guest/Haven turns for product improvement, but `src/lib/haven/masking.ts` strips emails, PH phone numbers, and card-like digit runs from the text *before* the `INSERT` — the raw guest message never reaches the database. `/api/cron/haven-retention` (daily, Vercel Cron) deletes transcripts older than 90 days and usage rows older than 13 months.
- **Language is explicit, not inferred from the request's `Accept-Language`.** The guest (or `auto`, mirroring their own words including Taglish) picks `en` / `tl` / `btg` from a toggle in the widget; `btg` is Tagalog with Batangueño expressions, not a separate translation pipeline.
- **The route never 500s to the guest.** `POST /api/haven/chat` degrades to `{mode: "static"}` (optionally with a `reason`) on a disabled flag, a validation failure, a rate limit, the monthly cap, a provider error, or a timeout — the widget's existing static tree is always a safe fallback, never an error state the guest sees.

### Reason
Adding a free-text LLM surface to a live booking site risks three distinct failure modes if left unconstrained: a hallucinated price or date reaching a guest, an unbounded API bill, and guest PII sitting in a database indefinitely. Each got its own independent, server-side control rather than relying on prompting alone — a system prompt is guidance, not an enforcement boundary, and the post-processing/rate-limit/masking layers in this decision hold even if the model ignores its instructions. Haiku (not a larger model) was chosen because this is a chat-widget FAQ/availability surface, not a reasoning-heavy task, and the cost difference compounds directly against the monthly cap. `fetch` over either vendor SDK was chosen so one file covers both wire formats without taking on two SDKs' update cadence for a flag that defaults off.

### Implications
- Any future Haven AI tool must call an existing service function, never compute a number itself — extending `src/lib/haven/tools.ts` means adding a thin, zod-validated wrapper, not new pricing/availability logic.
- A new payment, booking-creation, Stripe, or admin write path must never be exposed as a tool — H1 is read-only by design; see Next steps below for the planned H2 scope.
- Changing the default model or provider is an env var change (`HAVEN_AI_MODEL`, `HAVEN_AI_PROVIDER`), not a code change, but the per-model price map in `src/lib/haven/config.ts` must be kept current or the monthly cap accounting silently uses the wrong rate.
- `HavenChatUsage`/`HavenChatTranscript` are additive tables (migration `20261014120000_add_haven_chat_ai`) — ships migrate-first per [DEC-026](#dec-026--deployments-never-change-the-schema-migrations-are-version-controlled-applied-by-an-operator-and-enforced-by-a-read-only-release-gate). The Vercel build's release gate fails until an operator applies it (see the runbook).
- Turning the feature on in production is an Owner action: set `HAVEN_AI_ENABLED=true` plus the provider's API key in Vercel env vars. `HAVEN_AI_KILL=true` is the fastest incident response — no deploy, just an env var flip (Vercel env changes still need a redeploy to take effect for this Node-runtime route, so this is "fast," not "instant").

### Supersedes
None

---

## DEC-030 — No individual Airbnb listing link anywhere; footer social row is Facebook/Instagram/TikTok/YouTube only; the blog's broken Airbnb vanity link repoints to direct booking

Date: 2026-10-22
Status: Active. **`hil-seo` 1.1.10 deployed live to `blog.haveninlipa.com` on 2026-10-22 (~7:40 AM CT) via Hostinger** — the theme's broken `https://airbnb.com/h/haveninlipa` anchor now points to `https://haveninlipa.com/properties`. **Same-day follow-up (below) closes the "known remaining inconsistency" this entry originally flagged.**
Area: Website | Blog

### Decision
On `haveninlipa.com`: a site-wide footer social row (every page, via `src/components/layout/Footer.tsx`) lists exactly the four owner-approved profiles from `src/lib/social-links.ts` — Facebook, Instagram, TikTok, YouTube — never Airbnb. The homepage "Find Us Online" row (`src/components/sections/ContactForm.tsx`) drops its previously-hardcoded Airbnb icon. The `LodgingBusiness` JSON-LD `sameAs` (`src/lib/local-business-schema.ts`) is exactly those same four URLs, with no Airbnb entry. No individual Airbnb listing link (e.g. a specific `/rooms/<id>` or `/h/<vanity>` URL) is added anywhere on `haveninlipa.com`, full stop — this was raised as an open question in the 2026-10-10 marketing-measurement session (see `HIL_PROJECT_STATUS.md`'s then-current In Progress entry) and is now decided against.

On `blog.haveninlipa.com`: the theme's hardcoded Airbnb anchor (CTA section + footer `.social-links` block), `https://airbnb.com/h/haveninlipa`, is corrected via `hil-seo` 1.1.10's `includes/social-links.php` to point at `https://haveninlipa.com/properties` instead of a real Airbnb listing — chosen over fixing the vanity link to point at an actual listing (e.g. `https://www.airbnb.com/rooms/1132697739115508822`), consistent with "direct booking, not an Airbnb redirect" and with the main-site decision above.

### Reason
`https://airbnb.com/h/haveninlipa` is not a valid vanity link — resolving it (2026-10-22) shows it redirects to Airbnb's generic `https://www.airbnb.com/s/homes` search page, not any Haven in Lipa listing. It had been live, broken, on both the blog's CTA section and footer. Separately, the main site's `LodgingBusiness` `sameAs` had carried a single hardcoded Airbnb listing URL (`https://airbnb.com/h/fullhousebellavita`) since 2026-10-10 pending exactly this decision — HIL's whole product thesis is direct booking over OTA fees (DEC-007's "Airbnb alternative" framing, the BookingForm Airbnb-savings comparison), so routing any of the site's own social/schema surfaces back toward Airbnb, even a correctly-resolving one, cuts against that.

### Implications
- `src/lib/social-links.ts`'s `SOCIAL_LINKS`/`SOCIAL_LINK_URLS` remain the single source of truth for the four owner-approved profiles and deliberately exclude Airbnb (unchanged from their original 2026-10-16 design) — any new social-row or `sameAs` call site should read from there, never hardcode a fifth entry.
- ~~**Known remaining inconsistency, flagged for Cedric, not resolved by this decision:** the homepage "Ready to Experience Our Comfort?" CTA block (`src/app/page.tsx`) and the about-page Person JSON-LD `sameAs` (`src/app/about/page.tsx`) still hardcode `https://airbnb.com/h/fullhousebellavita` independently of `SOCIAL_LINKS`.~~ **Closed same day (2026-10-22 addendum below).**
- `hil-seo`'s Organization schema (`includes/schema.php`) has never included an Airbnb `sameAs` entry, so nothing changes there — only the two hardcoded theme anchors (CTA + footer) go through the `includes/social-links.php` rewrite.
- A future Airbnb-listing-link request (anywhere on either site) should be checked against this decision before implementing — it is a deliberate "never," not an oversight to "finish."

### Addendum, 2026-10-22 (same day, Owner-approved) — the two remaining hardcoded links closed
- **Homepage CTA block (`src/app/page.tsx`):** the hardcoded `fa-airbnb` icon linking to `https://airbnb.com/h/fullhousebellavita` is **dropped, not replaced** with an on-site icon. The block already carries two on-site CTAs immediately above the icon row ("Book Your Stay Today" → `/#properties`, "Browse Properties" → `#properties`), and every other social-icon row in the app (`Footer.tsx`, `ContactForm.tsx`) is `SOCIAL_LINKS`-only with no on-site entry mixed in — adding a fifth, non-social icon here would have been the inconsistent choice, not the fix. The row now reads `SOCIAL_LINKS.map(...)` directly, same as the other two call sites.
- **About page (`src/app/about/page.tsx`):** the Person JSON-LD `sameAs` array drops the hardcoded Airbnb URL; it is now `[...SOCIAL_LINK_URLS]`, matching `LodgingBusiness`'s `sameAs`. The "Airbnb Superhost" prose mention is unchanged — this decision (and DEC-030 generally) is about links/schema, not prose.
- Verified by grep: no `airbnb.com` href/URL remains anywhere in `src/` except (a) the admin `airbnbIcsUrl` calendar-import field placeholder (a functional iCal feature, not a marketing link) and (b) test fixtures asserting that Airbnb domains are *rejected* (Haven AI's link allowlist tests, the footer/CTA/about regression tests themselves).
- Tests: `src/lib/__tests__/social-links.test.ts` (source-text assertions for both files), `src/lib/__tests__/homepage-cta-social-links.test.ts` (new — renders the real `Home` page and asserts the icon row).

### Supersedes
The implicit gap left open by the 2026-10-10 marketing-measurement session ("Airbnb `sameAs` entry needs an Owner decision," `HIL_PROJECT_STATUS.md`) — now resolved as "no."

---

## DEC-031 — "HIL Marketing" is an authorized bot identity; may commit, push, open and merge PRs into `dev`; HIL PM is paused and merged into it

Date: 2026-10-27
Status: Active
Area: Website | Blog | SEO

### Decision
"HIL Marketing" is a valid, Owner-authorized bot identity operated for Cedric. It may commit, push branches, and open pull requests into `dev` (title prefix `[HIL Marketing]`, label `bot:hil-marketing`, first description line `Opened by: HIL Marketing (Claude Code)`), and may merge its own PRs into `dev` once all checks pass. Only critical changes — production DB migrations, anything that could break bookings/payments, or anything touching `main` — are routed to Cedric instead. HIL PM is paused and merged into HIL Marketing as of 2026-10-27. This does not change any Owner-only action under the Unified Role Model's role 1 (`CLAUDE.md`).

### Reason
Cedric authorized this identity and its `dev`-merge authority directly, consolidating the paused HIL PM identity into it to avoid maintaining two overlapping bot identities.

### Implications
- `CLAUDE.md`'s "Unified Role Model" section gains an "Authorized Bot Identities (2026-10-27)" entry recording the same grant.
- A PR opened by this identity into `dev` still needs the title prefix, label, and description marker above so it's identifiable in review and in `docs/HIL Commits.md` history.
- `main` and anything critical (schema migrations, booking/payment logic) stay Cedric-only regardless of which bot identity opens the PR.

### Supersedes
None — new identity grant; does not reopen any existing DEC.

## DEC-032 — B34 fiber WiFi is now marketed at 500+ Mbps, superseding the 340 Mbps figure

Date: 2026-11-04
Status: Active
Area: Website | SEO | Cross-Workstream

### Decision
Block 34 (`cozy-1-bedroom` and `spacious-2-bedroom`) fiber internet is now marketed as "500+ Mbps" (natural phrasing, e.g. "Fiber WiFi at 500+ Mbps (speed-tested)"), replacing the "up to 340 Mbps" figure that the 2026-09-07 Maculot/Mbps/parking correction established (see [DEC-016](#dec-016--content-shared-between-a-seed-script-and-any-other-script-lives-in-a-prisma-free-data-module-seed-scripts-guard-their-own-main) extension and `SEO-DEC-028` below). Block 38 (Mickey in Lipa, "up to 520 Mbps") is unaffected.

### Reason
Owner-confirmed, 2026-11-04 (Cedric): B34's actual, speed-tested internet service increased to 500+ Mbps.

### Implications
- `prisma/property-content/b34-content.ts` (`ONE_BR`/`TWO_BR` — `seoTitle`, `seoDescription`, `heroSummary`, `description`, `amenityDetails`, `bestForSegments`, `propertyFaqs`) and `src/lib/faqs.ts` (the public "What amenities are included?" and "Is the WiFi fast enough for remote work?" answers) now say 500+ Mbps for B34. `prisma/property-content/mickey-content.ts`'s 520 Mbps text for B38/Mickey is untouched.
- Static code-level copy on `/properties` and `/staycation` (`src/app/properties/page.tsx`, `src/app/staycation/page.tsx`) was updated to match — this renders immediately on the next deploy, unlike DB-seeded property fields.
- **Production database property text for `cozy-1-bedroom` and `spacious-2-bedroom` is still seeded with the old "340 Mbps" wording and will keep rendering it live until an Owner-approved content-correction run writes the new value** — the same DEC-012/DEC-016 pattern as the original Maculot/Mbps/parking correction: a dry-run report, Owner review, then a write via a temporary admin-gated route or an operator machine. `scripts/fix-property-content.ts` already sources its target content from `b34-content.ts`, so it now targets 500+ Mbps automatically — but see the next point before reusing it as-is. No such run was performed as part of this decision.
- **Gotcha found while making this change:** `src/lib/property-content-fixes.ts`'s `STALE_PATTERNS` entry `stale-mbps` (`/400 ?mbps|500\+? ?mbps/i`) was built for the original Maculot/Mbps/parking correction, where 400/500+ Mbps were the *old, wrong* figures being replaced *by* 340/520. That same regex now also matches the *new* correct "500+ Mbps" wording. If `scripts/fix-property-content.ts` is ever run again unmodified and finds genuinely stale content, its `assertFixedValueIsClean` safety gate will see "500+ Mbps" in the proposed replacement and refuse to write (a safe failure — it aborts rather than corrupts data — but it would block a correction run using this exact tool as-is). A future operator-run correction for the 340 → 500+ change should either (a) write a narrower, purpose-built substring-replacement table following the `src/lib/drive-time-fixes.ts` pattern, or (b) first narrow `stale-mbps` to specifically `340 ?mbps` (it has already done its job catching 400/500+, which is confirmed gone from production per the 2026-09-07 correction's verification). Not changed as part of this decision, since no production write happened here.
- Blog content (`blog.haveninlipa.com`, outside this repo) may still cite the old B34 figure in older posts; `SEO-DEC-028` made blog copy on this topic number-free or matched to the then-current 340. Any surviving numeric B34 Mbps claim on the blog needs checking separately by the SEO/Blog workstream — not assumed fixed by this decision.

### Supersedes
The "up to 340 Mbps" B34 figure established by the 2026-09-07 Maculot/Mbps/parking correction (DEC-016 extension, `SEO-DEC-028`) — for B34 only; B38/Mickey's 520 Mbps is unchanged.

**Addendum, 2026-11-12 — the production correction, option (a).** Owner-approved (Cedric) same day. Built `src/lib/b34-speed-fixes.ts`, a self-contained reviewed substring-replacement table (built from `git show 5a2abfb -- prisma/property-content/b34-content.ts`, PR #105), following the `src/lib/drive-time-fixes.ts` pattern (DEC-016 extension): exact old → new substrings per slug/field, JSON fields parsed and re-serialized with `JSON.stringify`, abort on a non-round-trip value, an ambiguous (repeated) match, or any residual "340 Mbps"/"340Mbps" survivor in the 2 B34 properties' 7 speed-bearing fields (`seoTitle`, `seoDescription`, `heroSummary`, `description`, `bestForSegments`, `amenityDetails`, `propertyFaqs`). Scoped to `cozy-1-bedroom`/`spacious-2-bedroom` only — never touches Mickey/B38.

Took **option (a)** from the gotcha above, not (b): this module does not import or call `src/lib/property-content-fixes.ts`'s `STALE_PATTERNS`/`detectStalePatterns`/`detectStaleFields` at all, and is not wired into `scripts/fix-property-content.ts`. Its own residual check (`STALE_340 = /\b340\s*mbps\b/i`) only matches a literal "340 Mbps" survivor, so it can never flag the new "500+ Mbps" wording — or B38's unrelated "520 Mbps" — as stale. The `stale-mbps` collision described above is **unchanged and still latent** in `property-content-fixes.ts`/`scripts/fix-property-content.ts`: if that CLI script is ever run again unmodified after this correction ships, its `assertFixedValueIsClean` gate will still refuse on "500+ Mbps" (a safe failure, not a corruption risk). Fixing that regex (option (b)) was out of scope here since this correction doesn't touch or depend on that file.

Released as a TEMPORARY DEC-012 admin-gated route, `src/app/api/admin/dev/fix-b34-speed/route.ts` (same `auth()`-based admin-only gate as the removed `fix-drive-times` route): GET = read-only plan + `planHash`; POST needs `{"confirm":"APPLY-B34-SPEED","planHash":…}` (gate function `checkApplyRequest` lives in the lib, same precedent as the old `DRIVE_TIME_CONFIRM`/`checkApplyRequest`, and is deleted together with the route in the follow-up PR). A successful POST calls `revalidatePath` on `/properties/cozy-1-bedroom` and `/properties/spacious-2-bedroom` — in practice a no-op today since those pages are already `export const dynamic = "force-dynamic"` with no page-level cache. It deliberately does **not** call `revalidateTag("public-listings")`: this installed Next.js version's `revalidateTag(tag, profile)` requires a second "profile" argument tied to the newer Cache Components model that doesn't correspond to anything `src/lib/listings.ts`'s `unstable_cache` call declares, so the homepage grid/`/properties`/sitemap/JSON feed catch up to the correction within their existing 1-hour cache window — the same trade every other admin property edit already makes (no admin property route revalidates that cache either). Not yet run against production as of this addendum — see `HIL_PROJECT_STATUS.md` for the Owner's GET-then-POST steps.

**Addendum, 2026-11-13 — the production run, and the route was removed.** `/api/admin/dev/fix-b34-speed` went live with release PR #108 (`dev` → `main`). The Owner (Cedric) ran it once on production on 2026-11-13: GET dry run, then POST with the matching `confirm`/`planHash` returned `success: true`, 10 fields written across the 2 B34 properties, and the post-write re-verification passed. Both live listings (`/properties/cozy-1-bedroom`, `/properties/spacious-2-bedroom`) were checked logged out and show only "500+ Mbps" — no residual "340 Mbps" anywhere. The route and its route-only POST gate (`APPLY_B34_SPEED_CONFIRM`, `checkApplyRequest`, and their tests) were deleted in the follow-up PR, following the same precedent as the drive-time route's removal (DEC-016 addendum). `src/lib/b34-speed-fixes.ts`'s `planB34SpeedFixes` and its lib tests stay — this module is not wired into `scripts/fix-property-content.ts`, so there is no CLI pass to update. A future one-off production content correction needs a new temporary route, following the pattern above.

---

## DEC-033 — Haven chat may be framed cross-origin only from `blog.haveninlipa.com`, and only on its one dedicated `/embed/haven` route; the site's framing policy is unchanged everywhere else

Date: 2026-11-12
Status: Active
Area: Website | SEO | Cross-Workstream

### Decision
The site's standing `frame-ancestors 'none'` (no page on `haveninlipa.com` may be framed by
anyone) gets exactly one, narrowly-scoped exception: `/embed/haven` — a new, otherwise-inert
chat-only route that renders the same `ChatWidget` the main site uses — may be framed, and
only from `https://blog.haveninlipa.com`. No other route's CSP changes. The exception is
implemented as a second, more specific `headers()` rule in `next.config.ts` (a shared
`buildCsp(frameAncestors)` keeps every other directive identical between the two rules),
not by loosening the site-wide policy or by disabling `X-Frame-Options`.

Reusing the live chat (rather than a second implementation) was also a deliberate choice:
`ChatWidget.tsx` gained `embedded`/`chatSurface` props instead of a parallel blog-specific
chat component, so every future Haven fix (wording, guardrails, tools) applies to the blog
embed automatically.

### Reason
The Nov 9 chat usage audit found the blog carries most of the site's traffic (862 sessions
in October vs. 346 on the main site) and has no chat at all — the single biggest discovery
gap. Framing is normally a security control (clickjacking) worth keeping strict everywhere;
the fix is to open the smallest possible hole (one route, one trusted origin) rather than
relax the policy generally, and to keep the exception mechanically tied to the one page that
needs it so a future unrelated page can't inherit permissive framing by accident.

### Implications
- A second trusted embed origin (e.g. a future dev/staging blog) requires adding it to the
  one `frame-ancestors` value in `next.config.ts`'s `/embed/haven` header rule — not a new
  rule, and not a change to the site-wide default. No dev-blog domain was found documented
  anywhere in this repo as of this decision, so only the production blog host is listed.
- `/embed/haven` must stay chat-only and read-only, same constraint as the main widget
  (DEC-029) — it must never become a general-purpose iframe-content route just because the
  CSP already allows framing there.
- This relies on Next.js applying the later-defined `headers()` rule's value for a header
  key both rules set, for a path both match — documented Next.js behavior, not yet verified
  against a live preview deploy as part of this decision; verify via `curl -I` against
  `/embed/haven` on `dev.haveninlipa.com` before relying on it in production.
- `X-Frame-Options: DENY` is deliberately left untouched (including on `/embed/haven`) —
  browsers that support `frame-ancestors` ignore `X-Frame-Options` for framing decisions
  (CSP3 §6.3), and the header has no clean multi-origin syntax to override it with anyway.

### Supersedes
None — first framing exception to the site's CSP since it was established.

---

## DEC-034 — Product-led listing presentation: plain names + "best for", 500+ Mbps consistency, no guest-facing Airbnb comparison, featured reviews, optional walkthrough-video slot

Date: 2026-11-15
Status: Active. Built on `feature/product-led-listing-fixes-111526` (from `dev`, Cedric
pre-approved for review 2026-11-15). PR opened into `dev`, **not merged**; nothing in this
decision has reached production.
Area: Website | SEO | Cross-Workstream

### Decision
Four related, Owner-approved fixes aimed at making the five listings easier to see,
compare, trust, and book (NCS Product-Led Marketing Doctrine v1.0, HIL §8/14/17/21/22/24):

1. **Canonical plain display name + one-line "best for" per listing**, keyed by slug, in
   [src/lib/property-display.ts](../src/lib/property-display.ts) — not derived from
   `Property.name`, which is still the keyword-stuffed Airbnb-style string in production
   (e.g. "Spacious 2BR Getaway \| Netflix•Wi-Fi•9Pax•Parking"). Read directly by
   `PropertyCard.tsx` and the listing-page H1; `/properties`' own comparison table applies
   the same override on top of `buildShortNames()`'s result rather than inside that
   function, so Haven AI's own (unrelated, heavily tested) use of `buildShortNames()` is
   untouched by this decision. Admin screens keep showing the raw stored `Property.name`.
2. **Wi-Fi marketing language is "500+ Mbps" for all 5 listings**, superseding
   [DEC-032](#dec-032--b34-fiber-wifi-is-now-marketed-at-500-mbps-superseding-the-340-mbps-figure)'s
   "B38/Mickey unaffected, stays 520 Mbps" note — for *marketing-language consistency*
   only. This is not a new speed test and B38 is not claimed to be slower; the backup-
   internet fact for both buildings is unchanged.
3. **No guest-facing Airbnb comparison** on the surfaces this fix touches — the
   `/properties` intro, `Hero.tsx`, `chat-tree.ts`'s static-fallback-mode pricing node, the
   listing-page metadata fallback and "book direct" CTA block, and the `b34-content.ts`/
   `mickey-content.ts` narrative descriptions that named Airbnb as a comparison. Rephrased
   to keep the "book direct, save on platform fees" pitch without naming the platform.
   **Deliberately not** a full-codebase sweep: the `About`/`Staycation` pages' own
   Airbnb-targeted SEO copy, `BookingForm.tsx`'s Airbnb-savings calculator, and the
   pre-existing "Why book direct instead of through Airbnb?" FAQ entries are established,
   intentional positioning from [DEC-007](#dec-007--marketingseo-prose-is-number-free-or-db-derived-never-a-hardcoded-rate-fee-or-count)
   and were not in scope for this task — flagged here for a future decision if a broader
   sweep is wanted.
4. **Featured reviews above the fold** (`selectFeaturedTestimonials()`, up to 3, highest
   rating then longest message, never fabricated) and an **optional per-unit walkthrough-
   video slot** (`src/lib/walkthrough-videos.ts`, ships empty — no schema migration, no
   media uploaded) on each listing page, both near the gallery.
5. **Booking CTA simplification**: the listing-page "Agree to Rules to Book" checkbox gate
   is removed from `BookingCard.tsx` — it duplicated a gate `BookingForm.tsx`'s checkout
   (`/book`) already enforces at both its form and payment steps. The CTA now reaches
   `/book` as soon as dates are chosen.

### Reason
The October SEO review and the Nov 9 chat-usage audit both pointed at the same underlying
problem: a visitor sees an Airbnb-keyword-stuffed title instead of a plain name they can
place themselves against, an inconsistent Wi-Fi figure between the two buildings with no
stated reason, reviews buried below a long description, and a listing-page CTA that forced
an extra step (reading and checking a rules box) before a guest could even reach checkout —
where the same agreement is required anyway. October GA4 showed 1 `booking_confirmed` and
availability checks down 60%; these are the lowest-risk, highest-leverage fixes available
without touching pricing, payment, or availability logic.

### Implications
- `Property.name`/`tagline`/the Mickey rows' Mbps wording are still stale in the production
  DB — the display-name/best-for fix is fully live in code with **no DB write required**
  (slug-keyed override), but a TEMPORARY DEC-012 admin-gated route,
  `src/app/api/admin/dev/fix-listing-presentation/route.ts` (GET dry run + `planHash`, POST
  confirm + `planHash`), plans/applies the matching production content correction — not yet
  run. See `HIL_PROJECT_STATUS.md` for the Owner's GET-then-POST steps. The same route also
  corrects `dev.haveninlipa.com`'s `[DEVDB]`-prefixed titles if Cedric wants that too.
- A future listing (a 6th property) needs its own `CANONICAL_PROPERTY_DISPLAY` entry — the
  helpers fall back to the old derived/raw name otherwise, not a crash, but silently misses
  the "best for" line.
- Any future Airbnb-comparison request anywhere on the site should be checked against both
  this decision's narrow scope and [DEC-030](#dec-030--no-individual-airbnb-listing-link-anywhere-footer-social-row-is-facebookinstagramtiktokyoutube-only-the-blogs-broken-airbnb-vanity-link-repoints-to-direct-booking)'s link policy before deciding what "no Airbnb" covers on a given page.
- `src/lib/booking-card-cta.ts` is the new single source of truth for the listing-page
  CTA's disabled/label logic — it takes no rules-agreement parameter at all, which is the
  guard against that gate quietly coming back.

### Supersedes
DEC-032's "B38/Mickey is unaffected, stays 520 Mbps" note — for marketing-language
consistency only; the underlying speed-test fact for B34 is unchanged, and B38 is not
claimed slower.

**Addendum, 2026-11-15 — extending the still-unrun route to also fix stored meta/speed
fields and taglines; still not run.** Cedric reviewed this decision's dev deployment and
confirmed two things stay exactly as they are and are **not to be reopened**: the checkout
Airbnb-savings calculator (`BookingForm.tsx`) and the on-site Airbnb comparisons that
explain direct-booking savings — the "Why book direct instead of Airbnb?" FAQ entries and
the `About`/`Staycation` pages' savings copy. Separately, dev evidence surfaced two gaps
in the production correction this decision already called for but had not yet run:

1. `seoTitle` was missing from the route's Prisma `SELECT` entirely, so a stale speed
   figure there (dev's `cozy-1-bedroom` row reads "...— 400 Mbps WiFi | Haven in Lipa")
   was invisible to the plan.
2. `tagline` was only getting a partial substring fix (520→500+ for Mickey) rather than
   the whole-field rewrite to the plain "best for" line this decision's point 1 already
   put in code (`src/lib/property-display.ts`'s `CANONICAL_PROPERTY_DISPLAY[slug].bestFor`)
   — admin screens and any surface reading the raw column still showed the keyword string.

`src/lib/listing-presentation-fixes.ts` and the route were extended, same route/plan/hash
shape, still TEMPORARY/DEC-012, still not run against any database:
- `seoTitle` added to the `SELECT` and to the per-field stale-speed substring table
  (targeted exact-substring replacements, not a whole-field overwrite, so this still works
  if production, dev, and the seed differ slightly from each other).
- The reviewed speed-figure table now also covers B34/`cozy-1-bedroom`'s "400 Mbps"
  (a different, still-stale figure from the "340 Mbps" DEC-032 already corrected and
  removed the route for) alongside Mickey's "up to 520 Mbps" — both superseded by
  "500+ Mbps". The residual post-write scan now runs across **all 5** properties' speed
  fields, not just Mickey's 3, so an unreviewed stale figure anywhere aborts the whole run
  for a human to fix by hand, rather than silently surviving.
- `tagline` now gets its own whole-field rewrite (`planTaglineFix`) to the exact
  `bestFor` line, gated by an allow-list of known current/previous stored values per
  slug (including the dev `mickey-in-lipa--family-staycation--sleeps-7` variant,
  "Mickey-Themed • 500 Mbps Wi-Fi • Sleeps 7 • Garage") — anything else aborts rather than
  overwriting an unexpected admin edit. `prisma/property-content/{b34,mickey}-content.ts`
  taglines were updated to the same `bestFor` strings so seed stays in sync.
- Descriptions and FAQs that mention Airbnb are untouched except for a speed-figure
  substring if one is actually present — no rewording of the surrounding Airbnb copy,
  consistent with the "keep the calculator/FAQ as-is" instruction above.

Still built on `content/extend-listing-presentation-111526` (from `dev`), PR opened into
`dev`, not merged. The production and dev GET/POST commands are in the route's own comment
and in `HIL_PROJECT_STATUS.md`. No run has happened against any database.

**Addendum, 2026-11-15 — the production run, and the route was removed.** PR #117 (release
`dev` → `main`) and PR #116 (the extension above) landed first. The Owner (Cedric) then ran
`/api/admin/dev/fix-listing-presentation` once on production: GET dry run, planHash
`914e8a633bfc9051`, then POST with the matching `confirm`/`planHash` returned
`success: true`, 23 fields written across all 5 properties, and the post-write
re-verification passed (0 remaining changes). Checked logged out on `haveninlipa.com` the
same day: all five listing pages show the plain names and "best for" taglines, with no
"520 Mbps", no "400 Mbps", and no keyword taglines (e.g. "Netflix • Wi-Fi • 9 Pax •
Parking"). `/properties` may still lag up to an hour on the public-listings cache
([DEC-005](#dec-005--cache-the-query-not-the-response-a-page-cannot-set-its-own-cache-control-on-vercel)) — expected, not a failed run.

The route and its route-only POST gate (`APPLY_LISTING_PRESENTATION_CONFIRM`,
`checkApplyRequest`) were deleted in the follow-up PR, same precedent as the
`fix-b34-speed`/`fix-drive-times` route removals. `src/lib/listing-presentation-fixes.ts`'s
`planListingPresentationFixes` and its lib tests stay. A future one-off production content
correction needs a new temporary route, following the pattern above.

---

## DEC-035 — Discount codes gain optional date-range and allowed-weekday limits; a mixed stay discounts qualifying nights only, and zero qualifying nights is a rejection, not a silent ₱0 discount

Date: 2026-11-17
Status: Active. Built on `feature/discount-code-date-weekday-limits-111726` (from `dev` at
`e0ff767`, which equals production `main` / PR #119), Cedric pre-approved 2026-11-17. PR
opened into `dev`, **not merged**; nothing in this decision has reached `dev` or production.
**New migration `20261117194250_add_discount_code_validity_limits` is not applied to any
database by this PR** — see Implications.
Area: Website

### Decision
`DiscountCode` gains three optional, nullable columns: `validFrom` (`DateTime? @db.Date`),
`validUntil` (`DateTime? @db.Date`, inclusive), and `allowedWeekdays` (`String? @db.Text`,
a JSON `int[]` using the same `0=Sun…6=Sat` convention as `PropertyRate.dayOfWeek`). A stay
night (a UTC-midnight calendar date, [src/lib/dates.ts](../src/lib/dates.ts)) qualifies for
a code's discount only if it satisfies every bound the code has set — `validFrom ≤ night ≤
validUntil` (both ends inclusive) **and** the night's weekday is in `allowedWeekdays` —
where an unset bound imposes no constraint. Null/empty on all three (every existing code
today) is exactly today's behavior: every night qualifies.

**The mixed-stay rule** (`evaluatePromoDiscount` in
[src/lib/promo.ts](../src/lib/promo.ts), the single implementation
`computeBookingQuote` and `POST /api/discount-codes/validate` both call):
- A percentage discount applies to the sum of *qualifying* nights' server per-night rates
  only, never the full-stay total. Example: a 10%-off, Sun–Thu-only code on a Thu→Sat stay
  (nights: Thu, Fri) discounts only Thursday's rate; Friday stays full price.
- A fixed-amount discount is capped at the qualifying-nights subtotal, so it can never eat
  into a non-qualifying night's price.
- **Zero qualifying nights on an otherwise-valid code (exists, active, in scope, under
  `maxUses`) is a rejection, not a silent ₱0 discount** — `POST /api/discount-codes/validate`
  returns 4xx with a short English message naming whichever bound(s) are set (e.g. "This
  code is only valid on Sunday–Thursday nights. None of the nights in this stay qualify.").
  The guest never sees a code "apply" for ₱0 while still being attached to the booking.
- `computeBookingQuote` (used by the booking route, the checkout-attempts route, the Stripe
  payment-intent route, booking amendment, and Haven's read-only quote tools) also rejects
  an otherwise-valid, zero-qualifying code with the same `rejectionMessage`, returned as
  `quoteResult.error` — checkout and payment-intent surface it to the guest the same way
  they do any other quote error, not just the interactive validate endpoint. Only an
  unknown/inactive/wrong-listing/`maxUses`-reached code is still dropped silently, unchanged
  from before this decision.
- Extra-guest fee and the Stripe 6% fee are unaffected — the discount still touches only the
  nightly base, same as before this decision.

### Reason
Cedric wants `MICKEY-MIDWEEK` (10% off, already created, scoped to the 3 Mickey listings)
restricted to Sunday–Thursday stay nights, valid until 18 December 2026, without changing
how `WELCOME`, `WELCOMEBACK`, or the existing unrestricted `MICKEY-MIDWEEK` row behave today.
A full-stay-or-nothing discount would either over-discount a mixed Thu–Sat booking or force
an all-or-nothing rejection of stays that only partially overlap the intended weekday
window — neither matches a guest's or the Owner's expectation of "the midweek nights are
cheaper." Silently dropping a zero-qualifying code to ₱0 (rather than rejecting) was
rejected as a design because it would read to the guest as "the code didn't work" with no
explanation, and because [DEC-020](#dec-020--bookings-are-confirmed-only-after-server-side-pricing-and-stripe-paymentintent-verification-the-client-never-sets-the-amount)
already established that eligibility/amount decisions belong on the server, stated plainly,
not inferred from a silently-smaller total.

### Implications
- `evaluatePromoDiscount`/`nightQualifiesForDiscount`/`buildPromoRejectionMessage`/
  `describeDiscountLimits`/`parseDiscountLimitsInput` (all in `src/lib/promo.ts`, pure,
  DB-free, unit-tested) are the only place this math and wording live. Any future caller
  that needs to know whether a code applies to a stay must use these, not reimplement the
  percentage/fixed/cap logic inline — the exact failure mode [DEC-020](#dec-020--bookings-are-confirmed-only-after-server-side-pricing-and-stripe-paymentintent-verification-the-client-never-sets-the-amount)
  fixed once already (client-sent totals feeding a discount calculation).
- `POST /api/discount-codes/validate` now requires `checkIn`/`checkOut` (in addition to
  `code`/`propertyId`) and recomputes the discount from `getDailyRates` server-side; a
  client-sent `nightlyTotal` (the old shape) is accepted but never read. `BookingForm.tsx`
  sends the stay dates instead.
- Admin (`/admin/discount-codes`) gained optional Valid-From/Valid-Until date pickers and
  Sun–Sat weekday toggles on both create and edit, validated by `parseDiscountLimitsInput`
  (validFrom must not be after validUntil; weekday values must be 0–6; an empty/all-cleared
  weekday selection persists as `null`, identical to never having set it).
- **Migration `20261117194250_add_discount_code_validity_limits`** adds the three columns —
  nullable, no defaults, no backfill, no data written. Per
  [DEC-026](#dec-026--deployments-never-change-the-schema-migrations-are-version-controlled-applied-by-an-operator-and-enforced-by-a-read-only-release-gate)
  (migrate-first), an operator must run `npm run db:migrate -- deploy --target dev …`
  against the dev database before the merge-to-`dev` Vercel build will pass the release
  gate, and the Owner must approve and run the equivalent production `deploy` before any
  future `dev`→`main` release that carries this change. This PR does not run either.
- After the production migration and release, Cedric sets `MICKEY-MIDWEEK`'s `validUntil`
  to `2026-12-18` and `allowedWeekdays` to `[0,1,2,3,4]` (Sun–Thu) in `/admin/discount-codes`
  — not set by this PR, and not a database write this PR performs.
- Haven's read-only tools (`get_quote`, `find_stay` in `src/lib/haven/tools.ts`) call
  `computeBookingQuote` without ever passing a `discountCode` — Haven does not apply promo
  codes today, so this decision does not change her behavior; confirmed by inspection, not
  assumed.

### Supersedes
None — purely additive to the `DiscountCode` model and to the discount-amount calculation
already established by [DEC-020](#dec-020--bookings-are-confirmed-only-after-server-side-pricing-and-stripe-paymentintent-verification-the-client-never-sets-the-amount).

---

## DEC-036 — Early check-in/late checkout is now a per-listing rate (₱400/hr Mickey in Lipa, ₱300/hr Original Haven in Lipa), not a flat ₱200/hr

Date: 2026-11-17
Status: Active. Built on `feature/haven-per-listing-early-late-rates-111726` (from `dev` at
`440e90a`, which equals production `main` / PR #121), Cedric corrected 2026-11-17 4:57 PM CT.
PR opened into `dev`, **not merged**; nothing in this decision has reached `dev` or
production. No migration — see Implications.
Area: Website

### Decision
The early check-in / late checkout hourly fee established by
[DEC-014](#dec-014--a-metered-fee-₱200hr-early-check-in--late-checkout-rides-the-existing-additionalcharge-model-as-a-creation-mode-not-new-columns)
is no longer a single flat ₱200/hour for every listing. It is now two group rates:
**₱400/hour** for the three Mickey in Lipa (B38) listings (every slug beginning
`mickey-in-lipa`) and **₱300/hour** for the two Original Haven in Lipa (B34) listings
(`cozy-1-bedroom`, `spacious-2-bedroom`). The policy itself is unchanged — still never
guaranteed, still subject to the cleaning schedule/adjacent reservations, still "subject to
confirmation" — only the rate's source changed, from one constant to a per-listing lookup.

Implemented entirely as a code constant keyed by listing group in
[src/lib/hourly-fee.ts](../src/lib/hourly-fee.ts) (`hourlyFeeRateFor`, `hourlyFeeLabelFor`,
`HOURLY_FEE_RATES_DESCRIPTION`) — **no Prisma migration, no new column.** There is still no
DB field for this rate (`housePolicies` only carries check-in/check-out times); an
unrecognized/future listing resolves to `null` from `hourlyFeeRateFor`, never a silent
fallback to either number or to the old ₱200.

Every call site that read the old flat `HOURLY_FEE_RATE` now resolves the rate from a real
listing: the admin Additional Charge API/UI (`src/app/api/admin/charges/route.ts`,
`AdditionalChargesManager.tsx`) resolve it from the booking's own `property.slug`; Haven's
`get_property_details` and `check_early_late` tools (`src/lib/haven/tools.ts`) resolve it
from the tool's own resolved slug; `owner-facts.ts`'s `OWNER_FACT_ALLOWED_AMOUNTS` now allows
both 400 and 300 (not 200); `post-process.ts`'s price guard gained
`buildHourlyFeeFallbackText(rate)` — `chat-service.ts` passes the specific listing's rate
when one is already known this turn (`propertyResolution.status === "unique"`), or `null`
(both-rates wording) when it isn't — so a hallucinated/stale ₱200/hour claim is corrected to
the right number instead of a generic "ask us via Messenger" fallback. Extra-guest fees
(also ₱300/₱400, but per guest per night, charged automatically via `computeBookingQuote` —
unrelated to this admin-assessed hourly fee) are unaffected; the price guard's fee-vs-total
context regexes already told the two apart before this change and still do.

Guest-facing copy updated to state both rates: `src/lib/faqs.ts` ("Can I check in early or
check out late?"), `src/app/terms/page.tsx` (§5 Check-in & Check-out), `src/lib/chat/chat-
tree.ts` (`info-checkin` node).

### Reason
Cedric confirmed the hourly rate was never actually flat — Mickey in Lipa (the larger B38
houses) has always been ₱400/hour and Original Haven in Lipa (B34) ₱300/hour. The ₱200/hour
figure in DEC-014/SEO-DEC-013 was simply wrong for both groups and needed correcting in
guest-facing copy and Haven before it caused an incorrect quote or admin charge.

### Implications
- `HOURLY_FEE_RATE` (the old single constant) no longer exists — any future code must call
  `hourlyFeeRateFor`/`hourlyFeeLabelFor` with a real listing, never reintroduce a flat
  default. A sixth listing outside both named groups needs this file updated explicitly;
  it will not silently inherit either rate.
- DEC-014's AdditionalCharge-as-creation-mode architecture (no new columns, amount computed
  server-side from `hours × rate`) is otherwise unchanged — only the rate's source changed.
- [SEO-DEC-013](#migrated-seo-decisions) is superseded for the ₱/hr figure only; its check-in
  (2:00 PM/3:00 PM) and checkout (noon) times are still active and untouched by this decision.
  The historical `content/seo/archive/` text for SEO-DEC-013 is not rewritten — only the live
  cross-reference table above now points to this entry.

### Supersedes
[DEC-014](#dec-014--a-metered-fee-₱200hr-early-check-in--late-checkout-rides-the-existing-additionalcharge-model-as-a-creation-mode-not-new-columns)'s
₱200/hour figure (its AdditionalCharge-as-creation-mode architecture is otherwise unchanged)
and [SEO-DEC-013](#migrated-seo-decisions)'s ₱200/hr figure (its check-in/checkout times are
unaffected).

---

## DEC-037 — Public privacy policy §3 now discloses SMS/marketing consent and the STOP opt-out

Date: 2026-11-18
Status: Active. Built on `content/privacy-sms-consent-111826` (from `dev` at `42f0670`, which
equals production `main` / PR #123, after PR #123 merged). PR opened into `dev`, **not
merged**, not released to `main`. No migration — copy + docs only.
Area: Website | Security/Privacy/Compliance

### Decision
`src/app/privacy/page.tsx` §3 ("How We Use Your Information") now discloses, in plain
English: if a guest gives their mobile number and agrees (e.g. at booking or a sign-up),
Haven in Lipa may send SMS about their booking and occasional offers/promotions; marketing
SMS is sent only with consent; message frequency varies and standard carrier charges may
apply; a guest can opt out of marketing SMS at any time by replying STOP, and booking-related
messages may still be sent after that; consent to marketing SMS is never a condition of
booking; and mobile numbers are handled under the Philippine Data Privacy Act of 2012
(RA 10173) and are never sold. The existing §3 heading, bullet list, and closing sentence
("We do not sell, rent, or share your personal information with third parties for marketing
purposes.") are unchanged. The public policy text does not name any SMS vendor, quote rates,
or mention Wi-Fi.

### Reason
The Owner (Cedric) approved this wording on 2026-11-18, so the public policy accurately
covers SMS/marketing consent and the STOP opt-out already implemented in the booking/guest-
messaging system (`Booking.optedOutAt`) — the policy previously only covered transactional
SMS compliance (see the SMS section of
[HIL Website Technical Specification.md](HIL%20Website%20Technical%20Specification.md)), not
a marketing-consent disclosure.

### Implications
This is a policy-page disclosure, not a change to SMS sending behavior or to the existing
STOP handling (`POST /api/sms/inbound` still sets `Booking.optedOutAt`; nothing in that flow
changed). No vendor name may appear on this public page in any future edit to §3. Any future
change to the SMS sending/opt-out *behavior* itself is a separate decision, not covered by
this entry.

### Supersedes
None

---

## DEC-038 — Discount codes gain an optional minimum-nights gate on the whole stay, additional to DEC-035's per-night mixed-stay rule

Date: 2026-11-30
Status: Active. Built on `feature/promo-min-nights-113026` (from `dev` at `0f0e18f`, which
equals production `main` / PR #127), Cedric approved 2026-11-30 (America/Chicago). PR
opened into `dev`, **not merged**; nothing in this decision has reached `dev` or production.
**New migration `20261130190000_add_discount_code_min_nights` is not applied to any
database by this PR** — see Implications.
Area: Website

### Decision
`DiscountCode` gains one more optional, nullable column: `minNights` (`Int?`). Unlike
[DEC-035](#dec-035--discount-codes-gain-optional-date-range-and-allowed-weekday-limits-a-mixed-stay-discounts-qualifying-nights-only-and-zero-qualifying-nights-is-a-rejection-not-a-silent-₱0-discount)'s
`validFrom`/`validUntil`/`allowedWeekdays`, which qualify or disqualify individual stay
nights, `minNights` is a gate on the length of the **whole stay** — the same paid-night
count (`checkOut − checkIn`) `computeBookingQuote` already uses. If a code has `minNights`
set and the stay has fewer nights than that, the code is rejected outright, with a clear
message naming the minimum (e.g. "This code needs a stay of at least 7 nights.") — never a
partial discount, and never a silent full-price charge. If the stay meets the minimum,
DEC-035's mixed-stay rule still runs exactly as before (a date window and/or allowed
weekdays may still discount only some nights, or reject with zero qualifying nights). Null
(or unset) `minNights` — every code before this decision — has no minimum, unchanged.

The minimum check runs **first**, inside `evaluatePromoDiscount()`
([src/lib/promo.ts](../src/lib/promo.ts)) — the same single implementation
`computeBookingQuote` and `POST /api/discount-codes/validate` both call, so the two can
never drift. A stay too short for `minNights` is rejected with the minNights message before
any per-night weekday/date evaluation runs; a stay that meets `minNights` falls through to
the existing DEC-035 logic unchanged.

**Admin booking amendment (`src/lib/booking-amendment.ts`).** Unlike DEC-035's
weekday/date limits — which, for a booking that already holds dates, stay "preserve" mode
(the stored discount is left as-is; a reference quote is shown for comparison only, even
if it would now fail) — a `minNights` violation is treated more strictly: if an amendment
changes `checkIn`/`checkOut` and the booking's already-applied code has a `minNights` that
the amended stay no longer meets, the amendment is **rejected outright** (in both "preserve"
and "requote" pricing modes), with the same guest/admin-facing message. This is a
deliberate difference from the weekday/date precedent, not an oversight: an amendment is an
admin action taken right now, so "leave the old discount attached and just show a mismatched
reference" was judged a worse outcome for a minimum-nights violation than for a
partial-discount mismatch — the gate exists specifically so a stay can never be shortened
underneath an already-attached code.

### Reason
Cedric wants two codes he will create himself after this ships — `WEEK10` (10% off, 7-night
minimum) and `MONTH20` (20% off, 30-night minimum) — as examples of a plain "stay long
enough to earn this discount" rule. Today a code like this would also discount a one-night
stay, which is not the intended offer. A minimum-nights rule is a different shape of
constraint than DEC-035's per-night qualifiers: those decide *which nights* of a stay are
discounted, but neither can express *"don't apply at all unless the stay is at least N
nights long"* without either discounting a too-short stay at the full rate (wrong) or
inventing a fractional partial discount for a length requirement (meaningless — a stay
either is or isn't long enough). A dedicated whole-stay gate, checked before the per-night
rule, is the correct and minimal extension.

### Implications
- `evaluatePromoDiscount`/`describeDiscountLimits`/`parseDiscountLimitsInput` (all in
  `src/lib/promo.ts`, pure, DB-free, unit-tested) gain `minNights` alongside the DEC-035
  fields; a new `buildMinNightsRejectionMessage(minNights)` provides the guest-facing
  wording. Any future caller that needs to know whether a code applies to a stay must keep
  using these, not reimplement the length check inline — the same failure mode DEC-020 and
  DEC-035 already guard against.
- `POST /api/discount-codes/validate` and `computeBookingQuote` both pass the code's
  `minNights` through to `evaluatePromoDiscount` — no new endpoint, no new request field.
- Admin (`/admin/discount-codes`) gained an optional "Minimum Nights" number field on
  create and edit, validated by `parseDiscountLimitsInput` (integer ≥ 2 only; blank/empty
  normalizes to `null`; 0, negative, 1, or a non-integer value is rejected rather than
  silently coerced — a `minNights` of 1 or less is "no useful minimum"). The **Limits**
  column (`describeDiscountLimits`) now appends `"min N nights"` when set, e.g. "Sun–Thu,
  until 18 Dec 2026, min 7 nights".
- **Migration `20261130190000_add_discount_code_min_nights`** adds the one column —
  nullable, no default, no backfill, no data written. Per
  [DEC-026](#dec-026--deployments-never-change-the-schema-migrations-are-version-controlled-applied-by-an-operator-and-enforced-by-a-read-only-release-gate)
  (migrate-first), an operator must run the dev `deploy` before the merge-to-`dev` Vercel
  build will pass the release gate, and the Owner must approve and run the equivalent
  production `deploy` before any future `dev`→`main` release that carries this change. This
  PR does not run either.
- After the production migration and release, Cedric creates `WEEK10` (10% off, `minNights`
  7) and `MONTH20` (20% off, `minNights` 30) in `/admin/discount-codes` — not created by this
  PR, and not a database write this PR performs.
- Haven's read-only tools still do not pass a `discountCode` ([DEC-035](#dec-035--discount-codes-gain-optional-date-range-and-allowed-weekday-limits-a-mixed-stay-discounts-qualifying-nights-only-and-zero-qualifying-nights-is-a-rejection-not-a-silent-₱0-discount)'s
  finding re-verified by inspection) — this decision does not change her behavior.

### Supersedes
None — purely additive to the `DiscountCode` model and to `evaluatePromoDiscount`, on top of
[DEC-035](#dec-035--discount-codes-gain-optional-date-range-and-allowed-weekday-limits-a-mixed-stay-discounts-qualifying-nights-only-and-zero-qualifying-nights-is-a-rejection-not-a-silent-₱0-discount).

---

## DEC-039 — Mobile sticky bar observes the real Book button, not the whole quote card; new `view_quote`/`begin_checkout` GA4 events; `book_click` now also wired on the quote CTA

Date: 2026-11-30
Status: Active. Built on `feature/checkout-funnel-113026` (from `origin/dev` at `0f0e18f`).
PR opened into `dev`, **not merged**, not released to `main`. No migration — UI + analytics
only.
Area: Website | Analytics

### Decision
Two Owner-approved fixes, shipped together: (1) on the listing page's mobile quote widget,
the sticky bar's visibility check now watches the actual Book button (`#bc-book-cta`)
instead of the entire `#book` card, and once a priced/available quote exists it shows the
stay total and a `Book — ₱X` CTA (the same `bookingCtaLabel()` string, same navigation) in
place of the default "Check Availability" content — so the total and a primary Book CTA are
reliably on screen without scrolling once a quote is shown. The card itself is reordered so
the fee breakdown and CTA sit above the decorative property-details list, and the property's
existing `pricingNotes.deposit`/`.cancellation` text is now shown near the button. (2) Two
new GA4 events — `view_quote` (fired once per distinct priced quote) and `begin_checkout`
(fired on the Book click that actually starts checkout) — and a fix to `book_click`, which
had never been wired onto the listing-page quote CTA at all.

### Reason
A GA4 funnel re-run for 27 Oct–29 Nov 2026 (property 532187541) found 35 quote starts
(`check_availability`) but only 6 checkout starts (no `begin_checkout` existed; the closest
proxy, `add_payment_info`, had 13 events from 6 users) and 3 completed bookings — the
quote-to-checkout drop, worst on mobile (27 of 35 quote starts), with no dedicated event to
measure it. Separately, `book_click`'s user count (3) exactly matched completed bookings
(3), which was suspicious: the listing-page quote CTA — the button that actually starts
checkout — had no `data-analytics` attribute at all, so `book_click` was effectively only
measuring the payment screen's "I've Paid"/Pay buttons, i.e. completers, not checkout
starters. Investigating the mobile drop found the sticky bar's `IntersectionObserver` watched
the whole `#book` card for visibility; because that card is tall (price, three date/guest
fields, fee breakdown, CTA, trust row, details list), its top edge alone (the date pickers)
could stay intersecting the viewport while the actual total and Book button further down were
off-screen — suppressing the one surface that could have shown them.

### Implications
- `isQuoteReady()` (`src/lib/booking-card-cta.ts`) is the single, pure, unit-tested
  definition of "a quote is showing" — it drives both the sticky bar's variant switch and the
  `view_quote` fire-once guard, so the two cannot disagree about what counts as a quote.
- `view_quote`/`begin_checkout` share one param builder (`buildQuoteValueParams()`,
  `src/lib/ga4-checkout-funnel.ts`) so `property`/`value`/`currency` can't drift in shape
  between the two events. Neither is a key event — `begin_checkout` is GA4's own recommended
  name for this step, but marking it a key event would still inflate conversions the same way
  marking `book_click` would (unchanged rule from [DEC-021](#dec-021--ga4-runs-only-on-the-production-hostname-and-never-on-admin-routes-owner-devices-are-tagged-internal-not-excluded)/[DEC-022](#dec-022--unfinished-checkouts-are-recorded-before-the-booking-exists-and-alerted-after-10-minutes-via-vercel-cron-add_payment_info-is-a-funnel-step-not-a-key-event)).
- `book_click` now fires at **two** distinct funnel points — the quote-to-checkout CTA
  (listing page + mobile sticky bar) and the payment-step confirm buttons (unchanged). Reading
  `book_click` alone no longer cleanly separates "started checkout" from "submitted payment" —
  use `begin_checkout` for checkout-start and `booking_confirmed`/`purchase` for completion.
  The payment-step `book_click` attributes were **not** touched, so the existing
  submission-failure-gap reading (`book_click` immediately before `booking_confirmed`) still
  holds for that leg specifically.
- A future mobile widget redesign should keep observing the actual CTA element for
  visibility logic, not a wrapping container — the bug this fixes is a general trap for any
  "hide a duplicate control while the real one is visible" pattern on a tall card.
- `BookingQuoteContext.tsx` (a small React context, not a store) is the precedent for sharing
  state between a client component mounted inside a server-rendered page and another client
  component elsewhere in that same page's tree, without duplicating the state owner or
  lifting everything into the page itself.
- No change to pricing calculations, `/api/rates`, `/api/availability`, payment methods, or
  booking statuses. No DEC-034 regression — the listing-page CTA still does not gate on a
  rules-agreement checkbox.

### Supersedes
None

---

## DEC-040 — Every blog article carries a sitewide "Check availability" CTA (after the intro, and at the end), linking to direct booking with a fixed UTM set

Date: 2026-11-30
Status: Active. `hil-seo` v1.1.11 artifact built (`content/seo/runs/113026/`), **pending
Owner upload** — not yet live on `blog.haveninlipa.com`.
Area: Blog

### Decision
On `blog.haveninlipa.com`, every singular published post gets a clear, obvious "Check
availability" call to action — a short line plus a button — injected after the intro
paragraph and again at the end of the article, linking to
`https://haveninlipa.com/properties?utm_source=blog&utm_medium=cta&utm_campaign=article`.
No other UTM params are added. The CTA is independent of (and must not alter) the separate
Stay Match plugin's own mid-article "Where to stay" card on enrolled posts. Implemented as
a new `hil-seo` module, `includes/article-cta.php` (filter `hil_seo_article_cta`, default
on), render-time only via `the_content` — no post content is written to the database.

### Reason
The blog theme's header already has a "Book Now" button to `/properties`, but it carries
no UTM tagging and is easy to miss while reading an article. Cedric approved adding an
in-article CTA so blog readers have an obvious, trackable path to direct booking without
waiting to reach the end of the page or scroll back to the header, and so blog-driven
booking traffic can be attributed via a fixed UTM set rather than conflated with other
referral paths.

### Implications
- `includes/article-cta.php` runs at `the_content` priority 5 — ahead of `wpautop` and
  ahead of Stay Match's own `the_content` filter — so its "after the intro" insertion point
  is always the article's real first paragraph, not a paragraph that happens to land inside
  a Stay Match card. Both blocks are independent, self-contained elements; neither strips,
  wraps, or replaces the other.
- The three named UTM params (`utm_source=blog`, `utm_medium=cta`, `utm_campaign=article`)
  are the approved set for this CTA specifically — a future UTM scheme for a different blog
  surface (e.g. a future link-in-bio page, out of scope here) needs its own decision, not an
  assumed extension of this one.
- Copy is fixed and reviewed against `SEO-DEC-013`–`018`: no rates, prices, promo codes,
  Wi-Fi mentions, Airbnb links, or names in either CTA block.
- **PHP could not be verified in the session that built this artifact** — no `php` CLI was
  available, so `php -l` and the new standalone test
  (`content/seo/runs/113026/tests/test-article-cta.php`) could not be run. Verify both
  before, or immediately after, the Owner upload.
- Deploy note: `content/seo/runs/113026/HIL_SEO_v1.1.11_Deploy_Note.md`. Rollback: re-upload
  the 1.1.10 zip in `content/seo/runs/102226/`.

### Supersedes
None
---

## DEC-041 — The main site's gtag config always carries a cross-domain `linker` for `haveninlipa.com` / `blog.haveninlipa.com`

Date: 2026-12-01
Status: Active. Code live on branch `content/seo-nov-review-site-120126`, **not merged,
not deployed.**
Area: Website / Analytics

### Decision
`buildGtagConfig()` (`src/lib/analytics-config.ts`) always includes
`linker: { domains: ["haveninlipa.com", "blog.haveninlipa.com"] }` in the parameters passed
to `gtag('config', GA_MEASUREMENT_ID, …)` on the main site, regardless of debug/internal
state. This is unconditional, not feature-flagged — cross-domain measurement is a
correctness property of the shared GA4 property, not an experiment.

### Reason
The main site and `blog.haveninlipa.com` report to the same GA4 property and measurement
ID (`G-2SV2PXYB7T`) — the blog's `gtag('config', …)` call is a plain snippet in the
WordPress theme head, confirmed in `docs/HIL Blog Technical Specification.md`, not Site
Kit. With no `linker` config on either side, a reader who clicks a blog CTA
(`includes/article-cta.php`'s fixed `utm_source=blog&utm_medium=cta&utm_campaign=article`
link, DEC-040) lands on `haveninlipa.com` as a new GA4 client/session, so a booking that
reader completes is credited to `(direct)` / an Unassigned-adjacent channel instead of the
blog's channel — the November 2026 GA4 attribution review's starting question.

### Implications
- This covers only the main site's half of the linker. The blog's `gtag('config', …)` call
  lives in the WordPress theme head, outside this repo — adding `linker.domains` there, or
  using GA4 Admin's "Configure your domains" cross-domain feature (the lower-effort,
  code-free alternative that covers both the decoration and the ingestion side at once), is
  an Owner/GA4-Admin task, not a `hil-seo` plugin change (the plugin does not inject the
  GA4 tag — confirmed by grep).
- Does not change `/pay/*` token redaction, the `/admin` exclusion, the debug-mode or
  internal-traffic flags, or the GA4 kill switch — `linker` is additive to the existing
  `buildGtagConfig()` output.
- `src/lib/__tests__/analytics-config.test.ts` and `analytics-track.test.ts` updated: the
  prior "no-op context produces an empty config" assertion now expects the linker object
  unconditionally.

### Supersedes
None
---

## DEC-042 — Every kitchen is induction-only (never gas); checkout is 12 noon at both houses; B34 check-in is 2 PM, B38/Mickey is 3 PM — enforced independently of the DB row

Date: 2026-12-02
Status: Active. Code on branch `content/haven-induction-checkout-120226`, **not merged,
not deployed. Production `Property.amenityDetails`/`propertyFaqs` rows still need a manual
admin edit** — this change does not write to the database.
Area: Website / Haven (AI chat)

### Decision
Settled facts, restated so they are never re-litigated:
- Every Haven in Lipa kitchen (B34: Cozy 1BR, Spacious 2BR; B38 "Mickey in Lipa": Sleeps
  7/11/15) has an **induction cooktop only** — there is never a gas stove, gas burner, or
  LPG at any listing.
- **Checkout is 12 noon** at both houses, every time.
- **Check-in is 2:00 PM at B34** (Cozy 1BR, Spacious 2BR / "Original Haven") and **3:00 PM
  at B38** (Mickey in Lipa) — these two times are never interchangeable; a B34 listing's
  check-in is never 3 PM, and Mickey's is never 2 PM.

These facts are enforced in three independent layers (prompt instruction alone is guidance,
not an enforcement boundary — DEC-029's precedent):
1. `buildOwnerFactsPrompt()` (`src/lib/haven/owner-facts.ts`) states all three facts in
   English and Tagalog, including instructing Haven to ignore a stale "gas"/"stove" tool
   result or amenity row.
2. `src/lib/kitchen-checkin-sanitizer.ts` — a new, pure, render/tool-result-time rewriter
   (`rewriteStoveToInduction`, `rewriteB34CheckInTime`, `sanitizeListingCopy`/
   `sanitizeListingCopyDeep`) that rewrites stale "Stove (gas)"/bare "Stove" kitchen copy to
   "Induction cooktop", and (B34 slugs only) a stale "3pm check-in" mention to "2pm". Wired
   into Haven's tools (`get_property_details`, `find_amenity`, `get-chat-tree.ts`'s static
   chat-tree house-rules node) and the public property page
   (`src/app/properties/[slug]/page.tsx`), so a deploy fixes the live pages and Haven's tool
   results even before the production DB row is hand-corrected.
3. A post-generation guard on Haven's own reply text (`fixGasStoveClaims`,
   `fixCheckoutElevenAmClaims`, `fixB34CheckIn3pmClaims` in `owner-facts.ts`, wired into
   `chat-service.ts`'s pipeline) rewrites a hallucinated "gas stove" claim, an "11 AM"/
   "alas-onse" checkout claim, or a B34-attributed 3 PM check-in claim to the correct fact,
   in the reply's own language — never touching a correct Mickey 3 PM check-in statement.

### Reason
Cedric (Owner) flagged a Haven chat on 2026-12-02 (America/Chicago): Haven told a guest
there is a gas stove and that checkout is 11 AM — both wrong. Root cause: the B34 seed and
live production `amenityDetails` said `"Stove (gas) with ventilation hood"` / `"Stove (gas)
with ventilation"` (Spacious 2BR / Cozy 1BR), and Mickey's said a bare `"Stove with
ventilation"` — neither ever said induction, so Haven's `get_property_details`/
`find_amenity` tool results (and the public property pages) were themselves wrong. The 11
AM checkout time is not in the repo anywhere (seed, FAQ, chat-tree, `/terms`, Welcome Book
all already say 12 noon) — most likely a generic-hotel-knowledge hallucination, and/or a
misreading of the B34 Welcome Book's check-out step ("tell the caretaker about an hour
before leaving"), which is a courtesy heads-up, not a different checkout time.

### Implications
- `prisma/property-content/b34-content.ts` and `prisma/property-content/mickey-content.ts`
  (the seed source) no longer say "Stove (gas)" or a bare kitchen "Stove" anywhere —
  verified by `src/lib/__tests__/no-gas-stove-content.test.ts`.
- Production `Property.amenityDetails`/`propertyFaqs` rows are **not** rewritten by this
  change (no DB write, no migration) — the sanitizer and owner facts are the stopgap until
  an operator re-runs the seed or hand-edits the admin rows.
- Does not change check-in times, the early/late hourly fees (₱400 Mickey / ₱300 Original
  Haven, DEC-036), rates, or Wi-Fi wording policy.

### Supersedes
None
---

## DEC-043 — Early check-in/late checkout reverts to a flat ₱200/hour at both houses, superseding DEC-036's per-listing ₱400/₱300 split

Date: 2026-12-03
Status: Active. Built on `content/early-late-fee-200-120326` (from `origin/dev` at
`c0f82ca`, which equals production `main` after release PR #141). PR opened into `dev`.
No migration — see Implications.
Area: Website / Haven (AI chat)

### Decision
Cedric (Owner) corrected himself on 2026-12-03 (America/Chicago): the early check-in /
late checkout hourly fee is **₱200 per hour at both houses** — Original Haven in Lipa
(B34: Cozy 1-Bedroom, Spacious 2-Bedroom) and Mickey in Lipa (B38: Sleeps 7/11/15) — not
DEC-036's ₱400/hour Mickey / ₱300/hour Original Haven split. The policy itself is
unchanged: still never guaranteed, still subject to the cleaning schedule, adjacent
reservations, and team confirmation.

Trigger: on 2026-12-02 Haven quoted ₱300/hour (Original Haven) and ₱400/hour (Mickey) in
Tagalog on production — DEC-036's published rates, working exactly as designed — and the
Owner flagged the underlying per-listing rate itself as a mistake on his part.

`src/lib/hourly-fee.ts` now publishes a flat 200 for every known listing slug
(`hourlyFeeRateFor` still returns `null`, never 200, for an unrecognized/future listing —
the same no-silent-fallback discipline DEC-036 established). Every call site that reads it
picks up the new figure automatically: the admin Additional Charge API/UI
(`src/app/api/admin/charges/route.ts`, `AdditionalChargesManager.tsx`), Haven's
`get_property_details`/`check_early_late` tools (`src/lib/haven/tools.ts`),
`owner-facts.ts`'s prompt text, `post-process.ts`'s price-guard fallback
(`buildHourlyFeeFallbackText`/`FALLBACK_HOURLY_FEE_TEXT`), `system-prompt.ts`, and
guest-facing `src/lib/faqs.ts`, `src/app/terms/page.tsx` §5, and
`src/lib/chat/chat-tree.ts`'s `info-checkin` node.

A new post-generation guard, `fixEarlyLateHourlyFeeClaims` (`owner-facts.ts`, wired into
`chat-service.ts`'s pipeline right after the DEC-042 claim guards — same "a prompt
instruction alone is guidance, not an enforcement boundary" precedent as DEC-029/DEC-042),
rewrites a reply that states ₱300 or ₱400 per hour as the early-check-in/late-checkout fee
to the correct ₱200/hour statement, in the reply's own language. It's scoped to a
sentence/bullet that also names early check-in/late checkout AND pairs the 300/400 amount
with an hourly unit ("per hour"/"/hr"/"kada oras"/"bawat oras") — so it never touches a
correct extra-guest-per-night statement (see Implications).

### Reason
Cedric's own words: he made a mistake about the fee — it is ₱200/hour for both properties,
not DEC-036's per-listing split. Always still subject to availability and team
confirmation, never a guaranteed yes.

### Implications
- `OWNER_FACT_ALLOWED_AMOUNTS` (`owner-facts.ts`) now allows **200, 300, and 400** — 200
  because it's the published hourly fee, and 300/400 remain allowed because they are still
  the published extra-guest-per-night fees (₱300/night Original Haven, ₱400/night Mickey,
  charged automatically via `computeBookingQuote` — a different fee, unaffected by this
  decision). Dropping 300/400 from that set would let the price guard strip a correct
  extra-guest answer that has no tool call in context this turn.
- Extra-guest fees are untouched by this decision: ₱300 per guest per night at Original
  Haven (B34), ₱400 per guest per night at Mickey (B38) — these happen to share two of the
  same peso figures DEC-036 used for the *hourly* fee, which is exactly why
  `fixEarlyLateHourlyFeeClaims` is scoped to an early-check-in/late-checkout context
  specifically, never a blind "rewrite every ₱300/₱400" sweep.
- Check-in times (2 PM B34, 3 PM B38) and checkout (12 noon at both houses, DEC-042) are
  untouched.
- No migration — there was never a DB field for this rate (same as DEC-014/DEC-036).
- DEC-036's own entry above is left as historical record (it was a real, live decision and
  is the direct cause of this correction) — it is not rewritten as if it had always been
  ₱200.

### Supersedes
[DEC-036](#dec-036--early-check-inlate-checkout-is-now-a-per-listing-rate-₱400hr-mickey-in-lipa-₱300hr-original-haven-in-lipa-not-a-flat-₱200hr)'s
₱400/hour Mickey in Lipa / ₱300/hour Original Haven in Lipa split.
---

## DEC-044 — B34 guest capacity is Cozy 6 / Spacious 10 (IKEA daybed, not a sofa bed); content fixed in code, production DB fix goes through a temporary admin route

Date: 2026-12-06
Status: Active. Built on `content/b34-capacity-ikea-120626` (from `origin/main` at
`9c047f7`, which equals `origin/dev` after release PR #143). PR opened into `dev`. No
migration — see Implications.
Area: Website

### Decision
Cedric (Owner) replaced the sofa bed/roll-out setup in both B34 units with IKEA
furniture and corrected `Property.maxGuests` in admin: Cozy 1-Bedroom (`cozy-1-bedroom`)
is now **6**, Spacious 2-Bedroom (`spacious-2-bedroom`) is now **10** — up from 5 and 9.
The real bed setup: Cozy — a loft bedroom (queen bed + floor mattress, sleeps 3) plus a
living-room IKEA daybed (sleeps 3); Spacious — a master bedroom (queen bed + floor
mattress, sleeps 3), a second bedroom (bunk bed + floor mattress, sleeps 4), plus a
living-room IKEA daybed (sleeps 3). All beds, mattresses, and furniture in both units are
now IKEA. `Property.maxGuests`, pricing, `includedGuests`, and the extra-guest-per-night
fee were already correct before this PR — only guest-facing TEXT (seed content, the
display layer, FAQs, Haven's Welcome Book excerpt, the admin SEO placeholder) still said
"sleeps 5"/"up to 9"/sofa bed/roll-out, and this PR corrects that text to match.

Fixed: `prisma/property-content/b34-content.ts` (seoTitle/seoDescription/tagline/
heroSummary/bestForSegments/amenityDetails/propertyFaqs/housePolicies for both listings);
`src/lib/property-display.ts`'s `CANONICAL_PROPERTY_DISPLAY[slug].bestFor` for the two B34
slugs now builds its "sleeps N"/"up to N" number from a local `B34_MAX_GUESTS` constant
instead of a number baked into a literal sentence (DEC-007 in spirit — this module stays
Prisma-free per DEC-012/017, so it is a constant to keep in sync, not a live query);
`src/lib/faqs.ts`'s three capacity-comparison FAQ answers; `src/lib/haven/welcome-book.ts`'s
`HOUSE_RULES` max-occupancy line (what Haven tells a guest, scoped to B34 only per that
file's own header); the admin `PropertyForm.tsx` SEO-title placeholder example. A new
`src/lib/b34-capacity-fixes.ts` (same reviewed-replacement-table/exact-match/abort-on-
mismatch shape as `src/lib/b34-speed-fixes.ts`/`drive-time-fixes.ts`, DEC-016's extension)
plus a TEMPORARY DEC-012 route, `/api/admin/dev/fix-b34-capacity`, corrects the matching
production DB text — not yet run. Never writes `maxGuests`, price, `includedGuests`, the
extra-guest fee, or any booking field; never touches a review/testimonial, B38/Mickey, or
pricing/booking logic.

### Reason
Property.maxGuests and the real-world bed setup changed; the guest-facing copy describing
both units (and the FAQ/Haven answers guests actually see) had not caught up, so a guest
reading the site or asking Haven "how many can this sleep?" would get the old, now-wrong
answer and a now-nonexistent sofa bed/roll-out description.

### Implications
- Live `/properties/cozy-1-bedroom` and `/properties/spacious-2-bedroom` carry the
  corrected numbers and bed descriptions as soon as this PR is merged and deployed — the
  property detail pages are `force-dynamic` and read the content modules directly; only
  the *already-written* production DB text (from the 2026-11-15 listing-presentation run,
  which wrote the now-stale "sleeps 5"/"up to 9" into `Property.tagline`) needs the
  temporary route below.
- `src/lib/listing-presentation-fixes.ts`'s `KNOWN_TAGLINE_VARIANTS` allow-list gained the
  exact "sleeps 5"/"up to 9" strings that route's 2026-11-15 run wrote to production, so a
  hypothetical future re-run upgrades that value instead of aborting on it — that module's
  own target (`CANONICAL_PROPERTY_DISPLAY[slug].bestFor`) now resolves to "sleeps 6"/"up to
  10" automatically.
- **Known, intentionally untouched inconsistency:** `docs/HIL Website Technical
  Specification.md`, `docs/HIL SEO Technical Specification.md`, and this file's own
  [DEC-001](#dec-001--five-public-listings-are-two-physical-houses-capacity-claims-must-sum-per-house)
  still say Block 34's combined capacity is "up to 9" and the two-house simultaneous total
  is "24, not 47." Block 34's own combined max is now `max(6, 10) = 10`, so the live total
  (computed by `deriveHouses()`/`totalHouseCapacity()` in `src/lib/listings.ts`, which read
  the real `maxGuests` values, already correct) is now **25, not 24** — this was already
  true before this PR (the DB `maxGuests` values were already 6/10), so this PR did not
  cause it and does not fix it. Recomputing and re-approving the combined-house total is a
  decision-log change ([DEC-001](#dec-001--five-public-listings-are-two-physical-houses-capacity-claims-must-sum-per-house))
  outside this PR's scope — flagged for the Owner to decide, not resolved here.
- `SEO-DEC-014` below ("B34 Cozy 1-Bedroom capacity corrected to 5 guests") is superseded —
  its status is annotated below; its original text is left as historical record.
- No migration — `Property.maxGuests` was already correct before this PR; nothing here
  changes the schema or any booking/pricing field.

### Supersedes
`SEO-DEC-014`'s "Cozy 1-Bedroom capacity corrected to 5 guests" (see its annotated status
below).
---

## DEC-045 — Unified Guest Stay Registry (UGSR) Phase 1 (P02): `GuestStay` is a one-way, additive projection of `Booking`/`ExternalCalendarEvent`, never a second availability engine

Date: 2026-12-26
Status: Active. Built on `feat/ugsr-phase-05-1`. PR not yet opened. New migration
(additive) — see Implications. Not applied to any database.
Area: Website (data model / booking lifecycle)

### Decision
Per the Owner-approved planning specification
(`docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md`, all 14 §12 decisions accepted
2026-12-26), this PR implements Phase 0.5 (a shared DEC-042 check-in/checkout time
constants module) and Phase 1/P02 (the `GuestStay`/`GuestStayAccessCredential` schema and
its one-way sync). The decisions actually committed to code by this PR:

- `GuestStay` is a thin, persisted row, one-way synced FROM `Booking` (and, from Phase 2/P03
  onward, `ExternalCalendarEvent`) — it never drives availability math and is never read by
  `availability.ts`, `booking-amendment.ts`'s eligibility logic, or
  `external-calendar-sync.ts` (enforced by a static test,
  `src/lib/__tests__/guest-stay-one-way-invariant.test.ts`, not just a comment).
- `sourceChannel` and `reservationStatus` are open `String` columns (§12 item 14) — the same
  convention as `Booking.status` — so a future channel or status value never needs a
  migration.
- A field's `fieldProvenance` entry with `verified: true` is never silently overwritten by
  an automated sync (§4/§12 item 14's precedence rule) — verified in
  `src/lib/__tests__/guest-stay.test.ts` and `guest-stay-sync.test.ts`.
- `actualCheckInAt`/`actualCheckOutAt` ship in this first migration rather than a later one
  (§12 item 10).
- `GuestStayAccessCredential` is a separate table, vendor-reference-only — no raw PIN, no
  phone-derived code, ever stored (§12 item 1, §9.2); it is unused by Phase 1 (no write path
  yet) but the table exists so Phase 3/P04's admin UI has somewhere to write without a
  second migration.
- The one-way sync hook is wired into every HIL `Booking` create/status-change path:
  instant/direct booking creation (`src/app/api/bookings/route.ts`), the request lifecycle
  (`src/lib/booking-requests.ts`: create, approve, decline, expire), GCash/BPI "I've
  Paid"/Stripe confirmation (`src/lib/booking-payment.ts`'s `claimDates`), admin status
  changes (`src/app/api/admin/bookings/[id]/route.ts`), and `commitAmendment()`'s own
  transaction (`src/lib/booking-amendment.ts`) — the amendment case lands atomically with
  the `Booking` write it projects, every other case is a best-effort call after the
  `Booking` write commits (same convention as the existing `reconcileBookingDerivedBlocks`
  calls at those sites).
- DEC-042's check-in/checkout time constants (B34 2:00 PM, B38 3:00 PM, checkout 12:00 PM,
  Asia/Manila), previously duplicated across `owner-facts.ts` and
  `kitchen-checkin-sanitizer.ts`, are centralized in a new `src/lib/property-house-hours.ts`
  (§12 item 11) — both existing files now import the house-slug mapping and hour digits from
  it instead of redeclaring them; neither file's actual wording or regex *behavior* changed
  (verified by the existing `kitchen-checkin-sanitizer.test.ts` suite staying green
  unmodified).

Everything else in the spec's 14 §12 decisions (credential custody model's eventual vendor
choice, the external API's payload shape, the PII retention window's cron job, the privacy
policy update, admin RBAC, duplicate-merge UI) is **not** implemented by this PR — those are
Phase 2 (P03) through Phase 4 (P05) and remain spec-only until their own phase ships.

### Reason
The spec's planning phase (approved as PR #146, `docs/ugsr-plan`) deliberately recorded its
14 decisions without implementing any of them — "Approving this specification does not
authorize code, migrations, vendor setup or deploys." This is the first PR that turns a
subset of those decisions into committed schema and code, so they are recorded here against
the actual implementation rather than left as planning-only text.

### Implications
- New migration `prisma/migrations/20261226120000_add_guest_stay_registry/` (additive only
  — two new tables, no existing table touched) is **not applied to any database by this
  PR** — per DEC-026, an operator must apply it to dev before the merge-to-`dev` build
  passes the release gate, and the Owner must approve + apply it to production before any
  future `dev`→`main` release.
- `AdminPermission.guestStays`, the `/admin/guest-stays` UI, and any admin write path to
  `GuestStayAccessCredential` are Phase 3/P04 — not built here. The table exists but nothing
  in this PR ever inserts a row into it.
- `GuestStay` rows are created continuously from this PR onward for every HIL booking (not
  backfilled) — `src/lib/guest-stay-sync.ts`'s `planBackfillGuestStaysFromBookings()` is a
  dry-run-safe planning helper for older bookings, provided but **never invoked
  automatically** by any route or cron; running an actual backfill is a future operator
  decision, not authorized by this PR.
- No Airbnb-sourced `GuestStay` rows exist yet — Phase 2/P03 (classification against real
  sanitized iCal payloads, §5.1/§12 item 5) is a separate, still-unstarted phase.

### Supersedes
None — net new.

### Phase 2 (P03) addendum — Dec 26, 2026, branch `feat/ugsr-phase-2-ical`, not yet merged

Implements Airbnb iCal integration against **sanitized real payloads** captured from all
three of HIL's configured property feeds (Cozy 1BR, Spacious 2BR, Mickey Sleeps 7), not
just the spec's original synthetic assumption — see the spec doc's §4/§5.1 findings notes
for the full detail. Two points worth recording here because they correct or extend what
DEC-045 above assumed:

- **`GuestStay.externalReservationCode` IS populated from iCal, contradicting the original
  spec's §4 claim that no reservation code is ever available from iCal.** Real feeds carry
  it in VEVENT `DESCRIPTION`'s "Reservation URL" line. `src/lib/ical.ts` now parses
  `DESCRIPTION` (in-memory only — no new column was added or is needed; `ExternalCalendarEvent`
  still has no DESCRIPTION field), and `src/lib/guest-stay.ts`'s
  `extractAirbnbReservationCode()` extracts only the URL's trailing code, never the
  adjacent "Phone Number (Last 4 Digits)" line on the same DESCRIPTION — that remains
  unparsed, unstored, and unlogged everywhere in this registry, consistent with §9.2's
  phone-derived-PIN sensitivity.
- **No new tables, as the spec's Phase 2 row promised** — the sync hook
  (`reconcileGuestStaysFromExternalEvents`, `src/lib/guest-stay-sync.ts`) is called from
  `external-calendar-sync.ts` right after it persists its own `ExternalCalendarEvent`
  upserts/removals, wrapped in try/catch so a reconciliation error can never affect the
  external calendar sync result, derived sibling blocks, or availability — the one-way
  invariant test (`src/lib/__tests__/guest-stay-one-way-invariant.test.ts`) now carves out
  this file's import/call the same way it already did for `booking-amendment.ts`.
- The three captured real feeds contained no owner/maintenance-block event and no
  cancelled event, so that classification path (and the duplicate-prevention heuristic for
  a same-reservation-code recreate) is implemented per the spec's original recommendation
  but is **still unverified against a real sample of either shape** — flagged for whoever
  next captures one.
- §12 item 4 (privacy-policy disclosure of Airbnb-sourced guest data) remains **not done**
  and is still required before this phase reaches production.

### Phase 3 (P04) addendum — Dec 26, 2026, branch `feat/ugsr-phase-3-admin`, not yet merged

Implements the admin side: the `guestStays` permission module, the `/admin/guest-stays`
list/detail/create UI, and every write action the spec's §6.3 table calls for (guest-detail
correction, welcome message, actual check-in/out, needs_review resolution, manual duplicate
merge, and reference-only access-credential assignment/revocation). Decisions and
implementation choices worth recording:

- **One additive migration**: `prisma/migrations/20261226130000_add_admin_permission_guest_stays/`
  adds `AdminPermission.guestStays Boolean @default(false)` only — same pattern as the 7
  existing boolean columns (e.g. `promoCodes`). **Not applied to any database by this PR**
  (DEC-026). No other schema change was needed; `AdminLog.module` already accepts any
  string, so `"guestStays"` needed no migration.
- **A resolved/merged status must survive a later iCal sync (fixing a real gap found while
  implementing this phase):** the Phase 2 sync planner (`planGuestStayFromExternalEvent`,
  `src/lib/guest-stay.ts`) only protected a *duplicate-ambiguity* `needs_review` flag from
  being silently recomputed — an admin's `confirmed`/`cancelled` resolution for the
  *owner-block* or *unclassified-summary* `needs_review` causes had no such protection and
  would have been flipped back by the very next sync. Fixed by generalizing the same
  one-way-door mechanism: `ProvenanceField` gained a `"reservationStatus"` entry, and
  `planResolveNeedsReview`/`planMergeGuestStay` (`src/lib/guest-stay-admin.ts`) write
  `fieldProvenance.reservationStatus = { verified: true, ... }` whenever an admin resolves
  or merges a stay. `planGuestStayFromExternalEvent` now checks that lock before computing
  `reservationStatus`/`needsReviewReason` for an existing row, for both the owner-block
  branch and the main branch — dates and the reservation code still merge-update normally.
  A genuinely new source fact (the underlying calendar event being removed) still wins,
  since that path is the separate `planGuestStayCancellationFromRemovedExternalEvent`
  function, untouched by this lock. Verified by
  `src/lib/__tests__/guest-stay-resolution-sticky.test.ts`; all 107 pre-existing Phase 1/2
  tests still pass unmodified (the lock only activates when the new provenance entry is
  actually present, which no prior code path ever sets).
- **Resolving `needs_review` is restricted to non-`hil` stays.** A HIL direct booking's
  `reservationStatus` is always derived fresh from `Booking.status` by
  `syncGuestStayFromBooking` with no lock of its own — resolving it here would just be
  silently undone the next time anything touches that booking. An admin corrects a HIL
  stay's status from the Bookings/amend screen instead.
- **Credential grace period: 2 hours** after the house's noon checkout instant
  (`CREDENTIAL_GRACE_PERIOD_HOURS`, `src/lib/guest-stay-admin.ts`) — the spec called for "a
  short grace period" without naming one; this covers a late checkout/cleaning handoff
  without leaving a code valid for the rest of the day. A named constant, not inlined, so a
  future adjustment is a one-line change.
- **`credentialRef` validation rule:** reject if the entire value is digits-only (the
  classic PIN/phone shape), or if it contains the guest's own phone's last 4 digits as a
  standalone digit run; otherwise accept (bounded length, safe charset). Deliberately **not**
  a blanket "reject any run of 4+ digits" — that would also reject ordinary vendor
  reservation/credential ids that legitimately contain long digit runs (dates, sequence
  numbers), which §3.2's own examples expect to work. The operational convention
  `"method:guest_phone_last4"` (recording the *method*, never the digits) passes this rule.
- **Manual stay default status: `confirmed`.** An admin explicitly creating a walk-in/phone/
  manual-Airbnb-entry record is asserting it's real — but an overlap with an existing,
  non-cancelled, non-merged-away stay on the same property always forces `needs_review`
  regardless of what was requested, never an automatic merge (§12 item 12, unchanged).
- **Merge never copies contact fields from the duplicate onto the survivor.** The spec
  allows it "if safe"; cross-record provenance (whose `verifiedBy`/`verifiedAt` would a
  copied field even carry?) isn't safe to improvise, so this PR leaves it to a manual edit
  on the survivor instead.
- A cancelled resolution or a merge both revoke the stay's active access credential in the
  same database transaction as the status write (spec §9's "cancelled → revoke" rule).
  Credential expiry (checkout + grace elapsed, or `actualCheckOutAt` recorded) is computed
  on read, never by a cron, per the spec's explicit "do not add a cron."
- §12 item 4 (privacy-policy disclosure of Airbnb-sourced guest data) remains **not done**
  and is still required before Phase 2 or this phase reaches production.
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

---

## DEC-046 — Unified Guest Stay Registry (UGSR) Phase 4 (P05): Secure Guest Stay v1 API — first versioned external API, token format, zero-cache revocation, property/house scoping, minimal payload, rate limiting

Date: 2026-12-26
Status: Active. Built on `feat/ugsr-phase-4-api`. PR not yet opened. New migration
(additive) — see Implications. Not applied to any database. **MVP complete** (Phases
0.5–4 of the UGSR spec).
Area: Website (external API / security)

### Decision

Per the Owner-approved planning specification
(`docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md` §7, all 14 §12 decisions accepted
2026-12-26), this PR implements Phase 4/P05: the `ApiClient`/`ApiClientProperty`/
`ApiAccessLog` schema, the external `GET /api/v1/guest-stays/by-property/{slug}` and
`GET /api/v1/guest-stays/by-house/{houseCode}` endpoints, the admin API-client
management UI/routes, and the API documentation
(`docs/claude/HIL_API_Guest_Stays_v1.md`). This is the **first versioned, externally
authenticated API surface in this repo**.

- **One additive migration**:
  `prisma/migrations/20261226140000_add_guest_stay_api_clients/` adds three brand-new
  tables (`ApiClient`, `ApiClientProperty`, `ApiAccessLog`) — zero `DROP`/`RENAME`/
  narrowing, no existing table touched. **Not applied to any database by this PR**
  (DEC-026).
- **Token format**: `<prefix><clientKey>.<secret>`, prefix `hil_live_` in production,
  `hil_test_` everywhere else. When `VERCEL_ENV` is set, it alone decides (`VERCEL_ENV ===
  "production"`); `NODE_ENV === "production"` is only the fallback when `VERCEL_ENV` is
  unset — Next.js sets `NODE_ENV=production` for every Vercel build including Preview, so
  checking `NODE_ENV` whenever `VERCEL_ENV` is already available would wrongly mint/accept
  `hil_live_` on `dev.haveninlipa.com` (a Preview deploy). A token minted in one environment
  is never valid in the other. `clientKey` is a random, non-secret, indexed lookup id (one Prisma
  `findUnique`, O(1)); only `sha256(secret + perClientSalt)` is ever persisted
  (`src/lib/guest-stay-api.ts`), matching the `hashIp()` "hash what doesn't need
  brute-force resistance" posture already used for Haven's rate limiter, not bcrypt (the
  secret is high-entropy and machine-generated, unlike a human-chosen `AdminUser`
  password).
- **Zero-cache revocation**: `ApiClient.revokedAt` is checked from the DB on every single
  call (`authorizeApiClient`) — there is no cache of "is this client valid" anywhere, so a
  revoked client's token is rejected on its very next call, with no propagation delay.
- **Uniform 401, deliberately stricter than the spec's own §7.9 illustrative example.**
  The spec's synthetic example differentiates a revoked client's message ("This client's
  credentials have been revoked.") from other auth failures. This PR's task authorization
  explicitly hardened that into a single uniform body —
  `{ "error": "Unauthorized.", "code": "UNAUTHORIZED" }` — for every failure mode: missing
  header, malformed token, wrong-environment prefix, unknown `clientKey`, wrong secret,
  and revoked client all collapse to the exact same response, so a caller can never learn
  *why* a token was rejected. Recorded here as a deliberate deviation from the spec text,
  not an oversight.
- **Property/house scoping is a hard authorization boundary**, not display scoping:
  `ApiClientProperty` is an explicit join table (unlike `DiscountCode`/`QuickReply`'s
  loose `propertyIds` JSON-array convention), checked server-side on every call. An
  unknown property slug and a real-but-out-of-scope property both return the identical
  `403 FORBIDDEN_PROPERTY`; same for an unknown house code vs. a real house the client has
  zero scoped members of — never distinguished, so a client can never enumerate valid
  slugs/codes it has no access to.
- **Minimal payload, SmartLock exclusion enforced in code, not just by convention**: the
  default `by-property`/`by-house` response is `{ propertyId, occupancyStatus, guest?:
  { firstName }, checkOutDate?, asOf }` — no last name, phone (including last-4 digits),
  email, financial data, admin notes, `credentialRef`, `lockAssignmentStatus`,
  `welcomeMessage`, `externalReservationCode`, `fieldProvenance`, or `bookingId`, ever.
  `resolvePropertyOccupancy()`'s Prisma `select` only pulls the fields the payload
  builders can use, and the builders themselves destructure named fields rather than
  spreading a row — a response-shape contract test
  (`src/lib/__tests__/guest-stay-api-routes.test.ts`) feeds a stay carrying every excluded
  field plus an attached credential and asserts none of it appears anywhere in the
  serialized JSON, as defense-in-depth against a future `select` regression.
- **`needs_review`/`cancelled`/merged-away stays are never surfaced as authorized
  occupancy** — `resolvePropertyOccupancy()`'s query filters to `reservationStatus:
  "confirmed", mergedIntoStayId: null`, and a second unit test feeds a non-confirmed /
  merged-away row directly into the function (simulating a future query regression) to
  prove it still reports `vacant`.
- **`maintenance` vs. `vacant`** reuses the existing `AvailabilityBlock.reason` family —
  only `maintenance`, `repair`, `deep_cleaning`, `pest_control` map to the API's
  `maintenance` status; every other reason (`owner_use`, `temporary_hold`,
  `personal_reservation`, `other`, `inventory_group`) reports `vacant` to this API, since
  none of them mean "an authorized guest is present" and the API's occupancy enum has no
  slot for "owner is here." An active authorized stay always takes precedence over a
  maintenance block (checked first, short-circuits before the block query result is used).
- **Rate limiting and audit share one table** (`ApiAccessLog`), the same dual-purpose
  precedent as `HavenChatUsage`: 60 requests/minute per authenticated client, 30
  requests/minute per hashed IP for calls that never resolved to a valid client (the
  brute-force guard). Every call — success or denied — writes exactly one row; `ipHash` is
  a salted SHA-256 of the caller's IP (reusing `hashIp()`/`getClientIp()` from
  `src/lib/haven/rate-limit.ts` directly rather than a second salt/implementation); the
  raw IP is never stored.
- Every response, success or error, carries `Cache-Control: private, no-store` —
  occupancy state is access-sensitive, unlike `properties.json`'s public CDN cache.
- **Admin side** (`/admin/guest-stays/api-clients`, `checkPermission("guestStays")`):
  create (name + properties → token shown once, never persisted/logged in plaintext,
  one `AdminLog` row), revoke (sets `revokedAt`, one `AdminLog` row, 409 if already
  revoked), and a read-only recent-access-log tail. **No edit-scope route** — narrowing or
  widening a client's property scope is revoke-and-recreate at MVP (§7.8), matching the
  spec exactly.
- §12 item 4 (privacy-policy disclosure of Airbnb-sourced guest data) remains **not done**
  and is still required before Phases 2–4 of UGSR reach production, same as every prior
  phase's addendum has flagged.

---

## Migrated SEO Decisions

Folded in verbatim (summary form; full text preserved) from the shared `/VSCode/seo`
workspace's `SEO_DECISIONS.md` on 2026-09-17, per `DEC-018` above. **Original identifiers
(`SEO-DEC-001`–`SEO-DEC-028`) are preserved exactly, not renumbered**, and kept in their
own section rather than merged into the `DEC-###` sequence above — they are SEO/content
decisions, not product/engineering architecture decisions, and mixing the two numbering
systems would make neither a reliable index. The full archived source is preserved at
[content/seo/archive/SEO_DECISIONS.md](../content/seo/archive/SEO_DECISIONS.md); this table
is a summary only.

| # | Status | Decision |
|---|---|---|
| **SEO-DEC-001** | Superseded (by SEO-DEC-005) | Strategic continuity for the 2026-05-31 audit: keep the existing 6-cluster tracker, no net-new strategy. |
| **SEO-DEC-002** | Active | Lodging competitor set redefined to OTAs (Airbnb, Agoda-type), not local accommodation operators. |
| **SEO-DEC-003** | Active | `/weddings-accommodation` positioned as accommodation for a wedding party, not a venue — no `EventVenue`/`Event` schema (schema owned at product level, [DEC-008](#dec-008--weddings-accommodation-and-staycation-carry-faqpage-schema-only)). |
| **SEO-DEC-004** | Active (C7) / Cluster 5 retired | New keyword cluster "C7 — Occasions & Groups" added for wedding/group/reunion content; Cluster 5 retired. |
| **SEO-DEC-005** | Active | Strategy pivot: high-intent money pages (wedding/staycation) added alongside the discovery content engine, which stops being expected to produce bookings directly. |
| **SEO-DEC-006** | Active | Content freeze on new blog articles (#30+) from 2026-09-15 — a measurement window, not a new approval gate. *(Expanded 2026-09-27:)* New articles #30+ are paused so the window can show whether the August 2026 booking-intent changes raise main-site click share (1.9% baseline). Edits to existing posts and to already-scheduled posts are not blocked. Articles #38–41 (posts 847–850, scheduled 2026-09-25) were a one-time Owner authorisation and did **not** lift the freeze. No end date: Cedric decides at the early-October 2026 re-baseline, after GSC monitoring ends 2026-10-03 (SEO-DEC-027). |
| **SEO-DEC-007** | Active | Article #6 consolidated into `/staycation` via redirect rather than left as a competing page (execution order per [DEC-010](#dec-010--content-consolidation-always-goes-build--repoint--redirect-in-that-order)). |
| **SEO-DEC-008** | Active | Thin auto-generated archive pages (tag/author/category with no unique content) get `noindex, follow`. |
| **SEO-DEC-009** | Active | The SEO Analyst never edits or deploys to either codebase directly through a repository; the one exception (direct WordPress content editing) is content operations, not codebase access. |
| **SEO-DEC-010** | Active — Amended by SEO-DEC-029 (2026-09-27) | Direct WordPress content editing: modifying an existing published post is allowed via REST API; creating a post is always saved as a draft (`WP_ALLOW_PUBLISH=false`). |
| **SEO-DEC-011** | Active | Standing content lens: "where to eat" → "where to stay," operationalizing SEO-DEC-005 as an ongoing weekly discipline. |
| **SEO-DEC-012** | Active | Keyword-to-URL mapping rule: configuration-rental transactional queries map to the property/booking page; branded/franchise-adjacent terms map to the content hub, not a property page. |
| **SEO-DEC-013** | Superseded by [DEC-036](#dec-036--early-check-inlate-checkout-is-now-a-per-listing-rate-₱400hr-mickey-in-lipa-₱300hr-original-haven-in-lipa-not-a-flat-₱200hr) (2026-11-17), itself superseded by [DEC-043](#dec-043--early-checkinlate-checkout-reverts-to-a-flat-₱200hour-at-both-houses-superseding-dec-036s-per-listing-₱400₱300-split) (2026-12-03) | B34 check-in 2:00 PM / B38 "Mickey" check-in 3:00 PM; checkout 12:00 PM (noon) at both (still active) — the early-check-in/late-checkout fee is a flat ₱200/hr at both houses again (DEC-043); DEC-036's ₱400hr Mickey/₱300hr Original Haven split is historical only. |
| **SEO-DEC-014** | Superseded by [DEC-044](#dec-044--b34-guest-capacity-is-cozy-6--spacious-10-ikea-daybed-not-a-sofa-bed-content-fixed-in-code-production-db-fix-goes-through-a-temporary-admin-route) (2026-12-06) | B34 Cozy 1-Bedroom capacity corrected to 5 guests for all guest-facing content — now 6 guests (Property.maxGuests changed, IKEA daybed replaces the sofa bed/roll-out). |
| **SEO-DEC-015** | Active | Guest-facing payment copy says "Credit/Debit Card," never "Stripe." |
| **SEO-DEC-016** | Active | Public FAQ omits security-deposit and ID/KYC questions until a formal policy exists — states neither that a deposit is required nor that none is. |
| **SEO-DEC-017** | Active | Public FAQ/Quick Reply content boundary: never publishes arrival procedures, lockbox/access instructions, door/gate codes, or Wi-Fi credentials. |
| **SEO-DEC-018** | Active | The "free rebooking 14+ days out" offer is removed from all guest-facing content (FAQ, chatbot), with no replacement wording promising case-by-case rebooking. |
| **SEO-DEC-019** | Complete — executed and verified live | SEO Analyst's WordPress account upgraded from Author to Editor role only (Administrator explicitly withheld). |
| **SEO-DEC-020** | Complete 2026-09-19 (corrected earlier the same day) | Custom `hil-seo` plugin uses WordPress core's own sitemap (`/wp-sitemap.xml`); Yoast's sitemap is retired with a redirect at cutover. The 2026-09-07 "Executed" status was premature (a live redirect loop was found 2026-09-19); the transition was completed correctly on 2026-09-19 — see SEO-DEC-026. |
| **SEO-DEC-021** | Complete — executed and verified live | 18 articles misattributed to legacy user "Cassandra Kim" reassigned to the "Haven" author account; only the `author` field changes (URLs/dates/content preserved). |
| **SEO-DEC-022** | Complete — executed this session | Keyword Master synced with 3 previously-untracked live articles (#30, #36, #37), also explaining the 34-live-vs-#1–35-numbering gap (#6 consolidated per SEO-DEC-007). |
| **SEO-DEC-023** | Complete 2026-09-19 | Unsupported "1 hour from Manila" claim removed from 3 meta descriptions; approved wording is in `hil-seo`'s tag, Yoast is now deactivated and the two approved strings truncated by the 158-char trim were replaced (verified 27/27 posts, 2026-09-19). |
| **SEO-DEC-024** | Active | SEO Analyst owns the complete `hil-seo` (Yoast-replacement) implementation directly on `blog.haveninlipa.com` — no Web Work Stream handoff for this project. |
| **SEO-DEC-025** | Resolved and executed | Cutover-flag flip (and everything downstream) requires Administrator — a third WordPress-imposed permission exception found during execution; resolved via an Administrator-only cutover screen Cedric operates directly. |
| **SEO-DEC-026** | Executed 2026-09-19 — Yoast deactivated, not deleted | Sitemap/robots cutover order corrected to a loop-free sequence (Redirection rule off → Yoast XML sitemaps off → verify `/wp-sitemap.xml` → rule on → purge → GSC → deactivate Yoast, never delete); `hil-seo` v1.1.2 supersedes the never-installed v1.1.1; Yoast deletion deferred (`Footer.tsx` reads `_yoast_wpseo_focuskw`). |
| **SEO-DEC-027** | Active (2026-09-19) | Owner decisions after the production verification: technical cutover formally closed; 11 truncated meta descriptions rewritten (150–158 chars, no ellipsis); revised archive-title format accepted; no OG/Twitter on noindex archives; Yoast stays installed but inactive (deletion needs separate Owner approval); monitoring until GSC shows `wp-sitemap.xml` Success and one clean crawl cycle; a verification checkpoint after each of the six scheduled posts publishes. |
| **SEO-DEC-028** | Decided 2026-09-19 (edits in one owner batch) | Blog claim-durability rules for posts 75/205/552: wrong or contradicted figures (400/500 Mbps vs the listings' 340, 1-hour/2-hour travel times, obsolete Mickey 5/9/13) removed or corrected; volatile hard-coded rates and fares made number-free; current capacities (Cozy 5, Spacious 9, Mickey 7/11/15), policy windows and the cost-per-head math retained; post 75 description rewritten; post 763 handled by checkpoint, not reopened. |
| **SEO-DEC-029** | Active (2026-09-27, decided by Cedric; new — not part of the 2026-09-17 migration) | Publishing of Owner-approved batches: after Cedric approves each batch, new articles are scheduled as WordPress `future` posts at 08:00 `Asia/Manila` and verified via REST (publish date, category, SEO fields). Amends SEO-DEC-010 for approved batches only — anything not approved still defaults to draft. The SEO-DEC-006 content freeze still applies separately. |
| **SEO-DEC-030** | Active (2026-09-27; task approved by Cedric; new — not part of the 2026-09-17 migration) | Venue/destination-intent queries (`wedding destination in lipa`, `wedding venue in lipa`, `intimate wedding venue lipa`) are targeted from `/weddings-accommodation` by answering the couple's real question — Lipa as a wedding destination, where the churches/venues are relative to the homes, and where the wedding party and guests stay — **never** by claiming to be a venue. Title/meta may use "wedding destination" and "venue(s)" only in a locational or negating sense ("near Lipa's churches and venues", "we're not the venue"); the page states plainly that HIL is not a venue; schema stays `FAQPage`-only (DEC-008, SEO-DEC-003 unchanged). Venue names and drive times come only from owner-verified data already in the repo. |
| **SEO-DEC-031** | Active (2026-09-30, decided by Cedric) | Blog `<title>` keeps the " - Haven in Lipa Blog" suffix only when the full title fits in 60 characters; otherwise the suffix is dropped, including from `hil_seo_title` overrides. Implemented in `hil-seo` 1.1.6 (`hil_seo_fit_title()`, filterable via `hil_seo_title_max_length`), live 2026-09-30. Post titles still over 60 characters on their own are an editorial follow-up (shorter SEO title per post), not a plugin change. |
| **SEO-DEC-032** | Active (2026-09-30, decided by Cedric) | The main site **keeps** "about one hour from Manila" (property descriptions, `src/lib/faqs.ts`, `/about`, chatbot, DiscoverLipa), although the blog removed numeric Manila travel times (SEO-DEC-023/028). This cross-site inconsistency is **accepted**: don't "fix" either side without a new Owner decision. |

**Status of the underlying SEO workstream, as of the 2026-09-17 migration:** see
`docs/HIL_SEO_SPECIFICATION.md` for the reconciled current state — several items above
(the `hil-seo`/Yoast cutover sequence, article #6's redirect, `stay_match_click`) remain
open and are **not** closed by this migration.

---

**Placement note:** DEC-046 is reserved by PR #153 (`feat/ugsr-phase-4-api`, UGSR Phase 4),
which inserts it immediately before the `## Migrated SEO Decisions` heading above. PR #153
has since merged into `dev`, so DEC-046 is now on `dev`. To avoid a merge conflict at that
insertion point, DEC-047 below is appended at the very end of the file instead of in
`DEC-###` numeric sequence; it may be moved into sequence later.

## DEC-047 — `/privacy` discloses reservation data synchronized from third-party booking platforms such as Airbnb (UGSR §12 item 4, RA 10173 transparency)

Date: 2026-12-26
Status: Implemented on `content/privacy-airbnb-sync-disclosure`, targeting `dev`. No
migration, no schema change. **Must be on production before UGSR Phases 2–4 are released
to production** — those phases ingest and manage Airbnb-sourced guest data that this
disclosure covers (UGSR §9/§9.1/§12 item 4).
Area: Website (privacy/compliance)

### Decision
Per the Owner-approved UGSR planning specification
(`docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md` §9, §9.1, §12 item 4) and Cedric's
approval on 2026-12-26 ("Proceed with the privacy"), `src/app/privacy/page.tsx` is updated:

- **§2 "Information We Collect"** gains a paragraph disclosing that when a guest books
  through a third-party booking platform such as Airbnb, HIL receives and synchronizes
  reservation details from that platform (stay dates, a booking reference, and any guest
  contact or arrival details provided for the stay) into its own internal stay-management
  systems, for operational purposes — preparing the property, coordinating check-in and
  access, and sending guest welcome and support messages — naming the Philippine Data
  Privacy Act of 2012 (RA 10173), consistent with how §3 already references it.
- **§6 "Data Retention"** gains a sentence stating that reservation details received from
  such platforms are kept under the same retention approach described there, and that a
  guest may contact HIL to ask about, correct, or request deletion of that information,
  subject to legal retention requirements.
- The "Last updated" date moves to December 26, 2026.

The wording deliberately matches what UGSR actually does today, not a future state: iCal
sync provides stay dates and a reservation reference only; guest contact/arrival details for
an Airbnb stay are only ever manually enriched by HIL staff today, never automatically
ingested — hence "any ... provided for the stay," not a blanket claim. It does not claim
automated Airbnb email ingestion or automated welcome-message sending (neither is built),
and it discloses nothing about internal architecture, table/model names, API details, or
SmartLock codes/PINs (§9.2).

### Implications
- Closes UGSR §12 item 4, the last Owner decision item blocking Phases 2 (P03), 3 (P04),
  and 4 (P05) from reaching production. All three are merged into `dev` but not yet
  released to production — see [HIL_PROJECT_STATUS.md](HIL_PROJECT_STATUS.md).
- No code path changed — copy and documentation only.
- Test: a render test asserts the privacy page includes the Airbnb/third-party disclosure
  and the updated "Last updated" date.

---

## DEC-048 — TEMPORARY admin route for the December 2026 Airbnb GuestStay backfill

Date: 2026-12-26
Status: Built on `chore/temp-dec-2026-guest-stay-backfill` (from `origin/dev` at `7b7ac61`).
No migration, no schema change. **Removed** on `chore/remove-temp-dec-2026-guest-stay-backfill`
(from `origin/dev` at `30c8d59`) after the Owner confirmed on 2026-12-26 that the December
2026 backfill was applied in production — see Removal below.
Area: Website (UGSR)

### Decision
Owner-approved, same safety pattern as the prior TEMPORARY `DEC-012` routes (e.g.
`fix-b34-capacity`): `POST /api/admin/dev/backfill-dec-2026-guest-stays` reconciles a batch
of December 2026 Airbnb reservations — captured from confirmation emails, since Airbnb's
iCal feed never carries guest identity — against the existing `GuestStay` registry, and
separately backfills any December 2026 HIL direct `Booking` still missing its `GuestStay`
projection (UGSR §12 item 7/Phase 1 gap-filling).

- The real December reservation data is never hardcoded anywhere in this repo. The route
  takes the Airbnb stays array in the POST JSON body at runtime only (synthetic examples
  only in code/tests/docs, e.g. "Guest A", `HM00000001`).
- Pure validation/matching/plan-hash logic lives in `src/lib/dec-2026-guest-stay-backfill.ts`
  (unit-tested without a DB); the route does every DB read/write.
- Reconciliation matches each input stay against unmerged `sourceChannel: "airbnb"`
  `GuestStay` rows — by `externalReservationCode` first (case-insensitive/trimmed/exact),
  then by `(propertyId, checkInDate, checkOutDate)` among rows whose stored code is
  null/blank (a date match never enriches a row that already carries a *different*
  non-empty reservation code — that would attach one reservation's guest details onto a
  different reservation that happens to share the same property and exact dates, e.g. a
  cancelled stay and a later confirmed one) — and plans `create`, `enrich` (identity fields
  + `reservationStatus` only when the input says cancelled; never flips an existing
  cancelled row back to confirmed; never touches dates or `externalCalendarEventId`), `skip`
  (already-verified and unchanged — idempotent re-runs), or `conflict` (ambiguous code/date
  match, a code pointing at a different property, a date match whose row already stores a
  different reservation code, or two input stays landing on the same existing row).
  Enriched/created fields are marked `{ source: "airbnb_email", verified: true }` in
  `fieldProvenance`, the same provenance mechanism Phase 3 (P04) admin edits use, so a later
  iCal sync never silently overwrites them.
- Only `GuestStay` is ever written — never `Booking`, `AvailabilityBlock`, or
  `ExternalCalendarEvent` (the one-way-invariant test, `guest-stay-one-way-invariant.test.ts`,
  is unmodified and still passes).
- Dry run (no `confirm`/`planHash` in the body) returns the plan and a deterministic sha256
  `planHash`, excluding timestamps, so dry run and apply hash identically given the same
  data. Apply (`confirm: "APPLY-DEC-2026-GUEST-STAYS"` + the dry run's `planHash`) recomputes
  the plan fresh and writes nothing if the hash no longer matches or any conflict remains;
  otherwise every create/enrich runs in one `$transaction`, followed by one summary
  `AdminLog` entry (module `guestStays`, counts and `planHash` only — never a guest name or
  reservation code).
- Auth: signed-in `AdminUser` whose DB role is `admin` **and** who holds the `guestStays`
  permission — a manager is rejected even if the permission flag is set, same as every other
  `guestStays` admin action being manager-permissionable does not extend to this one-off.
  `Cache-Control: private, no-store` on every response, including errors.

### Implications
- The Owner ran the dry run, reviewed the plan, then applied it; the backfill is confirmed
  applied in production as of 2026-12-26.

### Removal
- `src/app/api/admin/dev/backfill-dec-2026-guest-stays/` (and its now-empty parent
  directory), `src/lib/dec-2026-guest-stay-backfill.ts`, and both of their test files
  (`src/lib/__tests__/dec-2026-guest-stay-backfill.test.ts` and
  `-route.test.ts`) were deleted on `chore/remove-temp-dec-2026-guest-stay-backfill` —
  same precedent as the `fix-b34-speed`/`fix-drive-times`/`fix-listing-presentation` route
  removals. The description above is kept as the historical record of what the route did.
  `guest-stay-one-way-invariant.test.ts` is unmodified and still passes.

## DEC-049 — Unified Guest Stay Registry (UGSR) Phase 5 (P06): Airbnb reservation-email enrichment — read-only IMAP, authenticity rules, precedence/ordering, fail-closed cron auth

Date: 2026-12-26
Status: Active. Built on `feat/ugsr-phase-5-email-enrichment` (from `origin/dev` at `7b7ac61`,
after Phase 4/P05 and the `/privacy` Airbnb-sync disclosure merged). PR not yet opened. New
migration (additive) — see Implications. Not applied to any database.
Area: Website (data model / integrations / security)

### Decision

Per the Owner-approved planning specification
(`docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md` §8, §11, all 14 §12 decisions accepted
2026-12-26) and the Owner's Dec 26, 2026 7:18 PM CT authorization to start Phase 5 immediately
("Start it right away"), this PR implements Phase 5/P06 — automated enrichment of the
registry from real Airbnb reservation-notification emails, now that the spec's §8.1 "no
Airbnb notification email of any kind exists in this repo" blocker is cleared by Owner-
observed real confirmation/alteration/cancellation/reminder emails.

- **Initial mailbox, env-configurable switch to a dedicated forwarding mailbox later.** The
  cron connects read-only to Cedric's Titan mailbox, folder `INBOX/Airbnb/Reservation`
  today. Every connection parameter is a Vercel env var — host, port, user, password,
  folder, mode (`direct`/`forwarded`), and the forwarded-mode allowlist — so switching to a
  dedicated forwarding mailbox later is an env-var change with zero code changes:
  `AIRBNB_SYNC_IMAP_HOST`, `AIRBNB_SYNC_IMAP_PORT` (default 993), `AIRBNB_SYNC_IMAP_USER`,
  `AIRBNB_SYNC_IMAP_PASSWORD`, `AIRBNB_SYNC_IMAP_FOLDER` (default
  `INBOX/Airbnb/Reservation`), `AIRBNB_SYNC_MODE` (`direct` default | `forwarded`),
  `AIRBNB_SYNC_ALLOWED_FORWARDERS` (comma-separated, forwarded mode only),
  `AIRBNB_SYNC_LOOKBACK_DAYS` (default 30), `AIRBNB_SYNC_MAX_MESSAGES` (default 50).
  Deliberately NOT the existing guest-reply poller's `IMAP_*` names, so the two pollers can
  point at two different mailboxes at once (`src/lib/airbnb-email-imap.ts`).
- **Read-only IMAP, always.** The mailbox is opened with `getMailboxLock(folder, { readOnly:
  true })` (IMAP `EXAMINE`, never `SELECT`), and every fetch uses `imapflow`'s `source: true`
  (`BODY.PEEK[]` semantics) — seen/unseen flags are never altered, nothing is moved, deleted,
  or sent. The connection is always closed in `finally`, success or failure.
- **Fail-closed cron auth — a deliberate, documented difference from every other cron route
  in this repo.** Every existing `src/app/api/cron/*/route.ts` skips its `CRON_SECRET` check
  entirely when the env var is unset (so an admin session can substitute). This endpoint
  reads a real mailbox, so an unset `CRON_SECRET` is `401 Unauthorized`, never a skipped
  check — `GET /api/cron/sync-airbnb-emails` (`src/app/api/cron/sync-airbnb-emails/route.ts`).
  **Not wired into `vercel.json`'s `crons` or a GitHub Actions workflow by this PR** —
  scheduling is enabled later by the Owner; recommended cadence is every 15 minutes, the same
  as `sync-external-calendars`/`poll-email-replies`.
- **Authenticity, two modes, never trusting `From:` alone** (`src/lib/airbnb-email-auth.ts`),
  mirroring the existing inbound-SMS defense-in-depth posture (shared secret + Twilio
  signature):
  - `direct`: sender domain must be airbnb.com (or a subdomain), and aggregated
    `Authentication-Results` must show DMARC pass ALIGNED to `header.from=airbnb.com`, plus
    DKIM pass; SPF passes via an `spf=` clause if present, else a passing `Received-SPF:`
    line (Titan's real observed shape often omits `spf=` from `Authentication-Results` but
    always carries `Received-SPF:`). If any `DKIM-Signature d=` domain was captured, at
    least one must be airbnb-related, as a defense-in-depth cross-check.
  - `forwarded`: the forwarding sender (`From:`/`Return-Path` of the forwarding hop) must be
    in `AIRBNB_SYNC_ALLOWED_FORWARDERS` — an empty allowlist trusts nothing, by design — and
    the SAME DMARC/DKIM/SPF pass checks apply to the forwarding hop, WITHOUT requiring DMARC
    alignment to airbnb.com (the visible `From:`/DKIM by forwarding time legitimately belongs
    to the forwarder). Where the original Airbnb sender survived forwarding (an attached
    `message/rfc822` or inline block), it must be airbnb.com if present at all; its absence
    is not itself a failure, since forwarding infrastructure may strip it and the forwarder's
    own authenticated identity is the real trust boundary in this mode.
  - **Documented simplification:** results are aggregated across ALL `Authentication-Results`
    headers present (the spec explicitly permits this for Titan's real observed split-header
    shape — one header carrying only `dmarc=`, another only `dkim=`), rather than restricting
    to a known "topmost/authserv-id" allowlist, which would need knowing the receiving MTA's
    identity ahead of time. Any explicit `fail`/`softfail`/`none` found in ANY header for
    dmarc/dkim fails the whole message, so aggregating only ever makes the check stricter,
    except for the narrow theoretical case of a forged pass clause with no real
    Authentication-Results from the receiving server at all (already an anomalous state) —
    flagged as a future hardening item if the receiving MTA ever changes.
  - Anything failing authenticity (or an unauthorized forwarder, or an empty allowlist) is
    classified `untrusted_source`, recorded in `ProcessedAirbnbEmail`, and NEVER creates or
    modifies a `GuestStay`.
- **Classifier/extractor** (`src/lib/airbnb-email.ts`): `new_reservation | modification |
  cancellation | reminder | unknown` against the real observed subject/body templates
  (confirmation, alteration applied, alteration REQUESTED — never applied, declined,
  cancellation, reminder, pending request). Invisible/zero-width characters and
  `%opentrack%` are stripped before any matching. Listing titles map to the 5 HIL slugs by
  case-insensitive keyword matching on distinctive fragments, returning `null` (never a
  guess) when ambiguous or unrecognized. Guest count excludes infants. A yearless date
  (reminder bodies often omit it) is resolved to whichever of the email's year ± 1 lands
  closest in absolute time to the email's own send date — correctly handles both the common
  case (a reminder shortly before an imminent stay) and a December/January year-boundary
  wrap in either direction. Reuses `extractAirbnbReservationCode()` (Phase 2/P03,
  `src/lib/guest-stay.ts`) for URL-based code extraction rather than duplicating the regex.
  Never extracts a phone number, email address, PIN, or payment amount — those fields do not
  exist on the extraction's output type.
- **Matcher, precedence, ordering** (`src/lib/airbnb-email-match.ts`): by
  `externalReservationCode` first (case-insensitive via the table's own `_ci` collation,
  trimmed; merged-away rows ignored); else by `(propertyId, checkInDate, checkOutDate)`
  among unlinked, code-less `sourceChannel: "airbnb"` rows — never a row that already stores
  a different non-empty code. More than one candidate (including a code matching both an
  unlinked email row and a linked iCal row at once) is `ambiguous` → every matched candidate
  is flagged `needs_review`, and NEITHER is written to — never auto-merged. A field whose
  `fieldProvenance` entry has `verified: true` is never overwritten (reusing the exact Phase
  1/2 precedence mechanism); for an iCal-linked row, email-reported dates that disagree with
  the calendar event's dates are never applied — `needs_review` is flagged instead, since
  iCal owns dates for that row. **Ordering**: the cron processes fetched messages oldest-
  first by email Date (primary mechanism); as defense-in-depth against an older email
  arriving in a LATER run after a newer one was already applied, each enriched `GuestStay`
  carries an untyped `__airbnbEmail: { lastMessageDate }` sidecar INSIDE the existing
  `fieldProvenance` JSON blob (chosen over a new column — `parseFieldProvenance`/
  `serializeFieldProvenance`, Phase 1/P02, round-trip unknown keys unchanged, so this needed
  no schema/type change to `guest-stay.ts`). An email older than the stored watermark is a
  no-op on fields (cancellation is exempt — it's a one-way terminal state, applied
  unconditionally except for an admin `reservationStatus` lock).
- **Out-of-order convergence, without changing Phase 2's iCal behavior at all.** Email-before-
  iCal: the email creates an unlinked `sourceChannel: "airbnb"` row exactly as Phase 1/2's own
  conventions already expect; when iCal later syncs the same reservation, the EXISTING Phase
  2 overlap-ambiguity check (`reconcileGuestStaysFromExternalEvents`,
  `src/lib/guest-stay-sync.ts`, unchanged by this PR) already flags the new linked row
  `needs_review` for the overlap, converging through the EXISTING admin-merge action
  (`planMergeGuestStay`, Phase 3/P04) — never two permanently separate unflagged rows. iCal-
  before-email: the email matches the already-linked row by its iCal-captured reservation
  code and enriches it in place — a single row throughout, the simpler and more common case.
  Both directions are covered by a test that drives `processAirbnbSyncMessage` and
  `reconcileGuestStaysFromExternalEvents` against the same in-memory store.
- **Dedupe/audit** (`src/lib/airbnb-email-sync.ts`): one `ProcessedAirbnbEmail` row per
  Message-ID (sans angle brackets), or a sha256-derived synthetic id when the header is
  missing (hashed from subject/date/from — never the body). Every create/enrich/cancel/
  ambiguous-flag write logs one `AdminLog` entry (`actorRole: "system"`, `module:
  "guestStays"`, internal ids only — no guest names/codes/phones in the log string or
  metadata).
- **Migration — one deliberate deviation from the spec's own model sketch.** The spec's §3.2
  sketch writes `messageId String @unique @db.VarChar(998)`. A full-length `UNIQUE INDEX`
  over 998 utf8mb4 characters (3,992 bytes) exceeds InnoDB's 3,072-byte key-length cap — the
  exact gotcha the migration runbook's review checklist already calls out for
  `GuestMessage.messageId`. `@@unique([messageId(length: 768)])` keeps the column's full
  `VARCHAR(998)` width (RFC 5322's own bound) while indexing only a 768-character prefix;
  real Message-IDs are nowhere near that long, so true duplicate rejection is unaffected.
  `outcome String @default("recorded")` is an additive column beyond the spec's sketch
  (small, nullable-with-default, justified): it lets the cron response and a future admin
  audit view distinguish created/enriched/cancelled/ignored/untrusted/unknown_listing/
  no_match/ambiguous/status_locked without re-parsing `rawExtract`. `rawExtract` stores ONLY
  sanitized structured fields (classification, property slug, HM code, guest first/last
  name, guest count, dates, auth verdict, outcome) — never phone numbers, PINs, email
  addresses, or raw email bodies, enforced by a dedicated test.

### Reason

The spec's §8.1 blocker ("no Airbnb notification email of any kind exists in this repo") and
§10's stated Phase 5 prerequisite (real confirmation/modification/cancellation/reminder
emails, plus a dedicated forwarding mailbox) are both addressed by the Owner's Dec 26, 2026
decisions: start on the existing Titan folder read-only today, switch to a dedicated
forwarding mailbox later via env vars alone. Everything else in this decision follows directly
from the spec's §8/§9/§11 requirements and the precedent already set by Phase 1/2's
provenance/precedence/one-way-invariant mechanisms, reused rather than re-invented.

### Implications

- New migration `prisma/migrations/20261226150000_add_processed_airbnb_email/` (additive
  only — one new table, no existing table touched) is **not applied to any database by this
  PR** — per DEC-026, an operator must apply it to dev before the merge-to-`dev` build passes
  the release gate, and the Owner must approve + apply it to production before any future
  `dev`→`main` release.
- No admin UI ships in this PR for reviewing `ProcessedAirbnbEmail` rows directly — an admin
  sees the effects (new/enriched/cancelled/`needs_review` `GuestStay` rows) through the
  existing Phase 3/P04 `/admin/guest-stays` screens, exactly as intended by the spec's
  "manual enrichment remains the permanent fallback" principle.
- The cron is not scheduled by this PR. Until the Owner wires it into `vercel.json`/a GitHub
  Actions workflow (or an external scheduler), Airbnb email enrichment only happens if
  someone calls the route manually (e.g. via `curl` with the `CRON_SECRET`).
- §12 item 4 (privacy-policy disclosure of Airbnb-sourced guest data, DEC-047) already covers
  this phase's behavior — the disclosure's own wording ("any guest contact or arrival details
  provided for the stay") was written to match what UGSR actually does, which this phase
  extends from manual-only to also-automated enrichment; no further privacy-policy change is
  required by this PR.
- Owner-block/cancelled-event real-sample verification gaps noted in Phase 2 (DEC-045
  addendum) are unrelated to this phase and remain open.

### Implementation note (2026-12-26 review-fix pass — addendum)

A code review of the initial implementation (same branch, before merge) found 10 defects,
all fixed in the same branch before any merge — several change behavior described above:

- **Authenticity (`src/lib/airbnb-email-auth.ts`) — "topmost" is no longer a documented
  simplification, it's the actual rule.** The "aggregate across ALL Authentication-Results
  headers" paragraph above is superseded: only the topmost CONTIGUOUS run of header values
  sharing the first header's authserv-id (the token before the first `;`) is ever consulted —
  Titan's real split pair (shared authserv-id, e.g. `mx.flockmail.com`) is still aggregated
  together, but a header further down under a DIFFERENT authserv-id is never consulted, even
  to claim a pass. The same topmost rule applies to `Received-SPF`: only the first header
  value is used when more than one is present.
- **Forwarded-mode forwarder check is now genuinely either/or.** §8.3 says to check the
  forwarder's From *and/or* Return-Path; the initial build checked Return-Path only as a
  fallback when From had no usable address at all. It now accepts the message when EITHER
  address is on `AIRBNB_SYNC_ALLOWED_FORWARDERS` (the hop's own DMARC/DKIM/SPF pass is still
  required regardless of which one matched). An empty allowlist still trusts nothing.
- **Date-fallback matching (`src/lib/airbnb-email-sync.ts`) is now exact-dates-only and
  considers iCal-linked rows too.** The initial build used `rangesOverlap` and only looked at
  unlinked rows. It now requires `checkInDate`/`checkOutDate` to equal the email's dates
  exactly (UTC midnight), and considers every non-merged, non-cancelled `sourceChannel:
  "airbnb"` row on the property — unlinked OR already iCal-linked — filtered down to codeless
  ones for the actual match (an iCal-before-email row whose DESCRIPTION carried no code still
  gets enriched by its email this way). New **conflicting-code guard**: if the email's code
  matches nothing, and exactly one same-property/exact-date row stores a DIFFERENT non-empty
  code, nothing is created or enriched — a new `code_conflict` plan action flags that one row
  `needs_review` instead, since creating a new row there would duplicate it under a second
  code.
- **`flagAmbiguousCandidates` now skips cancelled and admin-locked rows, and never replaces
  an existing ambiguity one-way-door reason with a different one.** The initial build could
  flip a `cancelled` row back to `needs_review`, or overwrite an admin's explicit resolve/
  merge lock (`fieldProvenance.reservationStatus.verified === true`), when it was swept up as
  an ambiguous candidate. It also could silently replace a prior `isAmbiguityNeedsReviewReason`
  reason (Phase 2's one-way door) with this run's different reason.
- **Verified-field conflicts are now recorded for review (§4), not silently dropped.** The
  initial build's `continue`-and-skip on a verified field just dropped a conflicting email
  value with no trace. It now flags the stay `needs_review` with a reason naming the
  conflicting field(s) (contact fields, the reservation code, or dates) whenever an email
  value actually disagrees with a verified one — unless the row is `cancelled` or
  admin-locked, in which case the verified value is kept and nothing is flagged (there's
  nothing left for an admin to resolve).
- **`dataCompletenessStatus` on enrich no longer ignores phone/email already on file.** The
  planner hardcoded `guestPhone: null, guestEmail: null` when recomputing completeness during
  an enrich, which could DOWNGRADE a row that already had a phone/email on file (e.g. added by
  HIL staff after the Airbnb stay was created). The candidate select now loads
  `guestPhone`/`guestEmail` and passes the stored values through unchanged (never written,
  never logged) into the completeness computation.
- **Malformed `fieldProvenance` JSON no longer crashes a run.** The matcher's raw-provenance
  read (needed for the `__airbnbEmail` ordering sidecar) used a bare `JSON.parse` on a
  DB-stored string; a new `safeParseProvenanceRaw` helper makes it behave like
  `guest-stay.ts`'s own `parseFieldProvenance` — unreadable JSON is treated as `{}`.
- **Alteration-applied ("modification") emails no longer lose the listing.** These emails
  carry the listing title on its own line but have none of the "Entire home/apt" anchor the
  extractor relied on. When that anchor is absent AND the email classifies as `modification`,
  a new `findListingSlugByScanningLines` fallback scans every body line through the existing
  `mapListingTitleToPropertySlug`, using the result only when exactly one distinct slug
  matched — never a guess. Scoped to `modification` only (not cancellation/other), since a
  cancellation body's free-text guest sentence must never be scanned for a listing match, and
  confirmation/reminder bodies always carry the anchor already.
- **Cron error responses no longer leak detail.** `GET /api/cron/sync-airbnb-emails`'s 500
  path returned `err.message` verbatim, which for an IMAP/DB connection failure can carry
  host/user/credential text. It now returns `{ error: "sync_failed" }` and logs only the
  error's `name` (and `code`, if the thrown value has a string one) server-side — never the
  message.
- Batch-cap/ordering (item 11 of the review) was checked and found correct as built: the cap
  counts only not-yet-processed messages, and processing is oldest-first by email Date. No
  change needed.

No schema change in this pass (the additive migration from the initial build is unchanged),
and the fail-closed cron auth, read-only IMAP, dedupe, audit-logging, and out-of-order
`__airbnbEmail` watermark mechanisms described above are all unchanged.

### Supersedes

None — net new. Builds on DEC-045 (Phase 1/2), the Phase 3 addendum, and DEC-046 (Phase 4)
without changing any of their decided behavior.

### Addendum (2026-12-26)

The Owner decided to schedule `GET /api/cron/sync-airbnb-emails` in `vercel.json`'s `crons`
at `*/15 * * * *` — the same cadence recommended above — superseding the "not wired into
`vercel.json`'s `crons` ... scheduling is the Owner's later decision" line. The route's
fail-closed `CRON_SECRET` auth, read-only IMAP, and every other decided behavior are
unchanged; only the schedule entry and the route's header comment were touched
(`chore/schedule-airbnb-email-sync-cron`).

---

## DEC-050 — Admin Reports: Payroll (Phase 1) — 7-column caretaker table from `GuestStay`, the long-stay split rule, and a new `reports` permission module

Date: 2027-01-01
Status: Phase 1 implemented. Built on `feature/admin-payroll-report-010127` (from
`origin/dev` at `75bdeb3`). PR not yet opened. New migration (additive) — see Implications.
Not applied to any database.
Area: Website (admin reporting)

### Decision

The Owner requested (2027-01-01) a new admin-only Reports → Payroll screen to replace the
caretaker payroll table previously compiled by hand from the Airbnb and HIL reports into a
spreadsheet twice a month. Phase 1 decisions, in full detail in
[docs/claude/HIL_FEAT_Admin_Payroll_Report.md](claude/HIL_FEAT_Admin_Payroll_Report.md):

- **Exactly 7 columns**, in order: Confirmation code, Booking date, Start date, End date,
  Nights, Guest, Listing. Built from the existing `GuestStay` registry (UGSR,
  [DEC-045](#dec-045--unified-guest-stay-registry-ugsr-phase-1-p02-gueststay-is-a-one-way-additive-projection-of-bookingexternalcalendarevent-never-a-second-availability-engine)),
  never a new source of truth for bookings.
- **"Listing" is `Property.name`, not a new stored field** — confirmed to be the closest
  available fact to an actual Airbnb listing title (the iCal/email matcher only ever derives
  a property slug from title keyword fragments; it never stores the title text itself).
- **"Booking date" for an Airbnb stay is `ExternalCalendarEvent.firstSeenAt`** (when HIL's
  sync first detected the reservation) — a documented approximation, not the real
  third-party "booked on" date, which is not captured anywhere in this registry.
- **Included statuses: `confirmed` and `completed`**; `cancelled`, `needs_review`, and any
  merged-away stay (`mergedIntoStayId` set) are excluded. `manual` stays get no
  special-casing beyond that same rule.
- **The long-stay split is the Owner's final rule (stated explicitly as final, no
  reconsideration expected):** under 15 total nights, a stay's every night goes to the run
  containing its **start date**, never split, even if it crosses into the next run's
  window; 15 nights or more splits **by night date** across however many runs the nights
  touch, with no cap on the number of runs. Implemented once, as a pure function
  `allocateNights()` (`src/lib/payroll/allocate-nights.ts`), used everywhere a row is built.
- **A new `AdminPermission.reports` module** gates every `/admin/reports/*` page and
  `/api/admin/reports/*` route — chosen over reusing `bookings` because payroll is a
  distinct administrative capability (caretaker compensation), and scoped to cover every
  future report under `/admin/reports`, not one module per report.
- **Auto-save-and-lock cron** (`/api/cron/payroll-runs`, daily 15:00 UTC / 11:00 PM Manila,
  `vercel.json`) generates and locks the 1st-half run on the 15th and the 2nd-half run on
  the month's last calendar day (Manila), computed by `runToGenerateForManilaToday()` since
  Vercel Cron cannot express "last day of month" directly. **A locked run never changes**
  when bookings are edited later — enforced by one function, `saveGeneratedRun()`, refusing
  to touch an already-locked run, shared by the cron, the admin "Generate/regenerate"
  action, and the admin "backfill a past run" action (the same call with `lock: true`).

### Reason

Manual spreadsheet compilation from two separate reports is slow and error-prone, and the
Owner's prior spreadsheet had already miscounted a real long-stay split (12/16 instead of
the correct 13/15/8 for a Nov 18 → Dec 24 stay) — the explicit motivation for writing the
split rule as one tested pure function instead of leaving it to manual arithmetic each run.

### Implications

- New migration `prisma/migrations/20270101000000_add_payroll_run/` (additive only — one
  new `AdminPermission` column, two new tables, no existing table touched) is **not applied
  to any database by this change** — per [DEC-026](#dec-026), an operator must apply it to
  dev before the merge-to-`dev` build passes the release gate, and the Owner must approve +
  apply it to production before any future `dev`→`main` release.
- Phase 1 is the 7-column table only — no caretaker assignment/rate, no payment
  calculation, and no report under `/admin/reports` other than Payroll.

### Supersedes

None — net new. Builds on DEC-045 (UGSR) and DEC-042 (house hours) without changing either.

## DEC-051 — Payroll gap fixes: email-parser blank-line bug, a `__payroll` provenance sidecar for booked-on date + listing title, an admin-only payroll backfill route, and including direct Bookings with no GuestStay projection

Date: 2027-01-01
Status: Implemented on branch `fix/payroll-gaps-010127` (from `origin/dev` at `aba0ccd`). PR
not yet opened. No migration — every new fact is stored inside the existing
`GuestStay.fieldProvenance` JSON text column.
Area: Website (admin reporting / UGSR email enrichment)

### Decision

The Owner compared the live Payroll (Phase 1, DEC-050) draft runs against his caretaker
spreadsheet and found three classes of gaps. Root causes, confirmed by reading the code,
and the fixes:

- **Missing November/December stays had three independent causes, not one:** (a) stays that
  ended before the Unified Guest Stay Registry existed (2026-12-26) and before the December
  2026 Booking→GuestStay backfill's scope (DEC-048, December direct bookings only) were
  never in `GuestStay` at all — the general `planBackfillGuestStaysFromBookings` backfill
  function has always existed but no route/cron ever invokes it; (b) the Airbnb
  email-enrichment cron's 30-day lookback from its first real run (2026-12-27) starts around
  Nov 27, so confirmation emails from Nov 16–26 were never read; (c) **a real parser bug**:
  `extractCheckInCheckOutDates`/`extractGuestCountFromBody` (`src/lib/airbnb-email.ts`) read
  the value line as `lines[idx + 1]` — the line immediately after the `Check-in Checkout`/
  `GUESTS` header — but real Airbnb plain-text bodies sometimes carry a blank line between
  the header and its value (confirmed against the Owner's real Dec 8/Dec 10 confirmation
  emails), so every run against those real emails returned null dates. **Fixed**: both
  extractors now scan forward past blank lines to the next non-blank line
  (`nextNonBlankLineIndex`), never reading a fixed offset. A blank-line-free body behaves
  identically to before (no regression).
- **What the email-sync cron does with null dates, now confirmed and documented:** a
  `new_reservation`/`reminder` classification with no existing match always **creates** a
  `GuestStay` row (`confirmed`, source `airbnb_email`) with whatever dates the parser
  returned — including `null`/`null` when the parser failed. It does not skip or flag these.
  Payroll's `isEligibleForPayroll` (`src/lib/payroll/row-builder.ts`) requires non-null
  `checkInDate`/`checkOutDate`, so a null-dates row is silently excluded from every payroll
  run — a real stay that exists in `GuestStay` but never shows up on a draft, with no error
  anywhere. The parser fix (above) prevents new occurrences; existing null-dates rows need
  the backfill route (below) or a future successful email re-match to fill in dates (the
  cron never re-reads an already-`ProcessedAirbnbEmail` Message-ID, so a row stuck with null
  dates does not self-heal without new input).
- **Booking date for an Airbnb row was the import/sync timestamp, not the real "booked on"
  date** — DEC-050's `ExternalCalendarEvent.firstSeenAt`/`GuestStay.createdAt` fallback is
  unchanged as the *last-resort* source, but a real fact is now captured and preferred: a
  **`__payroll` sidecar** inside `GuestStay.fieldProvenance`'s JSON (same pattern as the
  pre-existing `__airbnbEmail` ordering-guard sidecar, `src/lib/airbnb-email-match.ts`) holds
  `{ bookedOn?: "YYYY-MM-DD", listingTitle?: string }`. `bookedOn` is set from a
  `new_reservation` confirmation email's own Date header (converted to its Manila calendar
  date, `manilaTodayKey`) — never from a reminder or modification email, and never
  overwritten once set (`src/lib/airbnb-email-match.ts`'s `planAirbnbEmailGuestStayAction`),
  or from the payroll backfill route's `bookingDate` input. `buildBookingDate`
  (`src/lib/payroll/row-builder.ts`) prefers this sidecar over the old fallback chain for
  every non-HIL stay; a HIL direct stay is unchanged (`Booking.createdAt`). Every existing
  `fieldProvenance` writer already preserves an unknown JSON key across a re-serialize
  (`parseFieldProvenance`/`serializeFieldProvenance` never strip keys they don't type) — no
  writer needed a fix for this, confirmed by reading every call site and covered by tests.
- **"Listing" is no longer always `Property.name`** — DEC-050 assumed `Property.name` still
  carried an Airbnb-style title in production; it now holds short internal unit names (e.g.
  "Cozy 1BR Haven") for at least some properties. `buildListing`
  (`src/lib/payroll/row-builder.ts`) now prefers, in order: the `__payroll.listingTitle`
  sidecar (set by email sync or the backfill route) → a static per-slug Airbnb title map
  (the same 5 titles from `docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md`'s listing
  matcher, hardcoded here since nothing else stores the real title) → `Property.name` as the
  final fallback (unchanged for an unrecognized slug). A HIL direct stay always keeps
  `Property.name` — untouched.
- **A new admin-only payroll backfill endpoint**, `POST /api/admin/reports/payroll/backfill`
  (dry-run/apply, `GET` for a read-only diagnostic) — `src/lib/payroll/backfill.ts` (pure
  planning) + the route (I/O) — lets Cedric paste in exactly the caretaker-sheet rows his
  spreadsheet shows that the live drafts are missing, reconciled against `GuestStay` by
  reservation code then by (property, exact dates), same matching/conflict rules as the
  now-removed TEMPORARY December 2026 backfill (DEC-048, recovered from git history to reuse
  its safety pattern: dry-run returns a deterministic `planHash`, apply requires it back and
  recomputes fresh, 409 on mismatch or any conflict, one `$transaction`, one count-only
  `AdminLog` entry). Generalized beyond DEC-048: no date-window restriction, richer per-item
  reporting (a matched row's current status is always echoed back; a `needs_review` match is
  resolved to `confirmed` only when its dates are null or agree with the input; a `cancelled`
  match is reported but never written), and enrichment additionally fills the booked-on date
  and listing title sidecar. Auth: DB role `admin` AND the `reports` permission (a manager
  holding the permission flag is still rejected, same posture as DEC-048's route). Only
  `GuestStay` is ever written — never `Booking`, `AvailabilityBlock`, `ExternalCalendarEvent`,
  or `PayrollRun`/`PayrollRunRow`.
- **Payroll now also includes a pending/confirmed HIL direct `Booking` with no `GuestStay`
  row at all** — projected in memory by `fetchEligiblePayrollStays`
  (`src/lib/payroll-admin.ts`) exactly as `planGuestStayFromBooking` would write it, using a
  negative synthetic id (`−Booking.id`) so it is never confused with a real `GuestStay.id`.
  `Booking` itself is never written by this projection. A `Booking` that already has a real
  `GuestStay` is excluded from the projection query by construction (`guestStay: null`), so
  nothing is ever double-counted.
- **A saved draft run is still a snapshot** — regenerating from the Payroll page (existing
  DEC-050 behavior) is required to pick up any of the above after the backfill route or a
  fresh email sync runs. A **locked** run is unaffected either way.

### Reason

The Owner found real gaps in production almost immediately after DEC-050 shipped: whole
stays silently missing from two runs, and every Airbnb row showing the wrong booking date
and an internal (non-Airbnb) listing name. Each cause needed to be found in the actual code
(not assumed) because three unrelated systems (the UGSR registry's rollout date, the email
cron's lookback window, and a real parsing bug) combined to produce the same symptom.

### Implications

- No migration — `bookedOn`/`listingTitle` live inside the existing
  `GuestStay.fieldProvenance` text column as a sidecar, the same technique already used for
  `__airbnbEmail`.
- A saved/locked payroll run from before this fix keeps its old (possibly wrong) Booking
  date/Listing values until an admin explicitly regenerates its draft — locked runs are
  never rewritten retroactively, per DEC-050's existing rule.
- The payroll backfill route is **not** scoped to December 2026 or any other window —
  unlike DEC-048, it is a permanent admin tool for future gaps of the same shape, gated by
  the `reports` permission DEC-050 already added.
- `ProvenanceSource` (`src/lib/guest-stay.ts`) gained a new valid value, `"payroll_backfill"`
  — an open string, not a DB enum, so this needed no schema change.

### Supersedes

None — additive. Extends DEC-050 (Payroll Phase 1) and DEC-049 (Airbnb email enrichment)
without changing either's existing behavior for data that was already correct.

## DEC-052 — GuestStay guest-name normalizer, applied on every write path, plus a payroll backfill name extension

Date: 2027-01-01
Status: Implemented on branch `fix/gueststay-names-010127` (from `origin/dev` at `1005aa8`).
No migration — normalization changes only the `guestFirstName`/`guestLastName` column values
and the payroll backfill's planning logic; no schema change.
Area: Website (UGSR / admin reporting)

### Decision

The Owner found an upcoming Airbnb stay with no guest name at all (its confirmation email
predates the registry, 2026-12-26, and is older than the email sync's 30-day lookback), plus
two stored names needing a format fix: `"NiÑA Maranan"` (should be `"Niña Maranan"`) and
`"Jesh (She/Her)"` wrapped in invisible U+2068/U+2069 bidi-isolate characters. Fixes:

- **A single shared normalizer**, `normalizeGuestName()`/`normalizeGuestNamePair()`/
  `splitGuestName()` (`src/lib/guest-name.ts`, pure, no Prisma/I/O — same posture as
  `guest-stay.ts`). Rules, applied in order: (1) strip invisible/bidi control characters
  (U+200B–U+200F, U+202A–U+202E, U+2060, U+2066–U+2069, U+FEFF) and collapse all whitespace
  (JS's `\s` already matches NBSP and other Unicode space separators) to single spaces,
  trimmed — empty result → `null`; (2) remove a trailing, slash-separated, pronoun-only
  parenthetical, case-insensitive (`"(She/Her)"`, `"(he/him)"`, `"(they/them)"`,
  `"(she/they)"` — a single word or a non-trailing parenthetical is never touched); (3)
  proper-case each word via `toLocaleLowerCase()` (no locale argument) then uppercase the
  first letter — Unicode-aware, so `"NiÑA"` → `"Niña"`; (4) hyphenated/apostrophe
  (`'`/`’`) names capitalize each part (`"mary-ann"` → `"Mary-Ann"`, `"o'neil"` →
  `"O'Neil"`); (5) Filipino particles (`de`, `dela`, `del`, `delos`, `la`, `sta`/`sta.`,
  `sto`/`sto.`) are always capitalized regardless of position — `"De La"` falls out of `de`
  and `la` each matching independently, no two-word special case needed; (6) connectors
  (`et`, `and`, `y`) are lowercased when NOT the first word (`"Cristina Et Alain Castro"` →
  `"Cristina et Alain Castro"`); (7) a single initial (with or without a trailing period)
  keeps its case and period (`"Arki A."` stays `"Arki A."`, `"nikki f"` → `"Nikki F"`).
  Idempotent by construction (re-running produces no further change) — verified by a direct
  test, not just inferred.
- **`splitGuestName()` moved from `guest-stay.ts` to `guest-name.ts`** (re-exported from
  `guest-stay.ts` unchanged for every existing import) so `normalizeGuestNamePair()` can
  re-split a normalized joined full name without a circular import. `normalizeGuestNamePair()`
  joins first+last, normalizes the single string, then re-splits — so a particle/connector at
  the first/last boundary is handled by the same word-level rules as any other position — but
  normalizes each side independently when only one of the two is present, so a lone last name
  is never relocated into the first-name slot by the join+split convention.
- **Applied on every GuestStay write path that stores a name:** the HIL booking sync
  (`planGuestStayFromBooking`, `src/lib/guest-stay.ts` — normalizes `Booking.guestName` before
  splitting; `Booking.guestName` itself is left untouched, it is not this registry's to
  rewrite), the Airbnb email name extractor (`splitName`, `src/lib/airbnb-email.ts` — an
  ALL-CAPS body headline like `"GUEST A AGREED TO CHANGE THEIR RESERVATION"` is now normalized
  to `"Guest A"` rather than stored shouting), the admin edit form
  (`planAdminGuestDetailsUpdate`, `src/lib/guest-stay-admin.ts` — every save opportunistically
  re-normalizes the full current name pair, not just a field the admin actually touched that
  call, since the route always rewrites the whole contact-field set anyway) and the admin
  manual-create form (`planManualGuestStayCreate`), and the payroll backfill's per-stay
  `guestName` input (`src/lib/payroll/backfill.ts`). The Airbnb iCal sync
  (`planGuestStayFromExternalEvent`) never writes a guest name at all — iCal carries no guest
  identity (DEC-045 Phase 2) — so it needed no change.
- **Payroll backfill route extended** (`POST /api/admin/reports/payroll/backfill`, same
  dry-run/apply/`planHash`/`APPLY-PAYROLL-BACKFILL` confirm-string pattern — the confirm string
  is unchanged, no strong reason to break an already-reviewed safety contract for an additive
  flag): a new top-level `normalizeGuestNames` boolean, **default `true`** so the existing
  payload shape gets the fix with no caller change. When enabled:
  - **Universal normalize pass** (`planGuestNameNormalization()`): every non-merged GuestStay
    row, every channel (hil/airbnb/manual), gets a normalized-name diff check regardless of
    whether it's referenced in the request — status (including `cancelled`/`needs_review`) is
    reported, never a reason to skip. Only the name columns are written; provenance/
    completeness are untouched (normalization changes formatting only, never the underlying
    source/verified fact).
  - **Fill empty names / guest count**: a matched Airbnb row (by `externalReservationCode`)
    with both first/last name empty gets them filled from the payload's (already-normalized)
    `guestName`; an empty `guestCount` is filled the same way, independently. A non-empty
    existing name that disagrees with the payload (case-insensitive) is reported in a new
    `airbnbNameMismatch` list and **never written**.
  - Every planned name change (normalize, fill, and anything that changes `data`) is included
    in the `planHash`, binding apply to the reviewed plan — idempotent: a second dry run after
    apply plans nothing.
  - `GET`'s diagnostic gained `emptyNameCount`/`unnormalizedNameCount` (counts only).

### Reason

A name normalizer belongs in exactly one pure module, reused everywhere a name is written,
rather than a per-call-site ad hoc fix — the two concrete bugs found (ALL-CAPS/mis-cased
names, an invisible-character-wrapped pronoun suffix) are both formatting defects the same
rule set closes, and the payroll backfill is the Owner's existing tool for reconciling the
registry against his caretaker sheet, so the empty-name gap belongs there rather than a new
route.

### Implications

- No schema change — `guestFirstName`/`guestLastName` are existing columns; the normalizer
  only changes what gets written into them.
- The Airbnb iCal sync path (`planGuestStayFromExternalEvent`, `guest-stay-sync.ts`) is
  unaffected — confirmed by reading it: it never sets a guest name field at all.
- `fieldProvenance`'s `verified`/`source` metadata is never altered by normalization alone —
  only by an actual admin edit or automated enrichment fact, exactly as before.

### Supersedes

None — additive. Extends DEC-045 (UGSR), DEC-049 (Airbnb email enrichment), DEC-050/DEC-051
(Payroll) without changing any of their decided behavior for data that was already correct.

---

## DEC-053 — Payroll backfill fill/normalize write-ordering fix, automatic Airbnb-email name/
guest-count backfill on the existing cron, and Guest Stays list pagination

Date: 2027-01-01
Status: Implemented on branch `fix/gueststay-name-sync-010127` (from `origin/dev` at
`25ba177`, after PR #172/#171 merged). No migration.
Area: Website (UGSR / Airbnb email enrichment / admin reporting / admin UI)

### Decision

The Owner ran the DEC-052 payroll backfill on production (29 rows, `normalizeGuestNames:
true`, `success: true`, dry run showed 8 `airbnbCreate`/18 `airbnbEnrich`/0 `airbnbSkip`) and
it left one upcoming (Jan 2027) Airbnb stay with no guest name — its confirmation email
arrived in `INBOX/Airbnb/Reservation` in October 2026, older than the email-sync cron's
30-day lookback. The Owner must not have to run another console script.

**1. Diagnosis, confirmed by reading the code (no production DB access):**

- **Confirmed — a write-ordering bug in `POST /api/admin/reports/payroll/backfill`.**
  `planGuestNameNormalization()` (`src/lib/payroll/backfill.ts`) is computed from
  `nameNormalizeCandidates`, loaded by the route in the SAME pre-transaction read as the
  Airbnb candidates — so a row the enrich loop just name-filled still shows its OLD stored
  name to the normalize pass. If that old value is a non-null blank (`""`, whitespace, or an
  invisible character) rather than `null`, `normalizeGuestNamePair("", "")` resolves to
  `{ null, null }`, which differs from the stored `""` — so the normalize pass plans a SECOND
  write for the same row. The route's `ops` array runs `airbnbCreate` → `airbnbEnrich` →
  `directBookingCreate` → `nameNormalize`, all inside one `prisma.$transaction(ops)`, which
  executes array entries in order — so the stale-read normalize write lands AFTER the enrich
  write and silently resets the name back to `null`. With both fields stored as literal
  `null` (not `""`), `normalizeGuestNamePair(null, null)` also resolves to `{ null, null }`,
  which DOES equal the stored value — no diff, no bug. This matches the task's own reproduced
  finding exactly.
- **Confirmed — a second, independent bug: blank-name detection was inconsistent with
  whitespace/invisible-only values.** The route's own `isBlankName()` checked only
  `=== null || === ""`, so a name stored as a lone invisible character (e.g. a leftover
  U+200B from an earlier unsanitized write) was treated as "already has a name" and the fill
  never ran at all — silently, with `nameFilled: false` and no error.
- **Ruled out, by reading the code:** matching (code-first then date-fallback, unchanged and
  exercised by existing tests); source/channel filters (the Airbnb candidate query has no
  date-window or status restriction beyond excluding `cancelled`/merged rows — the October
  email's stay, if it was in the `airbnbEnrich` bucket at all, was FOUND, not skipped); the
  payroll date-range filters (`directBookingFrom`/`directBookingTo` only gate the
  missing-direct-booking sweep, never the Airbnb candidate pool); future/upcoming status (no
  view in this registry excludes upcoming stays from either the backfill or
  `/admin/guest-stays`); date handling (`checkInDate`/`checkOutDate` fill/mismatch logic is
  unchanged and untouched by this bug); the admin guest-stays list display
  (`[guestFirstName, guestLastName].filter(Boolean).join(" ")` correctly renders an empty
  string as "—" — a cosmetic nuance for a whitespace/invisible-only value, not a data bug, and
  irrelevant to the backfill write path); a later iCal or email sync overwriting the name
  (iCal never writes a guest name field at all — DEC-045 Phase 2, confirmed unchanged; the
  regular email-sync path, `planAirbnbEmailGuestStayAction`, never clears a non-null field and
  was never the thing that ran here — the email was outside its 30-day lookback).
- **Fix**: `isBlankName()` now delegates to a new shared `isBlankGuestName()`
  (`src/lib/guest-name.ts`) — null/empty/whitespace/invisible-only all agree with
  `normalizeGuestName`'s own definition of "nothing here," used consistently by every blank
  check in this task (the payroll route, the GET diagnostic's `emptyNameCount`, and the new
  email name-backfill pass below). The write-ordering bug is fixed by EXCLUDING, not
  re-ordering: `planPayrollBackfill()` now collects every `existingId` the enrich loop
  actually name-filled this run and filters `nameNormalizeCandidates` down before calling
  `planGuestNameNormalization()` — the enrich loop's fill value is already the product of
  `normalizeGuestName` (via request validation), so it needs no further normalization, making
  exclusion equivalent to (not a degraded version of) merging the two writes into one. A row
  normalized but NOT matched by any stay in the request is unaffected — still normalized
  exactly as DEC-052 built it.

**2. Automatic Airbnb-email name/guest-count backfill (new, runs on the existing cron — no
owner action required):**

`GET /api/cron/sync-airbnb-emails` (every 15 minutes, production only, DEC-049) now also runs
`runAirbnbNameBackfillPass()` (`src/lib/airbnb-email-sync.ts`) after its regular poll, on
every scheduled invocation after this deploys — no console script, no manual trigger, no new
env var to set. Pure selection/matching rules live in `src/lib/airbnb-name-backfill.ts`:

- **Candidate selection**: every non-merged, non-cancelled `sourceChannel: "airbnb"`
  `GuestStay` row with NO name at all (both first/last blank, per `isBlankGuestName`) AND a
  non-blank `externalReservationCode` (nothing to search for without one). Every
  current/upcoming stay (no `checkOutDate` yet, or on/after today) is ALWAYS included,
  uncapped — an upcoming guest's name is never starved out by a backlog, and in practice a
  small property business never has enough simultaneously-upcoming, simultaneously-name-less
  Airbnb stays for that to run away. Whatever of the 25-row cap (`NAME_BACKFILL_MAX_CANDIDATES`)
  remains after that is filled with stays that ended within the last 14 days, most-recently-
  ended first. No new "last attempted" column — a candidate that never finds a match is simply
  retried, cheaply, every run, without consuming a budget that would starve any other
  candidate in the same run.
- **Phase A (DB-only, no IMAP):** checks `ProcessedAirbnbEmail.rawExtract` (a LIKE/`contains`
  scan, since it's freeform text, not JSON-queryable) for a `trusted`-auth row whose
  extracted `reservationCode` matches the candidate's code and carries a name — a free fill
  when a past run already captured the fact but, for whatever reason, never matched a
  `GuestStay` row with it at the time.
- **Phase B (targeted IMAP search), only for what Phase A didn't resolve:** a new
  `searchAirbnbReservationEmailsByCodes()` (`src/lib/airbnb-email-imap.ts`) opens ONE
  read-only connection for the whole batch and issues one `SEARCH BODY <code>` per remaining
  candidate's code, with NO `since` date restriction (the regular poll's 30-day lookback is
  exactly why this stay needed a second pass) and WITHOUT consulting
  `ProcessedAirbnbEmail`'s dedupe at all — an already-processed Message-ID must never be
  allowed to block this targeted, code-specific re-read, since it isn't a second pass over the
  same incremental stream. Same `EXAMINE`/`BODY.PEEK[]` read-only contract, sender-
  authenticity checks (`evaluateAirbnbEmailAuthenticity`, DEC-049, unchanged), and classify/
  extract pipeline (`classifyAirbnbEmail`/`extractAirbnbEmailFields`) as the regular sync. A
  found message is used ONLY when its own extracted `reservationCode` exactly equals (case-
  insensitive, trimmed) the candidate's stored code — no date-fallback match, since every
  candidate here already has a code and a date-fallback would risk landing an unrelated
  reservation's name on the row.
- **Narrower write than the regular sync**: fills ONLY a blank name pair and, incidentally
  from the same matched email, a blank `guestCount` — never creates or cancels a stay, never
  touches dates or `reservationStatus`, never overwrites a non-blank value (both guarded by
  `planNameBackfillFill()`, independent of the selection filter, as a second line of defense).
  This pass never writes to `ProcessedAirbnbEmail` at all (keeping the two paths one-way and
  disjoint — no risk of a backfill-created dedupe row ever shadowing the regular pipeline's
  own future behavior).
- **Manually-verified/empty fields**: this registry has no "manually verified but
  intentionally left blank" marker distinct from "never looked at yet" — `fieldProvenance`
  only records a `verified: true` entry for a field that has a VALUE (see `guest-stay.ts`).
  A blank name therefore always means "never set," never "an admin deliberately cleared it,"
  so filling it is the Owner's stated intent with no ambiguity to resolve.
- **Isolation**: the regular poll and this pass are wrapped in separate `try`/`catch` blocks
  in the route — a failure in one is logged (name/code only, same as the existing rule) and
  never turns the other's result into something it isn't. A name-backfill failure reports
  `nameBackfill: { error: true }` alongside a still-successful regular-sync response; a
  regular-sync failure still attempts the name-backfill pass and reports its real outcome
  alongside the existing `{ error: "sync_failed" }` 500.
- **Time budget**: a new `NAME_BACKFILL_DEADLINE_MS` (55s, measured from request start) caps
  this pass separately from the regular poll's existing 45s window — if the regular poll
  already used up the budget, the pass is skipped for that run (`nameBackfill: { skipped:
  true, reason: "time_budget" }`) rather than risk the 60s `maxDuration`. Within its own
  budget, the IMAP search stops starting new per-code searches once the deadline passes,
  returning whatever it already found.
- No admin UI ships for reviewing this pass's outcome directly — same "manual enrichment
  remains the permanent fallback" principle as DEC-049; an admin sees the effect (a filled
  name) through the existing `/admin/guest-stays` screens.

**3. Guest Stays list pagination (`/admin/guest-stays`):** the page already sliced rows by a
50-row `PAGE_SIZE` and read `params.page`, but rendered no Previous/Next UI at all, and
`Math.max(1, Number(params.page) || 1)` both allowed a fractional page (`Number("1.5")`
doesn't round) and never clamped an out-of-range page to a real one. A new
`resolveGuestStaysPage()` (`src/lib/guest-stay-admin.ts`, exported alongside the view/filter
pure logic) uses `Number.parseInt` (truncates a fractional string to a whole page) and clamps
to `[1, totalPages]`, falling back to page 1 for anything non-numeric, zero, negative, or
missing. The page now shows "Showing X–Y of Z · Page P of T" with Previous/Next links
(disabled at the ends) that preserve the current view/house/channel/date filters via a new
`pageHref()`, separate from the existing `qs()` helper that the view tabs/filter form use
(which still always drops `page`, correctly resetting to page 1 whenever a filter changes,
since the filter form's own fields never include `page`).

### Reason

The Owner's stated requirement was that the missing name must be fixed automatically, with no
further console script — so the fix has two parts: make the one-time backfill tool
(DEC-051/052) safe against its own write-ordering bug (closing the class of defect, not just
this one row), and give the standing cron a permanent, narrow second pass that reaches emails
outside its lookback window without anyone running anything by hand. The pagination fix was a
separate, unrelated UI gap found in the same admin area the task touched.

### Implications

- No migration. The name-backfill pass's fills reuse the existing `guestFirstName`/
  `guestLastName`/`guestCount`/`fieldProvenance` columns exactly as the regular email sync
  already does.
- The specific October-2026-email stay the Owner found is covered by Phase B on the next
  scheduled cron run after this deploys — no further owner action. (Phase A would have
  resolved it for free only if that exact email had, at some past point, been inside the
  cron's lookback window and already recorded in `ProcessedAirbnbEmail`; the Owner's own
  account of the timeline makes that unlikely for this particular stay, but Phase A still
  benefits any OTHER name-less row whose email was captured that way.)
- `isBlankGuestName()` (`src/lib/guest-name.ts`) is now the one shared definition of "no name
  on file" — a future write path that needs a blank check should use it rather than writing
  its own `=== null || === ""`.

### Supersedes

None — additive. Extends DEC-049 (Airbnb email enrichment), DEC-051/DEC-052 (Payroll) without
changing any of their decided behavior for data that was already correct, and fixes a defect
in DEC-052's own payroll backfill extension before it caused a second incident.

## DEC-054 — Airbnb email sync cron rescheduled to once daily at 6:00 AM Philippines time

Date: 2027-01-01
Status: Implemented on branch `chore/airbnb-sync-daily-010127` (from `origin/dev` at
`14cc5e8`). No migration, no sync-behavior/lookback/limit change.
Area: Website (UGSR / Airbnb email enrichment, cron scheduling)

### Decision

The Owner decided `GET /api/cron/sync-airbnb-emails` — the read-only IMAP poll plus its
DEC-053 name-backfill pass — should run once daily at 6:00 AM Philippines time (22:00 UTC)
instead of every 15 minutes. `vercel.json`'s `crons` entry for this route changes from
`*/15 * * * *` to `0 22 * * *`; no other cron in `vercel.json` is touched. The route's own
polling/authenticity/matching/backfill logic, lookback window (`AIRBNB_SYNC_LOOKBACK_DAYS`),
and message cap (`AIRBNB_SYNC_MAX_MESSAGES`) are unchanged — only the invocation cadence
moves.

### Reason

The Owner judged a daily check sufficient for reservation-email enrichment (unlike the
checkout-abandonment/booking-requests crons, nothing here is time-sensitive to the guest) and
preferred to reduce how often the route opens a mailbox connection.

### Implications

- Code comments in `src/app/api/cron/sync-airbnb-emails/route.ts` that described the prior
  15-minute cadence are updated to describe the new daily schedule.
- `docs/HIL Website Technical Specification.md` and
  `docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md` are updated to describe the current
  schedule; DEC-049's and DEC-053's own text is left as the historical record of what was
  true when each was written.
- A name-less Airbnb `GuestStay` row now waits up to ~24h for the next scheduled
  name-backfill attempt instead of ~15 minutes — acceptable per the Owner's stated
  preference; manual enrichment via `/admin/guest-stays` remains the fallback, unchanged from
  DEC-049/DEC-053.

### Supersedes

The cadence portion of DEC-049's "recommended cadence is every 15 minutes" note and of the
`chore/schedule-airbnb-email-sync-cron` update recorded in DEC-053/`HIL_PROJECT_STATUS.md` —
every other part of both decisions is unchanged.

---

## DEC-055 — Provider-neutral inbound webhook for forwarded Airbnb reservation emails: DKIM content-authenticity, fail-closed gateway secret, reuse of `processAirbnbSyncMessage`

Date: 2027-01-01
Status: Implemented on branch `feat/airbnb-inbound-webhook-010127` (from `origin/dev` at
`c4bc2b4`). No migration, no schema change. Committed locally, not pushed, no PR (explicit
task constraint) — this merges to `dev` only, never `main`.
Area: Website (UGSR / Airbnb email enrichment, inbound integrations, security)

### Decision

The Owner approved pushing Airbnb reservation emails to `haveninlipa.com` as they arrive —
his Titan mailbox will forward Airbnb "Reservation confirmed"/cancelled/altered emails to a
dedicated inbound address (e.g. `airbnb@in.haveninlipa.com`) instead of (or in addition to)
relying solely on the once-daily IMAP cron (`GET /api/cron/sync-airbnb-emails`, DEC-054,
**unchanged** — it stays as the backup path, same schedule, same behavior). The inbound
PROVIDER (Resend inbound, Postmark inbound, Cloudflare Email Worker) has not been chosen
yet, so this PR builds only the provider-neutral part:

- **New route, `POST /api/webhooks/airbnb-email`** (`src/app/api/webhooks/airbnb-email/route.ts`).
  Accepts either raw MIME (`Content-Type: message/rfc822` | `application/octet-stream` |
  `text/plain`) or JSON (`{ "raw": "<base64 raw MIME>" }` or structured fields `{ from, to,
  subject, date, messageId, text, html, headers }`), parsed by a new provider-agnostic
  adapter (`src/lib/airbnb-webhook-adapter.ts`, uses the existing `mailparser` dependency —
  no new dependency). Request bodies over 4 MiB are rejected `413` before parsing (Vercel's
  serverless request-body ceiling is ~4.5 MB).
- **Reuses `processAirbnbSyncMessage`** (`src/lib/airbnb-email-sync.ts`, DEC-049) unchanged
  for classification, extraction, matching, and the `GuestStay`/`ProcessedAirbnbEmail`
  writes — the exact same function the daily IMAP cron calls. The one-way invariant
  (`GuestStay`/`ProcessedAirbnbEmail` only, never `Booking`/`AvailabilityBlock`/
  `ExternalCalendarEvent`) is inherited unchanged.
- **Idempotency, two layers, both inherited from the existing matching — no new dedupe
  mechanism was needed:** an exact redelivery (same Message-ID) is a no-op via
  `ProcessedAirbnbEmail.messageId`'s existing unique index; the SAME reservation arriving
  twice under two DIFFERENT Message-IDs (e.g. a forward that re-mints one, or the same
  reservation arriving once via this webhook and once via the daily IMAP cron) converges to
  ONE `GuestStay` via the EXISTING match-by-`externalReservationCode` (then property+dates)
  logic in `airbnb-email-match.ts` — completely unchanged by this PR. Proven by
  `src/lib/__tests__/airbnb-inbound-webhook-dedup.test.ts`, which drives
  `processAirbnbSyncMessage` twice with different Message-IDs for the same reservation code
  and asserts exactly one `GuestStay` row results.
- **Two independent, layered authentication checks** (`src/lib/airbnb-webhook-auth.ts`):
  1. **Gateway secret** — a new, dedicated `AIRBNB_INBOUND_WEBHOOK_SECRET` env var, checked
     via `Authorization: Bearer <secret>` (constant-time compared) or an HMAC-SHA256
     signature in `X-Airbnb-Webhook-Signature: t=<unix_seconds>,v1=<hex>` over the exact raw
     request body, with a 5-minute timestamp tolerance to bound replay of a captured
     signature. **Fails closed**: an unset env var is `503` for every request, never a
     skipped check (deliberately stricter than this route's own `401` for a present-but-wrong
     credential, so "not configured yet" is distinguishable from "wrong secret" without
     leaking which). This authenticates WHO may call the endpoint — it says nothing about
     whether the email content is genuine.
  2. **Cryptographic DKIM verification** of the message content itself
     (`src/lib/airbnb-webhook-dkim.ts`, RFC 6376, using only Node's built-in `crypto`/`dns`
     — no new dependency) — proves the message bytes were actually signed by Airbnb's own
     private key. **This webhook deliberately does NOT reuse `airbnb-email-auth.ts`'s
     existing `Authentication-Results`/`Received-SPF`/`DKIM-Signature: d=` header-trust logic
     for this purpose** — that logic is safe for the IMAP cron only because those headers
     are added by Cedric's OWN mailbox provider (Titan) upon receiving the message, a hop
     this webhook has no equivalent of; an arbitrary HTTP caller could stuff any header text
     it likes into a request body, so trusting it here would be exactly the "blindly trust
     arbitrary Authentication-Results headers supplied inside an email" mistake the task
     explicitly warned against. A new `"webhook_dkim"` mode was added to the existing
     `AirbnbSyncMode` union (`airbnb-email-auth.ts`) and `AirbnbSyncMessageInput` gained two
     optional fields (`dkimVerified`, `dkimAlignedDomain`, `airbnb-email-sync.ts`) so the
     webhook's own pre-computed DKIM verdict flows through the SAME authenticity gate inside
     `processAirbnbSyncMessage` — additive only, `direct`/`forwarded` mode behavior and every
     existing DEC-049 test is unchanged.
  - **DKIM verifier scope (documented, fail-closed on anything outside it):** only
    `a=rsa-sha256` (RSA-SHA1 rejected as deprecated/weak) is accepted. All four standard
    canonicalization combinations are implemented (`simple/simple`, `simple/relaxed`,
    `relaxed/simple`, `relaxed/relaxed` — see the 2027-01-01 review-fixes addendum below;
    originally only `relaxed/relaxed` was implemented, narrowed to that one combination
    because the provider wasn't chosen yet and real Airbnb/forwarding-hop samples weren't
    available — fixed the same day once the narrowing was flagged as a likely
    false-rejection risk). A signature carrying `l=` (body-length limit) is rejected
    outright (a known vector for appending unsigned content after the signed prefix).
    Verification target selection (`airbnb-webhook-adapter.ts`): every DKIM-checkable
    candidate is tried — the top-level message if IT carries a `DKIM-Signature` header,
    AND an attached `message/rfc822` part (a true forward-as-attachment) if one exists —
    and whichever candidate's signature actually verifies is also the one whose own
    Subject/body/Message-ID/Date/From gets processed (see addendum: a prior version let
    the outer envelope's content be processed even when only the attached original
    verified). A structured-JSON-only payload or an inline/quote-style forward (no
    preserved original, no attachment) has NO bytes to verify and is always
    `untrusted_source`, same outcome as a failed DKIM check.
  - **Documented limitation, to resolve when the provider is chosen:** DKIM verification
    needs byte-exact original message bytes. A provider that re-serializes the message (CRLF
    normalization, header reflow, re-encoding a `message/rfc822` part) will make genuinely
    authentic Airbnb mail fail verification. When the provider is chosen, confirm it delivers
    raw MIME unmodified (as the whole body, or as `{ "raw": "<base64>" }`) — this is a
    provider-configuration concern this module cannot work around. Until then, forwarded mail
    that cannot be cryptographically verified is always recorded `untrusted_source` via the
    existing DEC-049 path and never creates/modifies a `GuestStay` — never silently trusted.
- **No PII in logs or responses**: the route logs/returns only `outcome`/`classification`/
  `skippedAlreadyProcessed`/`needsReview` — never a guest name, email, phone, subject, body,
  confirmation code, or secret; an internal error is never echoed back or logged verbatim
  (mirrors the existing cron route's `safeErrInfo()` convention — name/code only).
- **Tests** (all synthetic data): `airbnb-webhook-dkim.test.ts` (valid signature across all
  four canonicalization combinations plus the single-value and omitted-`c=` defaulting
  rules, tampered body/header, rsa-sha1/`l=`/unsupported-canon/non-aligned-domain rejected
  before any DNS call, permanent vs. transient DNS failure distinguished, missing signature,
  revoked key, multiple signatures with one valid, duplicate From/Subject/Message-ID/Date
  header rejection, missing header-coverage rejection, From/d=-domain alignment), `
  airbnb-webhook-adapter.test.ts` (raw MIME, JSON `raw`, structured JSON, html→text fallback,
  oversized/malformed/unsupported-content-type rejection, non-string structured-field
  rejection, both outer+attached candidates offered for a forwarder-signed message),
  `airbnb-webhook-auth.test.ts` (missing/wrong/correct bearer, correct/stale/tampered HMAC
  signature, fail-closed on unset secret, header-only vs. body-dependent auth helpers,
  candidate iteration, transient-DNS pass-through), `airbnb-inbound-webhook-dedup.test.ts`
  (exact redelivery, webhook+cron-style overlap, changed-Message-ID redelivery — all converge
  to one `GuestStay` — plus the review fix: an untrusted webhook delivery never blocks a
  later genuine delivery of the same Message-ID, via the cron or a verified webhook retry),
  and the route's own test (auth status codes incl. body-never-read-when-unauthenticated,
  HMAC-only auth, size limit, content-type handling, 503-without-writing on transient DNS
  failure, no-PII response/log assertions, internal-error-message suppression).

### Reason

The Owner's forwarding plan needs a receiving endpoint before any inbound provider can be
wired up, and the provider choice itself is explicitly out of scope for this task. Building
the provider-neutral parsing/auth/reuse layer now, with a documented DKIM-fidelity
limitation, lets the provider decision happen later without reopening this code — only the
adapter would gain a provider-specific branch, and only env vars need to be added in Vercel.

### Implications

- **New env var the Owner must add in Vercel before this route can do anything**:
  `AIRBNB_INBOUND_WEBHOOK_SECRET` (no value recorded here or anywhere in this repo). Until
  it is set, every request to this route is `503` — the route is inert by construction.
- **Not wired into any provider** — no Resend/Postmark/Cloudflare configuration exists
  anywhere in this repo; this PR adds the receiving endpoint only.
- The daily IMAP cron (`sync-airbnb-emails`, DEC-054) is completely unchanged — same
  schedule, same code, same behavior. It remains the backup path once the webhook is wired to
  a real provider, not a replacement.
- A structured-JSON-only webhook payload (no raw MIME) can never be cryptographically
  verified and will always be recorded `untrusted_source` — see the documented limitation
  above. Whoever configures the provider must ensure it delivers raw MIME.
- See `docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md` §8's addendum and
  `docs/HIL_PROJECT_STATUS.md` for the current-state summary.

### Review fixes (same day, 2027-01-01)

A same-day review of the branch above found and fixed six correctness/security issues
before this reached `dev`. None changed the decision itself (provider-neutral receiving
endpoint, two-layer auth, reuse of `processAirbnbSyncMessage`) — all are hardening of the
implementation:

1. **An untrusted webhook delivery no longer poisons its Message-ID.** Previously,
   `processAirbnbSyncMessage` persisted EVERY untrusted message (including `webhook_dkim`
   ones) to `ProcessedAirbnbEmail` keyed by the real Message-ID. Since that table's
   `messageId` has a unique index used for idempotency, an attacker (or a misconfigured
   relay) sending one bad-signature request with a GUESSED or KNOWN future Message-ID
   would have permanently blocked the genuine Airbnb email from ever being processed by
   the daily IMAP cron (DEC-054) or a later, correctly-signed webhook redelivery. Fix:
   for `config.mode === "webhook_dkim"` specifically, an untrusted delivery now records
   nothing at all and returns `untrusted` without writing — `direct`/`forwarded` (IMAP)
   behavior is unchanged, since a failed header-trust check there is a property of THAT
   exact already-fetched email, not a separate delivery channel that could poison a
   future one. Proven by two new tests in `airbnb-inbound-webhook-dedup.test.ts`.
2. **Transient DNS failures are now retried, not permanently misclassified.**
   `lookupPublicKey` (`airbnb-webhook-dkim.ts`) previously treated every `resolveTxt`
   error identically (`verified: false`), so a DNS timeout/SERVFAIL during Airbnb's own
   nameserver hiccup would have recorded a genuine email as `untrusted_source` forever
   (`ProcessedAirbnbEmail`'s unique index means it's never retried). Fix: DNS error codes
   are now split into transient (`ETIMEOUT`, `ESERVFAIL`, `ECONNREFUSED`, etc. — see
   `isTransientDnsError`) vs. permanent (NXDOMAIN/NODATA, or no usable `p=`). A
   `DkimVerifyResult.temporaryDnsFailure: true` propagates up through
   `evaluateInboundEmailAuthenticity()` to the route, which now returns `503` with
   NOTHING recorded, so the inbound provider's own retry logic gets another chance.
3. **The processed content now always matches the verified bytes.** Previously, when the
   outer message carried no `DKIM-Signature` of its own but an attached original
   (`message/rfc822`) did, the adapter verified the ATTACHED message's bytes but the
   route still processed the OUTER envelope's Subject/body/Message-ID/Date/From — an
   attacker with a genuine forwarded Airbnb original attached could rewrite the outer
   envelope freely and have THAT processed instead. Worse, if the outer message carried
   its OWN `DKIM-Signature` (e.g. a Titan forwarding signature, not Airbnb's), the
   attached original was never even tried. Fix: the adapter
   (`airbnb-webhook-adapter.ts`) now offers every DKIM-checkable message as an ordered
   `candidates` list (outer, then attached original), each carrying its OWN parsed
   fields; `evaluateInboundEmailAuthenticity()` tries each in turn and returns the
   WINNING candidate's fields as `email`; the route processes that `email`, never the
   outer message's, when verification succeeded on the attachment.
4. **DKIM signature coverage, duplicate-header rejection, and From/domain alignment.**
   `airbnb-webhook-dkim.ts` now requires the signed header set (`h=`) to cover `From` and
   `Subject` always, and `Message-ID`/`Date` whenever the message carries one of those
   headers at all — otherwise an attacker could rewrite whichever field the signer
   "forgot" while replaying an otherwise-valid signature. It also rejects outright any
   message carrying a SECOND, unsigned instance of `From`/`Subject`/`Message-ID`/`Date` —
   a classic DKIM header-injection vector where a parser and the verifier could each pick
   a different occurrence. And it now requires the message's `From:` address to be an
   Airbnb domain (the shared `isAirbnbDomain()` rule already used by
   `airbnb-email-auth.ts` — `airbnb.com` or a subdomain; Airbnb is known to also send from
   localized ccTLD domains such as `airbnb.co.uk`/`airbnb.com.ph` in the wild, but no real
   sample using one has been observed in this repo, so none is special-cased — this
   documents that limitation rather than guessing at a list) AND organizationally aligned
   with the signature's own `d=` domain — otherwise a signature genuinely issued by SOME
   airbnb.com subdomain could be replayed under an unrelated `From:` claiming a different
   airbnb.com subdomain. All four standard canonicalization combinations
   (`simple/simple`, `simple/relaxed`, `relaxed/simple`, `relaxed/relaxed`) are now
   implemented, with RFC 6376 §3.5's defaulting rules (omitted `c=` → `simple/simple`; a
   single value → that value for headers, `simple` for the body) — the provider/Airbnb's
   actual combination isn't known yet, so narrowing to one risked false rejections.
5. **Bearer auth is checked before any body read; HMAC auth is size-bounded while
   streaming.** The route previously always buffered the ENTIRE request body
   (`req.arrayBuffer()`, unbounded when `Content-Length` is absent) before checking auth
   at all — an unauthenticated caller with neither credential could still force a full
   buffer allocation. Fix: `checkBearerAuth()`/`hasInboundSignatureHeader()`
   (`airbnb-webhook-auth.ts`) are header-only; the route now rejects `401` immediately,
   before touching the body, when neither a valid Bearer nor even an attempted signature
   header is present. When HMAC auth is actually needed, the body is read via a streaming
   reader (`req.body`'s `ReadableStream`) that enforces the size cap WHILE reading,
   aborting as soon as it's exceeded — falling back to buffer-then-check only when no
   real stream is exposed (e.g. a test double).
6. **Non-string structured-JSON fields return 400, not an uncaught exception.** A
   structured-JSON field of the wrong type (e.g. `{"subject": 123}`) previously reached
   `.trim()`/string concatenation inside `parseStructuredJson` and threw, which the route
   would have surfaced as a generic `500`. The adapter now validates every field's type
   before parsing and returns a typed `400 invalid_payload`.

None of these required a migration or touched `processAirbnbSyncMessage`'s DEC-049
one-way invariant. Tests updated/added accordingly (see the Tests bullet above).

### Resend adapter addendum (same day, 2027-01-01)

The Owner chose **Resend inbound** as the provider this same day, clearing the one open
question this decision's own "Implications" section flagged. The inbound domain,
`in.haveninlipa.com`, is configured in Resend for **receiving only**; a Resend webhook
for the `email.received` event POSTs to `https://haveninlipa.com/api/webhooks/airbnb-email`
(this route, unchanged path).

- **Resend delivers metadata only, never the message bytes, in the webhook POST itself.**
  `email.received`'s `data` carries `email_id`/`from`/`to`/`subject`/`message_id` etc. but
  no body/headers/raw MIME. The full original message is fetched separately —
  `GET https://api.resend.com/emails/receiving/{email_id}` — whose response includes
  `raw: { download_url, expires_at }`, a short-lived **signed** URL for the byte-exact
  original. That raw MIME (never the API response's own parsed `html`/`text`/`headers`
  fields) is what reaches the existing DKIM verifier and `processAirbnbSyncMessage` — DKIM
  needs the original bytes, not Resend's re-parsed representation. This also resolves this
  decision's own earlier "documented limitation": Resend's receiving pipeline preserves
  the original raw MIME unmodified behind `raw.download_url`, so a genuinely DKIM-signed
  Airbnb email is expected to verify once delivered through this path (the IMAP cron's own
  `direct`/`forwarded` header-trust modes are unaffected either way).
- **Detection** (`src/lib/airbnb-resend-adapter.ts`'s `hasAnySvixHeader()`, wired into the
  route's `POST` handler first): any one of the three `svix-id`/`svix-timestamp`/
  `svix-signature` headers routes the request to the new Resend branch
  (`handleResendDelivery()`), entirely before the generic branch's own
  `AIRBNB_INBOUND_WEBHOOK_SECRET` check — the two branches share no credential and never
  fall through into each other.
- **Two-step fail-closed auth, deliberately ordered signature-then-API-key:**
  1. `AIRBNB_RESEND_WEBHOOK_SECRET` — Svix signature verification
     (`verifyResendWebhookSignature()`) against the EXACT raw request body, using `svix`'s
     own `Webhook` class directly (`svix` is a direct dependency of the installed `resend`
     6.9.3 package — `node_modules/resend/package.json` — not a new dependency; `resend`'s
     own `webhooks.verify()` is a thin wrapper around the identical call, but would force
     constructing a `Resend` client with a truthy API key merely to verify a signature,
     which must succeed or fail independent of whether `AIRBNB_RESEND_API_KEY` is even
     configured). Unset env var → `503`, nothing processed. Missing header(s), tampered
     signature, or a stale/future timestamp (Svix's fixed 5-minute tolerance, matching the
     generic path's own HMAC tolerance) → `401`. Verified before anything is fetched from
     Resend.
  2. `AIRBNB_RESEND_API_KEY` — only checked once a verified event's `type` is
     `email.received` (every other verified event type, e.g. a sending-side
     `email.bounced` on an account that also sends mail, is `200 { outcome: "ignored" }`,
     no write). Unset → `503`, nothing fetched.
  Passing both proves the HTTP call came from Resend and that Resend itself received SOME
  message addressed to `in.haveninlipa.com` — it says nothing about whether THAT message's
  content is genuine Airbnb mail; the fetched raw MIME still goes through the exact same
  DKIM check as any other raw-MIME delivery, via `processAirbnbSyncMessage`'s
  `webhook_dkim` mode, unchanged from the base decision above.
- **Fetch/download behavior** (`fetchRawAirbnbEmailFromResend()`): `GET /emails/receiving/
  {id}` via the installed `resend` SDK (`resend.emails.receiving.get`), then downloads
  `raw.download_url` — **`https:` URLs only**, anything else is treated as a transient
  failure without ever calling `fetch()`. The download is read via a streaming reader
  bounded at **4 MiB**, aborting (not buffering further) the moment it's exceeded.
- **Failure classification, permanent vs. transient:** a `404` from either the Resend API
  or the download URL is permanent (`outcome: "ignored"`, `200`, nothing written — the
  referenced email is simply gone, retrying changes nothing). A `4 MiB`-exceeding download
  is also permanent, but returned distinctly as `413` (not a silent `200`, so the size
  problem is visible in Resend's own delivery log) — also nothing written. Everything else
  — network failure, `429`, any other `4xx`/`5xx`, a missing/invalid/non-`https`
  `raw.download_url` — is transient (`502`), nothing written, so Resend's own webhook
  retry logic gets another chance; this mirrors the base decision's existing transient-DNS
  handling during DKIM verification.
- **Idempotency needed no new mechanism.** The fetched raw MIME flows through the same
  `processAirbnbSyncMessage()` call as every other delivery shape, so the existing
  `ProcessedAirbnbEmail.messageId` unique index (exact redelivery) and
  `externalReservationCode`-based matching (the same reservation arriving via Resend,
  a retried Resend delivery, or the IMAP cron) are inherited unchanged — proven at the
  route level by a test that replays the same `email.received` payload twice.
- **No PII in logs or responses**, same convention as the base decision, plus a
  `provider: "resend" | "generic"` label added to every log line (never to the JSON
  response body) so an operator can tell which branch produced a given log entry without
  either branch's response shape changing.
- **New env vars the Owner must add in Vercel** (no value recorded here or anywhere in
  this repo): `AIRBNB_RESEND_WEBHOOK_SECRET` (the Resend webhook's Svix signing secret)
  and `AIRBNB_RESEND_API_KEY` (a Resend API key with receiving-email read access).
  `AIRBNB_INBOUND_WEBHOOK_SECRET` (base decision, still required for the generic branch)
  is unaffected and unrelated — the three secrets are never interchangeable. Until both
  Resend env vars are set, every Resend-shaped request is `503` — the branch is inert by
  construction, same fail-closed posture as the base decision's own gateway secret.
- **Files added**: `src/lib/airbnb-resend-adapter.ts` (detection, Svix verification,
  verified-event field extraction, raw-MIME fetch/download),
  `src/lib/__tests__/airbnb-resend-adapter.test.ts`. **Files changed**:
  `src/app/api/webhooks/airbnb-email/route.ts` (branch dispatch; the generic path's own
  logic is unchanged, only factored into a shared `respondForParsedEmail()` helper used by
  both branches) and its test file (new Resend-branch coverage: valid/invalid/missing/
  stale signature, missing-secret `503`s, non-`email.received` ignored, raw MIME fetched
  and DKIM-evaluated, transient-failure retry, duplicate-delivery idempotency, no-PII
  logging). No change to `src/lib/airbnb-webhook-adapter.ts`,
  `src/lib/airbnb-webhook-auth.ts`, `src/lib/airbnb-webhook-dkim.ts`, or
  `processAirbnbSyncMessage` itself.
- **No migration, no schema change, no database or mailbox connection, no call to the
  real Resend API** made by this addendum's own work (tests mock `fetch` and the `resend`
  SDK's `emails.receiving.get`). The daily IMAP cron (DEC-054) remains completely
  unchanged and stays the backup path.

### Supersedes

None — additive. Extends DEC-049 (Airbnb email enrichment) and DEC-054 (cron schedule)
without changing either's decided behavior. The Resend adapter addendum above extends
this decision's own provider-neutral receiving endpoint with the one provider-specific
branch its "Implications" section said would come later — no prior behavior changes.

### DKIM fix + Hostinger mailbox webhook addendum (2027-01-02)

Built on branch `fix/airbnb-dkim-hostinger-010227` (from `origin/dev` at `7ef0647`, which
already contains the provider-neutral webhook and the Resend adapter above). Committed
locally, not pushed, no PR — merges to `dev` only, same posture as the base decision.

**DKIM fix — a real Airbnb confirmation email's signature does not cover Message-ID.**
A real Airbnb reservation-confirmation email delivered to the Hostinger mailbox has
`d=automated.airbnb.com`, `s=s1`, `a=rsa-sha256`, `c=relaxed/relaxed`, and
`h=content-type:date:from:mime-version:subject:to:cc:content-type:date:from:subject:to`
— Message-ID is present but NOT in `h=` at all (guest-message emails, `d=express.airbnb.com`,
are the same shape). The verifier built under the base decision required `Message-ID` to
be signed whenever present, which rejected this genuine mail. Fixed in
[src/lib/airbnb-webhook-dkim.ts](../src/lib/airbnb-webhook-dkim.ts):

- `From`, `Subject`, and `Date` must now exist and be signed UNCONDITIONALLY (previously
  `Message-ID`/`Date` were only required "if present at all," and `Message-ID` was
  required like `From`/`Subject` whenever present). `Message-ID` is now NEVER required to
  be signed and is never checked for duplicates — the verifier never trusts it for
  anything, matching the fact that it's outside Airbnb's own signed header set.
- The duplicate-header guard is now coverage-based rather than "at most one instance
  total": for `From`/`Subject`/`Date`, every occurrence actually present in the message
  must be consumed by a corresponding entry in `h=` (RFC 6376 §3.5's bottom-up rule) — a
  message may legitimately carry the same header twice, identically (as the real
  SendGrid-relayed sample does for `content-type`/`date`/`from`/`subject`/`to`), as long
  as `h=` covers every instance. Only a SURPLUS, unsigned instance is rejected — the
  original security property (no attacker-injected unsigned duplicate can silently
  substitute for a signed one) is preserved, just generalized to match real relay
  behavior instead of assuming exactly one instance per header name.
- **Dedupe identity for a DKIM-verified delivery is no longer Message-ID.** Since
  Message-ID isn't required to be signed, it can't be trusted as a stable redelivery
  identity — an attacker (or a relay) could vary an otherwise byte-identical signed
  message's Message-ID on every delivery without invalidating the signature, which would
  have defeated a Message-ID-keyed dedupe. A successful verification now also returns
  `dedupeKey`: `sha256(b=|bh=)` hex-encoded (the signature value and the signed body hash
  — both themselves outputs of signing the message's actual signed content, so this key
  is stable for the same signed message and changes if any signed header or the body
  changes). This threads through `airbnb-webhook-auth.ts`'s `EmailAuthenticityVerdict`
  (`dedupeKey` added to the `trusted: true` variant) and is used, via the new
  `src/lib/airbnb-webhook-respond.ts` (see below), as the `messageId` field passed to
  `processAirbnbSyncMessage` for any `webhook_dkim`-mode delivery — generic, Resend, or
  Hostinger, all of which now converge on the SAME dedupe key for the same underlying
  signed message, even across different providers. **The daily IMAP cron's own dedupe
  (`direct`/`forwarded` mode, `airbnb-email-imap.ts`/`airbnb-email-sync.ts`) is completely
  unrelated and UNCHANGED** — it continues keying `ProcessedAirbnbEmail` by the real
  Message-ID header exactly as before (that mode's authenticity check doesn't depend on
  this DKIM module at all, so Message-ID's lack of signing there is irrelevant); the two
  dedupe-key spaces coexist in the same table. Cross-channel convergence to one
  `GuestStay` for the SAME reservation arriving via different channels/keys still happens
  entirely through the EXISTING `externalReservationCode` / property+dates matching
  (`airbnb-email-match.ts`), unchanged by this fix — a changed or attacker-varied
  Message-ID can no longer create a second `ProcessedAirbnbEmail` row for the same signed
  content, and even if it somehow did, GuestStay-level matching would still converge it.
- **DNS: the public-key lookup now explicitly follows a CNAME.** Airbnb's real selectors
  (`s1._domainkey.automated.airbnb.com`, `s1._domainkey.express.airbnb.com`) are CNAMEs to
  SendGrid-hosted DKIM key records — the TXT record lives on the CNAME target.
  `dns.promises.resolveTxt` is expected to follow this transparently in most environments
  (the recursive resolver bundles the target's TXT record into the same answer), so
  `lookupPublicKey` now falls back to an EXPLICIT `resolveCname` + `resolveTxt(target)`
  step whenever the direct query at the selector name comes back empty or fails for a
  non-transient reason — `node:dns`'s own `resolveCname`, no new dependency. A transient
  DNS failure anywhere in this chain still surfaces as `temporaryDnsFailure: true`
  (unchanged fail-open-to-retry posture from the base decision).
- **Regression coverage**: `airbnb-webhook-dkim.test.ts` gained a sanitized fixture
  matching the real header/duplicate shape above byte-for-byte in structure (synthetic
  RSA key generated in the test, synthetic reservation code, no guest PII or real names),
  proving it verifies successfully; a changed OR duplicated unsigned Message-ID never
  bypasses dedupe (same `dedupeKey` either way); tampering with Subject or the body still
  fails; and the CNAME fallback is covered for both an empty direct TXT response and an
  `ENODATA` error, including permanent-vs-transient classification when the CNAME lookup
  itself fails. `airbnb-webhook-auth.test.ts` gained coverage that `dedupeKey` propagates
  on a trusted verdict.

**Hostinger mailbox webhook — a new, dedicated delivery path.** Hostinger Email supports
a mailbox webhook (`message.received`) on `customerservice@haveninlipa.com`. Added as
`POST /api/webhooks/airbnb-email/hostinger` (`src/app/api/webhooks/airbnb-email/hostinger/
route.ts` + `src/lib/airbnb-hostinger-adapter.ts`) — a SEPARATE route, not a third branch
of the existing `/api/webhooks/airbnb-email`, because Hostinger authenticates with
`Authorization: Bearer <secret>`, the exact same HTTP mechanism the generic branch's own
`AIRBNB_INBOUND_WEBHOOK_SECRET` already uses; sharing one handler would make the two
secrets impossible to distinguish without trying both (and risking one ever being
accepted for the other).

- **Auth, fail-closed**: `AIRBNB_HOSTINGER_WEBHOOK_SECRET` unset → `503`; present but
  wrong/missing `Authorization: Bearer` → `401`, checked from headers alone before any
  body is read (same posture as the generic route).
- **Payload**: Hostinger's `message.received` event carries metadata only — the
  published example is `{from, subject, thread_id}`; this module accepts `uid`/`folder`
  (or `path`)/a message-id field (`messageId`/`message_id`/`id`)/`date` when present but
  never requires any of them, since they're undocumented and Hostinger could omit or
  rename them without notice. Any other event type is `200 { outcome: "ignored" }`.
- **Fetch**: the byte-exact raw RFC822 is fetched without changing the Seen flag via
  `GET https://api.mail.hostinger.com/api/v1/mailboxes/{mailboxId}/folders/{folder}/
  messages/{uid}/source` (`Authorization: Bearer <AIRBNB_HOSTINGER_MAIL_API_KEY>`).
  `AIRBNB_HOSTINGER_MAIL_API_KEY`/`AIRBNB_HOSTINGER_MAILBOX_ID` unset → `503`. Only
  `https://api.mail.hostinger.com` is ever contacted — a module constant, never derived
  from request/payload input. The downloaded raw email is independently capped at 4 MiB,
  same as the request body itself.
- **Locating the message, never guessing**: if the payload already carries `uid`+
  `folder`, fetched directly. Otherwise searches `INBOX` (`POST .../messages/search`,
  filters `subject`/`from`/`since`/`header`/`text`): prefers an exact `header:
  "Message-Id:<id>"` match when the payload has a message-id field; otherwise matches
  `from` + exact `subject` among recent (2-day lookback) messages and takes the newest.
  When more than one candidate ties for newest (identical subject AND date — the
  ambiguous case the task explicitly calls out), every tied candidate is fetched and run
  through the SAME cryptographic DKIM/Airbnb-authenticity check
  (`evaluateInboundEmailAuthenticity`) used everywhere else in this pipeline, and
  processing proceeds only if EXACTLY ONE candidate turns out genuine — zero or more than
  one is reported as a retryable `502`, nothing written, rather than guessing which
  reservation it is. A zero-result search is ALSO treated as retryable, not permanent —
  Hostinger's search index may simply not have caught up yet with a webhook fired moments
  earlier. Only a direct-by-UID fetch that itself 404s is a permanent "message genuinely
  no longer exists there" (`200 { outcome: "ignored" }`, nothing written).
- **Shared pipeline, extracted**: the DKIM-check → `processAirbnbSyncMessage` →
  no-PII-response tail, previously private to the generic/Resend route, is now
  `src/lib/airbnb-webhook-respond.ts`, imported by BOTH that route and this new one — one
  code path for every provider, not three drifting copies. The `GuestStay`/
  `ProcessedAirbnbEmail` one-way invariant (DEC-049) and the DKIM-signature-derived
  dedupe key (above) are identical across all three providers.
- Does not change the daily IMAP cron's schedule (DEC-054) — purely an additional
  delivery path feeding the same pipeline.
- **New env vars, no value recorded here or anywhere in this repo**:
  `AIRBNB_HOSTINGER_WEBHOOK_SECRET`, `AIRBNB_HOSTINGER_MAIL_API_KEY`,
  `AIRBNB_HOSTINGER_MAILBOX_ID`. None are set in any Vercel environment yet — until all
  three are, this route is inert (`503`), same fail-closed posture as every other secret
  in this decision.
- **Tests** (all synthetic): `airbnb-hostinger-adapter.test.ts` (bearer auth, payload
  parsing incl. field-name variants and malformed/missing-event bodies, raw fetch incl.
  404/error/network/size-cap classification, search response parsing incl. bare-array and
  wrapper shapes, and the full locate/disambiguate orchestration including the ambiguous-
  tie DKIM resolution paths) and the route's own test (auth status codes incl.
  body-never-read-when-unauthenticated, event filtering, missing-config 503s, payload
  variants, fetch-outcome → HTTP-status mapping, duplicate-delivery idempotency, and a
  no-PII-in-logs assertion).

**No migration, no schema change, no database or mailbox connection, no call to the real
Hostinger or Resend API** made by this addendum (tests mock `fetch` and any DNS lookup).
The daily IMAP cron (DEC-054) remains completely unchanged.

### Resend and the generic inbound endpoint retired in favor of the Hostinger native webhook (2027-01-02)

Built on branch `chore/remove-airbnb-resend-010227` (from `origin/dev` at `cbabd5e`, which
already contains the Hostinger mailbox-webhook addendum above). No migration, no schema
change, no database or mailbox connection, no call to any real provider API.

**Decision.** Now that the Hostinger native mailbox webhook (above) has been receiving
Airbnb reservation emails from `customerservice@haveninlipa.com` in real time since 2027-01-02,
with the daily IMAP cron (DEC-054) unchanged as its backup, the Owner retired the Resend
inbound setup and the provider-neutral generic inbound endpoint this decision originally
built:

- **Removed from this repo**: the generic route `POST /api/webhooks/airbnb-email`
  (`src/app/api/webhooks/airbnb-email/route.ts`, including its Resend branch) and its own
  test file; `src/lib/airbnb-resend-adapter.ts` and its test file. The forwarding setup that
  would have fed the generic branch never worked and was never wired to a real provider
  other than Resend; Resend inbound itself is being decommissioned outside this repo (the
  `in.haveninlipa.com` domain, its Resend webhook, its Resend API key, and its two DNS
  records) since the Hostinger webhook fully replaced its purpose.
- **Removed, now-unused env vars**: `AIRBNB_RESEND_API_KEY`, `AIRBNB_RESEND_WEBHOOK_SECRET`,
  and `AIRBNB_INBOUND_WEBHOOK_SECRET` (the generic branch's own gateway secret) — removed
  from Vercel outside this repo; no value for any of them was ever recorded here.
- **Removed, now-fully-unused dependency**: `resend` (the `svix` package was never a direct
  dependency of this repo — only a transitive dependency of `resend` — so nothing further to
  remove there).
- **Code that stayed, unchanged in URL/auth/behavior**: the Hostinger route
  (`src/app/api/webhooks/airbnb-email/hostinger/route.ts`) and every shared module it
  depends on — `src/lib/airbnb-hostinger-adapter.ts`, `src/lib/airbnb-webhook-auth.ts`
  (trimmed to keep only `evaluateInboundEmailAuthenticity`/`EmailAuthenticityVerdict`, its
  sole remaining consumer, since `checkBearerAuth`/`hasInboundSignatureHeader`/
  `checkSignatureAuth`/`verifyInboundGatewaySecret`/`WEBHOOK_SIGNATURE_HEADER` existed only
  for the now-deleted generic route's own gateway-secret check and Hostinger has always used
  its own independent `verifyHostingerBearerAuth`), `src/lib/airbnb-webhook-respond.ts`
  (its `ProviderLabel` type narrowed to `"hostinger"`, the shared DKIM-check →
  `processAirbnbSyncMessage` → no-PII-response tail otherwise unchanged), and
  `src/lib/airbnb-webhook-dkim.ts` (untouched, including the sanitized regression fixture
  for the real Airbnb DKIM signature shape). `src/lib/airbnb-webhook-adapter.ts`'s shared
  parsing (`parseAirbnbWebhookBody`, `InboundEmailVariant`, `ParsedInboundAirbnbEmail`,
  `candidates`) is unchanged — still used by the Hostinger adapter. The Hostinger route's own
  `AIRBNB_HOSTINGER_WEBHOOK_SECRET`/`AIRBNB_HOSTINGER_MAIL_API_KEY`/
  `AIRBNB_HOSTINGER_MAILBOX_ID` env vars, URL, and auth are untouched.
- **Test coverage preserved, not dropped**: the DKIM regression fixture for the real Airbnb
  signature shape (`airbnb-webhook-dkim.test.ts`), the cross-channel dedupe proof
  (`airbnb-inbound-webhook-dedup.test.ts`), and `evaluateInboundEmailAuthenticity`'s own
  coverage (trimmed `airbnb-webhook-auth.test.ts`, keeping only that function's tests — the
  generic route's gateway-secret tests were deleted along with the functions they tested)
  all still live in their existing shared-module locations and still pass; the Hostinger
  route's own test (`hostinger/__tests__/route.test.ts`) was already independent of the
  generic route's test and needed no change.
- Documentation updated in the same commit: this addendum; the "Inbound Webhooks" section
  and header of [HIL Website Technical Specification.md](HIL%20Website%20Technical%20Specification.md)
  now describe only the Hostinger webhook and the daily cron as the current inbound paths;
  [HIL_FEAT_Unified_Guest_Stay_Registry.md](claude/HIL_FEAT_Unified_Guest_Stay_Registry.md)
  §8.5 gained a closing addendum; [HIL_PROJECT_STATUS.md](HIL_PROJECT_STATUS.md) updated.
  Every paragraph above describing the now-removed Resend/generic work (this decision's own
  "Resend adapter addendum" and the base "Decision"/"Implications" sections) is left as the
  historical record of what was built and why, unedited.

### Supersedes (this addendum only)

The Resend adapter addendum's own "Implications" (Resend env vars, the generic branch's
gateway secret) and the base decision's generic-route/`AIRBNB_INBOUND_WEBHOOK_SECRET`
Implications, to the extent they described code now removed — the code and env vars no
longer exist. The Hostinger mailbox-webhook addendum above, DEC-054 (daily cron), and every
other part of this decision are unaffected.

---

## DEC-056 — Public customer-service number switched to +63 966 522 4975; "Phone / WhatsApp" label changed to "Call / Text"

Date: 2027-01-02
Status: Active
Area: Website | Content | Cross-Workstream

### Decision
Cedric replaced HIL's public customer-service phone number. Every guest-facing surface and
every server-side copy of the number in this repo now use the new number, in whichever
format that location already used (local `0966 522 4975`, international
`+63 966 522 4975`, compact E.164 `+639665224975`, or `tel:+639665224975`):
`src/components/layout/Footer.tsx`, `src/components/sections/ContactForm.tsx`,
`src/app/about/page.tsx`, `src/app/privacy/page.tsx`, `src/app/terms/page.tsx`,
`src/lib/faqs.ts` (feeds Haven chat), `src/lib/local-business-schema.ts`
(`BUSINESS_PHONE`, the site-wide `LodgingBusiness` JSON-LD), `src/lib/property-schema.ts`
(`CONTACT_PHONE`, the per-property `VacationRental` JSON-LD), `src/app/api/bookings/route.ts`,
`src/app/api/admin/bookings/[id]/route.ts`, `src/lib/booking-request-emails.ts` (all three
booking-notification email templates), and `prisma/seed-quick-replies.ts`'s check-in
reminder template. The retired number (`0906 655 4415` / `+63 906 655 4415` /
`+639066554415`) is left untouched only in historical record — `docs/HIL_COMPLETION_LOG.md`'s
pre-existing dated entries, `content/seo/runs/**` artifacts, and the 2026-10-10 GBP-alignment
comment in `local-business-schema.ts` describing what was true then.

The "Phone / WhatsApp" label (ContactForm and About contact panels) is changed to
**"Call / Text"** — WhatsApp reachability on the new number is not yet confirmed, so the
label no longer promises a channel that may not work. Cedric can ask to add WhatsApp back
once it's confirmed on the new line.

### Reason
Cedric switched the line the business publishes for guest contact and cancellations. Saying
"Phone / WhatsApp" for a number not yet confirmed to support WhatsApp would be a guest-facing
claim this repo can't currently verify (see CLAUDE.md: ask before customer-visible/public
claim changes) — "Call / Text" describes only what's confirmed.

### Implications
- The old line (`0906 655 4415`) remains live and monitored during the transition — this
  change does not disable, forward, or deprovision it; both numbers may receive guest
  contact for some period, which is expected and intentional.
- The **Google Business Profile listing itself is an external system and was NOT updated by
  this change** (GBP console confirmations are an Owner-only action, CLAUDE.md role 1). Until
  Cedric updates it there, GBP may still display the retired number, and
  `local-business-schema.ts`'s `telephone`/`BUSINESS_PHONE` will disagree with the live GBP
  listing until that's done — flagged in a code comment in that file.
- Any **existing** `QuickReply` row in the database seeded before this change (e.g. the
  "Check-in reminder (24h before)" row `prisma/seed-quick-replies.ts` creates) still has the
  OLD number baked into its stored `bodyTemplate` — the seed's `findFirst`-then-skip guard
  means re-running it will NOT update an existing row. Any such row must be hand-edited in
  admin **Messages > Quick Replies**.
- `src/lib/__tests__/local-business-schema.test.ts` and `src/lib/haven/__tests__/masking.test.ts`
  (sample numbers only — `maskPii()`'s PH-phone-shape matching behavior is unchanged) were
  updated to the new number in the same change.
- `docs/HIL Website Technical Specification.md` and the SEO/Blog specs did not hardcode the
  number in prose and needed no edit; `docs/HIL_COMPLETION_LOG.md` gained a new dated entry
  rather than an edit to its historical 2026-10-10 entry.

### Supersedes
None — this is a content/data update, not an architecture change. The number stored in
`BUSINESS_PHONE`/`CONTACT_PHONE` as of DEC-056 is `+639665224975`.

## DEC-057 — Public customer-service number has confirmed call hours (8 AM–5 PM PH time, daily); texts/email remain anytime

Date: 2027-01-02
Status: Active
Area: Website | Haven AI Chat | Content | Cross-Workstream

### Decision
Cedric confirmed that Jeanelle, who holds HIL's public number (`+63 966 522 4975` /
`0966 522 4975`, DEC-056), can only take calls **8:00 AM–5:00 PM Philippine time, daily**.
Every guest-facing surface that states or implies call availability now reflects this:

- **Haven chat** (`src/lib/haven/owner-facts.ts`): a new dated fact bullet states the call
  hours directly (English and Tagalog sentences given verbatim) and instructs Haven to
  NEVER say or imply calls are possible "anytime"/"24/7"/"anumang oras"/"kahit anong oras",
  in any language. Texts to the same number and email to
  `customerservice@haveninlipa.com` remain welcome anytime and are answered within those
  same hours — this is unchanged and still stated. For an urgent on-site issue outside
  8 AM–5 PM, Haven suggests texting the same number; it must never invent, imply, or offer
  a separate emergency/after-hours line, since none is confirmed to exist. Haven still
  gives the number plainly when asked (DEC-056, unchanged), and still never names Jeanelle
  or any other staff member to a guest — public wording refers only to "our team"/"ang team
  namin". A new independent post-generation guard, `fixCallAnytimeClaims()`
  (`owner-facts.ts`, wired into `chat-service.ts`'s post-process pipeline right after
  `fixEarlyLateHourlyFeeClaims()`), rewrites a hallucinated "call anytime"/"tumawag anumang
  oras" claim to the correct hours sentence — same independent-backstop philosophy as the
  existing `fixGasStoveClaims()`/`fixCheckoutElevenAmClaims()` guards (DEC-042), since a
  prompt instruction alone is guidance, not an enforcement boundary (DEC-029). Deliberately
  scoped to "call"/"tumawag" only — "text anytime"/"mag-text anumang oras" is correct and
  never flagged.
- **Site copy**: `src/components/layout/Footer.tsx`, `src/components/sections/
  ContactForm.tsx`, and `src/app/about/page.tsx` each gained a brief "Calls 8 AM–5 PM (PH
  time)" note next to the existing "Call / Text" number/link — the `tel:+639665224975`
  link and "Call / Text" label are unchanged. `src/lib/faqs.ts`'s cancellation FAQ and
  "How can I contact Haven in Lipa before booking?" FAQ each gained the same hours note
  inline, plus "texts and email welcome anytime".
- **`LocalBusiness` JSON-LD** (`src/lib/local-business-schema.ts`): `contactPoint.
  hoursAvailable` narrowed from `Mo-Su 00:00-23:59` (an overclaim of round-the-clock phone
  support) to `Mo-Su 08:00-17:00`, matching the confirmed call hours. The business-level
  `openingHours` field (guest stays themselves, not this contact point) is untouched — a
  short-term rental's own "open" hours aren't governed by when its phone line is staffed.
  `src/lib/property-schema.ts`'s per-property `VacationRental` JSON-LD carries no
  `contactPoint`/hours field at all, so nothing there needed or received an hours claim.
- **Booking emails and quick-reply seed**: the shared `GUEST_CONTACT` block in
  `src/lib/booking-request-emails.ts`, both inline contact blocks in `src/app/api/
  bookings/route.ts` (guest confirmation + booker acknowledgment), the confirmation email
  in `src/app/api/admin/bookings/[id]/route.ts`, and the check-in-reminder template in
  `prisma/seed-quick-replies.ts` each gained the same brief "Calls 8 AM–5 PM (PH time);
  texts and email welcome anytime." line next to the phone number.

### Reason
Telling a guest they can "call or text anytime" when calls are genuinely only answered
8 AM–5 PM is a guest-facing claim this repo can no longer back — a guest calling at, say,
11 PM Manila time would get no answer despite what Haven or the site told them. Texting and
emailing really are unrestricted by time (the reply just waits for business hours), so
only the call-specific claim needed correcting, not the broader "reach us" promise.

### Implications
- Any **existing** `QuickReply` row seeded before this change (e.g. the "Check-in reminder
  (24h before)" row `prisma/seed-quick-replies.ts` creates) still has the OLD template with
  no hours note in its stored `bodyTemplate` — the seed's `findFirst`-then-skip guard means
  re-running it will NOT update an existing row. Any such row must be hand-edited in admin
  **Messages > Quick Replies** — same caveat already documented for DEC-056's phone-number
  switch, now also covering this hours note.
- No WhatsApp claim is added or implied anywhere by this change (DEC-056's "WhatsApp isn't
  confirmed" position is unchanged); no new emergency/after-hours line is invented anywhere.
- `src/lib/haven/__tests__/owner-facts.test.ts` gained tests for the new DEC-057 prompt
  bullet and `fixCallAnytimeClaims()`; `src/lib/__tests__/local-business-schema.test.ts`
  gained a test for the narrowed `hoursAvailable`. The six pre-existing, unrelated
  `chat-service.test.ts` failures (the "Libre"/"Bakante" Tagalog-wording tests, a known
  gap predating this change) were left as found.
- `docs/HIL Website Technical Specification.md`'s `owner-facts.ts` bullet list gained a
  short addition documenting the new fact bullet and `fixCallAnytimeClaims()`, following
  the same precedent as its existing DEC-042/DEC-043 additions; its `> Last updated:` stamp
  was refreshed. `docs/HIL_COMPLETION_LOG.md` gained a new dated entry.

### Supersedes
None — this is a content/data update refining DEC-056, not an architecture change.
