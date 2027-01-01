<?php
/**
 * 301-redirects `blog.haveninlipa.com/properties` and everything beneath it
 * to the same path on `haveninlipa.com`.
 *
 * 2026-12 SEO review: the blog has no `/properties` content of its own (that
 * tree lives on the main site), so any link, bookmark, or stray crawl hit
 * against `blog.haveninlipa.com/properties/*` 404s instead of reaching the
 * real listing. The Jan 1, 2027 crawl flagged one live example, a GA4
 * session that landed there in December
 * (`blog.haveninlipa.com/properties/cozy-1-bedroom`). The `haveninlipa-blog`
 * theme's source is not in this repo to patch, and Redirection-plugin rules
 * are WordPress admin state, not code this repo can version — so, same
 * posture as includes/social-links.php and includes/image-alt.php, this is
 * a plugin-side fix rather than a theme edit or an admin-configured rule.
 *
 * Deliberately narrower than a generic catch-all: only a request path that
 * is exactly `/properties` or starts with `/properties/` is redirected, and
 * only once WordPress itself has already failed to resolve it to a page/post
 * (`is_404()`) — so a future `/properties`-prefixed post or page on the blog
 * would resolve normally and is never shadowed by this rule. Query string
 * and any further path segments are preserved, since the review found a
 * slugged example (`/properties/cozy-1-bedroom`) and there is no reason a
 * query string wouldn't deserve the same pass-through (e.g. a CTA link
 * carrying UTM params that 404s would otherwise silently drop them).
 *
 * @package HILSEO
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Whether this module is active. Independent of the `hil_seo_cutover`
 * flags — a broken-link fix, not part of the Yoast-migration SEO output —
 * so it defaults ON, same posture as includes/social-links.php and
 * includes/article-cta.php.
 *
 * @since 1.1.13
 * @return bool
 */
function hil_seo_properties_redirect_enabled(): bool {
	/**
	 * Filters whether the `/properties/*` → main-site redirect runs at all.
	 *
	 * @since 1.1.13
	 * @param bool $enabled Whether the module is active.
	 */
	return (bool) apply_filters( 'hil_seo_properties_redirect', true );
}

/**
 * The main-site origin this module redirects to. A literal constant, not a
 * setting — there is exactly one main site, and making this editable would
 * only create a way to misconfigure it.
 *
 * @since 1.1.13
 * @return string
 */
function hil_seo_properties_redirect_target_origin(): string {
	return 'https://haveninlipa.com';
}

/**
 * Whether the current request path is `/properties` itself, or anything
 * beneath it — never `/propertiesfoo` or similar.
 *
 * @since 1.1.13
 * @param string $request_path e.g. `$_SERVER['REQUEST_URI']`'s path component.
 * @return bool
 */
function hil_seo_properties_redirect_matches_path( string $request_path ): bool {
	return '/properties' === $request_path || 0 === strpos( $request_path, '/properties/' );
}

/**
 * Adds `haveninlipa.com` to WordPress's allowed-redirect-host allowlist so
 * `wp_safe_redirect()` (below) doesn't silently downgrade this module's
 * cross-domain redirect to the site's own home URL. `wp_safe_redirect()`
 * only follows a `Location` whose host is either the current site's own, or
 * explicitly allow-listed via this filter — without it, every redirect this
 * module issues would 302 to the blog's own homepage instead of the
 * intended `haveninlipa.com` path, silently defeating the whole module.
 *
 * @since 1.1.13
 * @param string[] $hosts Existing allow-listed hosts.
 * @return string[]
 */
function hil_seo_properties_redirect_allowed_hosts( array $hosts ): array {
	$hosts[] = 'haveninlipa.com';
	return $hosts;
}
add_filter( 'allowed_redirect_hosts', 'hil_seo_properties_redirect_allowed_hosts' );

/**
 * `template_redirect` callback. Only fires once WordPress has already
 * failed to resolve the request (`is_404()`), so a future real `/properties`
 * post/page on the blog is never shadowed by this rule. Preserves the
 * request's path and query string, swapping only the scheme+host.
 *
 * @since 1.1.13
 * @return void
 */
function hil_seo_properties_redirect_maybe_redirect(): void {
	if ( ! hil_seo_properties_redirect_enabled() ) {
		return;
	}

	if ( is_admin() ) {
		return;
	}

	if ( defined( 'REST_REQUEST' ) && REST_REQUEST ) {
		return;
	}

	if ( defined( 'DOING_AJAX' ) && DOING_AJAX ) {
		return;
	}

	if ( defined( 'DOING_CRON' ) && DOING_CRON ) {
		return;
	}

	if ( ! is_404() ) {
		return;
	}

	$request_uri = isset( $_SERVER['REQUEST_URI'] ) ? (string) $_SERVER['REQUEST_URI'] : '';
	if ( '' === $request_uri ) {
		return;
	}

	$path = (string) parse_url( $request_uri, PHP_URL_PATH );
	if ( ! hil_seo_properties_redirect_matches_path( $path ) ) {
		return;
	}

	wp_safe_redirect( hil_seo_properties_redirect_target_origin() . $request_uri, 301 );
	exit;
}
add_action( 'template_redirect', 'hil_seo_properties_redirect_maybe_redirect' );
