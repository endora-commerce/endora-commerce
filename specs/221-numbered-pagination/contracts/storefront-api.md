# Contract: the storefront product listing with `page`, and the product count

**Owner**: `catalog` (`packages/modules/catalog/src/backend/routes.public.ts`); schemas in
`packages/contracts/src/catalog.ts`. **Change kind**: additive — one optional request parameter, one
optional answer member, one new read. Spec: FR-040 – FR-046, FR-050 – FR-052.

## 1. `GET /api/v1/catalog/products` — `page`

| Parameter | Type | Rule |
| --- | --- | --- |
| `page` | integer | `1 ≤ page ≤ PRODUCT_LIST_MAX_PAGE` (25 000). Optional; absent ⇒ exactly today's listing. |
| `limit` with `page` | integer | `1 ≤ limit ≤ PRODUCT_LIST_PAGE_MAX_LIMIT` (96, the largest page size the storefront offers); absent ⇒ the listing's default (50). Without `page`, `limit` keeps its rule (1 – 200). |

```ts
// packages/contracts/src/catalog.ts — additions
/** Spec 221 — the largest page number a listing accepts. */
export const PRODUCT_LIST_MAX_PAGE = 25_000;
/** Spec 221 — the largest `limit` accepted beside `page`; bounds a page's offset at 2.4 million rows. */
export const PRODUCT_LIST_PAGE_MAX_LIMIT = 96;
export const productListPageSchema = z.coerce.number().int().min(1).max(PRODUCT_LIST_MAX_PAGE);
// productListQuerySchema gains `page: productListPageSchema.optional()` and one refinement (path ['page']):
//   page !== undefined ⇒ cursor, q, ids, changedSince, minPrice, maxPrice absent
//                        and sort ∈ { absent, 'relevance', '-createdAt' }
// and a second refinement (path ['limit']):
//   page !== undefined ⇒ limit absent or ≤ PRODUCT_LIST_PAGE_MAX_LIMIT

export const productListPageInfoSchema = z.object({
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
});
```

**Refusals** — `400 VALIDATION_FAILED`, `details: [{ path, issue }]`, `path` = `page` unless stated:

| Request | `issue` |
| --- | --- |
| `page` not an integer, `< 1`, `> 25 000`, or repeated | `must be an integer between 1 and 25000` |
| `page` with `cursor`, `q`, `ids` or `changedSince` | `cannot be combined with <name>` |
| `page` with `sort` other than `relevance` / `-createdAt`, or with `minPrice` / `maxPrice` | `is available with the default ordering only` |
| `page` with `limit` > 96 | (`path: 'limit'`) `must be at most 96 with page` |

