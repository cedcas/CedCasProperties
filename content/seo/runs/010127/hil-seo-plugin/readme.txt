=== HIL SEO ===
Contributors: haveninlipa
Requires at least: 6.5
Tested up to: 7.1
Requires PHP: 7.4
Stable tag: 1.1.13
License: GPL-2.0-or-later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Custom SEO output and editorial workflow for the Haven in Lipa blog, replacing Yoast SEO.

== Description ==

This plugin owns, once fully cut over:

* Meta description, Open Graph, and Twitter card output
* SEO title override (document `<title>` only, never the visible H1)
* Canonical URL override
* Per-post and per-archive robots (index/noindex, follow/nofollow) — the one module with no equivalent in the sibling `tms-core`/`ncs-core` plugins, because HIL runs a thin-archive noindex policy (SEO-DEC-008) neither of those sites needs
* Hand-authored JSON-LD structured data (Organization, WebSite, Person, BlogPosting, BreadcrumbList)
* Sitemap hygiene on top of WordPress core's own `/wp-sitemap.xml` (SEO-DEC-020) — this plugin does not generate its own sitemap
* Front-end correction of the theme's hardcoded social icon links (wrong Instagram/TikTok/Facebook hrefs, missing YouTube icon, and — since 1.1.10 — the Airbnb anchor repointed to the direct-booking site) — `includes/social-links.php`, 1.1.9+
* A sitewide "Check availability" call to action, injected after the intro and at the end of every published blog article, linking to direct booking with a fixed UTM set — `includes/article-cta.php`, 1.1.11+
* Fills in missing/empty `alt` attributes on post images, front-end only — `includes/image-alt.php`, 1.1.12+
* An editorial metabox: focus keyword, secondary keywords, SEO completion status, and computed (never cached) validation warnings — missing description, missing focus keyword, noindex-on-published-post, unresolved `[OWNER ...]` placeholders, missing featured image

It deliberately does **not** include a readability score, a traffic-light "SEO score," keyword-density percentages, AI content generation, rank tracking, or a bulk editor — see `HIL_Custom_SEO_Plugin_Requirements.md` §4 and §7 for why each of those is an explicit non-goal, not an oversight.

= Safe to activate alongside Yoast =

Every output hook in this plugin (`includes/seo-meta.php`, `seo-title.php`, `robots.php`, `schema.php`, `sitemap.php`) is gated behind a cutover flag (`includes/cutover.php`), defaulting to OFF. Activating this plugin changes nothing about the live front end until each flag is explicitly turned on, one module at a time, per `HIL_Yoast_Migration_and_Rollback_Plan.md` Stage 8.

A REST route, `/wp-json/hil-seo/v1/preview/<post-id>`, computes the plugin's full would-be output for any post — title, meta description, canonical, robots, schema, social image — regardless of cutover state, for anyone with `edit_posts` capability. This is what makes Stage 5's "compare Yoast and custom output URL by URL" possible with zero risk to live output.

