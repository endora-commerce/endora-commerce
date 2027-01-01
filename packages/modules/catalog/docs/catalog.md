---
title: Catalog
sidebar_label: Catalog
description: Products, variants, categories, attributes, sales channels
---

# Catalog (`catalog`)

The product catalog: Products, ProductVariants, Categories,
ProductAttributes, and the products' per-Sales-Channel scopes (the Sales
Channel itself is the platform's). Owns all read paths the storefront
depends on and the admin-side authoring surface.

## Public surface

Admin routes are gated by `catalog:read` (list / get) /
`catalog:write` (mutations).

The storefront reads that carry a price — the product list, the product detail and
`/products/:idOrSlug/links` — accept `?currency=` (an ISO 4217 code). The response is priced in
that currency when the Sales Channel offers it, and in the channel's default currency
otherwise; every price names its currency either way. A malformed code is refused with
`400 VALIDATION_FAILED`.

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `GET /api/v1/catalog/products` | storefront / API key | List/search/filter products in the active Sales Channel; `?page=` reads one numbered page of the default ordering — see [Numbered pages](#numbered-pages) |
| `GET /api/v1/catalog/products/:idOrSlug` | storefront | Product detail (no amount where the viewer's price display mode is *None*); `?include=content` adds the product's Page Builder content ([Product content](./catalog/product-content.md)); `?formerSlug=accept` also finds it by a Global key it had before ([Blocks keep the product](./catalog/url-keys-and-redirects.md#blocks-keep-the-product)) |
| `GET /api/v1/catalog/categories` | storefront | Nested category tree |
| `GET /api/v1/catalog/categories/:id/content` | storefront | One category's page content, resolved to the caller's language |
| `GET /api/v1/catalog/filters?q&filter[category]&filter[attr.<key>]` | storefront | Filterable attributes for the active Sales Channel, with option counts over the products the listing beside them shows: the caller's visible products, narrowed by the same `q`, `filter[category]` and `filter[attr.<key>]` as `GET /api/v1/catalog/products` — see [Facet counts](#facet-counts) |
| `GET /api/v1/catalog/product-count?filter[category]&filter[attr.<key>]` | storefront | How many products the listing narrowed by the same `filter[category]` and `filter[attr.<key>]` holds for the caller, at most five minutes old: `{ totalItems }`, `null` when it could not be counted in time — see [Product count](#product-count) |
| `GET /api/v1/catalog/sitemap.xml` | storefront, crawlers | The sitemap index, served by `seo` |
| `GET /api/v1/admin/catalog/products?status&archived&categoryId&salesChannelId&stock` | admin | Admin product list. `status` is `active` or `inactive` (any other value: `400 VALIDATION_FAILED`); `archived` is `exclude` (default), `include` or `only` — the legacy `includeArchived=1` means `include`. `counts` is `{ all, active, inactive, archived }` — see *Product status and archiving*. `categoryId`, `salesChannelId`, `stock` and `filter[attr.<key>]` narrow the list — see *Filtering the product list* |
| `GET /api/v1/admin/catalog/products/:id` | admin | Product detail |
| `POST /api/v1/admin/catalog/products` | admin | Create product (`type` immutable post-create; `sku` is editable) |
| `PATCH /api/v1/admin/catalog/products/:id` | admin | Update (incl. `sku`); writes an audit row with stateBefore / stateAfter; refuses with `409 SKU_ALREADY_EXISTS` (token `held_by_product` or `held_by_variant`, `details.sku`) if the new SKU already belongs to another product or a variant |
| `DELETE /api/v1/admin/catalog/products/:id` | admin | Delete (soft) — not the Archive action; frees the SKUs of the product and its variants ([below](#a-deleted-product-frees-its-sku)) |
| `POST /api/v1/admin/catalog/products/:id/archive` | admin (`catalog:write`) | Archive one product — see *Product status and archiving* |
| `POST /api/v1/admin/catalog/products/:id/restore` | admin (`catalog:write`) | Restore one archived product |
| `GET`, `POST /api/v1/admin/catalog/products/list-views`; `PATCH`, `DELETE …/list-views/:id` | admin | Saved views on the product list — see *Saved views* below |
| `GET /api/v1/admin/catalog/bulk-operations`, `GET …/bulk-operations/:id` | admin (`catalog:read`) | The background bulk operations and one operation's per-product outcome |
| `POST /api/v1/admin/catalog/bulk-operations/:id/undo` | admin (`catalog:write`) | Undo a finished bulk operation; refused with `409 BULK_OPERATION_RUNNING` while it is pending or running, `409 BULK_OPERATION_ALREADY_REVERTED` once undone and `409 BULK_OPERATION_NOT_REVERSIBLE` when there is nothing to restore or the edit changed sales channels or categories, which an undo cannot put back (until issue #501 all three were `409 VERSION_CONFLICT`) |
| `GET /api/v1/admin/catalog/attributes` | admin | List attributes |
| `GET /api/v1/admin/catalog/attributes/by-flag?flag=isPromoRule\|isComparable\|...` | admin | Picker payload — every attribute carrying the requested flag: `id`, `key`, `label`, `labelDefault`, `valueType`, `isVariantAxis`, and `options: [{ value, label, labelDefault }]` for select, multiselect and enum attributes |
| `GET /api/v1/admin/catalog/attributes/:idOrKey` | admin | Single attribute read |
| `POST /api/v1/admin/catalog/attributes` | admin | Create attribute (accepts the new flags + inline `options[]` for select-style types) |
| `PATCH /api/v1/admin/catalog/attributes/:key` | admin | Hot-toggle `isFilterable` / `isSearchable` / `isVariantAxis` / `isPromoRule` / `isPriceRule` / `isComparable` / `isVisibleOnProductPage` / `isRequired` / `filterPosition` (re-emits `attribute.updated.v1`) |
| `GET /api/v1/admin/catalog/attributes/:idOrKey/usage` | admin | What deleting the attribute would meet — set memberships, product values, product content ([Attributes](./catalog/attributes.md#deleting-an-attribute)) |
| `DELETE /api/v1/admin/catalog/attributes/:idOrKey` | admin | Delete an attribute of any type; refused with `409` while an Attribute Set contains it or a live product holds a value for it (on the product, per sales channel or on a variant) |
| `GET /api/v1/admin/catalog/attributes/:idOrKey/options` | admin | List option-list rows for select/enum/multiselect attributes |
| `POST /api/v1/admin/catalog/attributes/:idOrKey/options` | admin | Append an option |
| `PATCH /api/v1/admin/catalog/attributes/:attributeId/options/:optionId` | admin | Patch label / labelDefault / isDefault / sortOrder (option `value` is immutable) |
| `DELETE /api/v1/admin/catalog/attributes/:attributeId/options/:optionId` | admin | Remove; refused with `409 ATTRIBUTE_OPTION_IN_USE` while any product still carries the value |
| `POST /api/v1/admin/catalog/products/:id/attribute-set-preview` | admin (`catalog:write`) | Preview which Set's attributes will be edited / hidden when an operator switches a product's Attribute Set |
| `GET /api/v1/admin/catalog/categories` | admin | Flat list, the UI folds into a tree |
| `POST /api/v1/admin/catalog/categories` | admin | Create (parent must exist); a slug a sibling already holds is `409 CATEGORY_SLUG_TAKEN` (`details.slug`, `parentCategoryId`), on create and on update. `customFieldValues` are checked against the category custom-field definitions and stored with the category; a refused value is `422 CUSTOM_FIELD_VALUE_INVALID` (`details` entries `{ path, issue }`) and creates nothing. A **required** category field is enforced on every create, also when the request sends no values |
| `PATCH /api/v1/admin/catalog/categories/:id` | admin | Update (incl. `customFieldValues`, refused as on create); reparenting walks the new parent's chain to refuse cycles (`409 CATEGORY_MOVE_CYCLE`, `details.categoryId`, `parentCategoryId`) |
| `DELETE /api/v1/admin/catalog/categories/:id` | admin | Soft-delete; rejects with `409 CATEGORY_HAS_CHILDREN` (`details.categoryId`, `childCount`) if any active child still references the row |
| `GET /api/v1/admin/catalog/categories/:id/content` | admin | The category's page content — one Page Builder document per language ([Category page content](./catalog/category-content.md)) |
| `PUT /api/v1/admin/catalog/categories/:id/content` | admin | Replace the category's page content; `null` clears it |
| `GET /api/v1/admin/catalog/categories/:id/channel-visibility` | admin | The category on each sales channel — see [Categories on a sales channel](#category-sales-channels) |
| `GET /api/v1/admin/catalog/products/:id/content` | admin | The product's content attributes with a per-language summary ([Product content](./catalog/product-content.md)) |
| `GET /api/v1/admin/catalog/products/:id/content/:attributeKey` | admin | One content attribute's envelope — one Page Builder document per language |
| `PUT /api/v1/admin/catalog/products/:id/content/:attributeKey` | admin | Replace one content attribute's envelope; `null` clears it |
| `PUT /api/v1/catalog/products/by-sku/:sku` | API key | Idempotent upsert (PIM sync); an update is audited as `product.update` naming the key (`apiKeyId`) and is never checked for completeness. See [What a product request may carry](#product-request-fields) |

### Facet counts {#facet-counts}

The storefront's filter panel shows, beside each option of a filterable attribute, how many
products the shopper would see with that option. `GET /api/v1/catalog/filters` counts them over
the listing the panel sits beside, so it accepts the listing's own narrowing parameters, with the
meaning they have on `GET /api/v1/catalog/products`:

| Parameter | Narrows the counts to |
| --- | --- |
| `q` | The products the text query matches |
| `filter[category]=<slug>` | The category and its active subcategories, as the PostgreSQL listing lists them; where the search index answers, its direct products only — see *Known limitations* below. A slug that names no active category leaves no attribute in the answer |
| `filter[attr.<key>]=<value>`, repeatable | The selected values — see below |

The counts are always taken in the active Sales Channel, over the values a product card shows
there (channel overrides included), and over the products the caller may see. A product restricted
to an organization is counted for a signed-in buyer of that organization and not for a guest.

**Selected filters are counted disjunctively.** Values of one attribute are alternatives (OR), and
different attributes must all match (AND), as in the listing. Each attribute is counted under every
selected filter **except its own**: selecting *red* narrows the *size* counts to red products,
while the other colours keep their counts and stay selectable. An option's count is the number of
products that carry it among those matching every other attribute's selection — what the listing
shows when that option is the attribute's only selected value.

- A selected value that no product carries under the other selections is still returned, with
  `count: 0`, so the panel keeps it checked and the shopper can clear it — provided it is a value
  the attribute can take: one of its defined options for a select attribute, `true` or `false` for
  a yes/no attribute. For an attribute with no option list, at most 50 such values per attribute
  are returned, each at most 200 characters long. Any other selected value is left out of the
  answer: the query string is the caller's, and an anonymous answer is shared with every visitor.
- Options are listed by value, numbers in numeric order (`2` before `10`), so they keep their
  places as the selection changes.
- An attribute is left out when none of its options counts a product and none of them is selected.
  A number, price or date attribute (a `range`) is left out when no counted product holds a value
  for it. A value emptied for a channel or language counts as no value, in options and ranges alike.
- The price range (`minPrice`, `maxPrice`) narrows the counts as it narrows the listing, over the
  caller's own prices. While those are not stored yet (right after the first visit to a new channel,
  currency or buyer price book) the counts leave the range out. A page that hides prices refuses it
  with `400 PRICE_ORDERING_UNAVAILABLE`, as the listing does.
- A `filter[attr.<key>]` naming an attribute that is not filterable is refused with
  `400 FILTER_NOT_ALLOWED`, as the listing refuses it.
- Counts that need more than 5 seconds in the database are refused with
  [`503 CATALOG_LISTING_TIMED_OUT`](#listing-timed-out).
- With none of these parameters, the counts cover every product the caller may see in the channel,
  as before.

**For engineers.** Both routes read the parameters with `parseListingFilterQuery`
(`src/backend/listing-filter-query.ts` in this module). The counting is
`CatalogQueryService.getFilterDefinitions(ctx, narrowing)`. PostgreSQL counts, in one statement
(`src/backend/services/facet-counts.sql.ts`), whatever is selected, and returns each distinct value
with its count, so memory grows with the number of options and not of products. `facetResults`
(`src/backend/services/facet-counts.ts`) turns that into options and ranges. When a `q` is answered by the search
index — the default, unless `CATALOG_SEARCH_BACKEND=postgres` — the route asks the `search` module
for the matching product ids in the category (`matchingProductIds({ q, categorySlug })`, at most
`SEARCH_MATCHING_IDS_MAX`) and counts them in PostgreSQL. The attribute filters are never sent to
the index, and the response carries `x-search-backend`. Without a `q`, the counts are always
PostgreSQL's. The storefront's `getFilters`
(`storefront/lib/api/catalog.ts`) sends the same parameters as `listProducts` and asks as the
viewer: an anonymous answer is cached per URL for 60 seconds under the `catalog:filters` tag, and
a signed-in buyer's answer is not cached.

**Known limitations.** Two differences between the search index and PostgreSQL remain, and are
tracked separately:

- **Categories.** The search index records only a product's direct categories, while the counts
  above describe a category's active subtree only on the PostgreSQL path. A text query answered by
  the index takes its ids from the index, so with `q` and `filter[category]` both the listing and
  the counts cover the category's directly assigned products only, and a parent category with no
  product of its own shows none. With `CATALOG_SEARCH_BACKEND=meilisearch`, a category page
  without a `q` is listed from the index (direct products only) while its counts are PostgreSQL's
  (the active subtree), so on a parent category the counts can exceed what the listing shows.
- **Channel overrides.** Where the index answers the listing (`q`, or every listing with
  `CATALOG_SEARCH_BACKEND=meilisearch`), the listing's `filter[attr.<key>]` matches a product's
  base attribute values, while the counts apply the selection to the values effective in the Sales
  Channel. A product whose filterable attribute is overridden for the channel can therefore be
  counted under a value the listing does not return it for, and the other way round.

### Numbered pages {#numbered-pages}

`GET /api/v1/catalog/products` pages with a `cursor`: each answer names the cursor of the next
page. A storefront that shows page numbers asks for a page by its number instead, with `?page=N`.
The answer is page N of the listing in its default ordering, newest first, with `limit` products a
page.

| Parameter | Rule |
| --- | --- |
| `page` | An integer from 1 to 25 000. Absent, the listing answers exactly as it did before |
| `limit` with `page` | From 1 to 96. Absent, 50. Without `page`, `limit` still accepts up to 200 |

`filter[category]` and `filter[attr.<key>]` narrow a numbered page as they narrow the listing. The
answer is the listing's own, plus `pageInfo`:

```jsonc
{
  "data": [ /* the page's products */ ],
  "pagination": { "cursor": "…", "hasMore": true, "limit": 24 },
  "capabilities": { "priceOrdering": true, "priceDisplayMode": "net_only", "priceRangeBasis": "net", "ratingOrdering": true },
  "pageInfo": { "page": 3, "pageSize": 24 }
}
```

- `hasMore` says whether a product follows the page, and `cursor` continues after its last
  product, so a client can go on with cursor pages from there.
- **Past the last page** the answer is `200` with no product, `hasMore: false` and no cursor.
- `capabilities.priceDisplayMode` is how prices are shown to this caller (`net_only`, `both`, `gross_only`
  or `none`), on every listing answer. The field is absent when no price list module answers.
- `capabilities.priceRangeBasis` says which prices `minPrice` and `maxPrice` compare, `net` or
  `gross`, so a page can label its fields. See `priceBasis` below.
- `pageInfo` holds no total. The number of pages comes from the [product count](#product-count).
- **Refusals.** Each is `400 VALIDATION_FAILED`, with `details: [{ path, issue }]`:

| Request | `path` | `issue` |
| --- | --- | --- |
| `page` that is not an integer, is below 1 or above 25 000, is empty or is repeated | `page` | `must be an integer between 1 and 25000` |
| `page` with `cursor`, `q`, `ids` or `changedSince` | `page` | `cannot be combined with <name>` |
| `page` with a `sort` other than `relevance` or `-createdAt`, or with `minPrice` or `maxPrice` | `page` | `is available with the default ordering only` |
| `page` with a `limit` above 96 | `limit` | `must be at most 96 with page` |

A page is read from PostgreSQL whatever `CATALOG_SEARCH_BACKEND` says, so the answer carries
`x-search-backend: postgres`. Its statement runs under a 5-second time limit. A page that reaches it
is refused with [`503 CATALOG_LISTING_TIMED_OUT`](#listing-timed-out). When the
[product count](#product-count) for the caller is cached and page N starts at least one full page
beyond it, the answer is the empty past-the-end answer, given without reading products. A page that
starts nearer is read, so a listing that has just grown answers its new last page. When no count is
cached, the page is read as any other, and it never waits for a count. Like every public read, a
numbered page is under the platform's global rate limiter (`BACKEND_RATE_LIMIT_MAX`). Its own
bounds: the largest page number, the largest page size, the time limit and the cached count.

**Page drift.** Pages are cut by position when they are read. A product added or removed between
two reads moves every later product by one position. Across a visitor's reads of page N and page
N + 1, one product can then appear twice or not at all. In a newest-first listing every new
product moves the others down. Each page is correct at the moment it is read.

After a large import the listing can be more than a page longer than its cached count. The new
deepest pages then answer empty until that count expires, at most five minutes later.

**What page N tells search engines.** The reference storefront numbers a category page, a landing
page and `/catalog` when no filter, text query, price bound or other ordering applies, and links
them at `?page=N`. Page N from 2 on is its own canonical address, at the default page size of 24,
with no language alternates, and its title and description end with " – page N". At another page
size its canonical address is the listing without `page`. Page 1 has no `page` in its address, and
no sitemap lists an address with `page`.

**For engineers.** `CatalogQueryService.listProducts` reads a numbered page with the statement of
the default listing, `offset (N − 1) × limit` and `limit + 1` rows. Because that statement stops at
a limit, the availability condition is used in its row-by-row form. The route checks the
combinations with `productListPageRefusals` from `@endora-commerce/contracts`, using the `limit`
the request asked for before the cap of 200. It reads the cached count with
`ProductCountCache.knownTotalItems`, which never computes one.

### Text search in PostgreSQL {#text-search-in-postgresql}

`GET /api/v1/catalog/products` with a `q` is answered by the search index. PostgreSQL answers it when
the index cannot be reached, when the Search module is off, with `CATALOG_SEARCH_BACKEND=postgres`,
and for a request the index cannot answer (`changedSince`, a price range, a price ordering or the rating order).
`GET /api/v1/external/catalog/products` always reads PostgreSQL.

In the default ordering and by name, a listing with a `q` runs under the same 5-second statement time
limit as a numbered page. One that reaches it is refused with
[`503 CATALOG_LISTING_TIMED_OUT`](#listing-timed-out).

**For engineers.** Inside a category, `gatheredProductsSql`
(`src/backend/services/gathered-products.sql.ts`) finds the category's products, then the ones the
filters match, and only then is the channel joined. PostgreSQL cannot estimate how many products a
text matches, and in one statement it chose to compare every match with every product of the channel.
The [facet counts](#facet-counts) of a text search and a listing by name are read the same way, without
a category over the channel's products. A listing in the default order without a category reads the
products newest first instead, and stops when the page is full.

### A listing that takes too long {#listing-timed-out}

A numbered page, a listing with a `q` in the default ordering or by name, and the
[facet counts](#facet-counts) each have 5 seconds in the database. One that needs longer answers `503 CATALOG_LISTING_TIMED_OUT` with `Retry-After: 10` and
`Cache-Control: private, no-store`, and with no `data` and no `pagination`: the list has not ended,
and the same request with the same `cursor` may be sent again after the pause.

The reference storefront does not send the request again by itself. For the products it shows "We
could not load this page" with a "Try again" button, not an empty listing. Without the counts it shows
the products and, in the filter panel, "The filters could not be loaded. Try again in a moment."; the
filters already chosen stay in force and can be cleared. It does the same when the counts fail for
another server error or take longer than 10 seconds.

### Product count {#product-count}

A storefront that numbers its listing pages needs to know how many pages there are.
`GET /api/v1/catalog/product-count` answers how many products a listing holds for the caller, so the
storefront can link the last page. It is a read of its own, so a listing page never waits for it.

| Parameter | Narrows the count to |
| --- | --- |
| `filter[category]=<slug>` | The category and its active subcategories, as far as the Sales Channel shows them. A slug that names no active category the channel shows counts `0` |
| `filter[attr.<key>]=<value>`, repeatable | The selected values, with the listing's meaning: values of one attribute are alternatives, different attributes must all match |
| `minPrice`, `maxPrice`, `priceBasis` | The products whose price for the caller lies in the range, as the listing filters by them |

Every other parameter is ignored. A page that hides prices refuses a price range with
`400 PRICE_ORDERING_UNAVAILABLE`. A `filter[attr.<key>]` naming an attribute that is not filterable
is refused with `400 FILTER_NOT_ALLOWED`, as the listing refuses it. The answer is
`{ "totalItems": 240 }`:

- **It is the caller's count.** It counts the products the caller may see in the active Sales
  Channel and language, under the same rules as the listing. A product restricted to an
  organization is counted for a signed-in buyer of that organization and for nobody else. A
  signed-in buyer's answer carries `Cache-Control: private, no-store`.
- **It is at most five minutes old.** A count is kept for five minutes per listing, Sales Channel,
  language and audience. The audience is a guest, a signed-in buyer, or one organization that an
  allow-list names. Nothing clears it early: after products are added or removed, the count, and the
  last page a storefront links from it, can be off for up to five minutes. The pages themselves are
  read when they are asked for.
- **`null` means it could not be counted in time.** The count runs under a 5-second statement time
  limit. When it reaches the limit the answer is `{ "totalItems": null }`, and that outcome is kept
  for one minute, so the listing is not counted again for every request. A storefront then shows
  previous and next links without page numbers.
- **With a price range it is counted for each request**, over the caller's own prices, and not kept.
  A price change reaches it within a minute or so. It is `null` while the caller's prices are not
  stored yet.
- **It is always read from PostgreSQL**, whatever `CATALOG_SEARCH_BACKEND` says.

Like every public read, it is under the platform's global rate limiter (`BACKEND_RATE_LIMIT_MAX`).
Its own bounds: the time limit, the five-minute cache and the one-minute memory of a count that did
not finish.

**For engineers.** The route reads its parameters with `parseListingFilterQuery`, as the listing
and the facet counts do. `CatalogQueryService.prepareProductCount` builds the count. It is
`count(*)` over the listing's own narrowing, with the availability condition in its joined form
(`product-availability.sql.ts`), because it reads every matching row. With an attribute
filter the products are narrowed first, in a part of the statement of its own, because Postgres
otherwise chooses a join that takes seconds in a large catalogue. `ProductCountCache`
(`src/backend/services/product-count-cache.ts`) keeps it in Redis under
`b2b:catalog:product-count:v1:<sha-256>`. The hash is taken over the channel, the language, the
audience, the sorted category ids and the sorted attribute filters. Concurrent requests for a
count that is not cached share one computation in each process. Without Redis, or when Redis
fails, the count is computed for every request and nothing is stored. An organization gets a count
of its own only when an allow-list in the channel names it: on a product, or on the product's
settings for the channel. Only an allow-list lets an organization see more than any signed-in
buyer, so every other organization shares the signed-in buyers' count. The set of named
organizations is kept per channel for five minutes under `b2b:catalog:allow-listed-orgs:v1:<channel>`,
so an organization that an allow-list has just named is counted as a signed-in buyer until then.

## Product status and archiving

A product's **status** is `active` or `inactive`, globally and as an override per
Sales Channel and per channel × language. `inactive` at any scope is plain **off**
there: the product is not listed, not searchable, not orderable and its page answers as
a product that does not exist. Switching a product off never archives it. New and
duplicated products start `inactive`. Any other status value is refused with
`400 VALIDATION_FAILED` — on the admin API, the API-key upsert
`PUT /api/v1/catalog/products/by-sku/:sku` and an import; archiving is not a status.

**Archiving** is a separate, product-wide action, offered as **Archive** and
**Restore** (`POST …/products/:id/archive`, `…/restore`) and gated by `catalog:write`.
Archive sets the product's archived time and takes it out of every channel; Restore
clears it. Neither changes the status at any scope, and each writes one audit entry
with the archived time before and after. Archiving an archived product, or restoring
one that is not archived, answers `200` and changes nothing — no audit entry, no event.

- **Bulk.** `POST /api/v1/admin/catalog/products/bulk-update` with
  `fields: { archived: true }` archives every selected product, `false` restores them,
  each through the same action and audit entry. `archived` must be the only field of
  its request. Large selections run as a background bulk operation, and the
  operation's undo puts every product back as it was. A background operation audits
  each product with the admin who requested it, as a direct one does. Archive and
  Restore lock the product, so two concurrent Archives of one product archive it once.
- **Setting `active` never restores.** An archived product stays archived whatever its
  status; only Restore brings it back. Restoring an `inactive` product leaves it off.
- **Products archived before this change.** Until this release a product was archived by
  setting it `inactive`. Every product `inactive` at the upgrade therefore stays
  archived (keeping its archived time, or its last-update time when it had none), and
  **needs an explicit Restore** to come back — setting it `active` alone leaves it
  archived.
- **The product page.** An archived product's page answers `410 PRODUCT_ARCHIVED`
  ("gone"), but only to a buyer who could otherwise see it there: the check takes the
  archive away and reads the global status as `active`, while every channel and channel
  × language status, the membership, the channel's languages, the publication window and
  the audience still apply. Everywhere else, and for any product that is off without
  being archived, the page answers `404` exactly as for a product that does not exist.
- **The admin list.** Archived products are hidden by default, whatever their status;
  `archived=only` lists them and `archived=include` lists them beside the rest. The
  `inactive` count and filter cover products that are off but not archived.
  On the product list the **Archived** tab has its own address,
  `/catalog/products/archived`, so the browser's Back button and a reload return to it, and
  the command palette (⌘K / CTRL+K) opens it as **Archived products** — search for
  "archived" or "archiwum".
  With a selection, its bar offers Restore, Bulk edit and Delete; on the other tabs it
  offers Bulk edit and Delete. Prices are set in price books, not from the list.
- **From the admin assistant.** The assistant's `catalog.archive_product` and
  `catalog.restore_product` tools (`catalog:write`) archive and restore products after
  you confirm the plan it shows, through the same action and audit entry, with you as
  the actor; larger selections run as the bulk operation above. Its status tool,
  `catalog.set_product_status`, only switches products on or off and never archives or
  restores, and its product search lists archived products and says which they are.

### Status per channel and language, in bulk

`POST /api/v1/admin/catalog/products/bulk-update` with
`fields: { scopedStatus: { channelId, languageCode, value } }` sets the status of every
selected product at one scope — the Sales Channel (`languageCode: null`) or one
channel × language — to `active` or `inactive`, or removes the override there with
`inherit`. Only that scope changes on each product; every other scope and the global
status stay as they were. A product that is not in the channel, or a language the
channel does not offer, is skipped and reported as `scope_invalid` — the product is
never added to the channel. `scopedStatus` cannot be combined with `status` in one
request. Each product's change is one audit entry naming the scope; large selections
run as a background bulk operation whose undo puts every scope back as it was and
reports any product changed since.

### Completeness check when switching a product on

When an operator's **status change** switches a product on for a sales channel and
language — the global status, a channel or channel × language status, single or in
bulk — the product must have, at that channel and language: a non-empty effective
**name** (Channel × language → Channel → Global; a deliberately empty override counts
as missing), a **URL key** (the Global key counts) and an effective value for every
**required** attribute of its attribute set. The setting **Completeness check when switching a
product on** (`catalog.scope_completeness_gate`, one value for the whole platform)
decides what happens when something is missing:

- **`warn`** (the default) — the change is saved and the answer lists what is missing
  per channel and language (`warnings`, kind `completeness`).
- **`refuse`** — the change is not saved: `422 SCOPE_INCOMPLETE` names every channel and
  language with what it lacks. A change that would switch the product on in several
  places is refused as a whole if any of them fails. In a bulk edit the products that
  pass are changed and the others are skipped as `completeness_gate`.

Only a status change is checked. A product that goes live because it joins a channel,
a channel gains a language, its publication window opens, its audience changes, or it
is restored is not checked; the **scope map** of the product editor shows what is
missing at every channel and language instead. Setting an archived product `active` is
checked like any status change, although the product stays archived. Imports, PIM
synchronisation and the API-key upsert are never checked.

## Prices

**A product carries no price of its own.** Every price is a row of a price book of the
`price_lists` module: the product's base price per currency, its variants' prices, and any
catalogue, buyer or sale price. Set a product's base price on the product editor's **Pricing** tab
— the *Base prices* panel there, and the list of the price books that price the product, are
contributed by `price_lists` — or in the base book's grid. Variant prices are set in the same
places, never on the variant itself. The `price_lists` module's page explains how the price a
buyer pays is chosen.

- **Listing cards, the product page and related products** show the viewer's own price — their
  organization's and customer group's prices on the request's sales channel and currency. A product
  whose variants cost different amounts shows its lowest price as a *from* price
  (`ProductSummary.price` carries `variesByVariant` and `maxAmount`); a charged sale carries the
  buyer's regular price as the compare-at price; with `pricing.show_list_price` on, a lower buyer
  price carries the catalogue price as `listPrice`. A product nothing prices has no price and
  follows the quote-request path.
- **Sorting and filtering by price** — `?sort=price`, `?sort=-price`, `minPrice`, `maxPrice` on
  `GET /api/v1/catalog/products` — order and select by the same quantity-1 price the cards show to
  that viewer, the *from* price for a variant product. Priced products always come before unpriced
  ones. A price ordering is always answered from PostgreSQL, never from the search index. Paging
  through a price ordering with the cursor meets every product once, provided its price does not
  change meanwhile; a product repriced during the walk may be met twice or not at all, as with any
  cursor over a live price. A page of a price ordering may be short, or even empty, and still have
  more after it (`hasMore: true`) when most of the rows it read are hidden from the viewer; follow
  its cursor. A price range in another order reads only the matching products, so its pages are full
  until the list ends, and a range that nothing matches says so on the first request. A product
  whose price has just left the range is dropped from its page. Stored prices are renewed within a
  minute or so of a change; until then a product whose price has just moved into the range can be
  missing, and the product count can differ from the list. When many prices have just moved out of the
  range, or while the viewer's prices are not stored yet, a page can be short or empty and still have
  more after it; follow its cursor.
  The cursor of a price ordering or a price range is sealed: it cannot be read or altered, because
  the position it continues from can be a product the viewer may not see. A cursor that does not
  open — altered, issued by a release before the seal, or before the instance's session key was
  changed — starts the listing again at its first page.
- **The basis of a price sort** — with `priceBasis=displayed`, `sort=price` and `sort=-price` order by
  the gross price on a page that shows gross prices only (`gross_only`), at each product's own VAT
  rate. Without it, with `net`, and on a page that shows net prices or both, they order by the net
  price. The order compares the exact gross before it is rounded, so two cards that show the same
  price can have different places. After an upgrade from a release before this one, the order stays by
  net prices until the price worker has rebuilt the stored prices, which it does by itself. The
  storefront sends `displayed`.
- **Sorting by rating** — `?sort=-rating` lists the best rated products first; there is no
  ascending order. The scores come from the module that owns ratings, *Product reviews*
  in the platform. Rated products come first, those with the same score in the order of their id, and
  the products without a rating follow them, newest first. `capabilities.ratingOrdering` says whether
  the listing offers the order. Where it does not (the module is off, or the channel shows no ratings
  on product lists) the request is answered in the default order, not refused, so a kept address goes
  on working. The order is always answered from PostgreSQL, also beside a text query, and is worked
  out at each request: its cost grows with the number of rated products. A review published while a
  shopper pages through can move its product to another page.
- **The basis of a price range** — `priceBasis` says which prices
  `minPrice` and `maxPrice` compare, on the listing, the product count and the facet counts. Without
  it, and with `net`, they compare net prices. With `displayed` they compare the prices the caller is
  shown: gross on a page that shows gross prices only (`gross_only`), at each product's own VAT rate
  and rounded as its card rounds, and net on a page that shows net prices or both. Where the VAT rates
  cannot be read the cards show net prices, and the range compares them. The basis is the page's: a
  product with a display mode of its own is compared like the rest. Another value is refused with
  `400 VALIDATION_FAILED`. The storefront sends `displayed`, and heads the filter *Gross price* or
  *Net price* wherever its cards show a gross price.
- **Paging and creation time** — the default ordering, and the order of the unpriced products that
  follow a price ordering, is the product's creation time, newest first. It is stored to the
  millisecond: a value written by SQL, such as an import's or a bulk insert's `now()`, is rounded
  to the millisecond as it is stored. So a walk through the listing by its cursor meets every
  product once, including products created within the same millisecond.
- **Reading named products** — `?ids=<id>,<id>,…` on `GET /api/v1/catalog/products` restricts the
  listing to those products: at most 24 distinct ids, each a uuid, or `400 VALIDATION_FAILED`. The
  answer is the subset the viewer may see, priced exactly as any listing card for that viewer, in
  the listing's own order — a caller that cares about its order re-orders by id. It combines with the
  other filters and is always answered from PostgreSQL. A blog post's related products are read this
  way.
- **Where the viewer's price display mode is *None*** — for instance an anonymous visitor on a
  channel that hides prices until sign-in — the listing and the product detail carry no amount, and
  a price ordering or range is refused for that page with `400 PRICE_ORDERING_UNAVAILABLE`. Sales channels have no price-visibility flag
  of their own any more: the display mode decides, for each viewer.
- **Gross prices use each product's own VAT rate.** Every product on the listing and the product
  detail carries `vatRate`, the VAT rate the viewer is charged for it, as a fraction (`0.08` = 8 %).
  It is the rate the cart and the order apply: the product's tax class (its type) against the
  viewer's organization — its VAT status and registered country. A VAT-exempt or reverse-charge
  organization gets `0`; an anonymous visitor, or a buyer with no organization, is treated as a VAT
  payer in Poland. The storefront derives every product's gross price — on the cards, the list rows
  and the product page — from this rate. Where a reply carries no rate (`null` when the rate could
  not be read, or no field from an older backend), the storefront shows the net price, labelled
  net, and never a gross at an assumed rate.
- **A related or up-sell product and a line of a set carry their own `vatRate` too.** On a store
  that shows gross prices only, their prices on the product page are gross, each at its own rate. On a
  store that shows both, these small tiles have room for one price: the net, labelled net. The same
  goes for the product blocks of a content page, the suggestions under the search field, the product
  comparison and the up-sells of the basket.

For developers: the listing paths price a whole page in one batched call —
`resolveListingPrices`, or `resolveListingPriceDetails` where the page renders the split
(`ProductSummary.resolvedPrice`: `basePrice`, `salePrice`, `listPrice`, `displayMode`) — through the
`pricingService` port slices of `@endora-commerce/contracts`, passing the viewer's organization and
customer account rather than a resolved group. A price ordering reads `ListingPriceOrderPort`
(`orderByUnitPrice`, `pricedProductIds`) over `price_lists`' precomputed price surface and composes
the unpriced tail itself (`catalog-query.service.ts`). The external catalogue API prices through
`resolveLinePrices` and builds a bound organization's tier ladder from `listTierStarts`. Product,
category and attribute writes publish the events `price_lists` subscribes to, which clear the
pricing caches and mark on the price surface the products each event concerns, for the surface
worker to refresh.

`vatRate` is resolved per reply by `createBuyerTaxRateReader` (`@endora-commerce/contracts`), which
reads the buyer's tax profile once per request and applies the rule the cart uses too, over `organizations`' `organizationTaxProfilePort` and `taxes`'
`taxService`. It depends on the viewer's organization and nothing else about the viewer, so it
follows the same cache rule as the price: a reply for a viewer naming an organization is
`Cache-Control: private, no-store`, and the shareable reply is the anonymous one, which carries the
guest's rate. A failed resolution answers `vatRate: null` on every product rather than refusing the
listing.

### Removed price fields (migration note)

The release that introduced price books removed the product's *Default unit price* (the
`defaultPrice` and `price` keys of `attributeValues`, and the editor field) and the variant price
override (`product_variants.price_override`, and the variant editor's price field), without
converting either. Product and variant create and update, and the products import, refuse those
fields with `400 PRICE_SET_IN_PRICE_BOOKS` (`PRICE_FIELDS_REFUSED_ON_PRODUCTS`,
`PRICE_FIELDS_REFUSED_ON_VARIANTS` in `@endora-commerce/contracts`), saying that prices are set in
price books. The catalogue's migration `20261022T111811_catalog_price_fields_removed.ts` dropped the
column and stripped the keys.

## Editing a category

*Catalog → Categories* shows the category tree. Each row has three controls: the category's **name**, which opens
its editor in a panel beside the tree; a **+** that opens the form for a new subcategory in the same panel; and an
**actions menu** (⋮) holding **Edit**, **Content**, **Activate** / **Deactivate** and, last, **Delete**, which asks
for confirmation. The row shows the category's main image as a small thumbnail.

The editor holds the category's own fields — its names, slug, parent and custom fields — and, while the Price lists
module is on, the category's **Price display mode**, contributed by that module and shown above the Save and Cancel
buttons. The **Main image** and, while the Sales channels module is on, the **Sales channels** section sit below
them and apply at once, outside Save — see [Categories on a sales channel](#category-sales-channels). In the new-category form the slug is
made from the name as you type it; type your own to stop that.

The slug field is called **URL key**: it is the category's Global key, the last segment of its storefront address
`/c/<key>`, and it is unique among all live categories. Below it, the section **Different address per sales channel
or language** gives the category its own key on a sales channel, or in one language of a channel; every other place
uses the key above it. Those keys are saved by the same Save. How keys are resolved on the storefront, the former
spellings the upgrade kept, the categories file columns and the server-side port are described in [URL keys and
redirects](./catalog/url-keys-and-redirects.md), under *Categories*.

Changing a saved category's URL key changes its storefront address (`/c/…`). The old address then
answers "not found": no redirect is left from it. To keep it working, add a rule in
*URL redirects* from the old address to the category.

The category has a **name for every language your active sales channels offer**, one field each, all shown at
once. A name stored in a language no active channel offers any more stays in the editor, read-only and marked
**Not in any channel**; saving keeps it unchanged. If the channels' languages cannot be read, the editor says so
and offers the languages the category already has, plus your admin language.

The editor has **one Save** for all of it. Changing the price display mode only stages it: it is no longer saved
the moment you choose it. Save reads "Save" while there is nothing to save and "Save 2 changes" once there is,
counting the category's own changes and the display mode together.

- Save checks everything first; if anything is refused, nothing is written.
- The category is written first, then the display mode. If the category is refused — a slug already in use, an
  invalid custom field — the display mode is not written either.
- If the category is saved and the display mode is not, the editor stays open and a summary says what was saved
  and what was not. The next Save writes only the display mode.
- **Cancel** discards every unsaved change without asking.
- Opening another category, a new-category form or closing the panel with unsaved changes asks first: **Save and
  continue**, **Discard changes** or **Stay here**. Following a link elsewhere in the admin, or closing or reloading the browser tab, asks too. The
  open category is not part of the page address, so the browser's Back button leaves the page without asking.

### Categories on a sales channel {#category-sales-channels}

A sales channel with no category assigned shows every category. Once a channel has at least one, it shows a
category only when that category **and every parent category above it** are assigned to the channel, and are
active. Assignments of deleted categories do not count: a channel whose assigned categories have all been deleted
shows every category again. The rule applies to every storefront read: the tree, the category page and its `/c/` address, the listing's
`filter[category]` and facets, the categories named on product cards and the product page, the megamenu, the search
index, the sitemaps and `GET /api/v1/external/catalog/categories`. A category the channel does not show answers
`404 CATEGORY_NOT_FOUND`; its address gets no automatic redirect, and a rule added for it in the URL redirects
module applies.

The editor's **Sales channels** section, contributed by the Sales channels module, sits below Save with the main
image and applies at once. It lists the category's channels, adds and removes them, and lists the channels with assigned categories that the category is not assigned to ("Not assigned on: …"). Under a channel where the category is assigned but a parent category is not, it names those
parent categories, root first, at most three and then "and N more"; each name opens that category in the editor,
asking first about unsaved changes. Two changes ask before they are made, naming the channel:

- adding the category to a channel that has no category assigned yet, because from then on that channel shows only
  its assigned categories;
- removing the channel's only assigned category, because the channel then shows every category again.

Removing a category from a channel also hides its subcategories there, unless it was the channel's only assigned
category. A new subcategory, created in the editor or
by the bulk import, is assigned to the same channels as its parent; a new root category is assigned to the
system-default channel. Deleted categories cannot be restored; to hide a category on every channel, deactivate it.

`GET /api/v1/admin/catalog/categories/:id/channel-visibility` (`catalog:read`) answers what the section shows: per
channel, whether the category is assigned, whether and how many live categories the channel has assigned, and the
parent categories missing there. It is registered only while the Sales channels module is on.

## Entities

`Product`, `ProductVariant`, `Category`, `ProductAttribute` (the
`SalesChannel` entity is the platform's), plus the M:N bridges
`product_categories`, `sales_channel_products`, `product_assets`, and
`ProductListSavedView` (`product_list_saved_views`, the product list's saved
views).

## Filtering the product list

Beside the search box, the product list's toolbar has up to four filters:

- **Type** — simple, configurable, grouped, bundle or virtual.
- **Category** — the category you choose and every category below it.
- **Sales channel** — the products assigned to that channel. Shown only when there is
  more than one channel.
- **Stock** — **Low stock** or **Out of stock**, with the same meaning as on the
  Inventory list. *Out of stock* is a product whose stock is tracked and whose total
  on-hand quantity across warehouses is 0. *Low stock* is a product whose stock is
  tracked and whose total on-hand quantity is above 0 and at or below its low-stock
  threshold, or the default threshold of its warehouses when it has none. With a threshold
  per warehouse, one warehouse at or below its own is enough. A product with no stock
  record is neither. Shown only
  while the Inventory module is on.

The filters combine with each other, with the status tabs and with the search.
**Clear filters** in an empty result resets all of them except the tab.

**Select all matching uses the same filters.** When you select every product that
matches (the banner above the table), Bulk edit and Delete act on exactly the products
the filtered list shows, never on products outside the filter.

For integrations, `GET /api/v1/admin/catalog/products` and
`POST /api/v1/admin/catalog/products/resolve-ids` take the same three filters:
`categoryId` (a category id), `salesChannelId` (a sales-channel id) and `stock`
(`low` or `out`) — as query parameters on the list and as body fields on
`resolve-ids`. A malformed value answers `400 VALIDATION_FAILED` naming the field. The
list answers `stockFilterAvailable` beside its page: `false` while the Inventory module
is off, and then a request that names `stock` answers `503 MODULE_DISABLED` instead of
ignoring the filter. The list alone also takes `slugs`, at most 50 Global keys separated by commas; see
[Blocks keep the product](./catalog/url-keys-and-redirects.md#blocks-keep-the-product). The shapes are `adminProductListFiltersSchema` and
`resolveProductIdsRequestSchema` in `@endora-commerce/contracts`.

### By attribute value {#by-attribute-value}

The list also filters by attribute values, for integrations through the admin API; no admin
screen offers this filter yet. Repeat `filter[attr.<key>]=<value>` on
`GET /api/v1/admin/catalog/products`, and send `attributeFilters: [{ key, values }]` to
`resolve-ids` for the same selection.

- Several values of one key match **any** of them; several keys must **all** match, together
  with every other filter, the status tab and the search.
- The key must be a filterable attribute (*Filterable* on the attribute); any other key — an
  unknown one included — answers `400 FILTER_NOT_ALLOWED` naming `filter[attr.<key>]`. A value
  must fit the attribute's type: a number must be a plain decimal — an optional sign, digits with
  an optional fraction, an optional exponent, such as `12`, `-1.5` or `2e3`; not `0x10` or
  `Infinity` — a yes/no attribute takes `true` or `false`, and a select or multiselect value
  must be one of its options; otherwise `400 VALIDATION_FAILED` naming `filter[attr.<key>]`. At
  most 10 keys, 20 values per key and 50 values in all.
- A **variant axis** attribute (size, colour…) is matched on the product's live variants, and
  every variant-axis key of the request must hold on **one and the same** variant: *size L and
  colour red* lists a product with an L-red variant, not one with an L-blue and an M-red variant.
  A product without variants never matches a variant-axis filter. Any other attribute is matched
  on the product's own values. A product is listed once.
- A filter that runs for more than 5 seconds is stopped and answers `400 VALIDATION_FAILED` with
  the detail `{ path: 'filter', issue: 'attribute_filter_too_broad' }`. Narrow it — add a search
  term, a category or fewer values — rather than send the same request again.
- The page and `pagination.total` honour the filter. The tab counts do not, as they ignore every
  other filter.
- With *Product visibility rules* on, an administrator sees only their visible products, and a
  variant hidden from them never makes its product match.
- Two indexes serve the filter (`products_attribute_values_gin`,
  `product_variants_variant_attribute_values_gin`). Creating them blocks writes to `products`
  and `product_variants` for the migrate run; the release note gives the statements to create
  them beforehand without a lock.

## Saved views

A saved view is a named set of product-list filters that an admin can apply
again with one selection.

### Using saved views

The product list's toolbar carries a **Saved views** selector, whose first
entry is **— Select a view —**, and two buttons beside it: **Save view** and
**Delete view**.

- **What a view remembers.** The status, the search text and every filter: type,
  category, sales channel and stock. Choosing a view sets them all to the view's
  values (a value the list no longer offers loads as *All*), discards anything you
  had changed and not saved, clears the row selection and goes back to the first
  page.
- **Saving.** **Save view** opens one dialog with a **Name** field and a
  **Share with every admin who can open this list** checkbox. The checkbox
  starts unchecked, so a new view is private unless you tick it. The name is
  required, leading and trailing spaces are removed, and it can be at most 160
  characters long. Problems are shown on the field and nothing is sent until
  they are fixed; a refusal from the server is shown inside the dialog, which
  stays open with what you typed.
- **Private or shared.** A private view is listed only for you. A shared view
  is listed for every admin who can open the product list, with **(shared)**
  after its name. The selector does not show who saved a shared view.
- **One name per admin.** You cannot hold two views on this list whose names
  differ only in letter case or in surrounding spaces. The dialog answers
  **You already have a view with this name.** before sending anything, and the
  server refuses the name as well. Accented letters are different letters:
  *Wózki* and *Wozki* are two names. Names other admins use, and names used on
  other lists, do not count.
- **Deleting.** **Delete view** is enabled only when the selected view is one
  you may delete. It asks for confirmation and names the view —
  **Delete the view “…”?** — and for a shared view adds that it will disappear
  for every admin who can open this list. Nothing is deleted until you press
  **Delete**.
- **Who may delete or change a shared view.** Its owner, or **any admin whose
  role is not `sales_representative`** — not only the `platform_admin` role: a
  custom role such as a catalog manager counts as well. **Such a deletion or
  change leaves no audit trail**: saved views are not written to the audit log.
  Decide which roles you grant with that in mind before your team relies on
  shared views. A sales representative can delete only their own views, and
  nobody can see or delete another admin's private view.
- **Only save, load and delete.** The Admin UI does not rename a view, change
  whether it is shared, or overwrite it with the current filters; save a new
  view and delete the old one instead. There is no limit on the number of
  views.

### Saved views API

| Method and path | Answers |
| --- | --- |
| `GET /api/v1/admin/catalog/products/list-views` | `200` — the caller's own views plus every shared view, ordered by name |
| `POST /api/v1/admin/catalog/products/list-views` | `201` — the created view |
| `PATCH /api/v1/admin/catalog/products/list-views/:id` | `200` — the modified view; any of `name`, `shared`, `filters`. The Admin UI does not call it. A body that changes nothing — empty, or every value as stored — writes nothing, logs nothing and answers the current view |
| `DELETE /api/v1/admin/catalog/products/list-views/:id` | `200` — `{ data: { deleted: <id> } }` |

- **Gate.** All four routes are gated by `catalog:read` — the code that gates
  reading the product list; there is no separate permission code. A request
  without an admin actor is refused with `401 UNAUTHORIZED`. The static
  `list-views` segment takes precedence over `products/:id`.
- **Body.** `name` (trimmed, 1–160 characters, no Unicode control or format
  characters), `shared` (boolean) and `filters` (an object, at most 8192 bytes
  as UTF-8 JSON). The product list has no sort or column control, so a view
  stores no `sort` or `visibleColumns`; those keys are dropped. The Admin UI
  writes `filters` as `{ status?, archived?, type?, q?, categoryId?, salesChannelId?, stock? }`,
  only the non-default ones.
  Anything outside those bounds is `400 VALIDATION_FAILED`. The shapes are
  `createProductSavedViewRequestSchema` and
  `updateProductSavedViewRequestSchema` in `@endora-commerce/contracts`.
- **Two caller-relative flags.** Every view in a response carries
  `ownedByCaller` and `canModify` — `true` when the caller owns the view, or
  the view is shared and the caller is a platform admin in the sense below. The
  Admin UI enables **Delete view** from `canModify`, and before saving runs a
  best-effort duplicate-name pre-check against the listed views with
  `ownedByCaller`. The server's `lower(btrim(name))` comparison is
  authoritative: a name the pre-check lets through can still be refused with
  `409`.
- **Platform admin, for saved views,** is an admin whose request tenant context
  has `mode === 'all'` — every role except `sales_representative`. The order,
  product and quote request lists derive it the same way, and it fails closed:
  an admin whose reach cannot be resolved is not a platform admin.
- **Refusals.** An absent view, or another admin's private view, is
  `404 NOT_FOUND` — the two are indistinguishable. A shared view the caller
  neither owns nor may modify as a platform admin is `403 FORBIDDEN`. A name
  whose key the view's owner already uses on this list is
  `409 PRODUCT_SAVED_VIEW_NAME_TAKEN`, *"You already have a saved view with this
  name on the product list. Choose a different name."*, in the request's
  language.
- **The name key** is the name trimmed and lower-cased — no accent folding. The
  rule binds the view's **owner**: a platform admin renaming a colleague's
  shared view is refused when the colleague already uses that key. Creating a
  view and changing a name's key take a transaction-scoped advisory lock keyed
  on the owner, and a unique index on `(owner_admin_user_id, lower(name))`
  backs it, so two concurrent saves under one name leave exactly one view.
- **No audit.** Saved views are personal UI configuration and do not run
  through the Command Bus. When an admin modifies or deletes a view they do not
  own, the service writes one `info` log record:
  `{ event: 'saved_view.updated' | 'saved_view.deleted', list: 'product_list_saved_views', viewId, ownerAdminUserId, actorAdminUserId }`.
  That log line is the only trace.
- **Storage.** `product_list_saved_views` (`ProductListSavedView`) is
  platform-global, not organization-scoped: it holds filter values, never list
  results, and every list read after a view is applied runs under the loader's
  own scope.

## Events emitted

`product.created.v1`, `product.updated.v1`, `product.archived.v1`,
`attribute.updated.v1`. Picked up by the search indexer. The three product
events are also offered to outbound webhooks (next section);
`attribute.updated.v1` is not.

`category.created.v1`, `category.updated.v1`, `category.deleted.v1` and
`category.content.updated.v1` all flush the storefront's category cache.
`category.updated.v1` also re-indexes the products of the changed category's
subtree, and `category.deleted.v1` the products of the deleted category, whose
search documents then no longer carry its slug. The payload of each is the
category id (`categoryId`); the schemas of the create and delete events are
`categoryCreatedEventSchema` and `categoryDeletedEventSchema` in
`@endora-commerce/contracts`.

A new category is bound to the default sales channel in the same transaction
that creates it: a create that fails leaves neither the category nor the
membership behind, and repeating it with the same slug succeeds.

## Events offered to outbound webhooks

The module contributes three event types to the `webhooks` module's
`webhookEventRegistry`, so a webhook subscription can name them while both
modules are present. The payload is sent whole; the strict schemas are
`CATALOG_WEBHOOK_EVENT_SCHEMAS` in `@endora-commerce/contracts`.

| Event | Sent when | Payload, beside `eventId` and `occurredAt` |
| --- | --- | --- |
| `product.created.v1` | A product is created — in the Admin UI, through the API-key upsert, by an import or a PIM synchronisation, or by duplicating another product. | `productId` (UUID), `sku` — the SKU it was created with; it can change later, `productId` cannot. |
| `product.updated.v1` | A product is written, or one of its variants is created, changed or deleted. | `productId`, `changedFields` — the names of the product fields whose stored value the write changed (`name`, `status`, `categoryIds`, …; `variants` for a variant write). Names only, an open list, and it may be empty. A product update that changes nothing is not announced. |
| `product.archived.v1` | A product is archived by the Archive action — for one product or in bulk. Once per transition: archiving an archived product sends nothing. A status change never sends it: `inactive` is plain off. | `productId` |

- **Order.** Archive sends `product.updated.v1` (with `archivedAt` in
  `changedFields`) and then `product.archived.v1`, for one product and for each
  product of a bulk Archive.
- **Restore has no event of its own.** Restore sends `product.updated.v1` with
  `archivedAt` in `changedFields` and nothing else. Switching a product on or
  off sends `product.updated.v1` with `status`. To tell them apart, read the
  product: its `status` and `archivedAt` are the answer.
- **Undo.** Undoing a bulk edit sends `product.updated.v1` for every product it
  put back, naming the fields it restored, and `product.archived.v1` where it
  archives a product again.
- **Deletion is not delivered.** Deleting a product emits `product.deleted.v1`
  on the in-process event bus only; it is not offered to webhooks, and no
  `product.archived.v1` is sent for it. A receiver that mirrors the catalogue
  learns of a deletion by reading: the product is no longer returned by the
  API. Reconcile against a full listing if deletions matter to you.
- **After the commit.** Each event is sent for a write that was committed. A
  write that is refused or rolled back sends nothing.
- **No content leaves.** No name, description, price, attribute value or
  Organization allow-list is in any payload. A receiver reads the product
  through the API with its own key.
- **Platform-wide subscriptions only.** A product is not one Organization's
  data, so the payloads carry no `organizationId` and a subscription bound to
  an Organization never receives a product event.
- **Volume.** One event per product written. A bulk edit, an import or a PIM
  synchronisation writes products one by one and therefore sends one
  `product.updated.v1` per product; nothing is batched. With no subscription
  naming the type, nothing is enqueued.

## Extension points

- **Per-Sales-Channel listing** — the query service receives a SalesChannel
  context, and every price it renders is resolved for that channel; new gating
  (e.g. customer-segment-specific catalogs) is added by composing into
  `catalog-query.service.ts`.
- **Product editor zones** — the editor mounts admin zones other modules contribute to;
  `product.editor.seo.after`, at the end of the SEO tab (props: `productId`), is where the
  SEO module puts its link to the meta-tag editor, so the catalog never names that module.
- **Product editor tabs** — other modules may add tabs to the product editor, through the
  record-tab zone `product.editor.tabs` (props: `productId`, `productType`, `scope`,
  `saveSession`). Contributed tabs come after **SEO**; a tab may join the editor's one Save and
  may declare the scopes it supports, and the catalog names no contributor. The *Admin record tabs* guide, in the Architecture section of this documentation, explains how.
- **Attribute picker for settings** — `catalog` contributes the editor of any setting declared
  with `referenceSource: 'catalog.attribute'` to the `settings.setting.input` zone, for
  administrators holding `catalog:read`. Attributes are chosen by their label in the admin's
  language (the search also matches the key). A `string_list` setting is an ordered list,
  reordered by drag or by the *Move up* / *Move down* buttons, which name the position; a `string`
  setting with `referenceFilter: 'single_select'` offers only single-select attributes and has a
  *Clear* action. A stored key that no longer names an attribute stays in its place as
  *Unavailable attribute* until it is removed. The picker only reports the choice; the Settings
  screen saves it.
- **Slug uniqueness** — the slug is unique across all Sales Channels by
  default; override the slugifier in `catalog-admin.service.ts` if locale
  collisions become a concern.
- **Availability for the sales team's purchase paths** — `catalogProductAvailabilityPort.filterAvailable`
  answers which products are available at a sales channel and language to an audience now. With
  `admitRuleExcluded: true` in its scope it also answers a product that is off the channel only
  because a website rule leaves it out (the product visibility rules module's
  `productRuleGovernancePort.excludedOnlyByRule`). Such a product is judged as if it were on the
  channel: not archived or deleted, its channel status active (the channel's value, else the
  product's own; a status set for one of the channel's languages is not read), inside its
  publication window and admitted by its audience. Only the paths that keep an accepted quote's
  lines and an administrator's order paths set it. Without the flag, with that module off, or on a
  channel no rule governs, the answer is unchanged.
- **Hookable status writes** — another module may take part, in the same transaction, in every
  catalog write that can make a product active again, through a `beforeCommit` command hook on the
  refs in `CATALOG_HOOKABLE_ACTIONS` (`@endora-commerce/contracts`), listing `catalog` in its
  manifest `dependencies`: `product.update`, `product.restore`, `product.bulk_update.undo`,
  `product.scopes.update`, `product.scoped_values.save` and `product.scoped_values.import` (the
  connector and CSV path). A bulk edit is not hookable: each product's field write runs as
  `product.bulk_update.item`, its restore from the archive as `product.bulk_update.restore` and its
  channel status as `product.bulk_update.scoped_status`, which no module hook sees (its undo,
  `product.bulk_update.undo`, is hookable); a bulk archive runs `product.archive`. The product
  editor's and the API's single restore and scope write stay the hookable `product.restore` and
  `product.scopes.update`. So that no product is switched on where a hook could not act, a bulk
  edit that would switch on a product on a sales channel a website rule governs — global status
  inactive → active, a restore of a product whose status is active, or the channel status → active
  on that channel — fails that product (`governed_reactivation`, `PRODUCT_REACTIVATION_GOVERNED`)
  and changes the others; the operator changes it in the product editor. With no governing module on, nothing is refused. The
  hook data
  (`ProductStatusHookData`) holds, per addressed product, its global status, archive and deletion
  flags before and after the write, and every channel-scoped status cell the write moved — the
  channel row (`languageCode: null`) or one language — with `null` for a cell that inherits. It
  carries ids, status codes and booleans only.

## Server-side writes

Another module, an overlay module or an integration worker (a PIM or ERP
connector) writes a product through **`catalogProductCommandPort`**, the Product
aggregate's write port, and attribute definitions through
**`catalogAttributeCommandPort`** — declared as `CatalogProductCommandPort` and
`CatalogAttributeCommandPort` in `@endora-commerce/contracts`. It never writes
this module's tables itself. Resolve each per use with
`lazyPort<CatalogProductCommandPort>(ctx, 'catalogProductCommandPort')`, with
`catalog` in the calling module's manifest `dependencies`. Reads stay on
`catalogProductReadPort` and `catalogAttributeReadPort`.

| Method | Audit action | What the admin does the same way |
| --- | --- | --- |
| `create(req, options?)` | `product.create` | `POST /api/v1/admin/catalog/products` |
| `update(id, req, options?)` | `product.update` | `PATCH /api/v1/admin/catalog/products/:id` |
| `archive(id, options?)` / `restore(id, options?)` | `product.archive` / `product.restore` | `POST …/products/:id/archive`, `…/restore` |
| `delete(id, options?)` | `product.delete` | `DELETE …/products/:id` |
| `createVariant(productId, req, options?)` | `product_variant.create` | `POST …/products/:productId/variants` |
| `updateVariant(productId, variantId, req, options?)` | `product_variant.update` | `PATCH …/variants/:variantId` |
| `deleteVariant(productId, variantId, options?)` | `product_variant.delete` | `DELETE …/variants/:variantId` |
| `setCustomFieldValues(id, merge, options?)` | `product.update` | `PATCH …/products/:id` with `attributeValues` |
| `applyScopedValues(id, { cells }, options?)` | `product.scoped_values.import` | — (the products import writes the same way) |

| `catalogAttributeCommandPort` method | Audit action | Admin endpoint |
| --- | --- | --- |
| `create(req, options?)` | `catalog.attribute.create` | `POST /api/v1/admin/catalog/attributes` |
| `update(idOrKey, req, options?)` | `catalog.attribute.update` | `PATCH …/attributes/:idOrKey` |
| `delete(idOrKey, options?)` | `catalog.attribute.delete` | `DELETE …/attributes/:idOrKey` |
| `addOption(idOrKey, input, options?)` | `catalog.attribute_option.create` | `POST …/attributes/:idOrKey/options` |
| `updateOption(optionId, input, options?)` | `catalog.attribute_option.update` | `PATCH …/options/:optionId` |
| `deleteOption(optionId, options?)` | `catalog.attribute_option.delete` | `DELETE …/options/:optionId` |

### What a product request may carry {#product-request-fields}

`POST` and `PATCH /api/v1/admin/catalog/products`, `PUT /api/v1/catalog/products/by-sku/:sku` and the
`create` and `update` methods above write every field they accept, or refuse it by name:

| Field | What happens |
| --- | --- |
| `downloadAssetId`, `downloadUrl` | Written. The product is checked as the write leaves it: a `virtual` product has exactly one of the two, any other type neither. Otherwise `422 VALIDATION_FAILED` with `details.field` (`400` on create). A file that does not exist or that the caller may not see answers `404 ASSET_NOT_FOUND`. In the `PATCH`, send `null` for the one you replace; in the `PUT`, naming one clears the other, and a `PUT` for a SKU that exists may leave out both, which keeps what is stored. An update that sends neither does not check them. |
| `assetIds` | `422 VALIDATION_FAILED`: use `POST /api/v1/admin/catalog/products/:productId/gallery`. An empty list or `null` is accepted and does nothing. |
| `initialStock` | `422 VALIDATION_FAILED`: use `PUT /api/v1/admin/inventory/levels`, with a `variantId` for a variant. `null` is accepted and does nothing; `0` is refused, as it asks for a quantity. |
| `description` | `null` or an empty text in an update removes the description. In the `PATCH` and the port, as in the `PUT` for a SKU that exists, a request without the field keeps it. A `PUT` that creates a product may leave it out too; the product then has none. |
| `type` | Set on create. An update may send the stored type again; another one is `409 FIELD_IMMUTABLE`. |

The two refusals that name another endpoint carry it in `details.endpoint`.

**Limit:** a name the request does not know at all, a misspelt one for example, is ignored without an
error, so a client can send back what it read. Compare the answer with what you sent when you build an
integration.

**One write path.** Each method calls the service method the admin endpoint
calls, so the two cannot write differently: the same audit entry, the same
`product.*` events after the commit — which keep the search index, the
storefront pages and the outbound webhooks up to date — a new product bound to
the default sales channel, the attribute definitions refreshed, and a full
search reindex queued when `isSearchable` flips. Inputs are the endpoints'
request bodies (`update` without `version`), and refusals are the endpoints'
errors with their codes. The one difference: the **completeness check** does
not run — a status change through `update` is never refused for missing
content and returns no warnings, as for imports and connectors.

**The values of a variant** are checked when they are written, by these methods and by the admin endpoints:

- Each key is a **variant axis** of the product: an attribute of its attribute set that is flagged as one. Anything else is refused with `400 ATTRIBUTE_VALUE_REJECTED`; `details.code` is `not_variant_axis` and `details.attributeKeys` names the keys. A product whose attribute set has **no variant axis** refuses every value: give it a set that has one first.
- Each value exists on its axis: an option of the attribute, a boolean, a number or a text, as the attribute's type says. A text that is exactly one number (`"42"`, `"1.5"`) is stored as the number on a number attribute, and a number as its text on a text attribute. Otherwise `details.code` is `variant_value_not_allowed`, with `details.attributeKey` and `details.value`. Create a missing option first (`addOption`), and send its `value`, not its label.
- An axis may be **missing**. Write a variant first and its values later if that suits the source.
- Two complete variants with the **same values**: the endpoints refuse the second with `409 VARIANT_COMBINATION_EXISTS`. These methods store it, because two variants that exchange their values in the source pass through that state between two writes.
- A value that is already stored may be sent again as it is, even if it breaks a rule now.

Report a refusal for the variant it is about and go on with the others. The *Variants* tab marks variants that are incomplete, have a value that is gone, have a key that is no variant axis (one left from an axis that was taken off, for example), or have the same values as another; `GET …/products/:productId/variants` answers the same in `problems`. The marks are computed on each read and go away with their cause.

The shop does not offer a variant that is incomplete or has the same values as another: a buyer could not tell what they choose. When that would leave a product with nothing to choose, it offers all of them. Such a variant can still be ordered by its SKU, in quick order or through the API, and its price can still be changed. In the storefront's product reply each variant says so in `offered`.

**A product's custom fields are its attribute values.** `setCustomFieldValues`
hands your `merge` the product's current `attributeValues` and stores what it
returns, in one `product.update` entry; a key it leaves out is removed. Unlike
the other entities, the catalog checks the result itself, with the rules of the
admin edit: every changed key the product does not already hold belongs to its
attribute set (`400 ATTRIBUTE_VALUE_REJECTED`), the set's required attributes
keep a value (`400 ATTRIBUTE_VALUES_REQUIRED`), and neither a price
(`400 PRICE_SET_IN_PRICE_BOOKS`) nor a Page Builder content attribute
(`400 ATTRIBUTE_VALUE_REJECTED`) is accepted. A key the product already holds
outside its set, such as one left behind when the attribute set was changed, may
still be updated.

**Scoped values.** `applyScopedValues` writes cells — a field at Global, a
channel or a channel and language — exactly as the connector port always has:
only the cells you name change, each refused cell is reported and the rest
applied, URL keys are never taken over (see [URL keys and
redirects](./catalog/url-keys-and-redirects.md)). One audit entry per call,
the product's editor version moves, one `product.updated.v1`.

**Who wrote it.** The actor is the ambient one, never a parameter: an
administrator inside an admin request, or under `withSystemScopeActingFor`; the
**system** actor under `withSystemScope` in a worker. The ports check no
permission — the caller is the gate — so never resolve them for a
customer-facing route.

**Options** (the last parameter of every method):

- `source` — a lower-case code naming the integration (`pim_akeneo`,
  `erp.sync`, at most 64 characters), recorded as the audit entry's own `callerSource`
  beside the actor. Any other value is refused with `422 VALIDATION_FAILED`
  before anything is read or written.
- `expectedVersion` — the product's editor version you read (the `version` of
  `GET …/products/:id/scoped-values`); `update` and `setCustomFieldValues`
  refuse a product that has moved on with `409 VERSION_CONFLICT`. Every other
  method ignores it.
- `extensions` — input for the command hooks on the write, keyed by hook
  module id (see *Hookable actions* below). `create`, `update`,
  `setCustomFieldValues` and `applyScopedValues` pass it on, and a key no
  present hook module claims is refused with `422 COMMAND_EXTENSION_UNCLAIMED`
  before anything is written. The other methods run writes that are not
  hookable, so they refuse any key before anything is written.

**Not offered**: bundle slots, grouped items, links, the gallery, attachments,
packaging units, URL keys and redirects (each has its own admin screen),
duplicating a product, bulk edit and bulk import (`catalogBulkImportPort`), and
the scoped editor's save of one scope. Categories are a separate aggregate.
`catalog` cannot be switched off, so the ports are always available.

**Removed in 0.114.0**, after their deprecation in 0.113.0:
`catalogProductWritePort` (each write is the method of the same operation
above; `listAttributes` and `listAttributesByFlag` are `catalogAttributeReadPort`'s)
and `catalogProductScopeWritePort.applyScopes` (now `applyScopedValues`, with the
same cells and `source`).

### Hookable actions

Four product writes are declared hookable, so another module — a deployment's
overlay module or an installed package — can take part in them. Register a
command hook against the ref in `PRODUCT_HOOKABLE_ACTIONS`
(`@endora-commerce/contracts`) and list `catalog` in your manifest
`dependencies`. A `beforeCommit` hook runs inside the write's transaction and
may refuse it with a code of its own, which rolls the write back. An
`afterCommit` handler is delivered through the platform's outbox after the
commit, at least once. How hooks run is on the *Command Bus* architecture page.

| Action | Ref | Written by |
| --- | --- | --- |
| `product.create` | `PRODUCT_HOOKABLE_ACTIONS.create` | `POST /api/v1/admin/catalog/products`, `PUT /api/v1/catalog/products/by-sku/:sku` for a new SKU, and `catalogProductCommandPort.create` |
| `product.update` | `PRODUCT_HOOKABLE_ACTIONS.update` | `PATCH /api/v1/admin/catalog/products/:id`, `PUT /api/v1/catalog/products/by-sku/:sku` for an existing SKU, `catalogProductCommandPort.update` and `catalogProductCommandPort.setCustomFieldValues` |
| `product.scoped_values.save` | `PRODUCT_HOOKABLE_ACTIONS.scopedValuesSave` | the product editor's save of one scope, `PUT /api/v1/admin/catalog/products/:id/scoped-values` |
| `product.scoped_values.import` | `PRODUCT_HOOKABLE_ACTIONS.scopedValuesImport` | `catalogProductCommandPort.applyScopedValues` and each product of a products import |

All four offer both phases. A `beforeCommit` hook is handed:

- on `product.create`, `product` — the product as the write leaves it, not yet
  committed, in the shape `catalogProductReadPort` answers — and `categoryIds`,
  the categories the create linked;
- on `product.update`, `product` as the write leaves it, `changedFields`, the
  names of the fields whose value changed, and `categoryIds` when the write
  named the product's category set;
- on the two scoped writes, `productId` and `scopes`: one entry per scope the
  write saved, with the `scope`, `after` (the values the write left there, by
  field path — `name`, `attribute:<key>`, `seo:<field>` …, where `null` is an
  empty override and `{ inherit: true }` a removed one) and `changedFields`.

The outbox row carries `productId` and `changedFields` only, never a value. A
product belongs to no Organization, so its handler runs in system scope.

- **A `product.update` that changes nothing** still commits the product's
  editor version, so its `beforeCommit` hooks run once with
  `changedFields: []`. An `afterCommit` handler is told only when such a hook
  noted a write of its own. The two scoped
  writes roll a write that changes nothing back, and their hooks do not run.
- **A bulk edit is not hookable.** Each product a bulk edit writes, on the
  inline and the queued path, runs as `product.bulk_update.item` (a restore from
  the archive as `product.bulk_update.restore`, a channel status as
  `product.bulk_update.scoped_status`), none of which is ever declared hookable,
  and its undo writes no product action at all. A `product.update` hook
  therefore never sees a bulk edit or its undo, and the bulk edit's per-product
  audit entries are recorded under those actions beside its
  `product.bulk_update` summary. To react
  to bulk edits, listen to `product.updated.v1`, which both the bulk edit and
  its undo emit for every product they change.
- **Every other product write is not hookable** — archive and restore,
  deletion, variants, settings per sales channel, URL keys, content, media,
  attachments, packaging units and copying a value to other channels. A hook
  registered on one of them is refused at startup.

### The product form and its field rules

The product editor's fields are the field set `product` and the form
`product.edit` (`PRODUCT_FIELD_SET` and `PRODUCT_FORMS.edit` in
`@endora-commerce/contracts`). A deployment or another module can change how
the form shows a field, and can tighten the rules a field is held to, without
changing `catalog`.

The editor adopts the form one section at a time. Today four sections of the
**Details** tab render through it: **Identity** — **Type** and **Attribute
Set** — **Content** — **Name**, **URL key** and **Description** —
**Availability** — **Status**, **Visibility** and **Publication window** — and
**Categories** — **Categories**. An override of one of those fields applies at
Global, at a channel and at a channel and language alike: a new label, a help
text, a new position, a hidden field (**Name** and **Type** cannot be hidden: a
product needs them), a read-only field, and another module's field placed next
to them. **Type** is always read-only, so it takes a label, a help text and a
position only. **SKU** is not a field of the form: it stays first in
**Identity**, as before, and accepts no override. **Type**, **Attribute Set**
and **Categories** are set at **Global** only, so at a channel, or a channel and
language, they show the product's value read-only, as before, with the new label
and without a help text. A read-only **Categories** shows the product's
categories by name, without the category tree. When every field of
**Availability** or **Categories** is hidden, the section is not shown. The
`product.editor.field.after` zone still renders after **Name**,
**Description** and **Categories**, with the same props; **Identity** and
**Availability** have no zone, as before. A hidden field takes its zone with
it: hiding **Categories** or **Description** hides what other modules show
after it.

The **Media & files** tab renders through the form too. **Gallery** and
**Attachments** are each a whole section: a new label replaces the section's
heading, a help text is a line under it, and a position puts one section before
the other. The images, the files and their fields are as before, and adding,
removing and reordering still apply at once. Neither can be made read-only. A
hidden one is not shown, and neither is the `product.editor.field.after` zone
that renders before it, with the same props as before. When both are hidden the
tab is not shown, and a link to it opens **Details**.

The **Attributes** tab renders through the form as well: its attributes are one
field of the form, `attributeValues.*`, and each attribute is a member of it,
`attributeValues.<code>`. An override of the whole field adds a heading and a
line under it above the attributes; with none, the tab is as before. An override
of one attribute, written for its code, applies at Global, at a channel and at a
channel and language alike: a new label, a help text, and a position before or
after another attribute. Without a position the attributes keep the order of the
attribute set. An attribute cannot be hidden or made read-only by the form: its
definition decides whether it is required. Each attribute keeps its
`product.editor.field.after` zone, with the same props. An override of an
attribute this product's attribute set does not have changes nothing on this
product. When the attribute no longer exists, the tab's notice names its code;
when an attribute was placed next to one that no longer exists, it stays in its
place and the notice says why. The editor asks whether such an attribute exists
once while it is open, with `GET /api/v1/admin/catalog/attributes/:code`.

A position moves a field within its own tab only. A field placed on another tab
— **Name** on **Media & files**, or **Gallery** in **Content** — stays in its
own section, in its own place. The attributes as a whole stay on **Attributes**
wherever a position puts them. Another module's field placed on **Media &
files** or **Attributes** — next to one attribute included — or placed next to a
field moved there, is shown on **Details**, after the last field. Each tab shows
one notice that names every field it kept and the section the layout put it in.

**Name**, **URL key** and **Description** also accept a tightened rule — a
shorter maximum length, a pattern, a format — and a permission an operator
needs to change them. A rule binds every write of the field, at every level it
is written at: creating and editing a product, the editor's save, an import,
duplicating a product (each value the copy takes at a channel or a channel and
language, and the URL key it gets), copying a value to other channels, and
writing URL keys. A write that breaks a rule is refused with
`422 FIELD_RULE_VIOLATION` and nothing is saved. A rule that makes a field
required binds the Global value only. A permission is asked only of the person
who changes the field: duplicating a product never needs it.

**Status** accepts a tightened rule too — fewer allowed values, for example
**Inactive** only — and a permission an operator needs to change it. The rule
binds every write of the status: creating and editing a product, the editor's
save, an import, a bulk edit, duplicating a product, and the status of a sales
channel or of a channel and language (`PATCH …/products/:id/scopes`, and the
bulk edit of a channel status, which writes through it). A write that breaks the
rule is refused with `422 FIELD_RULE_VIOLATION` and nothing of it is saved; a
write without the permission is refused with `403 FIELD_WRITE_FORBIDDEN`. The
bulk edit of a channel status is not one write: a refusal there is per product
and covers that product's status write alone. The product is reported as failed
and the other products still change, and what the same request changed on it
first — its own fields and its sales channels — is already saved and stays. A
status that was set before the rule stays until someone changes it.
**Visibility** and **Publication window** take presentation overrides only, and
so do **Type**, **Attribute Set**, **Categories**, **Gallery** and
**Attachments**.

Each attribute accepts a tightened rule as well, written for its code
(`product.attributeValues.<code>`) — a shorter maximum length, a pattern or
fewer allowed values — but not the attributes as a whole: what type an
attribute holds is its definition's, so one rule cannot fit them all, and the
form refuses such an override when the modules start. A rule cannot make an
attribute required either, and is refused when the modules start if it tries:
whether an attribute applies to a product is its attribute set's, so make it
required with its **Required** setting (`isRequired`) on the attribute set. The
rule binds every write of the attribute: creating and editing a product, a bulk
edit, the editor's save, an import, duplicating a product and copying a value to
other channels, at Global, at a channel and at a channel and language. An
attribute with a value per language is held language by language, and an
attribute empty in every language has no value. A length or a pattern binds text
values only, so a number, yes/no or date attribute is never held to one. A
product whose attribute set lacks the attribute has no value for it, so creating,
upserting or duplicating it is never refused by the rule. An edit is held only on
the attributes it changes, so a value set before the rule stays until someone
changes it. A changed attribute is held in all its languages, because the
attribute is one key: changing its English value holds its Polish one too.
Re-sending a value with its languages in another order is no change. A write
that breaks the rule is refused with `422 FIELD_RULE_VIOLATION`, nothing of it
is saved, and the editor shows the refusal under the attribute; it does the same
for a refusal of any other field it shows, **Name** included. For a hook on
`product.update`, `changedAttributeKeys` names the attributes the update changed.

Another module's field placed in the form is saved by the editor's one
**Save**, with the product's other changes. Its value belongs to the product,
not to a channel or a language, so the field can be changed at **Global** only;
at a channel, or a channel and language, it shows the product's value read-only.
Save writes it first, as a product update (`product.update`), and then the
editor's other changes, so a value the other module refuses is shown at its
field and nothing else is saved. If the editor could not read those values, the
section says so, offers to read them again, and the fields stay read-only until
it has.

Through the API, the admin product create
(`POST /api/v1/admin/catalog/products`) and update
(`PATCH /api/v1/admin/catalog/products/:id`) accept `extensions`, an object
keyed by module id holding that module's values, at most eight modules. They
reach the modules hooked on `product.create` and `product.update`, in the
product's own transaction. A key no switched-on module claims is refused with
`422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. A `PATCH` that
carries `extensions` alone still runs the update: it checks and moves the
`version` the editor works under, and answers the new one as `version`. The
product detail and the `PATCH` answer each named module's values under
`extensions` when asked with `?extensions=<moduleId>[,…]`.

## Order rules: minimum order quantity and returnable

Two rules on a product decide how it may be ordered and whether it may be sent
back. Both are edited in the **Order rules** card on the product editor's
**Inventory** tab. While the Inventory module is switched off that tab is not
shown, and the card and the packaging units are at the end of **Details**.

> **Upgrading: every existing product starts as not returnable.** A product on
> which nobody has set **Returnable** reads as not returnable, and that includes
> every product that existed before the setting was introduced. Lines of orders
> placed after the upgrade are therefore not returnable until you mark their
> products. To mark many at once, select them on the product list and use
> **Bulk edit → Returnable → Yes — returnable**. Orders placed before the
> upgrade are unaffected: their lines stay returnable under the usual rules.

### Minimum order quantity

- **Minimum order quantity (pcs)** — the fewest pieces of the product a buyer
  may order in one order. Optional; a whole number from **1 to 1 000 000**, or
  empty for no minimum. It applies to `simple` and `configurable` products
  only: on a `grouped`, `bundle` or `virtual` product the card says so, and
  the API refuses the field with `422 MIN_ORDER_QUANTITY_NOT_SUPPORTED_FOR_TYPE`
  naming `minOrderQuantity` (`details.field`, `productType`), on create, on
  update and per channel. A value outside the range is refused with
  `400 VALIDATION_FAILED`.
- **A minimum per packaging unit** — each packaging unit may carry its own
  minimum number of units; see [Packaging Units](./catalog/packaging-units.md).

The minimum is judged on the **product total**: every line of the product in
the basket counts — single-piece and packaging-unit lines, every variant. A
packaging-unit minimum counts the units of that unit ordered for the product,
over every variant. The two checks are independent; a basket must satisfy
every minimum that is set. Variants inherit the product's minimum.

Every way into a basket, a quote request or an order applies it — the cart,
checkout, quick order, one-click buy, shopping lists, quote requests, the
admin's Create order screen and the external order API. Each of those modules'
pages says what its path does with a line below the minimum. A refusal answers
`422 PRODUCT_BELOW_MINIMUM_QUANTITY` (pieces) or
`422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY` (a packaging unit), with a message
in the buyer's language naming the product and the minimum. Removing a line is
always allowed.

A product a buyer may not see, or that the request's sales channel does not
publish, is reported as an unknown product on every path — its name and its
minimum are never disclosed.

The storefront product detail, the product list, search results and the
comparison carry `minOrderQuantity` (`null` when there is none, or when the
product's type takes no minimum); the product detail's `packagingUnits[]`
carries each unit's `minOrderUnits`. The storefront starts the quantity at the
minimum and does not offer less.

### Returnable

**Returnable** (yes / no, on every product type) says whether buyers may
include the product in a **return**. It does not restrict **complaints**. The
default is no.

The value is **recorded on each order line when the order is placed**
(`order_items.returnable_at_purchase`); changing the flag later changes no
order already placed. A line whose product could not be read at placement is
recorded as not returnable. What the Returns module does with the recorded
value is on its own page.

### Per sales channel

Both rules can be overridden for one sales channel — **Order rules** per channel in the
product's scopes — in the product editor at a channel, or through
`PUT /api/v1/admin/catalog/products/:id/scoped-values` (`minOrderQuantity`, `returnable`) or
`PATCH /api/v1/admin/catalog/products/:id/scopes` for API clients. `{ "inherit": true }` uses
the Global value again; `null` on the minimum stores "no minimum" for that channel. The channel's value
applies wherever a basket, an order or a quote request belongs to that channel: adding to
the basket, the basket view, submitting for approval, the checkout preview, placement, the
admin order preview, quote requests and the buyer's quick-order import. A channel minimum
of 1 means no minimum in that channel, whatever the global value. Placement records the
order channel's returnable flag on each line, so returns follow the channel the order was
placed in. The storefront product detail and listing report the minimum of the request's
channel.

### Audit and copies

Setting or clearing either rule is audited like any product edit, with the old
and the new value. **Bulk edit → Returnable** writes one audit entry per
product it changes, for up to 200 products in one synchronous request and
through the queued bulk edit beyond. Changing a rule never alters an existing
cart, order, quote request or return. **Duplicate** does not copy either rule:
the copy starts with no minimum and as not returnable.

### API

| Field | Where | Values |
| --- | --- | --- |
| `minOrderQuantity` | `POST` / `PATCH /api/v1/admin/catalog/products[/:id]`, the admin product response | integer `1…1000000`, or `null` to clear |
| `returnable` | the same, and `POST /api/v1/admin/catalog/products/bulk-update` | boolean |
| `minOrderUnits` | `POST` / `PATCH …/packaging-units[/:unitId]`, the packaging-unit response | integer `1…1000000`, or `null` to clear |

The catalogue read port (`CatalogProductReadPort`) reports `minOrderQuantity`
and `returnable` on each product record and `minOrderUnits` on each packaging
unit, and gains `listPackagingUnitsByProductIds` for batch reads. Like every
method of the port it applies no visibility policy: a caller passes only
product ids it has already vetted.

Migration `20261016T082008_catalog_order_rules.ts` adds
`products.min_order_quantity` (nullable, `CHECK` 1–1 000 000),
`products.returnable` (not null, default `false`) and
`product_packaging_units.min_order_units` (nullable, `CHECK` 1–1 000 000).

## Product structure and composition surfaces

The catalog grew several capability surfaces, each with its own page:

- [Attribute Sets](./catalog/attribute-sets.md) — reusable attribute
  schemas pinned to Products, with a system Default
- [Product Gallery](./catalog/gallery-and-labels.md) — image / video
  gallery with Base / Small / Thumbnail label invariants enforced at
  the database level
- [Attachments](./catalog/attachments.md) — downloadable files
  (certificates, tech specs, ...) with a typed dictionary
- [Product Links](./catalog/product-links.md) — Related, Up-sell,
  Cross-sell pairings driving cross-merchandising on the PDP and cart
- [Composite Products](./catalog/composite-products.md) — `grouped`
  (fixed children), `bundle` (configurable slots), `virtual` (digital
  delivery)
- [Product content](./catalog/product-content.md) — Page Builder documents
  kept per product in content attributes and shown in the product page's
  description tab

Five product types are now supported: `simple`, `configurable`,
`grouped`, `bundle`, `virtual`. `simple` and `configurable` are the
original pair; the other three were added later.

## Page Builder blocks

The catalog declares the Page Builder's product and category blocks. Their
data is read on the server, so the products are in the page's HTML.

**Product grid and product slider** (`catalog.ProductGrid`,
`catalog.ProductSlider`) keep every option they had — the product source
(picked products, a category, a search), the limit, columns, gap and view —
and add:

| Option | Meaning |
| --- | --- |
| Header | An optional heading, lead text and button (for example "See all") above the products. |
| Card style | Default, compact, horizontal, or **showcase**: the product image on a neutral backdrop, its name, a short summary and a "more" link — no price or SKU. |
| Text under the product name | The one line under each card's name: the card style's default (the SKU on the default, compact and horizontal cards, the short description on showcase), the **Short description** (the first words of the product's description, at most 160 characters), the SKU, or none. The page editor's preview shows the same line as the storefront. |
| Card title weight | The weight of each card's product name: **Default** (the card style's own) or 300–800. |
| Card image background | The colour of the box behind each card's image: a brand colour or a hex value. Empty keeps the card style's own light grey. |
| Divider under each card | **None** (as before) or **Line**: a 1 px line under each card, in the **Divider color** you pick or the neutral border colour. A bordered card's bottom edge becomes the line; a showcase card gets it 16 px below its text. |
| Card link label | The text of the showcase card's link; "More" when empty. |
| Short description color | Where a card shows the short description: **Muted** (as before) or **Text color**, the colour the product name has. The rest of the section keeps its muted texts. |
| Card title size | The product name's size per breakpoint (Responsive tab): **Default** (the card style's own), a step of the type scale, or **Custom (px)** with a **Card title line height** of its own. |
| Image ratio | The image frame's shape per breakpoint (Responsive tab): a preset or your own width:height, each number 1–100 (for example `70:100`, a portrait frame). Empty keeps today's square frame. The image stays inside the frame, whole and uncropped. |
| Rounded corners | **None**, **Small**, **Medium** or **Large**. Empty keeps today's 8 px. On a bordered card it rounds the card; on the showcase card, which has no border, it rounds the image frame. |
| Zoom on hover | The card's image grows slightly inside its frame when a shopper points at the card or tabs to its link; nothing moves for a visitor who prefers reduced motion. |
| Card padding | Space around the whole card, per breakpoint: a step of the spacing scale or **Custom (px)**. Empty: none, as before. |
| Text padding | Space above and beside the text under the image, per breakpoint. A breakpoint left empty keeps the card style's own (12 px; 8 px compact; 16 px above and none beside on showcase). |
| Read-more icon, alignment and weight | On the showcase card: an **Arrow** or **Plus** after the link's text, the link at the card's **Left** (default) or **Right** edge, and its weight. The link's accessible name stays its text and the product name. |
| Gap (grid) | A spacing step or **Custom gap (px)**, per breakpoint. A grid saved with a gap in pixels opens on Custom with that number and looks as before. The category grid's gap works the same way. |
| Equal items height (grid) | Per breakpoint, next to the columns and the view, on the **Responsive** tab; a value saved before applies at every width. The category grid's works the same way. |
| Button below the products | An optional button under the grid or slider. |

The slider takes the Page Builder carousel's options: slides per view per
breakpoint, gap, slide or fade effect, arrow and dot placement, bleed to the
viewport edge and optional autoplay. A grid or slider saved before these
options existed renders as it did. To give any of these blocks an anchor, a
colour scheme, a background, spacing or a width, place it inside a **Section**
block (`cms.Section`). The header texts, the card
link label and the footer button label are translatable with the Page
Builder's **Translate** action.

**The product summary.** The storefront product list and product detail
(`GET /api/v1/catalog/products`, `GET /api/v1/catalog/products/:idOrSlug`)
return `summary`: the product description in the request language as plain
text, cut at a word boundary to at most 160 characters with `…`, or `null`
when the product has no description. It is derived from the description the
read already loads, so it costs no extra query per product (the module's
`src/backend/services/product-summary-text.ts`).
The showcase card shows it.

## Attribute extensions on the Catalog read paths

The Attributes work added the operational surface the storefront
needs to render rich product information and the search / promotions
modules need to resolve customer queries. The dedicated
[Attributes](./catalog/attributes.md) page covers the attribute
authoring surface in full — this section only summarises what changed
on the Catalog read paths.

### New attribute flags

`ProductAttribute` gains four behavioural flags + a numeric position +
a per-locale label fallback:

- `isPromoRule` (boolean) — picker eligibility for the Promotion Rule
  editor's `attribute` criterion variant
- `isVisibleOnProductPage` (boolean) — surface the attribute on the
  storefront PDP "Parametry produktu" tab when the product carries a
  value
- `isRequired` (boolean) — enforced at product save time when the
  attribute is part of the product's Attribute Set
- `filterPosition` (number) — sort key for the storefront filter sidebar
  (lower comes first; ties broken by label)
- `labelDefault` (string) — fallback used when the active locale has no
  matching key in the per-locale `label` JSONB

### Option lists

Select-style attribute types (`select`, `enum`, `multiselect`) carry an
ordered option list — each row keyed by `(definition, value)` with
per-locale label + fallback + sort order + default flag. The legacy
`enum_values: string[]` JSONB column on `product_attributes` was
decommissioned by migration
`20260505T060113_catalog_attribute_options_and_flags.ts` (into the catalog-owned
`attribute_options` table), and migration
`20260723T230401_catalog_attributes_on_custom_fields.ts` moved the
rows into the generic `custom_field_options` table. Existing readers
project the option list back into the legacy form for backward
compatibility at the API boundary.

### Editable SKU

Product `sku` is mutable. The internal canonical reference for every
cross-module link (assets, links, RFQ items, ...) is the `Product.id`
UUID, which never changes. Updating the SKU writes an audit row and
refuses with `409 SKU_ALREADY_EXISTS` if the new value already belongs to
another product or a variant — the code create answers with. The refusal
token says which (`held_by_product`, `held_by_variant`), and `details` carries
`sku` and `conflictingProductId` or `conflictingVariantId`. Until issue #624
it was `400 VALIDATION_FAILED` with the token `sku_in_use` in the message.

### A deleted product frees its SKU

Deleting a product (`DELETE /api/v1/admin/catalog/products/:id`) frees its
SKU and the SKUs of its variants: a new product or variant can take them at
once — in the Admin UI, through `PUT /api/v1/catalog/products/by-sku/:sku`
(which then creates a new product rather than updating the deleted one), or
from an import or a PIM synchronisation. Products and variants share one SKU
namespace, so a deleted variant's SKU can be reused by a product and the
other way round. This also applies to products deleted before the change.

The deleted product keeps its real SKU, so the audit log and a reconciliation
with an ERP or PIM still show it, and orders, invoices and quotes keep the SKU
they recorded at the time. A deletion cannot be undone, and a deleted product
cannot be restored.

Every lookup by SKU addresses the live product. A product import and the CSV
stock import write the live product; on the catalogue's read port
(`catalogProductReadPort`), `findBySku`, `findBySkus` and `findVariantsBySkus`
answer the live product or variant when there is one, and otherwise the most
recently deleted one holding that SKU — at most one per SKU. Pass
`{ liveOnly: true }` to `findBySku` and `findBySkus` to ignore deleted
products altogether.

These lookups compare a SKU exactly: a SKU is unique with its letter case, so
`DEMO-X` and `demo-x` can both be live, and every caller that passes no option
gets the exact answer. `findBySkus` and `findVariantsBySkus` also take
`{ matchCase: 'insensitive' }`, which answers every live product or variant
whose SKU equals a requested one ignoring letter case, each with its stored
SKU, and not only one per SKU, so the caller can tell one match from several.
`liveOnly` is implied; `activeOnly` and `include` apply as without it. Each
row then carries `matchedSkus`: the requested SKUs it matched, as Postgres
`lower()` compares them. Group by that, never by JavaScript's `toLowerCase()`,
which lowers some characters (such as `İ`) differently. The quick-order import
uses it for the SKUs it found no live exact match for.

### Attribute Set swap

When an operator assigns a different Attribute Set to a Product, the
admin form re-renders to show only the new Set's attributes. Values
for attributes outside the new Set stay in the JSONB column server-side
— switching back surfaces them again. The
`attribute-set-preview` endpoint lets the editor warn the operator
which fields will be hidden vs. retained before they confirm.

### Cross-module read surface

Two methods on `CatalogQueryService` cross module boundaries (the
documented service ports):

- `comparableAttributeKeys(): string[]` — Compare
- `promoRuleAttributeKeys(): string[]` + `getAttributeWithOptions(key)`
  — Promotions
- `buildVisibleAttributesProjection()` — internal, used by the PDP
  detail response to assemble the `visibleAttributes[]` payload

## Attributes as Custom Field extensions

The attribute definition store has converged onto the generic Custom
Fields layer that the `custom_fields` module owns, adapter-shaped rather
than rewritten. Nothing changed on the
HTTP surface — every endpoint above keeps its shape — but the storage
and ownership model is different:

- **A product attribute is a catalog extension of a product-host Custom
  Field definition.** The generic identity (`key`, per-locale `label` +
  `labelDefault`, `valueType`, `required`) lives on a
  `custom_field_definitions` row with `entity_type = 'product'`. The
  `product_attributes` table remains, rebuilt as a thin 1:1 extension
  row (`custom_field_definition_id` UNIQUE FK) carrying only the
  catalog behaviour flags (`isSearchable`, `isFilterable`,
  `isVariantAxis`, `displayAsSlider`, `isComparable`,
  `quickSearchable`, `isPromoRule`, `isPriceRule`, `filterPosition`,
  `isVisibleOnProductPage`, `scopable`,
  `massEditable`) plus two presentation refinements (`selectDisplay`,
  `numericKind`) that keep the legacy `enum`/`select` and
  `number`/`price` distinctions lossless. **Flags stay catalog-owned**
  — the generic core never interprets them.
- **Options live in `custom_field_options`.** The catalog-owned
  `attribute_options` table is gone; option lists are ordinary Custom
  Field option rows on the product-host definition.
- **Single write surface: `/catalog/attributes`.** Attribute and
  option mutations are catalog Commands that create/update/delete the
  definition and the extension together in one transaction (one audit
  row), using the transactional apply seam exported by
  `custom_fields`. The generic Custom Fields admin surface lists
  product definitions read-only and refuses mutations with
  `409 CUSTOM_FIELD_HOST_MANAGED`.
- **Migration `20260723T230401_catalog_attributes_on_custom_fields.ts`** performed the
  one-time convergence in a single transaction: backfilled one
  definition per legacy attribute (key, labels, mapped value type,
  required, deterministic sort order), moved `attribute_options` rows
  into `custom_field_options`, re-keyed `attribute_set_attributes` to
  definition ids, added `custom_field_definition_id` /
  `select_display` / `numeric_kind` to `product_attributes`, dropped
  the duplicated columns (`key`, `label`, `label_default`,
  `value_type`, `is_required`), and dropped `attribute_options`. The
  migration is reversible (`down()` restores the legacy shape) and
  aborts loudly on a reserved-key collision.
- **Attribute values did not move** — `products.attribute_values`,
  `product_variants.variant_attribute_values`, and
  `product_value_overrides` keep their shape and catalog ownership
  (the host owns its data).

Internal consumers (search, quick order, comparisons, bulk edit, the
promotions port, the scope editor) read attributes through the
catalog-exported `CatalogAttributeReadService`, which composes the
definition and the extension into the legacy-shaped
`CatalogAttributeView`.

## Global search

The admin's global search (the command palette, ⌘K / Ctrl+K) finds products and categories. This module offers the fields below; which of them are used is chosen on the Global search configuration screen.

| Field | Searched by default |
| --- | --- |
| Product: SKU | yes |
| Product: Name | yes |
| Product: URL key (slug) | no |
| Product: Quick-search attributes | no |
| Category: Name | yes |
| Category: URL key (slug) | yes |

Names match in every language and are shown in the admin's language. Inactive and archived products are found and show their status; deleted products and categories are not. A category result opens the category tree with that category highlighted. Both appear for a role holding `catalog:read`.

## When a bulk operation finishes

A background bulk operation (a bulk edit or a search reindex) tells the administrator who
started it that it finished or failed, twice:

- **A bell entry.** It is shown in the language of whoever reads it, and in English when that
  language has no wording for it.
- **An e-mail.** It is written in the requester's admin language, the one saved on their
  account. It is English when no language is saved or that language is not enabled on the
  Languages screen.

The wording comes from this module's bundle (`bulkOperations.notification.*`), so it can be
changed on the Translations screen. A failure's error detail is shown as it was reported.

## When organizations are merged {#when-organizations-are-merged}

Products and channel settings visible only to selected organizations list the organization that
stays in place of the duplicate, without listing it twice, so its members see what the
duplicate's members saw. The affected products are reindexed for search. See *Merging duplicate
organizations* in the Organizations documentation.