The hand parser (`parseListQuery`) applies the schema for `page` rather than dropping a malformed
value: a caller asking for a page is a program, and silently answering page 1 would hide its bug (as
`?ids=`, issue #590). `filter[category]` and `filter[attr.<key>]` are honoured with `page` — the API
stays generic; which listings the reference storefront numbers is its own rule
(`listing-pages.md` §1).

**Answer**: the existing envelope plus `pageInfo`, present iff the request carried `page`:

```jsonc
{
  "data": [ /* ProductSummary × the page */ ],
  "pagination": { "cursor": "…", "hasMore": true, "limit": 24 },   // cursor continues after the page
  "capabilities": { "priceOrdering": true },
  "pageInfo": { "page": 3, "pageSize": 24 }
}
```

- The page is the default listing statement (`created_at desc, id desc`, availability in its filter
  form) with `limit pageSize + 1 offset (page − 1) × pageSize`; `hasMore` from the extra row.
- Past the last page ⇒ `200`, `data: []`, `hasMore: false` (FR-043).
- **Short-circuit on a known count** (FR-043): before reading, the route looks up the count cache
  (§2) for the request's key — a read only, never a computation. A cached count `C` and
  `(page − 1) × limit ≥ C` ⇒ the past-the-end answer without a product statement. A cached count that
  is stale low (the listing grew since) answers a page that now exists as past the end until the count
  expires (≤ 5 minutes). No cached count, or a remembered "unknown" ⇒ the page is read as usual; the
  request never waits for a count.
- No count is taken: `pageInfo` has no total. The number of pages is the count read's (§2).
- The statement runs under `statement_timeout` 5 s (`set_config(…, true)` inside its transaction, the
  precedent of spec 208's attribute-filter bound in `catalog-admin.service.ts`); hitting it fails the
  request with the ordinary server error, as any failed listing read does today — no new error code
  (FR-050, coordinator's ruling).
- `x-search-backend: postgres` always (FR-044).

## 2. `GET /api/v1/catalog/product-count` — new

| Parameter | Rule |
| --- | --- |
| `filter[category]`, `filter[attr.<key>]` | read by `parseListingFilterQuery`, with the listing's meaning; anything else is ignored |

```ts
export const productCountResponseSchema = z.object({
  /** Products the caller may see in this listing, at most five minutes old; null = not computed in time. */
  totalItems: z.number().int().nonnegative().nullable(),
});
```

- Not under `/catalog/products/…`, where a product slug `count` would collide with
  `/products/:idOrSlug`.
- The count is `select count(*)` over the listing's narrowing with the availability condition's
  `joined(alias)` form (PR #2848, `f8311955ab`; the same form now serves the filter counts), under `statement_timeout` 5 s; a timeout answers
  `200 { totalItems: null }` (FR-050) — the storefront then renders previous/next only.
- Cached in Redis: `b2b:catalog:product-count:v1:<sha256(channel, language, audience, category
  subtree ids | null, sorted attribute filters)>`, `EX 300` (FR-051). A count that hit the time limit
  is stored as unknown with `EX 60` and answered `null` until then, so a listing whose count cannot
  finish costs one 5 s attempt per minute per key, not one per request. Redis unavailable ⇒ computed
  per request (in-process sharing still applies), not stored.
- Concurrent cold requests in one process share one computation (an in-process map of promises keyed
  like the cache). No cross-process lock: at most one computation per process per key, each bounded by
  the 5 s limit.
- **Audience** (FR-013): `anon`; `auth` for a signed-in caller; `org:<id>` **only** when the caller's
  organisation is named on an effective allow-list of the channel. Why that suffices: the audience rule
  (`audienceCaseSql`, `product-availability.sql.ts`) lets an organisation see more than any signed-in
  buyer only through an allow-list naming it (`organization_restricted` without an allow-list is shown
  to nobody). How it is known: one statement collects the organisation ids named in
  `allowed_organization_ids` of products and of the channel's `product_channel_scopes` rows (38 ms on
  the benchmark, research R-3), cached per channel in Redis for the same five minutes
  (`b2b:catalog:allow-listed-orgs:v1:<channel>`). It over-approximates (a product row overridden by a
  channel scope still contributes), which only costs an extra key, never a wrong count. An
  organisation added to an allow-list is counted under `auth` for at most those five minutes — its
  count can be short by the newly allowed products until then; its pages are read live and are right.
- `markPersonalisedPricing` is not called: the answer holds no price.

## 3. Rate limit (FR-052) — verified in the code

Both reads are under the platform's global limiter: `@fastify/rate-limit` registered on the root
instance with no route exemption, `max: options.rateLimitMax ?? 1000` per `timeWindow: '1 minute'`
(`packages/platform/src/http/server.ts` lines 205 – 209), keyed by the client address Fastify
resolves under the trusted-proxy setting; the backend entry reads `BACKEND_RATE_LIMIT_MAX` and
`BACKEND_RATE_LIMIT_DISABLED` (`backend/src/index.ts` lines 55 – 64, passed on lines 78 – 79). Neither
route sets a route-level `config.rateLimit`. The reference storefront's listing calls
(`storefront/lib/api/catalog.ts`) do not forward the visitor's address (only the form handlers do,
e.g. `storefront/lib/api/forms.ts` line 109), so through the storefront the limit is one shared
ceiling for all visitors. The per-request bounds — `page` ≤ 25 000, `limit` ≤ 96, the known-count
short-circuit, the 5 s limit, the count cache and its 60 s "unknown" — are what this feature relies
on; per-visitor limiting through the storefront would need the storefront to forward the visitor's
address on these calls and the backend to trust the storefront as a proxy, which is out of scope.

## 4. Compatibility

- Without `page`, request and answer are byte-for-byte today's (SC-006).
- `productListPageInfoSchema`, `productCountResponseSchema` are new types; `productListQuerySchema`
  gains an optional member (`specs/conventions/contract-surface.md` § Directions).
- An older backend ignores `page` (the parser drops unknown parameters) and answers `404` for
  `product-count`: a storefront that receives no `pageInfo` falls back to cursor pagination for that
  render (`listing-pages.md` §5).
