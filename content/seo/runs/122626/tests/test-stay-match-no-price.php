<?php
/**
 * Standalone test for content/seo/runs/122626/hil-stay-match.php (v1.0.4).
 *
 * Loads the plugin's pure rendering functions with minimal WordPress stubs
 * (no WP install needed) and asserts none of the single/double/ladder tiers
 * render any price text, while the card markup, property names and
 * hil_sm=-tagged links still render.
 *
 * Run: php content/seo/runs/122626/tests/test-stay-match-no-price.php
 */

define('ABSPATH', __DIR__ . '/');
define('HOUR_IN_SECONDS', 3600);

$GLOBALS['__hil_sm_test_transients'] = [];
$GLOBALS['__hil_sm_test_options'] = [];

function esc_html($text) { return htmlspecialchars((string) $text, ENT_QUOTES); }
function esc_attr($text) { return htmlspecialchars((string) $text, ENT_QUOTES); }
function esc_url($url) { return htmlspecialchars((string) $url, ENT_QUOTES); }

function add_query_arg($args, $url) {
  $sep = (strpos($url, '?') === false) ? '?' : '&';
  return $url . $sep . http_build_query($args);
}

function get_transient($key) {
  return $GLOBALS['__hil_sm_test_transients'][$key] ?? false;
}
function set_transient($key, $value, $expiration) {
  $GLOBALS['__hil_sm_test_transients'][$key] = $value;
}
function get_option($key, $default = false) {
  return $GLOBALS['__hil_sm_test_options'][$key] ?? $default;
}
function update_option($key, $value, $autoload = true) {
  $GLOBALS['__hil_sm_test_options'][$key] = $value;
}

// Not exercised by this test (feed is injected via the transient), but the
// plugin file references these WP functions at the top level (register hooks,
// meta box) so they must exist to include the file without fatal errors.
function add_action($hook, $callback, $priority = 10, $args = 1) {}
function add_filter($hook, $callback, $priority = 10, $args = 1) {}
function register_post_meta($type, $name, $args) {}
function wp_nonce_field($action, $name) {}
function wp_remote_get($url, $args = []) { return new WP_Error(); }
function is_wp_error($thing) { return $thing instanceof WP_Error; }
function wp_remote_retrieve_response_code($response) { return 0; }
function wp_remote_retrieve_body($response) { return ''; }
class WP_Error {}

require __DIR__ . '/../hil-stay-match.php';

$failures = [];
function assertTrue($cond, $label) {
  global $failures;
  if (!$cond) $failures[] = $label;
}
function assertNotContains($needle, $haystack, $label) {
  global $failures;
  if (strpos($haystack, $needle) !== false) $failures[] = "$label (found '$needle')";
}
function assertContains($needle, $haystack, $label) {
  global $failures;
  if (strpos($haystack, $needle) === false) $failures[] = "$label (missing '$needle')";
}

$properties = [
  [
    'slug' => 'spacious-2-bedroom',
    'name' => 'Spacious 2BR Getaway',
    'url' => 'https://haveninlipa.com/properties/spacious-2-bedroom',
    'bookUrl' => 'https://haveninlipa.com/properties/spacious-2-bedroom/book',
    'pricePerNight' => 2800,
    'priceFrom' => true,
    'bestForSegments' => [
      ['title' => 'Barkada trips, 6 to 10 people', 'body' => 'Sleeping ten in this unit is comfortable, not crammed.'],
    ],
  ],
  [
    'slug' => 'mickey-in-lipa--full-family-house--sleeps-15',
    'name' => 'Mickey in Lipa — Sleeps 15',
    'url' => 'https://haveninlipa.com/properties/mickey-in-lipa--full-family-house--sleeps-15',
    'bookUrl' => 'https://haveninlipa.com/properties/mickey-in-lipa--full-family-house--sleeps-15/book',
    'pricePerNight' => 6500,
    'priceFrom' => true,
    'bestForSegments' => [
      ['title' => 'Barkada reunions, 12 to 15 people', 'body' => 'The entire house across two floors fits a full barkada reunion.'],
    ],
  ],
  [
    'slug' => 'cozy-1-bedroom',
    'name' => 'Cozy 1BR Haven',
    'url' => 'https://haveninlipa.com/properties/cozy-1-bedroom',
    'bookUrl' => 'https://haveninlipa.com/properties/cozy-1-bedroom/book',
    'pricePerNight' => 1500,
    'priceFrom' => true,
    'bestForSegments' => [
      ['title' => 'Couples on a weekend getaway', 'body' => 'The 1BR is the right size for two people who want privacy.'],
    ],
  ],
];