Flipping a cutover flag requires `manage_options` (Administrator) — deliberately not available to the Editor-role Analyst account (SEO-DEC-019's explicit ceiling). Flag changes are the one action in this plugin that changes live front-end output.

= Administrator screen (1.1.0+) =

**WP Admin → HIL SEO** (menu hidden from any role below Administrator — Editors never see it). For each module: current state, whether its recommended prerequisites are enabled yet, when and by whom it was last changed, the specific verification to do before enabling it, and a toggle requiring a checked confirmation box plus a JS confirm dialog before it submits. An Emergency Rollback section turns every module off in one action (also confirmation-gated). Below that, static Administrator instructions for purging the LiteSpeed cache and for the final Yoast deactivation sequence — these two steps are documentation only, deliberately not automated by this plugin.

The screen and the REST route (`/wp-json/hil-seo/v1/cutover`) write through the exact same function (`hil_seo_set_cutover_flag()` in `includes/cutover.php`), so both stay in agreement and every change — from either interface — lands in one audit log (`hil_seo_cutover_log` option).

= Social link correction (1.1.9+) =

`includes/social-links.php` is independent of the Yoast-cutover flags above — it corrects the theme's hardcoded social hrefs, adds a YouTube icon, and (1.1.10+) repoints the Airbnb anchor, all in the rendered front-end HTML only; it has nothing to do with SEO meta/schema/sitemap output or the Yoast migration. On by default (filter `hil_seo_fix_social_links`); return `false` from the filter to disable it without deactivating the whole plugin. Never runs on wp-admin, REST, AJAX, cron, or feed requests, and never touches the theme's own files.

= Image alt fill-in (1.1.12+) =

`includes/image-alt.php` is independent of the Yoast-cutover flags above — for a singular, published post's rendered front-end output only, it fills in any `<img>` tag's missing or empty `alt`: the attachment's own alt text if set, else the post title plus a numbered descriptor, else a cleaned-up filename. Never overwrites a non-empty existing `alt`. An image marked decorative (`role="presentation"` or `aria-hidden="true"`) gets an explicit `alt=""` instead of a generated description. Output-buffer based (`template_redirect`, HTML responses only), same pattern as `includes/social-links.php` — the theme source isn't in this repo, so this corrects the rendered HTML rather than editing theme files. On by default (filter `hil_seo_fix_image_alt`); return `false` from the filter to disable it without deactivating the whole plugin. Never runs on wp-admin, REST, AJAX, cron, or feed requests.

= Article CTA (1.1.11+) =

`includes/article-cta.php` is independent of the Yoast-cutover flags above and of `includes/social-links.php` — it injects a short "Check availability" line + button after the intro paragraph and again at the end of every singular, published blog post's content, linking to `https://haveninlipa.com/properties?utm_source=blog&utm_medium=cta&utm_campaign=article`. Render-time only via the `the_content` filter (priority 5, ahead of `wpautop` and the separate `hil-stay-match` plugin's own content filter) — nothing is written to the post content in the database. On by default (filter `hil_seo_article_cta`); return `false` from the filter to disable it without deactivating the whole plugin. Idempotent; coexists with Stay Match's own "Where to stay" card without altering it. Never runs on wp-admin, REST, AJAX, cron, or feed requests, archives, the blog homepage, or pages.

= Rollback =

No content, no post meta, and no term meta is ever deleted by this plugin — not on deactivation, not on uninstall (see `uninstall.php`). Rolling back is: reactivate Yoast, re-enable its schema/social modules if they were disabled, and flip every `hil_seo_cutover` flag back to `false` (or simply deactivate this plugin — deactivation alone stops every gated output hook from firing). See `HIL_Yoast_Migration_and_Rollback_Plan.md` §2 for the full procedure.

== Changelog ==

