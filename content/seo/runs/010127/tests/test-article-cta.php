<?php
/**
 * Standalone test for includes/article-cta.php's injection logic.
 *
 * Not a WordPress test suite — stubs the handful of WP functions
 * article-cta.php touches (same pattern as test-social-links.php) so the
 * module's pure functions can run outside WordPress. The stubbed guard
 * functions (is_admin/is_feed/is_singular/in_the_loop/is_main_query) read
 * from global flags so each test case can control them independently.
 *
 * Run: php content/seo/runs/113026/tests/test-article-cta.php
 */

if ( ! defined( 'ABSPATH' ) ) {
	define( 'ABSPATH', __DIR__ . '/' );
}

$GLOBALS['hil_test_is_admin']      = false;
$GLOBALS['hil_test_is_feed']       = false;
$GLOBALS['hil_test_is_singular']   = true;
$GLOBALS['hil_test_in_the_loop']   = true;
$GLOBALS['hil_test_is_main_query'] = true;

function add_action( ...$args ) {}
function add_filter( ...$args ) {}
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
function in_the_loop() {
	return $GLOBALS['hil_test_in_the_loop'];
}
function is_main_query() {
	return $GLOBALS['hil_test_is_main_query'];
}
function esc_attr( $text ) {
	return (string) $text;
}
function esc_html( $text ) {
	return (string) $text;
}
function esc_url( $text ) {
	return (string) $text;
}

require __DIR__ . '/../hil-seo-plugin/includes/article-cta.php';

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

function assert_count( string $haystack, string $needle, int $expected, string $label ): void {
	global $failures;
	$actual = substr_count( $haystack, $needle );
	if ( $actual !== $expected ) {
		++$failures;
		echo "FAIL: {$label}\n  expected {$expected} occurrences, got {$actual}\n";
	} else {
		echo "PASS: {$label}\n";
	}
}

function hil_test_reset_guards(): void {
	$GLOBALS['hil_test_is_admin']      = false;
	$GLOBALS['hil_test_is_feed']       = false;
	$GLOBALS['hil_test_is_singular']   = true;
	$GLOBALS['hil_test_in_the_loop']   = true;
	$GLOBALS['hil_test_is_main_query'] = true;
}

$expected_href = 'https://haveninlipa.com/properties?utm_source=blog&utm_medium=referral&utm_campaign=article';

// --- Placement: after the intro paragraph, and at the end ---
echo "--- Placement ---\n";
hil_test_reset_guards();

$post = '<p>This is the intro paragraph of the article.</p>'
	. '<h2>A heading</h2>'
	. '<p>More body copy here.</p>';

$result = hil_seo_article_cta_filter( $post );

assert_contains( $result, 'hil-seo-cta--intro', 'Intro CTA block present' );
assert_contains( $result, 'hil-seo-cta--end', 'End CTA block present' );
assert_contains( $result, $expected_href, 'Exact UTM href present' );
assert_count( $result, $expected_href, 2, 'UTM href appears once per CTA block (2 total)' );
assert_contains( $result, 'Check availability', 'Button label "Check availability" present' );

$intro_pos      = strpos( $result, 'hil-seo-cta--intro' );
$first_p_end    = strpos( $result, '</p>' ) + strlen( '</p>' );
$heading_pos    = strpos( $result, '<h2>' );
$second_p_pos   = strpos( $result, '<p>More body copy here.</p>' );
$end_pos        = strpos( $result, 'hil-seo-cta--end' );

assert_true( $intro_pos >= $first_p_end, 'Intro CTA starts no earlier than the end of the first </p>' );
assert_true( $intro_pos < $heading_pos, 'Intro CTA sits before the first heading' );
assert_true( $end_pos > $second_p_pos, 'End CTA sits after the last paragraph of the article' );
assert_true( strrpos( $result, 'hil-seo-cta--end' ) > strrpos( $result, '</h2>' ), 'End CTA is the last thing in the content' );

