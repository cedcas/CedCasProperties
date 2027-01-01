# hil-seo v1.1.13: Deploy Note (2027-01-01)

**Cedric uploads this to WordPress.** Nothing in this note has been applied to `blog.haveninlipa.com` yet.

- **Upload this file:** `content/seo/runs/010127/hil-seo-v1.1.13.zip` (v1.1.13). The live site's last *confirmed* version is 1.1.10 (2026-11-30); **1.1.11 and 1.1.12 were built in prior sessions but their own Deploy Notes record them as still pending Owner upload** — if either was uploaded since, this upload still goes cleanly to 1.1.13 (each version is a full replace). The folder inside is still `hil-seo-plugin/`, so WordPress replaces the installed plugin in place.
- **Why:** the 2026-12 SEO review (site items 13 and 15): the sitewide article CTA's `utm_medium=cta` isn't a GA4-recognized medium (sessions land "Unassigned"); `blog.haveninlipa.com/properties/*` 404s instead of reaching the real listing; the blog homepage's featured image renders `alt=""`.

## What changes

1. **Changed, `includes/article-cta.php`:** the CTA's link changes from
   `https://haveninlipa.com/properties?utm_source=blog&utm_medium=cta&utm_campaign=article`
   to
   `https://haveninlipa.com/properties?utm_source=blog&utm_medium=referral&utm_campaign=article`.
   Only `utm_medium` changes. GA4's default channel grouping does not recognize `cta` as a medium, so every session through this link reported under "Unassigned" (3 sessions in December, per the review). `referral` is one of GA4's own reserved medium values for the "Referral" channel, and is an accurate description — a reader following this link is a cross-site referral from the blog to the main site.
   - **Effect on reporting:** this is forward-only. Sessions GA4 already recorded under the old `blog/cta` pair keep showing as "Unassigned" in historical reports; only sessions from links rendered after this upload (i.e., pages served by the new plugin version) report under "Referral" going forward. December's `blog / cta` number will not retroactively move.

