<?php
/**
 * Fills missing/empty `alt` attributes on `<img>` tags in a published blog
 * post's rendered output.
 *
 * 2026-11 SEO review: the `haveninlipa-blog` theme's decorative and
 * in-content images (17–21 per post) render with no `alt` attribute at all.
 * The theme source isn't in this repo to patch directly (see
 * includes/social-links.php's docblock for why), so — same pattern as that
 * module — this corrects the rendered HTML via an output buffer rather than
 * editing theme files.
 *
 * Priority order per image, cheapest/most-specific first:
 *   1. The attachment's own alt text (`_wp_attachment_image_alt`), read via
 *      the `wp-image-<ID>` class WordPress's image markup already carries.
 *   2. The current post's title plus a short, numbered descriptor.
 *   3. A cleaned-up filename from the `src` attribute.
 * An image already carrying a non-empty `alt` is never touched. An image
 * marked purely decorative (`role="presentation"` or `aria-hidden="true"`)
 * gets an explicit `alt=""` instead of a generated description, per WCAG's
 * guidance that decorative images should have an empty (not missing) alt.
 *
 * Front-end only, singular published posts only — same guard shape as
 * includes/social-links.php and includes/article-cta.php: never wp-admin,
 * REST, AJAX, cron, or feeds, so editing a post in the block editor (which
 * re-renders blocks via the REST API) is never affected by this module.
 *
 * @since 1.1.13 Also runs on the blog homepage (`is_home()`) — the 2026-12 SEO
 * review found its featured-image `alt` rendering empty, alongside several
 * avatar/inline images with no `alt` at all. `is_home()` covers WordPress's
 * default "Your latest posts" front page, which is this site's configuration
 * (confirmed in the Blog Technical Specification); it would NOT cover a
 * separate static front page if one is ever configured — re-check this guard
 * if `show_on_front` ever changes from `posts`. On the homepage there is no
 * single `get_queried_object()`, so the title-fallback (priority 2 above)
 * never applies there — every image resolves from its own attachment alt
 * text (priority 1) or its filename (priority 3), which is a strict subset
 * of this module's existing, already-reviewed behavior, not new logic.
 *
 * @package HILSEO
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Whether this module is active. Independent of the `hil_seo_cutover` flags
 * — a markup-correctness fix, not part of the Yoast-migration SEO output —
 * so it defaults ON, same posture as includes/social-links.php and
 * includes/article-cta.php.
 *
 * @since 1.1.12
 * @return bool
 */
function hil_seo_image_alt_enabled(): bool {
	/**
	 * Filters whether the image `alt` fill-in runs at all.
	 *
	 * @since 1.1.12
	 * @param bool $enabled Whether the module is active.
	 */
	return (bool) apply_filters( 'hil_seo_fix_image_alt', true );
}

/**
 * Whether the current request is one this module should touch: a singular,
 * published blog post, or the blog homepage, front end only.
 *
 * @since 1.1.12
 * @since 1.1.13 Also true on `is_home()` — see this file's docblock.
 * @return bool
 */