$priceMarkers = ['hil-sm-price', '&#8369;', '₱', '/night'];

function checkNoPriceMarkers($html, $tierLabel, $priceMarkers) {
  foreach ($priceMarkers as $marker) {
    assertNotContains($marker, $html, "$tierLabel must not contain price marker");
  }
}

// --- Single tier: one property, intent matching its only segment strongly ---
set_transient(HIL_SM_TRANSIENT, [$properties[0]], HOUR_IN_SECONDS);
$singleHtml = hil_sm_render('barkada trips 6 to 10 people', 'test-post');
checkNoPriceMarkers($singleHtml, 'single tier', $priceMarkers);
assertContains('hil-sm-single', $singleHtml, 'single tier renders the single-tier wrapper');
assertContains('Spacious 2BR Getaway', $singleHtml, 'single tier shows property name');
assertContains('hil_sm=property&amp;hil_sm_post=test-post', $singleHtml, 'single tier property link carries hil_sm params');
assertContains('hil_sm=book&amp;hil_sm_post=test-post', $singleHtml, 'single tier book link carries hil_sm params');

// --- Double tier: two properties with middling, tied-ish scores ---
set_transient(HIL_SM_TRANSIENT, $properties, HOUR_IN_SECONDS);
$doubleHtml = hil_sm_render('barkada trip for a group', 'test-post-2');
checkNoPriceMarkers($doubleHtml, 'double tier', $priceMarkers);
assertContains('hil-sm-double', $doubleHtml, 'double tier renders the double-tier wrapper');
assertContains('hil_sm_post=test-post-2', $doubleHtml, 'double tier links carry hil_sm_post');

// --- Ladder tier: no segment matches at all (empty bestForSegments) → full ladder ---
$noMatchProperties = array_map(function ($p) {
  $p['bestForSegments'] = [];
  return $p;
}, $properties);
set_transient(HIL_SM_TRANSIENT, $noMatchProperties, HOUR_IN_SECONDS);
$ladderHtml = hil_sm_render('completely unrelated phrase xyz', 'test-post-3');
checkNoPriceMarkers($ladderHtml, 'ladder tier', $priceMarkers);
assertContains('hil-sm-ladder', $ladderHtml, 'ladder tier renders the ladder wrapper');
assertContains('Spacious 2BR Getaway', $ladderHtml, 'ladder tier lists property names');
assertContains('&rsaquo;', $ladderHtml, 'ladder tier item still has the trailing chevron');
assertNotContains(' &mdash; ', $ladderHtml, 'ladder tier item has no dangling em-dash separator');

// --- No-feed safety-net ladder (feed never fetched) ---
$GLOBALS['__hil_sm_test_transients'] = [];
$GLOBALS['__hil_sm_test_options'] = [];
$noFeedHtml = hil_sm_render('anything', 'test-post-4');
checkNoPriceMarkers($noFeedHtml, 'no-feed safety-net ladder', $priceMarkers);
assertContains('hil-sm-ladder', $noFeedHtml, 'no-feed ladder renders the ladder wrapper');
assertContains('Cozy 1BR Haven', $noFeedHtml, 'no-feed ladder lists the hardcoded names');

if ($failures) {
  fwrite(STDERR, "FAILED (" . count($failures) . "):\n");
  foreach ($failures as $f) fwrite(STDERR, "  - $f\n");
  exit(1);
}

echo "OK: all Stay Match tiers render with no price markers.\n";
exit(0);
