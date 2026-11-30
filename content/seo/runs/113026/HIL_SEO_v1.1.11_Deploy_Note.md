# hil-seo v1.1.11: Deploy Note (2026-11-30)

**Cedric uploads this to WordPress.** Nothing in this note has been applied to `blog.haveninlipa.com` yet.

- **Upload this file:** `content/seo/runs/113026/hil-seo-v1.1.11.zip` (v1.1.11). **The live site is on 1.1.10** (deployed via Hostinger ~7:40 AM CT on 2026-10-22 — confirmed live on 2026-11-30: the Organization `sameAs` includes YouTube and the corrected TikTok URL, YouTube icons sit next to TikTok, and the theme's Airbnb anchors already rewrite to `https://haveninlipa.com/properties`). This upload goes straight from the live **1.1.10 → 1.1.11**. The folder inside is still `hil-seo-plugin/`, so WordPress replaces the installed plugin in place.
- **Why:** Owner-approved 2026-11-30 (Cedric) — add a clear, sitewide "Check availability" call to action to every blog article, so readers are pointed at direct booking (not Airbnb, not a static theme link with no attribution) from inside the article itself, not just the theme's header "Book Now" button.

## What changes

1. **New module, `includes/article-cta.php`** (loaded from `hil-seo.php`'s module list, independent of the Yoast-cutover flags in `includes/cutover.php` — same posture as `includes/social-links.php`):
   - Injects a short line + a "Check availability" button **after the first paragraph** of a post's content, and **again at the end** of the post content.
   - Runs only on a singular, published blog post in the main loop (`is_singular('post') && in_the_loop() && is_main_query()`) — never on wp-admin, REST, AJAX, cron, or feed requests, and never on archives, the blog homepage, or pages.
   - Render-time only, via the `the_content` filter at priority 5 (ahead of WordPress core's `wpautop` and ahead of the separate `hil-stay-match` plugin's own `the_content` filter) — **no post content is written to the database.**
   - Idempotent: a second pass, or content that already contains the CTA, never duplicates either block.
   - Gated by its own filter, `hil_seo_article_cta` (default **on**) — no new cutover flag.
2. **Link (exact):** `https://haveninlipa.com/properties?utm_source=blog&utm_medium=cta&utm_campaign=article` — `target="_blank" rel="noopener noreferrer"`. No other UTM params. Button/label text: "Check availability". Button reuses the blog header's `btn btn--primary` classes; a small scoped style block (`.hil-seo-cta`) is printed on `wp_head` only on singular posts, as a visual safety net.
3. **Copy** (Haven's voice, no rates/prices/promo codes/Wi-Fi/Airbnb mentions, no names):
   - After the intro: "Planning a stay in Lipa? Check availability and book direct."
   - End of post: "Ready to look at dates? Check availability and book direct."
4. **Coexistence with Stay Match:** the separate `hil-stay-match` plugin (live, enrolled on specific posts) injects its own `.hil-sm` / `.hil-sm-ctas` "Where to stay" card mid-article. This module never strips, wraps, moves, or replaces that markup — both blocks are independent, self-contained elements. Running `article-cta.php` ahead of Stay Match's filter (priority 5 vs. Stay Match's default 10) means the "after the intro" insertion point is always the article's real first paragraph, not a paragraph that happens to be inside a Stay Match card.
5. Nothing else changes. No settings, cutover flags, or post meta touched; `includes/social-links.php` (Instagram/TikTok/Facebook/YouTube/Airbnb corrections) is unaffected.

**Scope note (SEO-DEC-006):** the content freeze applies to blog article content, not to template/plugin code. This is a template/plugin-level CTA injected at render time — no post content, title, or schedule is touched.

**PHP availability in this session:** the sandbox this plugin was built in has no `php` binary installed, so `php -l` could not be run on `includes/article-cta.php` (or any changed file), and `content/seo/runs/113026/tests/test-article-cta.php` could not be executed. The file was written carefully against the same alternating-PHP-tag/output-buffer pattern already used elsewhere in this plugin (`includes/social-links.php`, and `hil-stay-match.php`'s card renderer) and traced by hand against the test's assertions, but **Cedric or a future session with a PHP CLI available should run both `php -l` on the new/changed files and the new test before or immediately after uploading**, as a basic sanity check this session couldn't perform itself.

## Deploy steps (Cedric)

1. **Upload:** WP Admin → Plugins → Add New Plugin → Upload Plugin → `hil-seo-v1.1.11.zip` → Install Now → **Replace current with uploaded**. Check that the version shows **1.1.11**.
2. **Purge both caches:** LiteSpeed → Toolbox → **Purge All**, then hPanel → `blog.haveninlipa.com` → CDN → **Flush cache**.
3. Tell Claude. Claude checks on a live article (and on the group-accommodation checklist, which is Stay-Match-enrolled):
   - View-source: a `.hil-seo-cta.hil-seo-cta--intro` block appears right after the first `<p>…</p>` of the post content, and a `.hil-seo-cta.hil-seo-cta--end` block appears at the very end of the post content.
   - Both CTA anchors read exactly `href="https://haveninlipa.com/properties?utm_source=blog&utm_medium=cta&utm_campaign=article"` (WordPress may render the `&` as `&#038;` in the HTML source — that's normal entity-encoding, not a different URL) with `target="_blank"` and `rel="noopener noreferrer"`.
   - On `https://blog.haveninlipa.com/group-accommodation-lipa-booking-checklist/`: the existing Stay Match `.hil-sm` / `.hil-sm-ctas` card is still present and unmodified, and the new intro/end CTAs are both also visible and distinct from it.
   - The blog homepage, an archive/category page, and a static page do **not** show the CTA.
   - No rates, prices, promo codes, Wi-Fi mentions, or Airbnb links appear in either CTA block.

**Rollback:** re-upload the live v1.1.10 zip (`content/seo/runs/102226/hil-seo-v1.1.10.zip`), then purge both caches. This removes the two CTA blocks (and, since it is a full plugin replace, would also roll back to 1.1.10's version header) — no other module is touched by the rollback.

**Disabling just the article CTA (keeping everything else on 1.1.11):** add `add_filter( 'hil_seo_article_cta', '__return_false' );` (e.g. via a site-specific snippet) — no re-upload needed.

**No automated/browserless deploy path exists for WordPress plugin installs here** — Owner upload via WP Admin is the only documented method for this change, same as every prior `hil-seo` release.