function hil_seo_image_alt_should_run(): bool {
	if ( ! hil_seo_image_alt_enabled() ) {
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

	if ( ! is_singular( 'post' ) && ! is_home() ) {
		return false;
	}

	return true;
}

/**
 * Whether the response being buffered looks like an HTML document. Same
 * check as `hil_seo_social_links_is_html_response()` in
 * includes/social-links.php, duplicated rather than shared so each module
 * stays independently loadable/disableable.
 *
 * @since 1.1.12
 * @return bool
 */
function hil_seo_image_alt_is_html_response(): bool {
	foreach ( headers_list() as $header ) {
		if ( 0 === stripos( $header, 'Content-Type:' ) ) {
			return false !== stripos( $header, 'text/html' );
		}
	}

	return true;
}

/**
 * Whether an `<img>` tag is marked purely decorative.
 *
 * @since 1.1.12
 * @param string $img_tag Full `<img ...>` tag markup.
 * @return bool
 */
function hil_seo_image_alt_is_decorative( string $img_tag ): bool {
	if ( preg_match( '/\brole\s*=\s*"presentation"/i', $img_tag ) ) {
		return true;
	}

	if ( preg_match( '/\baria-hidden\s*=\s*"true"/i', $img_tag ) ) {
		return true;
	}

	return false;
}

/**
 * The existing `alt` attribute's value, or null when the attribute is
 * absent entirely (as distinct from present-but-empty).
 *
 * @since 1.1.12
 * @param string $img_tag Full `<img ...>` tag markup.
 * @return string|null
 */
function hil_seo_image_alt_existing( string $img_tag ): ?string {
	if ( ! preg_match( '/\balt\s*=\s*"([^"]*)"/i', $img_tag, $m ) ) {
		return null;
	}

	return html_entity_decode( $m[1], ENT_QUOTES | ENT_HTML5, 'UTF-8' );
}

/**
 * The attachment post ID from a `wp-image-<ID>` class, if the tag carries
 * one — WordPress's own image markup (block editor, `wp_get_attachment_image()`)
 * always adds this class.
 *
 * @since 1.1.12
 * @param string $img_tag Full `<img ...>` tag markup.
 * @return int|null
 */
function hil_seo_image_alt_attachment_id( string $img_tag ): ?int {
	if ( ! preg_match( '/\bwp-image-(\d+)\b/', $img_tag, $m ) ) {
		return null;
	}

	return (int) $m[1];
}

/**
 * A human-readable guess from an image's `src`: strips the query string,
 * directory, extension, and a trailing WordPress size suffix
 * (`-1024x683`), then turns `-`/`_` into spaces and title-cases the result.
 * Last-resort fallback when there's no attachment alt text and no post
 * title to use.
 *
 * @since 1.1.12
 * @param string $img_tag Full `<img ...>` tag markup.
 * @return string
 */
function hil_seo_image_alt_from_filename( string $img_tag ): string {
	if ( ! preg_match( '/\bsrc\s*=\s*"([^"]*)"/i', $img_tag, $m ) ) {
		return 'Image';
	}

	$name = basename( (string) preg_replace( '/[?#].*$/', '', $m[1] ) );
	$name = (string) preg_replace( '/\.\w+$/', '', $name ); // extension
	$name = (string) preg_replace( '/-\d+x\d+$/', '', $name ); // WP size suffix
	$name = trim( str_replace( array( '-', '_' ), ' ', $name ) );

	if ( '' === $name ) {
		return 'Image';
	}

	return ucwords( $name );
}

/**
 * Resolves the alt text for one non-decorative image missing it, following
 * the priority order in this file's docblock.
 *
 * @since 1.1.12
 * @param string $img_tag    Full `<img ...>` tag markup.
 * @param int    $photo_index 1-based position among this post's filled-in images.
 * @return string
 */
function hil_seo_image_alt_resolve( string $img_tag, int $photo_index ): string {
	$attachment_id = hil_seo_image_alt_attachment_id( $img_tag );

	if ( null !== $attachment_id ) {
		$meta_alt = trim( (string) get_post_meta( $attachment_id, '_wp_attachment_image_alt', true ) );

		if ( '' !== $meta_alt ) {
			return $meta_alt;
		}
	}

	$post = get_queried_object();
	$title = ( $post instanceof WP_Post ) ? trim( get_the_title( $post ) ) : '';

	if ( '' !== $title ) {
		return sprintf( '%s — photo %d', $title, $photo_index );
	}

	return hil_seo_image_alt_from_filename( $img_tag );
}

/**
 * Sets (or replaces) the `alt` attribute on an `<img>` tag.
 *
 * @since 1.1.12
 * @param string $img_tag Full `<img ...>` tag markup.
 * @param string $value   New alt text, already plain (will be escaped here).
 * @return string
 */
function hil_seo_image_alt_set( string $img_tag, string $value ): string {
	// esc_attr()'d value is substituted via preg_replace_callback (never plain
	// preg_replace) so a literal "$" or "\" in the alt text can't be
	// misread as a backreference in the replacement string.
	$escaped = esc_attr( $value );

	if ( preg_match( '/\balt\s*=\s*"[^"]*"/i', $img_tag ) ) {
		return (string) preg_replace_callback(
			'/\balt\s*=\s*"[^"]*"/i',
			static function () use ( $escaped ): string {
				return 'alt="' . $escaped . '"';
			},
			$img_tag,
			1
		);
	}

	// No alt attribute at all — add one just before the tag's closing `>`/`/>`.
	return (string) preg_replace_callback(
		'/\s*\/?>$/',
		static function ( array $matches ) use ( $escaped ): string {
			return ' alt="' . $escaped . '"' . $matches[0];
		},
		$img_tag,
		1
	);
}

/**
 * Fills in every `<img>` tag's missing/empty `alt` in a block of HTML.
 * Non-decorative images get a generated description (never overwriting a
 * non-empty existing `alt`); images marked decorative get an explicit
 * `alt=""`. Plain regex over `<img ...>` tags, not a DOM parser — same
 * tradeoff as includes/social-links.php, scoped tightly enough (one tag at a
 * time, attribute-level edits only) that it can't touch surrounding markup.
 *
 * @since 1.1.12
 * @param string $html Full response body.
 * @return string
 */
function hil_seo_fill_image_alt( string $html ): string {
	if ( '' === $html ) {
		return $html;
	}

	$photo_index = 0;

	$result = preg_replace_callback(
		'/<img\b[^>]*>/i',
		static function ( array $matches ) use ( &$photo_index ): string {
			$img_tag  = $matches[0];
			$existing = hil_seo_image_alt_existing( $img_tag );

			if ( hil_seo_image_alt_is_decorative( $img_tag ) ) {
				// Never overwrite a non-empty alt even on a decorative image —
				// an editor who deliberately described it wins.
				if ( null !== $existing && '' !== $existing ) {
					return $img_tag;
				}

				return hil_seo_image_alt_set( $img_tag, '' );
			}

			if ( null !== $existing && '' !== $existing ) {
				return $img_tag;
			}

			++$photo_index;
			return hil_seo_image_alt_set( $img_tag, hil_seo_image_alt_resolve( $img_tag, $photo_index ) );
		},
		$html
	);

	return null !== $result ? $result : $html;
}

/**
 * Output buffer callback registered by `hil_seo_image_alt_start_buffer()`.
 *
 * @since 1.1.12
 * @param string $html Buffered response body.
 * @return string
 */
function hil_seo_image_alt_ob_callback( string $html ): string {
	if ( ! hil_seo_image_alt_is_html_response() ) {
		return $html;
	}

	return hil_seo_fill_image_alt( $html );
}

/**
 * Starts the output buffer for eligible front-end requests.
 *
 * @since 1.1.12
 * @return void
 */
function hil_seo_image_alt_start_buffer(): void {
	if ( ! hil_seo_image_alt_should_run() ) {
		return;
	}

	ob_start( 'hil_seo_image_alt_ob_callback' );
}
add_action( 'template_redirect', 'hil_seo_image_alt_start_buffer', 0 );
