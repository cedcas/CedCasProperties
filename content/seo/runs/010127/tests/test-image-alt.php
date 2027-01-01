<?php
/**
 * Standalone test for includes/image-alt.php's alt-fill logic.
 *
 * Not a WordPress test suite — stubs the handful of WP functions
 * image-alt.php touches (same pattern as test-article-cta.php) so the
 * module's pure functions can run outside WordPress.
 *
 * Run: php content/seo/runs/120126/tests/test-image-alt.php
 */

if ( ! defined( 'ABSPATH' ) ) {
	define( 'ABSPATH', __DIR__ . '/' );
}

$GLOBALS['hil_test_is_admin']    = false;
$GLOBALS['hil_test_is_feed']     = false;
$GLOBALS['hil_test_is_singular'] = true;
$GLOBALS['hil_test_is_home']     = false;
$GLOBALS['hil_test_post_title']  = 'A Local Guide to Lipa';
$GLOBALS['hil_test_attachment_alt'] = array();

class WP_Post {
	public int $ID;
	public function __construct( int $id ) {
		$this->ID = $id;
	}
}

function add_action( ...$args ) {}
function apply_filters( $tag, $value ) {
	return $value;
}
function is_admin() {
	return $GLOBALS['hil_test_is_admin'];
}
function is_feed() {
	return $GLOBALS['hil_test_is_feed'];
}
function is_singular( $type ) {
	return $GLOBALS['hil_test_is_singular'];
}
function is_home() {
	return $GLOBALS['hil_test_is_home'];
}
function get_queried_object() {
	return $GLOBALS['hil_test_is_singular'] ? new WP_Post( 1 ) : null;
}
function get_the_title( $post = null ) {
	return $GLOBALS['hil_test_post_title'];
}
function get_post_meta( $post_id, $key, $single = false ) {
	return $GLOBALS['hil_test_attachment_alt'][ $post_id ] ?? '';
}
function esc_attr( $text ) {
	return htmlspecialchars( (string) $text, ENT_QUOTES );
}

require __DIR__ . '/../hil-seo-plugin/includes/image-alt.php';

$failures = 0;

function assert_true( bool $condition, string $label ): void {
	global $failures;
	if ( ! $condition ) {
		++$failures;
		echo "FAIL: {$label}\n";
	} else {
		echo "PASS: {$label}\n";
	}
}

function assert_contains( string $haystack, string $needle, string $label ): void {
	global $failures;
	if ( false === strpos( $haystack, $needle ) ) {
		++$failures;
		echo "FAIL: {$label}\n  expected to find: {$needle}\n";
	} else {
		echo "PASS: {$label}\n";
	}
}

function hil_test_reset_guards(): void {
	$GLOBALS['hil_test_is_admin']       = false;
	$GLOBALS['hil_test_is_feed']        = false;
	$GLOBALS['hil_test_is_singular']    = true;
	$GLOBALS['hil_test_is_home']        = false;
	$GLOBALS['hil_test_post_title']     = 'A Local Guide to Lipa';
	$GLOBALS['hil_test_attachment_alt'] = array();
}

// --- Attachment alt meta wins when present ---
echo "--- Attachment alt meta ---\n";
hil_test_reset_guards();
$GLOBALS['hil_test_attachment_alt'][42] = 'Churros stall at Lipa market';
$html   = '<img src="https://blog.haveninlipa.com/wp-content/uploads/photo-1024x683.jpg" class="wp-image-42">';
$result = hil_seo_fill_image_alt( $html );
assert_contains( $result, 'alt="Churros stall at Lipa market"', 'Attachment alt meta used verbatim' );

// --- Falls back to post title + numbered descriptor when no attachment meta ---
echo "\n--- Post title fallback ---\n";
hil_test_reset_guards();
$html   = '<img src="https://blog.haveninlipa.com/wp-content/uploads/a.jpg" class="wp-image-99">'
	. '<img src="https://blog.haveninlipa.com/wp-content/uploads/b.jpg" class="wp-image-100">';
$result = hil_seo_fill_image_alt( $html );
assert_contains( $result, 'alt="A Local Guide to Lipa — photo 1"', 'First image numbered 1' );
assert_contains( $result, 'alt="A Local Guide to Lipa — photo 2"', 'Second image numbered 2, not reset per tag' );

