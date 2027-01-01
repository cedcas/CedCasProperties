<?php
/**
 * Injects a sitewide "Check availability" call to action into every
 * published blog article — once after the intro paragraph, once at the
 * end of the post.
 *
 * Owner-approved 2026-11-30 (Cedric): every article on
 * `blog.haveninlipa.com` should carry a clear, obvious CTA pointing readers
 * at direct booking (`https://haveninlipa.com/properties`), tagged with a
 * fixed UTM set so the main site's analytics can attribute blog-driven
 * traffic. `utm_medium=referral` since 1.1.13 (2026-12 SEO review) —
 * `utm_medium=cta` is not a medium GA4's default channel grouping
 * recognizes, so every one of these sessions landed in the "Unassigned"
 * channel instead of a named one. `referral` is GA4's own reserved medium
 * for the "Referral" channel and is accurate: a reader following this link
 * is, literally, a cross-site referral from the blog to the main site.
 * Changing the medium does not re-tag sessions GA4 already recorded under
 * the old `utm_source=blog&utm_medium=cta` value — those stay "Unassigned"
 * in historical reports; only sessions from links rendered after this
 * upload pick up the new value and report under "Referral" going forward.
 *
 * Front-end only, singular published posts in the main loop only — never
 * wp-admin, REST, AJAX, cron, feeds, archives, the blog homepage, or pages.
 * Render-time only via the `the_content` filter; nothing is written to the
 * post content in the database. Independent of the Yoast-cutover flags in
 * includes/cutover.php — same posture as includes/social-links.php — gated
 * by its own filter (`hil_seo_article_cta`, default on).
 *
 * Coexists with the separate `hil-stay-match` plugin, which also filters
 * `the_content` (at the default priority, after the first `</h2>`, or
 * prepended when a post has no heading) to inject a "Where to stay" card on
 * enrolled posts. This module runs at priority 5 — before Stay Match and
 * before `wpautop` — so the "after the intro" insertion point is always the
 * article's own first paragraph, never a paragraph inside a Stay Match card
 * that happened to land first. Both blocks are independent, self-contained
 * elements; neither one edits, wraps, or removes the other's markup.
 *
 * @package HILSEO
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Whether this module is active. Independent of the `hil_seo_cutover`
 * flags — this is a reader-facing CTA, not part of the Yoast-migration SEO
 * output, so it defaults ON.
 *
 * @since 1.1.11
 * @return bool
 */
function hil_seo_article_cta_enabled(): bool {
	/**
	 * Filters whether the sitewide article CTA runs at all.
	 *
	 * @since 1.1.11
	 * @param bool $enabled Whether the module is active.
	 */
	return (bool) apply_filters( 'hil_seo_article_cta', true );
}

/**
 * Whether the current `the_content` call is one this module should touch —
 * a singular published post, in the main loop of the main query, never an
 * admin screen, REST/AJAX/cron request, or a feed. This also excludes the
 * blog homepage, archives, and pages, none of which satisfy
 * `is_singular( 'post' )`.
 *
 * @since 1.1.11
 * @return bool
 */
function hil_seo_article_cta_should_run(): bool {
	if ( ! hil_seo_article_cta_enabled() ) {
		return false;
	}

	if ( is_admin() ) {
		return false;
	}

	if ( defined( 'REST_REQUEST' ) && REST_REQUEST ) {
		return false;
	}

	if ( defined( 'DOING_AJAX' ) && DOING_AJAX ) {
		return false;
	}

	if ( defined( 'DOING_CRON' ) && DOING_CRON ) {
		return false;
	}

	if ( is_feed() ) {
		return false;
	}

	if ( ! is_singular( 'post' ) ) {
		return false;
	}

	if ( ! in_the_loop() ) {
		return false;
	}

	if ( ! is_main_query() ) {
		return false;
	}

	return true;
}

/**
 * The approved destination, with the exact owner-approved UTM set. Fixed —
 * no per-post variation, no extra params beyond the three named ones.
 *
 * @since 1.1.11
 * @since 1.1.13 `utm_medium` changed from `cta` to `referral` (2026-12 SEO review).
 * @return string
 */
function hil_seo_article_cta_href(): string {
	return 'https://haveninlipa.com/properties?utm_source=blog&utm_medium=referral&utm_campaign=article';
}

