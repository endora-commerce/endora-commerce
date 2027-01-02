---
sidebar_position: 2
title: Partner API access
---

# Partner API access (`/api/v1/external/*`)

This page documents the platform's partner-facing HTTP surface: the dedicated
`/api/v1/external/*` namespace. It is the **only** namespace intended for
external partners (distributors, resellers, procurement systems) and the
partner-documentable scope of the live OpenAPI document
(`GET /api/v1/_openapi.json`). Public storefront endpoints
(`/api/v1/catalog/…`) and customer-session endpoints (`/api/v1/orders…`) are
not partner surfaces — they ignore API-key credentials entirely.

That document lists the parameters and the request body of every
`/api/v1/external/*` route, so a client can be generated from it. What is
answered, and the headers, are on this page;
[API contracts](../contracts/README.md#what-the-document-says-about-a-route)
says what else the document contains and what it does not.

## Authentication

Every `/api/v1/external/*` request must carry an API-key bearer token:

```http
GET /api/v1/external/catalog/products?limit=50 HTTP/1.1
Host: api.example.com
Authorization: Bearer sk_live_REDACTED
```

- Anonymous requests receive `401 UNAUTHORIZED`.
- Revoked and **expired** keys receive `401 UNAUTHORIZED` everywhere.
- A key missing the required scope receives `403 API_KEY_OUT_OF_SCOPE`
  (audited).

Keys are issued in **Admin Panel → API keys**. The token is shown once at
creation; only its SHA-256 hash is stored.

## The two key modes

| | Unbound key | Bound key |
|---|---|---|
| Identity | Platform credential (system context) | Acts **for one Organization** on one pinned Sales Channel via a designated service Customer Account |
| Typical use | PIM sync, feed generation, ERP stock synchronisation | Distributor integration: org-priced catalog, ordering |
| Catalog reads | The channel's prices for everyone (no organization); channel resolved from the `X-Sales-Channel` header / host / default | The Organization's effective prices, availability, and quantity price tiers; channel always the bound one |
| Bulk pricing / orders | Refused (`403 API_KEY_NOT_BOUND`) | Allowed with the matching scope |
| Allowed scopes | `catalog:read`, `catalog:write`, `inventory:write` | `catalog:read`, `orders:read`, `orders:write` (`catalog:write` and `inventory:write` are forbidden on bound keys) |
| Expiry | Optional `expiresAt` | Optional `expiresAt` |

The binding (Organization + Sales Channel + service Customer Account) is
**immutable** after creation — to rebind, revoke the key and issue a new one.
See [`api_keys` module docs](../modules/api_keys.md) for the creation rules.

### Scope catalog

| Scope | Unbound key | Bound key |
|---|---|---|
| `catalog:read` | External catalog reads (the channel's prices for everyone) + PIM attribute-set reads | External catalog reads (org prices) + bulk pricing |
| `catalog:write` | PIM by-SKU product upsert | Not grantable (creation rule) |
| `orders:read` | Not grantable without a binding | External order list/detail |
| `orders:write` | Not grantable without a binding | External order placement |
| `inventory:write` | Full stock synchronisation (`/api/v1/external/inventory/stock-syncs`) | Not grantable (creation rule) |
| `platform.api_description.read` | The API description (`GET /api/v1/_openapi.json`) | The API description (`GET /api/v1/_openapi.json`) |

### Channel pinning (bound keys)

A bound key always operates on its bound sales channel. Sending an
`X-Sales-Channel` header naming a **different** channel is refused with
`403 API_KEY_CHANNEL_MISMATCH` (and audited). If the bound channel is
inactive, requests fail closed with the standard inactive-channel error — no
fallback.

## Caching rule (normative)

Every `/api/v1/external/*` response carries:

```http
Cache-Control: private, no-store
```

Responses are per-credential (org-specific prices, order data) and must never
enter a shared or persistent cache. Do not cache them on your side beyond the
lifetime of the request that produced them; re-fetch instead.

## Catalog reads

Gate: `catalog:read`.

- `GET /api/v1/external/catalog/products` — paginated list (`limit` 1–100,
  `cursor`), filters `categorySlug`, `q`, and `changedSince` (ISO 8601).
  Served from PostgreSQL deterministically (`x-search-backend: postgres`).
  A request with `q` has 5 seconds in the database. One that needs longer
  answers `503 CATALOG_LISTING_TIMED_OUT` without `data` or `pagination`: see
  *A page that fails* below.
- `GET /api/v1/external/catalog/products/:idOrSlug` — detail; for bound keys
  includes `priceTiers` (the Organization's quantity-tier ladder: the price at
  each quantity where one of the price books that apply to it starts a tier).
- `GET /api/v1/external/catalog/categories` — the resolved channel's category
  tree.

Bound callers see the bound channel's published assortment exactly as the
storefront does; products excluded from that channel are absent and their
detail URLs return `404` — indistinguishable from non-existence. Bound-caller
items additionally carry:

- `price` — the Organization's effective unit price at quantity 1, computed by
  the same price-book resolution as the cart (`null` when no price book prices
  the product for it);
- `priceUnavailable: true` — marker when the org price could not be resolved;
- `availability` — `{ band, inStock }`, by the pieces an order on the bound channel
  can still take: on hand less reserved, in the warehouses the Organization's orders take stock from.
  `inStock` says whether pieces are there. When none is left and the product can be ordered all the
  same (its **Allow ordering below stock (backorder)** and the channel's *Allow ordering below stock (negative stock)* are both on),
  `availability` also carries `backorder: true`; without it the product is sold out.

### Incremental sync with `changedSince`

For a full export, paginate with `cursor` until exhaustion. For incremental
sync, poll with `changedSince=<last successful sync start>`. Always overlap
the windows: record the timestamp **before** a sync run starts and pass that
value on the next run, so updates that land while a run is in flight are never
skipped. Deduplicate on product id.

### A page that fails

A list ends when a `200` answer has `pagination.cursor: null`, and only then. Any
`5xx` answer, or none at all, says nothing about the products: wait as long as
`Retry-After` says, or a few seconds without it, and send **the same request with the same `cursor`** again. The cursor
stays valid. Do not start the walk over, and do not treat the products you have
not read yet as removed. If a request with `q` keeps failing, narrow it: a longer
`q`, a `categorySlug` or a `changedSince`.

## Bulk pricing

Gate: `catalog:read`, **bound keys only**.

```http
POST /api/v1/external/catalog/prices
{ "lines": [ { "sku": "SKU-1", "quantity": 10 }, … ] }   // 1–200 lines
```

The response preserves line order. Each line resolves to either a priced entry
(`amount`, `currency`, `isSale`, `bracketStartQuantity`, `priceListId`) or
`price: null` with a `reason` of `sku_not_in_assortment` or
`price_unavailable`. `priceListId` is the price book that priced the line and
`bracketStartQuantity` the starting quantity of its quantity tier — the field
names predate price books and are kept for compatibility. A line names a
SKU as an order line does (see *Idempotent ordering*): a product's, or that of
the variant for a product sold in variants. Per-line misses are data, not errors — a basket always
gets a total answer. More than 200 lines is a `422 VALIDATION_FAILED`.

Guarantee: for any `(sku, quantity)` the returned amount equals what the cart
and order placement would charge the bound Organization on the bound channel
at that quantity, to the cent. The price is resolved for the Organization and
its customer group; the bound service customer account's own customer group, if
it has one, is not applied here.

## Idempotent ordering

Gate: `orders:write`, bound keys only.

```http
POST /api/v1/external/orders
Idempotency-Key: acme-order-1001
{
  "lines": [ { "sku": "SKU-1", "quantity": 10 } ],
  "deliveryMethodId": "…", "paymentMethodId": "…",
  "deliveryAddressId": "…", "billingAddressId": "…",
  "customerReference": "PO-2026-0042"
}
```

- The `Idempotency-Key` header (1–128 chars) is **required**; missing ⇒
  `422 IDEMPOTENCY_KEY_REQUIRED`.
- Replaying the same key with the same payload — including concurrent
  replays — returns the **same order** (`200`); exactly one order is ever
  created.
- Reusing a key with a **different** payload ⇒ `409 IDEMPOTENCY_KEY_REUSED`.
- Addresses: pass existing organization address ids, or inline
  `deliveryAddress` / `billingAddress` objects.
- A line's `sku` is a product's SKU. For a product sold in variants send **the
  variant's SKU**: the assortment and the availability are the product's, the
  price is the variant's. The SKU of such a product itself is accepted when it
  has exactly one variant, and orders that variant; with several, or none, the
  order is refused with `422 PRODUCT_VARIANT_REQUIRED`. The SKU of a deleted
  variant is an unknown one.
- Per-line refusals are a whole-order `422 ORDER_INTAKE_LINES_REFUSED` whose
  `details` is the array of per-line issues (`{ path, issue, sku }`, `issue`
  `SKU_NOT_IN_ASSORTMENT` or `PRICE_UNAVAILABLE`); nothing is persisted. Until
  issue #627 the code was `VALIDATION_FAILED`; the array is unchanged.
- Another intake for the same key still in progress ⇒ `409 ORDER_INTAKE_BUSY`.
  Retry with the same `Idempotency-Key`: the retry lands on the order the other
  intake placed. Until issue #627 this was `409 VALIDATION_FAILED` with
  `details.code` `intake_busy`, which is gone.
- A line whose SKU is in the channel's assortment but whose product is not
  available to your Organization there now — switched off in the channel,
  archived, outside its publication window, or restricted to other
  customers — refuses
  the whole order with `404 PRODUCT_NOT_FOUND`, without naming the product;
  nothing is persisted. It is asked after the per-line checks, so a `422` takes
  precedence. The difference between the two answers is deliberate: the key is
  bound to one Organization and one channel — your own integration — and SKUs
  are generally public.
- The success response (`201`) is the standard order envelope — the same shape
  customer sessions receive. Track orders with
  `GET /api/v1/external/orders` and `GET /api/v1/external/orders/:id`
  (`orders:read`); ids outside your visibility return `404`.

### The organization capability envelope

A bound key can never do more than the Organization's own buyers. The same
domain code path places the order, so every entitlement applies identically:
suspended organization ⇒ `423`; payment or delivery method outside the
organization's allow-list ⇒ the same refusal as customer checkout
(`400 ORDER_PAYMENT_METHOD_UNAVAILABLE` or `400 ORDER_DELIVERY_METHOD_UNAVAILABLE`,
`error.details.code` `payment_method_not_allowed_for_organization` or
`delivery_method_not_allowed_for_organization`); credit
limit exceeded ⇒ the same credit-guard error; minimum order value, assortment,
warehouse strategy, and automatic promotions all behave exactly as in the
storefront. There is no override or bypass parameter.

## Stock synchronisation {#stock-synchronisation}

Gate: `inventory:write`, **unbound keys only**. An administrator can issue the
scope only when their own role holds `inventory:write`.

An ERP that holds the real stock pushes it **whole**: it starts a
synchronisation, sends the stock in numbered batches and completes it. Nothing
changes before the completion, and the completion applies everything in one
transaction: every product named gets its quantity, and **every other product
of the warehouse gets 0**. A run that breaks off changes nothing.

:::warning A SKU is matched exactly
A SKU that differs from the product's by letter case or by a space — `abc-1`
or `ABC-1 ` for `ABC-1` — matches no product. It is reported in `unknownSkus`,
and the product it was meant for counts as left out, **so its stock is set to
0**. Send SKUs exactly as the platform holds them, and watch `unknownSkus`.
:::

```http
POST /api/v1/external/inventory/stock-syncs
{ "snapshotAt": "2026-12-22T10:00:00+01:00", "warehouseCode": "main", "sourceSystem": "erp" }

PUT /api/v1/external/inventory/stock-syncs/{syncId}/batches/1
{ "items": [ { "sku": "SKU-1", "quantity": 50 }, { "sku": "SKU-2", "quantity": 0 } ] }

POST /api/v1/external/inventory/stock-syncs/{syncId}/complete
{ "batchCount": 5 }

GET /api/v1/external/inventory/stock-syncs/{syncId}
```

Every success body is `{ "data": … }`.

### Start {#start}

| Field | Type | |
| --- | --- | --- |
| `snapshotAt` | ISO 8601 with offset | Required. When the ERP **read** the stock, not when it sends it. At most 5 minutes in the future, and later than the last completed synchronisation of the warehouse |
| `warehouseCode` | string | Optional; the Default warehouse when absent |
| `sourceSystem` | system key | Optional. The key the integration that hands orders to the ERP records order references under (lower-case letters, digits, `_`, `-`, `.`, starting with a letter, at most 64). Without it no order allocation is released (see *Orders* below) |

`201` answers `{ syncId, status: "open", snapshotAt, warehouseCode,
sourceSystem, expiresAt, maxItemsPerBatch: 1000, maxBatches: 1000 }`.
Starting a synchronisation **supersedes** an open one of the same warehouse;
the old one is refused from then on. A synchronisation not completed within
60 minutes of its start **expires** and changes nothing, ever.

### Batches {#batches}

`batchNumber` is `1`–`1000`; a batch carries `1`–`1000` items. Batches may
arrive in any order and in parallel. Sending the same number again
**replaces** that batch, so a retry after a timeout is safe.

- `sku` matches the SKU of a product or of a variant exactly (no trimming, no
  case folding). An unknown SKU does not fail the batch: it is listed in
  `unknownSkus` and skipped.
- `quantity` is an integer. A negative quantity is stored as 0; a fraction is
  `400 VALIDATION_FAILED`.
- One SKU twice in a batch, or in two batches, is
  `422 STOCK_SYNC_DUPLICATE_SKU` with the SKUs in `details.skus`; the refused
  batch stages nothing.

`200` answers `{ syncId, batchNumber, received, recognised, unknownSkus }`.

### Complete {#complete}

`batchCount` is the number of batches sent; they must be exactly
`1..batchCount`.

- A batch missing, or one numbered above `batchCount`:
  `409 STOCK_SYNC_INCOMPLETE` with `details.missingBatches` and
  `details.unexpectedBatches`. Nothing changes and the synchronisation **stays
  open**: send what is missing and complete again.
- No SKU recognised at all: `422 STOCK_SYNC_EMPTY`, and the synchronisation
  stays open — an empty or wrongly keyed run never sets a warehouse to 0.
- Repeating a successful completion answers the same summary and applies
  nothing again.
- `409 TRANSACTION_CONFLICT` (a concurrent write got in the way) or a `5xx`
  leaves the synchronisation open; repeat the completion.

`200` answers the summary below with `status: "completed"`.

### Status and summary {#status-and-summary}

`GET …/stock-syncs/{syncId}` and a completion answer:

```json
{
  "syncId": "…", "status": "completed", "snapshotAt": "…", "warehouseCode": "main",
  "sourceSystem": "erp", "startedAt": "…", "expiresAt": "…", "completedAt": "…",
  "receivedBatches": [1, 2, 3, 4, 5],
  "counts": { "received": 4980, "recognised": 4975, "unknown": 5, "changed": 312, "zeroed": 7, "releasedAllocations": 3 },
  "unknownSkus": ["…"],
  "variantStock": {
    "switchedToPerVariant": { "count": 1, "skus": ["SHIRT"] },
    "stockLeftElsewhere": { "count": 0, "skus": [] },
    "partialProducts": { "count": 0, "skus": [] },
    "variantsNotInRun": { "count": 0, "skus": [] },
    "ignoredProductQuantities": { "count": 0, "skus": [] }
  }
}
```

`status` is `open`, `completed`, `superseded` or `expired`. `received` counts
the items staged, `recognised` the ones a product or a variant holds and `unknown` the rest;
`unknownSkus` lists at most 100 of them, ascending. `changed` counts the stock
levels of the products and variants named whose quantity changed, `zeroed` the levels of
products and variants left out that went from a non-zero quantity to 0, and
`releasedAllocations` the order allocations released (below); the three are 0
until the synchronisation completed.

### Products with variants {#products-with-variants}

The variants of a product share its stock, or each has its own. Send the SKU of
the product for shared stock, and the SKUs of **all** its variants to give each
its own. The answer to a completion says in `variantStock` what was done; each
list has a `count` and at most 100 SKUs.

| Field | What it lists |
| --- | --- |
| `switchedToPerVariant` | Products whose stock was shared. The run named all their variants and no other warehouse had stock of them, so each variant has its own stock from now on, **in every warehouse** |
| `stockLeftElsewhere` | Products with shared stock of which the run named all variants, and that have stock in another warehouse. **Nothing was switched**: the product has the sum of its variants in this warehouse, or the quantity sent under its own SKU. Give each variant its own stock in the product editor, or set the other warehouse to 0 |
| `partialProducts` | Products with shared stock of which some variant was missing. **Nothing was switched**: the product has the sum of the variants named, or the quantity sent under its own SKU |
| `variantsNotInRun` | Variants left out, of products of which the run named other variants. They were **set to 0** in this warehouse. Send a variant that is sold out with the quantity 0 rather than leave it out |
| `ignoredProductQuantities` | Products that count per variant and were sent only under their own SKU, with a quantity above 0. It was not used, and the variants kept theirs |

A product that counts per variant and that the run leaves out, or sends under its
own SKU with the quantity 0, has no stock in the warehouse: all its variants are
set to 0.

`variantStock` is `null` until the synchronisation completed.

### Orders {#orders}

The synchronisation writes the quantity on hand only. Orders placed on the
platform stay deducted from it, so an order awaiting payment is not sold
twice. An order the ERP already holds is in its figure already; when the
synchronisation names a `sourceSystem`, the completion stops deducting every
order whose external reference from that system is `synced` and was recorded
at or before `snapshotAt`. An order accepted after `snapshotAt` stays deducted
until the next synchronisation — where timing is uncertain the platform
understates stock, never overstates it. Cancelling an order that was released
this way gives nothing back on the platform; the ERP returns it with its next
stock.

### Refusals {#refusals}

| Code | HTTP | Meaning |
| --- | --- | --- |
| `VALIDATION_FAILED` | 400 | Malformed body or path; `details` lists each `{ path, issue }` |
| `WAREHOUSE_NOT_FOUND` | 404 | No warehouse with that `warehouseCode` |
| `STOCK_SYNC_NOT_FOUND` | 404 | No such synchronisation |
| `STOCK_SYNC_NOT_OPEN` | 409 | The synchronisation is `completed`, `superseded` or `expired` (`details.status`); start a new one |
| `STOCK_SYNC_INCOMPLETE` | 409 | Batches missing or above `batchCount`; nothing changed, still open |
| `TRANSACTION_CONFLICT` | 409 | A concurrent write blocked the request; nothing changed, send it again |
| `STOCK_SYNC_DUPLICATE_SKU` | 422 | One SKU sent twice (`details.skus`) |
| `STOCK_SYNC_EMPTY` | 422 | No SKU recognised; nothing changed, still open |
| `STOCK_SYNC_SNAPSHOT_INVALID` | 422 | `snapshotAt` more than 5 minutes in the future, or not later than the last completed synchronisation of the warehouse |
| `MODULE_DISABLED` | 503 | Stock management or API keys switched off on the platform |

## Webhooks (organization-scoped)

Order events are delivered to webhook subscriptions (see the
[Integrations overview](./README.md) for transport, HMAC verification, and
retry semantics). Two facts matter for partners:

- A subscription may be **scoped to one Organization** (set the optional
  Organization on the webhook form). Org-scoped subscriptions receive only
  that Organization's `order.created.v1` / `order.status_changed.v1` events;
  platform-wide subscriptions (no organization) receive all of them. An event
  without an organization attribution is never delivered to an org-scoped
  subscription (fail closed).
- **Delivery is now active.** Webhook subscriptions registered before this
  feature existed were accepted but order events were not dispatched. The
  delivery pipeline is now live: any pre-existing subscription
  matching `order.created.v1` or `order.status_changed.v1` starts receiving
  deliveries. Verify your receivers are idempotent before upgrading.

## Error vocabulary (partner surface)

| Code | HTTP | Meaning |
|---|---|---|
| `UNAUTHORIZED` | 401 | Missing, invalid, revoked, or expired key |
| `INTERNAL` | 500 | The server could not answer. A read may be sent again as it was, after a pause |
| `DATABASE_BUSY` | 503 | The server was too busy to answer. Wait the pause named in `Retry-After`. Send a read again as it was; send a write again under the rules for a `5xx` |
| `CATALOG_LISTING_TIMED_OUT` | 503 | A product list with `q` took over 5 seconds. Send the same request again after the pause named in `Retry-After` |
| `API_KEY_OUT_OF_SCOPE` | 403 | Key lacks the required scope (audited) |
| `API_KEY_NOT_BOUND` | 403 | Bound-only endpoint called with an unbound key |
| `API_KEY_CHANNEL_MISMATCH` | 403 | Bound key named a foreign sales channel |
| `IDEMPOTENCY_KEY_REQUIRED` | 422 | Missing `Idempotency-Key` on order placement |
| `IDEMPOTENCY_KEY_REUSED` | 409 | Same idempotency key, different payload |
| `ORDER_INTAKE_BUSY` | 409 | Another intake for the same key is in progress; retry with the same `Idempotency-Key` |
| `ORDER_INTAKE_LINES_REFUSED` | 422 | One or more lines refused; `details` lists each line's issue |
| `SKU_NOT_IN_ASSORTMENT` | 422 (per line) | SKU absent from the bound channel's assortment |
| `PRICE_UNAVAILABLE` | 422 (per line) | No resolvable organization price |
| `PRODUCT_NOT_FOUND` | 404 | A product in the assortment is not available to the Organization in the channel now |
| `STOCK_UNAVAILABLE` | 409 | Insufficient stock at placement |
| `STOCK_SYNC_*` | 404 / 409 / 422 | Stock synchronisation refusals — see *Stock synchronisation* |
| `FORBIDDEN` (`organization_cannot_transact`) | 423 | Organization suspended / cannot transact |
