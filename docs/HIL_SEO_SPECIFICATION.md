# Haven in Lipa — SEO Specification

> **Last updated:** 2027-01-01 (§5, §8, §9, §11, §14 — December SEO review, site items
> 11–16: `clampSeoTitle()` gains a dangling-trailing-word strip fixing the live Mickey
> Sleeps 7 title (§5); `/ambassadors` and home title/meta shortened (§5); `hil-seo` v1.1.13
> artifact built — `utm_medium=cta` → `utm_medium=referral` on the blog's article CTA
> (§9/§14), a new `/properties/*` → main-site redirect (§8/§9), and the blog homepage's
> featured-image `alt` fill-in (§9/§11) — none uploaded; confirmed via live `curl` that the
> DEC-041 cross-domain linker is still one-sided (blog side has no `linker` config) and
> that `utm_source=launcher`/`utm_source=greeting` are still not generated anywhere in this
> repo (§14); home/`/staycation` gained contextual links to 4 declining blog guides plus a
> `/newsletter` footer link — see [HIL Website Technical
> Specification.md](HIL%20Website%20Technical%20Specification.md). Branch
> `content/seo-dec-review-site-010127`, built on `origin/dev`, committed, not pushed, no
> PR.) Prior: 2026-12-01 (§5, §6, §9, §11, §14 — November SEO review batch: property-
> title length clamp and home canonical/`og:url` trailing-slash fix (§5–6); `hil-seo`
> v1.1.12 artifact built, image `alt` fill-in (§9, §11), stacked on the still-unuploaded
> v1.1.11; wedding-guest post title investigated, confirmed as designed per `SEO-DEC-031`,
> not a defect; GA4 cross-domain `linker` added ([DEC-041](HIL_DECISIONS.md)), `(not set)`
> blog landing pages and `utm_source=launcher` sessions investigated, no code fix in this
> repo, flagged for the Owner (§14); `/weddings-accommodation` copy refresh naturally
> working in "wedding destination in Lipa" plus 2 new FAQ entries. Branch
> `content/seo-nov-review-site-120126`, built on `origin/dev`, committed, not pushed, no
> PR.) Prior: 2026-11-30 (§9 — `hil-seo` v1.1.11 artifact built, Owner-approved
> same day (Cedric): new `includes/article-cta.php` module injects a sitewide "Check
> availability" CTA after the intro and at the end of every published blog article,
> linking to `https://haveninlipa.com/properties?utm_source=blog&utm_medium=cta&utm_campaign=article`;
> artifact in `content/seo/runs/113026/`, pending Owner upload. Also reconciled: v1.1.9
> and v1.1.10, both previously recorded as artifacts pending upload, are **confirmed live**
> on `blog.haveninlipa.com` as of this session.)
> Prior: 2026-11-12 (§8, §11 — the October SEO review's site-fix items #8–12,
> `feature/haven-chat-batch-111226`, Cedric pre-approved, [DEC-033](HIL_DECISIONS.md)):
> §8 — 301 redirects shipped for every `blog.haveninlipa.com` post slug previously 404ing
> on the main site (`src/lib/blog-redirect-slugs.ts`). §11 — `PropertyGallery`'s fallback
> alt pattern now built from the listing's base name (Airbnb-style `|`/`•` suffix
> stripped) rather than the raw `Property.name`, and now also covers the thumbnail/
> lightbox-strip images that previously hard-coded `alt=""` — those made up most of the
> review's missing-alt counts. Property H1s also changed (now "<home> in Lipa City"
> instead of the Airbnb-style listing title) and the sitemap's home URL gained a trailing
> slash — see [HIL Website Technical Specification.md](HIL%20Website%20Technical%20Specification.md)
> for full implementation detail; this entry only reconciles the SEO-governance facts.
> Prior: 2026-10-16 (§9 — `hil-seo` v1.1.9 artifact built: Organization `sameAs`
> gains YouTube and corrects the TikTok handle; new front-end `social-links` module fixes
> the blog theme's hardcoded social hrefs; artifact in `content/seo/runs/101626/`, pending
> Owner upload). Prior: 2026-10-04 (GA4 Internal Traffic and Developer-Traffic data filters confirmed Active by the Owner — open question closed). Prior: 2026-09-27, later still (§12 — drive-time consistency fix on the same branch: SM Lipa ~20 min / ~7 km, Casa Marikit ~30 min / ~10 km, owner-confirmed). Before that, 2026-09-27, later (§10, §12, §15 — `/weddings-accommodation` SEO rework on branch
> `seo/weddings-accommodation-rework`, PR against `dev`, **not merged or deployed**; `SEO-DEC-030`). Earlier the same day: (§13/§14 — GA4 gating DEC-021, `stay_match_click` finding, `stay_match_arrival`, open GA4-UI steps; PR #25, merged into `dev`); (§4 `SEO-DEC-029` scheduling rule for Owner-approved batches;
> §12 `SEO-DEC-006` freeze detail; §15 GSC status reconciled with `HIL_PROJECT_STATUS.md`;
> cross-links now point at the layered docs in `docs/`). Prior stamp: 2026-09-19 end of day
> (§3, §7, §8, §19 only — `hil-seo`/Yoast cutover executed and verified, `SEO-DEC-026`). Earlier stamp: 2026-09-17 (created earlier the same day — SEO/content governance
> consolidation, see [DEC-018](HIL_DECISIONS.md) and
> [content/seo/README.md](../content/seo/README.md) — then updated same day once the
> Owner confirmed two items originally flagged as open/unverified: the Airbnb sibling
> cross-link unlink (§19–20) and the PinasBNB boundary (§1, [DEC-019](HIL_DECISIONS.md)))
>
> **This is a focused governance document** — it separates verified facts from decisions,
> plans, assumptions, and open questions, and states approval gates explicitly. It is
> **not** a duplicate of [HIL SEO Technical Specification.md](HIL%20SEO%20Technical%20Specification.md)
> (the "how the implementation works" spec, in `docs/` since 2026-09-27) — read both; they answer
> different questions. Current whole-product status is
> [HIL_PROJECT_STATUS.md](HIL_PROJECT_STATUS.md); durable decisions
> (`DEC-###` and the migrated `SEO-DEC-###` series) are in
> [HIL_DECISIONS.md](HIL_DECISIONS.md).
>
> **⚠️ This document's creation does not authorize new SEO implementation, publishing,
> Yoast changes, cache purges, or production changes of any kind.** It records the state
> as of the 2026-09-17 consolidation and reconciles it against source documents — it does
> not close, resolve, or reinterpret any open gate.

---

## 1. Property ownership and boundaries

### Verified facts
- **`haveninlipa.com`** — the live production HIL website. Next.js 16 / React 19 app, this
  repository (`github.com/cedcas/CedCasProperties`), Vercel-hosted, MySQL on Hostinger.
  Owns booking, payments, admin, and all SEO/structured-data implementation for the
  rental app itself (sitemap, canonicals, JSON-LD — see
  [HIL SEO Technical Specification.md](HIL%20SEO%20Technical%20Specification.md)).
