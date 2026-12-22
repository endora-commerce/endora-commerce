# Data model: Stable numbered pagination

**No database change.** This feature adds no table, no column, no index and no migration: the page
map is derived cache state in Redis, and the one statement shape that needed an index to be cheap is
served by the existing `products_created_at_index` once it carries plain range bounds (research R-3,
point 4). Nothing for `pnpm --filter backend run migration:new` to scaffold.

## Entities

### Listing state (value, not stored)

| Field | Source | Notes |
| --- | --- | --- |
| listing | category (spec 214 resolve: `categoryId`, `globalKey`) or landing page (spec 218) | the address `A` |
| filters | `filter[attr.<key>]` values, canonicalised (sorted keys, sorted values) | a landing page's own filters included |
| price bound | `minPrice` / `maxPrice` | present ⇒ not numbered |
| order | `sort` | absent / `relevance` / `-createdAt` = the default ordering (`isDefaultListingOrder`); `name`, `-name`, `price`, `-price` ⇒ not numbered |
| page size | `limit` | 24 (default), 48 or 96 with `page`; without `page`, the API's 1 – 200 (default 50) |
| view | `view` | presentation only; not part of the state |
| page | `page` | N ≥ 1 |

Derived (`contracts/listing-pages.md` §1): **numbered state** (`isNumberedListingState`) and
**canonical state** (`isCanonicalListingState`).

### Page map (Redis, `catalog`)

Key and value as `contracts/page-map.md` §1 – §2.

| Field | Type | Meaning |
| --- | --- | --- |
| `v` | `1` | value format version (bumping it orphans old keys, which expire) |
| `builtAt` | ISO timestamp | when the build statement ran |
| `totalItems` | integer ≥ 0 | products in the series for the key's audience at `builtAt` |
| `pageSize` | 24, 48 or 96 | equal to the key's page size |
| `ends` | packed `(created_at ms, id)`, 24 bytes each | the last product of pages 1 … P−1, at most 24 999; `P = ceil(totalItems / pageSize)`, numbered up to 25 000 |

Lifecycle: created on first need; read on every `page` request of its key; rebuilt when older than ten
minutes (detached) or when a page overflows, comes back empty or is overshot (inline, at most once per
minute); expires 30 minutes after its last build. Never written by an admin action; never audited
(derived state, Principle XIII does not apply).

Size: 24 bytes per boundary — 168 KB at 7 011 pages, 600 KB at the 25 000-page cap; all maps together
within a 64 MB budget of the shared Redis, and a 16 MB per-process fallback (`contracts/page-map.md`
§2, §5).

Isolation: the audience is part of the key (`anon`, `auth`, `org:<id>`), so a map is only ever read for
the audience it was computed for (Principle XI; `contracts/page-map.md` §6.3). The value holds product
ids and sort keys only and never leaves the backend.

### Page information (API answer, `@endora-commerce/contracts`)

`ProductListPageInfo` — `page`, `pageSize`, `totalPages`, `totalItems`
(`contracts/storefront-api.md` §2). Present only when the request carried `page`.

## State transitions

None stored. A listing page's head is spec 220's `resolvePageHead` over page N's own head S and the
other owners' inputs — `contracts/listing-pages.md` §3.

## Validation rules

- `page`: integer, 1 ≤ N ≤ 25 000 (`PRODUCT_LIST_MAX_PAGE`); not combinable with `cursor`, `q`, `ids`,
  `changedSince`, a name or price ordering or a price bound; `limit` with it ∈ {24, 48, 96} (API: 400;
  storefront: §2 of `listing-pages.md`).
- A page map's `pageSize` must equal its key's; a value that fails to parse or has another `v` is
  treated as absent (rebuilt).
