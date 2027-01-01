# Haven in Lipa — Blog Technical Specification

> **Last updated:** 2027-01-01 (December SEO review, site items 12/13/15 — `hil-seo` v1.1.13
artifact built: `includes/article-cta.php`'s CTA medium changes `cta` → `referral`; a new
`includes/properties-redirect.php` 301s `blog.haveninlipa.com/properties/*` to the same path on
`haveninlipa.com`; `includes/image-alt.php` now also runs on the blog homepage — see "`hil-seo`
1.1.13" below, artifact in `content/seo/runs/010127/`, pending Owner upload. Live-`curl`-confirmed
the blog's `gtag` snippet still carries no `linker` config, so the DEC-041 cross-domain linker
remains one-sided — see "December follow-up" under GA4 cross-domain attribution below.
Re-confirmed `utm_source=launcher`/`utm_source=greeting` are still not generated anywhere in this
repo (see [HIL_SEO_SPECIFICATION.md](HIL_SEO_SPECIFICATION.md) §14 for the full reasoning).) Prior:
2026-12-26 (Stay Match v1.0.4 artifact built — nightly prices removed from
all tiers per Owner decision; see "Stay Match" below; artifact in `content/seo/runs/122626/`,
pending Owner upload.) Prior: 2026-12-01 (`hil-seo` 1.1.12 artifact built, Cedric pre-approved same day — new `includes/image-alt.php` module fills in missing/empty `<img alt>` on singular published posts; see "`hil-seo` 1.1.12" below; artifact in `content/seo/runs/120126/`, stacked on the still-unuploaded 1.1.11, pending Owner upload in order. Also this session: confirmed the wedding-guest post's 90-character title is the existing 1.1.6 `hil_seo_fit_title()` rule working as designed (`SEO-DEC-031` already predicted this — "post titles still over 60 characters on their own are an editorial follow-up") rather than a defect; 3 title candidates in the 1.1.12 Deploy Note. Investigated the blog's 25 November GA4 sessions landing with `(not set)` as the landing page — the blog's `gtag('config', …)` call is a plain theme-head snippet (confirmed below under GA4/Site Kit), outside this repo, so no code fix exists here; needs a live DebugView/GA4 Explore check, flagged for the Owner. **No `php` CLI was available this session** — `php -l` and the new `tests/test-image-alt.php` were hand-traced, not executed, same limitation as 1.1.11.) Prior: 2026-11-30 (`hil-seo` 1.1.11 artifact built, Owner-approved same day (Cedric) — new `includes/article-cta.php` module injects a sitewide "Check availability" call to action after the intro paragraph and again at the end of every published blog article, linking to `https://haveninlipa.com/properties?utm_source=blog&utm_medium=cta&utm_campaign=article`; see "`hil-seo` 1.1.11" below; artifact in `content/seo/runs/113026/`, pending Owner upload. **`hil-seo` 1.1.10 is confirmed live** on `blog.haveninlipa.com` as of this session (Organization `sameAs` includes YouTube and the corrected TikTok URL; YouTube icons sit next to TikTok; the theme's Airbnb anchors rewrite to `https://haveninlipa.com/properties`) — this upload goes 1.1.10 → 1.1.11, not from 1.1.8. Prior: 2026-10-22 (`hil-seo` 1.1.10 artifact built, [DEC-030](HIL_DECISIONS.md) — `includes/social-links.php` now also repoints the theme's broken Airbnb anchor (`https://airbnb.com/h/haveninlipa`, confirmed to redirect to Airbnb's generic `/s/homes` search page) to `https://haveninlipa.com/properties`, same scheme/`www`-tolerant rewrite pattern as the existing Instagram/TikTok/Facebook corrections; see "`hil-seo` 1.1.7 / 1.1.8 / 1.1.9 / 1.1.10" below. The live site was still on 1.1.8 at the time — 1.1.9 was built but never uploaded, so 1.1.10 carried 1.1.9's changes forward and that upload went straight from 1.1.8 to 1.1.10; both are now live, per the 2026-11-30 confirmation above). Prior: 2026-10-16 (`hil-seo` 1.1.9 artifact built — Organization schema `sameAs` gains YouTube and corrects the TikTok handle; new `includes/social-links.php` module fixes the theme's hardcoded Facebook/Instagram/TikTok hrefs and adds a YouTube icon — see "`hil-seo` 1.1.7 / 1.1.8 / 1.1.9 / 1.1.10" below; artifact pending Owner upload). Prior: 2026-10-04, latest (Stay Match enrolled on the 12 high-traffic posts). Earlier 2026-10-04, later (Stay Match v1.0.2 confirmed live; coverage finding — the block is absent from the high-traffic posts). Earlier 2026-10-04 (`hil-seo` 1.1.7 blog-homepage description setting, live; 1.1.8 Facebook `sameAs` artifact, pending upload — see the `hil-seo` notes under Front-end performance and title length). Prior: 2026-09-30 (added [Front-end performance and title length](#front-end-performance-and-title-length-2026-09-30): `hil-seo` 1.1.6 title rule, HIL Performance plugin 1.0.2, LiteSpeed/EWWW settings; blog post PageSpeed mobile 65 → 89). Prior: 2026-09-27 evening (Stay Match: `stay_match_click` finding and the v1.0.2 artifact pending WordPress deploy). Earlier 2026-09-27: (Yoast-era wording marked superseded — `hil-seo` v1.1.5 is the sole SEO output since 2026-09-19; added [Publishing workflow — Owner-approved batches](#publishing-workflow--owner-approved-batches-seo-dec-029-2026-09-27)). Prior: 2026-08-26
>
> This spec covers the WordPress blog at `blog.haveninlipa.com` and how the main rental app integrates with it. Core app infrastructure lives in [HIL Website Technical Specification](HIL%20Website%20Technical%20Specification.md); SEO / structured data lives in [HIL SEO Technical Specification](HIL%20SEO%20Technical%20Specification.md).
>
> **Change history** for every commit (with Type) lives in [HIL Commits](HIL%20Commits.md).
>
> **This spec describes how the blog integration currently works.** For current status (e.g. the open `stay_match_click` diagnostic), see [HIL_PROJECT_STATUS.md](HIL_PROJECT_STATUS.md). For why the two sites integrate only through public REST APIs, see [HIL_DECISIONS.md](HIL_DECISIONS.md).

## Hosting

`blog.haveninlipa.com` is a **separate WordPress site on Hostinger** (not in this repo). It is hosted alongside the MySQL database and the `haveninlipa.com` domain on Hostinger. The main rental app (on Vercel) reads from the blog's public REST API only — there is no shared database or deploy between the two.

~~The blog runs **Yoast SEO**; its articles are published with their own Yoast `sitemap_index.xml` (separate from the rental app's `sitemap.ts`).~~

**Superseded 2026-09-19 (SEO-DEC-026 / SEO-DEC-027):** the custom **`hil-seo` plugin (v1.1.5)** is the sole SEO output on `blog.haveninlipa.com`. **Yoast SEO is deactivated but kept installed** for rollback (deletion needs separate Owner approval). The blog sitemap is WordPress core's **`/wp-sitemap.xml`** (`/sitemap_index.xml` 301s to it; the virtual robots.txt carries one `Sitemap: …/wp-sitemap.xml` line). Still separate from the rental app's `sitemap.ts`. Governance detail: `docs/HIL_SEO_SPECIFICATION.md` §3.

---

## Theme (`haveninlipa-blog`)

- **Theme:** custom `haveninlipa-blog`, "HavenInLipa Blog" v1.0.0 (Author: HavenInLipa), not GeneratePress or any third-party parent theme. There is no GeneratePress anywhere on the live site: `/wp-content/themes/generatepress/` returns 404, and homepage, post, 404, `/wp-json` and theme `style.css` were all checked on 2026-09-29.
- **Source:** not in this repo. The only copy is Dropbox `/VSCode/old/wordpress-themes/haveninlipa-blog/` (+ `haveninlipa-blog.zip`, dated 2026-04-07). `style.css` and `assets/css/main.css` are byte-identical to live.
- **Drift:** live `footer.php` has been edited in WP since then. The Quick Links fallback now has /properties, /#why and FAQ, and the legal links are hardcoded to `https://haveninlipa.com/privacy` and `/terms`; the Dropbox source still uses `get_privacy_policy_url()` / `home_url('/terms')`. **Reinstalling the Dropbox zip would revert those edits.** Change the theme with small edits to the live files in Appearance → Theme File Editor, or first export the live theme and make that the new source.
- **Footer:** `footer.php` is hardcoded: brand column, Quick Links (fallback array unless a `footer-1` menu is assigned), a Contact column from the `footer-col-3` widget area (a Block widget live), and `.footer-bottom` with the copyright `<p>` and `.footer-bottom__links` nav. Styles are in `assets/css/main.css` (`.footer-bottom` ~line 945; mobile stacks and centres it at ≤768px).
- **Footer credit (DEC-025, copied from the live tribemedspa.com footer):**
  - `footer.php`: `<br><a class="footer-credit" href="https://netcoresolutions.com">Powered by NetCoreSolutions.com</a>` inside the `.footer-bottom` copyright `<p>`.
  - `main.css`, after `.footer-bottom__links`: `.footer-bottom { font-size: 0.875rem }`; `a.footer-credit` in `rgba(255,255,255,0.5)` with no underline; on hover/focus-visible `var(--color-primary-light)` plus underline.
  - Mobile stacking/centring at ≤768px already exists.
  - `Version: 1.0.1`.
  - Prepared 2026-09-29 for the Chief of Staff (Theme File Editor edits, or the optional 1.0.1 zip after comparing with live). **Applied 2026-10-06.** Applied on the live blog 2026-10-06 by direct edit of the live theme files over SSH: `footer.php` credit line, `main.css` (0.875rem + `a.footer-credit` rules), `style.css` Version 1.0.1. A pre-change backup of the three files (with checksums) is kept on the hosting account outside the web root; location is in the Owner's notes, not this repo. `php -l` clean; LiteSpeed purged and object cache flushed; verified over HTTP on the blog home, a post and the 404 page (one credit link each, no GeneratePress, new CSS served). Not visually checked in a browser; Hostinger CDN not separately flushed.

## Blog Integration (WordPress)

The blog at `blog.haveninlipa.com` is a separate WordPress site on Hostinger (not in this repo). The main rental app reads from its public REST API for the dynamic footer.

**Required WP-side plugin: `hil-expose-focuskw`** — single-file plugin that registers `_yoast_wpseo_focuskw` post meta as `show_in_rest: true`. Without it, `meta._yoast_wpseo_focuskw` is not exposed and the footer falls back to post titles (longer, raw). Plugin source lives in a local-only `/blog/` directory (gitignored) and is uploaded directly via WP Admin → Plugins → Upload Plugin. Snippet:

```php
add_action('init', function () {
  register_post_meta('post', '_yoast_wpseo_focuskw', [
    'show_in_rest'  => true,
    'single'        => true,
    'type'          => 'string',
    'auth_callback' => '__return_true',
  ]);
});
```

**Verification URL** (open in a browser, no auth): `https://blog.haveninlipa.com/wp-json/wp/v2/posts?per_page=1&_fields=id,slug,title,meta`. The response should include `meta._yoast_wpseo_focuskw` with a non-empty string for the latest post.

> **Note (2026-09-19 onward):** Yoast is deactivated, but the `_yoast_wpseo_focuskw` post meta survives deactivation, so this plugin and the footer keep working. This dependency is why Yoast is not deleted — `Footer.tsx` must stop reading `_yoast_wpseo_focuskw` before any Yoast deletion (SEO-DEC-026).

---

## Dynamic footer blog links

The "Plan Your Trip" column in the site footer ([src/components/layout/Footer.tsx](../src/components/layout/Footer.tsx)) is an async fetch against the blog's WP REST API:

`https://blog.haveninlipa.com/wp-json/wp/v2/posts?per_page=5&_fields=id,link,title,meta`

- **Labels** prefer the Yoast Focus Keyphrase (Title Cased — small words "in/to/from/of/the/etc." stay lowercase unless first or last); fall back to `title.rendered` (HTML-entity decoded) when the keyphrase is empty.
- **URLs** come from the post's canonical `link` so WP slug changes never break the footer.
- **Caching:** Next.js ISR (`revalidate: 3600`); on any fetch failure, falls back to a hardcoded 5-link list.
- The Focus Keyphrase field is only exposed in the WP REST API because of the `hil-expose-focuskw` plugin (above). If that plugin is deactivated on the blog, the footer transparently falls back to post titles.

`Footer.tsx` itself lives in the main rental app — its file-structure entry is in [HIL Website Technical Specification](HIL%20Website%20Technical%20Specification.md) → File Structure.

---

## Public property feed — `GET /api/properties.json` (added 2026-08-15)

The footer integration above reads **blog → app**. This feed is the reverse: **app → blog**, so WordPress can render live property data instead of numbers typed into an article months ago.

**Route:** [src/app/api/properties.json/route.ts](../src/app/api/properties.json/route.ts). Public and unauthenticated — same posture as `api/calendar/[slug]`, and it exposes nothing that isn't already on the public property page (no booking, guest, revenue, or availability data; availability stays on `/api/availability/[slug]`).

- **Selection:** `isActive: true` **and** `pricePerNight > 0`, ordered `createdAt desc` — the same gate as the public grid ([Properties.tsx](../src/components/sections/Properties.tsx)) and the sitemap. A ₱0 listing is "not yet configured"; publishing it would put a ₱0 rate in an article and its `/book` URL redirects straight back.
- **Rendering:** statically prerendered with `export const revalidate = 3600`, mirroring the Footer's ISR cadence. Verified as `○ /api/properties.json 1h` in the build output. The handler takes no `request` argument, which is what keeps it static.
- **Response:** `{ count, properties: [...] }` — an envelope, not a bare array, so fields can be added without breaking the consumer.
- **CORS:** `Access-Control-Allow-Origin: https://blog.haveninlipa.com` + `Vary: Origin`. WordPress fetches server-side so this isn't required today; it future-proofs a client-side widget without a CSP change.

**Per property:** `slug`, `name`, `type`, `location`, `url`, `bookUrl`, `pricePerNight`, `includedGuests`, `maxGuests`, `extraGuestFeePerNight`, `priceFrom`, `bedrooms`, `bathrooms`, `featuredImage`, `amenities`, `tagline`, `heroSummary`, `bestForSegments`, `updatedAt`. **Raw numbers, never display strings** — the blog formats.

Three invariants that must survive future edits:

1. **`priceFrom` comes from `extraGuestFeeApplies()`** ([src/lib/occupancy.ts](../src/lib/occupancy.ts)), not a reimplementation. `PropertyCard` prefixes "From" only when that predicate is true (`57ab099`) so flat-price listings don't imply an increase that can't happen. Exporting the boolean is how the blog inherits the rule.
2. **All exposed prose runs through `normalizePricingProse()`**, exactly as `generateMetadata` does. This is not theoretical: at build time **all five** listings had drifted seeded prose (sleeps-15 said ₱7,000 vs a DB value of ₱6,500; cozy said ₱1,800 vs ₱1,500; sleeps-7 ₱2,400 vs ₱2,500; sleeps-11 ₱4,200 vs ₱4,500). A feed that re-exported that drift would defeat its own purpose. (2026-11-30: Cedric confirmed ₱2,500 remains the official sleeps-7 rate, and `prisma/property-content/mickey-content.ts`'s own seed prose — which still said ₱2,400 — was corrected to match, so a future reseed can't write the stale figure back. 2026-11-30, 7:07 PM CT: Cedric confirmed the full set of official Mickey nightly rates — sleeps-7 ₱2,500, sleeps-11 ₱4,500, sleeps-15 ₱6,500 — and the same mickey-content.ts seed prose for sleeps-11 and sleeps-15, which still said ₱4,200 and ₱7,000, was corrected to match. The cozy ₱1,800-vs-₱1,500 drift above is unchanged and remains open. 2026-11-30, 7:26 PM CT: Cedric confirmed ₱1,500 remains the official Cozy 1BR rate — the official B34 (Original Haven) source of truth is now Cozy 1BR ₱1,500 and Spacious 2BR ₱2,800 (Spacious seed already matched live, unchanged) — and `b34-content.ts`'s own seed prose (`seoDescription`, `heroSummary`, `pricingNotes.rate`), which still said ₱1,800, was corrected to match, closing the drift noted above.)
3. **Relative `internalLinkUrl` values in `bestForSegments` are absolutised** against `BASE_URL`. They are authored as site-relative (`/properties/...`) and would 404 on the blog origin.

---

## Stay Match — contextual recommendation plugin (built and installed 2026-08-26; v1.0.2 live)

Brief: `081526/Stay_Match_Engine_ClaudeCode.md`. Consumes the feed above to replace the static "Where to stay" CTA with a recommendation that names a specific listing and says why it fits the article. WordPress-side only — plugin source is `blog/plugin/hil-stay-match.php` (gitignored, same posture as `hil-expose-focuskw.php`), installed the same way: WP Admin → Plugins → Add New → Upload Plugin, using `hil-stay-match.php.zip`.

**Both of its prerequisites were confirmed clear before this was built:** the feed contract (verified live, matches the brief exactly) and blog remediation P2 — `?utm_source=chatgpt.com` stripped from internal links, closed 2026-08-16 per `Blog_Remediation_Brief_081526.md`'s final verification.

- **Enrollment is per-post and explicit.** A new post-meta field, `_hil_stay_intent` (meta box in the post editor sidebar, `show_in_rest: true`), holds a short free-text phrase describing the trip (e.g. `"barkada 12 to 15 people"`). **Empty = not enrolled — the post renders exactly as it does today.** This is deliberately how the pilot-only rollout constraint is enforced: expanding beyond articles #27/#28/#29 is "set the field on more posts," not a code change. No taxonomy/category fallback is implemented — the explicit field is the only signal, on the judgment that a short authored phrase scores far more reliably than inferring intent from categories (`uncategorized` is a live category on this blog).
- **Scoring is token-overlap against the live `bestForSegments` copy**, not a fixed intent→property lookup table. Intent phrase and each segment's title (3x) + body (1x) are tokenized (lowercased, alnum, stopword-stripped, numbers kept when ≤2 digits so group sizes like "7"/"11"/"15" count), matched by substring rather than exact equality so "couple"/"couples" etc. still hit without a stemmer. Verified against the live feed on 2026-08-26 — `"barkada 12 to 15 people"` correctly separates the three Mickey configurations (sleeps-15 scores 1.0 vs sleeps-11's 0.42) because the group-size numbers are the actual discriminator, not the word "barkada" alone, which appears in two properties' segment titles. **This is why the meta box's helper text tells the author to include group-size numbers** — omitting them (e.g. plain `"barkada"`) lets ties fall through to the two-option tier instead of a confident single pick, which is safe but weaker than it could be.
- **Confidence gate, per the brief:** ≥0.7 with a ≥0.15 margin over the second-best property → single pick with the winning segment's body as the stated reason; ≥0.4 → two options, lighter framing; below that → the full 5-property ladder, dynamically priced from the feed. **Thresholds are a first-pass heuristic**, not tuned — the brief expects retuning after a month of `stay_match_click` → `booking_confirmed` data by confidence band, and this build doesn't pre-empt that.
- **Feed fetch is server-side and cached**, mirroring the feed's own 1h `s-maxage`: a `wp_transient` (1h) backed by a permanent `wp_option` snapshot that only updates on a successful fetch, so an outage serves the last known-good data rather than nothing. Only if the snapshot has **never** been populated (fresh install, first fetch fails) does it fall to a hardcoded, price-free 5-link ladder — no price is ever hardcoded in the plugin itself, so this last-resort path can't drift the way a cached number could.
- **Events:** `stay_match_view` (fires once, `IntersectionObserver` at 0.5 threshold) and `stay_match_click` (`destination`: `property`|`book`), both carrying `confidence`, `intent`, `post_slug`, `property`. `track()` mirrors the Next.js app's helper (host check, `debug_mode` off-prod) rather than inventing a second pattern, firing through `window.gtag` — confirmed already present on `blog.haveninlipa.com` via Site Kit, same Measurement ID (`G-2SV2PXYB7T`) as the main site.
- **Injection point:** `the_content` filter, right after the first `</h2>` (falls back to prepending if a post has none) — matches the existing editorial convention from `070426/Conversion_Fix_2_Blog_to_Booking_Funnel.md` of placing the "Where to stay" callout above the fold of value rather than at the end.

**Installed and live on `blog.haveninlipa.com` as of 2026-08-26.** #27's intent field is set to `"barkada of 9"` — **not** `"barkada 12 to 15 people"` as first guessed from an unrelated article's entry in the old intent-mapping doc (`070426/Conversion_Fix_2_Blog_to_Booking_Funnel.md`, which was written for article #23, not #27). Reading #27's actual draft (`053126/27-barkada-getaway-lipa-whole-house.md`) shows the whole article is built around a 9-person group and the Spacious 2BR's ₱2,800÷9≈₱311/head math — Mickey sleeps-15 is only a "bigger crew" aside near the bottom. Verified against the live feed: `"barkada of 9"` → confidence 1.0 → `spacious-2-bedroom`, confirmed rendering correctly on the live post.

**#28 and #29 deliberately left unenrolled.** Both are hub/multi-audience articles (couples vs. families vs. groups, each pointed at a different property in the article's own existing CTA) rather than single-intent like #27 — forcing one intent phrase onto them risks a confidently-wrong pick, which the brief calls worse than no recommendation. Their own publish dates are Sep 14 and Sep 21 respectively (see the scheduling note below), so there's no pressure to decide today.

**⚠️ #27's actual scheduled publish date may not be Aug 31.** The original brief (`Stay_Match_Engine_ClaudeCode.md`) says Mon 8/31. But #27's own draft file's metadata table says **Mon Sep 7** — "first open weekly slot after #26 (Aug 24) **and the R1 refresh (Aug 31)**," i.e. Aug 31 is explicitly stated as taken by something else. #28/#29's drafts say Sep 14 / Sep 21 respectively, one week after what the original brief implied for each. Confirm the real scheduled timestamp in wp-admin (Posts → #27 → scheduled date) before treating Friday as a hard wall.

**Known issue, fixed 2026-08-26 (`v1.0.1`):** the initial `stay_match_click` handler fired `gtag()` and let the `<a href>` navigate immediately — on a full-page-load link (not a SPA), the browser can tear the page down before the beacon actually sends, so the event was silently lost on click-through even though the card rendered and the click worked. Confirmed via DevTools: the only `collect` hit visible after clicking was the *destination* page's own automatic `page_view`, not `stay_match_click`. Fixed using gtag's own documented pattern for exit-tracking — `event_callback`/`event_timeout` delay navigation up to 500ms, with a JS-side `setTimeout` fallback so a blocked or slow beacon (ad blockers commonly eat these) never traps the click. `stay_match_view` was unaffected — it doesn't involve navigation.

**Diagnostic history, as of 2026-08-26 — `stay_match_click` still unconfirmed even after `v1.0.1`.** Live debugging with Cedric on the actual post ended mid-session with the bug still open. Ruled out so far: page-load JS errors (none), `window.gtag` (confirmed a function, so gtag.js itself is loaded), LiteSpeed cache serving a stale pre-fix script (confirmed purged, plugin confirmed updated to `v1.0.1` in wp-admin). Still only a single `collect` request appears after a click — the destination page's own automatic `page_view` — never a distinct `stay_match_click` hit. Two diagnostic console commands remain the next step:
1. `document.querySelectorAll('[data-analytics="stay_match_click"]').length` on the article page — should be `2`; if `0`, something (likely a LiteSpeed JS/HTML optimization feature) is stripping the `data-*` attributes or the whole block before it reaches the browser, which would mean the bug is WP-side, not in the plugin's JS logic.
2. A manual `window.gtag('event', 'manual_test', {event_callback, event_timeout: 500})` in the console — if this also fails to produce a `collect` request, something is blocking analytics transport generally from that browser/session (extension, consent mode), unrelated to this plugin's code.

**Separate, unrelated finding surfaced during this debugging:** a **React hydration error (minified #418)** fires in the console on `haveninlipa.com/properties/spacious-2-bedroom/book` (main Next.js app, not the blog) after navigating there from the blog link. Worth a look independent of Stay Match.

**Finding, 2026-09-27 — the two console diagnostics above are superseded.** HIL PM confirmed on the live HTML of an enrolled post that the widget (`data-analytics` attributes intact) and footer script render exactly as in the v1.0.1 source, and that gtag on the blog is a **plain snippet in the theme head** (`gtag('config','G-2SV2PXYB7T')`, not Site Kit as stated above), with no LiteSpeed JS delay. GA4 shows `stay_match_click` only on 2026-08-27 (8 events, 1 user, pagePath `/`), so the event can fire. Code review found no defect that would suppress real readers' clicks. Proven vs inferred, and the numbers, are in [HIL_SEO_SPECIFICATION.md §13](HIL_SEO_SPECIFICATION.md). In short: ~14 real viewers make 0 clicks unremarkable, and the pagePath-`/` views/clicks are most likely **editor previews** (`/?p=<id>&preview=true`: `is_singular('post')` is true there, and GA4's pagePath drops the query) — inferred, not verified.

**Coverage finding, 2026-10-04.** v1.0.2 is active (Owner-confirmed in wp-admin; the live
footer script and `hil_sm` link params match the v1.0.2 source). GA4 since 2026-09-04: 30
`stay_match_view`, **0** `stay_match_click`, **0** `stay_match_arrival`. The views come
only from low-traffic enrolled posts (road-trip itinerary 9, barkada getaway 6, summer 2,
Heroes Day 1, solo travel 1, plus 11 on pagePath `/` from 2 users). Twelve high-traffic
posts fetched from the live site — restaurants guide, 15 best things, how to get to Lipa,
barako, Mt. Maculot, lomi, indoor things, Taal, Casa de Segunda, Lipa vs Tagaytay,
romantic getaway, family staycation — carry the script but **no block**: none has
`_hil_stay_intent`. So the empty click count is a coverage problem first; with ~19 real
viewers it says nothing about whether the click event works. Whether a real click now
records `stay_match_click` + `stay_match_arrival` is still unproven (Owner test click
2026-10-04 not yet visible in GA4 that day). Next step and owner: HIL_PROJECT_STATUS.md.

**Enrollment, 2026-10-04 (Owner-approved).** Those 12 posts now carry a `_hil_stay_intent`
and render the block live (verified on all 12, cached and uncached). Six general guides
use `small family or couple` (two-option tier: sleeps-7 + 1-bedroom), three couple-leaning
posts use `couples weekend getaway` (single: 1-bedroom), Mt. Maculot uses `barkada 6 to 9`
(single: 2-bedroom), two family posts use `families with kids` (two options: sleeps-11 +
2-bedroom). Set by REST with a `meta`-only body; this bumps each post's `modified` date.
Per-post table, reasoning and rollback:
`content/seo/runs/100426/Stay_Match_Enrollment_100426.md`. ⚠️ Gotcha: the REST account
name is not in the real `content/seo/.env.seo` (`HIL_WP_USER` is blank there) — it is the
one documented in `.env.seo.example`, used with `WP_APPLICATION_PASSWORD`.

**v1.0.2 (2026-09-27) — deployed (active by 2026-10-04; upload date not recorded):** `content/seo/runs/092726/hil-stay-match.php` + `Stay_Match_v1.0.2_Deploy_Note.md` (in git, unlike `blog/`). Cedric uploads it (Plugins → Upload → replace, then purge LiteSpeed + Hostinger CDN). Changes:
- `hil_sm_link()` appends `?hil_sm=<property|book>&hil_sm_post=<post_slug>` (`add_query_arg`) to **every** Stay Match href. The main site records `stay_match_arrival` on landing and strips the params ([Website spec → GA4 Analytics Events](HIL%20Website%20Technical%20Specification.md)), which gives a landing-side confirmation that doesn't depend on the blog-page beacon. Not UTMs: UTMs would start a new GA4 session and overwrite the reader's real source.
- Views/clicks on previews or unpublished posts get `debug_mode` + `traffic_type: 'internal'`; logged-in editors (`body.logged-in`) get `traffic_type: 'internal'`. Both are detected client-side so a cached page can't carry another visitor's flags. Tagged, not dropped: they only leave reports once the GA4 filters are Active.
- Click handler: text-node `e.target` guard before `closest()`, non-primary/modified clicks, `#` links and `defaultPrevented` fall through to the browser, `transport_type: 'beacon'`. `stay_match_click` name and params unchanged.
- Rollback: re-upload v1.0.1; the main site ignores missing params.

**v1.0.4 (2026-12-26) — artifact built, not yet uploaded.** Owner decision (Cedric,
2026-12-26): nightly rates live only on `haveninlipa.com`. `content/seo/runs/122626/hil-stay-match.php`
+ `Stay_Match_v1.0.4_Deploy_Note.md` + `hil-stay-match-v1.0.4.zip`, based on the live v1.0.2
source. Removes the "From ₱X,XXX/night" line from the single/double card tiers
(`hil_sm_card()`) and the "— From ₱X,XXX/night" suffix from the ladder tier's list items
(`hil_sm_render_ladder()`), deletes `hil_sm_price_line()` and the unused `.hil-sm-price`
CSS rule. The no-feed safety-net ladder was already price-free and is unchanged. No change
to scoring, tiers, links, `hil_sm`/`hil_sm_post` params, analytics, enrollment, or caching.
**Not based on v1.0.3** — that branch (PR #67) was closed as superseded and never shipped.
Checked (no code change): the `bestForSegments` title/body text Stay Match renders
verbatim into the reason copy carries no peso amounts today in either content module
backing the 5 live properties — flagged in the Deploy Note as a future authoring risk, not
a defect, since that one path isn't price-filtered the way the card/ladder price lines
were. `php -l` clean; standalone test `content/seo/runs/122626/tests/test-stay-match-no-price.php`
(stubs WP functions, asserts no price markers in single/double/ladder/no-feed renders)
passes. Deploy steps and rollback (re-upload v1.0.2) in the Deploy Note.

Current status of both open items (who's doing what next) is tracked in [HIL_PROJECT_STATUS.md](HIL_PROJECT_STATUS.md), not here. Also still open: confirm #27's actual scheduled publish date in wp-admin (Sep 7 per the draft's own metadata vs. Aug 31 per the original brief — see above).

---

## GA4 cross-domain attribution (2026-12-01, November SEO review)

- **Cross-domain linker ([DEC-041](HIL_DECISIONS.md)):** the blog's `gtag('config', …)`
  call is a plain snippet in the theme head (confirmed 2026-09-27, above — not Site Kit),
  using the same Measurement ID (`G-2SV2PXYB7T`) as the main site's own `gtag('config', …)`
  call. Neither side carried a `linker` config, so a reader who follows a blog CTA link
  (`includes/article-cta.php`'s fixed UTM, [DEC-040](HIL_DECISIONS.md)) to `haveninlipa.com`
  started a new GA4 client/session there, crediting any resulting booking to `(direct)`
  instead of the blog's channel. The main site's half is now fixed in code — see
  [HIL Website Technical Specification.md](HIL%20Website%20Technical%20Specification.md) →
  GA4 Analytics Events → Cross-domain linker. **The blog's half is a WordPress theme-head
  edit, outside this repo and this plugin** (grepped the full `hil-seo` plugin source for
  `gtag`/`G-`/`dataLayer`/`linker`/`accept_incoming` — zero matches; the plugin does not
  inject the GA4 tag at all). GA4 Admin's Data Streams → "Configure your domains"
  cross-domain-measurement feature covers both the decoration and ingestion side without
  any code change on either domain, and is the lower-effort alternative to a theme-head
  edit — an Owner/GA4-Admin task either way.
- **`(not set)` landing pages, investigated, no code fix:** November 2026 GA4 data shows 25
  organic-search sessions landing on the blog with `(not set)` as the landing page. Because
  the blog's GA4 tag injection point is the theme head (outside this repo, not this
  plugin), there is no code here to grep for a defect in page-view timing, caching, or
  consent interactions — the WordPress theme source isn't in this repo (see Theme, above).
  This needs a live GA4 DebugView session or an Explore report cross-referencing session
  source/medium against landing page, which this session couldn't perform. Flagged for the
  Owner; see the November 2026 SEO review report for the full reasoning and what to check
  (LiteSpeed Cache page-caching interaction with a per-page `gtag` call, and any
  consent-management plugin's effect on the first hit of a session, are the two most likely
  candidates given the theme head is a static snippet, not a dynamic per-page one).

### December follow-up (2027-01-01, December SEO review, site item 12)

Live-`curl`-fetched `https://blog.haveninlipa.com/` on 2027-01-01 and read the rendered
`<head>` directly: the blog's `gtag` call is exactly
`gtag('config', 'G-2SV2PXYB7T');` — still **zero** `linker` configuration, confirming the
November finding above was never addressed from the blog side. The main site's own half
(merged Dec 1, [DEC-041](HIL_DECISIONS.md)) only decorates the main site's *own* outbound
links to the blog domain and accepts an incoming `_gl` param — it cannot make the blog
decorate *its* links back to the main site, and cross-domain linking needs both domains to
list each other to work reliably in both directions (Google's own guidance). This is the
most likely explanation for a December finding that's new this month: **zero sessions
landing on any `blog.haveninlipa.com` page recorded a `booking_confirmed` or
`check_availability` event**, despite the blog bringing most organic traffic — without the
blog's half of the linker, a blog→main click starts a brand-new GA4 client/session on the
main site, so any later conversion is credited to that new session's own (main-site)
landing page, never back to the blog article the reader actually started on.

**Needs Cedric, no code fix available in this repo:** add the matching `linker` config to
the blog's theme-head `gtag('config', …)` call (same shape as the main site's
`buildGtagConfig()` — see Website spec → GA4 Analytics Events → Cross-domain linker), or
use GA4 Admin → Data Streams → the blog's stream → "Configure your domains," which needs
no code change on either side.

The `(not set)` landing-page count fell from 25 (November) to 13 (December) with no code
change on either site this period — still unexplained, still needs a live GA4
DebugView/Explore session; carried forward unchanged from the November finding above.

---

## Blog content audit — 2026-08-15

Chasing a single GSC "Redirect error" surfaced a systemic problem: **article slugs were renamed without updating anything that pointed at them.**

**Findings across all 24 posts in `post-sitemap.xml`:**

| Issue | Scale |
|---|---|
| Dead internal slugs (hard 404, no redirect) | 7 slugs, 12 in-body links, 6 articles |
| Stale hardcoded property rates | 21 of 24 posts |
| Dead main-site links | `haveninlipa.com/properties/` (308 → `/properties` → 404) and `/contact` (404), 5 posts each |
| Property slugs linked from blog | all 5 valid ✅ |

**Slug map (old → live):** `best-lomi-lipa-city-local-guide` → `best-lomi-lipa-city`; `casa-de-segunda-lipa-heritage-walk` → `casa-de-segunda-lipa-city`; `lipa-barako-coffee-heritage-where-to-drink` → `lipa-barako-coffee-heritage`; `what-to-do-in-lipa-city-when-it-rains` → `indoor-things-to-do-in-lipa-city-when-it-rains`; `coming-soon-disney-inspired-family-house-lipa` → `mickey-in-lipa-coming-soon`; `holy-week-getaway-lipa` → `holy-week-in-lipa-city-batangas-a-peaceful-retreat-near-manila`; `where-to-pray-reflect-rest-lipa-carmel-cathedral` → `lipa-pilgrimage-guide`; `mt-maculot-hiking-guide-2026-cuenca-rockies` → `mt-maculot-hiking-guide-2026-trail-tips-routes-where-to-stay-in-lipa`.

> ⚠️ When search-replacing these, run `/best-lomi-lipa-city-local-guide/` **before** any rule touching `/best-lomi-lipa-city/` — the dead slug contains the live one as a prefix. Keeping leading/trailing slashes prevents the collision.

**Stale rates (the old seed values):** `₱2,000`→`₱1,500` (21 posts), `₱2,400`→`₱2,500` (15), `₱4,200`→`₱4,500` (15), `₱7,000`→`₱6,500` (14). `₱2,800` is correct everywhere — that rate never changed. Other amounts in the articles are transport/food/Airbnb-comparison math and must be left alone.

**Root-cause gap:** the blog runs **Yoast free**, whose redirect manager is Premium-only, and **no Redirection plugin is installed** (`wp-json` namespaces confirm: no `redirection/v1`). There is therefore nowhere to enter a 301 when a slug changes, and no 404 log to catch the fallout. Installing **Redirection** (free) with its 404 log is the durable fix; without it this recurs on every rename. *(Historical as of 2026-08-15. Yoast is deactivated since 2026-09-19, and a Redirection rule is part of the 2026-09-19 sitemap cutover sequence — see SEO-DEC-026.)*

**The `mt-maculot` case is instructive:** no blog article linked to it — it was referenced only from the *app's* `bestForSegments` on three properties, so it never showed up in a blog-side check. Cross-surface links need cross-surface auditing. Fixed in prod and in both seed files (see [HIL SEO Technical Specification](HIL%20SEO%20Technical%20Specification.md) → SEO seed commands).

**Stack fingerprint (2026-08-15):** *(historical — since 2026-09-19 Yoast SEO is deactivated and `hil-seo` v1.1.5 is the SEO plugin)* WordPress 7.0.4, Yoast SEO (free), LiteSpeed Cache, Site Kit by Google, EWWW Image Optimizer, YARPP, Hostinger tooling. Theme content container is `.post-content` (**not** `.entry-content` — relevant when scripting any audit).

---

## Publishing workflow — Owner-approved batches (SEO-DEC-029, 2026-09-27)

Decided by Cedric 2026-09-27 ([HIL_DECISIONS.md](HIL_DECISIONS.md) → SEO-DEC-029, amending SEO-DEC-010 for approved batches). First used in one-time form for #38–41 (posts 847–850) on 2026-09-25 — see [HIL_COMPLETION_LOG.md](HIL_COMPLETION_LOG.md).

1. **Owner approval first.** Nothing is scheduled until Cedric approves the batch. Anything not approved is created as a **draft** (SEO-DEC-010 default). The SEO-DEC-006 content freeze on new articles #30+ applies separately — approval of a batch does not by itself lift it.
2. **Create as scheduled posts via REST.** Using the Editor Application Password, create each approved article with status `future`, scheduled **08:00 `Asia/Manila`** (UTC+8, i.e. `date_gmt` 00:00) on its slot date. Reuse existing categories/tags only — never Uncategorized, never create terms. Featured images carry HIL / HavenInLipa.com branding.
3. **Verify via REST** (re-fetch each post): status `future`, `date`/`date_gmt`, categories/tags, and the SEO fields via the authenticated `hil-seo` preview. While a post is `future`, the preview canonical shows `…/?p=<id>` — expected; it becomes the slug URL on publish.
4. **At publish time:** purge LiteSpeed and the Hostinger CDN, then recheck the live URL, canonical and `/wp-sitemap.xml` entry.

---

## Front-end performance and title length (2026-09-30)

All of this is live on `blog.haveninlipa.com`, uploaded or configured by the Owner on 2026-09-30. Measured on `/solo-travel-guide-lipa/` with PageSpeed mobile:

| | Score | First Contentful Paint |
|---|---|---|
| Before | 65–67 | 3.9 s |
| After | 89 (3 of 4 runs; the first run after a purge was 69) | — |

### `hil-seo` 1.1.12: post-image `alt` fill-in (artifact built 2026-12-01, pending Owner upload, stacked on 1.1.11)

Cedric pre-approved 2026-12-01 (November SEO review): the theme's post images (17–21 per
post) render with no `alt` attribute at all.

- **New module, `includes/image-alt.php`:** for a singular, published post's rendered
  front-end output, fills in any `<img>` tag's missing or empty `alt` in priority order:
  (1) the attachment's own `_wp_attachment_image_alt`, read via the `wp-image-<ID>` class
  WordPress's own image markup already carries; (2) the post title plus a numbered
  descriptor (`"<Post Title> — photo 3"`); (3) a cleaned-up filename (path/extension/WP
  size-suffix stripped, `-`/`_` → spaces, title-cased). **Never overwrites a non-empty
  existing `alt`.** An image marked decorative (`role="presentation"` or
  `aria-hidden="true"`) gets an explicit `alt=""` instead of a generated description
  (WCAG: decorative images should carry an empty, not missing, alt).
- **Mechanism:** same output-buffer pattern as `includes/social-links.php` (`template_redirect`,
  HTML responses only) rather than editing the theme's source files, which aren't in this
  repo. Scoped to `is_singular('post')` only — not pages/archives/the homepage, matching the
  review's own "17–21 per post" framing; extending to other templates is a separate decision.
- **Guard:** never fires on `wp-admin`, REST, AJAX, cron, or feed requests — so the block
  editor (which re-renders blocks via REST) is unaffected.
- Gated by its own filter, `hil_seo_fix_image_alt` (default **on**), independent of the
  Yoast-cutover flags — same posture as `includes/social-links.php` and `includes/article-cta.php`.
  No cutover flag, post meta, or setting changes on install.
- **Cost:** a post with N missing-alt images that need the attachment-meta lookup costs up
  to N extra `get_post_meta()` calls on an uncached request — cheap, and only before
  LiteSpeed caches the page.
- **Also investigated this session, no plugin change:** the wedding-guest post's
  90-character title/H1. Confirmed `hil_seo_fit_title()` (1.1.6, `includes/seo-title.php`)
  is working exactly as designed — it only drops the ` - Haven in Lipa Blog` suffix when
  the *suffixed* title would exceed 60 characters, and returns an already-long bare title
  unchanged. `SEO-DEC-031` already names this as "an editorial follow-up... not a plugin
  change." Three ≤60-char title candidates are in the Deploy Note, with the exact WP admin
  field to edit (the post's own "SEO title" meta-box field if set, else the WordPress Post
  Title field — see the Deploy Note for which one actually renders).
- **PHP could not be verified this session** — no `php` CLI was available, so `php -l` and
  the new standalone test (`content/seo/runs/120126/tests/test-image-alt.php`, same
  stub-WP-functions pattern as `test-article-cta.php`) could not be executed; hand-traced
  against every assertion instead, same limitation as 1.1.11.
- Source and rollback: `content/seo/runs/120126/hil-seo-v1.1.12.zip`. Roll back with the
  1.1.11 zip in `runs/113026/` (itself still unuploaded — see below). Deploy note:
  `content/seo/runs/120126/HIL_SEO_v1.1.12_Deploy_Note.md`.

### `hil-seo` 1.1.13: CTA medium tag, `/properties/*` redirect, homepage image `alt` (artifact built 2027-01-01, pending Owner upload, stacked on 1.1.12)

December 2026 SEO review, site items 13 and 15. Three independent changes, each gated by
its own filter, none touching the Yoast-cutover flags:

- **Changed, `includes/article-cta.php`:** the sitewide "Check availability" CTA's link
  changes from `…?utm_source=blog&utm_medium=cta&utm_campaign=article` to
  `…utm_medium=referral…` — only the medium changes. `cta` is not a medium GA4's default
  channel grouping recognizes, so all 3 December sessions through this link reported
  "Unassigned"; `referral` is GA4's own reserved medium for the "Referral" channel and
  accurately describes a cross-site click from the blog. **This is forward-only**:
  sessions GA4 already recorded under `blog/cta` keep reporting "Unassigned" in historical
  data — only sessions from pages served after this upload pick up the new value.
- **Added, `includes/properties-redirect.php`:** 301s `blog.haveninlipa.com/properties`
  and anything beneath it (confirmed 404ing via `curl` on 2027-01-01, e.g.
  `/properties/cozy-1-bedroom` — the same path one December GA4 organic session landed on)
  to the same path on `https://haveninlipa.com`, query string preserved. Fires only once
  WordPress has already resolved the request as a 404 (`is_404()` in `template_redirect`),
  so a real future `/properties`-prefixed blog post/page is never shadowed. **Gotcha this
  module has to work around:** `wp_safe_redirect()` only follows a `Location` whose host is
  either the current site's own or explicitly listed in the `allowed_redirect_hosts`
  filter — without adding `haveninlipa.com` to that filter (which this module does), the
  redirect would silently collapse to the blog's own home URL instead of the main site.
  Gated by `hil_seo_properties_redirect` (default **on**). Not a Redirection-plugin rule —
  those are WordPress admin state, not code this repo can version or review, same reasoning
  already applied to `includes/social-links.php`'s theme-anchor corrections.
- **Changed, `includes/image-alt.php`:** now also runs on the blog homepage (`is_home()`),
  fixing the December review's finding that the homepage's top "featured" image (the large,
  `loading="eager"` one at the top of the post grid — confirmed via `curl`, `alt=""`, no
  `wp-image-<ID>` class so it skips the attachment-meta lookup) renders with an empty `alt`.
  There is no single `get_queried_object()` on the homepage, so the existing title-fallback
  step (priority 2 of 3) never applies there — every homepage image resolves via its own
  attachment `alt` text or, failing that, a cleaned-up filename, a strict subset of this
  module's existing, already-reviewed singular-post behavior. Singular-post output is
  byte-for-byte unchanged. **Assumption to re-check if it ever changes:** this assumes the
  blog's `show_on_front` setting stays `posts` (WordPress's default "Your latest posts"
  front page, confirmed as this site's configuration) — a static front page would make
  `is_home()` no longer mean the homepage, silently dropping this module's homepage
  coverage.
- **PHP could not be verified this session** — same limitation as every prior `hil-seo`
  session; `php -l` and the three test files in `content/seo/runs/010127/tests/`
  (`test-article-cta.php`'s one changed assertion, `test-image-alt.php`'s new homepage
  section, and the new `test-properties-redirect.php`) were hand-traced, not executed.
- Source and rollback: `content/seo/runs/010127/hil-seo-v1.1.13.zip`. Roll back with the
  last version actually confirmed live (1.1.10 is the last *confirmed*-live version as of
  this entry — see the "Last updated" stamp for later confirmations). Deploy note:
  `content/seo/runs/010127/HIL_SEO_v1.1.13_Deploy_Note.md`.

### `hil-seo` 1.1.11: sitewide "Check availability" article CTA (artifact built 2026-11-30, pending Owner upload)
Owner-approved 2026-11-30 (Cedric): add a clear, sitewide "Check availability" call to action to every blog article — after the intro and at the end — linking to direct booking.

- **New module, `includes/article-cta.php`:** injects two self-contained blocks (`.hil-seo-cta.hil-seo-cta--intro`, `.hil-seo-cta.hil-seo-cta--end`) into a post's content via the `the_content` filter, **priority 5** — ahead of WordPress core's `wpautop` (10) and ahead of the separate `hil-stay-match` plugin's own `the_content` filter (default priority), so "after the intro" always resolves to the article's real first paragraph (the first `</p>` in the raw saved content), not a paragraph that happens to land inside a Stay Match card. Falls back to prepending the intro block when a post has no paragraph at all (same shape as Stay Match's own "no `</h2>`" fallback).
- **Guard:** only fires for `is_singular('post') && in_the_loop() && is_main_query()`, never on `wp-admin`, REST, AJAX, cron, or feed requests — so never on the blog homepage, archives, pages, or API content. Render-time only; no post content is written to the database.
- **Link (exact):** `https://haveninlipa.com/properties?utm_source=blog&utm_medium=cta&utm_campaign=article` — `target="_blank" rel="noopener noreferrer"`, no other UTM params. Button label "Check availability", reusing the blog header's `btn btn--primary` classes; a small scoped `.hil-seo-cta` style block prints on `wp_head` (singular posts only) as a visual safety net.
- **Copy:** "Planning a stay in Lipa? Check availability and book direct." (intro); "Ready to look at dates? Check availability and book direct." (end). No rates, prices, promo codes, Wi-Fi mentions, Airbnb links, or names, per `SEO-DEC-013`–`018`.
- **Idempotent:** each block checks for its own wrapper class before inserting, so a second pass (or content that already contains the CTA) never duplicates either block.
- **Coexistence with Stay Match:** never strips, wraps, moves, or replaces the `.hil-sm` / `.hil-sm-ctas` card Stay Match injects on enrolled posts (e.g. `/group-accommodation-lipa-booking-checklist/`) — both blocks are independent, self-contained elements, verified live side by side.
- Gated by its own filter, `hil_seo_article_cta` (default **on**) — independent of the Yoast-cutover flags, same posture as `includes/social-links.php`. No cutover flag, post meta, or setting changes on install.
- **PHP could not be verified this session:** the sandbox this was built in has no `php` CLI installed, so `php -l` and the new standalone test (`content/seo/runs/113026/tests/test-article-cta.php`, same stub-WP-functions pattern as `test-social-links.php`) could not be executed. The module was hand-traced against every test assertion instead — see the deploy note for detail. Run both before or right after uploading, from any environment with `php` available.
- Source and rollback: `content/seo/runs/113026/hil-seo-v1.1.11.zip` (also copied to `/workspace/hil-blog-social/`). Roll back with the 1.1.10 zip in `runs/102226/`. Deploy note: `content/seo/runs/113026/HIL_SEO_v1.1.11_Deploy_Note.md`.

### `hil-seo` 1.1.7 / 1.1.8 / 1.1.9 / 1.1.10: blog homepage description, Organization `sameAs`, theme social links
- **1.1.7 (live 2026-10-04):** the blog homepage and `/page/N/` take their meta, og and Twitter description from the option `hil_seo_blog_index_description`, set at WP Admin → HIL SEO → "Blog homepage meta description". It falls back to the site tagline when empty. The current value is 143 characters.
  - **Gotcha:** do not lengthen the tagline to change the description. The tagline also builds the homepage `<title>` ("<site> - <tagline>"), the WebSite schema description and the theme's homepage H1.
- **1.1.8 (live 2026-10-10, verified — see `HIL_PROJECT_STATUS.md`):** the Organization schema's Facebook `sameAs` became `https://www.facebook.com/haveninlipa`, matching the main site's `layout.tsx`. The old `profile.php?id=…` URL redirects to it.
- **1.1.9 (confirmed live on `blog.haveninlipa.com` as of the 2026-11-30 session):** two changes, built on an Owner-confirmed finding that the live TikTok handle was wrong and that YouTube was missing entirely:
  - **Organization schema (`includes/schema.php`):** `sameAs` gains `https://www.youtube.com/@Haven-in-Lipa`, and the TikTok entry is corrected from `https://www.tiktok.com/@haven_inlipa` (never a live handle) to `https://www.tiktok.com/@haven.in.lipa`. Facebook/Instagram and the trailing non-social `haveninlipa.com` entry are unchanged.
  - **New module, `includes/social-links.php`:** the theme (`haveninlipa-blog`, source not in this repo) hardcodes four social anchors in two places — the homepage CTA section and the footer `.social-links` block — and three of the four hrefs were wrong (`instagram.com/haveninlipa`, `tiktok.com/@haveninlipa`, `facebook.com/haveninlipa`, all missing `www.`/the corrected handle), with no YouTube icon at all. Editing the live theme files directly was rejected (source not in this repo, white-screen risk); instead this new plugin module rewrites the rendered HTML via an output buffer started on `template_redirect`, front-end only (skips `wp-admin`, REST, AJAX, cron, feeds), gated by its own filter (`hil_seo_fix_social_links`, default **on**, independent of the Yoast-cutover flags in `includes/cutover.php`). It corrects the three hrefs and inserts a YouTube anchor immediately after each TikTok anchor, cloned from that anchor's own markup so it picks up `class="social-link"` in the footer and no class in the CTA section without the module needing to know which container it's in. Idempotent. Airbnb was left untouched in 1.1.9 — see 1.1.10 below.
  - **Known gap, not fixed by 1.1.9:** the main site's own `LocalBusiness` schema (`src/lib/local-business-schema.ts`) still carries the pre-correction TikTok URL and no YouTube entry — already documented there as not fully aligned with the blog's Organization graph. This widens that gap by one more field, pending a separate, Owner-approved app-side change.
  - Source and rollback: `content/seo/runs/101626/hil-seo-plugin.zip`; roll back with the 1.1.8 zip in `runs/100426/`.
- **1.1.10 (confirmed live on `blog.haveninlipa.com` as of the 2026-11-30 session — deployed via Hostinger ~7:40 AM CT on 2026-10-22; Cedric's decision, 2026-10-22; [DEC-030](HIL_DECISIONS.md)):** `includes/social-links.php`'s theme-anchor rewrite gains a fourth correction, alongside the existing Instagram/TikTok/Facebook hrefs and the YouTube insertion — the Airbnb anchor. `https://airbnb.com/h/haveninlipa` is not a valid vanity link: resolving it (2026-10-22) shows it redirects to Airbnb's generic `https://www.airbnb.com/s/homes` search page, not any Haven in Lipa listing. The new `hil_seo_rewrite_airbnb_href()` matches `href="https?://(?:www\.)?airbnb\.com/h/haveninlipa/?"` (case-insensitive, any scheme/`www` variant, optional trailing slash) and rewrites it to `href="https://haveninlipa.com/properties"` — direct booking, never an individual Airbnb listing (consistent with the same-day main-site decision removing the Airbnb icon from the homepage and its `LodgingBusiness sameAs`, see the Website spec). Only the `href` changes; `target`/`rel`/`aria-label="Airbnb"`/icon class are untouched. Idempotent (same as the other three corrections). The Organization schema (`includes/schema.php`) has never had an Airbnb `sameAs` entry, so nothing changes there.
  - Test: `content/seo/runs/102226/tests/test-social-links.php` extended with Airbnb-rewrite assertions for both the CTA and footer snippets, idempotency, and six scheme/`www`/trailing-slash variants — all pass (`php content/seo/runs/102226/tests/test-social-links.php`).
  - Source and rollback: `content/seo/runs/102226/hil-seo-v1.1.10.zip` (also copied to `/workspace/hil-blog-social/`). **1.1.9 was never uploaded** (the live site was still on 1.1.8 when 1.1.10 was built — this upload goes straight from 1.1.8 to 1.1.10), so roll back with the 1.1.8 zip in `runs/100426/`, not a 1.1.9 artifact. Deploy note: `content/seo/runs/102226/HIL_SEO_v1.1.10_Deploy_Note.md`.
- **All 26 long post titles** were shortened through each post's SEO title field on 2026-10-04, from the Word list in the Owner's `Marketing/Blog/Corrections 100126` folder. No published post title is over 60 characters.

### `hil-seo` 1.1.6: title suffix only when it fits
- **Rule:** `hil_seo_fit_title()` in `includes/seo-title.php` drops the trailing ` - Haven in Lipa Blog` from post/page `<title>`, `og:title` and `twitter:title` when the full title would exceed 60 characters (filter: `hil_seo_title_max_length`).
  - It applies to the `hil_seo_title` override as well, because the Yoast backfill stored the suffix inside overrides.
  - Length is measured on decoded text.
  - Blog index, archive titles, canonicals and everything else are unchanged.
- **Result:** all 29 posts lost the suffix. 26 are still over 60 characters on their own text; shortening those is an editorial task through each post's SEO title field.
- **Source and rollback:** `content/seo/runs/093026/hil-seo-plugin.zip`. Roll back with the 1.1.5 zip in `runs/090726/`.

### HIL Performance plugin (1.0.2): Font Awesome off the critical path
- **Why:** the theme (`haveninlipa-blog`, source not in this repo) loads the full Font Awesome 6.5.0 CSS from cdnjs, for about 14 icons per page.
- **What it does:** `content/seo/runs/093026/hil-performance/hil-performance.php` hooks `style_loader_tag` (priority 999) to drop the `font-awesome` handle's `<link>` at print time. It then prints a `data-no-optimize` inline loader (media=print + onload swap) once, at `wp_head` priority 99, with a footer fallback.
- **Rollback:** deactivate the plugin and purge both caches.
- **Gotchas found the hard way:**
  1. **Dequeuing on `wp_enqueue_scripts`@100 is too early.** The theme enqueues Font Awesome later (1.0.0 and 1.0.1 failed this way). Filter the printed tag instead.
  2. **LiteSpeed CSS Combine also combines `<link>`s inside `<noscript>`.** That is why 1.0.1 removed the noscript fallback.
  3. **Proof test:** the combined CSS's filename hash (`/wp-content/litespeed/css/<hash>.css`) only changes when the set of combined stylesheets changes. An unchanged hash after a "fix" means the stylesheet is still being combined. After 1.0.2 it went from `bf1f75098…` to `b4fdf9ed…`, and from 155 KB to 52 KB.

### Cache and lazy-load configuration (Owner-set 2026-09-30)
- **LiteSpeed Cache → Page Optimization:**
  - **CSS Minify ON** and **CSS Combine ON**, which produces one combined, render-blocking stylesheet.
  - **Load CSS Asynchronously / UCSS OFF.**
  - **Lazy Load Images OFF.**
  - **Add Missing Sizes ON.**
  - **Font Display Optimization: Swap.**
  - **Load Google Fonts Asynchronously ON.** This adds LiteSpeed's `webfontloader.min.js`, about 550 ms render-blocking. Measuring ON against OFF is an optional follow-up.
- **EWWW Image Optimizer** is now the **only** image lazy-loader, with the exclusion `size-haveninlipa-featured`, so the post hero image (the LCP element) loads eagerly with the theme's `fetchpriority="high"`.
  - The blog had two lazy-loaders (EWWW and LiteSpeed). Excluding the hero in only one of them just hands it to the other.
- **Gotchas:**
  - The class to exclude is `size-haveninlipa-featured`. `wp-post-image` would also match related-post thumbnails.
  - Hostinger's bot protection returns 403 to headless Chrome (local Lighthouse) from a developer machine, and after heavy crawling it also 403s that IP's requests for blog CSS and image files. Measure with pagespeed.web.dev instead. Google's own crawlers and PageSpeed are not affected.

---

## SEO relationship

Blog articles are part of the overall search strategy (internal linking, backlinks, keyword targeting) but are authored and indexed on the WordPress side, outside this codebase. SEO planning docs and the structured-data implementation for the rental app are in [HIL SEO Technical Specification](HIL%20SEO%20Technical%20Specification.md).