// --- Falls back to a cleaned filename with no post title and no attachment meta ---
echo "\n--- Filename fallback ---\n";
hil_test_reset_guards();
$GLOBALS['hil_test_post_title'] = '';
$html   = '<img src="/uploads/lipa-wedding-venue-1536x1024.jpg">';
$result = hil_seo_fill_image_alt( $html );
assert_contains( $result, 'alt="Lipa Wedding Venue"', 'Filename cleaned of path, extension and size suffix, title-cased' );

// --- Never overwrites a non-empty existing alt ---
echo "\n--- Existing alt preserved ---\n";
hil_test_reset_guards();
$html   = '<img src="/x.jpg" alt="Editor-written description">';
$result = hil_seo_fill_image_alt( $html );
assert_true( $result === $html, 'Non-empty existing alt left untouched, byte-identical' );

// --- Decorative images get an explicit empty alt, not a generated one ---
echo "\n--- Decorative images ---\n";
hil_test_reset_guards();
$html   = '<img src="/deco.jpg" role="presentation">';
$result = hil_seo_fill_image_alt( $html );
assert_contains( $result, 'alt=""', 'role="presentation" image gets explicit alt=""' );
assert_true( false === strpos( $result, 'A Local Guide to Lipa' ), 'Decorative image does not get a generated description' );

hil_test_reset_guards();
$html   = '<img src="/deco2.jpg" aria-hidden="true" alt="">';
$result = hil_seo_fill_image_alt( $html );
assert_true( $result === $html, 'aria-hidden image already alt="" is a no-op' );

hil_test_reset_guards();
$html   = '<img src="/deco3.jpg" role="presentation" alt="Intentional caption">';
$result = hil_seo_fill_image_alt( $html );
assert_true( $result === $html, 'Decorative image with a non-empty alt is left alone, even though marked decorative' );

// --- Empty alt="" is treated the same as missing ---
echo "\n--- Empty alt treated as missing ---\n";
hil_test_reset_guards();
$html   = '<img src="/x.jpg" alt="" class="wp-image-7">';
$GLOBALS['hil_test_attachment_alt'][7] = 'A real description';
$result = hil_seo_fill_image_alt( $html );
assert_contains( $result, 'alt="A real description"', 'Empty alt="" is filled in like a missing attribute' );

// --- Idempotent ---
echo "\n--- Idempotency ---\n";
hil_test_reset_guards();
$html    = '<img src="/x.jpg" class="wp-image-50">';
$once    = hil_seo_fill_image_alt( $html );
$twice   = hil_seo_fill_image_alt( $once );
assert_true( $once === $twice, 'Running the filter twice does not change an already-filled alt' );

// --- Guard failures: no change ---
echo "\n--- Guard failures ---\n";
$base = '<img src="/x.jpg">';

hil_test_reset_guards();
$GLOBALS['hil_test_is_admin'] = true;
assert_true( ! hil_seo_image_alt_should_run(), 'Module does not run in wp-admin' );

hil_test_reset_guards();
$GLOBALS['hil_test_is_feed'] = true;
assert_true( ! hil_seo_image_alt_should_run(), 'Module does not run on a feed request' );

hil_test_reset_guards();
$GLOBALS['hil_test_is_singular'] = false;
assert_true( ! hil_seo_image_alt_should_run(), 'Module does not run off a singular post or the homepage (archives/pages)' );

// --- 1.1.13: also runs on the blog homepage ---
echo "\n--- Blog homepage (1.1.13) ---\n";
hil_test_reset_guards();
$GLOBALS['hil_test_is_singular'] = false;
$GLOBALS['hil_test_is_home']     = true;
assert_true( hil_seo_image_alt_should_run(), 'Module runs on the blog homepage (is_home)' );

$home_html = '<img src="/hero.jpg" class="wp-post-image"> <img src="/avatar-1.jpg">';
$filled_home = hil_seo_fill_image_alt( $home_html );
// No single queried object on the homepage, so the title-fallback never
// applies there — every image must resolve via attachment meta or filename,
// never leaving an `alt` missing or empty.
assert_true(
	(bool) preg_match( '/<img src="\/hero\.jpg" class="wp-post-image" alt="Hero">/', $filled_home ),
	'Homepage featured image without attachment alt falls back to its filename'
);
assert_true(
	(bool) preg_match( '/<img src="\/avatar-1\.jpg" alt="Avatar 1">/', $filled_home ),
	'Homepage avatar image without attachment alt falls back to its filename'
);

echo "\n";
if ( $failures > 0 ) {
	echo "{$failures} assertion(s) failed.\n";
	exit( 1 );
}

echo "All assertions passed.\n";
exit( 0 );
