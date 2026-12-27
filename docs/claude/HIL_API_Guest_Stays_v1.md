# Secure Guest Stay API v1

**Status:** MVP complete (UGSR Phase 4/P05, Dec 2026). See
[HIL_FEAT_Unified_Guest_Stay_Registry.md](HIL_FEAT_Unified_Guest_Stay_Registry.md) §7 for
the full design rationale. This is the first versioned, externally-authenticated API
surface in this repo.

All examples on this page are synthetic — no real secret, guest name, or property slug
mapping is shown. Treat every example value (`hil_live_...`, "Guest A", etc.) as a
placeholder only.

---

## Authentication

Every request requires:

```
Authorization: Bearer <token>
```

A token has the shape:

```
<prefix><clientKey>.<secret>
```

- `<prefix>` is `hil_live_` in production, `hil_test_` everywhere else (dev/preview/CI).
  A token minted in one environment is never valid in the other.
- `<clientKey>` is a random, non-secret lookup id. It identifies which `ApiClient` row to
  check but grants nothing on its own.
- `<secret>` is a high-entropy random value, never stored in plaintext server-side (only
  `sha256(secret + perClientSalt)` is persisted) and compared in constant time.

The token is shown **once**, at creation time, in the admin "Create API Client" response.
It cannot be retrieved again — if lost, revoke the client and create a new one.

### Every auth failure looks identical

Missing header, malformed token, wrong-environment prefix, unknown `clientKey`, wrong
secret, and a revoked client **all** return the exact same response:

```jsonc
// 401 Unauthorized
{ "error": "Unauthorized.", "code": "UNAUTHORIZED" }
```

Nothing in the response ever reveals *why* a token was rejected — in particular, a
revoked client's token is indistinguishable from an unknown or malformed one.

---

## Endpoints

### `GET /api/v1/guest-stays/by-property/{propertySlug}`

The current authorized occupancy of one booked listing.

```jsonc
// GET /api/v1/guest-stays/by-property/spacious-2-bedroom
// 200 OK
{
  "propertyId": "spacious-2-bedroom",
  "occupancyStatus": "in_house",
  "guest": { "firstName": "Guest A" },
  "checkOutDate": "2026-12-28",
  "asOf": "2026-12-26T09:00:00+08:00"
}
```

When the property is vacant or under a maintenance block, `guest` and `checkOutDate` are
omitted entirely:

```jsonc
// 200 OK
{
  "propertyId": "cozy-1-bedroom",
  "occupancyStatus": "vacant",
  "asOf": "2026-12-26T09:00:00+08:00"
}
```

`occupancyStatus` is one of: `vacant` | `arriving_today` | `in_house` | `departing_today` | `maintenance`.

### `GET /api/v1/guest-stays/by-house/{houseCode}`

The current authorized occupancy of every member listing of one physical house the
client is scoped to. `houseCode` is `B34` or `B38`.

```jsonc
// GET /api/v1/guest-stays/by-house/B38
// 200 OK
{
  "houseCode": "B38",
  "listings": [
    { "propertyId": "mickey-in-lipa--family-staycation--sleeps-7", "occupancyStatus": "vacant" },
    {
      "propertyId": "mickey-in-lipa--family-house--sleeps-11",
      "occupancyStatus": "in_house",
      "guest": { "firstName": "Guest A" },
      "checkOutDate": "2026-12-28"
    },
    { "propertyId": "mickey-in-lipa--full-family-house--sleeps-15", "occupancyStatus": "vacant" }
  ],
  "asOf": "2026-12-26T09:00:00+08:00"
}
```

If the client is scoped to only *some* of a house's listings, `listings` contains only
the ones it's scoped to — never the others.

---

## Property / house scoping

Every client is scoped server-side to one or more properties (set by an admin at
creation time). A client-supplied slug/code is never trusted on its own.

```jsonc
// GET /api/v1/guest-stays/by-property/cozy-1-bedroom
// with a token scoped only to spacious-2-bedroom
// 403 Forbidden
{ "error": "This client is not authorized for this property.", "code": "FORBIDDEN_PROPERTY" }
```

An **unknown** property slug or house code returns the identical `403
FORBIDDEN_PROPERTY` response — never distinguished from "real property, wrong scope."
This is deliberate: a different response shape for "doesn't exist" vs. "exists but
you're not scoped to it" would let a client enumerate valid slugs it has no access to.

---

## Minimal response payload — what's never included

By design, no response from either endpoint ever includes: last name, phone number
(including the last 4 digits), email, financial data, admin notes, `credentialRef`,
`lockAssignmentStatus`, `welcomeMessage`, `externalReservationCode`, `fieldProvenance`,
or `bookingId`. A stay whose `reservationStatus` is `needs_review` or `cancelled`, or
that has been merged into another stay, is **never** reported as an authorized
occupancy — it reports as `vacant`.

---

## Vacant vs. maintenance

`maintenance` is derived from an active `AvailabilityBlock` on that property, for these
reasons only: `maintenance`, `repair`, `deep_cleaning`, `pest_control`. Every other block
reason (`owner_use`, `temporary_hold`, `personal_reservation`, `other`,
`inventory_group`) reports as `vacant` to this API — none of them mean "an authorized
guest is present," and this API has no status slot for "owner is here."

An active authorized stay always takes precedence over a maintenance block.

---

## Freshness, rate limits, caching

- `asOf` reflects when the response was generated — not a guarantee of real-time
  accuracy. Airbnb-sourced occupancy inherits the existing iCal sync's real-world latency
  (on-demand + ~15-minute best-effort cron).
- Every response — success or error — carries `Cache-Control: private, no-store`.
- Rate limits (rolling 60-second window):
  - **60 requests/minute** per authenticated client.
  - **30 requests/minute** per source IP, for calls that never resolved to a valid
    client (missing/malformed/wrong/revoked token) — a guard against credential
    brute-forcing, independent of any client's own budget.

```jsonc
// 429 Too Many Requests
{ "error": "Too many requests.", "code": "RATE_LIMITED" }
```

---

## Error codes

| HTTP status | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | Any auth failure (see above) — always the same body |
| 403 | `FORBIDDEN_PROPERTY` | Unknown or out-of-scope property slug / house code |
| 429 | `RATE_LIMITED` | Rate limit exceeded |
| 500 | `INTERNAL_ERROR` | Unexpected server error |

Every error body has the shape `{ "error": string, "code": string }`.

---

## Audit logging

Every call — successful or denied — writes one `ApiAccessLog` row: the resolved
`apiClientId` (or `null` if auth failed), the resolved `propertyId` where applicable, the
`outcome` (`ok` | `unauthorized` | `forbidden_property` | `rate_limited` | `error`), and a
salted SHA-256 hash of the caller's IP. The raw IP is never stored.

---

## Admin: issuing and revoking credentials

`/admin/guest-stays/api-clients` (requires the `guestStays` admin permission):

- **Create a client** — name + one or more properties. The bearer token is returned
  once, in the creation response only, and is never retrievable again.
- **Revoke a client** — takes effect on that client's very next call; nothing is cached,
  so there is nothing to invalidate.
- **View a client's recent access log** — a read-only tail, for noticing an unexpected
  `forbidden_property` spike quickly.

There is no "edit scope" action — narrowing or widening a client's property scope is a
revoke-and-recreate at MVP (§7.8).