// --- Fallback: no paragraph at all ---
echo "\n--- Fallback: no <p> in content ---\n";
hil_test_reset_guards();
$no_paragraph = '<h2>Just a heading</h2><div>Some block content, no p tag.</div>';
$result2      = hil_seo_article_cta_filter( $no_paragraph );
assert_contains( $result2, 'hil-seo-cta--intro', 'Intro CTA still inserted (prepended) when no <p> exists' );
assert_true( strpos( $result2, 'hil-seo-cta--intro' ) < strpos( $result2, '<h2>' ), 'Prepended intro CTA sits before the original content' );
assert_contains( $result2, 'hil-seo-cta--end', 'End CTA still appended when no <p> exists' );

// --- Idempotency ---
echo "\n--- Idempotency ---\n";
hil_test_reset_guards();
$twice = hil_seo_article_cta_filter( $result );
assert_count( $twice, 'hil-seo-cta--intro', 1, 'Running the filter twice does not duplicate the intro CTA' );
assert_count( $twice, 'hil-seo-cta--end', 1, 'Running the filter twice does not duplicate the end CTA' );
assert_count( $twice, $expected_href, 2, 'Still exactly 2 href occurrences after a second pass' );

$already_has_both = hil_seo_article_cta_inject( $result );
assert_true( $already_has_both === $result, 'Injecting into content that already has both CTAs is a no-op' );

// --- Stay Match markup left intact ---
echo "\n--- Stay Match coexistence ---\n";
hil_test_reset_guards();
$stay_match_card = '<div class="hil-sm hil-sm-single" data-analytics="stay_match_view">'
	. '<p class="hil-sm-eyebrow">Where to stay for this trip</p>'
	. '<div class="hil-sm-card"><div class="hil-sm-card-body">'
	. '<div class="hil-sm-ctas"><a href="https://haveninlipa.com/properties/cozy-1-bedroom">See the home &rsaquo;</a></div>'
	. '</div></div></div>';

$with_stay_match = '<p>Intro paragraph before any heading.</p>'
	. '<h2>First section</h2>'
	. $stay_match_card
	. '<p>Rest of the article.</p>';

$result3 = hil_seo_article_cta_filter( $with_stay_match );

assert_contains( $result3, $stay_match_card, 'Stay Match card markup is byte-identical and untouched' );
assert_contains( $result3, 'hil-seo-cta--intro', 'Intro CTA still present alongside Stay Match' );
assert_contains( $result3, 'hil-seo-cta--end', 'End CTA still present alongside Stay Match' );
assert_true(
	strpos( $result3, 'hil-seo-cta--intro' ) < strpos( $result3, 'hil-sm hil-sm-single' ),
	'Intro CTA (after the real first paragraph) sits before the Stay Match card'
);

// --- Guard failures: no injection ---
echo "\n--- Guard failures ---\n";
$base = '<p>Some content.</p>';

hil_test_reset_guards();
$GLOBALS['hil_test_is_admin'] = true;
assert_true( $base === hil_seo_article_cta_filter( $base ), 'No injection when is_admin() is true' );

hil_test_reset_guards();
$GLOBALS['hil_test_is_feed'] = true;
assert_true( $base === hil_seo_article_cta_filter( $base ), 'No injection on a feed request' );

hil_test_reset_guards();
$GLOBALS['hil_test_is_singular'] = false;
assert_true( $base === hil_seo_article_cta_filter( $base ), 'No injection when is_singular( "post" ) is false (archives/homepage/pages)' );

hil_test_reset_guards();
$GLOBALS['hil_test_in_the_loop'] = false;
assert_true( $base === hil_seo_article_cta_filter( $base ), 'No injection when in_the_loop() is false' );

hil_test_reset_guards();
$GLOBALS['hil_test_is_main_query'] = false;
assert_true( $base === hil_seo_article_cta_filter( $base ), 'No injection when is_main_query() is false' );

hil_test_reset_guards();
$GLOBALS['hil_test_is_singular'] = false; // not singular, e.g. the blog homepage
assert_true( $base === hil_seo_article_cta_filter( $base ), 'No injection on the blog homepage / archives' );

echo "\n";
if ( $failures > 0 ) {
	echo "{$failures} assertion(s) failed.\n";
	exit( 1 );
}

echo "All assertions passed.\n";
exit( 0 );
