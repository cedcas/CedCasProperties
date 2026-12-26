# Stay Match v1.0.4 — Deploy Note (2026-12-26)

**Owner action required: Cedric uploads this to WordPress.** It cannot be deployed from the
repository — the blog is deployed separately. Nothing in this note has been applied to
`blog.haveninlipa.com`.

- **Artifact:** `content/seo/runs/122626/hil-stay-match.php` (v1.0.4), based on the live
  v1.0.2 source (`content/seo/runs/092726/hil-stay-match.php`, confirmed matching the live
  install — same byte size, 25042 bytes — as of 2026-12-26).
- **Not based on v1.0.3** — that branch (`feature/stay-match-skip-upsell-segments-101026`,
  PR #67) was closed as superseded and never uploaded. v1.0.4 carries none of its changes.
- **Owner decision (Cedric, 2026-12-26):** nightly rates live only on `haveninlipa.com`.
  This version removes all nightly-price text from the widget.

## What changes

1. **Single and double tiers** (`hil_sm_card()`): the `<p class="hil-sm-price">From
   ₱X,XXX/night</p>` line under the property name is removed. No empty `<p>` is left in its
   place.
2. **Ladder tier** (`hil_sm_render_ladder()`, full-ladder branch): each `<li>` now reads
   `Property Name ›` instead of `Property Name — From ₱X,XXX/night ›`. No dangling
   `&mdash;` separator is left.
3. **No-feed safety-net ladder** (`$noPriceSafetyNet` branch): unchanged — it never carried
   a price to begin with (hardcoded names/links only), so there was nothing to remove here.
   Kept the parameter name as-is; the only change in that branch is incidental (its own
   `<li>` markup didn't reference price and needed no edit).
4. **`hil_sm_price_line()` removed entirely** — no longer called from anywhere.
5. **`.hil-sm-price` CSS rule removed** from the `wp_head` style block (nothing else
   targets that class).
6. **No change** to scoring, confidence tiers, property links, `hil_sm`/`hil_sm_post`
   query params, analytics attributes/events, post-meta enrollment (`_hil_stay_intent`),
   or feed caching.

### Feed-content check (no code change)

Checked whether a segment's `bestForSegments` title/body — rendered as-is into the
reason-title/reason-body paragraphs on the single/double tiers — could carry a peso amount
into the widget even after this fix. As of this session, grepping every `title`/`body`
entry in `prisma/property-content/b34-content.ts` and `prisma/property-content/mickey-content.ts`
(the only two content modules backing the 5 live properties), **none contains a `₱` amount
or "/night" text** — those only appear in `description`/`heroSummary`/`pricingNotes.rate`,
none of which Stay Match reads. The segment body does pass through the main site's
`normalizePricingProse()` before it reaches the feed, which *would* rewrite a `₱[\d,]+
per night`/`/night` pattern if one existed — it corrects drift, it doesn't strip the
mention. **If a future segment is ever authored with a peso amount in its title/body, it
would render through this widget unmodified** (title/body are `esc_html()`'d, not
price-filtered). This is a content-authoring risk, not a defect in this release — flagging
it since it's the one place this plugin doesn't fully firewall against a stray price,
unlike `hil_sm_card()`'s own price line (now removed) and the ladder's dynamic price
(also removed).

## Deploy steps (Cedric)

1. Upload `hil-stay-match-v1.0.4.zip` (contains `hil-stay-match.php` at the zip root, same
   layout as the v1.0.2 upload) → WP Admin → Plugins → Add New → Upload Plugin → replace
   current (installed at `wp-content/plugins/hil-stay-match/hil-stay-match.php`). Confirm
   the version shows **1.0.4**.
2. Purge LiteSpeed **and** the Hostinger CDN (hPanel → `blog.haveninlipa.com` → CDN → Flush
   cache).
3. Verify on post 552, logged out (private window):
   `https://blog.haveninlipa.com/barkada-getaway-near-manila-why-a-whole-house-in-lipa-beats-a-beach-resort-cost-per-head-math-inside/`
   — the rendered page must show **none** of: `From ₱`, `₱6,500`, `₱2,800`,
   `hil-sm-price` (view source / inspect, not just a visual scan, since the class name
   itself is one of the things being removed).
4. Spot-check one more enrolled post that renders the ladder tier (any post whose intent
   doesn't hit the confidence gate) to confirm each list item reads `Name ›` with no
   `— From ₱…/night` trailing text.

**Rollback:** re-upload v1.0.2 (`content/seo/runs/092726/hil-stay-match.php`, zipped the
same way). The main site and the feed are unaffected either way — this is a blog-plugin-only
change.