/**
 * Builds one CTA block: a short line plus a button, reusing the blog's own
 * header-CTA button classes (`btn btn--primary`) so it matches the site
 * without a theme edit. `$variant` ("intro" or "end") becomes part of the
 * wrapper's class name and doubles as this block's idempotency marker — see
 * `hil_seo_article_cta_inject()`.
 *
 * @since 1.1.11
 * @param string $variant 'intro' or 'end'.
 * @param string $text    The short line above the button.
 * @return string
 */
function hil_seo_article_cta_block( string $variant, string $text ): string {
	$href = hil_seo_article_cta_href();
	ob_start();
	?>
<div class="hil-seo-cta hil-seo-cta--<?php echo esc_attr( $variant ); ?>">
	<p class="hil-seo-cta__text"><?php echo esc_html( $text ); ?></p>
	<a class="btn btn--primary hil-seo-cta__button" href="<?php echo esc_url( $href ); ?>" target="_blank" rel="noopener noreferrer">Check availability</a>
</div>
	<?php
	return trim( (string) ob_get_clean() );
}

/**
 * Inserts the intro CTA after the first `</p>` in the content. Falls back
 * to prepending it when the post has no paragraph at all (so it still
 * appears near the top rather than not at all) — same fallback shape as
 * Stay Match's own "no `</h2>`" case.
 *
 * @since 1.1.11
 * @param string $content Post content, not yet containing either CTA block.
 * @return string
 */
function hil_seo_article_cta_insert_after_intro( string $content ): string {
	$block = hil_seo_article_cta_block( 'intro', 'Planning a stay in Lipa? Check availability and book direct.' );

	$pos = stripos( $content, '</p>' );
	if ( false === $pos ) {
		return $block . $content;
	}

	$pos += strlen( '</p>' );
	return substr( $content, 0, $pos ) . $block . substr( $content, $pos );
}

/**
 * Injects both CTA blocks into post content. Idempotent: each block's own
 * wrapper class (`hil-seo-cta--intro` / `hil-seo-cta--end`) is checked
 * before inserting it, so a second pass over the same content — or content
 * that already happens to contain this CTA — never duplicates either block.
 *
 * @since 1.1.11
 * @param string $content Post content.
 * @return string
 */
function hil_seo_article_cta_inject( string $content ): string {
	if ( '' === trim( $content ) ) {
		return $content;
	}

	if ( false === strpos( $content, 'hil-seo-cta--intro' ) ) {
		$content = hil_seo_article_cta_insert_after_intro( $content );
	}

	if ( false === strpos( $content, 'hil-seo-cta--end' ) ) {
		$content .= hil_seo_article_cta_block( 'end', 'Ready to look at dates? Check availability and book direct.' );
	}

	return $content;
}

/**
 * `the_content` callback. Priority 5 — before `wpautop` (10) and before
 * Stay Match's default-priority `the_content` filter — so the intro
 * insertion point is always the article's own first paragraph as saved in
 * the post content, never a paragraph introduced by either of those.
 *
 * @since 1.1.11
 * @param string $content Post content.
 * @return string
 */
function hil_seo_article_cta_filter( string $content ): string {
	if ( ! hil_seo_article_cta_should_run() ) {
		return $content;
	}

	return hil_seo_article_cta_inject( $content );
}
add_filter( 'the_content', 'hil_seo_article_cta_filter', 5 );

/**
 * Scoped styles for the CTA blocks, printed only on singular published
 * posts. Namespaced under `.hil-seo-cta` so it can't leak onto unrelated
 * markup; intentionally minimal since `btn btn--primary` already supplies
 * the button's real styling — this only guarantees the surrounding line and
 * spacing read clearly even if those classes are ever renamed.
 *
 * @since 1.1.11
 * @return void
 */
function hil_seo_article_cta_print_styles(): void {
	if ( ! hil_seo_article_cta_enabled() ) {
		return;
	}

	if ( is_admin() ) {
		return;
	}

	if ( ! is_singular( 'post' ) ) {
		return;
	}
	?>
	<style>
		.hil-seo-cta { margin: 1.75em 0; padding: 1.25em; background: #F9F5EE; border: 1px solid #C4A862; border-radius: 10px; text-align: center; }
		.hil-seo-cta__text { margin: 0 0 .75em; color: #2C2C2C; font-weight: 600; }
		.hil-seo-cta__button { display: inline-block; }
	</style>
	<?php
}
add_action( 'wp_head', 'hil_seo_article_cta_print_styles', 20 );
