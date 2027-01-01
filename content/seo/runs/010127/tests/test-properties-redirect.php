<?php
/**
 * Standalone test for includes/properties-redirect.php's pure logic.
 *
 * Not a WordPress test suite — same stub pattern as the other tests in this
 * directory. The `template_redirect` callback itself calls `exit` on a
 * match (by design — a redirect must stop execution), so it is not called
 * here; this exercises the two pure helpers it's built from instead:
 * `hil_seo_properties_redirect_matches_path()` (the path match) and
 * `hil_seo_properties_redirect_allowed_hosts()` (the `wp_safe_redirect`
 * allowlist filter). Both are hand-traced against the full callback in the
 * Deploy Note, same limitation as prior runs (no `php` CLI in this session).
 *
 * Run: php content/seo/runs/010127/tests/test-properties-redirect.php
 */

if ( ! defined( 'ABSPATH' ) ) {
	define( 'ABSPATH', __DIR__ . '/' );
}

function add_action( ...$args ) {}
function add_filter( ...$args ) {}
function apply_filters( $tag, $value ) {
	return $value;
}
function is_admin() {
	return false;
}
function is_404() {
	return true;
}
function wp_safe_redirect( $location, $status = 302 ) {
	// Not exercised — see docblock above.
}

require __DIR__ . '/../hil-seo-plugin/includes/properties-redirect.php';

$failures = 0;

function assert_true( bool $condition, string $label ): void {
	global $failures;
	if ( $condition ) {
		echo "  ok - {$label}\n";
	} else {
		echo "  FAIL - {$label}\n";
		++$failures;
	}
}

// --- Path matching ---
echo "--- hil_seo_properties_redirect_matches_path() ---\n";
assert_true( hil_seo_properties_redirect_matches_path( '/properties' ), 'Matches the bare /properties path' );
assert_true( hil_seo_properties_redirect_matches_path( '/properties/' ), 'Matches /properties/ with a trailing slash' );
assert_true(
	hil_seo_properties_redirect_matches_path( '/properties/cozy-1-bedroom' ),
	'Matches a slugged path beneath /properties/ (the live December GA4 example)'
);
assert_true(
	! hil_seo_properties_redirect_matches_path( '/propertiesfoo' ),
	'Does not match a path that merely starts with the same letters'
);
assert_true(
	! hil_seo_properties_redirect_matches_path( '/blog/properties' ),
	'Does not match /properties nested under another path segment'
);
assert_true( ! hil_seo_properties_redirect_matches_path( '/' ), 'Does not match the homepage' );

// --- Target origin ---
echo "\n--- hil_seo_properties_redirect_target_origin() ---\n";
assert_true(
	'https://haveninlipa.com' === hil_seo_properties_redirect_target_origin(),
	'Target origin is the main site, not the blog'
);

// --- allowed_redirect_hosts filter ---
echo "\n--- hil_seo_properties_redirect_allowed_hosts() ---\n";
$hosts = hil_seo_properties_redirect_allowed_hosts( array( 'blog.haveninlipa.com' ) );
assert_true( in_array( 'haveninlipa.com', $hosts, true ), 'Adds haveninlipa.com to the allowed-redirect-host list' );
assert_true( in_array( 'blog.haveninlipa.com', $hosts, true ), 'Preserves whatever hosts were already allow-listed' );

echo "\n";
if ( $failures > 0 ) {
	echo "{$failures} assertion(s) failed.\n";
	exit( 1 );
}

echo "All assertions passed.\n";
exit( 0 );