- **`blog.haveninlipa.com`** — WordPress 7.0.4, Yoast SEO (free, mid-cutover — see §3),
  LiteSpeed Cache, Site Kit by Google, EWWW Image Optimizer, YARPP, Redirection,
  Hostinger-hosted. WordPress core/uploads/DB are **not** in this repository; only custom
  plugin *source* is (`blog/plugin/hil-expose-focuskw.php`, `hil-stay-match.php`, and the
  `hil-seo` cutover plugin's `.zip` build artifacts, tracked in `content/seo/runs/`) —
  `blog/` itself is gitignored (deployed separately, per `.gitignore`). The two sites
  integrate **only through public REST APIs** (`GET /api/properties.json` on the main
  site; WordPress's own REST API for content operations) — [DEC-011](HIL_DECISIONS.md).
- **`haven-in-lipa.pinasbnb.pro`** — a PinasBNB-owned comparison/pilot application.
  HIL is PinasBNB's customer-zero/living-demo property. **Not found in HIL's own
  pre-existing documentation** at the time of the 2026-09-17 migration (nothing in
  `About HIL/` or `HIL_DECISIONS.md` corroborated it independently), but **the Owner
  confirmed both facts the same day** — recorded as
  [DEC-019](HIL_DECISIONS.md).

### Durable decisions
- **Domain/booking/comparison boundaries are preserved exactly as they were before this
  consolidation.** No DNS change, no merge of HIL into PinasBNB, no alteration to the
  booking system. HIL is not presented as an independent external customer of
  PinasBNB — see `DEC-018` and `DEC-019`.
- The customer-zero/living-demo relationship and the `haven-in-lipa.pinasbnb.pro` boundary
  are confirmed facts, per `DEC-019` (2026-09-17) — not to be relitigated in a future
  session without new information.

### Open questions
- What specifically is compared on `haven-in-lipa.pinasbnb.pro`, who maintains it, and
  what (if anything) it reads from `haveninlipa.com`'s public APIs — still unconfirmed.
  The relationship itself (§ above) is settled; its technical integration details are not.

---

## 2. URL and permalink preservation

### Verified facts
- Main-site routes are enumerated in `src/app/sitemap.ts` and are stable; recent additions
  (`/properties`, `/staycation`, `/weddings-accommodation`) followed the
  build → repoint → redirect sequencing rule ([DEC-010](HIL_DECISIONS.md)).
- Blog permalinks have **not** always been stable historically — the 2026-08-15 blog
  content audit found 7 dead slugs across 6 articles from prior unlogged renames (full
  slug map in [HIL Blog Technical Specification.md](HIL%20Blog%20Technical%20Specification.md)
  → Blog content audit). The Redirection plugin is now installed specifically to prevent
  recurrence.

### Planned / in progress
- Article #6 → `/staycation` consolidation ([SEO-DEC-007](HIL_DECISIONS.md)):
  build and in-repo repoint done; WordPress-side repoint of the remaining linking posts and
  the 301 redirect itself are **still open** as of the last recorded status — see
  [HIL_PROJECT_STATUS.md](HIL_PROJECT_STATUS.md) Active Gate/In Progress.
  This migration does not advance or close that item.

### Deferred / not authorized by this migration
- Any further permalink change on either site.

---

## 3. Yoast ownership and closeout sequence

### Verified facts (as recorded in the migrated `SEO-DEC-019`–`SEO-DEC-025`, `content/seo/archive/SEO_DECISIONS.md`)
- A custom `hil-seo` WordPress plugin is replacing Yoast, built and owned end-to-end by
  the SEO Analyst directly (no Web Work Stream handoff — `SEO-DEC-024`).
- **As of 2026-09-19 (evening): the cutover is complete and verified.** `hil-seo` **v1.1.5**
  is the sole SEO output on `blog.haveninlipa.com`; all 6 modules are ON (switched on
  2026-09-08); the 34-post metadata backfill and 18-post author reassignment (2026-09-07)
  stand. Yoast SEO 28.4 is **installed but deactivated** (not deleted). Core `/wp-sitemap.xml`
  serves 28 URLs; `/sitemap_index.xml` 301s to it; the virtual robots.txt (no physical file)
  carries one `Sitemap: …/wp-sitemap.xml` line. Verified on bare URLs, 22:18 UTC — record in
  `content/seo/runs/090726/HIL_SEO_Implementation_Plan.md` §8.7–8.9, decision `SEO-DEC-026`.
  (The 2026-09-07 status — flags ON, v1.1.1 "pending re-upload" — was superseded: v1.1.1 was
  never installed and could not have worked.)
- **The blog homepage and `/page/N/` are described by the plugin** (v1.1.4+): title
  `<site> - <tagline>` / `<site> - Page N of M - <tagline>`, clean self-canonical, description =
  tagline, `og:*`/Twitter with the default image (Media Library ID 25, set on the HIL SEO
  screen). That output stands down while Yoast is active.
- **Two cache layers** sit in front of the blog: LiteSpeed and Hostinger's CDN (hPanel →
  Websites → the `blog.haveninlipa.com` row → CDN → Flush cache). Purge LiteSpeed first, then
  the CDN, after any change. LiteSpeed also caches 404s.

### Sequence — **CORRECTED 2026-09-19 and EXECUTED the same day (`SEO-DEC-026`)**
The original order (upload v1.1.1 → robots → 301 → GSC → verify → purge → deactivate Yoast) is retired: it produced a live `/wp-sitemap.xml` ⇄ `/sitemap_index.xml` redirect loop (Yoast redirects the former while its XML-sitemap feature is on), v1.1.1 was never installed (live readme: 1.1.0), and its robots fix could not work (Yoast hooks `robots_txt` at 99,999). Current order — a valid sitemap at every checkpoint; full detail, checks and rollback in `content/seo/runs/090726/HIL_SEO_Implementation_Plan.md` §8:
1. Redirection: **disable** the `/sitemap_index.xml` rule.
2. Upload `hil-seo` **v1.1.2**.
3. Yoast → Settings → Site features → **XML sitemaps OFF**; verify `/wp-sitemap.xml` = 200 (else switch back ON).
4. Redirection: **re-enable** the rule; verify one hop.
5. LiteSpeed **Purge All**; verify one `Sitemap: …/wp-sitemap.xml` line in robots.txt.
6. GSC: submit `/wp-sitemap.xml`.
7. Analyst metadata fixes; full cache-busted verification pass.
8. Yoast deactivation (never delete). **Executed 2026-09-19** — the first attempt failed
   (homepage lost canonical/description/`og:*`) and was rolled back by reactivating Yoast only;
   after v1.1.4 the second attempt passed. Steps 1–8 all done; purges of both cache layers were
   added between steps and after each plugin change. Deletion is a separate later decision.

### Deferred / not authorized
- **Deleting Yoast.** Prerequisites: rollback window closed and one clean GSC crawl cycle;
  the new sitemap shown as Success in GSC and the old entry removed; Yoast's settings exported;
  and (longer term) `src/components/layout/Footer.tsx` reading `hil_focus_keyword` instead of
  `_yoast_wpseo_focuskw` (works today because that meta survives deactivation).
- Rollback stays available: reactivate Yoast (its XML-sitemaps setting is OFF, so the sitemap is
  unaffected). Returning fully to Yoast's sitemap also needs XML sitemaps ON and the Redirection
  rule disabled.

### Owner actions required
- Confirm the new sitemap shows Success in GSC (first read: "Couldn't fetch", while stale caches
  served a redirect; URL Inspection live test: available), then remove the old `sitemap_index.xml`
  entry. Optional: Rich Results Test on `/` and one post (expect 0 critical errors).

---

## 4. Custom SEO workflow and analyst/owner permissions

### Verified facts
- SEO Analyst WordPress role: **Editor**, not Administrator (`SEO-DEC-019`) — cannot
  install plugins, change settings, or flip the `hil-seo` cutover flags, which are
  Administrator-gated by design (`SEO-DEC-025`).
- Direct WordPress content editing is permitted under a firm rule (`SEO-DEC-010`,
  `SEO-DEC-009`): **modifying** an existing published post is allowed via REST API using a
  dedicated Editor Application Password; **creating** a new post is **always** saved as a
  draft — `WP_ALLOW_PUBLISH=false` is enforced in config. Analysts never publish; the Owner
  adds images, removes placeholders, reviews, schedules, and publishes.
- **Amended 2026-09-27 (`SEO-DEC-029`, decided by Cedric):** once Cedric approves a batch,
  its new articles are scheduled as WordPress `future` posts at **08:00 `Asia/Manila`** and
  verified via REST (publish date, category, SEO fields). This replaces drafts-only for
  **approved batches only** — anything not approved still defaults to draft, and the
  `SEO-DEC-006` content freeze (§12) still applies separately. First used in one-time form
  for #38–41 (posts 847–850) on 2026-09-25 with `WP_ALLOW_PUBLISH=false` left in place.
  Workflow detail: [HIL Blog Technical Specification.md](HIL%20Blog%20Technical%20Specification.md)
  → Publishing workflow.
- The Analyst (Claude, in the SEO Analyst role) never edits, deploys to, or otherwise
  touches either codebase directly through a repository (`SEO-DEC-009`) — the one
  exception is the content-operations REST API access above, which is not codebase access.

### Durable decision (this migration)
- The above permission model is **unchanged** by this consolidation. Analysts still never
  publish; `WP_ALLOW_PUBLISH=false` remains enforced and documented. *(2026-09-27: amended
  only for Owner-approved batches by `SEO-DEC-029` — see above.)*

---

## 5. Titles and meta descriptions

### Verified facts
- **Main site:** seeded `seoTitle`/`seoDescription` per property, rewritten at render time
  by `normalizePricingProse()` inside `generateMetadata` so the rendered `<meta>` always
  reflects live pricing — seeded text and rendered output can legitimately differ; diff
  against View Source, not the DB row (see
  [HIL SEO Technical Specification.md](HIL%20SEO%20Technical%20Specification.md)).
- **Blog:** title/meta description now render from the `hil-seo` plugin's meta module
  once turned on (§3), not from Yoast, for all 34 backfilled posts. Meta description
  matched Yoast exactly pre-cutover for 17/34 posts; the other 14 differ only by the
  plugin's proven length-trim behavior (not a defect) — `SEO-DEC-019`–`SEO-DEC-025` region.
- Three meta descriptions had an unsupported "1 hour from Manila" claim removed and
  replaced with approved non-numeric wording (`SEO-DEC-023`).
- **2026-12-01 (November SEO review):** the rendered property-page `<title>` (seeded
  `seoTitle` + the root layout's `" | Haven in Lipa"` suffix) could overflow 60 characters
  — live-crawl-confirmed at 89/78/77 chars for Cozy 1BR/Spacious 2BR/Mickey Sleeps 7. A new
  render-time `clampSeoTitle()` (`src/lib/seo-metadata.ts`) caps it, cutting only trailing
  detail, never the property name/"Lipa City" at the front — no `Property.seoTitle` DB
  write. See [HIL Website Technical Specification.md](HIL%20Website%20Technical%20Specification.md).
- **2026-12-01:** the wedding-guest blog post's title/H1 is 90 characters, uncaught by the
  `hil-seo` 1.1.6 suffix-drop rule (`SEO-DEC-031`) because that rule only ever drops the
  suffix — it was never designed to shorten an already-long bare title. Confirmed as
  designed, not a defect; title candidates are in the `hil-seo` 1.1.12 Deploy Note (see §9).
- **2027-01-01 (December SEO review, site item 14):** `clampSeoTitle()`'s word-boundary cut
  could still land on a dangling preposition/article/conjunction when no segment separator
  fell inside its budget — live on Mickey Sleeps 7 (`"...House in | Haven in Lipa"`). A new
  `stripDanglingTrailingWords()` pass strips one trailing stop word at a time (`in`, `with`,
  `for`, `and`, `the`, `a`, `of`, `to`, `near`) after the existing cut. Mickey Sleeps 7 now
  clamps to `"Mickey-Themed Family Staycation House"`; the other four property titles are
  unaffected (re-verified, byte-for-byte identical output). No DB write. See [HIL Website
  Technical Specification.md](HIL%20Website%20Technical%20Specification.md).
- **2027-01-01 (site item 16):** `/ambassadors`' rendered title (76 chars) and meta
  description (175) and home's meta description (169) were all over budget. Shortened to
  54/114/134 chars respectively, keywords up front, no rate/promo figures added. No DB
  write — both are hardcoded page-level `metadata` exports, not DB-seeded fields.

---

## 6. Canonicals

### Verified facts
- Root layout default: `metadata.alternates.canonical = "/"`. Explicit absolute canonicals
  (via `metadataBase`) on `/privacy`, `/terms`, `/faq`, `/about`, `/properties`, and each
  property page.
- **Known gotcha:** page-level metadata does not cascade to nested route segments without
  an intervening `layout.tsx` — bit the `/book` segment previously (fixed 2026-07-04,
  self-canonical + `noindex,follow`). Watch for this on any future nested route.
- Blog canonicals now render from `hil-seo`'s canonical module once on; parity-verified
  exact match against Yoast for all 34 posts pre-cutover.
- **2026-12-01 (November SEO review): home canonical/`og:url` now render with a trailing
  slash**, matching the sitemap's home entry (§7, fixed 2026-11-12). Root cause was
  Next.js's own metadata resolver, which collapses any root-path canonical to the bare
  origin regardless of the input string unless the project sets a site-wide
  `trailingSlash: true` (rejected as too broad — it would also rewrite every other route).
  Fixed with a manually-rendered `<link rel="canonical">`/`<meta property="og:url">` on the
  home page only (React 19 head-hoisting) — every other page's canonical is unaffected; see
  [HIL Website Technical Specification.md](HIL%20Website%20Technical%20Specification.md).

---

## 7. Robots and sitemap behavior

### Verified facts
- Main site `robots.ts` disallows `/admin` and `/api` (prefix form, fixed 2026-08-15 —
  previously trailing-slash forms left the bare `/admin` path crawlable).
- Main site sitemap (`src/app/sitemap.ts`) covers homepage, `/properties`, `/staycation`,
  active properties, `/weddings-accommodation`, `/faq`, `/about`, `/privacy`, `/terms`.
  Blog articles live on the blog's own sitemap, not this one. **2026-11-12:** the home
  entry now has a trailing slash (`https://haveninlipa.com/`), matching Google's chosen
  canonical for the page (the October SEO review flagged the mismatch as harmless but
  worth aligning).
- Blog: `hil-seo`'s sitemap module uses **WordPress core's own sitemap**
  (`/wp-sitemap.xml`), not a plugin-generated one — Yoast's sitemap is retired with a
  redirect once cutover completes (`SEO-DEC-020`). The sitemap module's noindex-exclusion
  filters are active on core's sitemap as of the last recorded status.
- Thin auto-generated archive pages (tag/author/category with no unique content) get
  `noindex, follow` (`SEO-DEC-008`) — re-verified live on all 7 flagged/flagged-again
  archives as of 2026-09-07 per `SEO_PROJECT_STATUS.md`; the remaining open item is GSC
  catching up, not a live regression, as of that status snapshot.

### Open items (not closed by this migration)
- ~~Robots.txt's `Sitemap:` line still advertises `sitemap_index.xml`~~ — **resolved 2026-09-19**: virtual robots.txt now has one `Sitemap: …/wp-sitemap.xml` line (written by WordPress core once Yoast's XML-sitemaps feature is off; the plugin's v1.1.2+ filter is only a safety net).
- 5 newly-discovered category archives pending a noindex decision as of the last recorded
  status — see archived `SEO_PROJECT_STATUS.md`.

---

## 8. Redirects and redirect verification

### Verified facts
- Redirection plugin is installed on the blog (superseding the 2026-08-15 finding that it
  was absent). Verified live 2026-09-19: two 301 rules — article #6 → `https://haveninlipa.com/staycation`
  (correct; 0 posts link to it; the post is also set `noindex` so it stays out of the sitemap) and
  `/sitemap_index.xml` → `/wp-sitemap.xml` (enabled; one hop to a 200 now that Yoast's sitemap
  feature is off — it looped while that feature was on).
- Main-site redirects follow build → repoint → redirect sequencing (`DEC-010`) —
  `/contact` → `/#contact` is a shipped example.

### Deferred / not authorized by this migration
- Adding, changing, or verifying any redirect. The article #6 301 and the Yoast-sitemap
  redirect remain **open, Owner/Analyst-executed** items (§2, §3).

### Shipped 2026-11-12 (`feature/haven-chat-batch-111226`, Cedric pre-approved)
- `haveninlipa.com/<blog-slug>` (every post slug in `blog-slugs.txt` as of 2026-11-12, 37
  posts, with or without a trailing slash) now 301s to `https://blog.haveninlipa.com/<slug>/`
  — October SEO review item #8: real visitors and old blog-internal links were landing on
  a main-site 404 (§20 below also recorded this as a known gap). `src/lib/blog-redirect-slugs.ts`
  holds the slug list; a new post requires adding its slug there. Checked against the
  app's real top-level routes so a future slug can't shadow one.

### Built 2027-01-01, `hil-seo` v1.1.13 (December SEO review, site item 15 — artifact only, not uploaded)
- The **reverse** direction of the fix above: `blog.haveninlipa.com/properties` and
  everything beneath it (e.g. `/properties/cozy-1-bedroom`) 404 on the blog — confirmed live
  via `curl` on 2027-01-01 — because the blog has no `/properties` content of its own; the
  Dec GA4 data recorded one organic session landing on exactly that 404'd path. A new
  `includes/properties-redirect.php` module in the `hil-seo` plugin 301s the request to the
  same path on `https://haveninlipa.com`, query string preserved, only once WordPress has
  already resolved the request as a 404 (so a future real `/properties`-prefixed blog post
  is never shadowed). Not a Redirection-plugin rule — those are WordPress admin state, not
  code this repo can version, same reasoning already applied to `includes/social-links.php`.
  Detail, including the `wp_safe_redirect`/`allowed_redirect_hosts` gotcha this module has to
  work around: [HIL Blog Technical Specification.md](HIL%20Blog%20Technical%20Specification.md).

---

## 9. Schema ownership

### Verified facts
- Main-site JSON-LD is owned entirely by `src/lib/property-schema.ts` and the per-page
  builders documented in
  [HIL SEO Technical Specification.md](HIL%20SEO%20Technical%20Specification.md)
  — `VacationRental`/`FAQPage`/`LocalBusiness`/`ItemList`/`Person`, deliberately no
  `Offer`/`EventVenue`/`Event` (see [DEC-008](HIL_DECISIONS.md),
  [DEC-009](HIL_DECISIONS.md)).
- `/weddings-accommodation` and `/staycation` carry `FAQPage` schema only, by durable
  decision (`DEC-008`) — no venue-implying schema, matching the page's positioning as
  accommodation for a wedding party, not a venue (`SEO-DEC-003`).
- VacationRental rich results are EAP-gated and will not render regardless of markup
  quality (`DEC-009`) — investment here targets GSC hygiene, not a rich card.
- Blog schema now renders from `hil-seo`'s schema module once on; not independently
  detailed beyond the parity-check summary in §5.
- **2026-10-16, `hil-seo` v1.1.9 — confirmed live on `blog.haveninlipa.com` as of the
  2026-11-30 session** (along with v1.1.10's Airbnb-anchor fix, §9 below originally
  recorded both as artifacts pending upload; both are now live): the Organization `sameAs`
  gains the YouTube channel
  (`youtube.com/@Haven-in-Lipa`) and corrects the TikTok entry, which was never a live
  handle (`@haven_inlipa` → `@haven.in.lipa`). A new, independent front-end module
  (`includes/social-links.php`, filter `hil_seo_fix_social_links`) also corrects three
  wrong hardcoded social hrefs in the `haveninlipa-blog` theme's CTA section and footer
  and inserts a matching YouTube icon — output-buffer based, theme files untouched. Detail:
  [HIL Blog Technical Specification.md](HIL%20Blog%20Technical%20Specification.md).
  **Known gap, not fixed by this artifact:** the main site's own `LocalBusiness` schema
  (`src/lib/local-business-schema.ts`) still carries the old TikTok URL and no YouTube
  entry — already documented there as not fully aligned with the blog's Organization
  graph (Airbnb-entry gap, `HIL_COMPLETION_LOG.md` 2026-10-10 entry); this widens that gap
  by one more field pending a separate, Owner-approved app-side change.
- **2026-11-30, `hil-seo` v1.1.11 (artifact built, `content/seo/runs/113026/`, pending
  Owner upload; Owner-approved same day, Cedric):** a new, independent front-end module
  (`includes/article-cta.php`, filter `hil_seo_article_cta`) injects a sitewide "Check
  availability" call to action — a short line plus a button — after the intro paragraph
  and again at the end of every singular, published blog post, linking to
  `https://haveninlipa.com/properties?utm_source=blog&utm_medium=cta&utm_campaign=article`.
  Render-time only via `the_content` (priority 5); no post content written to the
  database; coexists with the separate Stay Match plugin's own mid-article card without
  altering it. Not schema/structured-data — recorded here alongside the other `hil-seo`
  module entries for one place to look up the plugin's current module list. Detail:
  [HIL Blog Technical Specification.md](HIL%20Blog%20Technical%20Specification.md).
- **2026-12-01, `hil-seo` v1.1.12 (artifact built, `content/seo/runs/120126/`, pending
  Owner upload, stacked on the still-unuploaded 1.1.11; Cedric pre-approved same day):** a
  new, independent front-end module (`includes/image-alt.php`, filter
  `hil_seo_fix_image_alt`) fills in missing/empty `<img alt>` on a singular, published
  post's rendered output — see §11. Not schema/structured-data, recorded here for the same
  reason as the 1.1.11 entry above. Detail:
  [HIL Blog Technical Specification.md](HIL%20Blog%20Technical%20Specification.md).
- **2027-01-01, `hil-seo` v1.1.13 (artifact built, `content/seo/runs/010127/`, pending
  Owner upload; December SEO review, site items 13/15):** three changes, none
  schema/structured-data — recorded here for the same single-lookup reason as the entries
  above. (1) `includes/article-cta.php`'s link changes from `utm_medium=cta` to
  `utm_medium=referral` — see §13. (2) New `includes/properties-redirect.php` — see §8. (3)
  `includes/image-alt.php` also runs on the blog homepage — see §11. Detail: [HIL Blog
  Technical Specification.md](HIL%20Blog%20Technical%20Specification.md).

### Durable decision (this migration)
- Schema ownership boundaries above are **unchanged**. `content/seo/schema/` (new, empty
  at migration) is for evidence/proposals only — it must never become a competing
  implementation to `property-schema.ts` or the `hil-seo` plugin.

---

## 10. Headings and internal links

### Verified facts
- Blog internal-linking conventions are documented in `About HIL/Internal Linking Guide.md`
  (unchanged by this migration, already resident in this repository).
- Anchor-text naming drift exists on 36 repointed `/staycation` links ("vs. Airbnb"
  phrasing vs. current page copy) — flagged, low priority, not fixed as of the last
  recorded status.
- **Money-page off-topic link fixed (2026-09-27, PR against `dev`, not yet live):**
  `/weddings-accommodation` linked out to the blog's pilgrimage guide
  (`/lipa-pilgrimage-guide/`) from its churches section — a discovery-content exit on a
  booking-intent page, against the `SEO-DEC-005` pivot. Removed; the churches section now
  links `/properties`, and the page carries a primary `/properties` CTA near the top plus
  the existing `/staycation`, property-page, `/faq` and `/#contact` links. Pinned by
  `src/lib/__tests__/weddings-accommodation-page.test.ts`.
- Cross-surface link auditing gap: the `mt-maculot` dead-slug case was only caught because
  it was referenced from the *main app's* `bestForSegments` copy, not from any blog
  article — a purely blog-side audit would have missed it. Any future link audit should
  check both surfaces.

---

## 11. Image alt text and placeholder handling

### Verified facts
- Main site: `PropertyGallery` accepts optional `imageAlts[]`, falling back to a
  descriptive pattern when not seeded.
- Migrated `content/seo/drafts/Featured Images/` holds pending featured images for
  draft/queued blog articles — **not yet placed** in any WordPress post as of migration.
  Placeholder removal and final image placement remain Owner actions per this project's
  standing rule (analysts draft, Owner adds images and publishes).
- **2026-12-01 (November SEO review):** blog post images (17–21 per post) rendered with no
  `alt` attribute at all — theme-side, not fixable by editing the theme's source (not in
  this repo). `hil-seo` 1.1.12's `includes/image-alt.php` (§9) fills them in at render
  time: attachment alt meta → post title + numbered descriptor → cleaned filename, never
  overwriting a non-empty existing `alt`; decorative images (`role="presentation"`/
  `aria-hidden="true"`) get an explicit `alt=""`. Artifact-only as of this entry, pending
  Owner upload.
- **2027-01-01 (December SEO review, site item 15):** the blog homepage's own featured
  image still rendered `alt=""` — confirmed via `curl` (the top post's 1200×680 "featured"
  image, `class="...wp-post-image"`, no `wp-image-<ID>` class) — because `image-alt.php`
  was scoped to `is_singular('post')` only, by design, in 1.1.12. `hil-seo` 1.1.13
  (artifact only, not uploaded) widens the guard to also run on `is_home()`. No queried
  object exists there, so every homepage image resolves via attachment alt meta or a
  cleaned-up filename — the same existing priority chain minus the title-fallback step,
  not new logic. Singular-post behavior is unchanged. See [HIL Blog Technical
  Specification.md](HIL%20Blog%20Technical%20Specification.md).

### Shipped 2026-11-12 (`feature/haven-chat-batch-111226`, October SEO review items #9–10)
- The fallback alt pattern is now `"{basePropertyName} vacation rental in {city} — photo
  {i+1} of {n}"` (`src/lib/property-name.ts`'s `basePropertyName()`/`cityFromLocation()`)
  — built from the listing's base name with the Airbnb-style `|`/`•` suffix stripped,
  never the raw `Property.name`. The thumbnail strip and lightbox thumbnail strip (the
  bulk of the review's "62/75"/"80/93 missing alt" counts — they previously hard-coded
  `alt=""`) now get this same generated alt rather than none. An explicit `imageAlts[i]`
  entry still always wins.
- Property page `<h1>`s changed from the raw Airbnb-style listing title to
  `"{basePropertyName} in {city}"` (e.g. "Spacious 2BR Haven in Lipa City") — the original
  title is kept as a subtitle directly under the H1, not dropped from the page.

---

## 12. Booking-intent SEO

### Verified facts
- Strategy pivot from discovery-volume content to high-intent money pages
  (`SEO-DEC-005`), operationalized as a standing "where to eat → where to stay" content
  lens (`SEO-DEC-011`).
- Keyword-to-URL mapping rule for transactional/Mickey-adjacent terms: configuration-rental
  queries map to the relevant booking/property page; branded/franchise-adjacent terms map
  to the launch content hub, not a property page directly (`SEO-DEC-012`).
- Content freeze on new articles (#30+) takes effect 2026-09-15 (`SEO-DEC-006`) —
  measurement window, not a new gate, timed to read whether main-domain click share (1.9%
  at last recorded status) and the #1 refresh moved.
  - *Expanded 2026-09-27:* the window measures whether the August 2026 booking-intent
    changes raise main-site click share (1.9% baseline). Edits to existing posts and to
    already-scheduled posts are not blocked. Articles #38–41 (posts 847–850) were a
    one-time Owner authorisation and did **not** lift the freeze. Status **Active**, no end
    date: Cedric decides at the early-October 2026 re-baseline, after GSC monitoring ends
    2026-10-03 (`SEO-DEC-027`).

- **`/weddings-accommodation` rework for venue/destination intent (2026-09-27,
  `SEO-DEC-030`) — branch `seo/weddings-accommodation-rework`, PR against `dev`; not
  merged, not deployed.** Target queries and baseline (GSC, Aug 28–Sep 24 2026, from the
  HIL PM's 2026-09-27 review): the page — **324 impressions, avg position 19.8, 1 click**;
  `wedding destination in lipa` 175 impr, pos 18.1 (147 on this page at ~p20; the
  romantic-getaway blog post also ranks ~p21); `wedding venue in lipa` 96 impr, pos 15.8
  (93 on this page at ~p16); `intimate wedding venue lipa` 55 impr, pos 35. New title
  `Lipa Wedding Destination Homes, Sleeps {range}` (DB range; ≤ 60 chars rendered), new
  meta description saying "we're not the venue", H1/H2s restructured around Lipa as a
  wedding destination → churches/venues → where the party stays → cost → booking → FAQ;
  FAQ 7 → 9 (JSON-LD from the same array, still `FAQPage` only). Implementation detail:
  [HIL SEO Technical Specification.md](HIL%20SEO%20Technical%20Specification.md) →
  `/weddings-accommodation` → SEO rework. **Re-measure ~4 weeks after the production
  deploy** against this baseline (note the deploy date when it happens; do not compare
  against the pre-deploy window).
  - *Drive-time fact-check resolved 2026-09-27 (Owner):* from Bella Vita, SM City Lipa is
    about 7 km / 20 minutes by car and Casa Marikit about 10 km / 30 minutes; times vary
    with traffic. Applied on the same branch to the weddings table/FAQ ("about" + traffic
    caveat), `src/lib/faqs.ts` (`/faq` `FAQPage` JSON-LD) and the property seed-source
    text. Not yet on production; the property pages' DB text and any published blog post
    repeating an older figure (e.g. article #22's "Casa Marikit 10 to 15 minutes", article
    #11's "5-minute drive" to SM Lipa) need separate Owner-side fixes.
  - *Follow-up refresh (2026-12-01, November SEO review):* GSC showed the page's average
    position slipping (11.9 → 15.7) despite the above rework at ~230 impressions/position
    ~10 for `wedding destination in lipa`. Copy naturally works the exact phrase "wedding
    destination in Lipa" into the meta description, intro paragraph, eyebrow label, and the
    first subheading, and adds 2 FAQ entries (out-of-town guest travel distance;
    non-wedding bookings welcome) — same `FAQPage`-only schema, same positioning rule (not
    a venue), still no rates/Wi-Fi/Airbnb. Still on `content/seo-nov-review-site-120126`,
    not merged, not deployed.

---

## 13. Blog → property → booking measurement

### Verified facts
- `GET /api/properties.json` (main site, added 2026-08-15) is the only sanctioned feed the
  blog reads from — cached, 1h `s-maxage`, `robots`-disallowed but consumed server-side
  (WordPress doesn't consult robots.txt for this).
- Stay Match plugin (blog-side, live since 2026-08-26) consumes that feed to recommend a
  specific property inline in enrolled articles, replacing a static CTA. Enrollment is
  explicit per-post (`_hil_stay_intent` meta field) — empty means unenrolled, page renders
  as before. Currently enrolled: article #27 only; #28/#29 deliberately left unenrolled
  (multi-audience hub articles).
- Funnel: `stay_match_view` → `stay_match_click` (destination: property|book) →
  `stay_match_arrival` (main site, from plugin v1.0.2 — see below) →
  `check_availability` → `/book` page view → `add_payment_info` → `booking_confirmed` (main
  site; `add_payment_info` added 2026-09-28, funnel step only — DEC-022. `book_click` also fires
  on the payment screen's "I've Paid" button, so it is not a funnel-entry step). `booking_confirmed`
  carries `value`/`currency`/`transaction_id`/`property` (Listing dimension), so revenue
  attributes per property landing page.

### `stay_match_click` records 0 — finding (2026-09-27)
GA4 facts (HIL PM review, Aug 20–Sep 27; this repo has no GA access): `stay_match_view`
26 events Sep 3–26, of which ~11 are on pagePath `/` from one user; real article views
after Sep 3 ≈ 15 by ≈ 14 users. `stay_match_click` fired only on 2026-08-27 (8 events,
1 user, pagePath `/` — the debugging session).
- **Proven:** the click event *can* fire (Aug 27). The live v1.0.1 widget and footer
  script match the source; gtag is a plain theme-head snippet with no LiteSpeed JS delay.
  Code review of v1.0.1 found **no defect that would suppress clicks for real readers**:
  the `event_callback` + 500 ms fallback is gtag's documented exit-tracking pattern.
  Minor robustness gaps only (a text-node `e.target` would throw on `closest()`;
  non-primary/modified clicks and `defaultPrevented` weren't handled) — fixed in v1.0.2.
- **Inferred, not proven:** the pagePath-`/` views and clicks are editor **previews**.
  Unpublished/scheduled posts render at `/?p=<id>[&preview=true]`, where
  `is_singular('post')` is true, and GA4's `pagePath` drops the query string, so they report
  as `/`. Check: the `page_location` dimension (full URL) for those events should show
  `?p=`/`preview=true`. v1.0.2 tags such views (and logged-in editors) `traffic_type:
  internal` + `debug_mode`.
- **Inferred:** with ~14 real viewers, 0 clicks is statistically unremarkable (e.g. at a
  5–7% card CTR the chance of zero clicks is roughly 35–50%). **Root cause of "0" = small
  real sample plus a measurement that can't be verified**, because it depends entirely on
  a beacon leaving the blog page as it unloads; referrers are origin-only and the same
  posts have plain in-article links to the same properties.
- **Fix (in this repo):** landing-side `stay_match_arrival` on the main site, fed by
  non-UTM `?hil_sm=&hil_sm_post=` params that plugin v1.0.2 appends; the main site strips
  them on arrival. Property pages have absolute self-canonicals; robots/sitemap unaffected.
  Plugin v1.0.2 is an artifact at `content/seo/runs/092726/` — **Owner uploads it to
  WordPress**; the main-site side is harmless without it.

### Open items
- Owner: deploy Stay Match v1.0.2 (`content/seo/runs/092726/Stay_Match_v1.0.2_Deploy_Note.md`).
  From then, read Stay Match performance as `stay_match_arrival` ÷ `stay_match_view` (real,
  non-internal views only); keep `stay_match_click` as a secondary signal.
- Optional one-off check in GA4: `page_location` of the pagePath-`/` `stay_match_*` events.
- Confidence-gate thresholds (≥0.7/≥0.4) are an untuned first pass, expected to be retuned
  after ~1 month of click-by-confidence-band data — not due until after #28/#29 accrue data.

---

## 14. GA4, Clarity, GTM, and `stay_match_click`

### Verified facts
- GA4 collected **nothing** before 2026-08-09 due to a CSP `connect-src` gap
  (`next.config.ts` allowed only one of GA4's four hosts). **Any GA4 figure predating the
  2026-08-09 deploy is void** — treat post-deploy data as a fresh baseline.
- GSC was unaffected by the CSP gap (server-side collection).
- `booking_confirmed` and `generate_lead` exist as GA4 events but were not yet confirmed
  marked as GA4 "key events," and the Developer-Traffic filter was not yet confirmed
  Active, as of the last recorded Product Owner Watch Items list. The 2026-09-27 PM review
  confirmed the Developer-Traffic filter is **not active** and `generate_lead` is **not**
  a key event.
- 2026-09-27 PM review: 52 "Organic Search" sessions Sep 3–26 landed on `/admin/*` or
  `/pay/*` (the owner reaching admin via Google), 7 sessions came from `dev.haveninlipa.com`
  and a local machine hostname, and the 4 `booking_confirmed` of 2026-08-09 were test
  bookings from `dev.` and the local machine — test and real bookings were
  indistinguishable in GA4.
- **Main-site gate, [DEC-021](HIL_DECISIONS.md) (2026-09-27, PR against `dev`, not yet
  deployed):** GA4 loads and sends only on `haveninlipa.com`/`www.` (runtime hostname
  allowlist, not a preview build), never on `/admin/*`, including after SPA navigation
  (`ga-disable-G-2SV2PXYB7T`). Devices that open the signed-in admin panel carry
  `traffic_type: internal`. `/pay/[token]` stays tracked with the token redacted. Explicit
  DebugView opt-in: `?ga_debug=1`. Implementation: Website spec → GA4 Analytics Events.
  Data from before the deploy still contains admin/dev/test traffic — filter by hostname
  and page path when reading Aug 9 – deploy date.
- GA4 collection on the apex domain (`haveninlipa.com`, not `dev.`) has **only ever been
  confirmed on `dev.haveninlipa.com`** as of the last recorded status — not independently
  re-verified by this migration.
- Blog-side `gtag` uses the same Measurement ID (`G-2SV2PXYB7T`) as the main site, via Site
  Kit. *(Corrected 2026-09-27, see Blog spec: it is a plain theme-head snippet, not Site
  Kit — kept here as historical text, not re-asserted.)*
- No mention of Clarity or GTM was found anywhere in HIL's existing documentation as of
  this migration — **flagged as an open question**, not a verified fact, unlike the task
  mandate's framing.

### Cross-domain linker and two November attribution findings (2026-12-01, November SEO review)
- **Cross-domain linker, [DEC-041](HIL_DECISIONS.md):** with no `linker` config on either
  domain's `gtag('config', …)` call, a reader following a blog CTA link to `haveninlipa.com`
  started a new GA4 client/session there, crediting any resulting booking to `(direct)`
  instead of the blog. The main site's `buildGtagConfig()` now always carries
  `linker: { domains: ["haveninlipa.com", "blog.haveninlipa.com"] }`. **The blog's half is
  a WordPress theme-head edit (or the GA4 Admin "Configure your domains" cross-domain
  setting, which needs no code at all) — an Owner/GA4-Admin task, not a `hil-seo` plugin
  change** (grepped the plugin source: it does not inject the GA4 tag). Implementation:
  [HIL Website Technical Specification.md](HIL%20Website%20Technical%20Specification.md).
- **31 November sessions, `launcher` / `(not set)` (Unassigned channel), landing on `/`:**
  grepped the whole repo (`src`, `public` incl. `haven-embed.js`, `docs`, `scripts`,
  `content/seo/`) for `utm_source=launcher` — **zero matches.** The string `"launcher"`
  that *does* exist in this repo (`ChatWidget.tsx`'s `OpenSource` type, used only as an
  internal `haven_ai_open` event parameter) is unrelated — it never becomes a URL query
  param, and `public/haven-embed.js`'s iframe URL carries no query string at all. This
  traffic is not generated anywhere in this codebase; most likely an external source (a
  link-in-bio tool, an SMS/social-bio link, or a third-party embed/launcher widget
  elsewhere). Flagged for the Owner to check; a GA4 Admin custom channel-group rule
  (Session source exactly matches `launcher` → a named channel) is the safe, code-free
  fallback if the external source can't be found or fixed — see the session report for the
  exact steps.
- **25 November organic-search sessions on the blog landing with `(not set)`:** the blog's
  GA4 tag injection point is the WordPress theme head, outside this repo — there is no
  plugin or app code to grep for a defect here. Needs a live GA4 DebugView/Explore session
  this task couldn't perform; flagged for the Owner. See
  [HIL Blog Technical Specification.md](HIL%20Blog%20Technical%20Specification.md) → GA4
  cross-domain attribution.

### December follow-up: linker still one-sided, campaign-tag standardization (2027-01-01, December SEO review, site items 12/13)
- **The DEC-041 cross-domain linker is still not effectively working**, confirmed by
  `curl`-fetching both sites' live HTML on 2027-01-01: `blog.haveninlipa.com`'s `gtag`
  snippet is `gtag('config', 'G-2SV2PXYB7T');` with **no `linker` config at all** — the
  main site's half (merged Dec 1) only decorates the main site's own outbound links *to*
  the blog domain; it cannot make the blog decorate its links *to* the main site, and
  Google's own cross-domain-linking guidance is that **both** domains need the other
  listed to work reliably in both directions. This is the most likely cause of two
  December findings in one step: (a) **zero December sessions landing on any
  `blog.haveninlipa.com` page recorded a `booking_confirmed` or `check_availability`**
  (review §2/§7) even though the blog brings most organic traffic — without the blog's
  half of the linker, a blog→main click starts a brand-new GA4 client/session on the main
  site, so any later conversion is credited to *that* new session's own landing page
  (usually `/properties` or similar), never back to the original blog article; and (b) the
  blog's `(not set)` organic-landing-page count, while down (25 → 13), is a **different,
  unrelated** issue — the snippet calls `gtag('config', …)` with no explicit
  `page_location`, which should default reliably to `document.location.href`, so this one
  still needs a live GA4 DebugView/Explore session to diagnose (unchanged from the
  November finding — no repo-side cause found). **Needs Cedric, no code fix available in
  this repo:** add `linker: { domains: ['haveninlipa.com', 'blog.haveninlipa.com'] }` to
  the *blog's* `gtag('config', …)` call (the WordPress theme head — see [HIL Blog Technical
  Specification.md](HIL%20Blog%20Technical%20Specification.md)), or use GA4 Admin →
  Data Streams → the blog stream → "Configure domains," which needs no code. Per
  `GA4_MP_ENABLED`/env constraints on this task, no server-side Measurement Protocol
  fallback was enabled or considered.
- **`utm_source=launcher` (6 December sessions, down from 31) and `utm_source=greeting` (2
  sessions, 1 booking) are still not generated anywhere in this repo** — re-ran the same
  whole-repo grep as the November finding (`src`, `public` incl. `haven-embed.js`, `docs`,
  `scripts`, `content/seo/`) for both literal strings: zero matches for either as a URL
  query parameter. `"greeting"` *does* exist in this repo — `ChatWidget.tsx`'s `OpenSource`
  type and `haven_ai_open`'s `source: "greeting"` event parameter, fired when the chat's
  arrival greeting pop-up is opened — but, same as `"launcher"`, it is only ever a custom
  GA4 **event parameter** value, never written into a URL or assigned to `utm_source`; GA4
  does not treat a custom event parameter named `source` as a session-source override
  (confirmed against GA4's public reserved-parameter documentation before ruling this out —
  `source`/`medium`/`campaign` are not on that list). Both remain most likely external
  (a link-in-bio/SMS-bio link, a Messenger "greeting" screen or similar chat-launcher
  referral flow, or another third-party embed) — flagged for the Owner, same fallback as
  November: a GA4 Admin custom channel-group rule naming each exact session-source value.
- **`utm_source=blog&utm_medium=cta` (3 December sessions, all "Unassigned") is generated
  in this repo** — `content/seo/runs/120126/hil-seo-plugin/includes/article-cta.php`'s
  sitewide "Check availability" CTA (built 2026-11-30, `SEO-DEC`-adjacent decision DEC-040,
  not yet confirmed live on WordPress as of this review). `cta` is not a medium GA4's
  default channel grouping recognizes, so every session through this link reports
  "Unassigned" instead of a named channel. `hil-seo` v1.1.13 (artifact only, not uploaded)
  changes it to `utm_medium=referral` — GA4's own reserved medium for the "Referral"
  channel, and an accurate description of a cross-site click. **Effect on GA4 reporting:**
  forward-only — sessions already recorded under `blog/cta` keep reporting "Unassigned" in
  historical data; only sessions from pages served after this plugin upload report under
  "Referral." No change was made to `src/lib/haven/chat-link.ts`'s own
  `utm_source=blog&utm_medium=haven_chat` tagging (the Haven "Ask on site" blog-embed
  link) — `haven_chat` is not a GA4-recognized medium either (also reports "Unassigned"),
  but it was not named in this review's findings and Haven chat code/links were
  deliberately not touched this session; flagged here only so a future review doesn't
  treat it as newly discovered.

### Open questions
- Is Clarity or GTM actually deployed anywhere on HIL? Not found in `About HIL/` or the
  migrated SEO artifacts. Confirm with the Owner before assuming either exists.
- Confirm GA4 events in DebugView (use `?ga_debug=1` once DEC-021 is live); mark
  `booking_confirmed` + `generate_lead` as key events (**done** — both report
  `isKeyEvent = true` in GA4, checked 2026-10-04); verify apex-domain collection —
  Owner GA4-UI step, still open. (The **Internal Traffic** and **Developer-Traffic**
  data filters are **Active** — Owner-confirmed 2026-10-04; closed.) Note `dev.haveninlipa.com` no longer sends anything after DEC-021, so
  "collection verified on dev" can no longer be re-checked there without `?ga_debug=1`.

---

## 15. GSC resubmission and verification

### Verified facts
- 2026-05-08 GSC baseline: 2 clicks / 66 impressions / 3% CTR / 8.5 avg position — the
  reference point for all subsequent diffs.
- Standing post-deploy verification cadence: URL Inspection + Request Indexing for new/
  changed URLs; 30/90-day GSC re-pulls diffed against baseline.
- ~~GSC resubmission (post-`hil-seo`-cutover) is queued behind steps 1–3 of the Yoast
  closeout sequence (§3) — **not yet performed**.~~ *Superseded — per
  [HIL_PROJECT_STATUS.md](HIL_PROJECT_STATUS.md) (last updated 2026-09-27):* the cutover
  sequence is done and `wp-sitemap.xml` is in GSC — the first read said "Couldn't fetch"
  while stale caches served a redirect. **Still open (Owner):** confirm GSC shows the new
  sitemap as **Success** and remove the old `sitemap_index.xml` entry; **SEO Analyst:** one
  crawl cycle with no Coverage regression. Monitoring runs through **2026-10-03**; the
  Active Gate closes when both are true.
- GSC/GA4 read-only access for the analytics service account was granted and confirmed
  working on 2026-09-27 (per `HIL_PROJECT_STATUS.md` / `HIL_COMPLETION_LOG.md`).
- **Owner, after the `/weddings-accommodation` rework reaches production (§12):** URL
  Inspection + Request Indexing for `https://haveninlipa.com/weddings-accommodation`. Not
  yet due — the change is a PR against `dev`, not merged or deployed.
- Redundant `www.haveninlipa.com/sitemap.xml` GSC submission flagged for removal, not yet
  actioned as of the last recorded Product Owner Watch Items list.

---

## 16. GBP and local SEO boundaries

### Verified facts
- GBP data pulls (numbers for the KPI dashboard) are an Owner action, historically
  supplied manually and sometimes delayed (e.g., August GBP numbers still blank as of the
  last recorded status).
- No GBP-side implementation work (listing edits, review responses, Q&A) is documented
  anywhere in HIL's existing record — this appears to be entirely an Owner-manual
  workstream, not something this codebase or plugin touches.

### Open questions
- Confirm whether GBP management is fully Owner-manual or partially tool-assisted; not
  established either way in existing documentation.

---

## 17. Performance, mobile, and accessibility

### Verified facts
- A mobile sticky booking bar (fixed-position overlay) shipped 2026-08-08 — flagged for a
  CLS re-check on the next PSI pull, not yet confirmed done.
- Manual browser verification of `/faq` (visual readability, horizontal-scroll, keyboard
  focus-visible styling, chatbot FAB obstruction on small viewports, console errors)
  remains open as of the last recorded status — verified only via HTTP/JSON-LD, not in an
  actual browser.
- A React hydration error (#418) on `/properties/spacious-2-bedroom/book`, surfaced
  2026-08-26 during Stay Match debugging, was not yet investigated as of the last recorded
  status.

### Deferred / not authorized by this migration
- Investigating or fixing either open item above.

---

## 18. Compliance-sensitive wording

### Verified facts (durable decisions, `SEO-DEC-013`–`SEO-DEC-018`, folded into `HIL_DECISIONS.md`)
- Guest-facing card payments say "Credit/Debit Card," never "Stripe."
- No public security-deposit or ID/KYC questions until a formal policy exists.
- Public FAQ/Quick Reply must never publish arrival procedures, lockbox/access
  instructions, door/gate codes, or Wi-Fi credentials.
- The "free rebooking 14+ days out" offer is removed from all guest-facing content, with
  no replacement wording promising case-by-case rebooking.
- B34 check-in 2:00 PM / B38 check-in 3:00 PM / checkout 12:00 PM noon are the only
  correct figures; B34 Cozy 1-Bedroom capacity is 5 guests.

### Durable decision (this migration)
- All of the above remain in force, unchanged, and are now discoverable from
  `HIL_DECISIONS.md`'s "Migrated SEO Decisions" section as well as the original archived
  source.

---

## 19. Testing, approval, rollback, and production-release gates

### Verified facts
- Production releases follow: local development → GitHub feature branch → PR → merge to
  `main` → Vercel auto-deploy. **A merge to `main` is not a deploy** — verify the live URL
  and the Vercel deployments API independently ([DEC-006](HIL_DECISIONS.md)).
- CI (`Lint`, `Type Check`, `Unit Tests`, `Build`) runs on every PR as of the 2026-09-07
  repair (PR #18) — confirmed green on that PR, both push- and PR-triggered.
- `main` has **no branch protection or rulesets** as of the last recorded status — a
  regression could merge without any check passing until the Owner adds one. **Not
  resolved by this migration.**
- Blog-side rollback: the `hil-seo` plugin's Administrator screen includes an Emergency
  Rollback control, and the robots.txt fix auto-reverts if its module is disabled or
  rollback is used.
- `WP_ALLOW_PUBLISH=false` remains enforced — analysts cannot publish under any
  circumstance this spec is aware of.

### Approval gates currently open
1. `hil-seo`/Yoast cutover — **executed 2026-09-19 (`SEO-DEC-026`); gate stays open only for
   GSC "Success" on the new sitemap and one clean crawl cycle**, after which Yoast deletion may be
   considered (see §3 deferred list).
2. Article #6 WordPress-side repoint + 301 (§2, §8).
3. `stay_match_click` diagnosis (§13, §14).
4. `main` branch protection (this section).

**Closed since the initial version of this document:** the Airbnb sibling cross-link
unlink — flagged in §20 below as a discrepancy against the migration mandate's premise,
then confirmed complete by the Owner the same day (2026-09-17). Not closed by this
migration or by this document; closed by Owner action, recorded here for reference.

### Deferred / not authorized by this migration
Everything in this section beyond documenting current state. No implementation, no
Yoast change, no cache purge, no publishing, no production change.

---

## 20. Reconciliation notes — discrepancies found during this migration

**The consolidation mandate stated "the Airbnb sibling cross-link risk is closed" — flagged, then confirmed, not relitigated.**
At the time this document was first written, HIL's own current-status document
(`About HIL/HIL_PROJECT_STATUS.md`, then last updated 2026-09-07) listed it as the
**single Active Gate**, open since 2026-08-08, with no recorded closure. This
specification initially followed the verified current document over the mandate's
premise, treating the item as open — consistent with the rule not to convert open items
into completed work by virtue of documentation consolidation alone. **The Owner
subsequently confirmed, the same day (2026-09-17), that the unlink is in fact complete.**
`HIL_PROJECT_STATUS.md`'s Active Gate is now closed accordingly (see its Recently
Completed). This is now a settled fact, not an open discrepancy — do not relitigate it in
a future session absent new contrary evidence.

**The PinasBNB customer-zero / `haven-in-lipa.pinasbnb.pro` relationship (§1) — flagged, then confirmed.**
Not found in HIL's own prior documentation at migration time; the Owner confirmed both
the customer-zero/living-demo framing and the comparison-app boundary the same day —
recorded as [DEC-019](HIL_DECISIONS.md). Also now settled, not open.

No other discrepancy of this kind was found between the mandate and HIL's existing record,
though §14 and §16 above still flag facts asserted by the mandate (Clarity/GTM presence;
GBP management workflow) that remain unconfirmed as of this writing.
