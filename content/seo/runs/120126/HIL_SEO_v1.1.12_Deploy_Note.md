# hil-seo v1.1.12: Deploy Note (2026-12-01)

**Cedric uploads this to WordPress.** Nothing in this note has been applied to `blog.haveninlipa.com` yet.

- **Upload this file:** `content/seo/runs/120126/hil-seo-v1.1.12.zip` (v1.1.12). **The live site is on 1.1.11** per the last confirmed-live status (2026-11-30). This upload goes **1.1.11 → 1.1.12**. The folder inside is still `hil-seo-plugin/`, so WordPress replaces the installed plugin in place.
- **Why:** 2026-11 SEO review — two blog findings: (a) the theme's post images (17–21 per post) render with no `alt` attribute at all; (b) the wedding-guest post's title/H1 is 90 characters.

## What changes

1. **New module, `includes/image-alt.php`** (loaded from `hil-seo.php`'s module list, independent of the Yoast-cutover flags — same posture as `includes/social-links.php` and `includes/article-cta.php`):
   - For a singular, published post's rendered output, fills in any `<img>` tag's missing or empty `alt`, in priority order: the attachment's own `_wp_attachment_image_alt` (read via the `wp-image-<ID>` class WordPress's own image markup already carries) → the post title plus a numbered descriptor ("`<Post Title> — photo 3`") → a cleaned-up filename (path/extension/WP size-suffix stripped, `-`/`_` turned into spaces, title-cased).
   - **Never overwrites a non-empty existing `alt`** — an editor-written description always wins.
   - An image marked decorative (`role="presentation"` or `aria-hidden="true"`) gets an explicit `alt=""` instead of a generated description, per WCAG's own guidance that decorative images should carry an empty, not missing, alt.
   - Output-buffer based (`template_redirect`, HTML responses only, singular published posts only) — never wp-admin, REST, AJAX, cron, or feed requests, so the block editor (which re-renders via REST) is unaffected. Idempotent.
   - Gated by its own filter, `hil_seo_fix_image_alt` (default **on**) — no new cutover flag.
   - **Scope note:** scoped to `is_singular('post')` only (not pages/archives), matching the review's own framing ("17–21 per post"). Extending to pages/archives would be a separate, deliberate decision.
   - **Cost note:** a post with N missing-alt images that need the attachment-meta lookup costs up to N extra `get_post_meta()` calls on an uncached request — cheap in absolute terms (a handful of indexed-key lookups), and only on the first, uncached hit before LiteSpeed caches the page.

2. **Investigated, not changed in code: the wedding-guest post's 90-character title.** Confirmed the 1.1.6 title-length rule (`hil_seo_fit_title()` in `includes/seo-title.php`) is working exactly as designed and as recorded in `SEO-DEC-031`: it only drops the `" - Haven in Lipa Blog"` suffix when the **suffixed** title would exceed 60 characters. A bare title that is *already* over 60 characters on its own — this post's case — is returned unchanged; `SEO-DEC-031` says outright that "post titles still over 60 characters on their own are an editorial follow-up... not a plugin change." No plugin change is the correct outcome here; see "Needs Cedric" below for the actual fix.

## Needs Cedric (WordPress)

**The wedding-guest post's title.** Post slug `wedding-guest-accommodation-lipa` — current title "Where the Wedding Party Stays: A Local's Guide to Group Accommodation Near Lipa's Churches" is 90 characters, and the H1 mirrors it.

- **Where to change it:** open the post in WP Admin → Posts → (this post). Look at the **HIL SEO** meta box's **"SEO title"** field (`hil_seo_title`):
  - If that field has a value in it, **that value is exactly what renders** as `<title>` — the WordPress **Post Title** field is not used for `<title>` at all while an override is set (`hil_seo_resolve_title()` returns the override outright, only passing it through `hil_seo_fit_title()`, which — per the paragraph above — won't shorten it if it's already bare and over 60). Edit the **SEO title** field.
  - If that field is **empty**, the `<title>` is built from the WordPress **Post Title** field itself (`get_the_title() . ' - Haven in Lipa Blog'`). Edit the **Post Title** field — note this also changes the post's URL-visible H1 (the theme reads the same title for the on-page heading) and the browser tab text, but **not** the permalink/slug, which WordPress doesn't auto-update on a title edit.
- Either way, the new title should be **60 characters or fewer** so it fits before the layout even considers the suffix (the suffix only gets *added* when the full combination still fits in 60 — see `SEO-DEC-031` — so a ≤60-char title here guarantees no truncation either way).
- **Candidates** (each ≤39 characters, so the full `"<title> - Haven in Lipa Blog"` combination is ≤60 and keeps the suffix):
  1. "Wedding Guest Accommodation in Lipa"
  2. "Where Wedding Guests Stay in Lipa"
  3. "Group Lodging for Lipa Wedding Guests"
- No rates, Wi-Fi, or Airbnb mentions in any candidate — none needed anyway.

## PHP availability in this session

No `php` CLI is available in this sandbox, same limitation as the 1.1.11 note — `php -l` could not be run on `includes/image-alt.php`, and `content/seo/runs/120126/tests/test-image-alt.php` could not be executed. The new module was traced by hand against every assertion in that test file (attachment-meta priority, title-fallback numbering, filename cleanup, decorative handling, idempotency, and the admin/REST/feed guards) and follows the same alternating-tag/output-buffer pattern as `includes/social-links.php`. **Cedric or a future session with a PHP CLI available should run both `php -l` and the new test before or immediately after uploading.**

## Deploy steps (Cedric)

1. **Upload:** WP Admin → Plugins → Add New Plugin → Upload Plugin → `hil-seo-v1.1.12.zip` → Install Now → **Replace current with uploaded**. Check that the version shows **1.1.12**.
2. **Purge both caches:** LiteSpeed → Toolbox → **Purge All**, then hPanel → `blog.haveninlipa.com` → CDN → **Flush cache**.
3. **Edit the wedding-guest post's title** per "Needs Cedric" above — this is a separate, manual content edit, not part of the plugin upload.
4. Tell Claude. Claude checks on a live article with images:
   - View-source: every `<img>` inside the post content carries a non-empty `alt` (or an explicit `alt=""` on anything marked `role="presentation"`/`aria-hidden="true"`).
   - An image that already had a hand-written `alt` in the Media Library still shows that exact text, unchanged.
   - The blog homepage, an archive/category page, and a static page are unaffected (this module only touches singular posts).
   - After the title edit: `view-source` on the wedding-guest post shows a `<title>` at or under 60 characters, and the visible H1 matches.

**Rollback:** re-upload the live v1.1.11 zip (`content/seo/runs/113026/hil-seo-v1.1.11.zip`), then purge both caches. This removes the image-alt fill-in (and, since it is a full plugin replace, would also roll back to 1.1.11's version header) — no other module is touched by the rollback. The title edit (if made) is a content change and is not affected by a plugin rollback.

**Disabling just the image-alt fill-in (keeping everything else on 1.1.12):** add `add_filter( 'hil_seo_fix_image_alt', '__return_false' );` (e.g. via a site-specific snippet) — no re-upload needed.

**No automated/browserless deploy path exists for WordPress plugin installs here** — Owner upload via WP Admin is the only documented method for this change, same as every prior `hil-seo` release.