= 1.1.13 =
* Changed: `includes/article-cta.php`'s sitewide article CTA now links with `utm_medium=referral` instead of `utm_medium=cta` (2026-12 SEO review: `cta` is not a medium GA4's default channel grouping recognizes, so every one of these sessions landed under "Unassigned" instead of a named channel; `referral` is GA4's own reserved medium for the "Referral" channel, and accurately describes a reader following a cross-site link from the blog). Only `utm_medium` changes — `utm_source=blog` and `utm_campaign=article` are unchanged. Sessions GA4 already recorded under the old value keep reporting as "Unassigned" in historical data; only links rendered after this upload pick up the new value.
* Added: `includes/properties-redirect.php` — 301-redirects `blog.haveninlipa.com/properties` and any path beneath it to the same path on `haveninlipa.com` (2026-12 SEO review: the blog has no `/properties` content of its own, so any such link/bookmark 404s — the Jan 1, 2027 crawl found a live example, `blog.haveninlipa.com/properties/cozy-1-bedroom`, which also recorded a December GA4 session). Only fires once WordPress has already resolved the request as a 404, so a future real `/properties`-prefixed post or page on the blog is never shadowed. Preserves the rest of the path and the query string. Adds `haveninlipa.com` to `allowed_redirect_hosts` so `wp_safe_redirect()` actually follows the cross-domain target instead of silently falling back to the blog's own home URL. Gated by its own filter (`hil_seo_properties_redirect`, default on), independent of the Yoast-cutover flags.
* Changed: `includes/image-alt.php` now also runs on the blog homepage (`is_home()`), not singular posts only (2026-12 SEO review: the blog home's featured image rendered `alt=""`). No queried object exists on the homepage, so every image there resolves via its attachment alt text or, failing that, its filename — the same existing priority chain, minus the title-fallback step, which never applied there anyway. Singular-post behavior is unchanged.

= 1.1.12 =
* Added: `includes/image-alt.php` — fills in missing/empty `alt` attributes on `<img>` tags in a published post's rendered front-end output (2026-11 SEO review: 17–21 images per post with no `alt` at all). Priority: the attachment's own alt text (via the `wp-image-<ID>` class WordPress markup already carries), then the post title plus a numbered descriptor, then a cleaned-up filename. Never overwrites a non-empty existing `alt`. Images marked decorative (`role="presentation"` or `aria-hidden="true"`) get an explicit `alt=""` rather than a generated description. Output-buffer based (`template_redirect`, HTML responses only, singular published posts only), same pattern as `includes/social-links.php` — never runs on wp-admin, REST, AJAX, cron, or feed requests. Independent of the Yoast-cutover flags (filter `hil_seo_fix_image_alt`, default on). No settings, cutover flags, or post meta touched.
* Investigated: a 90-character wedding-guest post title/H1 the 1.1.6 title-length rule (`hil_seo_fit_title()`) doesn't catch. Confirmed as designed, not a defect — that function only drops the `" - Haven in Lipa Blog"` suffix when the *suffixed* title is over 60 characters; a bare title already over 60 on its own is returned unchanged, per SEO-DEC-031's own note that this is "an editorial follow-up... not a plugin change." Title candidates for the Owner are in this run's Deploy Note.

= 1.1.11 =
* Added: `includes/article-cta.php` — a sitewide "Check availability" call to action on every published blog article. Injected after the first paragraph and again at the end of the post content via the `the_content` filter (priority 5), render-time only — no post content is written to the database. Links to `https://haveninlipa.com/properties?utm_source=blog&utm_medium=cta&utm_campaign=article`, reusing the blog header's `btn btn--primary` button styling. Independent of the Yoast-cutover flags (filter `hil_seo_article_cta`, default on, same posture as `includes/social-links.php`). Idempotent; coexists with the separate `hil-stay-match` plugin's own content injection without altering it. Owner-approved 2026-11-30 (Cedric). No settings, cutover flags, or post meta touched.

= 1.1.10 =
* Changed: `includes/social-links.php` now repoints the theme's hardcoded Airbnb anchor (CTA section and footer `.social-links` block), `https://airbnb.com/h/haveninlipa` (any scheme/`www` variant), to `https://haveninlipa.com/properties`. That vanity link redirects to Airbnb's generic `/s/homes` search page rather than any Haven in Lipa listing (confirmed by resolving it 2026-10-22) — Cedric's decision the same day is to drive blog visitors to direct booking instead of fixing it to point at a real Airbnb listing, and not to add any individual Airbnb listing link anywhere. `target`/`rel`/icon class and every other anchor are unchanged; this is a single href substring rewrite alongside the existing Instagram/TikTok/Facebook corrections and YouTube insertion. No settings, cutover flags, or post meta touched.

= 1.1.9 =
* Changed: the Organization schema's TikTok `sameAs` corrected from `https://www.tiktok.com/@haven_inlipa` (never a live handle) to the live profile, `https://www.tiktok.com/@haven.in.lipa` (Owner-confirmed 2026-10-16).
* Added: the Organization schema's `sameAs` now includes the YouTube channel, `https://www.youtube.com/@Haven-in-Lipa`. Facebook, Instagram, and the non-social `haveninlipa.com` entry are unchanged and stay after the socials.
* Added: `includes/social-links.php` — a new, independent front-end module (filter `hil_seo_fix_social_links`, default on) that corrects three wrong hardcoded social hrefs in the `haveninlipa-blog` theme's CTA section and footer (Instagram/TikTok/Facebook pointed at bare-domain or incorrect-handle URLs) and inserts a YouTube icon anchor immediately after each TikTok anchor, cloned from its own markup so it matches either container. Output-buffer based (`template_redirect`, HTML responses only) so the theme's source files are never edited. Skips wp-admin, REST, AJAX, cron, and feed requests. Idempotent.

= 1.1.8 =
* Changed: the Organization schema's Facebook `sameAs` is now `https://www.facebook.com/haveninlipa`, matching the main site's LocalBusiness schema. The previous `profile.php?id=61572535599006` URL redirects to it, so both sites now name the same page the same way (2026-09-30 SEO audit, brand-consistency finding). Nothing else changes; no settings or post meta are touched.

= 1.1.7 =
* Added: "Blog homepage meta description" setting on WP Admin → HIL SEO (option `hil_seo_blog_index_description`, Administrator only). The blog homepage and /page/N/ use it for meta, og and Twitter descriptions, falling back to the site tagline when empty. The tagline alone was 32 characters (2026-09-30 SEO audit), but it also builds the homepage <title>, the WebSite schema description and the theme heading, so it can't simply be lengthened. Titles, schema and every other output are unchanged. No change on install until the setting is saved.

= 1.1.6 =
* Changed: post/page `<title>` (and `og:title` / `twitter:title`, which use the same resolver) drops the trailing " - Haven in Lipa Blog" suffix when the full title would exceed 60 characters (filter: `hil_seo_title_max_length`). Applies to the `hil_seo_title` override as well as the default join. 2026-09-30 SEO audit: 24 of 29 post titles were over 70 characters, up to 132. Blog index, archives, canonicals, descriptions, robots, sitemap and schema are unchanged. No cutover flag, post meta or setting changes on install.

= 1.1.5 =
* Fixed: the blog-index canonical on paginated pages kept the request's query string (`/page/2/?utm_source=x` canonicalised to itself) because `get_pagenum_link()` preserves it. Found live 2026-09-19 in the verification pass after the second Yoast deactivation; plain `/page/2/` and the homepage were already correct. The canonical (and `og:url`) is now always the clean URL.

= 1.1.4 =
* Fixed (found live 2026-09-19 on the first attempt to deactivate Yoast, which was rolled back): the blog homepage and `/page/N/` lost their canonical, meta description and all Open Graph/Twitter tags, and the title gained a doubled "- Haven in Lipa Blog" suffix, because every output module only handled singular posts. Yoast had supplied all of it. New blog-index handling in `includes/seo-title.php` and `includes/seo-meta.php`: title `<site> - <tagline>` / `<site> - Page N of M - <tagline>`, self-referencing canonical (`/`, `/page/N/`), description = site tagline, `og:*`/Twitter tags with the default image. **Inert while Yoast is active** (`hil_seo_is_blog_index()` checks `WPSEO_VERSION`), so installing this changes nothing until Yoast is deactivated.
* Added: `og:locale` on posts (skipped while Yoast is active).
* Added: "Default social image / logo" setting on WP Admin → HIL SEO (Media Library attachment ID, saved to `hil_seo_default_social_image`, Administrator only). Feeds the homepage `og:image` and the Organization logo in schema. Yoast supplied the logo before the cutover; without this setting the homepage has no `og:image` and the Organization schema has no logo. `GET /hil-seo/v1/status` now reports `default_social_image_id`.
* Known, accepted difference from Yoast: no `rel="next"/"prev"` links on paginated pages (Google has ignored them since 2019), no `og:image:width/height/type`.

= 1.1.3 =
* Fixed: core's sitemap listed every noindexed archive (8 categories, 141 tags) because the term-exclusion filter in `includes/sitemap.php` (since 1.0.0) hooked `wp_sitemaps_taxonomies_entries`, which is not a WordPress hook. Found live 2026-09-19 the first time core's sitemap served. Now uses `wp_sitemaps_taxonomies_query_args` with a `hil_term_robots_index = index` meta query, so only terms explicitly overridden to `index` (none today) are listed, and empty taxonomy sitemaps return 404.
* Fixed: the 1.1.2 "drop the users provider" mechanism left `wp-sitemap-users-1.xml` answering 200 HTML on WordPress 7.0.5 (unregistered sitemap types fall back to a soft page). The provider now stays registered with an emptied query (`wp_sitemaps_users_query_args`), so it is absent from the index and returns 404.
* No cutover flag, post meta or setting changes on install.

= 1.1.2 =
* Fixed: the v1.1.1 robots.txt filter could never have worked. Yoast SEO 28.4 hooks `robots_txt` at priority 99,999 (v1.1.1 assumed 10 and ran at 999, i.e. before Yoast wrote its block), and rewriting Yoast's `sitemap_index.xml` line was wrong in principle — Yoast writes that line only while its XML-sitemap feature is on, and in that state core's sitemap is off and Yoast redirects `/wp-sitemap.xml` back to `/sitemap_index.xml`. The filter (`includes/sitemap.php`) now runs at PHP_INT_MAX and only acts when the Sitemap module is ON, core's sitemap is actually being served, and Yoast's own sitemap line is absent; it then guarantees exactly one `Sitemap: <home>/wp-sitemap.xml` line (append if missing, drop repeats). Core already writes that line itself once Yoast's XML-sitemap feature is off or Yoast is deactivated, so this is a safety net. No physical robots.txt is ever created.
* Added: core's "users" sitemap provider is dropped while the Sitemap module is ON — every author archive is `noindex, follow` (SEO-DEC-008), and core (unlike Yoast) would otherwise list `/author/haven/` in the sitemap.
* Added: read-only status — `hil_seo_status_snapshot()`, shown as a "Status" panel on WP Admin → HIL SEO (plugin version, Yoast active/XML-sitemap feature, core sitemap served yes/no) and as `GET /wp-json/hil-seo/v1/status` (edit_posts). `GET /cutover` is unchanged.
* Admin screen: the post-cutover instructions are rewritten in the loop-free order (SEO-DEC-026): old-sitemap redirect OFF → Yoast XML sitemaps OFF → verify `/wp-sitemap.xml` 200 → redirect ON → purge → GSC → deactivate Yoast, with a matching rollback. The previous text ("add the 301, then deactivate Yoast") produced the 2026-09-19 redirect loop between Yoast's `/wp-sitemap.xml` → `/sitemap_index.xml` redirect and the Redirection rule. Schema guidance corrected: Yoast has no toggle for description/schema output, so duplicates are expected until Yoast is deactivated.
* v1.1.1 was never installed on production (live readme reported 1.1.0 on 2026-09-19); 1.1.2 supersedes it. No cutover flag, post meta or setting is changed by installing this version.

= 1.1.1 =
* Fixed: with the Sitemap module ON, Yoast's virtual robots.txt (no physical file exists on this site) still advertised its own retired `/sitemap_index.xml`. `includes/sitemap.php` now hooks `robots_txt` at priority 999 (after Yoast's own callback) and rewrites that one existing "Sitemap:" line to `/wp-sitemap.xml` in place — never appends, so there is no code path that can produce a duplicate line. Automatically reverts to Yoast's original line the moment the Sitemap module is turned OFF or Emergency Rollback is used, since the filter re-checks the live flag on every request. Yoast itself is untouched by this fix and remains fully active.
* Admin screen: Sitemap module's description and verification text updated to cover the robots.txt correction; step 2 of the post-cutover instructions rewritten to reflect that robots.txt no longer needs a manual edit (only the 301 redirect and GSC resubmission remain manual).

= 1.1.0 =
* Added the Administrator-only "HIL SEO" admin screen (`includes/admin-page.php`): per-module state/prerequisites/last-changed/verification-guidance, confirmation-gated toggles, an Emergency Rollback control, and static instructions for the LiteSpeed cache purge and final Yoast deactivation.
* `includes/cutover.php`: added `hil_seo_cutover_order()`, `hil_seo_unmet_prerequisites()`, and a per-module change log (`hil_seo_cutover_log` option) — both the admin screen and the existing REST route write through the same function, so they can never disagree.
* No role, capability, or existing flag state changed by this update. All cutover flags remain exactly as they were before installing this version.

= 1.0.0 =
* Initial build, modeled on `tms-core` (TribeMedSpa) and `ncs-core` (NetCoreSolutions).
