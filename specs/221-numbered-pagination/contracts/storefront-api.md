# Contract: the storefront product listing with `page`

**Owner**: `catalog` (route `GET /api/v1/catalog/products`,
`packages/modules/catalog/src/backend/routes.public.ts`); schemas in
`packages/contracts/src/catalog.ts`. **Change kind**: additive (an optional request parameter, an
optional answer member). Spec: FR-040 – FR-045.

## 1. Request

One new optional query parameter. Everything else is unchanged.

| Parameter | Type | Rule |
| --- | --- | --- |
| `page` | integer | `1 ≤ page ≤ PRODUCT_LIST_MAX_PAGE` (25 000). Optional; absent ⇒ the listing is exactly today's. |
| `limit` (with `page`) | integer | one of `PRODUCT_LIST_PAGE_SIZES` (24, 48, 96); absent ⇒ 24. Without `page`, `limit` is unchanged (1 – 200, default 50). |

```ts
// packages/contracts/src/catalog.ts — additions
/**
 * Spec 221 — the largest page number a listing accepts, and the most page boundaries `catalog`
 * keeps for one series; above it the request is refused.
 */
export const PRODUCT_LIST_MAX_PAGE = 25_000;
/** Spec 221 — the page sizes a numbered listing is cut by; each is one cached series. */
export const PRODUCT_LIST_PAGE_SIZES = [24, 48, 96] as const;

export const productListPageSchema = z.coerce.number().int().min(1).max(PRODUCT_LIST_MAX_PAGE);

// productListQuerySchema gains:
//   page: productListPageSchema.optional(),
// and one refinement:
//   page !== undefined ⇒ cursor, q, ids, changedSince, minPrice, maxPrice are all absent
//                        and sort ∈ { absent, 'relevance', '-createdAt' }        (path ['page'])
//   page !== undefined ⇒ limit ∈ { absent, ...PRODUCT_LIST_PAGE_SIZES }         (path ['limit'])
```

**Refusals** — `400 VALIDATION_FAILED`, `details: [{ path, issue }]`, `path` = `page` unless stated:

| Request | `issue` |
| --- | --- |
| `page` not an integer, `< 1` or `> 25 000`, or repeated | `must be an integer between 1 and 25000` |
| `page` with `cursor` | `cannot be combined with cursor` |
| `page` with `q` | `cannot be combined with q` |
| `page` with `ids` | `cannot be combined with ids` |
| `page` with `changedSince` | `cannot be combined with changedSince` |
| `page` with `sort=price` / `sort=-price`, `minPrice` or `maxPrice` | `is not available with a price ordering or a price range` |
| `page` with `sort=name` / `sort=-name` | `is available with the default ordering only` |
| `page` with a `limit` other than 24, 48 or 96 | (`path: 'limit'`) `must be 24, 48 or 96 with page` |

The route parses by hand today (`parseListQuery`); it MUST apply `productListPageSchema` and the
refinement for `page` rather than dropping a malformed value as it drops other malformed parameters:
a caller asking for a page number is a program, and silently answering page 1 would hide its bug (the
same reasoning as `?ids=`, issue #590).

`page` is honoured with: `filter[category]`, `filter[attr.<key>]`, `sort` absent, `relevance` or
`-createdAt` (without `q` all three are the default order `created_at desc, id desc`, `#keysetFor`),
`limit` ∈ {24, 48, 96}, `currency`.

**Why the page sizes are fixed**: the page size is part of the page map's key, and the route is public
and anonymous. Any `limit` would let one caller multiply the cached series of a listing by 200 and,
at `limit=1`, ask for one boundary per product (168 260 for the benchmark category, ~4 MB as stored,
~10 MB as JSON). Three sizes bound a listing state to three maps per audience and a map to 25 000
boundaries (600 KB; `contracts/page-map.md` §2).

## 2. Answer

```ts
// packages/contracts/src/catalog.ts — additions
export const productListPageInfoSchema = z.object({
  /** The page asked for — also when it is past the last page. */
  page: z.number().int().positive(),
  /** The page size the series is cut by (the request's `limit`). */
  pageSize: z.number().int().positive(),
  /** Pages in the series for this caller (at most 25 000); 0 for an empty listing. */
  totalPages: z.number().int().nonnegative(),
  /**
   * Products in the series for this caller, as of the series' page boundaries — at most ten
   * minutes old (spec 221 FR-051). Not a live count.
   */
  totalItems: z.number().int().nonnegative(),
});
export type ProductListPageInfo = z.infer<typeof productListPageInfoSchema>;
```

The answer with `page` is the existing envelope plus `pageInfo`:

```jsonc
{
  "data": [ /* ProductSummary × the page */ ],
  "pagination": {
    "cursor": "…",      // continues after the page's last product (same cursor format as today), null on the last page
    "hasMore": true,    // page < totalPages (or more products after page 25 000)
    "limit": 24
  },
  "capabilities": { "priceOrdering": true },
  "pageInfo": { "page": 3, "pageSize": 24, "totalPages": 7011, "totalItems": 168260 }
}
```

- `pageInfo` is present only when the request carried `page`. It is absent for `page: 1` when boundary
  computations are saturated (FR-054): the answer is then the one without `page`, and a consumer falls
  back to the cursor for that render, as with an older backend (§3).
- `page > totalPages` ⇒ `200`, `data: []`, `pagination: { cursor: null, hasMore: false, limit }`,
  `pageInfo` filled (FR-043). `totalPages = 0` for an empty listing; page 1 of an empty listing is the
  same answer with `page: 1`.
- A page between stale boundaries may hold up to `2 × pageSize` products (FR-051, FR-052); `data` holds
  them all, in order. Consumers MUST NOT assume `data.length === pageSize`.
- Response headers: `x-search-backend: postgres` always (FR-044); `markPersonalisedPricing` as today.
- The storefront's `ListProductsResponse` (`storefront/lib/api/catalog.ts`) gains
  `pageInfo?: ProductListPageInfo`, and `ListProductsQuery` gains `page?: number`.

## 3. Compatibility

- Without `page`, request and answer are byte-for-byte today's (SC-006; existing contract tests run
  unchanged).
- `ProductListPageInfo` is a new type; `productListQuerySchema` gains an optional member — both
  compatible in their directions (`specs/conventions/contract-surface.md` § Directions).
- Older backends ignore `page` (the hand parser drops unknown parameters): a storefront that sends
  `page` and receives no `pageInfo` MUST fall back to cursor pagination for that render and canonicalise
  as today. The reference storefront does (`contracts/listing-pages.md` §5).

## 4. Errors and limits not changed

`FILTER_NOT_ALLOWED`, `PRICE_RANGE_INVALID`, `PRICE_ORDERING_UNAVAILABLE` and the `limit` cap without
`page` are unchanged and are checked as today. One existing code gains a use: `429 RATE_LIMITED` with
`Retry-After` when the process's boundary computations are saturated (`contracts/page-map.md` §5) — for
`page` ≥ 2 only; page 1 falls back to the answer without `pageInfo`.
