# Data model: Stable numbered pagination

**No database change.** No table, column, index or migration: pages are read by `OFFSET` over the
existing listing statement, and the count uses the availability condition's `joined` form from PR
#2848 (`f8311955ab`). Nothing for `pnpm --filter backend run migration:new` to scaffold.

## Entities

### Listing state (value, not stored)

| Field | Source | Notes |
| --- | --- | --- |
| listing | category (spec 214 resolve), `/catalog`, or landing page (spec 218) | the address `A` |
| filters | `filter[attr.<key>]` | none beyond a landing page's own ⇒ may be numbered |
| price bound | `minPrice` / `maxPrice` | present ⇒ not numbered |
| text query | `q` (`/catalog`) | present ⇒ not numbered |
| order | `sort` | absent / `relevance` / `-createdAt` = default; anything else ⇒ not numbered |
| page size | `limit` | 24 default (canonical); 48, 96 numbered, not canonical |
| view | `view` | presentation only |
| page | `page` | N ≥ 1 |

Derived (`contracts/listing-pages.md` §1): **numbered listing**, **canonical state**.

### Product count (Redis, `catalog`)

| Key | Value | Lifetime |
| --- | --- | --- |
| `b2b:catalog:product-count:v1:<sha256(channel, language, audience, category subtree ids \| null, sorted attribute filters)>` | integer ≥ 0, or the marker "unknown" after a timeout | `EX 300`; "unknown" `EX 60` |
| `b2b:catalog:allow-listed-orgs:v1:<channel>` | JSON array of organisation ids | `EX 300` |

Audience: `anon`, `auth`, or `org:<id>` when the organisation is in the channel's allow-listed set
(`contracts/storefront-api.md` §2). Derived cache state only: never written by an admin action, never
audited (Principle XIII does not apply), no invalidation event (the five-minute lifetime bounds a stale
count; the pages themselves are read live).

### Page information (API answer)

`ProductListPageInfo` — `page`, `pageSize`; `ProductCountResponse` — `totalItems | null`
(`contracts/storefront-api.md`).

## Validation rules

- `page`: integer, 1 ≤ N ≤ 25 000 (`PRODUCT_LIST_MAX_PAGE`); `limit` beside it ≤ 96
  (`PRODUCT_LIST_PAGE_MAX_LIMIT`); not combinable with `cursor`, `q`, `ids`,
  `changedSince`, a non-default ordering or a price bound (API: 400; storefront:
  `listing-pages.md` §2).