2. **Added, `includes/properties-redirect.php`:** 301-redirects `blog.haveninlipa.com/properties` and anything beneath it (e.g. `/properties/cozy-1-bedroom`, the live example from the December GA4 data and the Jan 1 crawl's 404 list) to the same path on `https://haveninlipa.com`, query string preserved. Only fires once WordPress has already resolved the request as a 404 (`is_404()`), so it can never shadow a real future `/properties`-prefixed post or page on the blog. Adds `haveninlipa.com` to WordPress's `allowed_redirect_hosts` filter — without that, `wp_safe_redirect()` silently refuses to follow a cross-domain `Location` and would have sent visitors to the blog's own homepage instead. Gated by its own filter (`hil_seo_properties_redirect`, default **on**), independent of the Yoast-cutover flags.
   - This is a plugin-side fix, not a Redirection-plugin rule, because Redirection-plugin rules are WordPress admin state this repo can't version or review — same reasoning already applied to `includes/social-links.php`'s theme-anchor corrections.

3. **Changed, `includes/image-alt.php`:** now also runs on the blog homepage (`is_home()`), not singular posts only. The review found the homepage's featured image rendering `alt=""`, plus (already known, unchanged scope claim) several avatar/inline images with no `alt` at all. On the homepage there is no single `get_queried_object()`, so the existing title-fallback step (priority 2 of 3) never applies there — every homepage image resolves via its own attachment `alt` text (priority 1) or a cleaned-up filename (priority 3), a strict subset of the module's existing, already-reviewed behavior. Singular-post behavior is byte-for-byte unchanged. **Assumption to verify:** this assumes `blog.haveninlipa.com` uses WordPress's default "Your latest posts" front page (`show_on_front = posts`), which is this site's documented configuration — if a static front page is ever configured instead, `is_home()` stops being the homepage and this module's homepage coverage would silently stop; re-check this guard if that setting ever changes.

## Needs Cedric (WordPress / GA4)

- **None of the three changes above need a WordPress admin step beyond the plugin upload** — no new setting, no content edit, no Redirection-plugin rule to add.
- **GA4 Admin (optional, no code):** if you want the pre-upload `blog / cta` sessions reclassified retroactively, that isn't possible via a plugin change — GA4 does not let you relabel a session's recorded source/medium after the fact. A custom channel-group definition could give `blog / cta` its own named bucket going forward for historical comparability, but since this upload already fixes the medium at the source, that's very likely unnecessary — flagging only so you don't look for it later and wonder why it's missing.

## PHP availability in this session

No `php` CLI is available in this sandbox, same limitation as every prior `hil-seo` session. `php -l` could not be run on any of the three changed/new files, and none of the three test files in `content/seo/runs/010127/tests/` (`test-article-cta.php`, `test-image-alt.php`, `test-properties-redirect.php`) could be executed. Each was hand-traced against every assertion it contains:
- `test-article-cta.php`: only its one `$expected_href` literal changed (`utm_medium=referral`); every other assertion in the file is unaffected by this run's changes.
- `test-image-alt.php`: added a `hil_test_is_home` guard global, an `is_home()` stub, and a new "Blog homepage (1.1.13)" section; `get_queried_object()`'s stub now returns `null` when `is_singular` is false (matching real WordPress on the homepage) — traced against `hil_seo_image_alt_resolve()`'s `$post instanceof WP_Post` check, which already handles a non-`WP_Post` value by falling through to the filename fallback.
- `test-properties-redirect.php`: new, covering the two pure helpers (`hil_seo_properties_redirect_matches_path()`, `hil_seo_properties_redirect_allowed_hosts()`) — the callback itself calls `exit` on a match by design and is not invoked by the test; its guard order and the `wp_safe_redirect()` call were hand-traced against the module's own docblock instead.

**Cedric or a future session with a PHP CLI available should run `php -l` on all three files and execute all three tests before or immediately after uploading.**

## Deploy steps (Cedric)

1. **Upload:** WP Admin → Plugins → Add New Plugin → Upload Plugin → `hil-seo-v1.1.13.zip` → Install Now → **Replace current with uploaded**. Check that the version shows **1.1.13**.
2. **Purge both caches:** LiteSpeed → Toolbox → **Purge All**, then hPanel → `blog.haveninlipa.com` → CDN → **Flush cache**.
3. Tell Claude. Claude checks on the live site:
   - View-source on a published post: the "Check availability" CTA links carry `utm_medium=referral`, not `utm_medium=cta`.
   - Visit `https://blog.haveninlipa.com/properties/cozy-1-bedroom` (or any `/properties/...` path): it 301s to the same path on `https://haveninlipa.com`.
   - View-source on the blog homepage: the featured image of the top post carries a non-empty `alt`.
   - A singular post's images are unaffected (same `alt` text as before this upload).

**Rollback:** re-upload the live v1.1.12 zip (`content/seo/runs/120126/hil-seo-v1.1.12.zip`, if that one was uploaded) or the last version actually confirmed live, then purge both caches. This removes all three changes above — no other module is touched by the rollback.

**Disabling one change without a full rollback:**
- Article-CTA medium: reverting just the UTM value needs a code change (no filter exposes it) — use the full-plugin rollback instead.
- Properties redirect: `add_filter( 'hil_seo_properties_redirect', '__return_false' );` (e.g. via a site-specific snippet) — no re-upload needed.
- Homepage image-alt: no separate filter for the homepage-only behavior; `add_filter( 'hil_seo_fix_image_alt', '__return_false' );` disables the whole module (singular posts too) — use the full-plugin rollback if you only want the homepage half off.

**No automated/browserless deploy path exists for WordPress plugin installs here** — Owner upload via WP Admin is the only documented method for this change, same as every prior `hil-seo` release.
